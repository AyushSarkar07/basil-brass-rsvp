import { ok, route, type Params, requireReader } from "@/lib/http";
import { getEventByCode } from "@/lib/services/repo";
import { getMetrics } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route(async (ctx, req, { params }: Params<"eventId">) => {
  requireReader(ctx, req);
  const { eventId } = await params;
  const ev = await getEventByCode(ctx.db, eventId);
  return ok({ event_id: ev.event_id, metrics: await getMetrics(ctx.db, ev.id) });
});
