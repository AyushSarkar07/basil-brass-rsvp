import { AppError } from "@/lib/errors";
import { ok, requireDemo, route, type Params } from "@/lib/http";
import { eventNow, getEventByCode } from "@/lib/services/repo";
import { advanceEventClock } from "@/lib/services/scheduler";
import { getEventStatus } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** DEMO ONLY. Jump simulated time to the RSVP deadline; the scheduler runs remaining reminders and closing. */
export const POST = route(async (ctx, req, { params }: Params<"eventId">) => {
  requireDemo(ctx);
  const { eventId } = await params;
  const ev = await getEventByCode(ctx.db, eventId);
  if (ev.event_status !== "ACTIVE" || !ev.closes_at) throw new AppError("EVENT_NOT_STARTED", `Event is ${ev.event_status}; nothing to close.`);
  const minutes = Math.max(1, Math.ceil((new Date(ev.closes_at).getTime() - eventNow(ctx, ev).getTime()) / 60_000));
  const run = await advanceEventClock(ctx, ev, minutes);
  return ok({ advanced_minutes: minutes, scheduler: run, ...(await getEventStatus(ctx, eventId)) });
});
