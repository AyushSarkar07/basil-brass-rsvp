import { describe, expect, it } from "vitest";
import { closeAndFinalizeEvent } from "@/lib/services/finalize";
import { getEventByCode } from "@/lib/services/repo";
import { advance, guestByCode, makeCtx, outbox, reply, setupEvent } from "./helpers";

const VIPS = [
  { guest_id: "G001", name: "Neha Joshi", email: "neha@example.com", vip: "Yes" },
  { guest_id: "G002", name: "Arjun Mehta", email: "arjun@example.com", vip: "No" },
  { guest_id: "G003", name: "Priya Nair", email: "priya@example.com", vip: "Yes" },
  { guest_id: "G004", name: "Rohan Kapoor", email: "rohan@example.com", vip: "Yes" },
];

describe("VIP handling", () => {
  it("[T36][HIGH] VIP who replies is seated and not escalated", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, { guests: VIPS });
    await reply(ctx, "G001", "Yes, I'll be there.");
    await advance(ctx, 45);
    expect((await guestByCode(db, "G001")).final_status).toBe("ATTENDING");
    expect(await outbox(db, `email_type = 'VIP_ESCALATION' and subject like '%G001%'`)).toHaveLength(0);
  });
  it("[T37][CRITICAL] VIP who doesn't reply → NO_REPLY, 0 seats", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, { guests: VIPS });
    await advance(ctx, 45);
    const g = await guestByCode(db, "G004");
    expect([g.final_status, g.allocated_seats, g.internal_reason]).toEqual(["NO_REPLY", 0, "VIP_NO_CLEAR_RESPONSE"]);
  });
  it("[T38][CRITICAL] one correct escalation email per unanswered VIP, to the host only", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, { guests: VIPS });
    await reply(ctx, "G001", "Yes, I'll be there.");
    await reply(ctx, "G003", "Maybe, let me check."); // VIP ambiguous → also unanswered
    await advance(ctx, 45);
    const esc = await outbox(db, `email_type = 'VIP_ESCALATION'`);
    expect(esc.map((e) => e.subject).sort()).toEqual(["[EV-01] ESCALATION [G003]", "[EV-01] ESCALATION [G004]"]);
    expect(new Set(esc.map((e) => e.recipient))).toEqual(new Set(["host@example.com"]));
    const body = esc.find((e) => e.subject.includes("G004"))!.body;
    for (const s of ["Event ID: EV-01", "Guest ID: G004", "Guest name: Rohan Kapoor", "VIP status: VIP", "No clear response was received", "NOT been included in the final headcount", "must decide"]) expect(body).toContain(s);
  });
  it("[T39][CRITICAL] no VIP is counted without a clear reply", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, { guests: VIPS });
    await reply(ctx, "G003", "Yes, I'll bring my colleagues.");
    await advance(ctx, 45);
    const ev = await getEventByCode(db, "EV-01");
    expect(ev.final_headcount).toBe(0);
    expect((await guestByCode(db, "G003")).final_status).toBe("NO_REPLY");
    expect(ev.report_text).toContain("G003 | NO_REPLY | 0");
  });
  it("[T40][CRITICAL] repeated escalation/finalisation does not duplicate emails", async () => {
    const { ctx, db } = await makeCtx();
    const ev = await setupEvent(ctx, { guests: VIPS });
    await advance(ctx, 45);
    await closeAndFinalizeEvent(ctx, ev.id);
    await closeAndFinalizeEvent(ctx, ev.id);
    await advance(ctx, 30);
    expect(await outbox(db, `email_type = 'VIP_ESCALATION'`)).toHaveLength(3);
    expect(await outbox(db, `email_type = 'FINAL_REPORT'`)).toHaveLength(1);
  });
});
