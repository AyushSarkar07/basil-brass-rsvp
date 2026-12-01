import { ok, route, type Params, requireReader } from "@/lib/http";
import { getEventByCode } from "@/lib/services/repo";
import { listAudit } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/v1/events/:eventId/audit — most recent 200 audit entries. */
export const GET = route(async (ctx, req, { params }: Params<"eventId">) => {
  requireReader(ctx, req);
  const { eventId } = await params;
  const ev = await getEventByCode(ctx.db, eventId);
  return ok({ event_id: ev.event_id, audit: await listAudit(ctx.db, ev.id) });
});
