import { ok, requireDemo, route, type Params } from "@/lib/http";
import { audit, getEventByCode } from "@/lib/services/repo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** DEMO ONLY. Delete a demo event and all its records so the scenario can be re-run. */
export const POST = route(async (ctx, req, { params }: Params<"eventId">) => {
  requireDemo(ctx);
  const { eventId } = await params;
  const ev = await getEventByCode(ctx.db, eventId);
  await ctx.db.query(`delete from events where id = $1`, [ev.id]);
  await audit(ctx.db, { action: "DEMO_EVENT_DELETED", previous: { event_id: ev.event_id }, actor: "demo" });
  return ok({ deleted: ev.event_id });
});
