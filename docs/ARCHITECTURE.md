# Architecture

Basil & Brass is a **deterministic workflow with one narrow AI responsibility**. Code owns validation,
scheduling, state, suppression, capacity, VIP priority, the report and every error path. The model
only reads a guest's reply and describes it as schema-checked JSON. Decisions outside the rules
(unanswered VIPs) go to a human — the event host.

The rendered components map is in the submission images (`Basil-and-Brass-Components-Map.png`).

## One-page flow: Trigger → Input → Context → Processing → AI → Output

```mermaid
flowchart LR
  subgraph Host["Event host (person)"]
    H1([Uploads .xlsx, clicks Start])
    H9{{"HUMAN DECISION<br/>VIP escalations + final report"}}
  end
  subgraph Guest["Guest (person)"]
    G1([Replies in their own words])
  end
  subgraph App["Web app & API"]
    A1[validate_event_workbook<br/>atomic, no side effects]
    A2[Token → guest, dedupe,<br/>window + opt-out check]
  end
  subgraph Orch["Orchestrator & scheduler"]
    O1[Jobs: invite T0, remind T+gap,<br/>T+2gap, close T+window]
    O2[State machine: attend / decline /<br/>clarify once / opt-out]
    O3[Close: VIP escalation,<br/>deterministic allocation]
    O4[generate_final_report<br/>exact format]
  end
  subgraph Model["Gemini (model)"]
    M1[parse_rsvp_reply<br/>reply text only → JSON → Zod]
  end
  subgraph DB["Supabase Postgres"]
    D1[(events, guests, jobs,<br/>email/reply/audit logs)]
  end
  subgraph Mail["Email provider (Resend / mock outbox)"]
    E1[Invitations, reminders,<br/>clarification, waitlist]
    E2[Inbound webhook<br/>signature verified]
  end
  H1 -- xlsx --> A1 -- valid only --> D1 --> O1 --> E1 -- email --> G1
  G1 --> E2 --> A2 -- reply text only --> M1 -- validated JSON --> O2
  O2 -- "≤1 clarification" --> E1
  O1 -- deadline --> O3 --> O4 -- email --> H9
  O3 -- "ESCALATION [Gxxx]" --> H9
```

The caterer is not a node: no code path can address anyone except listed guests and the host
(`validateRecipient` in `src/lib/services/email/dispatch.ts`).

## Five layers (Mesa model)

```mermaid
flowchart TB
  L1["<b>L1 Interface</b><br/>Upload & validation · live dashboard · guest management · email activity · final report · demo tools · public HTTP API"]
  L2["<b>L2 Orchestration</b><br/>Event lifecycle DRAFT→ACTIVE→CLOSING→CLOSED · DB-backed scheduler · reminder rounds · reply pipeline · guest state machine · closure"]
  L3["<b>L3 Model</b><br/>Gemini via parse_rsvp_reply · structured JSON schema · Zod validation · confidence / missing-count / injection guardrails"]
  L4["<b>L4 Tools & data</b><br/>Excel parser · Postgres (Supabase) / PGlite · email provider · signed inbound webhook · allocation engine · report generator"]
  L5["<b>L5 Monitoring & guardrails</b><br/>Validation · recipient allowlist · idempotency keys · audit log · bounded retries · structured errors · AI budget & metrics · kill-criteria tests · human escalation"]
  L1 --> L2 --> L3
  L2 --> L4
  L5 -.guards.-> L1 & L2 & L3 & L4
```

| Layer | Where |
|---|---|
| Interface | `src/app/**` (pages), `src/app/api/v1/**` (HTTP) |
| Orchestration | `services/events.ts`, `scheduler.ts`, `reminders.ts`, `replies.ts`, `state.ts`, `finalize.ts` |
| Model | `services/ai/gemini.ts`, `ai/schema.ts`, `ai/parse.ts` (+ offline `ai/heuristic.ts`) |
| Tools & data | `excel/validate.ts`, `db/*`, `email/provider.ts`, `email/dispatch.ts`, `inbound.ts`, `allocation.ts`, `dietary.ts`, `report.ts` |
| Monitoring & guardrails | `errors.ts`, `http.ts` (auth, rate limits), DB constraints in `db/schema.ts`, `status.ts` (metrics), `audit_logs`, `tests/`, `harness/` |

## Data model and state

- `events` — one row per uploaded event. `event_status`: DRAFT → ACTIVE → CLOSING → CLOSED. `clock_offset_minutes` is the demo-only simulated clock.
  Check constraint: `final_headcount ≤ venue_capacity`.
- `guests` — internal `reply_status` (PENDING, ATTENDING, DECLINED, AMBIGUOUS, UNRESOLVED, NO_REPLY, WAITLISTED) kept separate from
  output `final_status` (ATTENDING, DECLINED, WAITLISTED, NO_REPLY). Constraints: `reminder_count between 0 and 2`;
  `allocated_seats = 0 or allocated_seats = party_size` (a party can never be split). Unique per-guest `response_token`.
- `email_logs` (persistent outbox), `reply_logs`, `audit_logs`, `jobs`, `ai_calls` — each write path is guarded by a unique `idempotency_key` /
  `provider_message_id`, so retries, duplicate webhooks and concurrent scheduler runs cannot double-send or double-process.

