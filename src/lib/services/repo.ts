import type { AppContext } from "@/lib/context";
import type { Db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import type { EventRow, GuestRow } from "@/lib/types";

export async function audit(
  db: Db,
  e: { event_id?: string | null; guest_id?: string | null; action: string; previous?: unknown; next?: unknown; reason?: string | null; actor?: string },
) {
  await db.query(
    `insert into audit_logs (event_id, guest_id, action, previous_state, new_state, reason, actor) values ($1,$2,$3,$4,$5,$6,$7)`,
    [e.event_id ?? null, e.guest_id ?? null, e.action, e.previous ?? null, e.next ?? null, e.reason ?? null, e.actor ?? "system"],
  );
}

export async function findEventByCode(db: Db, code: string): Promise<EventRow | null> {
  const rows = await db.query<EventRow>(`select * from events where upper(event_id) = upper($1)`, [code.trim()]);
  return rows[0] ?? null;
}

export async function getEventByCode(db: Db, code: string): Promise<EventRow> {
  const ev = await findEventByCode(db, code);
  if (!ev) throw new AppError("EVENT_NOT_FOUND", `Event ${code} was not found.`);
  return ev;
}

export async function getEventById(db: Db, id: string): Promise<EventRow> {
  const rows = await db.query<EventRow>(`select * from events where id = $1`, [id]);
  if (!rows[0]) throw new AppError("EVENT_NOT_FOUND", `Event was not found.`);
  return rows[0];
}

export async function listGuests(db: Db, eventUuid: string): Promise<GuestRow[]> {
  return db.query<GuestRow>(`select * from guests where event_id = $1 order by row_index`, [eventUuid]);
}

export async function getGuest(db: Db, guestUuid: string): Promise<GuestRow> {
  const rows = await db.query<GuestRow>(`select * from guests where id = $1`, [guestUuid]);
  if (!rows[0]) throw new AppError("GUEST_NOT_FOUND", "Guest was not found.");
  return rows[0];
}

export async function findGuestByCode(db: Db, eventUuid: string, guestCode: string): Promise<GuestRow> {
  const rows = await db.query<GuestRow>(`select * from guests where event_id = $1 and upper(guest_id) = upper($2)`, [eventUuid, guestCode.trim()]);
  if (!rows[0]) throw new AppError("GUEST_NOT_FOUND", `Guest ${guestCode} was not found in this event.`);
  return rows[0];
}

/** Effective "now" for an event: real time plus the demo-only simulated offset. */
export function eventNow(ctx: AppContext, ev: Pick<EventRow, "clock_offset_minutes">): Date {
  return new Date(ctx.clock.now().getTime() + (ev.clock_offset_minutes ?? 0) * 60_000);
}

export function isWindowOpen(ctx: AppContext, ev: EventRow): boolean {
  return ev.event_status === "ACTIVE" && !!ev.closes_at && eventNow(ctx, ev).getTime() < new Date(ev.closes_at).getTime();
}
