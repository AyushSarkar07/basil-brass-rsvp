import { z } from "zod";
import { AppError, isAppError } from "@/lib/errors";
import { fail, ok, rateLimit, route } from "@/lib/http";
import { extractToken, verifyGeneric } from "@/lib/services/inbound";
import { receiveRsvpReply } from "@/lib/services/replies";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({
  message_id: z.string().min(1).max(300),
  to: z.union([z.string(), z.array(z.string())]),
  from: z.string().optional(),
  subject: z.string().optional(),
  text: z.string(),
});

/**
 * POST /api/v1/webhooks/inbound — generic signed inbound email.
 * Headers: x-bb-timestamp (unix seconds), x-bb-signature: sha256=HMAC_SHA256(secret, `${ts}.${rawBody}`).
 */
export const POST = route(async (ctx, req) => {
  rateLimit(req, "webhook", 600);
  const raw = await req.text();
  verifyGeneric(ctx.config.inboundWebhookSecret, req.headers, raw);
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(JSON.parse(raw));
  } catch {
    throw new AppError("INVALID_REPLY", "Webhook body must be { message_id, to, text }.");
  }
  const token = extractToken(body.to);
  if (!token) throw new AppError("GUEST_NOT_FOUND", "No rsvp+<token> recipient address found.");
  try {
    const r = await receiveRsvpReply(ctx, { token, text: body.text, provider_message_id: `generic:${body.message_id}`, source: "webhook" });
    return ok({ duplicate: r.duplicate, ...(r.duplicate ? { code: "DUPLICATE_WEBHOOK" } : {}), decision: r.decision, processing_status: r.processing_status });
  } catch (e) {
    // Permanent business outcomes are acknowledged (200) so the provider does not retry forever;
    // the reply is stored and visible to the host.
    if (isAppError(e) && !e.retryable && e.code !== "WEBHOOK_AUTH_FAILED") return ok({ accepted: false, error: e.toJSON() });
    return fail(e);
  }
});
