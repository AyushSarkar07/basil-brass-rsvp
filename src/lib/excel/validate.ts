import ExcelJS from "exceljs";
import { AppError, type ErrorCode, type ErrorDetail } from "@/lib/errors";

/**
 * TOOL: validate_event_workbook
 * Description: Parse and fully validate an uploaded .xlsx guest workbook (Guests + Event sheets).
 * Input: raw file bytes (≤ 5 MB) and optional filename.
 * Output: ValidatedWorkbook on success; throws AppError with row/column details on failure.
 * Error codes: INVALID_FILE, MISSING_SHEET, MISSING_COLUMN, EMPTY_GUEST_LIST, MISSING_GUEST_ID,
 *   MISSING_GUEST_NAME, MISSING_GUEST_EMAIL, INVALID_GUEST_EMAIL, INVALID_VIP_VALUE, DUPLICATE_GUEST_ID,
 *   MISSING_HOST_EMAIL, INVALID_EVENT_DETAILS.
 * Retry: not permitted (bad data is permanent). Side effects: none. Safe to call twice: yes.
 */

export const GUEST_COLUMNS = ["guest_id", "name", "email", "vip"] as const;
export const EVENT_COLUMNS = [
  "event_id",
  "event_name",
  "venue_capacity",
  "host_email",
  "reminder_gap_minutes",
  "rsvp_window_minutes",
] as const;

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_GUESTS = 2000;
export const MAX_RSVP_WINDOW_MINUTES = 120;

export interface ValidatedGuest {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
  row: number;
  row_index: number;
}

export interface ValidatedEvent {
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
}

export interface ValidatedWorkbook {
  event: ValidatedEvent;
  guests: ValidatedGuest[];
  warnings: string[];
}

export class WorkbookValidationError extends AppError {
  /** Best-effort host/event info so the host can be informed of the failure. */
  readonly hostEmail: string | null;
  readonly eventCode: string | null;
  constructor(code: ErrorCode, message: string, details: ErrorDetail[], hostEmail: string | null, eventCode: string | null) {
    super(code, message, { details });
    this.hostEmail = hostEmail;
    this.eventCode = eventCode;
  }
}

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;

export function isValidEmail(v: string): boolean {
  return v.length <= 254 && EMAIL_RE.test(v) && !v.includes("..");
}

export function normalizeEmail(v: string): string {
  return v.trim().toLowerCase();
}

/** Convert any ExcelJS cell value to a trimmed string ('' when blank). */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v.replace(/ /g, " ").trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join("").trim();
    if ("result" in o) return cellText(o.result);
    if ("text" in o) {
      const t = cellText(o.text);
      if (t) return t;
    }
    if (typeof o.hyperlink === "string") return o.hyperlink.replace(/^mailto:/i, "").trim();
    if ("error" in o) return "";
  }
  return String(v).trim();
}

function normHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function parseVip(v: string): boolean | null {
  const s = v.trim().toLowerCase();
  if (["yes", "y", "true", "1", "vip"].includes(s)) return true;
  if (["no", "n", "false", "0"].includes(s)) return false;
  return null;
}

