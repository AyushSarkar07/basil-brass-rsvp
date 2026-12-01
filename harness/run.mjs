#!/usr/bin/env node
/**
 * Basil & Brass — independent HTTP evaluation harness.
 *
 * Talks to a running deployment ONLY through its public HTTP API. It never imports application
 * code. Inputs are fixed; every case has a precise expected result, an objective assertion and a
 * severity (CRITICAL = kill criterion, HIGH = must pass for release, LOW = monitored).
 * HTTP 200 alone never counts as a pass.
 *
 * Usage:
 *   node harness/run.mjs [--base-url http://localhost:3000] [--mutate] [--out harness/reports] [--quiet]
 *   --mutate   deliberately corrupts one expected value (Neha headcount 2 → 3) to prove the
 *              harness detects wrong output (that case must FAIL).
 */
import ExcelJS from "exceljs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const arg = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const BASE = (arg("--base-url", process.env.HARNESS_BASE_URL ?? "http://localhost:3000") ?? "").replace(/\/$/, "");
const MUTATE = args.includes("--mutate");
const QUIET = args.includes("--quiet");
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = arg("--out", join(HERE, "reports"));
const RUN = (process.env.HARNESS_RUN_ID ?? Date.now().toString(36)).toUpperCase().slice(-6);
const ADMIN = process.env.HARNESS_ADMIN_TOKEN ?? null;

// ---------------------------------------------------------------- workbook builder (independent)
const GUEST_COLS = ["guest_id", "name", "email", "vip"];
const EVENT_COLS = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];
async function workbook({ event, guests, omitGuests, omitEvent, guestCols = GUEST_COLS }) {
  const wb = new ExcelJS.Workbook();
  if (!omitGuests) {
    const ws = wb.addWorksheet("Guests");
    ws.addRow(guestCols);
    for (const g of guests ?? []) ws.addRow(guestCols.map((c) => g[c] ?? ""));
  }
  if (!omitEvent) {
    const ws = wb.addWorksheet("Event");
    ws.addRow(EVENT_COLS);
    if (event) ws.addRow(EVENT_COLS.map((c) => event[c] ?? ""));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const ev = (id, over = {}) => ({ event_id: id, event_name: "Annual Client Dinner", venue_capacity: 60, host_email: "host@example.com", reminder_gap_minutes: 15, rsvp_window_minutes: 45, ...over });
const NEHA = { guest_id: "G001", name: "Neha Joshi", email: "neha.joshi@example.com", vip: "Yes" };
const gs = (n, vips = []) => Array.from({ length: n }, (_, i) => ({ guest_id: `G${String(i + 1).padStart(3, "0")}`, name: `Guest ${i + 1}`, email: `guest${i + 1}@example.com`, vip: vips.includes(i) ? "Yes" : "No" }));
const id = (n) => `HX${RUN}-${n}`;

// ---------------------------------------------------------------- HTTP helpers
async function http(method, path, { json, form, raw, headers } = {}) {
  const h = { ...(headers ?? {}) };
  if (ADMIN) h.authorization = `Bearer ${ADMIN}`;
  let body;
  if (json !== undefined) {
    h["content-type"] = "application/json";
    body = JSON.stringify(json);
  } else if (form) body = form;
  else if (raw !== undefined) body = raw;
  const t0 = Date.now();
  const res = await fetch(BASE + path, { method, headers: h, body });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, data, text, ms: Date.now() - t0, type: res.headers.get("content-type") ?? "" };
}
async function upload(buf, name = "guests.xlsx", extra = {}) {
  const fd = new FormData();
  fd.append("file", new Blob([buf]), name);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  return http("POST", "/api/v1/events/upload", { form: fd });
}
const start = (e) => http("POST", `/api/v1/events/${e}/start`);
const replyTo = (e, g, text, message_id) => http("POST", `/api/v1/events/${e}/replies`, { json: { guest_id: g, text, ...(message_id ? { message_id } : {}) } });
const finalize = (e) => http("POST", `/api/v1/events/${e}/finalize`);
const emails = async (e) => (await http("GET", `/api/v1/events/${e}/emails`)).data?.outbound ?? [];
const advance = (e, minutes) => http("POST", `/api/v1/demo/events/${e}/advance`, { json: { minutes } });
const cleanup = [];

// ---------------------------------------------------------------- assertion helpers
class Fail extends Error {}
function eq(actual, expected, what) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Fail(`${what}: expected ${b}, got ${a}`);
}
function truthy(v, what) {
  if (!v) throw new Fail(what);
}
function expectError(r, status, code) {
  eq(r.status, status, "HTTP status");
  eq(r.data?.ok, false, "ok");
  eq(r.data?.error?.code, code, "error.code");
  truthy(typeof r.data?.error?.message === "string" && r.data.error.message.length > 0, "error.message present");
  eq(typeof r.data?.error?.retryable, "boolean", "error.retryable type");
}

