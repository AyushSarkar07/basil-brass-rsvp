import { ok, route, type Params, requireReader } from "@/lib/http";
import { getEventByCode } from "@/lib/services/repo";
import { listEmails, listReplies } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/v1/events/:eventId/emails — outbound outbox and inbound replies. */
export const GET = route(async (ctx, req, { params }: Params<"eventId">) => {
  requireReader(ctx, req);
  const { eventId } = await params;
  const ev = await getEventByCode(ctx.db, eventId);
  return ok({ event_id: ev.event_id, mode: ctx.config.emailMode, outbound: await listEmails(ctx.db, ev.id), inbound: await listReplies(ctx.db, ev.id) });
});
