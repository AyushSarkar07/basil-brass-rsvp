import ExcelJS from "exceljs";
import { EVENT_COLUMNS, GUEST_COLUMNS } from "./validate";

export interface TemplateGuest {
  guest_id: string;
  name: string;
  email: string;
  vip: string;
}
export interface TemplateEvent {
  event_id: string;
  event_name: string;
  venue_capacity: number | string;
  host_email: string;
  reminder_gap_minutes: number | string;
  rsvp_window_minutes: number | string;
}

export const SAMPLE_EVENT: TemplateEvent = {
  event_id: "EV-01",
  event_name: "Annual Client Dinner",
  venue_capacity: 60,
  host_email: "host@example.com",
  reminder_gap_minutes: 15,
  rsvp_window_minutes: 45,
};

export const SAMPLE_GUESTS: TemplateGuest[] = [{ guest_id: "G001", name: "Neha Joshi", email: "neha.joshi@example.com", vip: "Yes" }];

/** Build a workbook in the exact supplied format (Guests + Event sheets). Used for the sample download and tests. */
export async function buildWorkbook(opts: {
  event?: TemplateEvent | null;
  guests?: TemplateGuest[];
  guestHeaders?: string[];
  eventHeaders?: string[];
  extraEventRows?: TemplateEvent[];
  omitGuestsSheet?: boolean;
  omitEventSheet?: boolean;
} = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Basil & Brass";
  const guests = opts.guests ?? SAMPLE_GUESTS;
  const event = opts.event === undefined ? SAMPLE_EVENT : opts.event;

  if (!opts.omitGuestsSheet) {
    const ws = wb.addWorksheet("Guests");
    const headers = opts.guestHeaders ?? [...GUEST_COLUMNS];
    ws.addRow(headers);
    for (const g of guests) ws.addRow(headers.map((h) => (g as unknown as Record<string, unknown>)[h] ?? ""));
    ws.getRow(1).font = { bold: true };
    ws.columns.forEach((c) => (c.width = 26));
  }
  if (!opts.omitEventSheet) {
    const ws = wb.addWorksheet("Event");
    const headers = opts.eventHeaders ?? [...EVENT_COLUMNS];
    ws.addRow(headers);
    if (event) ws.addRow(headers.map((h) => (event as unknown as Record<string, unknown>)[h] ?? ""));
    for (const e of opts.extraEventRows ?? []) ws.addRow(headers.map((h) => (e as unknown as Record<string, unknown>)[h] ?? ""));
    ws.getRow(1).font = { bold: true };
    ws.columns.forEach((c) => (c.width = 24));
  }
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
