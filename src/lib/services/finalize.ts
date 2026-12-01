/**
 * Event closure. Every step is idempotent so a crash mid-way, a repeated cron run or a repeated
 * "finalise" request can never produce duplicate escalations, waitlist emails or reports.
 *
 * TOOL: process_vip_escalations — one email per unanswered VIP, key VIP_ESCALATION:<guest uuid>.
 * TOOL: allocate_event_capacity — see allocation.ts (pure, deterministic).
 * TOOL: generate_final_report — see report.ts (pure).
 * TOOL: send_final_report — one report email to the host, key FINAL_REPORT:<event uuid>.
 * Error codes: EVENT_NOT_FOUND, EVENT_NOT_STARTED, CAPACITY_ALLOCATION_FAILED, EMAIL_SEND_FAILED.
 */
import type { AppContext } from "@/lib/context";
import { AppError } from "@/lib/errors";
import type { EventRow, FinalStatus, GuestRow } from "@/lib/types";
import { allocateEventCapacity } from "./allocation";
import { dispatchEmail } from "./email/dispatch";
import { escalationEmail, finalReportEmail, waitlistEmail } from "./email/templates";
import { generateFinalReport, type FinalReport } from "./report";
import { audit, eventNow, getEventById, listGuests } from "./repo";
import { transitionGuest } from "./state";

/** Deterministic classification of a guest at window close (before allocation). */
export function classifyAtClose(g: GuestRow): { final: FinalStatus | "CANDIDATE"; reason: string; escalate: boolean } {
  switch (g.reply_status) {
    case "ATTENDING":
      return { final: "CANDIDATE", reason: "ATTENDING", escalate: false };
    case "DECLINED":
      return { final: "DECLINED", reason: g.internal_reason ?? "EXPLICIT_DECLINE", escalate: false };
    case "PENDING":
      if (g.vip) return { final: "NO_REPLY", reason: "VIP_NO_CLEAR_RESPONSE", escalate: true };
      return { final: "NO_REPLY", reason: g.has_unprocessed_reply ? "REPLY_PROCESSING_FAILED" : "NO_RESPONSE", escalate: false };
    case "AMBIGUOUS":
    case "UNRESOLVED": {
      if (g.vip) return { final: "NO_REPLY", reason: "VIP_NO_CLEAR_RESPONSE", escalate: true };
      const reason =
        g.reply_status === "UNRESOLVED" ? "UNRESOLVED_AFTER_CLARIFICATION" : g.clarification_sent ? "NO_RESPONSE_TO_CLARIFICATION" : "AMBIGUOUS_UNCLARIFIED";
      return { final: "DECLINED", reason, escalate: false };
    }
    default:
      return { final: (g.final_status ?? "NO_REPLY") as FinalStatus, reason: g.internal_reason ?? "", escalate: false };
  }
}

/** Delivery state of the host/waitlist notifications for an event — never hidden behind "ok". */
export async function notificationDelivery(ctx: AppContext, eventUuid: string) {
  const rows = await ctx.db.query<{ email_type: string; guest_code: string | null; delivery_status: string; error_code: string | null }>(
    `select email_type, guest_code, delivery_status, error_code from email_logs where event_id = $1 and email_type in ('FINAL_REPORT','VIP_ESCALATION','WAITLIST') order by created_at`,
    [eventUuid],
  );
  const report = rows.find((r) => r.email_type === "FINAL_REPORT");
  const undelivered = rows.filter((r) => r.delivery_status !== "SENT");
  return {
    final_report: report?.delivery_status ?? "NOT_SENT",
    all_delivered: !!report && undelivered.length === 0,
    undelivered: undelivered.map((r) => ({ email_type: r.email_type, guest_id: r.guest_code, delivery_status: r.delivery_status, error_code: r.error_code })),
  };
}

