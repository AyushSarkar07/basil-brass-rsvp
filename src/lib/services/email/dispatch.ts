/**
 * TOOL: dispatch_email (used by send_invitation, send_reminder, send_clarification, waitlist,
 *   VIP escalation and final report).
 * Description: Validate the recipient, claim a unique idempotency key in the persistent outbox,
 *   send through the configured provider with bounded exponential backoff + jitter, and log the outcome.
 * Error codes: RECIPIENT_NOT_ALLOWED (blocked, logged), EMAIL_SEND_FAILED (logged, retried by scheduler).
 * Retry: transient provider errors only (timeouts, 429, 5xx), max MAX_TOTAL_ATTEMPTS overall.
 * Side effects: email_logs row, provider call, audit entry. Safe to call twice: yes — the
 *   idempotency key guarantees at most one successful send per logical email.
 */
import type { AppContext } from "@/lib/context";
import type { Db } from "@/lib/db";
import type { EmailLogRow, EmailType, EventRow, GuestRow } from "@/lib/types";
import { audit } from "../repo";

export const INLINE_ATTEMPTS = 3;
export const MAX_TOTAL_ATTEMPTS = 6;
const GUEST_TYPES: EmailType[] = ["INVITATION", "REMINDER", "CLARIFICATION", "CONFIRMATION", "WAITLIST"];
const HOST_TYPES: EmailType[] = ["VIP_ESCALATION", "FINAL_REPORT", "VALIDATION_FAILURE"];

export interface RecipientCheck {
  allowed: boolean;
  reason?: string;
}

/**
 * TOOL: validate_recipient — the single allowlist gate for every outbound email.
 * Only the event's own guests (not opted out) and the event's host may ever receive email.
 * Addresses taken from inbound replies are never used. Pure read; safe to call repeatedly.
 */
export async function validateRecipient(
  db: Db,
  p: { type: EmailType; recipient: string; event: Pick<EventRow, "id" | "host_email"> | null; guest: GuestRow | null; hostEmailOverride?: string | null },
): Promise<RecipientCheck> {
  const to = p.recipient.trim().toLowerCase();
  if (GUEST_TYPES.includes(p.type)) {
    if (!p.event || !p.guest) return { allowed: false, reason: "guest email without guest record" };
    if (p.guest.event_id !== p.event.id) return { allowed: false, reason: "guest does not belong to event" };
    const fresh = await db.query<{ email: string; do_not_contact: boolean; reply_status: string; final_status: string | null }>(
      `select email, do_not_contact, reply_status, final_status from guests where id = $1 and event_id = $2`,
      [p.guest.id, p.event.id],
    );
    const f = fresh[0];
    if (!f) return { allowed: false, reason: "guest not found" };
    if (f.email.toLowerCase() !== to) return { allowed: false, reason: "recipient is not the guest's listed address" };
    if (f.do_not_contact) return { allowed: false, reason: "guest opted out (do_not_contact)" };
    // State gate, re-read at send time: e.g. a guest who declined a moment ago never gets a reminder.
    // A guest who declined gets exactly one email after it: the confirmation of that decline.
    if ((f.reply_status === "DECLINED" || f.final_status === "DECLINED") && p.type !== "CONFIRMATION") return { allowed: false, reason: "guest declined" };
    if (p.type === "CONFIRMATION" && !["ATTENDING", "DECLINED"].includes(f.reply_status)) return { allowed: false, reason: "nothing clear to confirm" };
    if (p.type === "REMINDER" && f.reply_status !== "PENDING") return { allowed: false, reason: "guest already replied" };
    if (p.type === "CLARIFICATION" && f.reply_status !== "AMBIGUOUS") return { allowed: false, reason: "guest is not awaiting clarification" };
    if (p.type === "WAITLIST" && f.final_status !== "WAITLISTED") return { allowed: false, reason: "guest is not waitlisted" };
    return { allowed: true };
  }
  if (HOST_TYPES.includes(p.type)) {
    if (p.type === "VALIDATION_FAILURE" && !p.event) {
      return p.hostEmailOverride && p.hostEmailOverride.toLowerCase() === to ? { allowed: true } : { allowed: false, reason: "not the workbook host" };
    }
    if (!p.event) return { allowed: false, reason: "host email without event" };
    return p.event.host_email.toLowerCase() === to ? { allowed: true } : { allowed: false, reason: "recipient is not the event host" };
  }
  return { allowed: false, reason: "unknown email type" };
}

