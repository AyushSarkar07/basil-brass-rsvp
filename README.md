# Basil & Brass — RSVP, guest management and automated headcount

Basil & Brass (Pune) runs about 15 client dinners and offsites a month. Today a person emails every
guest, chases non-responders, reads replies like "maybe" or "I'll bring my wife", and keeps a
spreadsheet. One event in three ends with a wrong headcount.

This application replaces that work. The host uploads the guest workbook. The app then:

- validates the workbook (row and column errors; nothing is sent if anything is wrong);
- emails every guest one invitation;
- reads natural-language replies, including plus-ones and dietary needs for each person;
- sends at most two reminders and exactly one clarification for unclear replies;
- honours opt-outs;
- escalates VIPs who haven't replied to the host;
- allocates seats within venue capacity: VIPs first, parties never split, a waitlist for the rest;
- emails the host the final report in an exact format.

It emails **only** the listed guests and the event host. It never contacts the caterer.

> **Design principle.** A deterministic workflow with one narrow AI task. Code handles validation,
> scheduling, state, suppression, capacity, VIP priority, the report and every error path. The model
> (Gemini) only turns a reply into schema-validated JSON, and it cannot set a status, a seat count or
> a priority. When a decision falls outside the rules, such as a VIP who never answered, the host makes it.

- **Stack:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, Zod, Postgres (Supabase in production, embedded PGlite locally and in tests), Gemini, Resend, Vitest.
- **Docs:** [docs/API.md](docs/API.md) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · the `/architecture` and `/api-docs` pages in the app.

---

## 1. What it does: screens

| Screen | Path | What it does |
|---|---|---|
| Home dashboard | `/` | Live and past events, status, headcount against capacity, create-event button. |
| Upload | `/events/new` | Drag-and-drop `.xlsx`, sample and demo workbooks to download, validation errors by row and column, event and guest preview, **Start event**. |
| Live event dashboard | `/events/{id}` → Overview | Counts for invited, attending, declined, pending, unclear, waitlisted and VIPs awaiting a reply; capacity usage; reminder and clarification activity; the job timeline; a countdown. |
| Guest management | → Guests | ID, name, VIP, reply and final status, party size, diet for each attendee, reply time, reminders sent, do-not-contact flag. |
| Email activity | → Email activity | Every outbound email (invitations, reminders, clarifications, waitlist notices, VIP escalations, final report) and every inbound reply with its interpretation. |
| Final report | → Final report | The exact report as emailed, headcount, dietary summary, waitlist, no-replies, escalations, and **Text** / **CSV** export. |
| Demo tools | → Demo tools (mock mode only) | Simulate any reply (11 presets including ambiguous, opt-out and prompt injection), advance time, run due jobs, close the window, delete a demo event. |
| Architecture | `/architecture` | The trigger-to-output diagram and the five-layer model. |

## 2. Install

Requires Node.js ≥ 20.9 (tested on Node 26) and npm.

```bash
git clone <your-repo-url> basil-brass && cd basil-brass
npm install
cp .env.example .env.local
```

## 3. Configure environment variables

Every variable is documented in [.env.example](.env.example). The ones that matter:

| Variable | Default | Purpose |
|---|---|---|
| `EMAIL_MODE` | `mock` | `mock` sends no real email, keeps a persistent outbox, turns on demo tools and needs no auth. `live` sends through Resend, turns off demo tools and requires `ADMIN_API_TOKEN`. |
| `DATABASE_URL` | *(empty)* | Supabase Postgres connection string. Leave it empty locally to use embedded PGlite (stored in `.data/pglite`). **Required on Vercel.** |
| `AI_PROVIDER` | `auto` | `auto` uses Gemini when `GEMINI_API_KEY` is set and the offline rules interpreter otherwise. `gemini` forces Gemini; if the key is missing, replies are stored and flagged, never guessed. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | `gemini-2.5-flash` | The model that reads replies. |
| `RESEND_API_KEY`, `EMAIL_FROM`, `INBOUND_EMAIL_DOMAIN` | — | Live email. |
| `INBOUND_WEBHOOK_SECRET`, `RESEND_WEBHOOK_SECRET` | — | Signing secrets for the inbound webhooks. |
| `CRON_SECRET` | — | Bearer token for `/api/v1/scheduler/run`. Required in live mode. |
| `ADMIN_API_TOKEN` | — | Bearer token for the admin and read APIs in live mode. The UI asks for it once per browser session. |

