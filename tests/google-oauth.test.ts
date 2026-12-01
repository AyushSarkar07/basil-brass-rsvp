/**
 * Gmail via Google OAuth (school/Workspace accounts where app passwords are disabled).
 * Google's endpoints are simulated: no real account, token or email is involved.
 */
import { describe, expect, it } from "vitest";
import { refreshMailRuntime } from "@/lib/context";
import { replyToAddress } from "@/lib/services/email/dispatch";
import { GmailApiProvider, GmailApiSource } from "@/lib/services/gmail-api";
import { decryptSecret, disconnectGoogle, encryptSecret, finishGoogleAuth, googleAccessToken, loadGoogleAccount, startGoogleAuth } from "@/lib/services/google-oauth";
import { guestByCode, makeCtx, setupEvent } from "./helpers";

const CFG = {
  emailProvider: "gmail-oauth" as const,
  googleClientId: "client-123.apps.googleusercontent.com",
  googleClientSecret: "test-secret",
  tokenEncryptionKey: "k".repeat(48),
  googleRedirectUri: "http://localhost:3000/api/v1/oauth/google/callback",
};

type Call = { url: string; init?: RequestInit };
function fakeGoogle(opts: { scope?: string; email?: string } = {}) {
  const calls: Call[] = [];
  const sent: string[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const b = new URLSearchParams(String(init?.body));
      if (b.get("grant_type") === "authorization_code")
        return json({ access_token: "at-1", refresh_token: "rt-SECRET-REFRESH", expires_in: 3599, scope: opts.scope ?? "https://www.googleapis.com/auth/gmail.modify openid email" });
      if (b.get("refresh_token") === "rt-SECRET-REFRESH") return json({ access_token: "at-2", expires_in: 3599 });
      return json({ error: "invalid_grant" }, 400);
    }
    if (url.endsWith("/users/me/profile")) return json({ emailAddress: opts.email ?? "ayush_sarkar@pg27.mesaschool.co" });
    if (url.endsWith("/messages/send")) {
      sent.push(JSON.parse(String(init?.body)).raw);
      return json({ id: "gm-1" });
    }
    if (url.startsWith("https://oauth2.googleapis.com/revoke")) return new Response("", { status: 200 });
    return json({}, 404);
  }) as typeof fetch;
  return { f, calls, sent };
}

async function connected(over: Record<string, unknown> = {}) {
  const env = await makeCtx({ config: { ...CFG, ...over } });
  const g = fakeGoogle();
  const url = new URL(await startGoogleAuth(env.ctx));
  await finishGoogleAuth(env.ctx, "auth-code", url.searchParams.get("state")!, g.f);
  return { ...env, g };
}

