import { ok, route } from "@/lib/http";
import { loadGoogleAccount, oauthConfigured } from "@/lib/services/google-oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET — which Gmail account (if any) sends invitations. Shows the address only, never a token. */
export const GET = route(async (ctx) => {
  const acc = ctx.config.emailProvider === "gmail-oauth" ? await loadGoogleAccount(ctx) : null;
  return ok({
    provider: ctx.config.emailProvider,
    email_mode: ctx.config.emailMode,
    configured: ctx.config.emailProvider === "gmail-oauth" ? oauthConfigured(ctx) : null,
    connected: !!acc,
    account: acc?.email ?? (ctx.config.emailProvider === "gmail" ? ctx.config.gmailUser : null),
    connected_at: acc?.connected_at ?? null,
    redirect_uri: ctx.config.emailProvider === "gmail-oauth" ? ctx.config.googleRedirectUri : null,
  });
});
