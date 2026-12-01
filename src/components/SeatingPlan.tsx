"use client";
import { useMemo, useState } from "react";

export type SeatingParty = { guest_id: string; status: "ALLOCATED" | "WAITLISTED"; seats: number; party_size: number; rank: number };
type GuestLite = { guest_id: string; name: string; vip: boolean };

const PITCH = 24; // seat spacing in the SVG's own units
const R = 8.5;
const MAX_SEATS_DRAWN = 300;

/**
 * Live seating plan: one circle per seat of the venue. Each seated party is drawn as one joined
 * capsule (parties are never split), VIP parties in brass, others in forest; waitlisted parties sit
 * outside the room, outlined. Order is the allocation engine's own order.
 */
export function SeatingPlan({ capacity, seating, guests, closed }: { capacity: number; seating: SeatingParty[]; guests: GuestLite[]; closed: boolean }) {
  const [hover, setHover] = useState<string | null>(null);
  const byId = useMemo(() => new Map(guests.map((g) => [g.guest_id, g])), [guests]);
  const perRow = capacity <= 12 ? Math.max(capacity, 1) : capacity <= 40 ? 10 : capacity <= 80 ? 16 : 20;
  const rows = Math.max(1, Math.ceil(capacity / perRow));
  const seated = seating.filter((p) => p.status === "ALLOCATED").sort((a, b) => a.rank - b.rank);
  const waitlist = seating.filter((p) => p.status === "WAITLISTED").sort((a, b) => a.rank - b.rank);

  if (capacity > MAX_SEATS_DRAWN) return null;

  // Seat index -> party
  const owner: (SeatingParty | null)[] = Array(capacity).fill(null);
  let i = 0;
  for (const p of seated) for (let k = 0; k < p.seats && i < capacity; k++) owner[i++] = p;

  // Capsule segments per party per row
  const segs: { p: SeatingParty; row: number; from: number; to: number }[] = [];
  for (let s = 0; s < capacity; s++) {
    const p = owner[s];
    if (!p) continue;
    const row = Math.floor(s / perRow);
    const col = s % perRow;
    const last = segs[segs.length - 1];
    if (last && last.p === p && last.row === row) last.to = col;
    else segs.push({ p, row, from: col, to: col });
  }

  const W = perRow * PITCH + 16;
  const H = rows * PITCH + 16;
  const cx = (col: number) => 8 + PITCH / 2 + col * PITCH;
  const cy = (row: number) => 8 + PITCH / 2 + row * PITCH;
  const label = (p: SeatingParty) => {
    const g = byId.get(p.guest_id);
    return `${p.guest_id} ${g?.name ?? ""} · party of ${p.party_size}${g?.vip ? " · VIP" : ""}${p.status === "WAITLISTED" ? " · waitlisted" : ""}`;
  };
  const hovered = hover ? seating.find((p) => p.guest_id === hover) : null;

  return (
    <div className="seating">
      <div className="seating__room">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Seating plan: ${seated.reduce((n, p) => n + p.seats, 0)} of ${capacity} seats taken by ${seated.length} parties`} className="block w-full">
          {Array.from({ length: capacity }, (_, s) => (
            <circle key={`e${s}`} cx={cx(s % perRow)} cy={cy(Math.floor(s / perRow))} r={R} className="seat seat--empty" />
          ))}
          {segs.map((sg, k) => {
            const vip = byId.get(sg.p.guest_id)?.vip;
            const on = hover === sg.p.guest_id;
            return (
              <g
                key={k}
                className={`party ${vip ? "party--vip" : ""} ${on ? "is-on" : ""}`}
                style={{ animationDelay: `${Math.min(sg.p.rank * 70, 1400)}ms` }}
                onMouseEnter={() => setHover(sg.p.guest_id)}
                onMouseLeave={() => setHover(null)}
              >
                <title>{label(sg.p)}</title>
                <rect x={cx(sg.from) - R - 3} y={cy(sg.row) - R - 3} width={(sg.to - sg.from) * PITCH + 2 * (R + 3)} height={2 * (R + 3)} rx={R + 3} className="party__band" />
                {Array.from({ length: sg.to - sg.from + 1 }, (_, c) => (
                  <circle key={c} cx={cx(sg.from + c)} cy={cy(sg.row)} r={R - 1.5} className="party__seat" />
                ))}
              </g>
            );
          })}
        </svg>
      </div>

      {waitlist.length ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="eyebrow">Waitlist</span>
          {waitlist.map((p) => (
            <span
              key={p.guest_id}
              title={label(p)}
              onMouseEnter={() => setHover(p.guest_id)}
              onMouseLeave={() => setHover(null)}
              className={`waitlist-chip ${hover === p.guest_id ? "is-on" : ""}`}
            >
              {Array.from({ length: Math.min(p.party_size, 12) }, (_, k) => (
                <i key={k} />
              ))}
              <b>{p.guest_id}</b>
            </span>
          ))}
        </div>
      ) : null}

      <div className="mt-3 flex min-h-5 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="legend"><i className="legend--vip" />VIP party</span>
          <span className="legend"><i className="legend--guest" />Guest party</span>
          <span className="legend"><i className="legend--empty" />Open seat</span>
        </span>
        <span className="text-ink">{hovered ? label(hovered) : closed ? "Final seating" : "If the window closed now"}</span>
      </div>
    </div>
  );
}
