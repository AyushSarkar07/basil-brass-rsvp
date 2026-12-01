import { WorkbookValidationError } from "@/lib/excel/validate";
import { AppError } from "@/lib/errors";
import { fail, ok, rateLimit, requireAdmin, route } from "@/lib/http";
import { uploadWorkbook } from "@/lib/services/upload";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/v1/events/upload — multipart form, file field `file` (.xlsx). Validates and creates a DRAFT event. */
export const POST = route(async (ctx, req) => {
  rateLimit(req, "upload", 120);
  requireAdmin(ctx, req);
  const url = new URL(req.url);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new AppError("INVALID_FILE", "Send multipart/form-data with the workbook in a field named 'file'.");
  }
  const file = form.get("file");
  if (!file || typeof file === "string") throw new AppError("INVALID_FILE", "No file was uploaded in the 'file' field.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const validateOnly = [form.get("validate_only"), url.searchParams.get("validate_only")].some((v) => v === "true" || v === "1");
  try {
    const { wb, event } = await uploadWorkbook(ctx, bytes, file.name || null, { validateOnly });
    return ok(
      {
        event: {
          event_id: wb.event.event_id,
          event_name: wb.event.event_name,
          venue_capacity: wb.event.venue_capacity,
          total_guests: wb.guests.length,
          host_email: wb.event.host_email,
          reminder_gap_minutes: wb.event.reminder_gap_minutes,
          rsvp_window_minutes: wb.event.rsvp_window_minutes,
          event_status: event ? event.event_status : null,
        },
        guests: wb.guests.map((g) => ({ guest_id: g.guest_id, name: g.name, email: g.email, vip: g.vip })),
        warnings: event?.replaced_previous
          ? [...wb.warnings, `An earlier ${event.replaced_previous} instance of ${wb.event.event_id} was replaced (mock mode only; live mode rejects this with DUPLICATE_EVENT).`]
          : wb.warnings,
        replaced_previous: event?.replaced_previous ?? null,
        status: "validated",
        message: validateOnly ? "Workbook validated successfully (not saved)" : "Workbook validated successfully",
        next: validateOnly ? null : `POST /api/v1/events/${encodeURIComponent(wb.event.event_id)}/start`,
      },
      validateOnly ? 200 : 201,
    );
  } catch (e) {
    if (e instanceof WorkbookValidationError) {
      return Response.json(
        { ok: false, error: e.toJSON(), host_notified: (e as WorkbookValidationError & { hostNotified?: boolean }).hostNotified ?? false, emails_sent_to_guests: 0 },
        { status: e.status, headers: { "cache-control": "no-store" } },
      );
    }
    return fail(e);
  }
});
