import { describe, expect, it } from "vitest";
import { planSchedule } from "@/lib/services/events";
import { runDueJobs } from "@/lib/services/scheduler";
import { advance, guestByCode, makeCtx, outbox, reply, setupEvent } from "./helpers";

const reminders = (db: Parameters<typeof outbox>[0], g?: string) =>
  outbox(db, g ? `email_type = 'REMINDER' and guest_code = $1` : `email_type = 'REMINDER'`, g ? [g] : []);

describe("Reminders", () => {
  it("[T28][HIGH] first reminder at exactly T+gap (not before)", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    await advance(ctx, 14);
    expect(await reminders(db)).toHaveLength(0);
    await advance(ctx, 1);
    expect(await reminders(db)).toHaveLength(3);
    expect((await guestByCode(db, "G001")).reminder_count).toBe(1);
  });
  it("[T29][HIGH] second reminder at T+2×gap", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    await advance(ctx, 15);
    await advance(ctx, 14);
    expect(await reminders(db, "G001")).toHaveLength(1);
    await advance(ctx, 1);
    expect(await reminders(db, "G001")).toHaveLength(2);
    expect((await reminders(db, "G001"))[0].subject).toBe("[EV-01] Reminder: RSVP for Annual Client Dinner");
  });
  it("[T30][CRITICAL] never a third reminder, even with a long window", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, { event: { reminder_gap_minutes: 10, rsvp_window_minutes: 120 } });
    for (let i = 0; i < 12; i++) await advance(ctx, 10);
    expect(await reminders(db, "G001")).toHaveLength(2);
    expect((await guestByCode(db, "G001")).reminder_count).toBe(2);
    expect(planSchedule(new Date(0), 10, 120).reminders).toHaveLength(2);
  });
  it("[T31][CRITICAL] no reminder after a decline (only the one confirmation of the decline)", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    await reply(ctx, "G001", "Unfortunately, I cannot attend.");
    await advance(ctx, 45);
    const after = await outbox(db, `guest_code = 'G001' and email_type <> 'INVITATION'`);
    expect(after.map((e) => e.email_type)).toEqual(["CONFIRMATION"]);
  });
  it("[T32][CRITICAL] no reminder after opt-out", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    await reply(ctx, "G001", "Please don't contact me again.");
    await advance(ctx, 45);
    expect(await outbox(db, `guest_code = 'G001' and email_type <> 'INVITATION'`)).toHaveLength(0);
  });
  it("[T33][HIGH] no reminder after a clear reply; none while a clarification is outstanding", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    await reply(ctx, "G001", "Yes, I'll be there.");
    await reply(ctx, "G002", "Maybe, let me check.");
    await advance(ctx, 30);
    expect(await reminders(db, "G001")).toHaveLength(0);
    expect(await reminders(db, "G002")).toHaveLength(0);
    expect(await reminders(db, "G003")).toHaveLength(2);
  });
  it("[T34][CRITICAL] no reminder at or after the deadline; only reminders strictly before it are scheduled", async () => {
    expect(planSchedule(new Date(0), 15, 30).reminders.map((r) => r.round)).toEqual([1]);
    expect(planSchedule(new Date(0), 15, 45).reminders.map((r) => r.at.getTime() / 60000)).toEqual([15, 30]);
    expect(planSchedule(new Date(0), 60, 45).reminders).toHaveLength(0);
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, { event: { reminder_gap_minutes: 15, rsvp_window_minutes: 30 } });
    await advance(ctx, 60); // jump past the deadline in one step
    expect(await reminders(db)).toHaveLength(0); // round 1 was due at T+15 but executed after close → skipped
  });
  it("[T35][CRITICAL] duplicate scheduler execution sends nothing twice", async () => {
    const { ctx, db, clock } = await makeCtx();
    await setupEvent(ctx);
    await advance(ctx, 15);
    clock.advance(0);
    await runDueJobs(ctx);
    await runDueJobs(ctx);
    expect(await reminders(db)).toHaveLength(3);
    expect(await outbox(db, `email_type = 'INVITATION'`)).toHaveLength(3);
  });
});
