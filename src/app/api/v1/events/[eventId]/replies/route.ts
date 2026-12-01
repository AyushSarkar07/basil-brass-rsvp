import { z } from "zod";
import { AppError } from "@/lib/errors";
import { ok, rateLimit, readJson, requireAdmin, route, type Params } from "@/lib/http";
import { receiveRsvpReply } from "@/lib/services/replies";
import { publicGuest } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({
  guest_id: z.string().min(1).max(60).optional(),
  token: z.string().min(8).max(100).optional(),
  text: z.string(),
  message_id: z.string().min(1).max(300).optional(),
});

/**
 * POST /api/v1/events/:eventId/replies — process an inbound reply (API equivalent of the email webhook).
 * Body: { guest_id | token, text, message_id? }. Repeating a message_id never reprocesses.
 */
export const POST = route(async (ctx, req, { params }: Params<"eventId">) => {
  rateLimit(req, "reply", 600);
  requireAdmin(ctx, req);
  const { eventId } = await params;
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) throw new AppError("INVALID_REPLY", "Body must be { guest_id or token, text, message_id? }.");
  const b = parsed.data;
  if (!b.guest_id && !b.token) throw new AppError("INVALID_REPLY", "Provide guest_id or token.");
  const r = await receiveRsvpReply(ctx, {
    event_code: eventId,
    guest_code: b.guest_id ?? null,
    token: b.guest_id ? null : b.token ?? null,
    text: b.text,
    provider_message_id: b.message_id ?? null,
    source: "api",
  });
  if (b.token && r.event.event_id.toUpperCase() !== eventId.toUpperCase()) throw new AppError("GUEST_NOT_FOUND", "Token does not belong to this event.");
  return ok({
    duplicate: r.duplicate,
    ...(r.duplicate ? { code: "DUPLICATE_WEBHOOK" } : {}),
    reply_id: r.reply_id,
    processing_status: r.processing_status,
    decision: r.decision,
    interpretation: r.parsed,
    guest: publicGuest(r.guest),
  });
});
