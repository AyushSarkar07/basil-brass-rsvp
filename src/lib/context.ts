/**
 * Application context: every service receives its dependencies explicitly
 * (database, clock, email provider, AI interpreter, config). Tests inject fakes.
 */
import { getConfig, type AppConfig } from "./config";
import { getDb, type Db } from "./db";
import { GeminiInterpreter } from "./services/ai/gemini";
import { FallbackInterpreter } from "./services/ai/fallback";
import { HeuristicInterpreter } from "./services/ai/heuristic";
import type { RsvpInterpreter } from "./services/ai/schema";
import { GmailEmailProvider, MockEmailProvider, ResendEmailProvider, type EmailProvider } from "./services/email/provider";
import { GmailImapSource, type InboundSource } from "./services/inbound-gmail";
import { GmailApiProvider, GmailApiSource } from "./services/gmail-api";
import { loadGoogleAccount } from "./services/google-oauth";

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

export interface AppContext {
  db: Db;
  clock: Clock;
  email: EmailProvider;
  ai: RsvpInterpreter;
  config: AppConfig;
  /** Live Gmail mode: the inbox the guests' replies arrive in. Absent in mock mode. */
  inbound?: InboundSource;
  /** Delay used for in-process retry backoff; tests set it to zero. */
  sleep: (ms: number) => Promise<void>;
}

export function buildEmailProvider(config: AppConfig): EmailProvider {
  if (config.emailMode === "live" && config.emailProvider === "gmail") {
    if (!config.gmailUser || !config.gmailAppPassword) {
      return {
        name: "gmail-unconfigured",
        async send() {
          return { ok: false, retryable: false, errorCode: "NO_CREDENTIALS", message: "GMAIL_USER and GMAIL_APP_PASSWORD are not configured" };
        },
      };
    }
    return new GmailEmailProvider(config.gmailUser, config.gmailAppPassword, config.emailFrom);
  }
  if (config.emailMode === "live") {
    if (!config.resendApiKey) {
      // Fail closed: live mode without credentials must not silently pretend to send.
      return {
        name: "resend-unconfigured",
        async send() {
          return { ok: false, retryable: false, errorCode: "NO_CREDENTIALS", message: "RESEND_API_KEY is not configured" };
        },
      };
    }
    return new ResendEmailProvider(config.resendApiKey, config.emailFrom);
  }
  return new MockEmailProvider();
}

export function buildInterpreter(config: AppConfig): RsvpInterpreter {
  if (config.aiProvider === "gemini")
    return new FallbackInterpreter(new GeminiInterpreter(config.geminiApiKey, config.geminiModel, config.geminiTimeoutMs), new HeuristicInterpreter());
  return new HeuristicInterpreter();
}

/**
 * Gmail via OAuth: the sending address is whichever Google account was connected. Called at start-up
 * and again right after Connect Gmail / Disconnect, so no restart is needed.
 */
export async function refreshMailRuntime(ctx: AppContext) {
  if (ctx.config.emailProvider !== "gmail-oauth") return;
  const acc = await loadGoogleAccount(ctx).catch(() => null);
  ctx.config.gmailUser = acc?.email ?? null;
  if (!process.env.EMAIL_FROM?.trim() && acc) ctx.config.emailFrom = `Basil & Brass <${acc.email}>`;
  if (ctx.config.emailMode === "live") {
    ctx.email = new GmailApiProvider(ctx, () => ctx.config.emailFrom);
    ctx.inbound = acc ? new GmailApiSource(ctx) : undefined;
  }
}

const g = globalThis as unknown as { __bbCtx?: Promise<AppContext> };

export function getAppContext(): Promise<AppContext> {
  if (!g.__bbCtx) {
    g.__bbCtx = (async () => {
      const config = { ...getConfig() }; // per-context copy: the connected Gmail address is filled in at runtime
      const ctx: AppContext = {
        db: await getDb(),
        clock: systemClock,
        email: buildEmailProvider(config),
        ai: buildInterpreter(config),
        config,
        inbound:
          config.emailMode === "live" && config.emailProvider === "gmail" && config.gmailUser && config.gmailAppPassword
            ? new GmailImapSource(config.gmailUser, config.gmailAppPassword)
            : undefined,
        sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
      };
      await refreshMailRuntime(ctx);
      return ctx;
    })().catch((e) => {
      g.__bbCtx = undefined;
      throw e;
    });
  }
  return g.__bbCtx!;
}
