# Basil & Brass — RSVP, guest management and automated headcount

Basil & Brass (Pune) runs about 15 client dinners and offsites a month. Today a person emails every
guest, chases non-responders, reads replies like "maybe" or "I'll bring my wife", and keeps a
spreadsheet. One event in three ends with a wrong headcount.

This application replaces that work. The host uploads the guest workbook. The app then:

- validates the workbook (row and column errors; nothing is sent if anything is wrong);
- emails every guest one invitation;
- reads natural-language replies, including plus-ones and dietary needs for each person, and replies to each guest confirming what was recorded;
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
| `EMAIL_PROVIDER` | `gmail-oauth` | `gmail-oauth` (Connect Gmail with Google sign-in), `gmail` (app password) or `resend`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY` | — | Google OAuth client for Connect Gmail; the key encrypts the stored refresh token. |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | — | Personal Gmail with an app password instead of OAuth. |
| `RESEND_API_KEY`, `EMAIL_FROM`, `INBOUND_EMAIL_DOMAIN` | — | Live email through Resend instead (needs your own domain). |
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
npm test                      # 119 Vitest tests, about 7 s (PGlite in memory, controllable clock, mock email)
TEST_DATABASE_URL=postgres://user@localhost:5432/db npm test   # the same suite on a real PostgreSQL server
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

## 7. Send real email to the guests (Gmail)

In live mode every email goes to the **real address in the guest's row of the workbook**, greeted by the
guest's own name. Nothing goes to a test inbox, and live mode refuses workbooks with reserved test
addresses (`example.com`, `.test`, `.invalid`): upload your real guest list, not the sample.

**Option A: Connect Gmail with Google sign-in (OAuth).** Works for Google Workspace and school accounts
where app passwords are switched off. No password is stored; the app keeps an encrypted, revocable token.

1. In [Google Cloud Console](https://console.cloud.google.com/), signed in as the sending account, create a
   project (e.g. "Basil Brass RSVP").
2. Enable the **Gmail API** for it (APIs & Services → Library → Gmail API → Enable).
3. Google Auth Platform → **Branding**: app name "Basil & Brass RSVP" and your support email.
   **Audience**: choose **Internal** if your organisation offers it (only your organisation's accounts,
   no Google review); otherwise **External** in Testing and add the sending account as a test user.
4. Google Auth Platform → **Clients** → Create client → **Web application**, with the authorized redirect
   URI `http://localhost:3000/api/v1/oauth/google/callback` (and later
   `https://<your-app>.vercel.app/api/v1/oauth/google/callback`).
5. Put the client ID and secret into `.env.local` yourself:

   ```
   EMAIL_MODE=live
   EMAIL_PROVIDER=gmail-oauth
   GOOGLE_CLIENT_ID=....apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=...
   TOKEN_ENCRYPTION_KEY=<openssl rand -hex 32>
   ADMIN_API_TOKEN=<a long random string>
   CRON_SECRET=<another long random string>
   ```
6. Start the app, open the dashboard, press **Connect Gmail** and approve Google's consent screen
   (permission: read, compose and send email, so it can send invitations, read replies and mark them read).
   The dashboard then shows which address sends. **Disconnect Gmail** revokes the token.

If your organisation's admin blocks unverified apps or Cloud projects, Google shows an error on step 1 or
the consent screen; then ask the admin to allow it, or use a personal Gmail with Option B.

**Option B: personal Gmail with an app password.** Turn on 2-Step Verification, create an App password
(Google Account → Security → App passwords), and set `EMAIL_PROVIDER=gmail`, `GMAIL_USER`,
`GMAIL_APP_PASSWORD`. Sending uses SMTP and replies are read over IMAP.

Both options: Gmail allows about 500 recipients a day for personal accounts (2,000 for Workspace), which
covers several 120-guest events. Every send still goes through `validateRecipient` (the event's own guests
or its host only), each logical email has an idempotency key so retries never double-send, transient
failures are retried with backoff, and a refused address or a revoked/wrong credential is logged as
permanent and shown, never reported as sent.

## 8. Replies and the reply-back

- **Where replies go.** Each guest's invitation has `Reply-To: your.account+<guest-token>@gmail.com`.
  Gmail delivers it to the same inbox; the token identifies the guest (the From header is never trusted).
