import { describe, expect, it } from "vitest";
import { closeAndFinalizeEvent } from "@/lib/services/finalize";
import { getEventByCode } from "@/lib/services/repo";
import { advance, guestByCode, makeCtx, outbox, reply, setupEvent } from "./helpers";

const NEHA = [{ guest_id: "G001", name: "Neha Joshi", email: "neha.joshi@example.com", vip: "Yes" }];
const EXPECTED_NEHA = `G001 | ATTENDING | 2

Event: Annual Client Dinner
Event ID: EV-01

Total headcount: 2

Dietary requirements:
Vegetarian: 1
Vegan: 1
No dietary restrictions: 0
Not specified: 0

Additional summary:
- Total invited: 1
- Total attending: 1
- Total declined: 0
- Total waitlisted: 0
- Total no reply: 0
- VIP escalations: 0
- Venue capacity: 60
- Remaining seats: 58`;

const MIX = [
  { guest_id: "G001", name: "Neha Joshi", email: "g1@example.com", vip: "Yes" },
  { guest_id: "G002", name: "Arjun Mehta", email: "g2@example.com", vip: "No" },
  { guest_id: "G003", name: "Priya Nair", email: "g3@example.com", vip: "No" },
  { guest_id: "G004", name: "Rohan Kapoor", email: "g4@example.com", vip: "Yes" },
  { guest_id: "G005", name: "Kavya Iyer", email: "g5@example.com", vip: "No" },
  { guest_id: "G006", name: "Vikram Singh", email: "g6@example.com", vip: "No" },
  { guest_id: "G007", name: "Ananya Rao", email: "g7@example.com", vip: "No" },
];

async function runMix() {
  const env = await makeCtx();
  const { ctx } = env;
  await setupEvent(ctx, { event: { venue_capacity: 6 }, guests: MIX });
  await reply(ctx, "G001", "Yes, I'll attend with my wife. I am vegetarian and she is vegan."); // VIP 2
  await reply(ctx, "G002", "Coming with my wife and two children."); // 4
  await reply(ctx, "G003", "Unfortunately, I cannot attend.");
  // G004 VIP: no reply
  await reply(ctx, "G005", "Maybe, let me check.");
  await reply(ctx, "G005", "Still not sure.");
  await reply(ctx, "G006", "Yes, I'll be there. No dietary restrictions."); // 1 → doesn't fit (6 used)
  await reply(ctx, "G007", "Please don't contact me again.");
  await advance(ctx, 45);
  return env;
}