function parseInteger(v: string): number | null {
  const s = v.trim();
  if (!/^-?\d+(\.0+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

interface SheetTable {
  headers: Map<string, number>; // normalized header -> column number
  rows: { row: number; values: Map<string, string> }[];
}

function readTable(ws: ExcelJS.Worksheet): SheetTable {
  const headers = new Map<string, number>();
  const headerRow = ws.getRow(1);
  headerRow.eachCell({ includeEmpty: false }, (cell, col) => {
    const h = normHeader(cellText(cell.value));
    if (h && !headers.has(h)) headers.set(h, col);
  });
  const rows: SheetTable["rows"] = [];
  const last = Math.min(ws.rowCount, MAX_GUESTS + 50);
  for (let r = 2; r <= last; r++) {
    const row = ws.getRow(r);
    const values = new Map<string, string>();
    let any = false;
    for (const [h, col] of headers) {
      const t = cellText(row.getCell(col).value);
      values.set(h, t);
      if (t) any = true;
    }
    if (any) rows.push({ row: r, values });
  }
  return { headers, rows };
}

function findSheet(wb: ExcelJS.Workbook, names: string[]): ExcelJS.Worksheet | undefined {
  return wb.worksheets.find((w) => names.includes(w.name.trim().toLowerCase()));
}

const PRIORITY: ErrorCode[] = [
  "INVALID_FILE",
  "MISSING_SHEET",
  "MISSING_COLUMN",
  "EMPTY_GUEST_LIST",
  "INVALID_EVENT_DETAILS",
  "MISSING_HOST_EMAIL",
  "MISSING_GUEST_ID",
  "MISSING_GUEST_NAME",
  "MISSING_GUEST_EMAIL",
  "INVALID_GUEST_EMAIL",
  "INVALID_VIP_VALUE",
  "DUPLICATE_GUEST_ID",
];

export async function validateEventWorkbook(bytes: Uint8Array | ArrayBuffer, filename?: string): Promise<ValidatedWorkbook> {
  const buf = Buffer.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes);
  const fail = (code: ErrorCode, message: string, details: ErrorDetail[] = [], host: string | null = null, ev: string | null = null) =>
    new WorkbookValidationError(code, message, details.length ? details : [{ message, code }], host, ev);

  if (buf.length === 0) throw fail("INVALID_FILE", "The uploaded file is empty.");
  if (buf.length > MAX_FILE_BYTES) throw fail("INVALID_FILE", `The file exceeds the ${MAX_FILE_BYTES / 1024 / 1024} MB limit.`);
  if (filename && !/\.xlsx$/i.test(filename.trim())) throw fail("INVALID_FILE", "Only .xlsx Excel workbooks are accepted.");
  // .xlsx is a ZIP container; reject anything else before parsing.
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw fail("INVALID_FILE", "The file is not a readable .xlsx Excel workbook.");

  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  } catch {
    throw fail("INVALID_FILE", "The file is not a readable .xlsx Excel workbook.");
  }

  const guestsWs = findSheet(wb, ["guests", "guest"]);
  const eventWs = findSheet(wb, ["event", "events"]);
  const sheetErrors: ErrorDetail[] = [];
  if (!guestsWs) sheetErrors.push({ sheet: "Guests", message: "The workbook has no 'Guests' sheet.", code: "MISSING_SHEET" });
  if (!eventWs) sheetErrors.push({ sheet: "Event", message: "The workbook has no 'Event' sheet.", code: "MISSING_SHEET" });
  if (sheetErrors.length) throw fail("MISSING_SHEET", sheetErrors.map((e) => e.message).join(" "), sheetErrors);

  const errors: ErrorDetail[] = [];
  const warnings: string[] = [];
  const gt = readTable(guestsWs!);
  const et = readTable(eventWs!);

  for (const c of GUEST_COLUMNS)
    if (!gt.headers.has(c)) errors.push({ sheet: "Guests", row: 1, column: c, message: `Guests sheet is missing the '${c}' column.`, code: "MISSING_COLUMN" });
  for (const c of EVENT_COLUMNS)
    if (!et.headers.has(c)) errors.push({ sheet: "Event", row: 1, column: c, message: `Event sheet is missing the '${c}' column.`, code: "MISSING_COLUMN" });

  // ---- Event sheet ----
  let event: ValidatedEvent | null = null;
  let hostForNotice: string | null = null;
  let eventCodeForNotice: string | null = null;
  if (!errors.some((e) => e.sheet === "Event")) {
    if (et.rows.length === 0) {
      errors.push({ sheet: "Event", row: 2, message: "The Event sheet has no event row.", code: "INVALID_EVENT_DETAILS" });
    } else if (et.rows.length > 1) {
      errors.push({
        sheet: "Event",
        row: et.rows[1].row,
        message: `The Event sheet must contain exactly one event row; found ${et.rows.length}.`,
        code: "INVALID_EVENT_DETAILS",
      });
    } else {
      const { row, values } = et.rows[0];
      const get = (c: string) => values.get(c) ?? "";
      const evErr = (column: string, message: string, code: ErrorCode = "INVALID_EVENT_DETAILS") =>
        errors.push({ sheet: "Event", row, column, value: get(column), message, code });

      const eventId = get("event_id");
      if (!eventId) evErr("event_id", "Event ID is missing.");
      else if (eventId.length > 40 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(eventId))
        evErr("event_id", "Event ID may only contain letters, digits, '.', '_' and '-' (max 40 characters).");
      else eventCodeForNotice = eventId;

      const eventName = get("event_name");
      if (!eventName) evErr("event_name", "Event name is missing.");
      else if (eventName.length > 200) evErr("event_name", "Event name is longer than 200 characters.");

      const cap = parseInteger(get("venue_capacity"));
      if (get("venue_capacity") === "") evErr("venue_capacity", "Venue capacity is missing.");
      else if (cap === null || cap < 0) evErr("venue_capacity", "Venue capacity must be a whole number of 0 or more.");
      else if (cap > 100000) evErr("venue_capacity", "Venue capacity is unrealistically large.");

      const host = normalizeEmail(get("host_email"));
      if (!host) evErr("host_email", "Host email is missing.", "MISSING_HOST_EMAIL");
      else if (!isValidEmail(host)) evErr("host_email", `Host email '${get("host_email")}' is not a valid email address.`, "MISSING_HOST_EMAIL");
      else hostForNotice = host;

      const gap = parseInteger(get("reminder_gap_minutes"));
      if (get("reminder_gap_minutes") === "") evErr("reminder_gap_minutes", "Reminder interval is missing.");
      else if (gap === null || gap <= 0) evErr("reminder_gap_minutes", "Reminder interval must be a whole number of minutes greater than zero.");

      const win = parseInteger(get("rsvp_window_minutes"));
      if (get("rsvp_window_minutes") === "") evErr("rsvp_window_minutes", "RSVP window is missing.");
      else if (win === null || win <= 0) evErr("rsvp_window_minutes", "RSVP window must be a whole number of minutes greater than zero.");
      else if (win > MAX_RSVP_WINDOW_MINUTES) evErr("rsvp_window_minutes", `RSVP window must not exceed ${MAX_RSVP_WINDOW_MINUTES} minutes.`);

      if (!errors.some((e) => e.sheet === "Event")) {
        event = {
          event_id: eventId,
          event_name: eventName,
          venue_capacity: cap!,
          host_email: host,
          reminder_gap_minutes: gap!,
          rsvp_window_minutes: win!,
        };
        if (gap! >= win!) warnings.push("The reminder interval is not shorter than the RSVP window, so no reminders will be sent.");
      }
    }
  }

  // ---- Guests sheet ----
  const guests: ValidatedGuest[] = [];
  if (!errors.some((e) => e.sheet === "Guests" && e.code === "MISSING_COLUMN")) {
    if (gt.rows.length === 0) {
      errors.push({ sheet: "Guests", row: 2, message: "The guest list is empty.", code: "EMPTY_GUEST_LIST" });
    } else if (gt.rows.length > MAX_GUESTS) {
      errors.push({ sheet: "Guests", message: `The guest list exceeds ${MAX_GUESTS} rows.`, code: "INVALID_FILE" });
    } else {
      const seen = new Map<string, number>();
      const seenEmails = new Map<string, string>();
      gt.rows.forEach(({ row, values }, i) => {
        const get = (c: string) => values.get(c) ?? "";
        const gid = get("guest_id");
        const label = gid || `row ${row}`;
        const gErr = (column: string, message: string, code: ErrorCode) =>
          errors.push({ sheet: "Guests", row, column, guest_id: gid || undefined, value: get(column) || undefined, message, code });
        let ok = true;
        if (!gid) {
          gErr("guest_id", `Guest on row ${row} is missing a guest ID.`, "MISSING_GUEST_ID");
          ok = false;
        } else if (gid.length > 40) {
          gErr("guest_id", `Guest ID on row ${row} is longer than 40 characters.`, "MISSING_GUEST_ID");
          ok = false;
        } else {
          const key = gid.toUpperCase();
          if (seen.has(key)) {
            gErr("guest_id", `Guest ID ${gid} is duplicated (rows ${seen.get(key)} and ${row}).`, "DUPLICATE_GUEST_ID");
            ok = false;
          } else seen.set(key, row);
        }
        const name = get("name");
        if (!name) {
          gErr("name", `Guest ${label} is missing a name.`, "MISSING_GUEST_NAME");
          ok = false;
        }
        const email = normalizeEmail(get("email"));
        if (!email) {
          gErr("email", `Guest ${label} is missing an email address`, "MISSING_GUEST_EMAIL");
          ok = false;
        } else if (!isValidEmail(email)) {
          gErr("email", `Guest ${label} has an invalid email address '${get("email")}'.`, "INVALID_GUEST_EMAIL");
          ok = false;
        }
        const vip = parseVip(get("vip"));
        if (vip === null) {
          gErr("vip", `Guest ${label} has an unrecognised VIP value '${get("vip")}' (use Yes or No).`, "INVALID_VIP_VALUE");
          ok = false;
        }
        if (ok) {
          if (seenEmails.has(email)) warnings.push(`Guests ${seenEmails.get(email)} and ${gid} share the email ${email}.`);
          else seenEmails.set(email, gid);
          guests.push({ guest_id: gid, name: name.slice(0, 200), email, vip: vip!, row, row_index: i });
        }
      });
    }
  }

  if (errors.length || !event) {
    if (!errors.length) errors.push({ sheet: "Event", message: "The Event sheet is invalid.", code: "INVALID_EVENT_DETAILS" });
    errors.sort((a, b) => PRIORITY.indexOf(a.code!) - PRIORITY.indexOf(b.code!) || (a.row ?? 0) - (b.row ?? 0));
    const first = errors[0];
    const where = first.row ? ` (sheet ${first.sheet}, row ${first.row}${first.column ? `, column ${first.column}` : ""})` : "";
    const extra = errors.length > 1 ? ` ${errors.length - 1} more problem(s) found.` : "";
    throw fail(first.code!, `${first.message.replace(/\.$/, "")}${where}.${extra}`, errors, hostForNotice, eventCodeForNotice);
  }

  return { event, guests, warnings };
}
