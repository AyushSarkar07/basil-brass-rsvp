/**
 * Google OAuth for Gmail (the host's own account, e.g. a Workspace school account where app
 * passwords are disabled). Authorization-code flow with offline access:
 *   start  → Google's consent screen (scopes: gmail.modify to send, read replies and mark them read; email)
 *   callback → code exchanged for a refresh token, stored encrypted in oauth_accounts
 * Access tokens are minted from the refresh token on demand and cached in memory until expiry.
 * Revoking the app in the Google account (or Disconnect) stops all sending immediately.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { AppContext } from "@/lib/context";
import { AppError } from "@/lib/errors";

export const GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.modify", "openid", "email"];
const PROVIDER = "google";

function key(ctx: AppContext) {
  if (!ctx.config.tokenEncryptionKey) throw new AppError("UNAUTHORIZED", "TOKEN_ENCRYPTION_KEY is not configured.");
  return createHash("sha256").update(ctx.config.tokenEncryptionKey).digest();
}
export function encryptSecret(ctx: AppContext, plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(ctx), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}
export function decryptSecret(ctx: AppContext, packed: string) {
  const [iv, tag, enc] = packed.split(".").map((p) => Buffer.from(p, "base64"));
  const d = createDecipheriv("aes-256-gcm", key(ctx), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

export function oauthConfigured(ctx: AppContext) {
  const c = ctx.config;
  return !!(c.googleClientId && c.googleClientSecret && c.tokenEncryptionKey);
}

export async function startGoogleAuth(ctx: AppContext): Promise<string> {
  if (!oauthConfigured(ctx)) throw new AppError("UNAUTHORIZED", "Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and TOKEN_ENCRYPTION_KEY first.");
  const state = randomBytes(24).toString("base64url");
  await ctx.db.query(`delete from oauth_states where created_at < $1`, [new Date(Date.now() - 10 * 60_000)]);
  await ctx.db.query(`insert into oauth_states (state) values ($1)`, [state]);
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", ctx.config.googleClientId!);
  u.searchParams.set("redirect_uri", ctx.config.googleRedirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", GMAIL_SCOPES.join(" "));
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent"); // always return a refresh token
  u.searchParams.set("include_granted_scopes", "true");
  u.searchParams.set("state", state);
  return u.toString();
}

type TokenResponse = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };

async function tokenRequest(ctx: AppContext, body: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<TokenResponse> {
  const res = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: ctx.config.googleClientId!, client_secret: ctx.config.googleClientSecret!, ...body }).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok) {
    const permanent = data.error === "invalid_grant" || data.error === "invalid_client" || data.error === "unauthorized_client";
    throw new AppError(permanent ? "UNAUTHORIZED" : "EMAIL_SEND_FAILED", `Google token request failed (${data.error ?? res.status}).`, { retryable: !permanent });
  }
  return data;
}

export async function finishGoogleAuth(ctx: AppContext, code: string, state: string, fetchImpl: typeof fetch = fetch) {
  const ok = await ctx.db.query(`delete from oauth_states where state = $1 and created_at > $2 returning state`, [state, new Date(Date.now() - 10 * 60_000)]);
  if (!ok[0]) throw new AppError("UNAUTHORIZED", "The sign-in link expired or was already used. Start again.");
  const t = await tokenRequest(ctx, { code, grant_type: "authorization_code", redirect_uri: ctx.config.googleRedirectUri }, fetchImpl);
  if (!t.refresh_token || !t.access_token) throw new AppError("UNAUTHORIZED", "Google did not return offline access. Remove the app from your Google account and connect again.");
  if (!(t.scope ?? "").includes("gmail.modify")) throw new AppError("UNAUTHORIZED", "Gmail permission was not granted. Tick the Gmail box on the consent screen.");
  const prof = await fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${t.access_token}` } });
  const email = ((await prof.json().catch(() => ({}))) as { emailAddress?: string }).emailAddress;
  if (!prof.ok || !email) throw new AppError("UNAUTHORIZED", "Could not read the Gmail address of the connected account.");
  await ctx.db.query(
    `insert into oauth_accounts (provider, email, refresh_token_enc, scopes) values ($1,$2,$3,$4)
     on conflict (provider) do update set email = excluded.email, refresh_token_enc = excluded.refresh_token_enc, scopes = excluded.scopes, updated_at = now()`,
    [PROVIDER, email.toLowerCase(), encryptSecret(ctx, t.refresh_token), t.scope ?? GMAIL_SCOPES.join(" ")],
  );
  tokenCache.delete(PROVIDER);
  return { email: email.toLowerCase() };
}

export async function loadGoogleAccount(ctx: AppContext) {
  const rows = await ctx.db.query<{ email: string; refresh_token_enc: string; connected_at: Date; scopes: string }>(
    `select email, refresh_token_enc, connected_at, scopes from oauth_accounts where provider = $1`,
    [PROVIDER],
  );
  return rows[0] ?? null;
}

export async function disconnectGoogle(ctx: AppContext, fetchImpl: typeof fetch = fetch) {
  const acc = await loadGoogleAccount(ctx);
  if (acc && ctx.config.tokenEncryptionKey) {
    try {
      await fetchImpl(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(decryptSecret(ctx, acc.refresh_token_enc))}`, { method: "POST" });
    } catch {
      /* revocation best effort; the row is deleted regardless */
    }
  }
  await ctx.db.query(`delete from oauth_accounts where provider = $1`, [PROVIDER]);
  tokenCache.delete(PROVIDER);
}

const tokenCache = new Map<string, { token: string; exp: number }>();

/** A valid access token for the connected account (refreshed when within 60 s of expiry). */
export async function googleAccessToken(ctx: AppContext, fetchImpl: typeof fetch = fetch): Promise<string> {
  const hit = tokenCache.get(PROVIDER);
  if (hit && hit.exp - 60_000 > Date.now()) return hit.token;
  const acc = await loadGoogleAccount(ctx);
  if (!acc) throw new AppError("UNAUTHORIZED", "No Gmail account is connected. Use Connect Gmail on the dashboard.");
  const t = await tokenRequest(ctx, { refresh_token: decryptSecret(ctx, acc.refresh_token_enc), grant_type: "refresh_token" }, fetchImpl);
  tokenCache.set(PROVIDER, { token: t.access_token!, exp: Date.now() + (t.expires_in ?? 3000) * 1000 });
  return t.access_token!;
}
