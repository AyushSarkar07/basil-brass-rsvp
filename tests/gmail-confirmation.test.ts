/**
 * Live delivery to the real addresses in the sheet (Gmail), replies read from the inbox,
 * and the reply-back confirmation. No real email is sent: SMTP and IMAP are replaced by fakes.
 */
import { describe, expect, it } from "vitest";
import { buildWorkbook } from "@/lib/excel/template";
import { cleanReplyText } from "@/lib/services/ai/parse";
import { dispatchEmail, isReservedDomain, replyToAddress } from "@/lib/services/email/dispatch";
import { GmailEmailProvider } from "@/lib/services/email/provider";
import { extractToken } from "@/lib/services/inbound";
import { pollInbound, type InboundMessage, type InboundSource } from "@/lib/services/inbound-gmail";
import { uploadWorkbook } from "@/lib/services/upload";
import { EV, guestByCode, makeCtx, outbox, reply, setupEvent } from "./helpers";

class FakeInbox implements InboundSource {
  readonly name = "fake";
  marked: string[] = [];
  constructor(public msgs: InboundMessage[]) {}
  async fetchUnread() {
    return this.msgs.filter((m) => !this.marked.includes(m.id));
  }
  async markProcessed(ids: string[]) {
    this.marked.push(...ids);
  }
}