Guest transitions are validated by one service (`transitionGuest`) against an explicit table, use optimistic
concurrency on the previous state, and write an audit entry with previous/new state and reason.

| From | Allowed to |
|---|---|
| PENDING | ATTENDING, DECLINED, AMBIGUOUS, NO_REPLY |
| AMBIGUOUS | ATTENDING, DECLINED, UNRESOLVED, NO_REPLY |
| UNRESOLVED | ATTENDING, DECLINED, NO_REPLY |
| ATTENDING | ATTENDING (update), DECLINED, WAITLISTED |
| DECLINED | DECLINED, ATTENDING |
| NO_REPLY, WAITLISTED | — (final) |

## Business rules at close (`classifyAtClose`)

| Internal state at deadline | VIP | Final status | internal_reason | Email |
|---|---|---|---|---|
| ATTENDING | any | ATTENDING or WAITLISTED (allocation) | ALLOCATED / CAPACITY_WAITLIST | waitlist notice (unless opted out) |
| DECLINED | any | DECLINED | EXPLICIT_DECLINE / OPTED_OUT | — |
| PENDING | yes | NO_REPLY | VIP_NO_CLEAR_RESPONSE | `[EV] ESCALATION [Gxxx]` to host |
| PENDING | no | NO_REPLY | NO_RESPONSE / REPLY_PROCESSING_FAILED | — |
| AMBIGUOUS / UNRESOLVED | yes | NO_REPLY | VIP_NO_CLEAR_RESPONSE | escalation to host |
| UNRESOLVED | no | DECLINED | UNRESOLVED_AFTER_CLARIFICATION | — |
| AMBIGUOUS (no answer to clarification) | no | DECLINED | NO_RESPONSE_TO_CLARIFICATION | — |

Allocation (`allocateEventCapacity`): attending VIPs first, then others; within each group by first clear confirmation time, then
spreadsheet order. Each party is all-or-nothing; a party that doesn't fit is waitlisted and smaller later parties can still be seated.
Pure function — identical input gives identical output regardless of input order (property-tested).

Other deliberate rules:
- Opt-out after a clear "attending" keeps the attendance but stops all contact (including any waitlist notice).
- An unclear follow-up never overrides an earlier clear answer (audited as `AMBIGUOUS_FOLLOWUP_KEPT_PREVIOUS`).
- A reply whose interpretation failed suppresses reminders (`has_unprocessed_reply`) — the guest did reply.
- Reminder jobs that execute after the deadline are skipped, never sent late.

## Tool contracts

Each service function documents name, description, typed input, output, error codes, retry policy, side effects and
idempotency in its header comment:

| Tool | File | Changes state | Safe to call twice | Retry |
|---|---|---|---|---|
| validate_event_workbook | excel/validate.ts | no | yes | no (bad data is permanent) |
| create_event | services/events.ts | yes (one transaction) | yes (DRAFT replaced; started event protected in live) | DATABASE_ERROR only |
| start_event / send_invitation | services/events.ts | yes | yes (EVENT_ALREADY_STARTED; key INVITATION:&lt;guest&gt;) | email: bounded backoff |
| receive_rsvp_reply | services/replies.ts | yes | yes (provider_message_id unique) | transient AI failures |
| parse_rsvp_reply | services/ai/parse.ts | no | yes (results cached per message) | timeouts / 429 / 5xx, 2 attempts |
| send_reminder | services/reminders.ts | yes | yes (key REMINDER:&lt;guest&gt;:&lt;round&gt;) | via email retry sweep |
| send_clarification | services/replies.ts | yes | yes (atomic flag + key CLARIFICATION:&lt;guest&gt;) | via sweep |
| process_vip_escalations | services/finalize.ts | yes | yes (key VIP_ESCALATION:&lt;guest&gt;) | via sweep |
| allocate_event_capacity | services/allocation.ts | no (pure) | yes | no |
| generate_final_report | services/report.ts | no (pure) | yes | no |
| send_final_report | services/finalize.ts | yes | yes (key FINAL_REPORT:&lt;event&gt;) | via sweep |
| validate_recipient | services/email/dispatch.ts | no | yes | — |
| run_due_jobs | services/scheduler.ts | yes | yes (atomic claim, stale-lock recovery) | per job, max 5, backoff |

## AI boundary

- Input to the model: the reply text (quoted history stripped, ≤ 4,000 chars) wrapped in `<guest_reply>` tags and one boolean
  (is this answering a clarification). No names, emails, event data, capacity or other guests.
- Output: JSON constrained by Gemini `responseSchema`, then validated again with Zod (`.strict()`); malformed → `AI_PARSE_FAILED`, nothing fabricated.
- Deterministic guardrails (`decideFromParse`): attending with an unknown plus-one count, low confidence, model-requested clarification,
  inconsistent attendee lists or more than 10 plus-ones → AMBIGUOUS (clarification), never a guessed number.
- The model's output is a *description*; only `transitionGuest` changes state and only `allocateEventCapacity` assigns seats.
- Cost controls: one call per unique inbound message (duplicates return the stored result), per-event call budget (`AI_MAX_CALLS_PER_EVENT`),
  token and latency logging in `ai_calls`.
