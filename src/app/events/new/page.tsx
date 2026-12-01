"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { api, ErrorBox, Section, type ApiError } from "@/components/ui";

type UploadOk = {
  event: { event_id: string; event_name: string; venue_capacity: number; total_guests: number; host_email: string; reminder_gap_minutes: number; rsvp_window_minutes: number; event_status: string | null };
  guests: { guest_id: string; name: string; email: string; vip: boolean }[];
  warnings: string[];
  message: string;
};

export default function NewEvent() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<(ApiError & { host_notified?: boolean }) | null>(null);
  const [result, setResult] = useState<UploadOk | null>(null);
  const [replace, setReplace] = useState(false);

  async function upload(f: File) {
    setFile(f);
    setBusy(true);
    setError(null);
    setResult(null);
    const fd = new FormData();
    fd.append("file", f);
    if (replace) fd.append("replace", "true");
    const r = await api<UploadOk & { host_notified?: boolean }>("/api/v1/events/upload", { method: "POST", body: fd });
    setBusy(false);
    if (r.ok) setResult(r);
    else setError({ ...(r.error ?? { code: "INTERNAL_ERROR", message: "Upload failed" }), host_notified: r.host_notified });
  }

  async function start() {
    if (!result) return;
    setBusy(true);
    const r = await api(`/api/v1/events/${encodeURIComponent(result.event.event_id)}/start`, { method: "POST" });
    setBusy(false);
    if (r.ok) router.push(`/events/${encodeURIComponent(result.event.event_id)}`);
    else setError(r.error ?? null);
  }

  const ev = result?.event;
  return (
    <div className="space-y-6">
      <div className="rise">
        <div className="eyebrow">New event</div>
        <h1 className="font-display text-4xl font-semibold text-forest-800">Upload the guest workbook</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          The workbook needs a <b>Guests</b> sheet (guest_id, name, email, vip) and an <b>Event</b> sheet with exactly one row
          (event_id, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes). Nothing is emailed until you press Start.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div
          role="button"
          tabIndex={0}
          aria-label="Upload Excel workbook"
          onClick={() => input.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            const f = e.dataTransfer.files?.[0];
            if (f) upload(f);
          }}
          className={`rise flex min-h-52 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${drag ? "border-brass-500 bg-ivory-50" : "border-ivory-300 bg-ivory-50/60 hover:border-brass-400"}`}
        >
          <input ref={input} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          <div className="font-display text-2xl text-forest-800">{busy ? "Validating…" : "Drop the .xlsx here"}</div>
          <div className="mt-1 text-sm text-muted">{file ? file.name : "or click to choose a file"}</div>
        </div>
        <div className="card space-y-3 p-5 text-sm">
          <div className="eyebrow">Templates</div>
          <a className="btn btn-ghost w-full justify-center" href="/api/v1/template">Sample workbook (EV-01)</a>
          <a className="btn btn-ghost w-full justify-center" href="/api/v1/demo/workbook">Demo workbook (10 guests, 3 VIPs)</a>
          <label className="flex items-start gap-2 pt-2 text-xs text-muted">
            <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} className="mt-0.5" />
            Replace an existing event with the same event_id (mock mode only — for re-running demos).
          </label>
        </div>
      </div>

      {error ? (
        <div className="space-y-2">
          <ErrorBox error={error} />
          <p className="text-xs text-muted">
            No guest has been emailed and no event was created.{error.host_notified ? " The host has been notified of the problem." : ""}
          </p>
        </div>
      ) : null}

      {result && ev ? (
        <div className="rise space-y-6">
          <Section
            eyebrow="Validated"
            title={ev.event_name}
            actions={
              <button className="btn btn-primary" onClick={start} disabled={busy}>
                {busy ? "Starting…" : `Start event & send ${ev.total_guests} invitation${ev.total_guests === 1 ? "" : "s"}`}
              </button>
            }
          >
            <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-3 lg:grid-cols-6">
              {[
                ["Event ID", ev.event_id],
                ["Capacity", ev.venue_capacity],
                ["Guests", ev.total_guests],
                ["Host", ev.host_email],
                ["Reminder gap", `${ev.reminder_gap_minutes} min`],
                ["RSVP window", `${ev.rsvp_window_minutes} min`],
              ].map(([k, v]) => (
                <div key={String(k)}>
                  <dt className="eyebrow">{k}</dt>
                  <dd className="mt-1 break-all font-semibold text-forest-800">{v}</dd>
                </div>
              ))}
            </dl>
            {result.warnings.length ? <ul className="mt-4 list-disc pl-5 text-xs text-warn">{result.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}
          </Section>
          <Section eyebrow="Preview" title="Guests">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <thead className="text-left text-xs uppercase tracking-wider text-muted">
                  <tr><th className="py-2 pr-4">Guest ID</th><th className="py-2 pr-4">Name</th><th className="py-2 pr-4">Email</th><th className="py-2">VIP</th></tr>
                </thead>
                <tbody>
                  {result.guests.map((g) => (
                    <tr key={g.guest_id} className="border-t border-line">
                      <td className="py-2 pr-4 font-mono text-xs">{g.guest_id}</td>
                      <td className="py-2 pr-4">{g.name}</td>
                      <td className="py-2 pr-4 text-muted">{g.email}</td>
                      <td className="py-2">{g.vip ? <span className="pill border-brass-400 text-brass-600">VIP</span> : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>
      ) : null}
    </div>
  );
}