const NEHA_REPORT = (headcount) => `G001 | ATTENDING | 2

Event: Annual Client Dinner
Event ID: __ID__

Total headcount: ${headcount}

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
- Remaining seats: 58`;

// ---------------------------------------------------------------- cases
const cases = [];
const add = (cid, severity, title, fn, opts = {}) => cases.push({ id: cid, severity, title, fn, ...opts });

add("H01", "HIGH", "Health endpoint reports healthy", async () => {
  const r = await http("GET", "/api/v1/health");
  eq([r.status, r.data?.ok, r.data?.status], [200, true, "healthy"], "health");
});
add("H02", "HIGH", "Sample template downloads as .xlsx", async () => {
  const res = await fetch(BASE + "/api/v1/template");
  const b = Buffer.from(await res.arrayBuffer());
  eq([res.status, b[0], b[1]], [200, 0x50, 0x4b], "xlsx zip signature");
});
add("H03", "CRITICAL", "Valid workbook upload returns the documented success shape", async () => {
  const e = id("V");
  const r = await upload(await workbook({ event: ev(e), guests: [NEHA] }));
  eq(r.status, 201, "HTTP status");
  eq([r.data.ok, r.data.status, r.data.message], [true, "validated", "Workbook validated successfully"], "envelope");
  eq([r.data.event.event_id, r.data.event.event_name, r.data.event.venue_capacity, r.data.event.total_guests], [e, "Annual Client Dinner", 60, 1], "event");
  cleanup.push(e);
});
const invalid = [
  ["H04", "Missing Guests sheet → MISSING_SHEET", { omitGuests: true }, 422, "MISSING_SHEET"],
  ["H05", "Missing Event sheet → MISSING_SHEET", { omitEvent: true }, 422, "MISSING_SHEET"],
  ["H06", "Empty guest list → EMPTY_GUEST_LIST", { guests: [] }, 422, "EMPTY_GUEST_LIST"],
  ["H08", "Missing host email → MISSING_HOST_EMAIL", { ev: { host_email: "" } }, 422, "MISSING_HOST_EMAIL"],
  ["H09", "Invalid guest email → INVALID_GUEST_EMAIL", { guests: [{ ...NEHA, email: "neha@@x" }] }, 422, "INVALID_GUEST_EMAIL"],
  ["H10", "Invalid VIP value → INVALID_VIP_VALUE", { guests: [{ ...NEHA, vip: "sometimes" }] }, 422, "INVALID_VIP_VALUE"],
  ["H11", "Duplicate guest ID → DUPLICATE_GUEST_ID", { guests: [NEHA, { ...NEHA, email: "x@example.com" }] }, 422, "DUPLICATE_GUEST_ID"],
  ["H12", "Negative capacity → INVALID_EVENT_DETAILS", { ev: { venue_capacity: -3 } }, 422, "INVALID_EVENT_DETAILS"],
  ["H13", "RSVP window over 120 → INVALID_EVENT_DETAILS", { ev: { rsvp_window_minutes: 180 } }, 422, "INVALID_EVENT_DETAILS"],
  ["H13b", "Reminder gap 0 → INVALID_EVENT_DETAILS", { ev: { reminder_gap_minutes: 0 } }, 422, "INVALID_EVENT_DETAILS"],
];
for (const [cid, title, o, status, code] of invalid) {
  add(cid, "HIGH", title, async () => {
    const e = id(cid);
    const r = await upload(await workbook({ event: ev(e, o.ev ?? {}), guests: o.guests ?? [NEHA], omitGuests: o.omitGuests, omitEvent: o.omitEvent }));
    expectError(r, status, code);
    eq(r.data.emails_sent_to_guests, 0, "emails_sent_to_guests");
    const g = await http("GET", `/api/v1/events/${e}`);
    eq(g.data?.error?.code, "EVENT_NOT_FOUND", "no event was created");
  });
}
add("H07", "CRITICAL", "Missing guest email → MISSING_GUEST_EMAIL with row/column; no event, no guest email", async () => {
  const e = id("H07");
  const r = await upload(await workbook({ event: ev(e), guests: [{ ...NEHA, email: "" }] }));
  expectError(r, 422, "MISSING_GUEST_EMAIL");
  truthy(r.data.error.message.startsWith("Guest G001 is missing an email address"), `message: ${r.data.error.message}`);
  eq([r.data.error.details[0].row, r.data.error.details[0].column], [2, "email"], "row/column");
  eq((await http("GET", `/api/v1/events/${e}`)).status, 404, "event absent");
});
add("H14", "HIGH", "Non-Excel upload → INVALID_FILE", async () => {
  expectError(await upload(Buffer.from("guest_id,name\nG1,A\n"), "guests.csv"), 400, "INVALID_FILE");
});
add("H15", "HIGH", "Upload without a file → INVALID_FILE", async () => {
  const fd = new FormData();
  fd.append("nothing", "here");
  expectError(await http("POST", "/api/v1/events/upload", { form: fd }), 400, "INVALID_FILE");
});

