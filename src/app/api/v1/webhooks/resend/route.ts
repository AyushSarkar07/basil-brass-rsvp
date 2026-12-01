import { AppError, isAppError } from "@/lib/errors";
import { fail, ok, rateLimit, route } from "@/lib/http";
import { extractToken, verifySvix } from "@/lib/services/inbound";
import { receiveRsvpReply } from "@/lib/services/replies";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/v1/webhooks/resend — Resend inbound (`email.received`), Svix-signed.
 * NOTE: implemented against Resend's documented format; not verified against a live Resend account.
 */
export const POST = route(async (ctx, req) => {
  rateLimit(req, "webhook", 600);
  const raw = await req.text();
  const svixId = verifySvix(ctx.config.resendWebhookSecret, req.headers, raw);
  let evt: { type?: string; data?: Record<string, unknown> };
  try {
    evt = JSON.parse(raw);
  } catch {
    throw new AppError("INVALID_REPLY", "Invalid JSON.");
  }
  if (evt.type !== "email.received" || !evt.data) return ok({ ignored: true });
  const d = evt.data;
  const token = extractToken(d.to);
  if (!token) return ok({ accepted: false, error: { code: "GUEST_NOT_FOUND", message: "No rsvp+<token> address." } });
  let text = typeof d.text === "string" ? d.text : null;
  const emailId = typeof d.email_id === "string" ? d.email_id : null;
  if (!text && emailId && ctx.config.resendApiKey) {
    const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
      headers: { authorization: `Bearer ${ctx.config.resendApiKey}` },
    });
    if (!res.ok) throw new AppError("DATABASE_ERROR", "Could not fetch inbound email body; provider will retry.", { retryable: true });
    text = ((await res.json()) as { text?: string }).text ?? null;
  }
  if (!text) return ok({ accepted: false, error: { code: "INVALID_REPLY", message: "Inbound email has no text body." } });
  try {
    const r = await receiveRsvpReply(ctx, { token, text, provider_message_id: `resend:${emailId ?? svixId}`, source: "webhook" });
    return ok({ duplicate: r.duplicate, decision: r.decision });
  } catch (e) {
    if (isAppError(e) && !e.retryable) return ok({ accepted: false, error: e.toJSON() });
    return fail(e);
  }
});
