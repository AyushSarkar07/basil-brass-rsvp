/**
 * Gmail through the Gmail API with the OAuth-connected account (no password stored).
 * Sending: users.messages.send with a MIME message built by nodemailer.
 * Replies: only unread messages from the last 3 days whose subject carries our RSVP subjects are
 * listed; their recipient headers are checked for a guest token, and only tokened ones are read in
 * full and marked read. Other mail is never opened or marked.
 */
import type { AppContext } from "@/lib/context";
import { isAppError } from "@/lib/errors";
import type { EmailProvider, OutboundEmail, SendResult } from "./email/provider";
import { googleAccessToken } from "./google-oauth";
import { extractToken } from "./inbound";
import type { InboundMessage, InboundSource } from "./inbound-gmail";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

async function buildMime(from: string, msg: OutboundEmail): Promise<Buffer> {
  const nodemailer = (await import("nodemailer")).default;
  const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  const info = await t.sendMail({
    from,
    to: msg.to,
    subject: msg.subject,
    text: msg.text,
    ...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
    headers: { "X-BB-Key": msg.idempotencyKey.slice(0, 200) },
  });
  return info.message as Buffer;
}

export class GmailApiProvider implements EmailProvider {
  readonly name = "gmail-api";
  constructor(
    private ctx: AppContext,
    private from: () => string,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  async send(msg: OutboundEmail): Promise<SendResult> {
    let token: string;
    try {
      token = await googleAccessToken(this.ctx, this.fetchImpl);
    } catch (e) {
      const retryable = isAppError(e) && e.retryable;
      return { ok: false, retryable, errorCode: retryable ? "TOKEN_REFRESH" : "NOT_CONNECTED", message: isAppError(e) ? e.message : "Gmail not connected" };
    }
    const raw = (await buildMime(this.from(), msg)).toString("base64url");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15_000);
    try {
      const res = await this.fetchImpl(`${API}/messages/send`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ raw }),
      });
      if (res.ok) return { ok: true, providerMessageId: ((await res.json()) as { id?: string }).id ?? "gmail-api" };
      const retryable = res.status === 429 || res.status >= 500;
      return { ok: false, retryable, errorCode: `HTTP_${res.status}`, message: `Gmail API returned HTTP ${res.status}` };
    } catch (e) {
      const aborted = (e as Error)?.name === "AbortError";
      return { ok: false, retryable: true, errorCode: aborted ? "TIMEOUT" : "NETWORK", message: "Gmail API unreachable" };
    } finally {
      clearTimeout(timer);
    }
  }
}

type Header = { name: string; value: string };

export class GmailApiSource implements InboundSource {
  readonly name = "gmail-api";
  constructor(
    private ctx: AppContext,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async get<T>(path: string, init?: RequestInit): Promise<T> {
    const token = await googleAccessToken(this.ctx, this.fetchImpl);
    const res = await this.fetchImpl(`${API}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init?.headers } });
    if (!res.ok) throw new Error(`Gmail API HTTP ${res.status}`);
    if (res.status === 204) return {} as T;
    return (await res.json()) as T;
  }

  async fetchUnread(): Promise<InboundMessage[]> {
    const { simpleParser } = await import("mailparser");
    // Every email we send has "RSVP" in the subject ("RSVP for", "clarify your RSVP", "RSVP received"),
    // so replies ("Re: …") match; nothing else in the inbox is listed.
    const q = encodeURIComponent('is:unread newer_than:3d subject:RSVP');
    const list = await this.get<{ messages?: { id: string }[] }>(`/messages?q=${q}&maxResults=100`);
    const out: InboundMessage[] = [];
    for (const { id } of list.messages ?? []) {
      const meta = await this.get<{ payload?: { headers?: Header[] } }>(
        `/messages/${id}?format=metadata&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Delivered-To`,
      );
      const to = (meta.payload?.headers ?? []).filter((h) => /^(to|cc|delivered-to)$/i.test(h.name)).map((h) => h.value);
      if (!extractToken(to)) continue; // not a reply to one of our invitations: leave it alone
      const full = await this.get<{ raw?: string }>(`/messages/${id}?format=raw`);
      if (!full.raw) continue;
      const parsed = await simpleParser(Buffer.from(full.raw, "base64url"));
      out.push({
        id,
        messageId: parsed.messageId ?? `gmail-${id}`,
        to,
        text: parsed.text ?? (typeof parsed.html === "string" ? parsed.html.replace(/<[^>]+>/g, " ") : ""),
      });
    }
    return out;
  }

  async markProcessed(ids: string[]) {
    if (!ids.length) return;
    await this.get(`/messages/batchModify`, { method: "POST", body: JSON.stringify({ ids, removeLabelIds: ["UNREAD"] }) }).catch(async () => {
      // batchModify returns 204 with no body; fall back to per-message modify on any parse/HTTP issue
      for (const id of ids) await this.get(`/messages/${id}/modify`, { method: "POST", body: JSON.stringify({ removeLabelIds: ["UNREAD"] }) }).catch(() => {});
    });
  }
}
