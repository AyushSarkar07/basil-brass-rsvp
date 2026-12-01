/**
 * Central deterministic guest state-transition service. Nothing else writes reply_status /
 * final_status. Every change is validated against the transition table and audited.
 * The AI never calls this directly; it only produces a Decision that orchestration maps here.
 */
import type { Db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import type { Attendee, FinalStatus, GuestRow, ReplyStatus } from "@/lib/types";
import { audit } from "./repo";

const ALLOWED: Record<ReplyStatus, ReplyStatus[]> = {
  PENDING: ["ATTENDING", "DECLINED", "AMBIGUOUS", "NO_REPLY"],
  AMBIGUOUS: ["ATTENDING", "DECLINED", "UNRESOLVED", "NO_REPLY"],
  UNRESOLVED: ["ATTENDING", "DECLINED", "NO_REPLY"],
  ATTENDING: ["ATTENDING", "DECLINED", "WAITLISTED"],
  DECLINED: ["DECLINED", "ATTENDING"],
  NO_REPLY: [],
  WAITLISTED: [],
};

export function canTransition(from: ReplyStatus, to: ReplyStatus): boolean {
  return ALLOWED[from].includes(to);
}

export interface GuestPatch {
  reply_status: ReplyStatus;
  final_status?: FinalStatus | null;
  plus_one_count?: number | null;
  party_size?: number | null;
  attendee_dietary_details?: Attendee[] | null;
  reply_timestamp?: Date | null;
  first_clear_reply_timestamp?: Date | null;
  attending_confirmed_at?: Date | null;
  do_not_contact?: boolean;
  has_unprocessed_reply?: boolean;
  allocation_status?: GuestRow["allocation_status"];
  allocated_seats?: number;
  internal_reason?: string | null;
}

const PATCHABLE = [
  "final_status",
  "plus_one_count",
  "party_size",
  "attendee_dietary_details",
  "reply_timestamp",
  "first_clear_reply_timestamp",
  "attending_confirmed_at",
  "do_not_contact",
  "has_unprocessed_reply",
  "allocation_status",
  "allocated_seats",
  "internal_reason",
] as const;

/** Apply a validated transition. Uses optimistic concurrency on the previous reply_status. */
export async function transitionGuest(db: Db, guest: GuestRow, patch: GuestPatch, reason: string, actor = "system"): Promise<GuestRow> {
  if (!canTransition(guest.reply_status, patch.reply_status))
    throw new AppError("INVALID_REQUEST", `Illegal guest transition ${guest.reply_status} → ${patch.reply_status} for ${guest.guest_id}.`);
  if (patch.final_status === "ATTENDING" && (patch.allocated_seats ?? 0) <= 0)
    throw new AppError("CAPACITY_ALLOCATION_FAILED", "An attending guest must have allocated seats.");
  const sets: string[] = ["reply_status = $3", "updated_at = now()"];
  const params: unknown[] = [guest.id, guest.reply_status, patch.reply_status];
  for (const k of PATCHABLE) {
    if (k in patch) {
      params.push((patch as unknown as Record<string, unknown>)[k] ?? null);
      sets.push(`${k} = $${params.length}`);
    }
  }
  const rows = await db.query<GuestRow>(`update guests set ${sets.join(", ")} where id = $1 and reply_status = $2 returning *`, params);
  if (!rows[0]) throw new AppError("DATABASE_ERROR", `Guest ${guest.guest_id} changed concurrently; retry.`, { retryable: true });
  const pick = (g: GuestRow) => ({
    reply_status: g.reply_status,
    final_status: g.final_status,
    plus_one_count: g.plus_one_count,
    party_size: g.party_size,
    allocated_seats: g.allocated_seats,
    do_not_contact: g.do_not_contact,
    internal_reason: g.internal_reason,
  });
  await audit(db, { event_id: guest.event_id, guest_id: guest.id, action: "GUEST_STATE_CHANGED", previous: pick(guest), next: pick(rows[0]), reason, actor });
  return rows[0];
}
