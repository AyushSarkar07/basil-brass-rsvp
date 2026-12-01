"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useCallback, useEffect, useState } from "react";
import { api, ErrorBox, fmtTime, Section, Stat, Status, type ApiError } from "@/components/ui";
import { REPLY_PRESETS } from "@/lib/demo";
import { SeatingPlan, type SeatingParty } from "@/components/SeatingPlan";

type EventInfo = {
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
  event_status: string;
  started_at: string | null;
  closes_at: string | null;
  closed_at: string | null;
  total_invited: number;
  final_headcount: number | null;
  simulated_offset_minutes: number;
  effective_now: string;
  minutes_until_close: number | null;
  minutes_elapsed: number | null;
};
type Counts = Record<string, number>;
type Job = { job_type: string; round: number | null; scheduled_at: string; minutes_from_start: number | null; status: string; executed_at: string | null; attempts: number; last_error: string | null };
type StatusRes = { event: EventInfo; counts: Counts; capacity: { seats_allocated: number; remaining_seats: number; would_waitlist: string[]; capacity: number; seating?: SeatingParty[] }; jobs: Job[] };
type Guest = {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
  reply_status: string;
  final_status: string | null;
  plus_one_count: number | null;
  party_size: number | null;
  attendees: { attendee_type: string; relation: string | null; dietary: string }[];
  reply_timestamp: string | null;
  reminder_count: number;
  clarification_sent: boolean;
  do_not_contact: boolean;
  needs_review: boolean;
  allocated_seats: number;
  internal_reason: string | null;
};
type Email = { id: string; email_type: string; guest_id: string | null; recipient: string; reply_to: string | null; subject: string; body: string; delivery_status: string; attempts: number; error_code: string | null; created_at: string; sent_at: string | null };
type Inbound = { id: string; guest_code: string; raw_reply: string | null; decision: string | null; processing_status: string; error_code: string | null; source: string; received_at: string; parsed_result: Record<string, unknown> | null };
type Report = {
  report_text: string;
  report: {
    total_headcount: number;
    dietary: { lines: { label: string; count: number }[] };
    summary: Record<string, number>;
    vip_escalations: { guest_id: string; name: string }[];
    waitlist: { guest_id: string; name: string; party_size: number }[];
    guests: { guest_id: string; name: string; status: string; allocated_seats: number; internal_reason: string | null }[];
  };
};

const TABS = ["Overview", "Guests", "Email activity", "Final report", "Demo tools"] as const;
type Tab = (typeof TABS)[number];

