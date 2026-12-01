/**
 * Inbound email webhook verification and normalisation.
 * Two adapters: a generic HMAC-signed JSON format (any provider/forwarder) and Resend's
 * Svix-signed `email.received` events. Both verify signatures with constant-time comparison and
 * reject stale timestamps (replay protection). Guest identity comes ONLY from the per-guest token
 * in the rsvp+<token>@ address — never from the From header, which can be spoofed.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { AppError } from "@/lib/errors";

export const MAX_SKEW_SECONDS = 300;

function eq(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function signGeneric(secret: string, timestamp: string, body: string) {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function verifyGeneric(secret: string | null, headers: Headers, body: string, nowSec = Math.floor(Date.now() / 1000)) {
  if (!secret) throw new AppError("WEBHOOK_AUTH_FAILED", "Inbound webhook secret is not configured.");
  const ts = headers.get("x-bb-timestamp") ?? "";
  const sig = headers.get("x-bb-signature") ?? "";
  if (!/^\d+$/.test(ts) || Math.abs(nowSec - Number(ts)) > MAX_SKEW_SECONDS) throw new AppError("WEBHOOK_AUTH_FAILED", "Missing or stale webhook timestamp.");
  if (!sig || !eq(sig, signGeneric(secret, ts, body))) throw new AppError("WEBHOOK_AUTH_FAILED", "Invalid webhook signature.");
}

export function verifySvix(secret: string | null, headers: Headers, body: string, nowSec = Math.floor(Date.now() / 1000)) {
  if (!secret) throw new AppError("WEBHOOK_AUTH_FAILED", "Resend webhook secret is not configured.");
  const id = headers.get("svix-id") ?? "";
  const ts = headers.get("svix-timestamp") ?? "";
  const sigs = headers.get("svix-signature") ?? "";
  if (!id || !/^\d+$/.test(ts) || Math.abs(nowSec - Number(ts)) > MAX_SKEW_SECONDS) throw new AppError("WEBHOOK_AUTH_FAILED", "Missing or stale webhook headers.");
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
  const ok = sigs.split(" ").some((s) => {
    const [ver, val] = s.split(",");
    return ver === "v1" && !!val && eq(val, expected);
  });
  if (!ok) throw new AppError("WEBHOOK_AUTH_FAILED", "Invalid webhook signature.");
  return id;
}

export function extractToken(addresses: unknown): string | null {
  const list = (Array.isArray(addresses) ? addresses : [addresses]).filter((a): a is string => typeof a === "string");
  for (const a of list) {
    // rsvp+<token>@domain (Resend) or <mailbox>+<token>@gmail.com (Gmail plus-addressing)
    const m = a.match(/[A-Za-z0-9._%-]+\+([A-Za-z0-9_-]{16,64})@/i);
    if (m) return m[1];
  }
  return null;
}