export async function closeAndFinalizeEvent(ctx: AppContext, eventUuid: string, opts: { early?: boolean; actor?: string } = {}) {
  const { db } = ctx;
  let ev = await getEventById(db, eventUuid);
  if (ev.event_status === "DRAFT") throw new AppError("EVENT_NOT_STARTED", `Event ${ev.event_id} has not been started.`);
  if (ev.event_status === "CLOSED") return { event: ev, report: ev.report_json as FinalReport, alreadyFinalized: true };

  // Step 1: ACTIVE → CLOSING (single winner). CLOSING means a previous run was interrupted; resume it.
  if (ev.event_status === "ACTIVE") {
    const now = eventNow(ctx, ev);
    const closesAt = ev.closes_at && new Date(ev.closes_at) <= now ? ev.closes_at : now;
    const won = await db.query<EventRow>(
      `update events set event_status = 'CLOSING', closes_at = $2 where id = $1 and event_status = 'ACTIVE' returning *`,
      [ev.id, closesAt],
    );
    if (!won[0]) {
      ev = await getEventById(db, eventUuid);
      if (ev.event_status === "CLOSED") return { event: ev, report: ev.report_json as FinalReport, alreadyFinalized: true };
    } else {
      ev = won[0];
      await db.query(`update jobs set status = 'CANCELLED' where event_id = $1 and job_type = 'REMINDER_ROUND' and status = 'PENDING'`, [ev.id]);
      await audit(db, { event_id: ev.id, action: "RSVP_WINDOW_CLOSED", previous: { status: "ACTIVE" }, next: { status: "CLOSING" }, reason: opts.early ? "closed early by host" : "deadline reached", actor: opts.actor });
    }
  }

  // Step 2–4: classify, allocate, persist — in one transaction.
  await db.tx(async (tx) => {
    const guests = await listGuests(tx, ev.id);
    if (guests.every((g) => g.final_status)) return; // already done on a previous run
    const candidates: GuestRow[] = [];
    for (const g of guests) {
      if (g.final_status) continue;
      const c = classifyAtClose(g);
      if (c.final === "CANDIDATE") candidates.push(g);
      else {
        const target = c.final === "NO_REPLY" ? "NO_REPLY" : "DECLINED";
        await transitionGuest(
          tx,
          g,
          { reply_status: target, final_status: c.final, allocated_seats: 0, allocation_status: "NOT_APPLICABLE", internal_reason: c.reason, ...(target === "NO_REPLY" ? { plus_one_count: 0, party_size: 0 } : {}) },
          `close: ${c.reason}`,
        );
      }
    }
    const alloc = allocateEventCapacity(
      ev.venue_capacity,
      candidates.map((g) => ({
        guest_id: g.guest_id,
        vip: g.vip,
        party_size: g.party_size ?? 1,
        confirmed_at: g.attending_confirmed_at ?? g.first_clear_reply_timestamp ?? g.reply_timestamp ?? new Date(0),
        row_index: g.row_index,
      })),
    );
    for (const a of alloc.allocations) {
      const g = candidates.find((c) => c.guest_id === a.guest_id)!;
      if (a.status === "ALLOCATED") {
        await transitionGuest(tx, g, { reply_status: "ATTENDING", final_status: "ATTENDING", allocation_status: "ALLOCATED", allocated_seats: a.allocated_seats, internal_reason: g.vip ? "ALLOCATED_VIP" : "ALLOCATED" }, `allocation rank ${a.priority_rank}`);
      } else {
        await transitionGuest(tx, g, { reply_status: "WAITLISTED", final_status: "WAITLISTED", allocation_status: "WAITLISTED", allocated_seats: 0, internal_reason: "CAPACITY_WAITLIST" }, `waitlisted at rank ${a.priority_rank}`);
      }
    }
    if (alloc.total_allocated > ev.venue_capacity) throw new AppError("CAPACITY_ALLOCATION_FAILED", "Allocation exceeded capacity.");
    await tx.query(`update events set final_headcount = $2 where id = $1`, [ev.id, alloc.total_allocated]);
    await audit(tx, { event_id: ev.id, action: "CAPACITY_ALLOCATED", next: { total_allocated: alloc.total_allocated, waitlisted: alloc.waitlisted, capacity: ev.venue_capacity } });
  });

  const guests = await listGuests(db, ev.id);

  // Step 5: VIP escalations (separate email per unanswered VIP).
  for (const g of guests.filter((x) => x.vip && x.final_status === "NO_REPLY")) {
    const t = escalationEmail(ev, { ...g, reply_status: g.reply_timestamp ? "AMBIGUOUS" : "PENDING" });
    await dispatchEmail(ctx, { type: "VIP_ESCALATION", event: ev, guest: g, recipient: ev.host_email, subject: t.subject, body: t.body, idempotencyKey: `VIP_ESCALATION:${g.id}` });
  }

  // Step 6: waitlist notifications (never to opted-out guests).
  for (const g of guests.filter((x) => x.final_status === "WAITLISTED" && !x.do_not_contact)) {
    const t = waitlistEmail(ev, g);
    await dispatchEmail(ctx, { type: "WAITLIST", event: ev, guest: g, recipient: g.email, subject: t.subject, body: t.body, idempotencyKey: `WAITLIST:${g.id}` });
  }

  // Step 7: report — generated programmatically, stored, then emailed once to the host.
  const report = generateFinalReport(ev, guests);
  if (report.total_headcount !== (await getEventById(db, ev.id)).final_headcount)
    throw new AppError("CAPACITY_ALLOCATION_FAILED", "Report headcount does not match allocation.");
  await db.query(`update events set report_text = $2, report_json = $3 where id = $1`, [ev.id, report.text, report]);
  const rt = finalReportEmail(ev, report.text);
  const sent = await dispatchEmail(ctx, { type: "FINAL_REPORT", event: ev, guest: null, recipient: ev.host_email, subject: rt.subject, body: rt.body, idempotencyKey: `FINAL_REPORT:${ev.id}` });
  if (sent.status !== "SENT") await audit(db, { event_id: ev.id, action: "FINAL_REPORT_NOT_DELIVERED", reason: sent.status, next: { retry: sent.status === "FAILED_RETRYABLE" } });

  // Step 8: CLOSED.
  const closed = await db.query<EventRow>(`update events set event_status = 'CLOSED', closed_at = $2 where id = $1 and event_status = 'CLOSING' returning *`, [ev.id, eventNow(ctx, ev)]);
  await db.query(`update jobs set status = 'DONE', executed_at = now() where event_id = $1 and job_type = 'CLOSE_EVENT' and status in ('PENDING','RUNNING')`, [ev.id]);
  if (closed[0]) await audit(db, { event_id: ev.id, action: "EVENT_FINALIZED", next: { status: "CLOSED", headcount: report.total_headcount }, actor: opts.actor });
  return { event: closed[0] ?? (await getEventById(db, ev.id)), report, alreadyFinalized: false };
}