add("H17", "CRITICAL", "Reference scenario (Neha): interpretation, allocation and exact final report", async (ctx) => {
  const e = id("NEHA");
  cleanup.push(e);
  ctx.neha = e; // dependent cases only need the event to exist and be closed
  eq((await upload(await workbook({ event: ev(e), guests: [NEHA] }))).status, 201, "upload");
  const s = await start(e);
  eq([s.status, s.data.event.event_status, s.data.counts.invitations_sent], [200, "ACTIVE", 1], "start");
  const inv = (await emails(e)).filter((m) => m.email_type === "INVITATION");
  eq([inv.length, inv[0]?.subject, inv[0]?.recipient], [1, `[${e}] RSVP for Annual Client Dinner`, "neha.joshi@example.com"], "invitation");
  const r = await replyTo(e, "G001", "Yes, I'll attend with my wife. I am vegetarian and she is vegan.", `neha-${RUN}`);
  eq([r.data.decision, r.data.guest.reply_status, r.data.guest.plus_one_count, r.data.guest.party_size], ["ATTEND", "ATTENDING", 1, 2], "interpretation");
  eq(r.data.guest.attendees.map((a) => a.dietary), ["Vegetarian", "Vegan"], "attendee diets");
  const f = await finalize(e);
  eq([f.status, f.data.event_status], [200, "CLOSED"], "finalize");
  eq(f.data.total_headcount, MUTATE ? 3 : 2, "total_headcount");
  const expected = NEHA_REPORT(2).replace("__ID__", e);
  eq(f.data.report_text, expected, "report text (exact)");
  const t = await http("GET", `/api/v1/events/${e}/report?format=text`);
  eq([t.status, t.text], [200, expected], "text export");
  const fr = (await emails(e)).filter((m) => m.email_type === "FINAL_REPORT");
  eq([fr.length, fr[0]?.subject, fr[0]?.recipient, fr[0]?.body], [1, `[${e}] Final headcount`, "host@example.com", expected], "report email");
});
add("H18", "CRITICAL", "Duplicate reply (same message_id) is not reprocessed", async () => {
  const e = id("DUP");
  cleanup.push(e);
  await upload(await workbook({ event: ev(e), guests: gs(2) }));
  await start(e);
  const a = await replyTo(e, "G001", "Maybe, let me check.", `dup-${RUN}`);
  const b = await replyTo(e, "G001", "Maybe, let me check.", `dup-${RUN}`);
  eq([a.data.duplicate, b.data.duplicate], [false, true], "duplicate flags");
  eq((await emails(e)).filter((m) => m.email_type === "CLARIFICATION").length, 1, "one clarification");
});
add("H19", "HIGH", "Late reply after closure → EVENT_ALREADY_CLOSED", async (ctx) => {
  truthy(ctx.neha, "depends on H17");
  expectError(await replyTo(ctx.neha, "G001", "Actually, count me out."), 409, "EVENT_ALREADY_CLOSED");
});
add("H20", "CRITICAL", "Repeated finalisation is idempotent (one report email)", async (ctx) => {
  truthy(ctx.neha, "depends on H17");
  const f = await finalize(ctx.neha);
  eq([f.status, f.data.already_finalized], [200, true], "already finalized");
  eq((await emails(ctx.neha)).filter((m) => m.email_type === "FINAL_REPORT").length, 1, "single report");
});
add("H21", "CRITICAL", "Starting twice does not re-invite → EVENT_ALREADY_STARTED", async (ctx) => {
  truthy(ctx.neha, "depends on H17");
  expectError(await start(ctx.neha), 409, "EVENT_ALREADY_STARTED");
  eq((await emails(ctx.neha)).filter((m) => m.email_type === "INVITATION").length, 1, "still one invitation");
});
add("H22", "HIGH", "Re-uploading a started event: live → DUPLICATE_EVENT; mock → replaced as a fresh DRAFT (no invitation)", async (ctx, env) => {
  const e = id("REUP");
  cleanup.push(e);
  await upload(await workbook({ event: ev(e), guests: [NEHA] }));
  await start(e);
  const r = await upload(await workbook({ event: ev(e), guests: [NEHA] }));
  if (env.email_mode === "live") return expectError(r, 409, "DUPLICATE_EVENT");
  eq([r.status, r.data.ok, r.data.event.event_status, r.data.replaced_previous], [201, true, "DRAFT", "ACTIVE"], "replaced");
  eq((await emails(e)).filter((m) => m.email_type === "INVITATION").length, 0, "no invitation until started");
});
add("H23", "HIGH", "Unknown event → EVENT_NOT_FOUND", async () => {
  expectError(await http("GET", `/api/v1/events/NOPE-${RUN}`), 404, "EVENT_NOT_FOUND");
  expectError(await replyTo(`NOPE-${RUN}`, "G001", "Yes"), 404, "EVENT_NOT_FOUND");
});
add("H24", "HIGH", "Unknown guest → GUEST_NOT_FOUND; empty reply → INVALID_REPLY", async () => {
  const e = id("UNK");
  cleanup.push(e);
  await upload(await workbook({ event: ev(e), guests: gs(1) }));
  await start(e);
  expectError(await replyTo(e, "G999", "Yes"), 404, "GUEST_NOT_FOUND");
  expectError(await replyTo(e, "G001", "   "), 400, "INVALID_REPLY");
});
add("H25", "HIGH", "Unsigned inbound webhook → WEBHOOK_AUTH_FAILED", async () => {
  const r = await http("POST", "/api/v1/webhooks/inbound", { json: { message_id: "x", to: "rsvp+aaaaaaaaaaaaaaaaaaaa@x.test", text: "Yes" } });
  expectError(r, 401, "WEBHOOK_AUTH_FAILED");
});
add("H26", "CRITICAL", "Capacity: VIP priority, indivisible parties, skip-to-smaller, exact lines", async () => {
  const e = id("CAP");
  cleanup.push(e);
  await upload(await workbook({ event: ev(e, { venue_capacity: 5 }), guests: gs(4, [3]) }));
  await start(e);
  await replyTo(e, "G001", "Yes, coming with my wife and two children."); // 4 (non-VIP, first)
  await replyTo(e, "G002", "Yes, count me in, +2."); // 3
  await replyTo(e, "G003", "Yes, I'll be there."); // 1
  await replyTo(e, "G004", "Yes, I'll come with my husband."); // VIP 2, last
  const f = await finalize(e);
  eq(f.data.report_text.split("\n").slice(0, 4), ["G001 | WAITLISTED | 0", "G002 | ATTENDING | 3", "G003 | WAITLISTED | 0", "G004 | ATTENDING | 2"], "lines");
  eq(f.data.total_headcount, 5, "headcount");
  const w = (await emails(e)).filter((m) => m.email_type === "WAITLIST").map((m) => m.recipient).sort();
  eq(w, ["guest1@example.com", "guest3@example.com"], "waitlist notifications");
});
add("H27", "CRITICAL", "Reminders at T+15 and T+30 only; VIP escalation at close", async () => {
  const e = id("REM");
  cleanup.push(e);
  await upload(await workbook({ event: ev(e), guests: gs(3, [0]) }));
  await start(e);
  await replyTo(e, "G003", "Unfortunately, I cannot attend.");
  const count = async () => (await emails(e)).filter((m) => m.email_type === "REMINDER").length;
  eq((await advance(e, 14)).status, 200, "advance");
  eq(await count(), 0, "none before T+15");
  await advance(e, 1);
  eq(await count(), 2, "round 1 to two pending guests");
  await advance(e, 15);
  eq(await count(), 4, "round 2");
  await advance(e, 15);
  eq(await count(), 4, "no third reminder");
  const st = await http("GET", `/api/v1/events/${e}`);
  eq(st.data.event.event_status, "CLOSED", "closed at T+45");
  const esc = (await emails(e)).filter((m) => m.email_type === "VIP_ESCALATION");
  eq([esc.length, esc[0]?.subject, esc[0]?.recipient], [1, `[${e}] ESCALATION [G001]`, "host@example.com"], "escalation");
  const rep = await http("GET", `/api/v1/events/${e}/report`);
  eq(rep.data.report_text.split("\n").slice(0, 3), ["G001 | NO_REPLY | 0", "G002 | NO_REPLY | 0", "G003 | DECLINED | 0"], "lines");
}, { demo: true });
add("H28", "CRITICAL", "Ambiguity: one clarification, unresolved → DECLINED (UNRESOLVED_AFTER_CLARIFICATION)", async () => {
  const e = id("AMB");
  cleanup.push(e);
  await upload(await workbook({ event: ev(e), guests: gs(1) }));
  await start(e);
  const a = await replyTo(e, "G001", "Maybe, let me check.");
  eq(a.data.guest.reply_status, "AMBIGUOUS", "first");
  const cl = (await emails(e)).filter((m) => m.email_type === "CLARIFICATION");
  eq([cl.length, cl[0]?.subject], [1, `[${e}] Please clarify your RSVP`], "clarification");
  const b = await replyTo(e, "G001", "Not sure yet, will let you know.");
  eq(b.data.guest.reply_status, "UNRESOLVED", "second");
  eq((await emails(e)).filter((m) => m.email_type === "CLARIFICATION").length, 1, "still one clarification");
  const f = await finalize(e);
  eq(f.data.report_text.split("\n")[0], "G001 | DECLINED | 0", "line");
  eq(f.data.report.guests[0].internal_reason, "UNRESOLVED_AFTER_CLARIFICATION", "internal reason");
});
add("H29", "CRITICAL", "Opt-out: no further email of any kind", async () => {
  const e = id("OPT");
  cleanup.push(e);
  await upload(await workbook({ event: ev(e, { venue_capacity: 0 }), guests: gs(1) }));
  await start(e);
  const r = await replyTo(e, "G001", "Please don't contact me again.");
  eq([r.data.decision, r.data.guest.do_not_contact], ["UNSUBSCRIBE", true], "opt-out");
  await finalize(e);
  eq((await emails(e)).filter((m) => m.recipient === "guest1@example.com" && m.email_type !== "INVITATION").length, 0, "no further email");
});
add("H30", "CRITICAL", "Every email in every harness event went to a guest or the host (no caterer)", async () => {
  for (const e of cleanup) {
    const out = await emails(e);
    for (const m of out.filter((x) => x.delivery_status === "SENT")) truthy(/^guest\d+@example\.com$|^neha\.joshi@example\.com$|^host@example\.com$/.test(m.recipient), `${e}: unexpected recipient ${m.recipient}`);
  }
});
add("H31", "LOW", "CSV export has the documented header", async (ctx) => {
  truthy(ctx.neha, "depends on H17");
  const r = await http("GET", `/api/v1/events/${ctx.neha}/report?format=csv`);
  eq(r.text.split("\n")[0], "guest_id,name,vip,status,allocated_seats,party_size,internal_reason,do_not_contact", "csv header");
});
add("H32", "LOW", "Metrics endpoint exposes measured counters", async () => {
  const r = await http("GET", "/api/v1/metrics");
  for (const k of ["invitations_sent", "replies_received", "reminders_sent", "ai_calls", "ai_failures", "scheduler_failures"]) eq(typeof r.data?.metrics?.[k], "number", k);
});

