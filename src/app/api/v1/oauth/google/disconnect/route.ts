import { refreshMailRuntime } from "@/lib/context";
import { ok, requireAdmin, route } from "@/lib/http";
import { disconnectGoogle } from "@/lib/services/google-oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST — revoke the Google token and stop sending. */
export const POST = route(async (ctx, req) => {
  requireAdmin(ctx, req);
  await disconnectGoogle(ctx);
  await refreshMailRuntime(ctx);
  return ok({ connected: false });
});
