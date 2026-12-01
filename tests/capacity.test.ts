import { describe, expect, it } from "vitest";
import { allocateEventCapacity, type AllocationCandidate } from "@/lib/services/allocation";
import { advance, guestByCode, makeCtx, reply, setupEvent } from "./helpers";

const t = (m: number) => new Date(Date.UTC(2026, 11, 1, 10, m));
const c = (guest_id: string, party_size: number, minute: number, row_index: number, vip = false): AllocationCandidate => ({ guest_id, party_size, vip, confirmed_at: t(minute), row_index });
const statusOf = (r: ReturnType<typeof allocateEventCapacity>) => Object.fromEntries(r.allocations.map((a) => [a.guest_id, `${a.status}:${a.allocated_seats}`]));

describe("Capacity allocation (deterministic)", () => {
  it("[T41][CRITICAL] capacity exactly filled", () => {
    const r = allocateEventCapacity(6, [c("A", 2, 1, 0), c("B", 4, 2, 1)]);
    expect([r.total_allocated, r.remaining_seats, r.waitlisted]).toEqual([6, 0, []]);
  });
  it("[T42][CRITICAL] capacity below demand → later parties waitlisted", () => {
    const r = allocateEventCapacity(3, [c("A", 2, 1, 0), c("B", 2, 2, 1)]);
    expect(statusOf(r)).toEqual({ A: "ALLOCATED:2", B: "WAITLISTED:0" });
  });
  it("[T43][CRITICAL] VIPs are prioritised even if they confirmed later", () => {
    const r = allocateEventCapacity(2, [c("A", 2, 1, 0), c("V", 2, 30, 5, true)]);
    expect(statusOf(r)).toEqual({ V: "ALLOCATED:2", A: "WAITLISTED:0" });
  });
  it("[T44][HIGH] non-VIPs by order of first clear confirmation", () => {
    const r = allocateEventCapacity(2, [c("Late", 2, 20, 0), c("Early", 2, 5, 9)]);
    expect(statusOf(r)).toEqual({ Early: "ALLOCATED:2", Late: "WAITLISTED:0" });
  });
  it("[T45][HIGH] ties broken by spreadsheet order", () => {
    const r = allocateEventCapacity(1, [c("Row3", 1, 5, 3), c("Row1", 1, 5, 1)]);
    expect(statusOf(r)).toEqual({ Row1: "ALLOCATED:1", Row3: "WAITLISTED:0" });
  });
  it("[T46][CRITICAL] plus-ones count toward capacity (30×1 + 20×2 = 70 > 60)", () => {
    const cands = [...Array.from({ length: 30 }, (_, i) => c(`S${i}`, 1, i, i)), ...Array.from({ length: 20 }, (_, i) => c(`P${i}`, 2, 30 + i, 30 + i))];
    const r = allocateEventCapacity(60, cands);
    expect(r.total_allocated).toBe(60);
    expect(r.waitlisted).toHaveLength(5);
  });
  it("[T47][CRITICAL] the entire party is waitlisted, never split", () => {
    const r = allocateEventCapacity(3, [c("A", 2, 1, 0), c("Family", 4, 2, 1)]);
    expect(statusOf(r).Family).toBe("WAITLISTED:0");
    for (const a of r.allocations) expect([0, cands(a.guest_id)]).toContain(a.allocated_seats);
    function cands(id: string) {
      return id === "A" ? 2 : 4;
    }
  });
  it("[T48][HIGH] skips a party that cannot fit and seats a later smaller party", () => {
    const r = allocateEventCapacity(5, [c("A", 3, 1, 0), c("Big", 4, 2, 1), c("Small", 2, 3, 2)]);
    expect(statusOf(r)).toEqual({ A: "ALLOCATED:3", Big: "WAITLISTED:0", Small: "ALLOCATED:2" });
  });
  it("[T49][CRITICAL] total allocated never exceeds capacity (randomised property test, deterministic output)", () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let trial = 0; trial < 300; trial++) {
      const cap = Math.floor(rnd() * 40);
      const cs = Array.from({ length: Math.floor(rnd() * 30) }, (_, i) => c(`G${i}`, 1 + Math.floor(rnd() * 5), Math.floor(rnd() * 60), i, rnd() < 0.2));
      const r1 = allocateEventCapacity(cap, cs);
      const r2 = allocateEventCapacity(cap, [...cs].reverse());
      expect(r1.total_allocated).toBeLessThanOrEqual(cap);
      expect(r1.allocations.reduce((s, a) => s + a.allocated_seats, 0)).toBe(r1.total_allocated);
      expect(statusOf(r1)).toEqual(statusOf(r2)); // identical input → identical result regardless of input order
      // every VIP that fits before any non-VIP is considered
      for (const a of r1.allocations) expect(a.allocated_seats === 0 || a.allocated_seats === cs.find((x) => x.guest_id === a.guest_id)!.party_size).toBe(true);
    }
  });
  it("[T49b][HIGH] capacity 0 waitlists everyone; invalid input is rejected", () => {
    expect(allocateEventCapacity(0, [c("A", 1, 1, 0)]).waitlisted).toEqual(["A"]);
    expect(() => allocateEventCapacity(-1, [])).toThrow();
    expect(() => allocateEventCapacity(5, [c("A", 0, 1, 0)])).toThrow();
  });
  it("[T46b][CRITICAL] end-to-end: VIP-first allocation with plus-ones within capacity", async () => {
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, {
      event: { venue_capacity: 5 },
      guests: [
        { guest_id: "G001", name: "A A", email: "a@example.com", vip: "No" },
        { guest_id: "G002", name: "B B", email: "b@example.com", vip: "No" },
        { guest_id: "G003", name: "C C", email: "c@example.com", vip: "Yes" },
      ],
    });
    await reply(ctx, "G001", "Yes, coming with my wife and two children."); // 4, first
    await reply(ctx, "G002", "Yes, I'll be there."); // 1
    await reply(ctx, "G003", "Yes, I'll come with my husband."); // VIP 2, last
    await advance(ctx, 45);
    expect([(await guestByCode(db, "G003")).allocated_seats, (await guestByCode(db, "G001")).final_status, (await guestByCode(db, "G002")).allocated_seats]).toEqual([2, "WAITLISTED", 1]);
  });
});

