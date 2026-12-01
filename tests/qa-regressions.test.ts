/**
 * Regression tests for defects found by the independent QA audit (Phase 8).
 * Each test reproduces the original failure sequence and asserts the corrected behaviour.
 */
import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/errors";
import { HeuristicInterpreter } from "@/lib/services/ai/heuristic";
import type { GuestContext, RsvpInterpreter } from "@/lib/services/ai/schema";
import { closeAndFinalizeEvent, notificationDelivery } from "@/lib/services/finalize";
import { runReminderRound, sendReminder } from "@/lib/services/reminders";
import { processStoredReply } from "@/lib/services/replies";
import { getEventByCode } from "@/lib/services/repo";
import { runDueJobs } from "@/lib/services/scheduler";
import { listEmails } from "@/lib/services/status";
import { guestByCode, makeCtx, outbox, reply, setupEvent } from "./helpers";

function flaky(failFirst: number): RsvpInterpreter & { n: number } {
  const h = new HeuristicInterpreter();
  const o = {
    name: "flaky",
    n: 0,
    async interpret(t: string, c: GuestContext) {
      if (o.n++ < failFirst) throw new AppError("AI_PARSE_FAILED", "Gemini request timed out.", { retryable: true });
      return h.interpret(t, c);
    },
  };
  return o;
}

describe("QA audit regressions", () => {
  it("[QA1][CRITICAL] a retried older reply never overrides a newer answer", async () => {
    const { ctx, db, clock } = await makeCtx({ ai: flaky(1) });
    await setupEvent(ctx);
    await reply(ctx, "G001", "Yes, I'll be there, just me.", "EV-01", "m1").catch(() => null); // transient failure
    clock.advance(1);
    await reply(ctx, "G001", "Sorry, I can't make it after all.", "EV-01", "m2");
    clock.advance(1);
    await runDueJobs(ctx);
    const g = await guestByCode(db, "G001");
    expect([g.reply_status, g.has_unprocessed_reply]).toEqual(["DECLINED", false]);
    const [m1] = await db.query<{ processing_status: string }>(`select processing_status from reply_logs where provider_message_id='m1'`);
    expect(m1.processing_status).toBe("SUPERSEDED");
  });
  it("[QA1b][HIGH] a transiently failed reply is retried and applied when nothing newer exists, keeping its original time", async () => {
    const { ctx, db, clock } = await makeCtx({ ai: flaky(1) });
    await setupEvent(ctx);
    await reply(ctx, "G001", "Yes, I'll be there, just me.", "EV-01", "m1").catch(() => null);
    const ev = await getEventByCode(db, "EV-01");
    clock.advance(3);
    await runDueJobs(ctx);
    const g = await guestByCode(db, "G001");
    expect(g.reply_status).toBe("ATTENDING");
    expect(new Date(g.attending_confirmed_at!).getTime()).toBe(new Date(ev.started_at!).getTime() + 0); // reply time, not retry time
  });
  it("[QA2][CRITICAL] concurrent processing of one stored reply applies it once", async () => {
    const { ctx, db } = await makeCtx({ ai: flaky(1) });
    await setupEvent(ctx);
    await reply(ctx, "G001", "Maybe, I'll let you know.", "EV-01", "m1").catch(() => null);
    const [row] = await db.query<{ id: string }>(`select id from reply_logs where provider_message_id='m1'`);
    const res = await Promise.allSettled([processStoredReply(ctx, row.id), processStoredReply(ctx, row.id), processStoredReply(ctx, row.id)]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const g = await guestByCode(db, "G001");
    expect(g.reply_status).toBe("AMBIGUOUS");
    expect(await db.query(`select 1 from ai_calls where reply_log_id=$1 and status='OK'`, [row.id])).toHaveLength(1);
    expect(await outbox(db, `email_type='CLARIFICATION'`)).toHaveLength(1);
  });
  it("[QA3][HIGH] without a message_id a guest can still change their answer back", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    await reply(ctx, "G001", "Yes, I'll be there, just me.");
    const dup = await reply(ctx, "G001", "Yes, I'll be there, just me."); // accidental resend → deduped
    await reply(ctx, "G001", "Sorry, I can't make it.");
    const r3 = await reply(ctx, "G001", "Yes, I'll be there, just me.");
    expect([dup.duplicate, r3.duplicate]).toEqual([true, false]);
    expect((await guestByCode(db, "G001")).reply_status).toBe("ATTENDING");
  });
  it("[QA4][CRITICAL] a reminder decision uses the guest's current state, not a stale snapshot (kill criterion 3)", async () => {
    const { ctx, db } = await makeCtx();
    const ev = await setupEvent(ctx);
    await db.query(`update events set clock_offset_minutes = 16 where id = $1`, [ev.id]);
    const stale = await guestByCode(db, "G003"); // snapshot taken at the start of a round: PENDING
    await reply(ctx, "G003", "Sorry, I can't make it."); // guest declines mid-round
    expect((await sendReminder(ctx, await getEventByCode(db, "EV-01"), stale, 1)).status).toBe("SKIPPED");
    await runReminderRound(ctx, await getEventByCode(db, "EV-01"), 1);
    expect((await guestByCode(db, "G003")).reply_status).toBe("DECLINED");
    expect(await outbox(db, `email_type='REMINDER' and guest_code='G003' and delivery_status='SENT'`)).toHaveLength(0);
  });
  it("[QA5][HIGH] an undelivered final report is surfaced, never reported as delivered", async () => {
    const { ctx, email } = await makeCtx();
    email.failWith = (m) => (m.to === "host@example.com" ? { ok: false, retryable: false, errorCode: "HTTP_422", message: "rejected" } : null);
    const ev = await setupEvent(ctx, { guests: [{ guest_id: "G001", name: "A B", email: "a@example.com", vip: "Yes" }] });
    await closeAndFinalizeEvent(ctx, ev.id);
    const d = await notificationDelivery(ctx, ev.id);
    expect(d.all_delivered).toBe(false);
    expect(d.final_report).toBe("FAILED_PERMANENT");
    expect(d.undelivered.map((u) => u.email_type).sort()).toEqual(["FINAL_REPORT", "VIP_ESCALATION"]);
    const audits = await ctx.db.query(`select 1 from audit_logs where action='FINAL_REPORT_NOT_DELIVERED'`);
    expect(audits).toHaveLength(1);
  });
  it("[QA6][CRITICAL] response tokens are never exposed by the email listing API", async () => {
    const { ctx, db } = await makeCtx();
    const ev = await setupEvent(ctx);
    const g = await guestByCode(db, "G001");
    const list = JSON.stringify(await listEmails(db, ev.id));
    expect(list).not.toContain(g.response_token);
    expect(list).toContain("rsvp+…@");
  });
  it("[QA7][HIGH] an undeliverable clarification is not reported as 'no response to clarification'", async () => {
    const { ctx, db, email } = await makeCtx();
    email.failWith = (m) => (m.subject.includes("clarify") ? { ok: false, retryable: false, errorCode: "HTTP_422", message: "bounce" } : null);
    const ev = await setupEvent(ctx);
    await reply(ctx, "G001", "Maybe, let me check.");
    await closeAndFinalizeEvent(ctx, ev.id);
    expect((await guestByCode(db, "G001")).internal_reason).toBe("AMBIGUOUS_UNCLARIFIED");
  });
});
