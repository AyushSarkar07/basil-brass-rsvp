/**
 * Structured, typed errors. Every failure carries a code, a clear message,
 * whether a retry is permitted, the attempts made, and the next action.
 * Errors are never converted into successful results.
 */
export const ERROR_CODES = {
  INVALID_FILE: { status: 400, retryable: false, next: "Upload a valid .xlsx workbook using the sample template." },
  MISSING_SHEET: { status: 422, retryable: false, next: "Add the missing sheet (Guests and Event) and upload again." },
  MISSING_COLUMN: { status: 422, retryable: false, next: "Add the missing column header and upload again." },
  EMPTY_GUEST_LIST: { status: 422, retryable: false, next: "Add at least one guest row and upload again." },
  MISSING_GUEST_EMAIL: { status: 422, retryable: false, next: "Fill in the guest email address and upload again." },
  INVALID_GUEST_EMAIL: { status: 422, retryable: false, next: "Correct the guest email address and upload again." },
  MISSING_GUEST_ID: { status: 422, retryable: false, next: "Fill in the guest ID and upload again." },
  MISSING_GUEST_NAME: { status: 422, retryable: false, next: "Fill in the guest name and upload again." },
  DUPLICATE_GUEST_ID: { status: 422, retryable: false, next: "Make every guest_id unique and upload again." },
  INVALID_VIP_VALUE: { status: 422, retryable: false, next: "Use Yes or No in the vip column and upload again." },
  MISSING_HOST_EMAIL: { status: 422, retryable: false, next: "Fill in a valid host_email and upload again." },
  INVALID_EVENT_DETAILS: { status: 422, retryable: false, next: "Correct the Event sheet values and upload again." },
  DUPLICATE_EVENT: { status: 409, retryable: false, next: "Use a new event_id; this event has already been started." },
  EVENT_NOT_FOUND: { status: 404, retryable: false, next: "Check the event ID." },
  GUEST_NOT_FOUND: { status: 404, retryable: false, next: "Check the guest ID or response token." },
  EVENT_NOT_STARTED: { status: 409, retryable: false, next: "Start the event before sending replies or finalising." },
  EVENT_ALREADY_STARTED: { status: 409, retryable: false, next: "No action needed; invitations were already sent." },
  EVENT_ALREADY_CLOSED: { status: 409, retryable: false, next: "The RSVP window is closed; forward this reply to the host." },
  INVALID_REPLY: { status: 400, retryable: false, next: "Send a non-empty reply text with a guest identifier." },
  INVALID_REQUEST: { status: 400, retryable: false, next: "Correct the request body and try again." },
  AI_PARSE_FAILED: { status: 502, retryable: true, next: "The reply is stored; it will be retried or can be reviewed by the host." },
  AI_BUDGET_EXCEEDED: { status: 429, retryable: false, next: "AI budget for this event is exhausted; host must review remaining replies." },
  EMAIL_SEND_FAILED: { status: 502, retryable: true, next: "The email is queued for retry by the scheduler." },
  RECIPIENT_NOT_ALLOWED: { status: 403, retryable: false, next: "Emails may only go to the event's guests or host." },
  WEBHOOK_AUTH_FAILED: { status: 401, retryable: false, next: "Check the webhook signing secret." },
  DUPLICATE_WEBHOOK: { status: 200, retryable: false, next: "No action needed; this message was already processed." },
  UNAUTHORIZED: { status: 401, retryable: false, next: "Provide a valid bearer token." },
  DEMO_DISABLED: { status: 403, retryable: false, next: "Demo tools are only available when EMAIL_MODE=mock." },
  RATE_LIMITED: { status: 429, retryable: true, next: "Wait a minute and try again." },
  DATABASE_ERROR: { status: 503, retryable: true, next: "Retry shortly; no partial changes were committed." },
  SCHEDULER_FAILURE: { status: 500, retryable: true, next: "The job will be retried on the next scheduler run." },
  CAPACITY_ALLOCATION_FAILED: { status: 500, retryable: false, next: "Finalisation stopped; host review required." },
  INTERNAL_ERROR: { status: 500, retryable: false, next: "Check the server logs." },
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface ErrorDetail {
  row?: number;
  column?: string;
  sheet?: string;
  guest_id?: string;
  value?: string;
  message: string;
  code?: ErrorCode;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly status: number;
  readonly attempts: number;
  readonly nextAction: string;
  readonly details?: ErrorDetail[];

  constructor(code: ErrorCode, message: string, opts: { attempts?: number; details?: ErrorDetail[]; retryable?: boolean } = {}) {
    super(message);
    this.name = "AppError";
    const def = ERROR_CODES[code];
    this.code = code;
    this.status = def.status;
    this.retryable = opts.retryable ?? def.retryable;
    this.attempts = opts.attempts ?? 1;
    this.nextAction = def.next;
    this.details = opts.details;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      attempts: this.attempts,
      next_action: this.nextAction,
      ...(this.details && this.details.length ? { details: this.details } : {}),
    };
  }
}

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}

/** Map unknown errors (e.g. driver failures) into a safe structured error. Never leaks secrets. */
export function toAppError(e: unknown): AppError {
  if (isAppError(e)) return e;
  const msg = e instanceof Error ? e.message : String(e);
  const looksDb = /ECONNREFUSED|connection|database|relation|postgres|timeout|ENOTFOUND|PGlite/i.test(msg);
  if (looksDb) return new AppError("DATABASE_ERROR", "The database is unavailable or returned an error.");
  return new AppError("INTERNAL_ERROR", "An unexpected error occurred.");
}
