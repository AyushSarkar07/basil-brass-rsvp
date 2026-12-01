/**
 * Reads guest replies from the Gmail inbox over IMAP (same app password as sending).
 *
 * Only messages addressed to the plus-address (name+<token>@gmail.com) are touched: the rest of
 * the mailbox is never read, parsed or marked. A message is marked \Seen only once the app has
 * stored it (processed, duplicate, or rejected for a permanent reason); transient failures stay
 * unread and are picked up by the next poll. The From header is never used to identify a guest.
 */
import type { AppContext } from "@/lib/context";
import { isAppError } from "@/lib/errors";
import { extractToken } from "./inbound";
import { receiveRsvpReply } from "./replies";

export interface InboundMessage {
  /** Provider id of the message (IMAP uid or Gmail API id), used only to mark it read. */
  id: string;
  messageId: string;
  to: string[];
  text: string;
}

export interface InboundSource {
  readonly name: string;
  fetchUnread(): Promise<InboundMessage[]>;
  markProcessed(ids: string[]): Promise<void>;
}

export class GmailImapSource implements InboundSource {
  readonly name = "gmail-imap";
  constructor(
    private user: string,
    private appPassword: string,
  ) {}

  private async client() {
    const { ImapFlow } = await import("imapflow");
    const c = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user: this.user, pass: this.appPassword }, logger: false });
    await c.connect();
    return c;
  }

  async fetchUnread(): Promise<InboundMessage[]> {
    const { simpleParser } = await import("mailparser");
    const local = this.user.split("@")[0].split("+")[0];
    const c = await this.client();
    const out: InboundMessage[] = [];
    try {
      const lock = await c.getMailboxLock("INBOX");
      try {
        const since = new Date(Date.now() - 3 * 86_400_000);
        const uids = (await c.search({ seen: false, since, to: `${local}+` }, { uid: true })) || [];
        for (const uid of uids.slice(0, 200)) {
          const msg = await c.fetchOne(String(uid), { source: true }, { uid: true });
          if (!msg || !msg.source) continue;
          const parsed = await simpleParser(msg.source);
          const addr = (v: unknown): string[] => {
            const list = Array.isArray(v) ? v : v ? [v] : [];
            return list.flatMap((a: { value?: { address?: string }[] }) => (a.value ?? []).map((x) => x.address ?? ""));
          };
          const delivered = parsed.headers.get("delivered-to");
          const to = [...addr(parsed.to), ...addr(parsed.cc), ...(typeof delivered === "string" ? [delivered] : [])];
          out.push({
            id: String(uid),
            messageId: parsed.messageId ?? `uid-${uid}`,
            to,
            text: parsed.text ?? (typeof parsed.html === "string" ? parsed.html.replace(/<[^>]+>/g, " ") : ""),
          });
        }
      } finally {
        lock.release();
      }
    } finally {
      await c.logout().catch(() => {});
    }
    return out;
  }

  async markProcessed(ids: string[]) {
    const uids = ids.map(Number);
    if (!uids.length) return;
    const c = await this.client();
    try {
      const lock = await c.getMailboxLock("INBOX");
      try {
        await c.messageFlagsAdd(uids.join(","), ["\\Seen"], { uid: true });
      } finally {
        lock.release();
      }
    } finally {
      await c.logout().catch(() => {});
    }
  }
}

const g = globalThis as unknown as { __bbLastPoll?: number; __bbPolling?: Promise<unknown> };

/** Poll the inbox (throttled per process) and feed every tokened reply into receive_rsvp_reply. */
export async function pollInbound(ctx: AppContext, opts: { force?: boolean } = {}) {
  const src = ctx.inbound;
  if (!src) return { polled: false, processed: 0, skipped: 0, errors: 0 };
  const now = Date.now();
  if (!opts.force && g.__bbLastPoll && now - g.__bbLastPoll < ctx.config.imapPollSeconds * 1000) return { polled: false, processed: 0, skipped: 0, errors: 0 };
  if (g.__bbPolling) return { polled: false, processed: 0, skipped: 0, errors: 0 };
  g.__bbLastPoll = now;
  const run = (async () => {
    let processed = 0, skipped = 0, errors = 0;
    const done: string[] = [];
    let msgs: InboundMessage[] = [];
    try {
      msgs = await src.fetchUnread();
    } catch {
      return { polled: true, processed, skipped, errors: 1 };
    }
    for (const m of msgs) {
      const token = extractToken(m.to.map((a) => `<${a}>`));
      if (!token) {
        skipped++;
        continue; // not ours to touch
      }
      try {
        await receiveRsvpReply(ctx, { token, text: m.text, provider_message_id: `gmail:${m.messageId}`, source: "webhook" });
        processed++;
        done.push(m.id);
      } catch (e) {
        // A plus-address that is not one of our guest tokens is someone else's mail: leave it untouched.
        if (isAppError(e) && e.code === "GUEST_NOT_FOUND") skipped++;
        // Permanent outcomes (closed window, already processed, empty reply) are stored: mark them read.
        else if (isAppError(e) && !e.retryable) done.push(m.id);
        else errors++;
      }
    }
    await src.markProcessed(done).catch(() => {});
    return { polled: true, processed, skipped, errors };
  })();
  g.__bbPolling = run;
  try {
    return await run;
  } finally {
    g.__bbPolling = undefined;
  }
}
