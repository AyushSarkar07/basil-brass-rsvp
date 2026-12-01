import { z } from "zod";
import { AppError } from "@/lib/errors";
import { ok, readJson, requireDemo, route, type Params } from "@/lib/http";
import { receiveRsvpReply } from "@/lib/services/replies";
import { publicGuest } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** DEMO ONLY. POST { guest_id, text } — simulate an inbound guest email. */
export const POST = route(async (ctx, req, { params }: Params<"eventId">) => {
  requireDemo(ctx);
  const { eventId } = await params;
  const b = z.object({ guest_id: z.string().min(1).max(60), text: z.string().min(1).max(10000), message_id: z.string().max(300).optional() }).safeParse(await readJson(req));
  if (!b.success) throw new AppError("INVALID_REPLY", "Body must be { guest_id, text }.");
  const r = await receiveRsvpReply(ctx, {
    event_code: eventId,
    guest_code: b.data.guest_id,
    text: b.data.text,
    provider_message_id: b.data.message_id ?? `demo:${crypto.randomUUID()}`,
    source: "demo",
  });
  return ok({ duplicate: r.duplicate, decision: r.decision, interpretation: r.parsed, guest: publicGuest(r.guest) });
});