Secrets are read only on the server and never sent to the browser or written to logs. `.env*` files are git-ignored except `.env.example`.

## 4. Start the application

```bash
npm run dev            # http://localhost:3000  (mock mode, PGlite; zero configuration)
# or a production build:
npm run build && npm start
```

The database schema is applied automatically on first connection. Migrations are idempotent and serialised with an advisory lock.
The same SQL is in `supabase/migrations/` for the Supabase SQL editor or CLI; regenerate it with `npm run db:export`.

## 5. Run the tests

```bash
npm test                      # 103 Vitest tests, about 7 s (PGlite in memory, controllable clock, mock email)
npm run typecheck && npm run lint
npm run harness               # independent HTTP harness against a running app (default http://localhost:3000)
npm run harness -- --base-url https://your-deployment.vercel.app
npm run harness:selftest      # shows the harness catches a deliberately wrong expectation, and that repeat runs match
GEMINI_API_KEY=... npm run eval:gemini   # live-model accuracy against the human-reviewed reply dataset
```

What the tests cover:

- **Kill criteria.** `tests/kill-criteria.test.ts` has one test per criterion, K01–K15, all CRITICAL.
- **The 70 required cases.** Tests are tagged `[T01]`…`[T70]` with severities across:
  - `excel.test.ts`, `interpretation.test.ts`, `reminders.test.ts`, `vip.test.ts`
  - `capacity.test.ts` (includes a randomised property test of the allocator)
  - `finalisation.test.ts`, `reliability.test.ts`
- **Audit regressions.** `tests/qa-regressions.test.ts` holds one test for each defect the independent QA audit found and fixed.
- **Interpretation dataset.** `tests/fixtures/rsvp-eval-cases.json` holds 21 human-reviewed reply cases. Exact code assertions decide pass or fail; no LLM judges anything.
- **HTTP harness.** `harness/run.mjs` runs 33 cases over HTTP only and never imports app code. It checks exact JSON fields, exact report text and error codes, and writes JSON and Markdown reports to `harness/reports/`. A plain HTTP 200 never counts as a pass.

## 6. Run a demo in mock mode

Mock mode is the default and needs no credentials.

1. `npm run dev`, open `/events/new`, then download and upload **Demo workbook** (event DEMO-01: 10 guests, capacity 10, VIPs G001/G003/G004), or the sample workbook (EV-01).
2. Press **Start event**. Ten invitations appear under *Email activity*, each with the subject `[DEMO-01] RSVP for Partner Appreciation Dinner`.
3. Under *Demo tools*, send replies. Presets cover attending with diets, a family of four, +2 all vegetarian, decline, ambiguous, colleagues with no count, opt-out and prompt injection.
4. Press **+15 min** to send reminder 1 to non-responders only. Press **+15 min** again for reminder 2.
5. Press **Close window & run allocation** to escalate unanswered VIPs, allocate seats, notify the waitlist and email the report to the host.

Everything the demo buttons do is also available as HTTP calls (see [docs/API.md](docs/API.md)).

## 7. Configure live email (outbound)

1. Create a Resend account, verify a sending domain, and create an API key.
2. Set `EMAIL_MODE=live`, `RESEND_API_KEY`, `EMAIL_FROM="Basil & Brass <rsvp@yourdomain>"`, `ADMIN_API_TOKEN`, `CRON_SECRET`.
3. Every send goes through `validateRecipient`, which allows only the event's guests (not opted out, in the right state) or its host. Each logical email has an idempotency key, which is also sent to Resend as `Idempotency-Key`.
   - Transient failures (timeouts, 429, 5xx) are retried 3 times inline with exponential backoff and jitter, then by the scheduler, up to 6 attempts in total.
   - Permanent failures are logged and shown; they are never reported as sent.

## 8. Configure inbound email (replies)

A Reply-To address does not set up inbound email on its own; mail sent to it has to be routed to this app. Each guest's Reply-To is `rsvp+<guest-token>@INBOUND_EMAIL_DOMAIN`. The token is the only thing used to identify the guest; the From header is never trusted.