- **How the app reads them.** Every scheduler run, and every dashboard refresh (at most every
  `IMAP_POLL_SECONDS`), the app checks the inbox: with OAuth it lists unread mail from the last three days
  whose subject contains "RSVP" and opens only messages addressed to a `+token` address; with an app
  password it does the same over IMAP. Your other mail is never opened or marked.
  Each reply is processed once (keyed by its Message-ID), then marked read. A reply that fails for a
  temporary reason stays unread and is tried again.
- **The reply-back.** After a clear reply the guest gets one confirmation from the same inbox, in their name:
  - attending: "We have recorded: Attending: yes, you and 1 guest (party of 2)", each person's dietary
    requirement, and a note that seats are confirmed when RSVPs close (it never promises a seat);
  - declining: "We have recorded that you will not be attending … we will not send you any reminders",
    and that they can reply if plans change;
  - an unclear reply gets the single clarification email instead; an opt-out gets nothing, ever.
  A guest who changes their answer gets a new confirmation of the new answer. This is the one email a
  declining guest receives after declining; reminders, clarifications and waitlist notices never go to them.
- **Resend instead of Gmail** (needs a domain you own): set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`,
  `EMAIL_FROM`, `INBOUND_EMAIL_DOMAIN`, and point a Resend `email.received` webhook at
  `/api/v1/webhooks/resend` with `RESEND_WEBHOOK_SECRET`. Any other forwarder can POST to the signed
  generic webhook `/api/v1/webhooks/inbound` (see docs/API.md).

> Status: both Gmail paths are covered by automated tests against simulated Google, SMTP and IMAP servers
> (`tests/google-oauth.test.ts`, `tests/gmail-confirmation.test.ts`). They have **not** yet been run against
> a real Google account; the first live run is the check. See *Limitations*.

## 9. Deploy (Vercel + Postgres)

**Live deployment:** https://basil-brass-rsvp-rho.vercel.app (mock mode, Neon Postgres via the Vercel
Marketplace, which sets `DATABASE_URL` automatically). Verified with the HTTP harness: 33/33, twice.
Any Postgres works the same way; Supabase steps below.


1. **Supabase:** create a project. Copy the *Transaction pooler* connection string (port 6543) into `DATABASE_URL`. Tables, constraints and row-level security (on, with no policies, so the public anon key cannot read anything) are created on first request. You can also run `supabase/migrations/*.sql` in the SQL editor.
2. **Vercel:** import the GitHub repository (framework: Next.js; defaults are fine). Set the environment variables:
   - `DATABASE_URL` (required)
   - `EMAIL_MODE=mock` for the public assessment build
   - optionally `GEMINI_API_KEY` and `CRON_SECRET`
3. **Scheduler:** reminders and closing run from the `jobs` table. Anything that is due also runs whenever the event is read (`GET /api/v1/events/{id}` or `/report`), so a public demo moves forward without a cron. For unattended production, call `GET /api/v1/scheduler/run` with `Authorization: Bearer $CRON_SECRET` every minute. Vercel Hobby crons run only once a day, so this repository ships `.github/workflows/scheduler.yml`, which calls it every 5 minutes from GitHub Actions (set the `CRON_SECRET` repository secret in live mode). Alternatives: Vercel Pro (`"crons": [{ "path": "/api/v1/scheduler/run", "schedule": "* * * * *" }]` in `vercel.json`), Supabase `pg_cron` + `pg_net`, or any external cron.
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

- **Live email is unverified.** Sending through Gmail and reading replies over IMAP have not been run against a real account yet (that needs your app password); the Resend path also needs a verified domain.
- **Gemini is unmeasured.** Its accuracy on the evaluation dataset has not been measured yet; run `npm run eval:gemini` with a key. Without a key, replies are read by the deterministic offline interpreter. It is conservative (anything unclear goes to clarification) but less flexible than an LLM.
- **Rate limits are per instance**, so they are not shared across serverless instances.
- **Mock-mode deployments have no authentication**, by design, so automated assessors can use the public deployment. Do not put real guest data in a mock-mode deployment.
- **Re-uploading in mock mode replaces the event.** Uploading an `event_id` that already exists replaces the earlier instance, so shared demo deployments can be re-run. Live mode refuses with `DUPLICATE_EVENT`.
- **Times show in Asia/Kolkata (IST).**
