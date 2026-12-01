/**
 * Live model evaluation against the human-reviewed dataset (tests/fixtures/rsvp-eval-cases.json).
 * Requires GEMINI_API_KEY. Reports every mismatch; never used as a substitute for code assertions.
 *   GEMINI_API_KEY=... npm run eval:gemini
 */
import { readFileSync } from "node:fs";
import { GeminiInterpreter } from "../src/lib/services/ai/gemini";
import { parseRsvpReply } from "../src/lib/services/ai/parse";
import { attendeeLabel } from "../src/lib/services/dietary";

type Case = { id: string; text: string; decision: string; plus_one_count?: number; dietary?: string[] };

async function main() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    console.error("GEMINI_API_KEY is not set — evaluation NOT RUN.");
    process.exit(2);
  }
  const model = process.env.GEMINI_MODEL ?? "gemini-2.5-flash";
  const ai = new GeminiInterpreter(key, model, 20000);
  const { cases } = JSON.parse(readFileSync("tests/fixtures/rsvp-eval-cases.json", "utf8")) as { cases: Case[] };
  let ok = 0;
  const rows: string[] = [];
  for (const c of cases) {
    try {
      const r = await parseRsvpReply(c.text, { is_clarification_response: false }, ai);
      const d = r.decision;
      const plus = d.kind === "ATTEND" ? d.plus_one_count : undefined;
      const diet = d.kind === "ATTEND" ? d.attendees.map(attendeeLabel) : undefined;
      const problems: string[] = [];
      if (d.kind !== c.decision) problems.push(`decision ${d.kind}≠${c.decision}`);
      if (c.plus_one_count !== undefined && d.kind === "ATTEND" && plus !== c.plus_one_count) problems.push(`plus ${plus}≠${c.plus_one_count}`);
      if (c.dietary && d.kind === "ATTEND" && JSON.stringify(diet) !== JSON.stringify(c.dietary)) problems.push(`diet ${JSON.stringify(diet)}≠${JSON.stringify(c.dietary)}`);
      if (!problems.length) ok++;
      rows.push(`${problems.length ? "MISMATCH" : "match   "} ${c.id} ${r.outcome.latency_ms}ms ${problems.join("; ")}`);
    } catch (e) {
      rows.push(`ERROR    ${c.id} ${(e as Error).message}`);
    }
  }
  console.log(rows.join("\n"));
  console.log(`\n${model}: ${ok}/${cases.length} match the human-reviewed expectations.`);
}
main();
