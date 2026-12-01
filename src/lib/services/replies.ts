/**
 * TOOL: receive_rsvp_reply
 * Description: Process one inbound guest reply end-to-end: identify guest (by response token or
 *   event+guest ID), de-duplicate by provider message ID, check the window, store the raw reply,
 *   interpret it (parse_rsvp_reply), apply deterministic state changes, send at most one clarification.
 * Input: { token | event_code + guest_code, text, provider_message_id?, source }.
 * Output: { duplicate, guest, decision, reply_id }.
 * Error codes: INVALID_REPLY, GUEST_NOT_FOUND, EVENT_NOT_FOUND, EVENT_NOT_STARTED, EVENT_ALREADY_CLOSED,
 *   AI_PARSE_FAILED (reply stored; guest flagged for review; retried by scheduler if transient),
 *   AI_BUDGET_EXCEEDED.
 * Retry: AI_PARSE_FAILED (transient) only. Side effects: reply_logs, guests, audit, ai_calls, maybe one email.
 * Safe to call twice: yes — a repeated provider message ID returns the stored result without re-running AI.
 */
import { createHash } from "node:crypto";
import type { AppContext } from "@/lib/context";
import { AppError, isAppError } from "@/lib/errors";
import type { EventRow, GuestRow } from "@/lib/types";
import { parseRsvpReply, type Decision } from "./ai/parse";
import { dispatchEmail, replyToAddress } from "./email/dispatch";
import { clarificationEmail, confirmationEmail } from "./email/templates";
import { attendeeLabel, buildPartyAttendees } from "./dietary";
import { audit, eventNow, findGuestByCode, getEventByCode, getEventById, getGuest } from "./repo";
import { transitionGuest } from "./state";

export interface ReplyInput {
  token?: string | null;
  event_code?: string | null;
  guest_code?: string | null;
  text: string;
  provider_message_id?: string | null;
  source: "webhook" | "api" | "demo";
}

interface ReplyLogRow {
  id: string;
  seq: string | number;
  received_at: Date;
  effective_received_at: Date | null;
  processing_status: string;
  parsed_result: unknown;
  decision: string | null;
  error_code: string | null;
  attempts: number;
  raw_reply: string | null;
  guest_id: string | null;
  event_id: string | null;
}

export const MAX_RAW_REPLY_CHARS = 10_000;

async function resolveGuest(ctx: AppContext, input: ReplyInput): Promise<{ ev: EventRow; guest: GuestRow }> {
  if (input.token) {
    // Mail systems may lowercase the address they deliver to (Gmail/Workspace Delivered-To does),
    // so the token is matched case-insensitively. New tokens are lowercase-only anyway.
    const rows = await ctx.db.query<GuestRow>(`select * from guests where lower(response_token) = lower($1) limit 2`, [input.token.trim()]);
    if (!rows[0]) throw new AppError("GUEST_NOT_FOUND", "Unknown response token.");
    return { ev: await getEventById(ctx.db, rows[0].event_id), guest: rows[0] };
  }
  if (input.event_code && input.guest_code) {
    const ev = await getEventByCode(ctx.db, input.event_code);
    return { ev, guest: await findGuestByCode(ctx.db, ev.id, input.guest_code) };
  }
  throw new AppError("INVALID_REPLY", "Provide a response token, or event_id and guest_id.");
}

