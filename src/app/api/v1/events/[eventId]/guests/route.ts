import { ok, route, type Params, requireReader } from "@/lib/http";
import { getEventByCode, listGuests } from "@/lib/services/repo";
import { publicGuest } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/v1/events/:eventId/guests — guest records in spreadsheet order. */
export const GET = route(async (ctx, req, { params }: Params<"eventId">) => {
  requireReader(ctx, req);
  const { eventId } = await params;
  const ev = await getEventByCode(ctx.db, eventId);
  return ok({ event_id: ev.event_id, guests: (await listGuests(ctx.db, ev.id)).map(publicGuest) });
});