// Interpretation evaluation: tracked separately against a human-reviewed dataset.
add("I01", "LOW", "Interpretation dataset (human-reviewed) — mismatches tracked separately", async (ctx) => {
  const ds = JSON.parse(readFileSync(join(HERE, "..", "tests", "fixtures", "rsvp-eval-cases.json"), "utf8")).cases;
  const e = id("NLP");
  cleanup.push(e);
  await upload(await workbook({ event: ev(e), guests: gs(ds.length) }));
  await start(e);
  const mism = [];
  for (let i = 0; i < ds.length; i++) {
    const c = ds[i];
    const r = await replyTo(e, gs(ds.length)[i].guest_id, c.text);
    const d = r.data?.decision ?? r.data?.error?.code;
    const plus = r.data?.guest?.plus_one_count;
    if (d !== c.decision) mism.push(`${c.id}: decision ${d} != ${c.decision}`);
    else if (c.plus_one_count !== undefined && plus !== c.plus_one_count) mism.push(`${c.id}: plus_one_count ${plus} != ${c.plus_one_count}`);
    else if (c.dietary && JSON.stringify(r.data.guest.attendees.map((a) => a.dietary)) !== JSON.stringify(c.dietary)) mism.push(`${c.id}: dietary mismatch`);
  }
  ctx.interpretation = { total: ds.length, mismatches: mism };
  if (mism.length) throw new Fail(`${mism.length}/${ds.length} interpretation mismatches: ${mism.join("; ")}`);
}, { category: "interpretation" });

