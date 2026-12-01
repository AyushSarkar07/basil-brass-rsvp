import { z } from "zod";
import { AppError } from "@/lib/errors";
import { ok, readJson, requireDemo, route, type Params } from "@/lib/http";
import { getEventByCode } from "@/lib/services/repo";
import { advanceEventClock } from "@/lib/services/scheduler";
import { getEventStatus } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** DEMO ONLY (mock mode). POST { minutes } — advance this event's simulated clock and run due jobs. */
export const POST = route(async (ctx, req, { params }: Params<"eventId">) => {
  requireDemo(ctx);
  const { eventId } = await params;
  const b = z.object({ minutes: z.number().int().min(1).max(240) }).safeParse(await readJson(req));
  if (!b.success) throw new AppError("INVALID_REQUEST", "Body must be { minutes: 1..240 }.");
  const ev = await getEventByCode(ctx.db, eventId);
  if (ev.event_status === "DRAFT") throw new AppError("EVENT_NOT_STARTED", "Start the event first.");
  const run = await advanceEventClock(ctx, ev, b.data.minutes);
  return ok({ advanced_minutes: b.data.minutes, scheduler: run, ...(await getEventStatus(ctx, eventId)) });
});