- **Resend Inbound:** add an inbound (receiving) domain for `INBOUND_EMAIL_DOMAIN` (MX records). Create a webhook for `email.received` pointing to `https://<app>/api/v1/webhooks/resend`, and set `RESEND_WEBHOOK_SECRET` to its `whsec_…` signing secret. Svix signatures and timestamps (±5 min) are verified. If the event carries no text body, the app fetches it with `RESEND_API_KEY`.
- **Any other provider or forwarder** (Cloudflare Email Workers, Mailgun routes, SES → Lambda): POST `{message_id, to, from, subject, text}` to `/api/v1/webhooks/inbound` with headers `x-bb-timestamp` and `x-bb-signature: sha256=HMAC_SHA256(INBOUND_WEBHOOK_SECRET, "<ts>.<raw body>")`.
- **Duplicate deliveries** are de-duplicated by provider message ID. The interpreter is never run twice for the same message.

> Status: both webhook adapters are unit-tested (signature checks, replay window, deduplication). The Resend inbound path has **not** been checked against a live Resend account; outbound live email has not been sent from this build either. See *Limitations*.

## 9. Deploy (Vercel + Supabase)

1. **Supabase:** create a project. Copy the *Transaction pooler* connection string (port 6543) into `DATABASE_URL`. Tables, constraints and row-level security (on, with no policies, so the public anon key cannot read anything) are created on first request. You can also run `supabase/migrations/*.sql` in the SQL editor.
2. **Vercel:** import the GitHub repository (framework: Next.js; defaults are fine). Set the environment variables:
   - `DATABASE_URL` (required)
   - `EMAIL_MODE=mock` for the public assessment build
   - optionally `GEMINI_API_KEY` and `CRON_SECRET`
3. **Scheduler:** reminders and closing run from the `jobs` table. Anything that is due also runs whenever the event is read (`GET /api/v1/events/{id}` or `/report`), so a public demo moves forward without a cron. For unattended production, call `GET /api/v1/scheduler/run` with `Authorization: Bearer $CRON_SECRET` every minute. Vercel Hobby crons run only once a day, so use Vercel Pro (`"crons": [{ "path": "/api/v1/scheduler/run", "schedule": "* * * * *" }]` in `vercel.json`), Supabase `pg_cron` + `pg_net`, or any external cron.
4. Check the deployment: run `npm run harness -- --base-url https://<app>.vercel.app`.

Without `DATABASE_URL` on Vercel the app falls back to an in-memory database for each instance, and `/api/v1/health` reports `"persistent": false`. Do not use that setup for anything real.

## 10. Expected demo output

The reference scenario (EV-01, capacity 60, host `host@example.com`, gap 15, window 45, guest `G001 | Neha Joshi | neha.joshi@example.com | Yes`):

```bash
curl -s localhost:3000/api/v1/template -o sample.xlsx
curl -s -F "file=@sample.xlsx" localhost:3000/api/v1/events/upload
curl -s -X POST localhost:3000/api/v1/events/EV-01/start
curl -s -X POST -H 'content-type: application/json' \
  -d '{"guest_id":"G001","text":"Yes, I'\''ll attend with my wife. I am vegetarian and she is vegan."}' \
  localhost:3000/api/v1/events/EV-01/replies
curl -s -X POST -H 'content-type: application/json' -d '{"minutes":45}' localhost:3000/api/v1/demo/events/EV-01/advance
curl -s "localhost:3000/api/v1/events/EV-01/report?format=text"
```

The reply is interpreted as attending with 1 plus-one (party of 2): guest Vegetarian, plus-one Vegan. Exactly this report is emailed to the host with the subject `[EV-01] Final headcount`:

```
G001 | ATTENDING | 2

Event: Annual Client Dinner
Event ID: EV-01

Total headcount: 2

Dietary requirements:
Vegetarian: 1
Vegan: 1
No dietary restrictions: 0
Not specified: 0

Additional summary:
- Total invited: 1
- Total attending: 1
- Total declined: 0
- Total waitlisted: 0
- Total no reply: 0
- VIP escalations: 0
- Venue capacity: 60
- Remaining seats: 58
```

