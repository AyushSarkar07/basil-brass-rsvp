/**
 * Environment configuration. Read once, server-side only.
 * Secrets are never exported to client components and never logged.
 */
export type EmailMode = "mock" | "live";
export type AiProviderName = "gemini" | "heuristic";
export type EmailProviderName = "gmail-oauth" | "gmail" | "resend";

export interface AppConfig {
  emailMode: EmailMode;
  aiProvider: AiProviderName;
  aiProviderSetting: string;
  geminiApiKey: string | null;
  geminiModel: string;
  geminiTimeoutMs: number;
  aiMaxCallsPerEvent: number;
  aiConfidenceThreshold: number;
  aiCostPerMInputUsd: number;
  aiCostPerMOutputUsd: number;
  emailProvider: EmailProviderName;
  /** Live mode open to evaluators without a token (Gmail connect/disconnect still need the owner token). */
  publicAccess: boolean;
  liveMaxGuests: number;
  liveDailySendLimit: number;
  gmailUser: string | null;
  googleClientId: string | null;
  googleClientSecret: string | null;
  googleRedirectUri: string;
  tokenEncryptionKey: string | null;
  gmailAppPassword: string | null;
  imapPollSeconds: number;
  resendApiKey: string | null;
  emailFrom: string;
  inboundDomain: string;
  inboundWebhookSecret: string | null;
  resendWebhookSecret: string | null;
  cronSecret: string | null;
  adminApiToken: string | null;
  databaseUrl: string | null;
  pgliteDataDir: string | null;
  appUrl: string;
  rawReplyRetentionDays: number;
}

function num(v: string | undefined, d: number): number {
  if (v === undefined || v.trim() === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function str(v: string | undefined): string | null {
  return v && v.trim() !== "" ? v.trim() : null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const emailMode: EmailMode = env.EMAIL_MODE === "live" ? "live" : "mock";
  const geminiApiKey = str(env.GEMINI_API_KEY);
  const aiSetting = (env.AI_PROVIDER ?? "auto").trim().toLowerCase();
  let aiProvider: AiProviderName;
  if (aiSetting === "gemini") aiProvider = "gemini";
  else if (aiSetting === "heuristic") aiProvider = "heuristic";
  else aiProvider = geminiApiKey ? "gemini" : "heuristic";

  const onVercel = !!env.VERCEL;
  return {
    emailMode,
    aiProvider,
    aiProviderSetting: aiSetting,
    geminiApiKey,
    geminiModel: str(env.GEMINI_MODEL) ?? "gemini-2.5-flash",
    geminiTimeoutMs: num(env.GEMINI_TIMEOUT_MS, 15000),
    aiMaxCallsPerEvent: num(env.AI_MAX_CALLS_PER_EVENT, 600),
    aiConfidenceThreshold: num(env.AI_CONFIDENCE_THRESHOLD, 0.7),
    aiCostPerMInputUsd: num(env.AI_COST_PER_M_INPUT_USD, 0.3),
    aiCostPerMOutputUsd: num(env.AI_COST_PER_M_OUTPUT_USD, 2.5),
    emailProvider:
      env.EMAIL_PROVIDER === "resend" || env.EMAIL_PROVIDER === "gmail" || env.EMAIL_PROVIDER === "gmail-oauth"
        ? env.EMAIL_PROVIDER
        : str(env.GOOGLE_CLIENT_ID)
          ? "gmail-oauth"
          : str(env.GMAIL_USER)
            ? "gmail"
            : str(env.RESEND_API_KEY)
              ? "resend"
              : "gmail-oauth",
    publicAccess: env.PUBLIC_ACCESS === "true",
    liveMaxGuests: num(env.LIVE_MAX_GUESTS, 150),
    liveDailySendLimit: num(env.LIVE_DAILY_SEND_LIMIT, 300),
    googleClientId: str(env.GOOGLE_CLIENT_ID),
    googleClientSecret: str(env.GOOGLE_CLIENT_SECRET),
    googleRedirectUri:
      str(env.GOOGLE_REDIRECT_URI) ??
      `${str(env.APP_URL) ?? (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : "http://localhost:3000")}/api/v1/oauth/google/callback`,
    tokenEncryptionKey: str(env.TOKEN_ENCRYPTION_KEY),
    gmailUser: str(env.GMAIL_USER)?.toLowerCase() ?? null,
    // Google shows app passwords in groups of four; spaces are not part of the password.
    gmailAppPassword: str(env.GMAIL_APP_PASSWORD)?.replace(/\s+/g, "") ?? null,
    imapPollSeconds: num(env.IMAP_POLL_SECONDS, 20),
    resendApiKey: str(env.RESEND_API_KEY),
    emailFrom: str(env.EMAIL_FROM) ?? (str(env.GMAIL_USER) ? `Basil & Brass <${str(env.GMAIL_USER)}>` : "Basil & Brass <rsvp@example.com>"),
    inboundDomain: str(env.INBOUND_EMAIL_DOMAIN) ?? "rsvp.basilandbrass.test",
    inboundWebhookSecret: str(env.INBOUND_WEBHOOK_SECRET),
    resendWebhookSecret: str(env.RESEND_WEBHOOK_SECRET),
    cronSecret: str(env.CRON_SECRET),
    adminApiToken: str(env.ADMIN_API_TOKEN),
    databaseUrl: str(env.DATABASE_URL),
    pgliteDataDir: str(env.PGLITE_DATA_DIR) ?? (onVercel ? null : ".data/pglite"),
    appUrl: str(env.APP_URL) ?? (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : "http://localhost:3000"),
    rawReplyRetentionDays: num(env.RAW_REPLY_RETENTION_DAYS, 30),
  };
}

let cached: AppConfig | null = null;
export function getConfig(): AppConfig {
  if (!cached) cached = loadConfig();
  return cached;
}
