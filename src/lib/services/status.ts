import type { AppContext } from "@/lib/context";
import type { Db } from "@/lib/db";
import type { EmailLogRow, EventRow, GuestRow, JobRow } from "@/lib/types";
import { allocateEventCapacity } from "./allocation";
import { attendeeLabel, buildPartyAttendees } from "./dietary";
import { notificationDelivery } from "./finalize";
import { eventNow, getEventByCode, listGuests } from "./repo";

export function publicEvent(ctx: AppContext, ev: EventRow) {
  const now = eventNow(ctx, ev);
  return {
    event_id: ev.event_id,
    event_name: ev.event_name,
    venue_capacity: ev.venue_capacity,
    host_email: ev.host_email,
    reminder_gap_minutes: ev.reminder_gap_minutes,
    rsvp_window_minutes: ev.rsvp_window_minutes,
    timezone: ev.timezone,
    event_status: ev.event_status,
    created_at: ev.created_at,
    started_at: ev.started_at,
    closes_at: ev.closes_at,
    closed_at: ev.closed_at,
    total_invited: ev.total_invited,
    final_headcount: ev.final_headcount,
    simulated_offset_minutes: ev.clock_offset_minutes,
    effective_now: now,
    minutes_until_close: ev.closes_at && ev.event_status === "ACTIVE" ? Math.max(0, (new Date(ev.closes_at).getTime() - now.getTime()) / 60_000) : null,
    minutes_elapsed: ev.started_at ? (now.getTime() - new Date(ev.started_at).getTime()) / 60_000 : null,
  };
}

export function publicGuest(g: GuestRow) {
  const attendees = g.party_size && g.party_size > 0 ? buildPartyAttendees(g.attendee_dietary_details ?? [], g.party_size - 1) : [];
  return {
    guest_id: g.guest_id,
    name: g.name,
    email: g.email,
    vip: g.vip,
    reply_status: g.reply_status,
    final_status: g.final_status,
    plus_one_count: g.plus_one_count,
    party_size: g.party_size,
    attendees: attendees.map((a) => ({ attendee_type: a.attendee_type, relation: a.relation, dietary: attendeeLabel(a) })),
    reply_timestamp: g.reply_timestamp,
    first_clear_reply_timestamp: g.first_clear_reply_timestamp,
    reminder_count: g.reminder_count,
    clarification_sent: g.clarification_sent,
    do_not_contact: g.do_not_contact,
    needs_review: g.has_unprocessed_reply,
    allocation_status: g.allocation_status,
    allocated_seats: g.allocated_seats,
    internal_reason: g.internal_reason,
  };
}

export async function eventCounts(db: Db, ev: EventRow, guests: GuestRow[]) {
  const by = (s: string) => guests.filter((g) => g.reply_status === s).length;
  const emails = await db.query<{ email_type: string; delivery_status: string; n: number }>(
    `select email_type, delivery_status, count(*)::int as n from email_logs where event_id = $1 group by 1,2`,
    [ev.id],
  );
  const sent = (t: string) => emails.filter((e) => e.email_type === t && e.delivery_status === "SENT").reduce((s, e) => s + e.n, 0);
  const attendingSeats = guests.filter((g) => g.reply_status === "ATTENDING").reduce((s, g) => s + (g.party_size ?? 0), 0);
  return {
    invited: guests.length,
    attending: by("ATTENDING"),
    attending_seats_requested: attendingSeats,
    declined: by("DECLINED"),
    pending: by("PENDING"),
    ambiguous: by("AMBIGUOUS"),
    unresolved: by("UNRESOLVED"),
    waitlisted: by("WAITLISTED"),
    no_reply: by("NO_REPLY"),
    opted_out: guests.filter((g) => g.do_not_contact).length,
    needs_review: guests.filter((g) => g.has_unprocessed_reply).length,
    vips_awaiting: guests.filter((g) => g.vip && ["PENDING", "AMBIGUOUS", "UNRESOLVED"].includes(g.reply_status)).length,
    invitations_sent: sent("INVITATION"),
    reminders_sent: sent("REMINDER"),
    clarifications_sent: sent("CLARIFICATION"),
    waitlist_emails_sent: sent("WAITLIST"),
    escalations_sent: sent("VIP_ESCALATION"),
    reports_sent: sent("FINAL_REPORT"),
    email_failures: emails.filter((e) => e.delivery_status.startsWith("FAILED")).reduce((s, e) => s + e.n, 0),
    emails_blocked: emails.filter((e) => e.delivery_status === "BLOCKED").reduce((s, e) => s + e.n, 0),
  };
}