export default function EventPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = use(params);
  const code = decodeURIComponent(eventId);
  const enc = encodeURIComponent(code);
  const [tab, setTab] = useState<Tab>("Overview");
  const [status, setStatus] = useState<StatusRes | null>(null);
  const [guests, setGuests] = useState<Guest[]>([]);
  const [emails, setEmails] = useState<{ outbound: Email[]; inbound: Inbound[] }>({ outbound: [], inbound: [] });
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [demoEnabled, setDemoEnabled] = useState(false);

  const load = useCallback(async () => {
    const [s, g, e] = await Promise.all([
      api<StatusRes>(`/api/v1/events/${enc}`),
      api<{ guests: Guest[] }>(`/api/v1/events/${enc}/guests`),
      api<{ outbound: Email[]; inbound: Inbound[] }>(`/api/v1/events/${enc}/emails`),
    ]);
    if (!s.ok) {
      setError(s.error ?? null);
      return;
    }
    setError(null);
    setStatus(s);
    if (g.ok) setGuests(g.guests);
    if (e.ok) setEmails({ outbound: e.outbound, inbound: e.inbound });
    if (s.event.event_status === "CLOSED") {
      const r = await api<Report>(`/api/v1/events/${enc}/report`);
      if (r.ok) setReport(r);
    } else setReport(null);
  }, [enc]);

  useEffect(() => {
    api<{ demo_tools: boolean }>("/api/v1/health").then((h) => setDemoEnabled(!!h.ok && !!h.demo_tools));
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch + polling of server state
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  if (!status)
    return error ? (
      <div className="space-y-4">
        <ErrorBox error={error} />
        <Link className="btn btn-ghost" href="/">Back to events</Link>
      </div>
    ) : (
      <div className="text-sm text-muted">Loading event…</div>
    );

  const ev = status.event;
  const c = status.counts;
  const tabs = TABS.filter((t) => t !== "Demo tools" || demoEnabled);

  return (
    <div className="space-y-6">
      <div className="rise flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">{ev.event_id}</div>
          <h1 className="font-display text-4xl text-ink">{ev.event_name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-3 text-sm text-muted">
            <Status value={ev.event_status} />
            <span>Host {ev.host_email}</span>
            <span>Capacity {ev.venue_capacity}</span>
            <span>Reminders every {ev.reminder_gap_minutes} min · window {ev.rsvp_window_minutes} min</span>
          </div>
        </div>
        <Countdown ev={ev} />
      </div>
      <ErrorBox error={error} />

      <div role="tablist" className="flex flex-wrap gap-1 border-b border-line">
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold transition-colors ${tab === t ? "border-brass-500 text-forest-800" : "border-transparent text-muted hover:text-forest-700"}`}
          >
            {t}
            {t === "Demo tools" ? <span className="ml-2 pill border-brass-400 text-brass-600">DEMO</span> : null}
          </button>
        ))}
      </div>

      {tab === "Overview" && <Overview status={status} guests={guests} />}
      {tab === "Guests" && <Guests guests={guests} />}
      {tab === "Email activity" && <Emails outbound={emails.outbound} inbound={emails.inbound} />}
      {tab === "Final report" && <ReportView report={report} code={code} ev={ev} onFinalized={load} />}
      {tab === "Demo tools" && demoEnabled && <Demo ev={ev} guests={guests} enc={enc} onChange={load} />}

      {ev.event_status === "DRAFT" ? (
        <div className="card flex flex-wrap items-center justify-between gap-3 p-5">
          <div className="text-sm text-muted">This event is validated but not started. No guest has been emailed.</div>
          <StartButton enc={enc} onDone={load} total={c.invited} />
        </div>
      ) : null}
    </div>
  );
}

function Countdown({ ev }: { ev: EventInfo }) {
  if (ev.event_status === "DRAFT") return null;
  if (ev.event_status === "CLOSED")
    return (
      <div className="card px-4 py-3 text-right">
        <div className="eyebrow">Final headcount</div>
        <div className="font-display text-3xl text-ink tabular">{ev.final_headcount}</div>
      </div>
    );
  const m = ev.minutes_until_close ?? 0;
  return (
    <div className="card px-4 py-3 text-right">
      <div className="eyebrow">RSVP window closes in</div>
      <div className="font-display text-3xl text-ink tabular">
        {Math.floor(m)}m {Math.floor((m % 1) * 60)}s
      </div>
      <div className="text-xs text-muted">
        {ev.simulated_offset_minutes ? `Simulated clock +${ev.simulated_offset_minutes} min · ` : ""}T+{Math.floor(ev.minutes_elapsed ?? 0)} min
      </div>
    </div>
  );
}

function StartButton({ enc, onDone, total }: { enc: string; onDone: () => void; total: number }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  return (
    <div className="space-y-2">
      <button
        className="btn btn-primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await api(`/api/v1/events/${enc}/start`, { method: "POST" });
          setBusy(false);
          if (!r.ok) setErr(r.error ?? null);
          onDone();
        }}
      >
        {busy ? "Starting…" : `Start event & send ${total} invitations`}
      </button>
      <ErrorBox error={err} />
    </div>
  );
}

function Overview({ status, guests }: { status: StatusRes; guests: Guest[] }) {
  const c = status.counts;
  const ev = status.event;
  const closed = ev.event_status === "CLOSED";
  const seats = closed ? ev.final_headcount ?? 0 : status.capacity.seats_allocated;
  const pct = ev.venue_capacity ? Math.min(100, (seats / ev.venue_capacity) * 100) : 0;
  const vipsWaiting = guests.filter((g) => g.vip && ["PENDING", "AMBIGUOUS", "UNRESOLVED"].includes(g.reply_status));
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
        <Stat label="Invited" value={c.invited} sub={`${c.invitations_sent} invitations sent`} />
        <Stat label="Attending" value={c.attending} sub={`${c.attending_seats_requested} seats requested`} />
        <Stat label="Declined" value={c.declined} sub={c.opted_out ? `${c.opted_out} opted out` : undefined} />
        <Stat label="Pending" value={c.pending} sub={c.needs_review ? `${c.needs_review} need review` : undefined} />
        <Stat label="Unclear" value={c.ambiguous + c.unresolved} sub={`${c.clarifications_sent} clarifications`} tone={c.ambiguous + c.unresolved ? "brass" : undefined} />
        <Stat label="Waitlisted" value={closed ? c.waitlisted : status.capacity.would_waitlist.length} sub={closed ? undefined : "projected"} />
        <Stat label="VIPs awaiting" value={c.vips_awaiting} tone={c.vips_awaiting ? "danger" : undefined} sub={closed ? `${c.escalations_sent} escalated` : undefined} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
        <Section eyebrow="Venue" title="Capacity usage">
          <div className="flex items-end justify-between text-sm">
            <span className="font-display text-4xl text-ink tabular">{seats}<span className="text-xl text-muted"> / {ev.venue_capacity}</span></span>
            <span className="text-muted">{closed ? "seats allocated" : "seats if closed now"} · {ev.venue_capacity - seats} remaining</span>
          </div>
          {status.capacity.seating && ev.venue_capacity > 0 && ev.venue_capacity <= 300 ? (
            <div className="mt-4">
              <SeatingPlan capacity={ev.venue_capacity} seating={status.capacity.seating} guests={guests} closed={closed} />
            </div>
          ) : (
            <div className="mt-3 h-3 rounded-full bg-ivory-200">
              <div className="h-3 rounded-full bg-forest-700 transition-all duration-500" style={{ width: `${pct}%` }} />
            </div>
          )}
          <p className="mt-3 text-xs text-muted">
            Parties are indivisible. Attending VIPs are seated first, then other guests in the order they confirmed; spreadsheet order breaks ties.
            {status.capacity.would_waitlist.length && !closed ? ` Projected waitlist: ${status.capacity.would_waitlist.join(", ")}.` : ""}
          </p>
          {vipsWaiting.length ? (
            <div className="mt-4 rounded-xl border border-[#e6cbc3] bg-[#f8ece8] p-3 text-sm">
              <div className="font-semibold text-danger">VIPs without a clear response</div>
              <div className="mt-1 text-ink">{vipsWaiting.map((g) => `${g.guest_id} ${g.name}`).join(" · ")}</div>
              <div className="mt-1 text-xs text-muted">If still unclear when the window closes, each is escalated to the host and not counted.</div>
            </div>
          ) : null}
        </Section>

        <Section eyebrow="Scheduler" title="Timeline">
          <ol className="space-y-2 text-sm">
            {status.jobs.length === 0 ? <li className="text-muted">Jobs are scheduled when the event starts.</li> : null}
            {status.jobs.map((j, i) => (
              <li key={i} className="flex items-center justify-between gap-3 border-b border-line pb-2 last:border-0">
                <div>
                  <div className="font-semibold text-forest-800">
                    {j.job_type === "SEND_INVITATIONS" ? "Invitations" : j.job_type === "REMINDER_ROUND" ? `Reminder ${j.round}` : "Close window & finalise"}
                  </div>
                  <div className="text-xs text-muted">T+{j.minutes_from_start} min · {fmtTime(j.scheduled_at)}{j.last_error ? ` · ${j.last_error}` : ""}</div>
                </div>
                <Status value={j.status} />
              </li>
            ))}
          </ol>
          <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs text-muted">
            <div className="card py-2"><div className="font-display text-xl text-ink">{c.reminders_sent}</div>reminders</div>
            <div className="card py-2"><div className="font-display text-xl text-ink">{c.clarifications_sent}</div>clarifications</div>
            <div className="card py-2"><div className="font-display text-xl text-ink">{c.email_failures}</div>send failures</div>
          </div>
        </Section>
      </div>
    </div>
  );
}

function Guests({ guests }: { guests: Guest[] }) {
  return (
    <div className="card overflow-x-auto">
      <table className="w-full min-w-[980px] text-sm">
        <thead className="border-b border-line text-left text-xs uppercase tracking-wider text-muted">
          <tr>
            {["Guest", "VIP", "Reply status", "Final", "Party", "Dietary (per attendee)", "Replied", "Reminders", "Contact"].map((h) => (
              <th key={h} className="px-3 py-3 font-semibold">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {guests.map((g) => (
            <tr key={g.guest_id} className="border-b border-line align-top last:border-0">
              <td className="px-3 py-3">
                <div className="font-semibold text-forest-800">{g.name}</div>
                <div className="font-mono text-xs text-muted">{g.guest_id} · {g.email}</div>
              </td>
              <td className="px-3 py-3">{g.vip ? <span className="pill border-brass-400 text-brass-600">VIP</span> : "—"}</td>
              <td className="px-3 py-3">
                <Status value={g.reply_status} />
                {g.clarification_sent ? <div className="mt-1 text-[0.7rem] text-muted">clarification sent</div> : null}
                {g.needs_review ? <div className="mt-1 text-[0.7rem] text-danger">reply needs review</div> : null}
              </td>
              <td className="px-3 py-3">
                <Status value={g.final_status} />
                {g.final_status ? <div className="mt-1 text-[0.7rem] text-muted">{g.allocated_seats} seat(s){g.internal_reason ? ` · ${g.internal_reason}` : ""}</div> : null}
              </td>
              <td className="px-3 py-3 tabular">{g.party_size ?? "—"}{g.plus_one_count ? <span className="text-xs text-muted"> (+{g.plus_one_count})</span> : null}</td>
              <td className="px-3 py-3 text-xs">
                {g.attendees.length ? g.attendees.map((a, i) => (
                  <div key={i}><span className="text-muted">{a.attendee_type === "guest" ? "Guest" : a.relation ? `Plus-one (${a.relation})` : "Plus-one"}:</span> {a.dietary}</div>
                )) : <span className="text-muted">—</span>}
              </td>
              <td className="px-3 py-3 text-xs text-muted">{fmtTime(g.reply_timestamp)}</td>
              <td className="px-3 py-3 tabular">{g.reminder_count}</td>
              <td className="px-3 py-3">{g.do_not_contact ? <span className="pill border-[#e6cbc3] bg-[#f3e6e2] text-danger">DO NOT CONTACT</span> : <span className="text-xs text-muted">ok</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Emails({ outbound, inbound }: { outbound: Email[]; inbound: Inbound[] }) {
  const [filter, setFilter] = useState("ALL");
  const [open, setOpen] = useState<string | null>(null);
  type Item = { kind: "out"; at: string; e: Email } | { kind: "in"; at: string; r: Inbound };
  const items: Item[] = [
    ...outbound.map((e) => ({ kind: "out" as const, at: e.created_at, e })),
    ...inbound.map((r) => ({ kind: "in" as const, at: r.received_at, r })),
  ]
    .filter((i) => filter === "ALL" || (filter === "INBOUND" ? i.kind === "in" : i.kind === "out" && i.e.email_type === filter))
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  const types = ["ALL", "INVITATION", "REMINDER", "CLARIFICATION", "CONFIRMATION", "WAITLIST", "VIP_ESCALATION", "FINAL_REPORT", "INBOUND"];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {types.map((t) => (
          <button key={t} onClick={() => setFilter(t)} className={`pill border px-3 py-1 ${filter === t ? "border-forest-800 bg-forest-800 text-ivory-50" : "border-line bg-ivory-50 text-muted hover:border-brass-400"}`}>
            {t.replace(/_/g, " ")} {t === "ALL" ? "" : `(${t === "INBOUND" ? inbound.length : outbound.filter((e) => e.email_type === t).length})`}
          </button>
        ))}
      </div>
      <div className="card divide-y divide-line">
        {items.length === 0 ? <div className="p-5 text-sm text-muted">No messages yet.</div> : null}
        {items.map((i) =>
          i.kind === "out" ? (
            <div key={i.e.id} className="p-4">
              <button className="flex w-full flex-wrap items-center justify-between gap-2 text-left" onClick={() => setOpen(open === i.e.id ? null : i.e.id)}>
                <div className="min-w-0">
                  <div className="text-xs text-muted">↗ OUTBOUND · {i.e.email_type.replace(/_/g, " ")} · to {i.e.recipient}{i.e.guest_id ? ` (${i.e.guest_id})` : ""}</div>
                  <div className="truncate font-semibold text-forest-800">{i.e.subject}</div>
                </div>
                <div className="flex items-center gap-2 text-xs text-muted">{fmtTime(i.at)} <Status value={i.e.delivery_status} /></div>
              </button>
              {open === i.e.id ? (
                <div className="mt-3 space-y-1">
                  {i.e.reply_to ? <div className="text-xs text-muted">Reply-To: {i.e.reply_to}</div> : null}
                  {i.e.error_code ? <div className="text-xs text-danger">{i.e.error_code} · attempts {i.e.attempts}</div> : null}
                  <pre className="whitespace-pre-wrap rounded-lg bg-ivory-100 p-3 font-mono text-xs text-ink">{i.e.body}</pre>
                </div>
              ) : null}
            </div>
          ) : (
            <div key={i.r.id} className="bg-ivory-100/50 p-4">
              <button className="flex w-full flex-wrap items-center justify-between gap-2 text-left" onClick={() => setOpen(open === i.r.id ? null : i.r.id)}>
                <div className="min-w-0">
                  <div className="text-xs text-muted">↙ INBOUND · from guest {i.r.guest_code} · via {i.r.source}</div>
                  <div className="truncate text-ink">“{i.r.raw_reply ?? "(purged)"}”</div>
                </div>
                <div className="flex items-center gap-2 text-xs text-muted">{fmtTime(i.at)} {i.r.decision ? <span className="pill border-line bg-ivory-50 text-forest-800">{i.r.decision}</span> : null} <Status value={i.r.processing_status} /></div>
              </button>
              {open === i.r.id ? <pre className="mt-3 whitespace-pre-wrap rounded-lg bg-ivory-50 p-3 font-mono text-xs">{JSON.stringify(i.r.parsed_result ?? { error: i.r.error_code }, null, 2)}</pre> : null}
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function ReportView({ report, code, ev, onFinalized }: { report: Report | null; code: string; ev: EventInfo; onFinalized: () => void }) {
  const enc = encodeURIComponent(code);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  if (!report)
    return (
      <Section eyebrow="Final report" title="Not generated yet">
        <p className="text-sm text-muted">The report is generated automatically when the RSVP window closes and is emailed to {ev.host_email}. You can also close the window now.</p>
        {ev.event_status === "ACTIVE" ? (
          <button
            className="btn btn-primary mt-4"
            disabled={busy}
            onClick={async () => {
              if (!confirm("Close the RSVP window now and send the final report to the host?")) return;
              setBusy(true);
              const r = await api(`/api/v1/events/${enc}/finalize`, { method: "POST" });
              setBusy(false);
              if (!r.ok) setErr(r.error ?? null);
              onFinalized();
            }}
          >
            {busy ? "Finalising…" : "Close window & finalise now"}
          </button>
        ) : null}
        <div className="mt-3"><ErrorBox error={err} /></div>
      </Section>
    );
  const r = report.report;
  return (
    <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
      <Section
        eyebrow="Sent to host"
        title={`[${code}] Final headcount`}
        actions={
          <div className="flex gap-2">
            <a className="btn btn-ghost" href={`/api/v1/events/${enc}/report?format=text`} target="_blank" rel="noreferrer">Text</a>
            <a className="btn btn-ghost" href={`/api/v1/events/${enc}/report?format=csv`}>CSV</a>
          </div>
        }
      >
        <pre className="overflow-x-auto whitespace-pre rounded-xl bg-forest-950 p-5 font-mono text-[0.8rem] leading-relaxed text-ivory-100">{report.report_text}</pre>
      </Section>
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3">
          <Stat label="Total headcount" value={r.total_headcount} sub={`of ${r.summary.venue_capacity} seats`} />
          <Stat label="Remaining seats" value={r.summary.remaining_seats} />
        </div>
        <Section eyebrow="Catering" title="Dietary summary">
          <ul className="divide-y divide-line text-sm">
            {r.dietary.lines.map((l) => (
              <li key={l.label} className="flex justify-between py-1.5"><span>{l.label}</span><span className="font-semibold tabular">{l.count}</span></li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted">Counted per attendee, confirmed and seated only. Sums to the headcount.</p>
        </Section>
        <Section eyebrow="Human decision" title="VIP escalations">
          {r.vip_escalations.length ? (
            <ul className="space-y-1 text-sm">{r.vip_escalations.map((v) => <li key={v.guest_id}><span className="font-mono text-xs">{v.guest_id}</span> {v.name} — escalated, not counted</li>)}</ul>
          ) : <p className="text-sm text-muted">None.</p>}
        </Section>
        <Section eyebrow="Capacity" title="Waitlist">
          {r.waitlist.length ? (
            <ul className="space-y-1 text-sm">{r.waitlist.map((v) => <li key={v.guest_id}><span className="font-mono text-xs">{v.guest_id}</span> {v.name} — party of {v.party_size}</li>)}</ul>
          ) : <p className="text-sm text-muted">Nobody was waitlisted.</p>}
        </Section>
        <Section eyebrow="Status" title="No reply / unresolved">
          <ul className="space-y-1 text-sm">
            {r.guests.filter((g) => g.status === "NO_REPLY" || (g.status === "DECLINED" && g.internal_reason && g.internal_reason !== "EXPLICIT_DECLINE")).map((g) => (
              <li key={g.guest_id}><span className="font-mono text-xs">{g.guest_id}</span> {g.name} — {g.status} <span className="text-xs text-muted">({g.internal_reason})</span></li>
            ))}
          </ul>
        </Section>
      </div>
    </div>
  );
}

function Demo({ ev, guests, enc, onChange }: { ev: EventInfo; guests: Guest[]; enc: string; onChange: () => void }) {
  const router = useRouter();
  const [guestId, setGuestId] = useState(guests[0]?.guest_id ?? "");
  const [text, setText] = useState(REPLY_PRESETS[0].text);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [err, setErr] = useState<ApiError | null>(null);
  const active = ev.event_status === "ACTIVE";
  const selected = guestId || guests[0]?.guest_id || "";

  async function call(path: string, body: unknown, label: string) {
    setBusy(true);
    setErr(null);
    const r = await api<Record<string, unknown>>(`/api/v1/demo/events/${enc}/${path}`, { method: "POST", body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) setErr(r.error ?? null);
    else {
      const sched = r.scheduler as { jobs_run?: { job_type: string; status: string }[] } | undefined;
      const extra = r.decision ? ` → ${r.decision}` : sched?.jobs_run?.length ? ` → ran ${sched.jobs_run.map((j) => `${j.job_type}:${j.status}`).join(", ")}` : "";
      setLog((l) => [`${new Date().toLocaleTimeString()} ${label}${extra}`, ...l].slice(0, 12));
    }
    onChange();
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-brass-400 bg-[#f7efdf] px-4 py-3 text-sm text-brass-600">
        Demo tools — available only in mock mode. Replies are simulated inbound emails; time advance moves this event&apos;s simulated clock only.
      </div>
      <ErrorBox error={err} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Section eyebrow="Inbound" title="Simulate a guest reply">
          <label className="block text-xs font-semibold text-muted">Guest</label>
          <select className="mt-1 w-full rounded-lg border border-line bg-ivory-50 px-3 py-2 text-sm" value={selected} onChange={(e) => setGuestId(e.target.value)}>
            {guests.map((g) => (
              <option key={g.guest_id} value={g.guest_id}>
                {g.guest_id} — {g.name}{g.vip ? " (VIP)" : ""} · {g.reply_status}{g.do_not_contact ? " · opted out" : ""}
              </option>
            ))}
          </select>
          <label className="mt-3 block text-xs font-semibold text-muted">Reply text</label>
          <textarea className="mt-1 h-28 w-full rounded-lg border border-line bg-ivory-50 px-3 py-2 text-sm" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {REPLY_PRESETS.map((p) => (
              <button key={p.label} className="pill border-line bg-ivory-50 px-2.5 py-1 text-muted hover:border-brass-400" onClick={() => setText(p.text)}>{p.label}</button>
            ))}
          </div>
          <button className="btn btn-primary mt-4" disabled={busy || !active || !text.trim() || !selected} onClick={() => call("reply", { guest_id: selected, text }, `Reply from ${selected}`)}>
            Send simulated reply
          </button>
          {!active ? <p className="mt-2 text-xs text-muted">The event must be ACTIVE to accept replies.</p> : null}
        </Section>
        <Section eyebrow="Time" title="Advance the clock">
          <p className="text-sm text-muted">
            T+{Math.floor(ev.minutes_elapsed ?? 0)} of {ev.rsvp_window_minutes} min. Reminders fire at T+{ev.reminder_gap_minutes}
            {2 * ev.reminder_gap_minutes < ev.rsvp_window_minutes ? ` and T+${2 * ev.reminder_gap_minutes}` : ""}; the window closes at T+{ev.rsvp_window_minutes}.
            A VIP who never replies is escalated at close.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {[5, ev.reminder_gap_minutes].filter((v, i, a) => a.indexOf(v) === i).map((m) => (
              <button key={m} className="btn btn-ghost" disabled={busy || !active} onClick={() => call("advance", { minutes: m }, `Advanced ${m} min`)}>+{m} min</button>
            ))}
            <button className="btn btn-ghost" disabled={busy || !active} onClick={() => call("advance", { minutes: 1 }, "Ran due jobs (+1 min)")}>Run due jobs (+1 min)</button>
            <button className="btn btn-brass" disabled={busy || !active} onClick={() => call("close", {}, "Closed RSVP window")}>Close window & run allocation</button>
          </div>
          <div className="mt-5">
            <div className="eyebrow">Activity</div>
            <ul className="mt-2 space-y-1 font-mono text-xs text-muted">{log.length ? log.map((l, i) => <li key={i}>{l}</li>) : <li>Nothing yet.</li>}</ul>
          </div>
          {ev.event_status === "CLOSED" ? (
            <button
              className="btn btn-ghost mt-4"
              disabled={busy}
              onClick={async () => {
                if (!confirm(`Delete demo event ${ev.event_id} and all its records?`)) return;
                const r = await api(`/api/v1/demo/events/${enc}/reset`, { method: "POST" });
                if (r.ok) router.push("/");
                else setErr(r.error ?? null);
              }}
            >
              Delete this demo event
            </button>
          ) : null}
        </Section>
      </div>
    </div>
  );
}
