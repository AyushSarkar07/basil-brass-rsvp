import { AppError } from "@/lib/errors";
import { ok, route, type Params, requireReader } from "@/lib/http";
import { reportToCsv, type FinalReport } from "@/lib/services/report";
import { getEventByCode } from "@/lib/services/repo";
import { runDueJobs } from "@/lib/services/scheduler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/v1/events/:eventId/report?format=json|text|csv — the stored final report. */
export const GET = route(async (ctx, req, { params }: Params<"eventId">) => {
  requireReader(ctx, req);
  const { eventId } = await params;
  let ev = await getEventByCode(ctx.db, eventId);
  if (ev.event_status === "ACTIVE" || ev.event_status === "CLOSING") {
    await runDueJobs(ctx, { eventId: ev.id });
    ev = await getEventByCode(ctx.db, eventId);
  }
  if (ev.event_status !== "CLOSED" || !ev.report_text)
    throw new AppError("EVENT_NOT_STARTED", `The final report for ${ev.event_id} is not available until the event is finalised (status ${ev.event_status}).`, { retryable: true });
  const format = new URL(req.url).searchParams.get("format") ?? "json";
  const safeName = ev.event_id.replace(/[^A-Za-z0-9._-]/g, "_");
  if (format === "text")
    return new Response(ev.report_text, { headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": `inline; filename="${safeName}-final-report.txt"` } });
  if (format === "csv")
    return new Response(reportToCsv(ev.report_json as FinalReport), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${safeName}-final-report.csv"` } });
  const report = ev.report_json as FinalReport;
  return ok({ event_id: ev.event_id, total_headcount: report.total_headcount, report_text: ev.report_text, report });
});
