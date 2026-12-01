import { describe, expect, it } from "vitest";
import { createPgliteDb } from "@/lib/db";
import { toAppError } from "@/lib/errors";
import { GeminiInterpreter } from "@/lib/services/ai/gemini";
import { dispatchEmail } from "@/lib/services/email/dispatch";
import { extractToken, signGeneric, verifyGeneric, verifySvix } from "@/lib/services/inbound";
import { receiveRsvpReply } from "@/lib/services/replies";
import { getEventByCode } from "@/lib/services/repo";
import { runDueJobs } from "@/lib/services/scheduler";
import { createHmac } from "node:crypto";
import { advance, guestByCode, makeCtx, outbox, reply, setupEvent } from "./helpers";

describe("Reliability and security", () => {
  it("[T61][HIGH] database unavailable → structured DATABASE_ERROR, retryable", async () => {
    const db = await createPgliteDb(null);
    await db.close();
    const err = await db.query("select 1").then(() => null, (e) => toAppError(e));
    expect(err?.code).toBe("DATABASE_ERROR");
    expect(err?.retryable).toBe(true);
    expect(toAppError(new Error("connect ECONNREFUSED 127.0.0.1:5432")).code).toBe("DATABASE_ERROR");
  });
  it("[T62][HIGH] email provider timeout → bounded retries, FAILED_RETRYABLE, later retried by scheduler", async () => {
    const { ctx, db, email, clock } = await makeCtx();
    let calls = 0;
    email.failWith = (m) => (m.to === "guest1@example.com" && ++calls <= 3 ? { ok: false, retryable: true, errorCode: "TIMEOUT", message: "timeout" } : null);
    await setupEvent(ctx);
    let [log] = await db.query<{ delivery_status: string; attempts: number }>(`select delivery_status, attempts from email_logs where recipient = 'guest1@example.com'`);
    expect(log).toMatchObject({ delivery_status: "FAILED_RETRYABLE", attempts: 3 });
    clock.advance(10);
    await runDueJobs(ctx);
    [log] = await db.query(`select delivery_status, attempts from email_logs where recipient = 'guest1@example.com'`);
    expect(log).toMatchObject({ delivery_status: "SENT", attempts: 4 });
    expect(await outbox(db, `email_type='INVITATION' and recipient='guest1@example.com'`)).toHaveLength(1);
  });
  it("[T63][HIGH] permanent email rejection is not retried", async () => {
    const { ctx, db, email, clock } = await makeCtx();
    let calls = 0;
    email.failWith = (m) => (m.to === "guest2@example.com" ? (calls++, { ok: false, retryable: false, errorCode: "HTTP_422", message: "invalid" }) : null);
    await setupEvent(ctx);
    clock.advance(60);
    await runDueJobs(ctx);
    const [log] = await db.query<{ delivery_status: string; attempts: number }>(`select delivery_status, attempts from email_logs where recipient = 'guest2@example.com' and email_type='INVITATION'`);
    expect(log).toMatchObject({ delivery_status: "FAILED_PERMANENT", attempts: 1 });
    expect(calls).toBe(1); // permanent failure: exactly one attempt
  });
  it("[T64][CRITICAL] inbound webhook authentication failure is rejected", () => {
    const body = JSON.stringify({ message_id: "m1", to: "rsvp+abcdefghijklmnopqrst@x.test", text: "Yes" });
    const ts = String(Math.floor(Date.now() / 1000));
    const h = (sig: string, t = ts) => new Headers({ "x-bb-timestamp": t, "x-bb-signature": sig });
    expect(() => verifyGeneric("secret", h(signGeneric("secret", ts, body)), body)).not.toThrow();
    expect(() => verifyGeneric("secret", h(signGeneric("wrong", ts, body)), body)).toThrow(/signature/);
    expect(() => verifyGeneric("secret", h(signGeneric("secret", ts, body)), body + " ")).toThrow();
    expect(() => verifyGeneric("secret", h(signGeneric("secret", "1000", body), "1000"), body)).toThrow(/stale/);
    expect(() => verifyGeneric(null, h("x"), body)).toThrow();
    // Svix (Resend)
    const key = Buffer.from("supersecretkey123").toString("base64");
    const sig = createHmac("sha256", Buffer.from(key, "base64")).update(`msg_1.${ts}.${body}`).digest("base64");
    const sh = (s: string) => new Headers({ "svix-id": "msg_1", "svix-timestamp": ts, "svix-signature": `v1,${s}` });
    expect(verifySvix(`whsec_${key}`, sh(sig), body)).toBe("msg_1");
    expect(() => verifySvix(`whsec_${key}`, sh("bad"), body)).toThrow();
  });
  it("[T65][CRITICAL] duplicate inbound delivery is processed once (no second AI call, no second email)", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    const a = await reply(ctx, "G001", "Maybe, let me check.", "EV-01", "msg-123");
    const b = await reply(ctx, "G001", "Maybe, let me check.", "EV-01", "msg-123");
    expect([a.duplicate, b.duplicate]).toEqual([false, true]);
    expect(await db.query(`select 1 from ai_calls`)).toHaveLength(1);
    expect(await outbox(db, `email_type='CLARIFICATION'`)).toHaveLength(1);
  });
  it("[T66][HIGH] unknown guest token → GUEST_NOT_FOUND", async () => {
    const { ctx } = await makeCtx();
    await setupEvent(ctx);
    await expect(receiveRsvpReply(ctx, { token: "doesnotexist12345678", text: "Yes", source: "webhook" })).rejects.toMatchObject({ code: "GUEST_NOT_FOUND" });
    expect(extractToken(["Basil <rsvp+AbC_def-1234567890XYZ@rsvp.x.test>"])).toBe("AbC_def-1234567890XYZ");
    expect(extractToken("someone@else.com")).toBeNull();
  });
  it("[T67][HIGH] unknown event ID → EVENT_NOT_FOUND", async () => {
    const { ctx } = await makeCtx();
    await expect(reply(ctx, "G001", "Yes", "EV-404")).rejects.toMatchObject({ code: "EVENT_NOT_FOUND" });
  });
  it("[T68][HIGH] late response after closure is stored but rejected with EVENT_ALREADY_CLOSED", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    await advance(ctx, 45);
    await expect(reply(ctx, "G001", "Yes, I'll be there!")).rejects.toMatchObject({ code: "EVENT_ALREADY_CLOSED" });
    expect((await guestByCode(db, "G001")).final_status).toBe("NO_REPLY");
    const [r] = await db.query<{ processing_status: string }>(`select processing_status from reply_logs`);
    expect(r.processing_status).toBe("REJECTED_CLOSED");
  });
  it("[T69][HIGH] Gemini API key unavailable → AI_PARSE_FAILED (non-retryable), guest flagged, nothing invented", async () => {
    const { ctx, db } = await makeCtx({ ai: new GeminiInterpreter(null, "gemini-2.5-flash", 1000) });
    await setupEvent(ctx);
    await expect(reply(ctx, "G001", "Yes")).rejects.toMatchObject({ code: "AI_PARSE_FAILED", retryable: false });
    const g = await guestByCode(db, "G001");
    expect([g.reply_status, g.has_unprocessed_reply]).toEqual(["PENDING", true]);
    await advance(ctx, 15);
    expect(await outbox(db, `email_type='REMINDER' and guest_code='G001'`)).toHaveLength(0); // replied → no nagging
  });
  it("[T70][CRITICAL] concurrent scheduler execution: single winner per job, no duplicate emails", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, { event: { venue_capacity: 1 } });
    await reply(ctx, "G001", "Yes, I'll be there.");
    await reply(ctx, "G002", "Yes, I'll be there.");
    const ev = await getEventByCode(db, "EV-01");
    await db.query(`update events set clock_offset_minutes = 45 where id = $1`, [ev.id]);
    await Promise.all([runDueJobs(ctx), runDueJobs(ctx), runDueJobs(ctx), runDueJobs(ctx)]);
    expect(await outbox(db, `email_type='REMINDER'`)).toHaveLength(0);
    expect(await outbox(db, `email_type='FINAL_REPORT'`)).toHaveLength(1);
    expect(await outbox(db, `email_type='WAITLIST'`)).toHaveLength(1);
    const jobs = await db.query<{ status: string }>(`select status from jobs where job_type='CLOSE_EVENT'`);
    expect(jobs.map((j) => j.status)).toEqual(["DONE"]);
  });
  it("[SEC][CRITICAL] recipient allowlist blocks any address outside guests + host", async () => {
    const { ctx, db } = await makeCtx();
    const ev = await setupEvent(ctx);
    const g = await guestByCode(db, "G001");
    const r1 = await dispatchEmail(ctx, { type: "FINAL_REPORT", event: ev, guest: null, recipient: "orders@caterer.example", subject: "[EV-01] x", body: "x", idempotencyKey: "t1" });
    const r2 = await dispatchEmail(ctx, { type: "REMINDER", event: ev, guest: g, recipient: "attacker@evil.example", subject: "[EV-01] x", body: "x", idempotencyKey: "t2" });
    expect([r1.status, r2.status]).toEqual(["BLOCKED", "BLOCKED"]);
    expect(await outbox(db, `delivery_status='SENT' and recipient like '%example' and recipient not like '%@example.com'`)).toHaveLength(0);
  });
});
