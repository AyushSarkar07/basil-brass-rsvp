/**
 * Modular outbound email providers. MockEmailProvider never sends real email: the persistent
 * outbox is the email_logs table. ResendEmailProvider is used only when EMAIL_MODE=live.
 */
export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
  replyTo?: string | null;
  idempotencyKey: string;
}

export type SendResult = { ok: true; providerMessageId: string } | { ok: false; retryable: boolean; errorCode: string; message: string };

export interface EmailProvider {
  readonly name: string;
  send(msg: OutboundEmail): Promise<SendResult>;
}

export class MockEmailProvider implements EmailProvider {
  readonly name = "mock";
  /** Optional failure injection for tests: return a failure for matching messages. */
  failWith: ((msg: OutboundEmail) => SendResult | null) | null = null;
  sent: OutboundEmail[] = [];
  private seq = 0;
  async send(msg: OutboundEmail): Promise<SendResult> {
    const f = this.failWith?.(msg);
    if (f) return f;
    this.sent.push(msg);
    this.seq += 1;
    return { ok: true, providerMessageId: `mock-${Date.now().toString(36)}-${this.seq}` };
  }
}

export class ResendEmailProvider implements EmailProvider {
  readonly name = "resend";
  constructor(
    private apiKey: string,
    private from: string,
    private timeoutMs = 10000,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  async send(msg: OutboundEmail): Promise<SendResult> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
          // Resend de-duplicates retries carrying the same key for 24h.
          "idempotency-key": msg.idempotencyKey.slice(0, 256),
        },
        body: JSON.stringify({
          from: this.from,
          to: [msg.to],
          subject: msg.subject,
          text: msg.text,
          ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
        }),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { id?: string };
        return { ok: true, providerMessageId: data.id ?? "resend-unknown" };
      }
      const retryable = res.status === 429 || res.status >= 500;
      return { ok: false, retryable, errorCode: `HTTP_${res.status}`, message: `Resend returned HTTP ${res.status}` };
    } catch (e) {
      const aborted = (e as Error)?.name === "AbortError";
      return { ok: false, retryable: true, errorCode: aborted ? "TIMEOUT" : "NETWORK", message: aborted ? "Email provider timed out" : "Email provider unreachable" };
    } finally {
      clearTimeout(timer);
    }
  }
}
