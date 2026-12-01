import { ok, route, requireReader } from "@/lib/http";
import { publicEvent } from "@/lib/services/status";
import type { EventRow } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/v1/events — list events (most recent first) with headline counts. */
export const GET = route(async (ctx, req) => {
  requireReader(ctx, req);
  const rows = await ctx.db.query<EventRow & { attending: number; seats: number; pending: number }>(
    `select e.*,
       (select count(*)::int from guests g where g.event_id = e.id and g.reply_status = 'ATTENDING') as attending,
       (select coalesce(sum(party_size),0)::int from guests g where g.event_id = e.id and g.reply_status = 'ATTENDING') as seats,
       (select count(*)::int from guests g where g.event_id = e.id and g.reply_status = 'PENDING') as pending
     from events e order by e.created_at desc limit 100`,
  );
  return ok({
    events: rows.map((r) => ({ ...publicEvent(ctx, r), attending_guests: r.attending, attending_seats: r.seats, pending_guests: r.pending })),
    mode: { email: ctx.config.emailMode, ai: ctx.config.aiProvider, database: ctx.db.kind },
  });
});