/** Live projection of seat allocation (same deterministic engine used at close). */
export function projectedAllocation(ev: EventRow, guests: GuestRow[]) {
  const candidates = guests
    .filter((g) => g.reply_status === "ATTENDING" || g.final_status === "ATTENDING" || g.final_status === "WAITLISTED")
    .filter((g) => (g.party_size ?? 0) > 0);
  const r = allocateEventCapacity(
    ev.venue_capacity,
    candidates.map((g) => ({
      guest_id: g.guest_id,
      vip: g.vip,
      party_size: g.party_size!,
      confirmed_at: g.attending_confirmed_at ?? g.reply_timestamp ?? new Date(0),
      row_index: g.row_index,
    })),
  );
  const size = new Map(candidates.map((g) => [g.guest_id, g.party_size!]));
  return {
    seats_allocated: r.total_allocated,
    remaining_seats: r.remaining_seats,
    would_waitlist: r.waitlisted,
    capacity: ev.venue_capacity,
    // Seat-by-seat view for the seating plan: parties in allocation order (same engine as at close).
    seating: r.allocations.map((a) => ({ guest_id: a.guest_id, status: a.status, seats: a.allocated_seats, party_size: size.get(a.guest_id) ?? 0, rank: a.priority_rank })),
  };
}

export async function getEventStatus(ctx: AppContext, code: string) {
  const ev = await getEventByCode(ctx.db, code);
  const guests = await listGuests(ctx.db, ev.id);
  const jobs = await ctx.db.query<JobRow>(`select * from jobs where event_id = $1 order by scheduled_at, created_at`, [ev.id]);
  return {
    event: publicEvent(ctx, ev),
    counts: await eventCounts(ctx.db, ev, guests),
    capacity: projectedAllocation(ev, guests),
    notifications: ev.event_status === "CLOSED" ? await notificationDelivery(ctx, ev.id) : null,
    jobs: jobs.map((j) => ({
      job_type: j.job_type,
      round: j.payload?.round ?? null,
      scheduled_at: j.scheduled_at,
      minutes_from_start: ev.started_at ? Math.round((new Date(j.scheduled_at).getTime() - new Date(ev.started_at).getTime()) / 60_000) : null,
      status: j.status,
      executed_at: j.executed_at,
      attempts: j.attempts,
      last_error: j.last_error,
    })),
  };
}

export async function listEmails(db: Db, eventUuid: string) {
  const rows = await db.query<EmailLogRow>(`select * from email_logs where event_id = $1 order by created_at, id`, [eventUuid]);
  return rows.map((r) => ({
    id: r.id,
    direction: "OUTBOUND",
    email_type: r.email_type,
    guest_id: r.guest_code,
    recipient: r.recipient,
    reply_to: r.reply_to ? r.reply_to.replace(/rsvp\+[A-Za-z0-9_-]+@/, "rsvp+…@") : null, // response tokens are never exposed
    subject: r.subject,
    body: r.body,
    delivery_status: r.delivery_status,
    provider: r.provider,
    provider_message_id: r.provider_message_id,
    attempts: r.attempts,
    error_code: r.error_code,
    created_at: r.created_at,
    sent_at: r.sent_at,
  }));
}

