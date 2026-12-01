import { describe, expect, it } from "vitest";
import { validateEventWorkbook } from "@/lib/excel/validate";
import { buildWorkbook, SAMPLE_EVENT } from "@/lib/excel/template";
import { guests, EV } from "./helpers";

async function expectCode(p: Promise<unknown>, code: string, detail?: Partial<{ row: number; column: string }>) {
  try {
    await p;
  } catch (e) {
    const err = e as { code: string; details?: { row?: number; column?: string }[] };
    expect(err.code).toBe(code);
    if (detail) expect(err.details?.[0]).toMatchObject(detail);
    return err;
  }
  throw new Error(`expected ${code}`);
}

describe("Excel validation", () => {
  it("[T01][CRITICAL] accepts the valid template", async () => {
    const wb = await validateEventWorkbook(await buildWorkbook(), "t.xlsx");
    expect(wb.event).toEqual({ event_id: "EV-01", event_name: "Annual Client Dinner", venue_capacity: 60, host_email: "host@example.com", reminder_gap_minutes: 15, rsvp_window_minutes: 45 });
    expect(wb.guests).toEqual([{ guest_id: "G001", name: "Neha Joshi", email: "neha.joshi@example.com", vip: true, row: 2, row_index: 0 }]);
  });
  it("[T02][HIGH] rejects a missing Guests sheet", async () => {
    await expectCode(validateEventWorkbook(await buildWorkbook({ omitGuestsSheet: true })), "MISSING_SHEET");
  });
  it("[T03][HIGH] rejects a missing Event sheet", async () => {
    await expectCode(validateEventWorkbook(await buildWorkbook({ omitEventSheet: true })), "MISSING_SHEET");
  });
  it("[T04][HIGH] rejects an empty guest list", async () => {
    await expectCode(validateEventWorkbook(await buildWorkbook({ guests: [] })), "EMPTY_GUEST_LIST");
  });
  it("[T05][HIGH] rejects a missing guest email with row and column", async () => {
    const g = guests(3);
    g[1].email = "";
    const err = await expectCode(validateEventWorkbook(await buildWorkbook({ guests: g })), "MISSING_GUEST_EMAIL", { row: 3, column: "email" });
    expect((err as Error).message).toMatch(/^Guest G002 is missing an email address/);
  });
  it("[T06][HIGH] rejects a missing host email", async () => {
    await expectCode(validateEventWorkbook(await buildWorkbook({ event: EV({ host_email: "" }) })), "MISSING_HOST_EMAIL", { row: 2, column: "host_email" });
  });
  it("[T07][HIGH] rejects an invalid guest email", async () => {
    const g = guests(2);
    g[0].email = "not-an-email";
    await expectCode(validateEventWorkbook(await buildWorkbook({ guests: g })), "INVALID_GUEST_EMAIL", { row: 2, column: "email" });
  });
  it("[T08][HIGH] rejects an unrecognised VIP value", async () => {
    const g = guests(2);
    g[1].vip = "Maybe";
    await expectCode(validateEventWorkbook(await buildWorkbook({ guests: g })), "INVALID_VIP_VALUE", { row: 3, column: "vip" });
  });
  it("[T09][HIGH] rejects duplicate guest IDs", async () => {
    const g = guests(3);
    g[2].guest_id = "g001 ";
    await expectCode(validateEventWorkbook(await buildWorkbook({ guests: g })), "DUPLICATE_GUEST_ID", { row: 4 });
  });
  it("[T10][HIGH] rejects invalid capacity (negative, text, decimal)", async () => {
    for (const v of [-1, "sixty", 10.5, ""]) await expectCode(validateEventWorkbook(await buildWorkbook({ event: EV({ venue_capacity: v }) })), "INVALID_EVENT_DETAILS", { column: "venue_capacity" });
  });
  it("[T11][HIGH] rejects invalid RSVP window (0, >120) and invalid reminder gap", async () => {
    await expectCode(validateEventWorkbook(await buildWorkbook({ event: EV({ rsvp_window_minutes: 0 }) })), "INVALID_EVENT_DETAILS", { column: "rsvp_window_minutes" });
    await expectCode(validateEventWorkbook(await buildWorkbook({ event: EV({ rsvp_window_minutes: 121 }) })), "INVALID_EVENT_DETAILS", { column: "rsvp_window_minutes" });
    await expectCode(validateEventWorkbook(await buildWorkbook({ event: EV({ reminder_gap_minutes: 0 }) })), "INVALID_EVENT_DETAILS", { column: "reminder_gap_minutes" });
  });
  it("[T12][HIGH] accepts many guests, preserving order and tolerating case/whitespace", async () => {
    const g = guests(120, [3, 7]).map((x, i) => ({ ...x, email: i === 5 ? "  Guest6@Example.COM " : x.email, vip: i === 3 ? " yes " : i === 7 ? "Y" : i === 9 ? "NO" : x.vip }));
    const wb = await validateEventWorkbook(await buildWorkbook({ guests: g }));
    expect(wb.guests).toHaveLength(120);
    expect(wb.guests.map((x) => x.guest_id).slice(0, 3)).toEqual(["G001", "G002", "G003"]);
    expect(wb.guests[5].email).toBe("guest6@example.com");
    expect(wb.guests.filter((x) => x.vip).map((x) => x.guest_id)).toEqual(["G004", "G008"]);
  });
  it("[T12b][HIGH] rejects more than one event row, missing columns, and non-xlsx files", async () => {
    await expectCode(validateEventWorkbook(await buildWorkbook({ extraEventRows: [SAMPLE_EVENT] })), "INVALID_EVENT_DETAILS");
    await expectCode(validateEventWorkbook(await buildWorkbook({ guestHeaders: ["guest_id", "name", "vip"] })), "MISSING_COLUMN", { column: "email" });
    await expectCode(validateEventWorkbook(Buffer.from("guest_id,name\nG1,A"), "g.csv"), "INVALID_FILE");
    await expectCode(validateEventWorkbook(Buffer.from("PK\u0003\u0004garbage"), "g.xlsx"), "INVALID_FILE");
    await expectCode(validateEventWorkbook(new Uint8Array(0)), "INVALID_FILE");
  });
  it("[T12c][LOW] reports every problem, not only the first", async () => {
    const g = guests(3);
    g[0].email = "";
    g[2].vip = "?";
    const err = await expectCode(validateEventWorkbook(await buildWorkbook({ guests: g, event: EV({ venue_capacity: -5 }) })), "INVALID_EVENT_DETAILS");
    expect((err.details ?? []).length).toBe(3);
  });
});