export async function receiveRsvpReply(ctx: AppContext, input: ReplyInput) {
  const text = typeof input.text === "string" ? input.text : "";
  if (!text.trim()) throw new AppError("INVALID_REPLY", "The reply text is empty.");
  if (text.length > MAX_RAW_REPLY_CHARS) throw new AppError("INVALID_REPLY", `The reply exceeds ${MAX_RAW_REPLY_CHARS} characters.`);
  const { ev, guest } = await resolveGuest(ctx, input);

  // Without a provider message ID, the fallback key covers accidental re-sends of the same text
  // but still lets a guest change their answer back later (the key includes the reply sequence).
  let messageId = input.provider_message_id?.trim().slice(0, 300) ?? "";
  if (!messageId) {
    const [{ n }] = await ctx.db.query<{ n: number }>(`select count(*)::int as n from reply_logs where guest_id = $1`, [guest.id]);
    const last = (await ctx.db.query<{ raw_reply: string | null }>(`select raw_reply from reply_logs where guest_id = $1 order by seq desc limit 1`, [guest.id]))[0];
    const seq = last && last.raw_reply?.trim() === text.trim() ? n - 1 : n;
    messageId = `${input.source}:${createHash("sha256").update(`${guest.id}\n${seq}\n${text.trim()}`).digest("hex").slice(0, 40)}`;
  }

  // De-duplicate before any processing: the unique key wins exactly once.
  const now = ctx.clock.now();
  const inserted = await ctx.db.query<ReplyLogRow>(
    `insert into reply_logs (event_id, guest_id, raw_reply, processing_status, source, received_at, effective_received_at, provider_message_id)
     values ($1,$2,$3,'RECEIVED',$4,$5,$6,$7) on conflict (provider_message_id) do nothing returning *`,
    [ev.id, guest.id, text, input.source, now, eventNow(ctx, ev), messageId],
  );
  if (!inserted[0]) {
    const prev = (await ctx.db.query<ReplyLogRow>(`select * from reply_logs where provider_message_id = $1`, [messageId]))[0];
    await audit(ctx.db, { event_id: ev.id, guest_id: guest.id, action: "DUPLICATE_REPLY_IGNORED", reason: messageId });
    return {
      duplicate: true,
      reply_id: prev.id,
      processing_status: prev.processing_status,
      decision: prev.decision,
      parsed: prev.parsed_result,
      guest: await getGuest(ctx.db, guest.id),
      event: ev,
    };
  }
  const log = inserted[0];

  if (ev.event_status === "DRAFT") {
    await ctx.db.query(`update reply_logs set processing_status='REJECTED_NOT_STARTED', error_code='EVENT_NOT_STARTED', processed_at=$2 where id=$1`, [log.id, now]);
    throw new AppError("EVENT_NOT_STARTED", `Event ${ev.event_id} has not been started.`);
  }
  if (ev.event_status !== "ACTIVE" || !ev.closes_at || eventNow(ctx, ev) >= new Date(ev.closes_at)) {
    await ctx.db.query(`update reply_logs set processing_status='REJECTED_CLOSED', error_code='EVENT_ALREADY_CLOSED', processed_at=$2 where id=$1`, [log.id, now]);
    await audit(ctx.db, { event_id: ev.id, guest_id: guest.id, action: "LATE_REPLY_REJECTED", reason: "RSVP window closed" });
    throw new AppError("EVENT_ALREADY_CLOSED", `The RSVP window for ${ev.event_id} is closed; the reply was stored but not applied.`);
  }
  return processStoredReply(ctx, log.id);
}

