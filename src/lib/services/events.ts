import { randomBytes } from "node:crypto";
import type { AppContext } from "@/lib/context";
import { AppError } from "@/lib/errors";
import type { ValidatedWorkbook } from "@/lib/excel/validate";
import type { EventRow, GuestRow } from "@/lib/types";
import { dispatchEmail, replyToAddress } from "./email/dispatch";
import { invitationEmail } from "./email/templates";
import { audit, eventNow, findEventByCode, getEventByCode, listGuests } from "./repo";

export function newResponseToken(): string {
  // 120 bits, lowercase hex: survives mail systems that lowercase addresses.
  return randomBytes(15).toString("hex");
}

/**
 * TOOL: create_event
 * Description: Atomically persist a fully validated workbook as a DRAFT event with its guests.
 *   No email is sent and no job is scheduled here — a DRAFT event can never trigger invitations.
 * Input: ValidatedWorkbook (output of validate_event_workbook), filename.
 * Output: the created event row. Error codes: DUPLICATE_EVENT, DATABASE_ERROR.
 * Retry: DATABASE_ERROR only. Side effects: inserts event + guests + audit in one transaction.
 * Safe to call twice: re-uploading a still-DRAFT event replaces it. In LIVE mode a started event is never
 *   replaced (DUPLICATE_EVENT — prevents real duplicate invitations). In MOCK mode (no real email) a
 *   re-upload replaces the earlier instance so shared demo/assessment deployments can be re-run.
 */
export async function createEvent(ctx: AppContext, wb: ValidatedWorkbook, filename: string | null): Promise<EventRow & { replaced_previous?: string }> {
  let replaced: string | undefined;
  const ev = await ctx.db.tx(async (db) => {
    const existing = await findEventByCode(db, wb.event.event_id);
    if (existing) {
      const canReplace = existing.event_status === "DRAFT" || ctx.config.emailMode === "mock";
      if (!canReplace)
        throw new AppError(
          "DUPLICATE_EVENT",
          `Event ${existing.event_id} already exists and has been ${existing.event_status === "CLOSED" ? "closed" : "started"}; it cannot be uploaded again.`,
        );
      await db.query(`delete from events where id = $1`, [existing.id]);
      await audit(db, { action: "EVENT_REPLACED", previous: { event_id: existing.event_id, status: existing.event_status }, reason: "re-upload" });
      replaced = existing.event_status;
    }
    const now = ctx.clock.now();
    const [created] = await db.query<EventRow>(
      `insert into events (event_id, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes, created_at, total_invited, source_filename)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
      [wb.event.event_id, wb.event.event_name, wb.event.venue_capacity, wb.event.host_email, wb.event.reminder_gap_minutes, wb.event.rsvp_window_minutes, now, wb.guests.length, filename?.slice(0, 200) ?? null],
    );
    // Multi-row insert in chunks.
    for (let i = 0; i < wb.guests.length; i += 500) {
      const chunk = wb.guests.slice(i, i + 500);
      const params: unknown[] = [];
      const values = chunk.map((g) => {
        params.push(created.id, g.guest_id, g.row_index, g.name, g.email, g.vip, newResponseToken());
        const b = params.length - 7;
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7})`;
      });
      await db.query(`insert into guests (event_id, guest_id, row_index, name, email, vip, response_token) values ${values.join(",")}`, params);
    }
    await audit(db, { event_id: created.id, action: "EVENT_CREATED", next: { event_id: created.event_id, guests: wb.guests.length, status: "DRAFT" } });
    return created;
  });
  return replaced ? { ...ev, replaced_previous: replaced } : ev;
}

/** Planned job schedule relative to the first invitation (T = 0). Reminders strictly before the deadline. */
export function planSchedule(start: Date, gapMin: number, windowMin: number) {
  const closes = new Date(start.getTime() + windowMin * 60_000);
  const reminders: { round: number; at: Date }[] = [];
  for (const round of [1, 2]) {
    const offset = round * gapMin;
    if (offset < windowMin) reminders.push({ round, at: new Date(start.getTime() + offset * 60_000) });
  }
  return { closes, reminders };
}

