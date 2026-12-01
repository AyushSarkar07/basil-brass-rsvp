import { getAppContext, refreshMailRuntime } from "@/lib/context";
import { isAppError } from "@/lib/errors";
import { finishGoogleAuth } from "@/lib/services/google-oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET — Google redirects here after consent. Protected by the single-use state value. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (q: string) => Response.redirect(new URL(`/?gmail=${q}`, url.origin), 303);
  if (url.searchParams.get("error")) return back("denied");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return back("error");
  try {
    const ctx = await getAppContext();
    await finishGoogleAuth(ctx, code, state);
    await refreshMailRuntime(ctx);
    return back("connected");
  } catch (e) {
    console.error("[oauth] connect failed:", isAppError(e) ? e.code : "unknown");
    return back(isAppError(e) && /expired|already used/.test(e.message) ? "expired" : "error");
  }
}
