/**
 * TOOL: send_reminder
 * Description: Send reminder round N (1 or 2) to one guest who has still not replied.
 * Eligibility (re-checked at send time): event ACTIVE and before the deadline; guest PENDING (no reply,
 *   not ambiguous/awaiting clarification); not opted out; no unprocessed reply; fewer than 2 reminders.
 * Idempotency key REMINDER:<guest uuid>:<round>; the DB constraint reminder_count ≤ 2 is a final guard.
 * Error codes: EMAIL_SEND_FAILED. Safe to call twice: yes.
 */
import type { AppContext } from "@/lib/context";
import type { EventRow, GuestRow } from "@/lib/types";
import { dispatchEmail, replyToAddress } from "./email/dispatch";
import { reminderEmail } from "./email/templates";
import { isWindowOpen, listGuests } from "./repo";

export const MAX_REMINDERS = 2;

export function isReminderEligible(g: GuestRow, round: number): boolean {
  return (
    g.reply_status === "PENDING" &&
    !g.do_not_contact &&
    !g.has_unprocessed_reply &&
    g.reminder_count < Math.min(round, MAX_REMINDERS) &&
    round >= 1 &&
    round <= MAX_REMINDERS
  );
}

export async function sendReminder(ctx: AppContext, ev: EventRow, g: GuestRow, round: number) {
  if (!isWindowOpen(ctx, ev) || !isReminderEligible(g, round)) return { status: "SKIPPED" as const };
  // Atomic claim on the CURRENT guest row: a reply that arrived since the round started wins.
  const claimed = await ctx.db.query<GuestRow>(
    `update guests set reminder_count = reminder_count + 1, updated_at = now()
     where id = $1 and reply_status = 'PENDING' and not do_not_contact and not has_unprocessed_reply
       and reminder_count < $2 and reminder_count < ${MAX_REMINDERS} returning *`,
    [g.id, round],
  );
  if (!claimed[0]) return { status: "SKIPPED" as const };
  const t = reminderEmail(ev, g, round);
  const r = await dispatchEmail(ctx, {
    type: "REMINDER",
    event: ev,
    guest: g,
    recipient: g.email,
    subject: t.subject,
    body: t.body,
    replyTo: replyToAddress(ctx, g.response_token),
    idempotencyKey: `REMINDER:${g.id}:${round}`,
  });
  return r;
}

export async function runReminderRound(ctx: AppContext, ev: EventRow, round: number) {
  if (!isWindowOpen(ctx, ev)) return { sent: 0, skipped: true };
  const guests = await listGuests(ctx.db, ev.id);
  let sent = 0;
  for (const g of guests) {
    const r = await sendReminder(ctx, ev, g, round);
    if (r.status === "SENT" && !("duplicate" in r && r.duplicate)) sent++;
  }
  return { sent, skipped: false };
}