export interface DispatchInput {
  type: EmailType;
  event: EventRow | null;
  guest: GuestRow | null;
  recipient: string;
  subject: string;
  body: string;
  replyTo?: string | null;
  idempotencyKey: string;
  eventCode?: string | null;
  hostEmailOverride?: string | null;
}

export type DispatchResult =
  | { status: "SENT"; emailId: string; duplicate: boolean }
  | { status: "BLOCKED"; reason: string }
  | { status: "FAILED_RETRYABLE" | "FAILED_PERMANENT"; emailId: string; errorCode: string };

export async function dispatchEmail(ctx: AppContext, input: DispatchInput): Promise<DispatchResult> {
  const { db } = ctx;
  const recipient = input.recipient.trim().toLowerCase();
  const check: RecipientCheck = await validateRecipient(db, {
    type: input.type,
    recipient,
    event: input.event,
    guest: input.guest,
    hostEmailOverride: input.hostEmailOverride,
  });
  const now = ctx.clock.now();
  if (!check.allowed) {
    await db.query(
      `insert into email_logs (event_id, guest_id, event_code, guest_code, email_type, recipient, reply_to, subject, body, delivery_status, error_code, error_message, idempotency_key, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'BLOCKED','RECIPIENT_NOT_ALLOWED',$10,$11,$12) on conflict (idempotency_key) do nothing`,
      [input.event?.id ?? null, input.guest?.id ?? null, input.event?.event_id ?? input.eventCode ?? null, input.guest?.guest_id ?? null, input.type, recipient,
        input.replyTo ?? null, input.subject, input.body, check.reason ?? "blocked", `blocked:${input.idempotencyKey}`, now],
    );
    await audit(db, { event_id: input.event?.id, guest_id: input.guest?.id, action: "EMAIL_BLOCKED", next: { type: input.type }, reason: check.reason });
    return { status: "BLOCKED", reason: check.reason ?? "blocked" };
  }

  const inserted = await db.query<EmailLogRow>(
    `insert into email_logs (event_id, guest_id, event_code, guest_code, email_type, recipient, reply_to, subject, body, delivery_status, provider, idempotency_key, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'SENDING',$10,$11,$12) on conflict (idempotency_key) do nothing returning *`,
    [input.event?.id ?? null, input.guest?.id ?? null, input.event?.event_id ?? input.eventCode ?? null, input.guest?.guest_id ?? null, input.type, recipient,
      input.replyTo ?? null, input.subject, input.body, providerFor(ctx, recipient), input.idempotencyKey, now],
  );
  let row = inserted[0];
  if (!row) {
    const existing = (await db.query<EmailLogRow>(`select * from email_logs where idempotency_key = $1`, [input.idempotencyKey]))[0];
    if (existing.delivery_status === "SENT" || existing.delivery_status === "SENDING") return { status: "SENT", emailId: existing.id, duplicate: true };
    if (existing.delivery_status === "FAILED_PERMANENT") return { status: "FAILED_PERMANENT", emailId: existing.id, errorCode: existing.error_code ?? "EMAIL_SEND_FAILED" };
    // FAILED_RETRYABLE / QUEUED: claim it atomically for a retry.
    const claimed = await db.query<EmailLogRow>(
      `update email_logs set delivery_status = 'SENDING' where id = $1 and delivery_status in ('FAILED_RETRYABLE','QUEUED') and attempts < $2 returning *`,
      [existing.id, MAX_TOTAL_ATTEMPTS],
    );
    if (!claimed[0]) return { status: "SENT", emailId: existing.id, duplicate: true };
    row = claimed[0];
  }
  return sendClaimed(ctx, row);
}

