import { ok, rateLimit, requireAdmin, route, type Params } from "@/lib/http";
import { closeAndFinalizeEvent, notificationDelivery } from "@/lib/services/finalize";
import { getEventByCode } from "@/lib/services/repo";
import { runDueJobs } from "@/lib/services/scheduler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/v1/events/:eventId/finalize — close the RSVP window now (if still open), escalate VIPs,
 * allocate seats, notify waitlist, and email the final report once. Idempotent.
 */
export const POST = route(async (ctx, req, { params }: Params<"eventId">) => {
  rateLimit(req, "finalize", 120);
  requireAdmin(ctx, req);
  const { eventId } = await params;
  const ev = await getEventByCode(ctx.db, eventId);
  if (ev.event_status === "ACTIVE") await runDueJobs(ctx, { eventId: ev.id }); // anything already due first
  const r = await closeAndFinalizeEvent(ctx, ev.id, { early: true, actor: "host" });
  return ok({
    already_finalized: r.alreadyFinalized,
    event_status: r.event.event_status,
    total_headcount: r.report.total_headcount,
    notifications: await notificationDelivery(ctx, r.event.id),
    report_text: r.report.text,
    report: r.report,
  });
});
