import { loadConfig, type AppConfig } from "@/lib/config";
import type { AppContext, Clock } from "@/lib/context";
import { createPgliteDb, createPostgresDb, type Db } from "@/lib/db";
import { validateEventWorkbook } from "@/lib/excel/validate";
import { buildWorkbook, type TemplateEvent, type TemplateGuest } from "@/lib/excel/template";
import { HeuristicInterpreter } from "@/lib/services/ai/heuristic";
import type { RsvpInterpreter } from "@/lib/services/ai/schema";
import { MockEmailProvider } from "@/lib/services/email/provider";
import { createEvent, startEvent } from "@/lib/services/events";
import { receiveRsvpReply } from "@/lib/services/replies";
import { advanceEventClock } from "@/lib/services/scheduler";
import { getEventByCode, listGuests } from "@/lib/services/repo";

export class FakeClock implements Clock {
  t: number;
  constructor(iso = "2026-12-01T10:00:00.000Z") {
    this.t = new Date(iso).getTime();
  }
  now() {
    return new Date(this.t);
  }
  advance(min: number) {
    this.t += min * 60_000;
  }
}

let shared: Db | null = null;
export async function sharedDb(): Promise<Db> {
  // TEST_DATABASE_URL runs the whole suite against a real Postgres server (CI / pre-deploy);
  // otherwise embedded PGlite.
  if (!shared) shared = process.env.TEST_DATABASE_URL ? await createPostgresDb(process.env.TEST_DATABASE_URL) : await createPgliteDb(null);
  return shared;
}

export async function resetDb(db: Db) {
  await db.query(`truncate events, ai_calls, audit_logs, email_logs, reply_logs, jobs, guests, oauth_accounts, oauth_states cascade`);
}

export async function makeCtx(over: { ai?: RsvpInterpreter; config?: Partial<AppConfig> } = {}) {
  const db = await sharedDb();
  await resetDb(db);
  const clock = new FakeClock();
  const email = new MockEmailProvider();
  const ctx: AppContext = {
    db,
    clock,
    email,
    ai: over.ai ?? new HeuristicInterpreter(),
    config: { ...loadConfig({ EMAIL_MODE: "mock", AI_PROVIDER: "heuristic" } as unknown as NodeJS.ProcessEnv), ...over.config },
    sleep: async () => {},
  };
  return { ctx, db, clock, email };
}

export function guests(n: number, vipIdx: number[] = []): TemplateGuest[] {
  return Array.from({ length: n }, (_, i) => ({
    guest_id: `G${String(i + 1).padStart(3, "0")}`,
    name: `Guest ${i + 1}`,
    email: `guest${i + 1}@example.com`,
    vip: vipIdx.includes(i) ? "Yes" : "No",
  }));
}

export const EV = (over: Partial<TemplateEvent> = {}): TemplateEvent => ({
  event_id: "EV-01",
  event_name: "Annual Client Dinner",
  venue_capacity: 60,
  host_email: "host@example.com",
  reminder_gap_minutes: 15,
  rsvp_window_minutes: 45,
  ...over,
});

export async function setupEvent(ctx: AppContext, opts: { event?: Partial<TemplateEvent>; guests?: TemplateGuest[]; start?: boolean } = {}) {
  const buf = await buildWorkbook({ event: EV(opts.event), guests: opts.guests ?? guests(3) });
  const wb = await validateEventWorkbook(buf, "guests.xlsx");
  await createEvent(ctx, wb, "guests.xlsx");
  if (opts.start !== false) await startEvent(ctx, wb.event.event_id);
  return getEventByCode(ctx.db, wb.event.event_id);
}

export async function reply(ctx: AppContext, guestCode: string, text: string, eventCode = "EV-01", id?: string) {
  return receiveRsvpReply(ctx, { event_code: eventCode, guest_code: guestCode, text, provider_message_id: id ?? null, source: "api" });
}

export async function advance(ctx: AppContext, minutes: number, eventCode = "EV-01") {
  const ev = await getEventByCode(ctx.db, eventCode);
  return advanceEventClock(ctx, ev, minutes);
}

export async function outbox(db: Db, where = "true", params: unknown[] = []) {
  return db.query<{ email_type: string; recipient: string; subject: string; body: string; delivery_status: string; guest_code: string | null }>(
    `select email_type, recipient, subject, body, delivery_status, guest_code from email_logs where ${where} order by created_at, id`,
    params,
  );
}

export async function guestByCode(db: Db, code: string, eventCode = "EV-01") {
  const ev = await getEventByCode(db, eventCode);
  return (await listGuests(db, ev.id)).find((g) => g.guest_id === code)!;
}
