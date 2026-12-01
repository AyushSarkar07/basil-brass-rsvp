import { createHash } from "node:crypto";
import type { AppContext } from "@/lib/context";
import { validateEventWorkbook, WorkbookValidationError, type ValidatedWorkbook } from "@/lib/excel/validate";
import { dispatchEmail } from "./email/dispatch";
import { validationFailureEmail } from "./email/templates";
import { createEvent } from "./events";

/**
 * Validate-then-create. Validation completes before any side effect; on failure no event row
 * exists, no job exists, and no guest is emailed. The host (if a valid host email was readable)
 * receives a single failure notice.
 */
export async function uploadWorkbook(ctx: AppContext, bytes: Uint8Array, filename: string | null, opts: { replace?: boolean; validateOnly?: boolean } = {}) {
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
  if (opts.validateOnly) return { wb, event: null };
  const event = await createEvent(ctx, wb, filename, { replace: opts.replace });
  return { wb, event };
}
