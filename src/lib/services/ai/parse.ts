/**
 * TOOL: parse_rsvp_reply(reply_text, guest_context)
 * Description: The ONLY AI responsibility in the system. Interpret one natural-language reply into
 *   validated structured JSON, then apply deterministic guardrails to turn it into a Decision.
 * Input: reply text (untrusted, ≤ 4000 chars after quote-stripping) and minimal guest context
 *   (no names, emails or event data are sent to the model).
 * Output: { parse, decision, outcome } — decision is one of ATTEND / DECLINE / UNSUBSCRIBE / AMBIGUOUS.
 * Error codes: INVALID_REPLY (empty), AI_PARSE_FAILED (provider error, timeout, invalid JSON, schema mismatch).
 * Retry: AI_PARSE_FAILED is retryable only for transient provider errors. Side effects: none.
 * Safe to call twice: yes (but callers cache results per message to avoid repeated model cost).
 * The model can never set statuses, seats or priority — it only describes the reply.
 */
import { AppError } from "@/lib/errors";
import type { Attendee } from "@/lib/types";
import { buildPartyAttendees } from "../dietary";
import { RsvpParseSchema, type GuestContext, type ParseOutcome, type RsvpInterpreter, type RsvpParse } from "./schema";

export const MAX_REPLY_CHARS = 4000;
export const MAX_PLUS_ONES = 10;

export type Decision =
  | { kind: "ATTEND"; plus_one_count: number; party_size: number; attendees: Attendee[] }
  | { kind: "DECLINE" }
  | { kind: "UNSUBSCRIBE" }
  | { kind: "AMBIGUOUS"; reasons: string[] };

/** Remove quoted previous messages and signatures so only the guest's new text is interpreted. */
export function cleanReplyText(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*>/.test(line)) continue;
    if (/^\s*On .{3,200}wrote:\s*$/i.test(line)) break;
    // Gmail often wraps the attribution: "On Mon, 1 Dec 2026 at 10:00, Name <a@b.com>" / "wrote:"
    // ...or splits it anywhere: "On Tue, 1 Dec 2026 at 5:51 PM, Name <" / "name@x.com> wrote:"
    if (/^\s*On .{3,200}$/i.test(line) && [lines[i + 1], lines[i + 2]].some((l) => /wrote:\s*$/i.test(l ?? ""))) break;
    if (/^\s*-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    if (/^\s*From:\s.+/i.test(line) && out.length > 0) break;
    if (/^\s*--\s*$/.test(line)) break;
    out.push(line);
  }
  return out.join("\n").trim().slice(0, MAX_REPLY_CHARS);
}

/** Deterministic guardrails: the model's description is checked against business rules here. */
export function decideFromParse(p: RsvpParse, confidenceThreshold: number): Decision {
  if (p.intent === "unsubscribe") return { kind: "UNSUBSCRIBE" };
  if (p.intent === "declining") {
    if (p.confidence < confidenceThreshold) return { kind: "AMBIGUOUS", reasons: ["low_confidence"] };
    return { kind: "DECLINE" };
  }
  if (p.intent === "ambiguous") return { kind: "AMBIGUOUS", reasons: p.missing_information.length ? p.missing_information : ["attendance"] };

  // attending
  const reasons: string[] = [];
  if (p.plus_one_count === null) reasons.push("plus_one_count");
  // Missing dietary information alone never justifies a clarification: diets default to "Not specified".
  const onlyDiet = p.missing_information.length > 0 && p.missing_information.every((m) => m === "dietary");
  if (p.clarification_needed && !onlyDiet) reasons.push("model_requested_clarification");
  if (p.confidence < confidenceThreshold) reasons.push("low_confidence");
  if (p.plus_one_count !== null && p.plus_one_count > MAX_PLUS_ONES) reasons.push("party_too_large_to_confirm");
  const guests = p.attendee_details.filter((a) => a.attendee_type === "guest").length;
  const pluses = p.attendee_details.filter((a) => a.attendee_type === "plus_one").length;
  if (guests > 1) reasons.push("inconsistent_attendees");
  if (p.plus_one_count !== null && pluses > p.plus_one_count) reasons.push("inconsistent_attendees");
  if (reasons.length) return { kind: "AMBIGUOUS", reasons: Array.from(new Set(reasons)) };

  const plus = p.plus_one_count!;
  return { kind: "ATTEND", plus_one_count: plus, party_size: plus + 1, attendees: buildPartyAttendees(p.attendee_details as Attendee[], plus) };
}

export async function parseRsvpReply(
  replyText: string,
  guestContext: GuestContext,
  interpreter: RsvpInterpreter,
  confidenceThreshold = 0.7,
): Promise<{ parse: RsvpParse; decision: Decision; outcome: ParseOutcome }> {
  const text = cleanReplyText(replyText ?? "");
  if (!text) throw new AppError("INVALID_REPLY", "The reply is empty after removing quoted text.");
  const outcome = await interpreter.interpret(text, guestContext);
  const checked = RsvpParseSchema.safeParse(outcome.parse);
  if (!checked.success) throw new AppError("AI_PARSE_FAILED", "Interpreter output failed schema validation.", { retryable: false });
  return { parse: checked.data, decision: decideFromParse(checked.data, confidenceThreshold), outcome: { ...outcome, parse: checked.data } };
}