/** Interpret and apply a stored reply. Used for first processing and for retries of transient AI failures. */
export async function processStoredReply(ctx: AppContext, replyId: string) {
  const { db } = ctx;
  const log = (await db.query<ReplyLogRow>(`select * from reply_logs where id = $1`, [replyId]))[0];
  if (!log || !log.guest_id || !log.event_id || log.raw_reply === null) throw new AppError("INVALID_REPLY", "Reply not found.");
  // Atomic claim: exactly one worker moves the reply to PROCESSING (stale locks recover after 5 min).
  const claimed = await db.query(
    `update reply_logs set attempts = attempts + 1, processing_status = 'PROCESSING', locked_at = $2
     where id = $1 and (processing_status in ('RECEIVED','FAILED') or (processing_status = 'PROCESSING' and locked_at < $3)) returning id`,
    [replyId, ctx.clock.now(), new Date(ctx.clock.now().getTime() - 5 * 60_000)],
  );
  if (!claimed[0]) throw new AppError("DUPLICATE_WEBHOOK", "Reply already processed or being processed.");
  // A newer reply from the same guest has already been applied: this older one must not override it.
  const newer = await db.query(
    `select 1 from reply_logs where guest_id = $1 and processing_status = 'PROCESSED' and seq > $2 limit 1`,
    [log.guest_id, log.seq],
  );
  if (newer[0]) {
    await db.query(`update reply_logs set processing_status = 'SUPERSEDED', processed_at = $2 where id = $1`, [log.id, ctx.clock.now()]);
    await audit(db, { event_id: log.event_id, guest_id: log.guest_id, action: "REPLY_SUPERSEDED", reason: "a newer reply was already applied" });
    throw new AppError("DUPLICATE_WEBHOOK", "A newer reply from this guest was already applied; this older reply was not.");
  }
  const ev = await getEventById(db, log.event_id);
  let guest = await getGuest(db, log.guest_id);

  // Budget guard (kill criterion for runaway AI cost).
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int as n from ai_calls where event_id = $1`, [ev.id]);
  if (n >= ctx.config.aiMaxCallsPerEvent) {
    await markFailed(ctx, log.id, guest, "AI_BUDGET_EXCEEDED");
    throw new AppError("AI_BUDGET_EXCEEDED", "The AI call budget for this event is exhausted; the host must review this reply.");
  }

  let result: Awaited<ReturnType<typeof parseRsvpReply>>;
  const t0 = Date.now();
  try {
    result = await parseRsvpReply(log.raw_reply, { is_clarification_response: guest.clarification_sent }, ctx.ai, ctx.config.aiConfidenceThreshold);
  } catch (e) {
    const err = isAppError(e) ? e : new AppError("AI_PARSE_FAILED", "Reply interpretation failed.");
    await db.query(`insert into ai_calls (event_id, guest_id, reply_log_id, provider, model, status, error_code, latency_ms) values ($1,$2,$3,$4,$5,'FAILED',$6,$7)`, [
      ev.id, guest.id, log.id, ctx.ai.name, ctx.config.aiProvider === "gemini" ? ctx.config.geminiModel : "rules-v1", err.code, Date.now() - t0,
    ]);
    await markFailed(ctx, log.id, guest, err.code, err.retryable);
    throw new AppError(err.code, err.message, { retryable: err.retryable, attempts: log.attempts + 1 });
  }
  const o = result.outcome;
  const cost = ((o.input_tokens ?? 0) * ctx.config.aiCostPerMInputUsd + (o.output_tokens ?? 0) * ctx.config.aiCostPerMOutputUsd) / 1_000_000;
  await db.query(
    `insert into ai_calls (event_id, guest_id, reply_log_id, provider, model, status, latency_ms, input_tokens, output_tokens, estimated_cost_usd) values ($1,$2,$3,$4,$5,'OK',$6,$7,$8,$9)`,
    [ev.id, guest.id, log.id, o.provider, o.model, o.latency_ms, o.input_tokens, o.output_tokens, o.provider === "gemini" ? cost : 0],
  );

  // Decisions are timestamped when the guest replied (not when a retry ran), preserving seating priority.
  const effNow = log.effective_received_at ? new Date(log.effective_received_at) : eventNow(ctx, ev);
  let sendClarification = false;
  guest = await db.tx(async (tx) => {
    const g = await getGuest(tx, guest.id);
    const updated = await applyDecision(tx, g, result.decision, effNow);
    sendClarification = updated.sendClarification;
    await tx.query(`update reply_logs set processing_status='PROCESSED', parsed_result=$2, decision=$3, cleaned_reply=null, processed_at=$4, error_code=null where id=$1`, [
      log.id, { ...result.parse, interpreter: o.provider, decision: result.decision }, result.decision.kind, ctx.clock.now(),
    ]);
    // Older replies still waiting for a retry are now obsolete.
    await tx.query(`update reply_logs set processing_status = 'SUPERSEDED' where guest_id = $1 and processing_status in ('FAILED','RECEIVED') and seq < $2`, [g.id, log.seq]);
    if (updated.guest.has_unprocessed_reply) await tx.query(`update guests set has_unprocessed_reply = false where id = $1`, [g.id]);
    return (await getGuest(tx, g.id));
  });

  if (sendClarification) await sendClarificationEmail(ctx, ev, guest);
  if ((result.decision.kind === "ATTEND" || result.decision.kind === "DECLINE") && !guest.do_not_contact)
    await sendConfirmation(ctx, ev, guest, log.id, result.decision.kind);
  return {
    duplicate: false,
    reply_id: log.id,
    processing_status: "PROCESSED",
    decision: result.decision.kind,
    parsed: { ...result.parse, interpreter: o.provider, decision: result.decision },
    guest: await getGuest(db, guest.id),
    event: ev,
  };
}

async function markFailed(ctx: AppContext, replyId: string, guest: GuestRow, code: string, retryable = false) {
  const stored = retryable && code === "AI_PARSE_FAILED" ? "AI_PARSE_FAILED_TRANSIENT" : code;
  await ctx.db.query(`update reply_logs set processing_status='FAILED', error_code=$2, processed_at=$3 where id=$1`, [replyId, stored, ctx.clock.now()]);
  // Suppress reminders: the guest did reply; a human or a retry will resolve it.
  await ctx.db.query(`update guests set has_unprocessed_reply = true, updated_at = now() where id = $1`, [guest.id]);
  await audit(ctx.db, { event_id: guest.event_id, guest_id: guest.id, action: "REPLY_PROCESSING_FAILED", reason: code, next: { retryable } });
}

/** Map an interpreted Decision onto guest state via the central transition service. */
async function applyDecision(db: AppContext["db"], g: GuestRow, d: Decision, now: Date): Promise<{ guest: GuestRow; sendClarification: boolean }> {
  const common = { reply_timestamp: now, has_unprocessed_reply: false };
  switch (d.kind) {
    case "UNSUBSCRIBE": {
      if (g.reply_status === "ATTENDING") {
        // Keep a confirmed attendance; just stop all contact.
        return { guest: await transitionGuest(db, g, { reply_status: "ATTENDING", ...common, do_not_contact: true }, "opt-out (attendance kept)"), sendClarification: false };
      }
      return {
        guest: await transitionGuest(
          db,
          g,
          { reply_status: "DECLINED", ...common, do_not_contact: true, plus_one_count: 0, party_size: 0, attendee_dietary_details: null, internal_reason: "OPTED_OUT", first_clear_reply_timestamp: g.first_clear_reply_timestamp ?? now },
          "guest asked not to be contacted",
        ),
        sendClarification: false,
      };
    }
    case "DECLINE":
      return {
        guest: await transitionGuest(
          db,
          g,
          { reply_status: "DECLINED", ...common, plus_one_count: 0, party_size: 0, attendee_dietary_details: null, internal_reason: g.do_not_contact ? "OPTED_OUT" : "EXPLICIT_DECLINE", first_clear_reply_timestamp: g.first_clear_reply_timestamp ?? now },
          "explicit decline",
        ),
        sendClarification: false,
      };
    case "ATTEND":
      return {
        guest: await transitionGuest(
          db,
          g,
          {
            reply_status: "ATTENDING",
            ...common,
            plus_one_count: d.plus_one_count,
            party_size: d.party_size,
            attendee_dietary_details: d.attendees,
            internal_reason: "CONFIRMED",
            first_clear_reply_timestamp: g.first_clear_reply_timestamp ?? now,
            attending_confirmed_at: g.reply_status === "ATTENDING" && g.attending_confirmed_at ? g.attending_confirmed_at : now,
          },
          "clear attendance",
        ),
        sendClarification: false,
      };
    case "AMBIGUOUS": {
      if (g.reply_status === "ATTENDING" || g.reply_status === "DECLINED") {
        // A clear answer already exists; an unclear follow-up never silently overrides it.
        await audit(db, { event_id: g.event_id, guest_id: g.id, action: "AMBIGUOUS_FOLLOWUP_KEPT_PREVIOUS", reason: d.reasons.join(","), next: { kept: g.reply_status } });
        await db.query(`update guests set has_unprocessed_reply = false, reply_timestamp = $2 where id = $1`, [g.id, now]);
        return { guest: await getGuest(db, g.id), sendClarification: false };
      }
      if (g.clarification_sent || g.reply_status === "AMBIGUOUS" || g.reply_status === "UNRESOLVED") {
        const next = g.reply_status === "UNRESOLVED" ? g : await transitionGuest(db, g, { reply_status: "UNRESOLVED", ...common, internal_reason: "UNRESOLVED_AFTER_CLARIFICATION" }, `still unclear after clarification: ${d.reasons.join(",")}`);
        return { guest: next, sendClarification: false };
      }
      const next = await transitionGuest(db, g, { reply_status: "AMBIGUOUS", ...common, internal_reason: "AWAITING_CLARIFICATION" }, `ambiguous: ${d.reasons.join(",")}`);
      return { guest: next, sendClarification: !g.do_not_contact };
    }
  }
}

/**
 * TOOL: send_confirmation
 * Description: The reply-back after a clear answer (attending or declining): what was recorded, in
 *   the guest's name. One per processed reply (key CONFIRMATION:<guest>:<reply>), never to an
 *   opted-out guest, never for an ambiguous reply (that gets the clarification instead).
 */
export async function sendConfirmation(ctx: AppContext, ev: EventRow, g: GuestRow, replyId: string, kind: "ATTEND" | "DECLINE") {
  const fresh = await getEventById(ctx.db, ev.id);
  if (fresh.event_status !== "ACTIVE" || g.do_not_contact) return { status: "SKIPPED" as const };
  const att = kind === "ATTEND" && g.party_size ? buildPartyAttendees(g.attendee_dietary_details ?? [], g.party_size - 1) : [];
  const dietary = att
    .map((a, i) => ({ who: i === 0 ? "You" : a.relation ? `Your ${a.relation}` : `Guest ${i}`, diet: attendeeLabel(a) }))
    .filter((d) => d.diet !== "Not specified" || att.length > 1);
  const t = confirmationEmail(fresh, g, kind, dietary);
  return dispatchEmail(ctx, {
    type: "CONFIRMATION",
    event: fresh,
    guest: g,
    recipient: g.email,
    subject: t.subject,
    body: t.body,
    replyTo: replyToAddress(ctx, g.response_token),
    idempotencyKey: `CONFIRMATION:${g.id}:${replyId}`,
  });
}

/**
 * TOOL: send_clarification
 * Description: Send the single clarification email for an ambiguous reply. The guest row flag
 *   clarification_sent is claimed atomically and the idempotency key is CLARIFICATION:<guest uuid>,
 *   so a guest can never receive two. Skipped for opted-out guests and closed windows.
 */
export async function sendClarificationEmail(ctx: AppContext, ev: EventRow, g: GuestRow) {
  const fresh = await getEventById(ctx.db, ev.id);
  if (fresh.event_status !== "ACTIVE" || g.do_not_contact) return { status: "SKIPPED" as const };
  const claimed = await ctx.db.query<GuestRow>(
    `update guests set clarification_sent = true, clarification_sent_at = $2 where id = $1 and clarification_sent = false and do_not_contact = false returning *`,
    [g.id, eventNow(ctx, fresh)],
  );
  if (!claimed[0]) return { status: "SKIPPED" as const };
  const t = clarificationEmail(fresh, g);
  const r = await dispatchEmail(ctx, {
    type: "CLARIFICATION",
    event: fresh,
    guest: claimed[0],
    recipient: g.email,
    subject: t.subject,
    body: t.body,
    replyTo: replyToAddress(ctx, g.response_token),
    idempotencyKey: `CLARIFICATION:${g.id}`,
  });
  if (r.status === "BLOCKED" || r.status === "FAILED_PERMANENT") {
    // The guest never received it: do not report them as "no response to clarification".
    await ctx.db.query(`update guests set clarification_sent = false, clarification_sent_at = null where id = $1`, [g.id]);
    await audit(ctx.db, { event_id: g.event_id, guest_id: g.id, action: "CLARIFICATION_NOT_DELIVERED", reason: r.status });
  }
  return r;
}
