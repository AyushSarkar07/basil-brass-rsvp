import { Section } from "@/components/ui";

export const metadata = { title: "Architecture — Basil & Brass" };

const COLS = ["Trigger", "Input", "Context", "Processing", "AI", "Output"];
const ROWS = ["Event host (person)", "Guest (person)", "Web app & API", "Orchestrator & scheduler", "Gemini (model)", "Supabase Postgres", "Email provider"];
const CW = 178;
const RH = 92;
const X0 = 170;
const Y0 = 56;
const BW = 152;
const BH = 58;

type N = { id: string; c: number; r: number; t: string[]; human?: boolean; ai?: boolean };
const NODES: N[] = [
  { id: "upload", c: 0, r: 0, t: ["Uploads .xlsx,", "clicks Start"] },
  { id: "validate", c: 1, r: 2, t: ["validate_event_workbook", "(atomic, no side effects)"] },
  { id: "store", c: 2, r: 5, t: ["Event, guests, tokens,", "jobs, audit log"] },
  { id: "sched", c: 3, r: 3, t: ["Jobs: invite T0, remind", "T+gap, T+2gap, close"] },
  { id: "send", c: 5, r: 6, t: ["Invitation / reminder /", "clarification emails"] },
  { id: "reply", c: 0, r: 1, t: ["Replies in their", "own words"] },
  { id: "inbound", c: 1, r: 6, t: ["Inbound webhook", "(signature verified)"] },
  { id: "resolve", c: 2, r: 2, t: ["Token → guest, dedupe,", "window & opt-out check"] },
  { id: "gemini", c: 4, r: 4, t: ["parse_rsvp_reply", "→ schema-checked JSON"], ai: true },
  { id: "state", c: 3, r: 2, t: ["State machine: attend /", "decline / clarify once"] },
  { id: "alloc", c: 4, r: 3, t: ["Close: VIP escalation,", "deterministic allocation"] },
  { id: "report", c: 5, r: 3, t: ["Final report", "(exact format)"] },
  { id: "host", c: 5, r: 0, t: ["HUMAN DECISION:", "VIP escalations + report"], human: true },
];
const EDGES: [string, string, string?][] = [
  ["upload", "validate", "xlsx"],
  ["validate", "store", "valid only"],
  ["store", "sched"],
  ["sched", "send"],
  ["send", "reply", "email"],
  ["reply", "inbound"],
  ["inbound", "resolve"],
  ["resolve", "gemini", "reply text only"],
  ["gemini", "state", "JSON"],
  ["state", "send", "≤1 clarification"],
  ["sched", "alloc", "deadline"],
  ["alloc", "report"],
  ["report", "host", "email"],
];

function center(n: N) {
  return { x: X0 + n.c * CW + CW / 2, y: Y0 + n.r * RH + RH / 2 };
}
function clip(from: { x: number; y: number }, to: { x: number; y: number }) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const sx = dx === 0 ? Infinity : BW / 2 / Math.abs(dx);
  const sy = dy === 0 ? Infinity : BH / 2 / Math.abs(dy);
  const s = Math.min(sx, sy);
  return { x: from.x + dx * s, y: from.y + dy * s };
}

