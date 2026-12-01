/**
 * TOOL: allocate_event_capacity
 * Description: Deterministically allocate venue seats to attending parties.
 *   Priority: attending VIPs first, then other attending guests; within each group by the time the
 *   guest first clearly confirmed attendance; spreadsheet order breaks ties. A party (guest + plus-ones)
 *   is indivisible: it is either fully allocated or fully waitlisted. A party that does not fit is
 *   waitlisted and the algorithm continues to later (possibly smaller) parties.
 * Input: capacity (integer ≥ 0) and attending candidates. Output: per-guest allocation + totals.
 * Error codes: CAPACITY_ALLOCATION_FAILED (invalid input). Retry: no. Side effects: none (pure).
 * Safe to call twice: yes — identical input always yields identical output. No LLM involvement.
 */
import { AppError } from "@/lib/errors";

export interface AllocationCandidate {
  guest_id: string;
  vip: boolean;
  party_size: number;
  confirmed_at: Date | string | number;
  row_index: number;
}

export interface AllocationResult {
  allocations: { guest_id: string; status: "ALLOCATED" | "WAITLISTED"; allocated_seats: number; priority_rank: number }[];
  total_allocated: number;
  remaining_seats: number;
  waitlisted: string[];
}

export function allocateEventCapacity(capacity: number, candidates: AllocationCandidate[]): AllocationResult {
  if (!Number.isInteger(capacity) || capacity < 0) throw new AppError("CAPACITY_ALLOCATION_FAILED", "Venue capacity must be a non-negative integer.");
  const seen = new Set<string>();
  for (const c of candidates) {
    if (!Number.isInteger(c.party_size) || c.party_size < 1)
      throw new AppError("CAPACITY_ALLOCATION_FAILED", `Guest ${c.guest_id} has an invalid party size.`);
    if (seen.has(c.guest_id)) throw new AppError("CAPACITY_ALLOCATION_FAILED", `Guest ${c.guest_id} appears twice.`);
    seen.add(c.guest_id);
  }
  const ts = (d: Date | string | number) => new Date(d).getTime();
  const ordered = [...candidates].sort(
    (a, b) =>
      Number(b.vip) - Number(a.vip) ||
      ts(a.confirmed_at) - ts(b.confirmed_at) ||
      a.row_index - b.row_index ||
      (a.guest_id < b.guest_id ? -1 : a.guest_id > b.guest_id ? 1 : 0),
  );
  let remaining = capacity;
  const allocations: AllocationResult["allocations"] = [];
  ordered.forEach((c, i) => {
    if (c.party_size <= remaining) {
      remaining -= c.party_size;
      allocations.push({ guest_id: c.guest_id, status: "ALLOCATED", allocated_seats: c.party_size, priority_rank: i + 1 });
    } else {
      allocations.push({ guest_id: c.guest_id, status: "WAITLISTED", allocated_seats: 0, priority_rank: i + 1 });
    }
  });
  const total = capacity - remaining;
  if (total > capacity) throw new AppError("CAPACITY_ALLOCATION_FAILED", "Allocation exceeded capacity.");
  return {
    allocations,
    total_allocated: total,
    remaining_seats: remaining,
    waitlisted: allocations.filter((a) => a.status === "WAITLISTED").map((a) => a.guest_id),
  };
}
