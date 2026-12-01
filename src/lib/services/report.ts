/**
 * TOOL: generate_final_report
 * Description: Build the final host report programmatically from persisted guest records.
 * Input: event + guests with final statuses. Output: exact-format text, CSV and structured JSON.
 * Error codes: CAPACITY_ALLOCATION_FAILED if invariants fail (headcount > capacity, dietary mismatch).
 * Retry: no. Side effects: none (pure). Safe to call twice: yes (deterministic).
 */
import { AppError } from "@/lib/errors";
import type { EventRow, GuestRow } from "@/lib/types";
import { summarizeDietary, type DietarySummary } from "./dietary";

export interface FinalReport {
  event_id: string;
  event_name: string;
  guest_lines: string[];
  guests: {
    guest_id: string;
    name: string;
    vip: boolean;
    status: string;
    allocated_seats: number;
    party_size: number;
    internal_reason: string | null;
    do_not_contact: boolean;
  }[];
  total_headcount: number;
  dietary: DietarySummary;
  summary: {
    total_invited: number;
    total_attending: number;
    total_declined: number;
    total_waitlisted: number;
    total_no_reply: number;
    vip_escalations: number;
    venue_capacity: number;
    remaining_seats: number;
    unresolved_after_clarification: number;
    opted_out: number;
  };
  vip_escalations: { guest_id: string; name: string }[];
  waitlist: { guest_id: string; name: string; party_size: number }[];
  text: string;
}

export function generateFinalReport(event: Pick<EventRow, "event_id" | "event_name" | "venue_capacity">, guestsIn: GuestRow[]): FinalReport {
  const guests = [...guestsIn].sort((a, b) => a.row_index - b.row_index);
  for (const g of guests) {
    if (!g.final_status) throw new AppError("CAPACITY_ALLOCATION_FAILED", `Guest ${g.guest_id} has no final status.`);
    if (g.final_status !== "ATTENDING" && g.allocated_seats !== 0)
      throw new AppError("CAPACITY_ALLOCATION_FAILED", `Guest ${g.guest_id} has seats but is not attending.`);
  }
  const guest_lines = guests.map((g) => `${g.guest_id} | ${g.final_status} | ${g.allocated_seats}`);
  const attending = guests.filter((g) => g.final_status === "ATTENDING");
  const total_headcount = attending.reduce((s, g) => s + g.allocated_seats, 0);
  if (total_headcount > event.venue_capacity)
    throw new AppError("CAPACITY_ALLOCATION_FAILED", "Final headcount exceeds venue capacity.");

  const dietary = summarizeDietary(attending.map((g) => ({ attendees: g.attendee_dietary_details, party_size: g.allocated_seats })));
  if (dietary.total !== total_headcount)
    throw new AppError("CAPACITY_ALLOCATION_FAILED", "Dietary totals do not reconcile with the headcount.");

  const count = (s: string) => guests.filter((g) => g.final_status === s).length;
  const escalations = guests.filter((g) => g.vip && g.final_status === "NO_REPLY");
  const waitlisted = guests.filter((g) => g.final_status === "WAITLISTED");
  const summary = {
    total_invited: guests.length,
    total_attending: attending.length,
    total_declined: count("DECLINED"),
    total_waitlisted: waitlisted.length,
    total_no_reply: count("NO_REPLY"),
    vip_escalations: escalations.length,
    venue_capacity: event.venue_capacity,
    remaining_seats: event.venue_capacity - total_headcount,
    unresolved_after_clarification: guests.filter((g) => g.internal_reason?.startsWith("UNRESOLVED") || g.internal_reason === "NO_RESPONSE_TO_CLARIFICATION").length,
    opted_out: guests.filter((g) => g.do_not_contact).length,
  };

  const lines: string[] = [];
  lines.push(...guest_lines, "");
  lines.push(`Event: ${event.event_name}`, `Event ID: ${event.event_id}`, "");
  lines.push(`Total headcount: ${total_headcount}`, "");
  lines.push("Dietary requirements:", ...dietary.lines.map((l) => `${l.label}: ${l.count}`), "");
  lines.push(
    "Additional summary:",
    `- Total invited: ${summary.total_invited}`,
    `- Total attending: ${summary.total_attending}`,
    `- Total declined: ${summary.total_declined}`,
    `- Total waitlisted: ${summary.total_waitlisted}`,
    `- Total no reply: ${summary.total_no_reply}`,
    `- VIP escalations: ${summary.vip_escalations}`,
    `- Venue capacity: ${summary.venue_capacity}`,
    `- Remaining seats: ${summary.remaining_seats}`,
  );
  const notes: string[] = [];
  for (const g of escalations) notes.push(`- ${g.guest_id} (${g.name}): VIP with no clear response; not counted. Host decision required.`);
  for (const g of waitlisted) notes.push(`- ${g.guest_id} (${g.name}): waitlisted, party of ${g.party_size ?? 0}.`);
  for (const g of guests.filter((x) => x.final_status === "DECLINED" && x.internal_reason && x.internal_reason !== "EXPLICIT_DECLINE"))
    notes.push(`- ${g.guest_id} (${g.name}): counted as not attending — ${humanReason(g.internal_reason!)}.`);
  for (const g of guests.filter((x) => x.do_not_contact && x.final_status !== "DECLINED"))
    notes.push(`- ${g.guest_id} (${g.name}): asked not to be contacted again.`);
  if (notes.length) lines.push("", "Notes:", ...notes);

  return {
    event_id: event.event_id,
    event_name: event.event_name,
    guest_lines,
    guests: guests.map((g) => ({
      guest_id: g.guest_id,
      name: g.name,
      vip: g.vip,
      status: g.final_status!,
      allocated_seats: g.allocated_seats,
      party_size: g.party_size ?? 0,
      internal_reason: g.internal_reason,
      do_not_contact: g.do_not_contact,
    })),
    total_headcount,
    dietary,
    summary,
    vip_escalations: escalations.map((g) => ({ guest_id: g.guest_id, name: g.name })),
    waitlist: waitlisted.map((g) => ({ guest_id: g.guest_id, name: g.name, party_size: g.party_size ?? 0 })),
    text: lines.join("\n"),
  };
}

export function humanReason(r: string): string {
  const map: Record<string, string> = {
    UNRESOLVED_AFTER_CLARIFICATION: "reply still unclear after clarification (not an explicit decline)",
    NO_RESPONSE_TO_CLARIFICATION: "ambiguous reply and no answer to the clarification (not an explicit decline)",
    AMBIGUOUS_UNCLARIFIED: "ambiguous reply that could not be clarified (not an explicit decline)",
    OPTED_OUT: "asked not to be contacted again",
    EXPLICIT_DECLINE: "declined",
    NO_RESPONSE: "no response",
    VIP_NO_CLEAR_RESPONSE: "VIP with no clear response (escalated)",
    REPLY_PROCESSING_FAILED: "reply could not be interpreted automatically",
    CAPACITY_WAITLIST: "venue capacity reached",
  };
  return map[r] ?? r;
}

export function reportToCsv(r: FinalReport): string {
  const esc = (v: unknown) => {
    const s = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // neutralise spreadsheet formula injection
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const rows = [["guest_id", "name", "vip", "status", "allocated_seats", "party_size", "internal_reason", "do_not_contact"]];
  for (const g of r.guests)
    rows.push([g.guest_id, g.name, g.vip ? "Yes" : "No", g.status, String(g.allocated_seats), String(g.party_size), g.internal_reason ?? "", g.do_not_contact ? "Yes" : "No"]);
  return rows.map((row) => row.map(esc).join(",")).join("\n") + "\n";
}