function FlowDiagram() {
  const W = X0 + COLS.length * CW + 10;
  const H = Y0 + ROWS.length * RH + 10;
  const byId = Object.fromEntries(NODES.map((n) => [n.id, n]));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full min-w-[900px]" role="img" aria-label="Data flow from trigger to output across people, services and the model">
      <defs>
        <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" fill="#8f7043" />
        </marker>
      </defs>
      {COLS.map((c, i) => (
        <text key={c} x={X0 + i * CW + CW / 2} y={30} textAnchor="middle" fontSize="13" fontWeight="700" fill="#1f3a2c" letterSpacing="2">{c.toUpperCase()}</text>
      ))}
      {ROWS.map((r, i) => (
        <g key={r}>
          <rect x={0} y={Y0 + i * RH} width={W} height={RH} fill={i % 2 ? "#f7f2e6" : "#fcfaf4"} />
          <text x={12} y={Y0 + i * RH + RH / 2 + 4} fontSize="12" fontWeight="600" fill={i < 2 ? "#8f7043" : "#1f3a2c"}>{r}</text>
        </g>
      ))}
      {COLS.map((c, i) => (
        <line key={c} x1={X0 + i * CW} y1={Y0} x2={X0 + i * CW} y2={H} stroke="#e4dccb" strokeDasharray="3 4" />
      ))}
      {EDGES.map(([a, b, label]) => {
        const A = byId[a];
        const B = byId[b];
        const p1 = clip(center(A), center(B));
        const p2 = clip(center(B), center(A));
        return (
          <g key={a + b}>
            <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="#8f7043" strokeWidth="1.6" markerEnd="url(#arr)" />
            {label ? (
              <text x={(p1.x + p2.x) / 2 + 4} y={(p1.y + p2.y) / 2 - 4} fontSize="10" fill="#5f6b63">{label}</text>
            ) : null}
          </g>
        );
      })}
      {NODES.map((n) => {
        const { x, y } = center(n);
        return (
          <g key={n.id}>
            <rect
              x={x - BW / 2}
              y={y - BH / 2}
              width={BW}
              height={BH}
              rx={10}
              fill={n.human ? "#b08d57" : n.ai ? "#16291f" : "#fcfaf4"}
              stroke={n.human ? "#8f7043" : n.ai ? "#16291f" : "#2a4c3a"}
              strokeWidth={n.human ? 2.5 : 1.2}
            />
            {n.t.map((line, i) => (
              <text key={i} x={x} y={y - 4 + i * 15} textAnchor="middle" fontSize="11" fontWeight={i === 0 ? 700 : 500} fill={n.human || n.ai ? "#fcfaf4" : "#1b241f"}>{line}</text>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

const LAYERS = [
  { n: 5, name: "Monitoring & guardrails", items: "Workbook validation · recipient allowlist · idempotency keys · audit trail · bounded retries with backoff · structured errors · AI budget & metrics · kill criteria tests · VIP human escalation" },
  { n: 4, name: "Tools & data", items: "Excel parser · Supabase Postgres (PGlite locally) · email provider (mock outbox / Resend) · signed inbound webhook · allocation engine · report generator" },
  { n: 3, name: "Model", items: "Gemini via parse_rsvp_reply: reply text only → JSON schema → Zod validation → deterministic guardrails (confidence, missing counts, injection)" },
  { n: 2, name: "Orchestration", items: "Event lifecycle (DRAFT → ACTIVE → CLOSING → CLOSED) · DB-backed scheduler · reminder rounds · reply pipeline · guest state machine · closure" },
  { n: 1, name: "Interface", items: "Upload & validation · live dashboard · guest management · email activity · final report · demo tools (mock mode) · public HTTP API" },
];

export default function Architecture() {
  return (
    <div className="space-y-6">
      <div className="rise">
        <div className="eyebrow">How it works</div>
        <h1 className="font-display text-4xl font-semibold text-forest-800">Architecture</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          A deterministic workflow with one narrow AI responsibility. Code owns validation, scheduling, state, capacity, VIP priority and the report;
          the model only reads replies. Decisions outside the rules go to the host.
        </p>
      </div>
      <Section eyebrow="One page" title="Trigger → Input → Context → Processing → AI → Output">
        <div className="overflow-x-auto"><FlowDiagram /></div>
        <p className="mt-3 text-xs text-muted">The brass box is the human decision point: unanswered VIPs are never seated automatically. The model sees the reply text and nothing else.</p>
      </Section>
      <Section eyebrow="Mesa model" title="Five layers">
        <div className="space-y-2">
          {LAYERS.map((l) => (
            <div key={l.n} className="grid gap-2 rounded-xl border border-line bg-ivory-100/60 p-4 md:grid-cols-[220px_1fr]">
              <div className="font-display text-xl font-semibold text-forest-800"><span className="mr-2 text-brass-500">L{l.n}</span>{l.name}</div>
              <div className="text-sm text-ink">{l.items}</div>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
