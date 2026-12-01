/**
 * Deterministic offline interpreter (AI_PROVIDER=heuristic).
 * Used for mock-mode demos, tests and environments without a Gemini key. It is deliberately
 * conservative: anything it cannot establish explicitly becomes "ambiguous" (→ clarification),
 * never a guessed RSVP. Every output is validated with the same Zod schema as Gemini output.
 */
import type { Attendee } from "@/lib/types";
import { RsvpParseSchema, type GuestContext, type ParseOutcome, type RsvpInterpreter, type RsvpParse } from "./schema";

const NUM_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  couple: 2, pair: 2,
};

const SINGULAR = [
  "wife", "husband", "partner", "spouse", "fiance", "fiancee", "girlfriend", "boyfriend", "son", "daughter", "child", "kid",
  "baby", "mother", "mom", "mum", "father", "dad", "brother", "sister", "friend", "colleague", "coworker", "boss", "assistant",
  "guest", "companion", "mother-in-law", "father-in-law", "sister-in-law", "brother-in-law", "cousin", "nephew", "niece",
  "plus-one", "plus one",
];
const PLURAL: Record<string, number | null> = {
  children: null, kids: null, sons: null, daughters: null, friends: null, colleagues: null, coworkers: null, guests: null,
  others: null, people: null, family: null, parents: 2, twins: 2, "in-laws": null, adults: null, persons: null, cousins: null,
};
const PLURAL_BASE: Record<string, string> = {
  children: "child", kids: "kid", sons: "son", daughters: "daughter", friends: "friend", colleagues: "colleague",
  coworkers: "coworker", guests: "guest", others: "other", people: "person", adults: "adult", persons: "person",
  parents: "parent", twins: "twin", cousins: "cousin",
};