/**
 * TOOL: start_event
 * Description: Move a DRAFT event to ACTIVE, schedule invitation, reminder and closing jobs, and send
 *   the invitations. Error codes: EVENT_NOT_FOUND, EVENT_ALREADY_STARTED. Retry: no (idempotent).
 * Side effects: jobs, emails, audit. Safe to call twice: yes — the second call is rejected and no
 *   guest ever receives a second invitation (unique idempotency key per guest).
 */
export async function startEvent(ctx: AppContext, code: string): Promise<EventRow> {
  const ev = await ctx.db.tx(async (db) => {
    const current = await getEventByCode(db, code);
    const start = eventNow(ctx, current);
    const plan = planSchedule(start, current.reminder_gap_minutes, current.rsvp_window_minutes);
    const rows = await db.query<EventRow>(
      `update events set event_status = 'ACTIVE', started_at = $2, closes_at = $3 where id = $1 and event_status = 'DRAFT' returning *`,
      [current.id, start, plan.closes],
    );
    if (!rows[0]) throw new AppError("EVENT_ALREADY_STARTED", `Event ${current.event_id} has already been started.`);
    const e = rows[0];
    const jobs: [string, Date, Record<string, unknown>, string][] = [
      ["SEND_INVITATIONS", start, {}, `${e.id}:SEND_INVITATIONS`],
      ...plan.reminders.map((r) => ["REMINDER_ROUND", r.at, { round: r.round }, `${e.id}:REMINDER_ROUND:${r.round}`] as [string, Date, Record<string, unknown>, string]),
      ["CLOSE_EVENT", plan.closes, {}, `${e.id}:CLOSE_EVENT`],
    ];
    for (const [type, at, payload, key] of jobs)
      await db.query(`insert into jobs (event_id, job_type, scheduled_at, payload, idempotency_key) values ($1,$2,$3,$4,$5) on conflict (idempotency_key) do nothing`, [
        e.id, type, at, payload, key,
      ]);
    await audit(db, {
      event_id: e.id,
      action: "EVENT_STARTED",
      previous: { status: "DRAFT" },
      next: { status: "ACTIVE", closes_at: plan.closes, reminders: plan.reminders.map((r) => r.at) },
    });
    return e;
  });
  // Run the invitation job immediately; the scheduler would also pick it up after a crash.
  const { runDueJobs } = await import("./scheduler");
  await runDueJobs(ctx, { eventId: ev.id });
  return (await findEventByCode(ctx.db, ev.event_id))!;
}

/**
 * TOOL: send_invitation
 * Description: Send exactly one initial invitation to one guest. Idempotency key INVITATION:<guest uuid>.
 * Error codes: EMAIL_SEND_FAILED (logged, retried). Safe to call twice: yes.
 */
export async function sendInvitation(ctx: AppContext, ev: EventRow, g: GuestRow) {
  if (g.do_not_contact) return { status: "SKIPPED" as const };
  const t = invitationEmail(ev, g);
  return dispatchEmail(ctx, {
    type: "INVITATION",
    event: ev,
    guest: g,
    recipient: g.email,
    subject: t.subject,
    body: t.body,
    replyTo: replyToAddress(ctx, g.response_token),
    idempotencyKey: `INVITATION:${g.id}`,
  });
}

export async function sendAllInvitations(ctx: AppContext, ev: EventRow) {
  const guests = await listGuests(ctx.db, ev.id);
  let sent = 0;
  let failed = 0;
  for (const g of guests) {
    const r = await sendInvitation(ctx, ev, g);
    if (r.status === "SENT") sent++;
    else if (r.status !== "SKIPPED") failed++;
  }
  return { sent, failed };
}