describe("Gmail through Google OAuth", () => {
  it("[O01][CRITICAL] consent URL asks for offline Gmail access with a single-use state", async () => {
    const { ctx, db } = await makeCtx({ config: CFG });
    const url = new URL(await startGoogleAuth(ctx));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/gmail.modify");
    expect([url.searchParams.get("access_type"), url.searchParams.get("prompt"), url.searchParams.get("redirect_uri")]).toEqual(["offline", "consent", CFG.googleRedirectUri]);
    expect(await db.query(`select 1 from oauth_states where state = $1`, [url.searchParams.get("state")])).toHaveLength(1);
  });
  it("[O02][CRITICAL] callback stores the account with the refresh token encrypted, never in plain text", async () => {
    const { ctx, db } = await connected();
    const acc = await loadGoogleAccount(ctx);
    expect(acc?.email).toBe("ayush_sarkar@pg27.mesaschool.co");
    const raw = JSON.stringify(await db.query(`select * from oauth_accounts`));
    expect(raw).not.toContain("rt-SECRET-REFRESH");
    expect(decryptSecret(ctx, acc!.refresh_token_enc)).toBe("rt-SECRET-REFRESH");
    expect(encryptSecret(ctx, "x")).not.toBe(encryptSecret(ctx, "x")); // random IV
  });
  it("[O03][CRITICAL] a forged, reused or expired state is refused (CSRF)", async () => {
    const { ctx } = await makeCtx({ config: CFG });
    const g = fakeGoogle();
    await expect(finishGoogleAuth(ctx, "code", "forged-state", g.f)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const state = new URL(await startGoogleAuth(ctx)).searchParams.get("state")!;
    await finishGoogleAuth(ctx, "code", state, g.f);
    await expect(finishGoogleAuth(ctx, "code", state, g.f)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("[O04][HIGH] consent without the Gmail box ticked is refused, nothing stored", async () => {
    const { ctx } = await makeCtx({ config: CFG });
    const state = new URL(await startGoogleAuth(ctx)).searchParams.get("state")!;
    await expect(finishGoogleAuth(ctx, "code", state, fakeGoogle({ scope: "openid email" }).f)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await loadGoogleAccount(ctx)).toBeNull();
  });
  it("[O05][CRITICAL] sends through the Gmail API from the connected account to the guest, Reply-To on the same inbox", async () => {
    const { ctx, db, g } = await connected({ emailMode: "live" });
    await refreshMailRuntime(ctx);
    expect(ctx.email.name).toBe("gmail-api");
    expect(ctx.inbound?.name).toBe("gmail-api");
    const p = new GmailApiProvider(ctx, () => ctx.config.emailFrom, g.f);
    await setupEvent({ ...ctx, config: { ...ctx.config, emailMode: "mock" } }, { start: false }); // a guest row to address
    const guest = await guestByCode(db, "G001");
    const r = await p.send({ to: "mihir@realmail.in", subject: "[EV-01] RSVP for Annual Client Dinner", text: "Dear Mihir", replyTo: replyToAddress(ctx, guest.response_token), idempotencyKey: "k1" });
    expect(r).toEqual({ ok: true, providerMessageId: "gm-1" });
    const mime = Buffer.from(g.sent[0], "base64url").toString("utf8");
    expect(mime).toContain("To: mihir@realmail.in");
    expect(mime).toContain(`From: "Basil & Brass" <ayush_sarkar@pg27.mesaschool.co>`);
    expect(mime).toContain(`Reply-To: ayush_sarkar+${guest.response_token}@pg27.mesaschool.co`);
    expect(mime).toContain("Subject: [EV-01] RSVP for Annual Client Dinner");
  });
  it("[O06][HIGH] access tokens are refreshed from the stored refresh token and cached", async () => {
    const { ctx, g } = await connected();
    const t1 = await googleAccessToken(ctx, g.f);
    const t2 = await googleAccessToken(ctx, g.f);
    expect([t1, t2]).toEqual(["at-2", "at-2"]);
    expect(g.calls.filter((c) => c.url.startsWith("https://oauth2.googleapis.com/token") && String(c.init?.body).includes("refresh_token")).length).toBe(1);
  });
  it("[O07][HIGH] a revoked token stops sending with a permanent, visible error", async () => {
    const { ctx } = await connected();
    await disconnectGoogle(ctx, fakeGoogle().f);
    const p = new GmailApiProvider(ctx, () => ctx.config.emailFrom, fakeGoogle().f);
    expect(await p.send({ to: "a@realmail.in", subject: "s", text: "t", idempotencyKey: "k" })).toMatchObject({ ok: false, retryable: false, errorCode: "NOT_CONNECTED" });
  });
  it("[O08][CRITICAL] inbox: only tokened replies are opened and marked read; other mail is untouched", async () => {
    const { ctx, db } = await connected();
    await refreshMailRuntime(ctx);
    await setupEvent(ctx);
    const tok = (await guestByCode(db, "G001")).response_token;
    const opened: string[] = [];
    let modified: unknown = null;
    const local = "ayush_sarkar", dom = "pg27.mesaschool.co";
    const raw = (to: string, body: string) =>
      Buffer.from(`Message-ID: <x-${to}@mail>\r\nTo: ${to}\r\nSubject: Re: [EV-01] RSVP\r\n\r\n${body}`).toString("base64url");
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (o: unknown, s = 200) => new Response(s === 204 ? null : JSON.stringify(o), { status: s });
      if (url.startsWith("https://oauth2.googleapis.com/token")) return json({ access_token: "at", expires_in: 3599 });
      if (url.includes("/messages?q=")) {
        expect(decodeURIComponent(url)).toContain("is:unread newer_than:3d subject:RSVP");
        return json({ messages: [{ id: "m1" }, { id: "m2" }] });
      }
      if (url.includes("/messages/m1?format=metadata")) return json({ payload: { headers: [{ name: "To", value: `${local}+${tok}@${dom}` }] } });
      if (url.includes("/messages/m2?format=metadata")) return json({ payload: { headers: [{ name: "To", value: `${local}@${dom}` }] } });
      if (url.includes("format=raw")) {
        opened.push(url);
        return json({ raw: raw(`${local}+${tok}@${dom}`, "Yes, I'll be there.") });
      }
      if (url.endsWith("/messages/batchModify")) {
        modified = JSON.parse(String(init?.body));
        return json(null, 204);
      }
      return json({}, 404);
    }) as typeof fetch;
    const src = new GmailApiSource(ctx, f);
    const msgs = await src.fetchUnread();
    expect(msgs.map((m) => m.id)).toEqual(["m1"]);
    expect(opened).toHaveLength(1);
    expect(msgs[0].text.trim()).toBe("Yes, I'll be there.");
    await src.markProcessed(["m1"]);
    expect(modified).toEqual({ ids: ["m1"], removeLabelIds: ["UNREAD"] });
  });
});