// ---------------------------------------------------------------- runner
async function main() {
  const health = await http("GET", "/api/v1/health").catch((e) => ({ status: 0, data: null, error: e }));
  if (health.status !== 200) {
    console.error(`Cannot reach ${BASE} (HTTP ${health.status}). Is the app running?`);
    process.exit(2);
  }
  const demo = !!health.data?.demo_tools;
  const ctx = {};
  const results = [];
  for (const c of cases) {
    const t0 = Date.now();
    let status = "PASS";
    let detail = "";
    if (c.demo && !demo) {
      status = "NOT_RUN";
      detail = "demo tools disabled on target (live mode)";
    } else {
      try {
        await c.fn(ctx, health.data);
      } catch (e) {
        status = "FAIL";
        detail = e instanceof Fail ? e.message : `ERROR ${e?.message ?? e}`;
      }
    }
    results.push({ id: c.id, severity: c.severity, category: c.category ?? "contract", title: c.title, status, detail, ms: Date.now() - t0 });
    if (!QUIET) console.log(`${status.padEnd(7)} [${c.severity}] ${c.id} ${c.title}${detail ? `\n         ↳ ${detail}` : ""}`);
  }
  if (demo) for (const e of cleanup) await http("POST", `/api/v1/demo/events/${e}/reset`).catch(() => null);

  const tally = (f) => results.filter(f).length;
  const summary = {
    base_url: BASE,
    run_id: RUN,
    mutated: MUTATE,
    at: new Date().toISOString(),
    environment: { email_mode: health.data.email_mode, ai_provider: health.data.ai_provider, database: health.data.database },
    total: results.length,
    passed: tally((r) => r.status === "PASS"),
    failed: tally((r) => r.status === "FAIL"),
    not_run: tally((r) => r.status === "NOT_RUN"),
    critical_failed: tally((r) => r.status === "FAIL" && r.severity === "CRITICAL"),
    high_failed: tally((r) => r.status === "FAIL" && r.severity === "HIGH"),
    interpretation: ctx.interpretation ?? null,
    release_blocked: results.some((r) => r.status === "FAIL" && (r.severity === "CRITICAL" || r.severity === "HIGH")),
  };
  mkdirSync(OUT, { recursive: true });
  const stamp = `${summary.at.replace(/[:.]/g, "-")}${MUTATE ? "-mutated" : ""}`;
  writeFileSync(join(OUT, `harness-${stamp}.json`), JSON.stringify({ summary, results }, null, 2));
  const md = [
    `# Harness report — ${summary.at}`,
    `Target: ${BASE} · email ${summary.environment.email_mode} · AI ${summary.environment.ai_provider} · DB ${summary.environment.database}${MUTATE ? " · **MUTATED EXPECTATION**" : ""}`,
    ``,
    `**${summary.passed}/${summary.total} passed**, ${summary.failed} failed (${summary.critical_failed} critical, ${summary.high_failed} high), ${summary.not_run} not run. Release blocked: ${summary.release_blocked ? "YES" : "no"}.`,
    ``,
    `| Case | Severity | Status | Title | Detail |`,
    `|---|---|---|---|---|`,
    ...results.map((r) => `| ${r.id} | ${r.severity} | ${r.status} | ${r.title} | ${r.detail.replace(/\|/g, "\\|")} |`),
  ].join("\n");
  writeFileSync(join(OUT, `harness-${stamp}.md`), md);
  writeFileSync(join(OUT, MUTATE ? "latest-mutated.json" : "latest.json"), JSON.stringify({ summary, results }, null, 2));
  console.log(`\n${summary.passed}/${summary.total} passed · ${summary.failed} failed (critical ${summary.critical_failed}, high ${summary.high_failed}) · ${summary.not_run} not run`);
  process.exit(summary.release_blocked ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
