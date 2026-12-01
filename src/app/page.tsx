"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Bell } from "@/components/Bell";
import { GmailConnect } from "@/components/GmailConnect";
import { api, ErrorBox, fmtTime, Status, type ApiError } from "@/components/ui";

type EventItem = {
  event_id: string;
  event_name: string;
  venue_capacity: number;
  event_status: string;
  total_invited: number;
  final_headcount: number | null;
  attending_guests: number;
  attending_seats: number;
  pending_guests: number;
  created_at: string;
  closes_at: string | null;
  minutes_until_close: number | null;
};

export default function Home() {
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const r = await api<{ events: EventItem[] }>("/api/v1/events");
      if (!alive) return;
      if (r.ok) setEvents(r.events);
      else setError(r.error ?? null);
    };
    load();
    const t = setInterval(load, 8000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const open = events?.filter((e) => e.event_status !== "CLOSED") ?? [];
  const closed = events?.filter((e) => e.event_status === "CLOSED") ?? [];

  return (
    <div className="space-y-12">
      <section className="grid gap-8 md:grid-cols-[1.15fr_1fr] md:items-stretch">
        <div className="flex flex-col justify-center py-2">
          <div className="eyebrow rise">Guest lists to final headcount</div>
          <h1 className="rise mt-3 font-display text-[2.4rem] text-ink md:text-[3.6rem]">
            Every RSVP chased, read and counted. <span className="text-muted">The host gets one exact number.</span>
          </h1>
          <p className="rise-2 mt-5 max-w-xl text-[1.02rem] text-ink/80">
            Upload the guest workbook. Invitations, reminders and clarifications go out on schedule, replies are read, VIPs are escalated to you, seats are allocated within venue capacity, and the final report lands in the host&apos;s inbox.
          </p>
          <div className="rise-3 mt-7 flex flex-wrap gap-3">
            <Link href="/events/new" className="btn btn-primary btn-arrow">Create an event</Link>
            <a href="/api/v1/template" className="btn btn-ghost">Download the template</a>
          </div>
        </div>
        <div className="rise-2">
          <Bell />
        </div>
      </section>

      <GmailConnect />
      <ErrorBox error={error} />

      <EventTable title="Upcoming & live events" eyebrow="In progress" items={open} loading={!events} empty="No open events. Create one from a guest workbook." />
      <EventTable title="Previous events" eyebrow="Closed" items={closed} loading={!events} empty="No events have closed yet." />
    </div>
  );
}

function EventTable({ title, eyebrow, items, loading, empty }: { title: string; eyebrow: string; items: EventItem[]; loading: boolean; empty: string }) {
  return (
    <section className="rise">
      <div className="mb-3">
        <div className="eyebrow">{eyebrow}</div>
        <h2 className="mt-1 font-display text-[1.75rem] text-ink">{title}</h2>
      </div>
      <div className="card overflow-x-auto">
        {loading ? (
          <div className="p-6 text-sm text-muted">Loading…</div>
        ) : items.length === 0 ? (
          <div className="p-6 text-sm text-muted">{empty}</div>
        ) : (
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b border-line text-left text-xs uppercase tracking-wider text-muted">
              <tr>
                <th className="px-4 py-3 font-semibold">Event</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Invited</th>
                <th className="px-4 py-3 font-semibold">Headcount / capacity</th>
                <th className="px-4 py-3 font-semibold">Awaiting reply</th>
                <th className="px-4 py-3 font-semibold">Closes</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => {
                const seats = e.event_status === "CLOSED" ? e.final_headcount ?? 0 : e.attending_seats;
                const pct = e.venue_capacity ? Math.min(100, Math.round((seats / e.venue_capacity) * 100)) : 0;
                return (
                  <tr key={e.event_id} className="border-b border-line last:border-0 hover:bg-ivory-100/70">
                    <td className="px-4 py-3">
                      <Link href={`/events/${encodeURIComponent(e.event_id)}`} className="link">{e.event_name}</Link>
                      <div className="font-mono text-xs text-muted">{e.event_id}</div>
                    </td>
                    <td className="px-4 py-3"><Status value={e.event_status} /></td>
                    <td className="px-4 py-3 tabular">{e.total_invited}</td>
                    <td className="px-4 py-3">
                      <div className="tabular">{seats} / {e.venue_capacity}{e.event_status !== "CLOSED" ? <span className="text-xs text-muted"> requested</span> : null}</div>
                      <div className="mt-1 h-1.5 w-32 rounded-full bg-ivory-200"><div className="h-1.5 rounded-full bg-brass-500" style={{ width: `${pct}%` }} /></div>
                    </td>
                    <td className="px-4 py-3 tabular">{e.event_status === "CLOSED" ? "—" : e.pending_guests}</td>
                    <td className="px-4 py-3 text-xs text-muted">{e.closes_at ? fmtTime(e.closes_at) : "Not started"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