describe("Gmail delivery, inbox replies and reply-back", () => {
  it("[G01][CRITICAL] a clear 'yes' gets one reply-back in the guest's name with party and diets", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, { guests: [{ guest_id: "G001", name: "Neha Joshi", email: "neha.joshi@example.com", vip: "Yes" }] });
    await reply(ctx, "G001", "Yes, I'll attend with my wife. I am vegetarian and she is vegan.");
    const [c] = await outbox(db, `email_type='CONFIRMATION'`);
    expect(c.recipient).toBe("neha.joshi@example.com");
    expect(c.subject).toBe("[EV-01] RSVP received for Annual Client Dinner");
    for (const s of ["Dear Neha,", "Attending: yes, you and 1 guest (party of 2)", "- You: Vegetarian", "- Your wife: Vegan", "Seats are confirmed when RSVPs close"]) expect(c.body).toContain(s);
  });
  it("[G02][HIGH] a decline gets one reply-back; ambiguous gets the clarification instead; opt-out gets nothing", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    await reply(ctx, "G001", "Unfortunately, I cannot attend.");
    await reply(ctx, "G002", "Maybe, let me check.");
    await reply(ctx, "G003", "Please don't contact me again.");
    const rows = await outbox(db, `email_type <> 'INVITATION'`);
    expect(rows.map((r) => `${r.guest_code}:${r.email_type}`).sort()).toEqual(["G001:CONFIRMATION", "G002:CLARIFICATION"]);
    expect(rows.find((r) => r.guest_code === "G001")!.body).toContain("will not be attending");
  });
  it("[G03][HIGH] changing an answer gets a fresh confirmation; a resent duplicate does not", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    await reply(ctx, "G001", "Yes, I'll be there.", "EV-01", "m1");
    await reply(ctx, "G001", "Yes, I'll be there.", "EV-01", "m1");
    await reply(ctx, "G001", "Sorry, I can't make it after all.", "EV-01", "m2");
    expect(await outbox(db, `email_type='CONFIRMATION' and guest_code='G001'`)).toHaveLength(2);
  });
  it("[G04][CRITICAL] Gmail mode: Reply-To is the sending inbox's plus-address, and the token is read back", async () => {
    const { ctx } = await makeCtx({ config: { emailProvider: "gmail", gmailUser: "basil.events@gmail.com" } });
    const addr = replyToAddress(ctx, "AbCdEfGhIjKlMnOpQrStUvWx");
    expect(addr).toBe("basil.events+AbCdEfGhIjKlMnOpQrStUvWx@gmail.com");
    expect(extractToken([`Basil & Brass <${addr}>`])).toBe("AbCdEfGhIjKlMnOpQrStUvWx");
    expect(extractToken(["basil.events+news@gmail.com"])).toBeNull(); // short tags are not tokens
  });
  it("[G05][CRITICAL] inbox poll: processes tokened replies once, never touches other mail", async () => {
    const { ctx, db } = await makeCtx({ config: { emailProvider: "gmail", gmailUser: "basil.events@gmail.com", imapPollSeconds: 0 } });
    await setupEvent(ctx);
    const g1 = await guestByCode(db, "G001");
    const g2 = await guestByCode(db, "G002");
    const inbox = new FakeInbox([
      { id: "1", messageId: "<a@mail>", to: [`basil.events+${g1.response_token}@gmail.com`], text: "Yes, I'll be there.\n\nOn Mon, 1 Dec 2026 at 10:00, Basil & Brass <basil.events@gmail.com>\nwrote:\n> Are you attending?" },
      { id: "2", messageId: "<b@mail>", to: ["basil.events@gmail.com"], text: "Your bank statement is ready" },
      { id: "3", messageId: "<c@mail>", to: ["basil.events+ZZZZZZZZZZZZZZZZZZZZZZZZ@gmail.com"], text: "Yes" },
      { id: "4", messageId: "<d@mail>", to: [`basil.events+${g2.response_token}@gmail.com`], text: "Unfortunately, I cannot attend." },
    ]);
    ctx.inbound = inbox;
    const r = await pollInbound(ctx, { force: true });
    expect(r).toMatchObject({ polled: true, processed: 2, skipped: 2, errors: 0 });
    expect(inbox.marked.sort()).toEqual(["1", "4"]); // personal mail (2) and unknown tags (3) left unread
    expect((await guestByCode(db, "G001")).reply_status).toBe("ATTENDING");
    expect((await guestByCode(db, "G002")).reply_status).toBe("DECLINED");
    inbox.marked = []; // provider redelivers the same messages
    await pollInbound(ctx, { force: true });
    expect(await db.query(`select 1 from reply_logs`)).toHaveLength(2);
    expect(await outbox(db, `email_type='CONFIRMATION'`)).toHaveLength(2);
  });
  it("[G06][CRITICAL] live mode never emails a test address: it stays in the outbox, real addresses are emailed", async () => {
    expect(["a@example.com", "b@x.example", "c@foo.test", "d@site.invalid"].every(isReservedDomain)).toBe(true);
    expect(["neha@gmail.com", "host@company.co.in"].some(isReservedDomain)).toBe(false);
    const { ctx, email } = await makeCtx();
    const live = { ...ctx, config: { ...ctx.config, emailMode: "live" as const } };
    const r = await uploadWorkbook(live, await buildWorkbook({ event: EV(), guests: [{ guest_id: "G001", name: "Neha Joshi", email: "neha.joshi@example.com", vip: "Yes" }, { guest_id: "G002", name: "Real Guest", email: "real.guest@gmail.com", vip: "No" }] }), "sample.xlsx");
    expect(r.wb.warnings.join(" ")).toMatch(/test address/);
    const { startEvent } = await import("@/lib/services/events");
    await startEvent(live, "EV-01");
    const rows = await live.db.query<{ recipient: string; delivery_status: string; provider: string }>(`select recipient, delivery_status, provider from email_logs where email_type='INVITATION' order by recipient`);
    expect(rows.map((x) => [x.recipient, x.delivery_status, x.provider])).toEqual([
      ["neha.joshi@example.com", "SENT", "outbox only (test address, not delivered)"],
      ["real.guest@gmail.com", "SENT", "mock"],
    ]);
    expect(email.sent.map((m) => m.to)).toEqual(["real.guest@gmail.com"]); // only the real address went to the provider
  });
  it("[G06b][HIGH] live mode caps guests per event and real emails per day", async () => {
    const { ctx, email } = await makeCtx({ config: { liveMaxGuests: 2, liveDailySendLimit: 1 } });
    const live = { ...ctx, config: { ...ctx.config, emailMode: "live" as const } };
    const many = [1, 2, 3].map((i) => ({ guest_id: `G00${i}`, name: `G ${i}`, email: `g${i}@gmail.com`, vip: "No" }));
    await expect(uploadWorkbook(live, await buildWorkbook({ event: EV(), guests: many }), "big.xlsx")).rejects.toMatchObject({ code: "INVALID_FILE" });
    await uploadWorkbook(live, await buildWorkbook({ event: EV({ host_email: "host@gmail.com" }), guests: many.slice(0, 2) }), "ok.xlsx");
    const { startEvent } = await import("@/lib/services/events");
    await startEvent(live, "EV-01");
    const rows = await live.db.query<{ delivery_status: string; error_code: string | null }>(`select delivery_status, error_code from email_logs where email_type='INVITATION' order by recipient`);
    expect(rows.map((x) => x.delivery_status)).toEqual(["SENT", "FAILED_PERMANENT"]);
    expect(rows[1].error_code).toBe("DAILY_LIMIT");
    expect(email.sent).toHaveLength(1);
  });
  it("[G06c][CRITICAL] public access opens the evaluator flow but never Gmail connect/disconnect", async () => {
    const { requireAdmin, requireOwner } = await import("@/lib/http");
    const { ctx } = await makeCtx({ config: { emailMode: "live", publicAccess: true, adminApiToken: "owner-token" } });
    const anon = new Request("http://x/api");
    expect(() => requireAdmin(ctx, anon)).not.toThrow();
    expect(() => requireOwner(ctx, anon)).toThrow(/admin bearer token/);
    expect(() => requireOwner(ctx, new Request("http://x/api", { headers: { authorization: "Bearer owner-token" } }))).not.toThrow();
  });
  it("[G07][HIGH] Gmail SMTP errors map to retryable vs permanent; success returns Gmail's message id", async () => {
    const p = new GmailEmailProvider("basil.events@gmail.com", "app-pass", "Basil & Brass <basil.events@gmail.com>");
    const set = (fn: () => Promise<unknown>) => ((p as unknown as { transport: unknown }).transport = { sendMail: fn });
    const msg = { to: "neha@gmail.com", subject: "s", text: "t", idempotencyKey: "k" };
    set(async () => ({ messageId: "<id@gmail>", rejected: [] }));
    expect(await p.send(msg)).toEqual({ ok: true, providerMessageId: "<id@gmail>" });
    set(async () => Promise.reject(Object.assign(new Error("bad"), { code: "EAUTH" })));
    expect(await p.send(msg)).toMatchObject({ ok: false, retryable: false, errorCode: "AUTH" });
    set(async () => Promise.reject(Object.assign(new Error("t"), { code: "ETIMEDOUT" })));
    expect(await p.send(msg)).toMatchObject({ ok: false, retryable: true });
    set(async () => Promise.reject(Object.assign(new Error("550"), { responseCode: 550 })));
    expect(await p.send(msg)).toMatchObject({ ok: false, retryable: false, errorCode: "SMTP_550" });
  });
  it("[G08][HIGH] Gmail's wrapped quote header is stripped before interpretation", () => {
    expect(cleanReplyText("Yes, see you there.\n\nOn Mon, 1 Dec 2026 at 10:00, Basil & Brass <basil.events@gmail.com>\nwrote:\n> Are you attending?")).toBe("Yes, see you there.");
    // as the real Workspace reply arrived: the address split onto the next line
    expect(cleanReplyText("Yes, I will be attending.\n\nOn Tue, 1 Dec 2026 at 5:51\u202fPM, Basil & Brass <\nayush_sarkar+abc@pg27.mesaschool.co> wrote:\n> Dear Ayush")).toBe("Yes, I will be attending.");
  });
});

describe("Reply tokens survive lowercasing", () => {
  it("[G09][CRITICAL] a reply delivered to a lowercased plus-address still finds its guest", async () => {
    const { receiveRsvpReply } = await import("@/lib/services/replies");
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx);
    const g = await guestByCode(db, "G001");
    await db.query(`update guests set response_token = $2 where id = $1`, [g.id, "MiXeDCaseToken_AbC123xyz"]); // a legacy mixed-case token
    const r = await receiveRsvpReply(ctx, { token: "mixedcasetoken_abc123xyz", text: "Yes, I'll be there.", provider_message_id: "lc-1", source: "webhook" });
    expect(r.guest.reply_status).toBe("ATTENDING");
    const fresh = await guestByCode(db, "G002");
    expect(fresh.response_token).toMatch(/^[0-9a-f]{30}$/);
  });
});
