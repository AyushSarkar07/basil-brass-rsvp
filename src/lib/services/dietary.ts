/**
 * Dietary normalisation and counting (deterministic, no LLM).
 * Counts are per individual attendee. An attendee with several requirements is counted once,
 * under a combined label (e.g. "Vegan + Gluten-free"), so the totals always reconcile with headcount.
 */
import type { Attendee } from "@/lib/types";

export const NO_RESTRICTIONS_LABEL = "No dietary restrictions";
export const NOT_SPECIFIED_LABEL = "Not specified";

/** Canonical labels in report order. Unknown requirements keep the guest's own wording (never invented). */
const CANONICAL: { label: string; patterns: RegExp[] }[] = [
  { label: "Vegetarian", patterns: [/^(pure\s+)?veg(etarian|gie|ie)?$/, /^lacto[-\s]?(ovo[-\s]?)?vegetarian$/] },
  { label: "Vegan", patterns: [/^vegan$/, /^plant[-\s]?based$/] },
  { label: "Jain", patterns: [/^jain( food| diet)?$/] },
  { label: "Gluten-free", patterns: [/^gluten[-\s]?free$/, /^(coeliac|celiac)$/, /^no gluten$/, /^gluten (allergy|intolerance|intolerant)$/] },
  { label: "Eggetarian", patterns: [/^eggetarian$/] },
  { label: "Halal", patterns: [/^halal$/] },
  { label: "Kosher", patterns: [/^kosher$/] },
  { label: "Pescatarian", patterns: [/^pesc(a|e)tarian$/] },
  { label: "Dairy-free", patterns: [/^dairy[-\s]?free$/, /^no dairy$/, /^lactose[-\s]?(free|intolerant|intolerance)$/] },
  { label: "Nut allergy", patterns: [/^(tree\s)?nut[-\s]?(allergy|allergic|free)$/, /^peanut[-\s]?(allergy|allergic)$/, /^allergic to (pea)?nuts$/] },
  { label: "Shellfish allergy", patterns: [/^shellfish[-\s]?(allergy|allergic)$/, /^allergic to shellfish$/] },
  { label: "Diabetic", patterns: [/^diabetic( friendly)?$/] },
];
const ORDER = CANONICAL.map((c) => c.label);

export function canonicalDietLabel(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/[.!]+$/, "").replace(/\s+/g, " ");
  if (!s) return null;
  for (const c of CANONICAL) if (c.patterns.some((p) => p.test(s))) return c.label;
  if (/^(none|no|nothing|n\/a|na|no restrictions?|no dietary (restrictions?|requirements?))$/.test(s)) return null;
  // Keep the guest's own wording, tidied (not invented).
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function isNoneWord(raw: string): boolean {
  return /^(none|no|nothing|n\/a|na|no restrictions?|no dietary (restrictions?|requirements?)|anything|eats? everything)$/i.test(raw.trim());
}

/** Normalise one attendee's dietary info into a consistent shape. */
export function normalizeAttendee(a: Attendee): Attendee {
  const labels = Array.from(
    new Set(a.dietary_requirements.filter((r) => !isNoneWord(r)).map(canonicalDietLabel).filter((x): x is string => !!x)),
  ).sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));
  if (a.dietary_status === "specified" && labels.length === 0) {
    const saidNone = a.dietary_requirements.some(isNoneWord);
    return { ...a, dietary_status: saidNone ? "none" : "not_specified", dietary_requirements: [] };
  }
  if (a.dietary_status !== "specified") return { ...a, dietary_requirements: [] };
  return { ...a, dietary_requirements: labels };
}

function rank(label: string): number {
  const i = ORDER.indexOf(label);
  return i === -1 ? ORDER.length : i;
}

/** Ensure exactly party_size attendees: guest first, then plus-ones; pad unknowns with "not specified". */
export function buildPartyAttendees(attendees: Attendee[], plusOnes: number): Attendee[] {
  const guest = attendees.find((a) => a.attendee_type === "guest");
  const pluses = attendees.filter((a) => a.attendee_type === "plus_one").slice(0, plusOnes);
  const out: Attendee[] = [
    normalizeAttendee(guest ?? { attendee_type: "guest", relation: null, dietary_status: "not_specified", dietary_requirements: [] }),
  ];
  for (let i = 0; i < plusOnes; i++) {
    out.push(
      normalizeAttendee(pluses[i] ?? { attendee_type: "plus_one", relation: null, dietary_status: "not_specified", dietary_requirements: [] }),
    );
  }
  return out;
}

export function attendeeLabel(a: Attendee): string {
  if (a.dietary_status === "none") return NO_RESTRICTIONS_LABEL;
  if (a.dietary_status === "not_specified" || a.dietary_requirements.length === 0) return NOT_SPECIFIED_LABEL;
  return a.dietary_requirements.join(" + ");
}

export interface DietarySummary {
  lines: { label: string; count: number }[];
  total: number;
}

/** Count per attendee across allocated parties. Always includes the two fixed lines at the end. */
export function summarizeDietary(parties: { attendees: Attendee[] | null; party_size: number }[]): DietarySummary {
  const counts = new Map<string, number>();
  let total = 0;
  for (const p of parties) {
    const att = buildPartyAttendees(p.attendees ?? [], Math.max(0, p.party_size - 1));
    for (const a of att) {
      const l = attendeeLabel(a);
      counts.set(l, (counts.get(l) ?? 0) + 1);
      total++;
    }
  }
  const special = [NO_RESTRICTIONS_LABEL, NOT_SPECIFIED_LABEL];
  const cats = [...counts.keys()]
    .filter((k) => !special.includes(k))
    .sort((a, b) => rank(a.split(" + ")[0]) - rank(b.split(" + ")[0]) || a.split(" + ").length - b.split(" + ").length || a.localeCompare(b));
  const lines = [
    ...cats.map((label) => ({ label, count: counts.get(label)! })),
    { label: NO_RESTRICTIONS_LABEL, count: counts.get(NO_RESTRICTIONS_LABEL) ?? 0 },
    { label: NOT_SPECIFIED_LABEL, count: counts.get(NOT_SPECIFIED_LABEL) ?? 0 },
  ];
  return { lines, total };
}