export async function listReplies(db: Db, eventUuid: string) {
  const rows = await db.query<{
    id: string;
    guest_code: string;
    raw_reply: string | null;
    parsed_result: unknown;
    decision: string | null;
    processing_status: string;
    error_code: string | null;
    source: string;
    received_at: Date;
    effective_received_at: Date | null;
    provider_message_id: string;
  }>(
    `select r.id, g.guest_id as guest_code, r.raw_reply, r.parsed_result, r.decision, r.processing_status, r.error_code, r.source, r.received_at, r.effective_received_at, r.provider_message_id
     from reply_logs r left join guests g on g.id = r.guest_id where r.event_id = $1 order by r.received_at, r.id`,
    [eventUuid],
  );
  return rows.map((r) => ({ direction: "INBOUND", ...r }));
}

export async function listAudit(db: Db, eventUuid: string, limit = 200) {
  return db.query(
    `select a.id, a.action, g.guest_id, a.previous_state, a.new_state, a.reason, a.actor, a.created_at
     from audit_logs a left join guests g on g.id = a.guest_id where a.event_id = $1 order by a.id desc limit $2`,
    [eventUuid, limit],
  );
}

export async function getMetrics(db: Db, eventUuid?: string) {
  const f = eventUuid ? `where event_id = $1` : "";
  const p = eventUuid ? [eventUuid] : [];
  const [ai] = await db.query<{ calls: number; failures: number; avg_ms: number | null; in_t: number | null; out_t: number | null; cost: string | null }>(
    `select count(*)::int as calls, count(*) filter (where status='FAILED')::int as failures, avg(latency_ms)::float as avg_ms,
       sum(input_tokens)::int as in_t, sum(output_tokens)::int as out_t, sum(estimated_cost_usd)::text as cost from ai_calls ${f}`,
    p,
  );
  const emails = await db.query<{ email_type: string; delivery_status: string; n: number }>(
    `select email_type, delivery_status, count(*)::int as n from email_logs ${f} group by 1,2`,
    p,
  );
  const [replies] = await db.query<{ n: number }>(`select count(*)::int as n from reply_logs ${f}`, p);
  const [jobs] = await db.query<{ failed: number }>(`select count(*) filter (where status='FAILED' or last_error is not null)::int as failed from jobs ${f}`, p);
  const completion = await db.query<{ event_id: string; minutes: number }>(
    `select event_id, extract(epoch from (closed_at - started_at))::float / 60 as minutes from events where closed_at is not null ${eventUuid ? "and id = $1" : ""} order by closed_at desc limit 20`,
    p,
  );
  const sent = (t: string) => emails.filter((e) => e.email_type === t && e.delivery_status === "SENT").reduce((s, e) => s + e.n, 0);
  return {
    invitations_sent: sent("INVITATION"),
    replies_received: replies.n,
    reminders_sent: sent("REMINDER"),
    clarifications_sent: sent("CLARIFICATION"),
    waitlist_emails_sent: sent("WAITLIST"),
    vip_escalations_sent: sent("VIP_ESCALATION"),
    final_reports_sent: sent("FINAL_REPORT"),
    ai_calls: ai.calls,
    ai_failures: ai.failures,
    ai_avg_latency_ms: ai.avg_ms === null ? null : Math.round(ai.avg_ms),
    ai_input_tokens: ai.in_t,
    ai_output_tokens: ai.out_t,
    ai_estimated_cost_usd: ai.cost === null ? 0 : Number(ai.cost),
    email_provider_failures: emails.filter((e) => e.delivery_status.startsWith("FAILED")).reduce((s, e) => s + e.n, 0),
    emails_blocked_by_allowlist: emails.filter((e) => e.delivery_status === "BLOCKED").reduce((s, e) => s + e.n, 0),
    scheduler_failures: jobs.failed,
    event_completion_minutes: completion.map((c) => ({ event_id: c.event_id, minutes: Math.round(c.minutes * 10) / 10 })),
  };
}