/** Send an email_logs row that is already in SENDING state (claimed by the caller). */
export async function sendClaimed(ctx: AppContext, row: EmailLogRow): Promise<DispatchResult> {
  const { db } = ctx;
  let attempts = row.attempts;
  let lastErr = { code: "EMAIL_SEND_FAILED", message: "unknown", retryable: true };
  for (let i = 0; i < INLINE_ATTEMPTS && attempts < MAX_TOTAL_ATTEMPTS; i++) {
    attempts++;
    const testOnly = isTestOnly(ctx, row.recipient);
    if (!testOnly && ctx.config.emailMode === "live" && (await sentToday(ctx)) >= ctx.config.liveDailySendLimit) {
      lastErr = { code: "DAILY_LIMIT", message: `Daily limit of ${ctx.config.liveDailySendLimit} real emails reached; protects the sending Gmail account`, retryable: false };
      break;
    }
    const res = testOnly
      ? { ok: true as const, providerMessageId: `outbox-${row.id.slice(0, 8)}` }
      : await ctx.email.send({ to: row.recipient, subject: row.subject, text: row.body, replyTo: row.reply_to, idempotencyKey: row.idempotency_key });
    if (res.ok) {
      await db.query(
        `update email_logs set delivery_status='SENT', provider_message_id=$2, attempts=$3, sent_at=$4, error_code=null, error_message=null, next_attempt_at=null where id=$1`,
        [row.id, res.providerMessageId, attempts, ctx.clock.now()],
      );
      return { status: "SENT", emailId: row.id, duplicate: false };
    }
    lastErr = { code: res.errorCode, message: res.message, retryable: res.retryable };
    if (!res.retryable) break;
    if (i < INLINE_ATTEMPTS - 1) await ctx.sleep(Math.min(4000, 200 * 2 ** i) + Math.floor(Math.random() * 100));
  }
  const status = lastErr.retryable && attempts < MAX_TOTAL_ATTEMPTS ? "FAILED_RETRYABLE" : "FAILED_PERMANENT";
  const next = status === "FAILED_RETRYABLE" ? new Date(ctx.clock.now().getTime() + Math.min(30, 2 ** attempts) * 60_000) : null;
  await db.query(`update email_logs set delivery_status=$2, attempts=$3, error_code=$4, error_message=$5, next_attempt_at=$6 where id=$1`, [
    row.id, status, attempts, lastErr.code, lastErr.message.slice(0, 300), next,
  ]);
  await audit(db, {
    event_id: row.event_id,
    guest_id: row.guest_id,
    action: "EMAIL_SEND_FAILED",
    next: { email_type: row.email_type, status, attempts, error_code: lastErr.code },
    reason: "EMAIL_SEND_FAILED",
  });
  return { status, emailId: row.id, errorCode: lastErr.code };
}

/**
 * Where a guest's reply goes. Gmail: plus-addressing on the sending account (name+<token>@gmail.com),
 * so replies land in the same inbox and the token identifies the guest. Resend: rsvp+<token>@INBOUND_EMAIL_DOMAIN.
 */
/** Live mode: reserved test addresses (example.com, .test, ...) are kept in the outbox, never emailed. */
export const TEST_OUTBOX = "outbox only (test address, not delivered)";
function isTestOnly(ctx: AppContext, recipient: string) {
  return ctx.config.emailMode === "live" && isReservedDomain(recipient);
}
function providerFor(ctx: AppContext, recipient: string) {
  return isTestOnly(ctx, recipient) ? TEST_OUTBOX : ctx.email.name;
}
async function sentToday(ctx: AppContext): Promise<number> {
  const [r] = await ctx.db.query<{ n: number }>(
    `select count(*)::int as n from email_logs where delivery_status = 'SENT' and provider = $1 and sent_at > $2`,
    [ctx.email.name, new Date(ctx.clock.now().getTime() - 86_400_000)],
  );
  return r.n;
}

export function replyToAddress(ctx: AppContext, token: string): string {
  const c = ctx.config;
  if ((c.emailProvider === "gmail" || c.emailProvider === "gmail-oauth") && c.gmailUser && c.gmailUser.includes("@")) {
    const [local, domain] = c.gmailUser.split("@");
    return `${local.split("+")[0]}+${token}@${domain}`;
  }
  return `rsvp+${token}@${c.inboundDomain}`;
}

/** Reserved/test domains that can never reach a person (RFC 2606/6761). Live mode never sends to them. */
export function isReservedDomain(email: string): boolean {
  const d = email.trim().toLowerCase().split("@")[1] ?? "";
  return /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost|local)$/.test(d);
}
