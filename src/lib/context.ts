/**
 * Application context: every service receives its dependencies explicitly
 * (database, clock, email provider, AI interpreter, config). Tests inject fakes.
 */
import { getConfig, type AppConfig } from "./config";
import { getDb, type Db } from "./db";
import { GeminiInterpreter } from "./services/ai/gemini";
import { HeuristicInterpreter } from "./services/ai/heuristic";
import type { RsvpInterpreter } from "./services/ai/schema";
import { MockEmailProvider, ResendEmailProvider, type EmailProvider } from "./services/email/provider";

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
  /** Delay used for in-process retry backoff; tests set it to zero. */
  sleep: (ms: number) => Promise<void>;
}

export function buildEmailProvider(config: AppConfig): EmailProvider {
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
  if (config.aiProvider === "gemini") return new GeminiInterpreter(config.geminiApiKey, config.geminiModel, config.geminiTimeoutMs);
  return new HeuristicInterpreter();
}

const g = globalThis as unknown as { __bbCtx?: Promise<AppContext> };

export function getAppContext(): Promise<AppContext> {
  if (!g.__bbCtx) {
    g.__bbCtx = (async () => {
      const config = getConfig();
      return {
        db: await getDb(),
        clock: systemClock,
        email: buildEmailProvider(config),
        ai: buildInterpreter(config),
        config,
        sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
      };
    })().catch((e) => {
      g.__bbCtx = undefined;
      throw e;
    });
  }
  return g.__bbCtx!;
}