Emails sent in this run: one invitation to the guest and one final report to the host. No reminder is sent because the guest replied before T+15.

**Demo workbook (DEMO-01, capacity 10).** The scripted replies used in development give this result:

- G001 VIP attends with wife: Vegetarian + Vegan.
- G002 family of 4.
- G003 VIP is ambiguous, then clarifies "alone".
- G004 VIP is silent and gets escalated.
- G005 +2, all vegetarian.
- G006 declines; G007 opts out.
- G008 attends alone. G009 is unclear twice, then UNRESOLVED.
- G010 attends with husband.

Final result: `G001 2, G002 4, G003 1, G005 3` are seated (headcount 10). G008 and G010 are WAITLISTED: full parties are never split, and VIPs were seated first. G004 is NO_REPLY and escalated with `[DEMO-01] ESCALATION [G004]`.

## Report and business rules (summary)

- **Guest lines:** `GUEST_ID | STATUS | allocated seats`, in spreadsheet order. Statuses are only ATTENDING, DECLINED, WAITLISTED or NO_REPLY.
- **Unclear guests:** a guest still unclear after the single clarification is DECLINED, with the internal reason `UNRESOLVED_AFTER_CLARIFICATION`. The report's Notes call it "not an explicit decline".
- **VIPs without a clear answer:** final status NO_REPLY, zero seats, and one `[EV] ESCALATION [Gxxx]` email to the host.
- **Dietary counts** cover confirmed, seated people only, counted one per person:
  - "No dietary restrictions" (said explicitly) is kept separate from "Not specified".
  - A person with several requirements is counted once, under a combined label such as "Vegan + Gluten-free", so the totals always add up to the headcount.
- Full rules: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#business-rules-at-close-classifyatclose).

## Monitoring

`GET /api/v1/metrics` (system-wide) and `/api/v1/events/{id}/metrics` report measured values only:

- invitations, replies, reminders and clarifications sent
- AI calls, failures, average latency, tokens and estimated cost (from configurable per-token prices)
- email provider failures and emails blocked by the allowlist
- scheduler failures and event completion time

No savings figures are shown, because none have been measured.

## Security summary

- Secrets come only from environment variables. No credentials are in the repository; `.env*` is git-ignored.
- Server-side Zod validation on every input; a workbook size limit (5 MB) and an `.xlsx`-only check before parsing.
- Webhooks use HMAC or Svix signatures with constant-time comparison and a 5-minute replay window.
- Recipient allowlist: guests and the host only, re-checked against the database at send time, never taken from an inbound email.
- Idempotency keys on every email, job and inbound message. Database check constraints enforce capacity, unsplit parties and at most 2 reminders.
- Prompt-injection defence: the reply is wrapped as untrusted data, the output schema is strict, deterministic guardrails apply, and the model has no tools.
- Only the reply text reaches the model: no names, emails or event data.
- Raw replies are purged 30 days after the event closes (`RAW_REPLY_RETENTION_DAYS`). Response tokens are masked in every API response.
- Live mode: admin and read APIs need `ADMIN_API_TOKEN`, the scheduler needs `CRON_SECRET`, and demo tools are turned off.
- Rate limits per instance (best effort): 120 uploads/min and 600 replies/min.

## Limitations

- **Live email is unverified.** Real outbound email through Resend and the Resend inbound webhook have not been tested end to end; that needs a verified domain and an account.
- **Gemini is unmeasured.** Its accuracy on the evaluation dataset has not been measured yet; run `npm run eval:gemini` with a key. Without a key, replies are read by the deterministic offline interpreter. It is conservative (anything unclear goes to clarification) but less flexible than an LLM.
- **Rate limits are per instance**, so they are not shared across serverless instances.
- **Mock-mode deployments have no authentication**, by design, so automated assessors can use the public deployment. Do not put real guest data in a mock-mode deployment.
- **Re-uploading in mock mode replaces the event.** Uploading an `event_id` that already exists replaces the earlier instance, so shared demo deployments can be re-run. Live mode refuses with `DUPLICATE_EVENT`.
- **Times show in Asia/Kolkata (IST).**
