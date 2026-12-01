import { createHash } from "node:crypto";
import type { AppContext } from "@/lib/context";
import { validateEventWorkbook, WorkbookValidationError, type ValidatedWorkbook } from "@/lib/excel/validate";
import { dispatchEmail, isReservedDomain } from "./email/dispatch";
import { validationFailureEmail } from "./email/templates";
import { createEvent } from "./events";

/**
 * Validate-then-create. Validation completes before any side effect; on failure no event row
 * exists, no job exists, and no guest is emailed. The host (if a valid host email was readable)
 * receives a single failure notice.
 */
export async function uploadWorkbook(ctx: AppContext, bytes: Uint8Array, filename: string | null, opts: { validateOnly?: boolean } = {}) {
  let wb: ValidatedWorkbook;
  try {
    wb = await validateEventWorkbook(bytes, filename ?? undefined);
  } catch (e) {
    if (e instanceof WorkbookValidationError && e.hostEmail && !opts.validateOnly) {
      const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
      const t = validationFailureEmail(e.eventCode, filename, e.details ?? [{ message: e.message }]);
      const r = await dispatchEmail(ctx, {
        type: "VALIDATION_FAILURE",
        event: null,
        guest: null,
        recipient: e.hostEmail,
        hostEmailOverride: e.hostEmail,
        eventCode: e.eventCode,
        subject: t.subject,
        body: t.body,
        idempotencyKey: `VALIDATION_FAILURE:${digest}`,
      }).catch(() => null);
      (e as WorkbookValidationError & { hostNotified?: boolean }).hostNotified = r?.status === "SENT";
    }
    throw e;
  }
  if (ctx.config.emailMode === "live") {
    // Live mode sends real email: refuse workbooks whose addresses can never reach a person.
    const bad = [
      ...wb.guests.filter((g) => isReservedDomain(g.email)).map((g) => ({ sheet: "Guests", row: g.row, column: "email", guest_id: g.guest_id, value: g.email, message: `Guest ${g.guest_id} has a test address (${g.email}) that cannot receive email`, code: "INVALID_GUEST_EMAIL" as const })),
      ...(isReservedDomain(wb.event.host_email) ? [{ sheet: "Event", row: 2, column: "host_email", value: wb.event.host_email, message: `Host email ${wb.event.host_email} is a test address that cannot receive email`, code: "MISSING_HOST_EMAIL" as const }] : []),
    ];
    if (bad.length) throw new WorkbookValidationError(bad[0].code, `${bad[0].message}. Live mode only sends to real mailboxes.${bad.length > 1 ? ` ${bad.length - 1} more.` : ""}`, bad, null, wb.event.event_id);
  }
  if (opts.validateOnly) return { wb, event: null };
  const event = await createEvent(ctx, wb, filename);
  return { wb, event };
}