describe("Finalisation and report", () => {
  it("[T50][CRITICAL] exact final output format for the reference scenario (Neha)", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, { guests: NEHA });
    await reply(ctx, "G001", "Yes, I'll attend with my wife. I am vegetarian and she is vegan.");
    await advance(ctx, 45);
    const ev = await getEventByCode(db, "EV-01");
    expect(ev.report_text).toBe(EXPECTED_NEHA);
    const [r] = await outbox(db, `email_type = 'FINAL_REPORT'`);
    expect(r.subject).toBe("[EV-01] Final headcount");
    expect(r.recipient).toBe("host@example.com");
    expect(r.body).toBe(EXPECTED_NEHA);
  });
  it("[T51][HIGH] guest lines in original spreadsheet order", async () => {
    const { db } = await runMix();
    const lines = (await getEventByCode(db, "EV-01")).report_text!.split("\n").slice(0, 7);
    expect(lines.map((l) => l.split(" | ")[0])).toEqual(["G001", "G002", "G003", "G004", "G005", "G006", "G007"]);
    for (const l of lines) expect(l).toMatch(/^G\d{3} \| (ATTENDING|DECLINED|WAITLISTED|NO_REPLY) \| \d+$/);
  });
  it("[T52][CRITICAL] correct party sizes / allocated seats", async () => {
    const { db } = await runMix();
    const text = (await getEventByCode(db, "EV-01")).report_text!;
    expect(text.split("\n").slice(0, 7)).toEqual([
      "G001 | ATTENDING | 2",
      "G002 | ATTENDING | 4",
      "G003 | DECLINED | 0",
      "G004 | NO_REPLY | 0",
      "G005 | DECLINED | 0",
      "G006 | WAITLISTED | 0",
      "G007 | DECLINED | 0",
    ]);
    expect(text).toContain("Total headcount: 6");
  });
  it("[T53][CRITICAL] dietary summary counts attendees and reconciles with headcount", async () => {
    const { db } = await runMix();
    const ev = await getEventByCode(db, "EV-01");
    const block = ev.report_text!.split("Dietary requirements:\n")[1].split("\n\n")[0];
    expect(block).toBe("Vegetarian: 1\nVegan: 1\nNo dietary restrictions: 0\nNot specified: 4");
    const sum = block.split("\n").reduce((s, l) => s + Number(l.split(": ")[1]), 0);
    expect(sum).toBe(ev.final_headcount);
  });
  it("[T54][HIGH] correct waitlist (and waitlisted excluded from catering counts)", async () => {
    const { db } = await runMix();
    const ev = await getEventByCode(db, "EV-01");
    expect(ev.report_text).toContain("- Total waitlisted: 1");
    expect(ev.report_text).not.toContain("No dietary restrictions: 1"); // G006's "none" not counted
  });
  it("[T55][HIGH] NO_REPLY classification for silent guests", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    await advance(ctx, 45);
    for (const g of ["G001", "G002", "G003"]) expect((await guestByCode(db, g)).final_status).toBe("NO_REPLY");
  });
  it("[T56][CRITICAL] unresolved ambiguity → DECLINED with internal reason, not an explicit decline", async () => {
    const { db } = await runMix();
    const g = await guestByCode(db, "G005");
    expect([g.final_status, g.internal_reason]).toEqual(["DECLINED", "UNRESOLVED_AFTER_CLARIFICATION"]);
    expect((await getEventByCode(db, "EV-01")).report_text).toContain("G005 (Kavya Iyer): counted as not attending — reply still unclear after clarification (not an explicit decline)");
  });
  it("[T57][HIGH] VIP escalation reported", async () => {
    const { db } = await runMix();
    const text = (await getEventByCode(db, "EV-01")).report_text!;
    expect(text).toContain("- VIP escalations: 1");
    expect(await outbox(db, `email_type = 'VIP_ESCALATION'`)).toHaveLength(1);
  });
  it("[T58][CRITICAL] duplicate finalisation protection", async () => {
    const { ctx, db } = await makeCtx();
    const ev = await setupEvent(ctx);
    const a = await closeAndFinalizeEvent(ctx, ev.id, { early: true });
    const b = await closeAndFinalizeEvent(ctx, ev.id, { early: true });
    await Promise.all([closeAndFinalizeEvent(ctx, ev.id), closeAndFinalizeEvent(ctx, ev.id)]);
    expect([a.alreadyFinalized, b.alreadyFinalized]).toEqual([false, true]);
    expect(await outbox(db, `email_type = 'FINAL_REPORT'`)).toHaveLength(1);
  });
  it("[T59][HIGH] waitlist notification sent once to each waitlisted guest", async () => {
    const { db } = await runMix();
    const w = await outbox(db, `email_type = 'WAITLIST'`);
    expect(w).toHaveLength(1);
    expect(w[0].recipient).toBe("g6@example.com");
    expect(w[0].subject).toBe("[EV-01] Waitlist update for Annual Client Dinner");
  });
  it("[T60][CRITICAL] no email is ever sent to a caterer (or any non-allowlisted address)", async () => {
    const { db } = await runMix();
    const allowed = new Set([...MIX.map((m) => m.email), "host@example.com"]);
    const all = await outbox(db, `delivery_status = 'SENT'`);
    expect(all.length).toBeGreaterThan(0);
    for (const e of all) expect(allowed.has(e.recipient)).toBe(true);
    expect(all.some((e) => /cater/i.test(e.recipient))).toBe(false);
  });
});