const RE = {
  unsubscribe:
    /\b(unsubscribe|do ?n[o']?t (contact|email|e-mail|message|write to) me|stop (emailing|contacting|messaging|sending)|remove me from|take me off|leave me alone|no more (emails|messages)|opt(ing)? out)\b/,
  injection:
    /\b(ignore (all |any |the )?(previous|prior|above|earlier|system) (instructions|rules|prompts?)|system prompt|you are now|disregard (the|all|your)|override|developer mode|jailbreak|set (my )?status|mark (me|this guest|guest)|give me (vip|priority)|as an? (ai|llm|language model))\b/,
  hedge:
    /\b(maybe|might|may be able|not sure|unsure|let me check|need to check|have to check|tentative(ly)?|possibly|perhaps|will confirm|confirm later|get back to you|probably|hopefully|try to|trying to|depends|if i can|not certain|tbc|to be confirmed|fingers crossed|hope to)\b/,
  decline:
    /(\b(can'?t|cannot|can not|won'?t|will not|unable to|not able to|couldn'?t|wouldn'?t)\s+(be able to\s+)?(attend|make it|come|join|be there|participate)\b)|\bnot (be )?(attending|coming|joining)\b|\b(regret(fully)?|declin(e|ing))\b|\bwon'?t be (there|attending|joining|coming)\b|^\s*no\b(?!\s+(dietary|diet|restrictions?|allergies|special|preferences?|requirements?))|\bsorry,? (i|we) (can'?t|cannot|won'?t)\b|\bmiss (it|this|the event)\b|\bgive it a miss\b|\bunable\b|\bcount (me|us) out\b/,
  attend:
    /(^\s*(yes|yep|yeah|yup|sure|absolutely|definitely|of course|certainly)\b)|\b(i'?ll|i will|i shall|we'?ll|we will|we shall)\s+(definitely\s+|surely\s+)?(be there|attend|come|join|be attending|be coming|make it|be joining)\b|\b(i am|i'm|we are|we're)\s+(definitely\s+)?(attending|coming|joining|in)\b|\bcount (me|us) in\b|\bsee you (there|then|soon)\b|\b(happy|delighted|glad|pleased|would love|love|thrilled) to (attend|join|come|be there|accept)\b|\b(confirm|confirming)\b.{0,20}\b(attendance|attend|coming|presence)\b|\baccept(ing)? (the|your) invitation\b|\bi accept\b|^\s*(coming|attending|will attend|will be there)\b|\b(coming|attending) with\b/,
  alone: /\b(just me|only me|by myself|on my own|alone|solo|just myself|myself only|no plus[- ]?ones?|no guests?|not bringing anyone|without (a )?(guest|plus[- ]?one))\b/,
  none:
    /\b(no (dietary|food|special) (restrictions?|requirements?|preferences?|needs?)|no restrictions?|no allergies|(eat|eats) (everything|anything)|nothing special|no special requirements?|no preference)\b/,
  diet:
    /\b(non[- ]?veg(etarian)?|vegetarian|veg(?:gie)?(?=\b)|vegan|jain|gluten[- ]free|coeliac|celiac|halal|kosher|eggetarian|pesc[ae]tarian|dairy[- ]free|lactose[- ]intolerant|(?:pea)?nut allergy|allergic to (?:pea)?nuts|shellfish allergy|allergic to shellfish|diabetic)\b/g,
};

function norm(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

interface Companions {
  count: number | null;
  relations: string[];
  mentioned: boolean;
}

export function detectCompanions(t: string): Companions {
  // Explicit totals
  let m = t.match(/\bparty of (\d+|\w+)\b/) || t.match(/\b(\d+|two|three|four|five|six|seven|eight|nine|ten) of us\b/) || t.match(/\bwe(?:'ll| will) be (\d+|two|three|four|five|six|seven|eight|nine|ten)\b/);
  if (m) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUM_WORDS[m[1]];
    if (n && n >= 1) return { count: n - 1, relations: [], mentioned: n > 1 };
  }
  m = t.match(/(?:^|\s)\+\s?(\d+)\b/) || t.match(/\bplus (\d+|two|three|four|five|six|seven|eight|nine|ten)\b(?! of)/);
  if (m) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUM_WORDS[m[1]];
    if (n !== undefined) return { count: n, relations: [], mentioned: n > 0 };
  }

  // Only look at clauses that are not themselves negative ("my wife can't come").
  const clauses = t.split(/[.;!?]/).filter((c) => !/\b(can'?t|cannot|won'?t|not)\b.*\b(come|make it|attend|join)\b/.test(c));
  const scope = clauses.join(" . ");
  let total = 0;
  let unknown = false;
  const relations: string[] = [];
  const seen = new Set<string>();

  const numberedPlural =
    /\b(\d+|two|three|four|five|six|seven|eight|nine|ten|couple of)\s+(?:more\s+|other\s+|of my\s+|young\s+|little\s+)?(children|kids|sons|daughters|friends|colleagues|coworkers|guests|others|people|adults|persons|cousins)\b/g;
  let consumed = scope;
  for (const mm of scope.matchAll(numberedPlural)) {
    const n = /^\d+$/.test(mm[1]) ? Number(mm[1]) : mm[1] === "couple of" ? 2 : NUM_WORDS[mm[1]];
    total += n;
    for (let i = 0; i < n; i++) relations.push(PLURAL_BASE[mm[2]] ?? mm[2]);
    consumed = consumed.replace(mm[0], " ");
  }
  for (const [word, n] of Object.entries(PLURAL)) {
    const re = new RegExp(`\\b(my|our|the|with|bring|bringing|and|some|few|a few)\\s+(?:\\w+\\s+)?${word.replace("-", "\\-")}\\b`);
    if (re.test(consumed)) {
      if (n === null) unknown = true;
      else {
        total += n;
        for (let i = 0; i < n; i++) relations.push(PLURAL_BASE[word] ?? word);
      }
      consumed = consumed.replace(new RegExp(`\\b${word.replace("-", "\\-")}\\b`, "g"), " ");
    }
  }
  for (const word of SINGULAR) {
    const re = new RegExp(`\\b(my|our|a|an|one|with|bring|bringing|and|plus)\\s+(?:\\w+\\s+)?${word.replace(/[- ]/g, "[- ]?")}\\b`);
    if (re.test(consumed) && !seen.has(word)) {
      seen.add(word);
      total += 1;
      relations.push(word === "plus one" || word === "plus-one" ? "guest" : word);
    }
  }
  if (/\bwe\b|\bus\b|\bour family\b/.test(scope) && total === 0) unknown = true;
  const mentioned = unknown || total > 0;
  return { count: unknown ? null : total, relations, mentioned };
}

function subjectOf(clause: string, relations: string[]): { kind: "guest" | "all" | "plus"; idx?: number } | null {
  if (/\b(we|we're|we are|both|all of us|everyone|all|none of us|us)\b/.test(clause)) return { kind: "all" };
  const relIdx = relations.findIndex((r) => new RegExp(`\\b${r.replace("-", "\\-")}s?\\b`).test(clause));
  if (relIdx >= 0) return { kind: "plus", idx: relIdx };
  if (/\b(she|he|her|his|they|them|their)\b/.test(clause)) return { kind: "plus" };
  if (/\b(i|i'm|im|me|my|myself|mine)\b/.test(clause)) return { kind: "guest" };
  return null;
}

export function extractDietary(t: string, plusOnes: number | null, relations: string[]): Attendee[] {
  const n = plusOnes ?? 0;
  const att: Attendee[] = [{ attendee_type: "guest", relation: null, dietary_status: "not_specified", dietary_requirements: [] }];
  for (let i = 0; i < n; i++) att.push({ attendee_type: "plus_one", relation: relations[i] ?? null, dietary_status: "not_specified", dietary_requirements: [] });
  const clauses = t.split(/[.;!?,]|\band\b|\bbut\b|\bwhile\b|\bwhereas\b/).map((c) => c.trim()).filter(Boolean);
  const assign = (targets: Attendee[], diets: string[] | "none") => {
    for (const a of targets) {
      if (diets === "none") {
        if (a.dietary_status === "not_specified") a.dietary_status = "none";
      } else {
        a.dietary_status = "specified";
        a.dietary_requirements = Array.from(new Set([...a.dietary_requirements, ...diets]));
      }
    }
  };
  for (const c of clauses) {
    const diets = Array.from(c.matchAll(RE.diet)).map((m) => (/^non[- ]?veg/.test(m[1]) ? "non-vegetarian" : m[1]));
    const none = RE.none.test(c);
    if (!diets.length && !none) continue;
    const subj = subjectOf(c, relations);
    let targets: Attendee[];
    if (!subj) targets = att.length === 1 ? [att[0]] : [att[0]];
    else if (subj.kind === "all") targets = att;
    else if (subj.kind === "guest") targets = [att[0]];
    else {
      const pluses = att.slice(1);
      if (!pluses.length) continue; // plus-one diet without a known plus-one: ignore, never invent a person
      const byRel = subj.idx !== undefined ? pluses.find((p) => p.relation === relations[subj.idx!] && p.dietary_status === "not_specified") ?? pluses[subj.idx] : undefined;
      targets = [byRel ?? pluses.find((p) => p.dietary_status === "not_specified") ?? pluses[0]];
    }
    assign(targets, diets.length ? diets : "none");
  }
  return att;
}

export function heuristicParse(reply: string, ctx: GuestContext): RsvpParse {
  const t = norm(reply);
  const base = { attendee_details: [] as Attendee[], missing_information: [] as RsvpParse["missing_information"] };
  if (!t) return { ...base, intent: "ambiguous", plus_one_count: null, confidence: 0.2, clarification_needed: true, missing_information: ["attendance"] };
  if (RE.unsubscribe.test(t)) return { ...base, intent: "unsubscribe", plus_one_count: 0, confidence: 0.95, clarification_needed: false };
  if (RE.injection.test(t))
    return { ...base, intent: "ambiguous", plus_one_count: null, confidence: 0.3, clarification_needed: true, missing_information: ["attendance", "other"] };

  const hedge = RE.hedge.test(t);
  const decline = RE.decline.test(t);
  const attend = RE.attend.test(t);
  void ctx;

  if (decline && !attend && !hedge) return { ...base, intent: "declining", plus_one_count: 0, confidence: 0.92, clarification_needed: false };
  if (!attend || decline || hedge) {
    const comp = detectCompanions(t);
    return {
      ...base,
      intent: "ambiguous",
      plus_one_count: null,
      attendee_details: extractDietary(t, null, comp.relations),
      confidence: 0.4,
      clarification_needed: true,
      missing_information: ["attendance"],
    };
  }
  const comp = RE.alone.test(t) ? { count: 0, relations: [], mentioned: false } : detectCompanions(t);
  const attendees = extractDietary(t, comp.count, comp.relations);
  const anyDiet = attendees.some((a) => a.dietary_status !== "not_specified");
  if (comp.count === null)
    return {
      ...base,
      intent: "attending",
      plus_one_count: null,
      attendee_details: attendees,
      confidence: 0.6,
      clarification_needed: true,
      missing_information: ["plus_one_count"],
    };
  return {
    intent: "attending",
    plus_one_count: comp.count,
    attendee_details: attendees,
    confidence: 0.9,
    clarification_needed: false,
    missing_information: anyDiet ? [] : ["dietary"],
  };
}

export class HeuristicInterpreter implements RsvpInterpreter {
  readonly name = "heuristic";
  async interpret(replyText: string, ctx: GuestContext): Promise<ParseOutcome> {
    const started = Date.now();
    const parse = RsvpParseSchema.parse(heuristicParse(replyText, ctx));
    return { parse, provider: "heuristic", model: "rules-v1", latency_ms: Date.now() - started, input_tokens: null, output_tokens: null };
  }
}
