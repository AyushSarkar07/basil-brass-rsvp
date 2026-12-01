import { timingSafeEqual } from "node:crypto";
import { getAppContext, type AppContext } from "./context";
import { AppError, toAppError } from "./errors";

export function ok(data: Record<string, unknown>, status = 200) {
  return Response.json({ ok: true, ...data }, { status, headers: { "cache-control": "no-store" } });
}

export function fail(e: unknown) {
  const err = toAppError(e);
  if (err.code === "INTERNAL_ERROR" || err.code === "DATABASE_ERROR") {
    // Log the class of failure only — never request bodies or secrets.
    console.error(`[api] ${err.code}:`, e instanceof Error ? e.message.slice(0, 300) : "unknown");
  }
  return Response.json({ ok: false, error: err.toJSON() }, { status: err.status, headers: { "cache-control": "no-store" } });
}

/** Wrap a route handler with context creation and structured error mapping. */
export function route<A extends unknown[]>(fn: (ctx: AppContext, req: Request, ...rest: A) => Promise<Response>) {
  return async (req: Request, ...rest: A): Promise<Response> => {
    try {
      const ctx = await getAppContext();
      return await fn(ctx, req, ...rest);
    } catch (e) {
      return fail(e);
    }
  };
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : null;
}

/**
 * Administrative operations are open in mock mode (public assessment flow, no real email) and
 * require ADMIN_API_TOKEN in live mode, where they would trigger real emails.
 */
export function requireAdmin(ctx: AppContext, req: Request) {
  if (ctx.config.emailMode === "mock" || ctx.config.publicAccess) return;
  requireOwner(ctx, req);
}

/** Owner-only actions (connecting or disconnecting the sending Gmail): always need the token in live mode. */
export function requireOwner(ctx: AppContext, req: Request) {
  if (ctx.config.emailMode === "mock") return;
  const token = bearer(req);
  if (!ctx.config.adminApiToken || !token || !safeEqual(token, ctx.config.adminApiToken))
    throw new AppError("UNAUTHORIZED", "A valid admin bearer token is required in live mode.");
}

/** Read endpoints exposing guest data: open in mock mode, admin token required in live mode. */
export const requireReader = requireAdmin;

export function requireDemo(ctx: AppContext) {
  if (ctx.config.emailMode !== "mock") throw new AppError("DEMO_DISABLED", "Demo tools are disabled in live mode.");
}

/** Scheduler endpoint: CRON_SECRET (Vercel Cron sends it as a bearer token) when configured. */
export function requireCron(ctx: AppContext, req: Request) {
  const secret = ctx.config.cronSecret;
  if (!secret) {
    if (ctx.config.emailMode === "mock") return;
    throw new AppError("UNAUTHORIZED", "CRON_SECRET must be configured in live mode.");
  }
  const token = bearer(req); // header only — secrets in URLs end up in access logs
  if (!token || !safeEqual(token, secret)) throw new AppError("UNAUTHORIZED", "Invalid scheduler secret.");
}

// Best-effort per-instance rate limiter (serverless instances do not share memory).
const buckets = new Map<string, { n: number; reset: number }>();
export function rateLimit(req: Request, key: string, limit: number, windowMs = 60_000) {
  const ip = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
  const k = `${key}:${ip}`;
  const now = Date.now();
  const b = buckets.get(k);
  if (!b || b.reset < now) {
    buckets.set(k, { n: 1, reset: now + windowMs });
    if (buckets.size > 5000) for (const [kk, v] of buckets) if (v.reset < now) buckets.delete(kk);
    return;
  }
  b.n++;
  if (b.n > limit) throw new AppError("RATE_LIMITED", "Too many requests; please slow down.");
}

export async function readJson<T = Record<string, unknown>>(req: Request, maxBytes = 64 * 1024): Promise<T> {
  const text = await req.text();
  if (text.length > maxBytes) throw new AppError("INVALID_REQUEST", "Request body is too large.");
  if (!text.trim()) return {} as T;
  try {
    const v = JSON.parse(text);
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
    return v as T;
  } catch {
    throw new AppError("INVALID_REQUEST", "Request body must be a JSON object.");
  }
}

export type Params<K extends string> = { params: Promise<Record<K, string>> };
