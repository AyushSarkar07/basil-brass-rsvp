import { ok, rateLimit, requireAdmin, route, type Params } from "@/lib/http";
import { startEvent } from "@/lib/services/events";
import { getEventStatus } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/v1/events/:eventId/start — send invitations and schedule reminders + closing. */
export const POST = route(async (ctx, req, { params }: Params<"eventId">) => {
  rateLimit(req, "start", 120);
  requireAdmin(ctx, req);
  const { eventId } = await params;
  await startEvent(ctx, eventId);
  return ok({ message: "Event started; invitations sent", ...(await getEventStatus(ctx, eventId)) });
});
