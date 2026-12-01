import { ok, rateLimit, requireOwner, route } from "@/lib/http";
import { startGoogleAuth } from "@/lib/services/google-oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST — returns Google's consent URL for Connect Gmail (admin only in live mode). */
export const POST = route(async (ctx, req) => {
  rateLimit(req, "oauth", 20);
  requireOwner(ctx, req);
  return ok({ url: await startGoogleAuth(ctx) });
});