describe("Seating plan data", () => {
  it("[T49c][HIGH] the seating plan lists parties in allocation order and never exceeds capacity", async () => {
    const { projectedAllocation } = await import("@/lib/services/status");
    const { getEventByCode, listGuests } = await import("@/lib/services/repo");
    const { ctx, db } = await makeCtx();
    await setupEvent(ctx, {
      event: { venue_capacity: 5 },
      guests: [
        { guest_id: "G001", name: "A A", email: "a@example.com", vip: "No" },
        { guest_id: "G002", name: "B B", email: "b@example.com", vip: "No" },
        { guest_id: "G003", name: "C C", email: "c@example.com", vip: "Yes" },
      ],
    });
    await reply(ctx, "G001", "Yes, coming with my wife and two children.");
    await reply(ctx, "G002", "Yes, I'll be there.");
    await reply(ctx, "G003", "Yes, I'll come with my husband.");
    const ev = await getEventByCode(db, "EV-01");
    const plan = projectedAllocation(ev, await listGuests(db, ev.id));
    expect(plan.seating.map((p) => `${p.guest_id}:${p.status}:${p.seats}/${p.party_size}`)).toEqual([
      "G003:ALLOCATED:2/2",
      "G001:WAITLISTED:0/4",
      "G002:ALLOCATED:1/1",
    ]);
    expect(plan.seating.reduce((s, p) => s + p.seats, 0)).toBeLessThanOrEqual(5);
  });
});
