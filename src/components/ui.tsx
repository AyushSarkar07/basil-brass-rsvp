"use client";
import type { ReactNode } from "react";

export type ApiError = { code: string; message: string; retryable?: boolean; next_action?: string; details?: { row?: number; column?: string; sheet?: string; message: string; code?: string }[] };

const TOKEN_KEY = "bb_admin_token";
export function getAdminToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
export function setAdminToken(v: string) {
  try {
    if (v) sessionStorage.setItem(TOKEN_KEY, v);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

export async function api<T = Record<string, unknown>>(path: string, init?: RequestInit): Promise<T & { ok: boolean; error?: ApiError }> {
  const token = getAdminToken();
  const res = await fetch(path, {
    cache: "no-store",
    ...init,
    headers: {
      ...(init?.body && typeof init.body === "string" ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
  try {
    return (await res.json()) as T & { ok: boolean; error?: ApiError };
  } catch {
    return { ok: false, error: { code: "INTERNAL_ERROR", message: `Unexpected response (HTTP ${res.status})` } } as T & { ok: boolean; error?: ApiError };
  }
}

const STATUS_STYLE: Record<string, string> = {
  ATTENDING: "bg-[#e3efe6] text-ok border-[#c4dccb]",
  ALLOCATED: "bg-[#e3efe6] text-ok border-[#c4dccb]",
  DECLINED: "bg-[#f3e6e2] text-danger border-[#e6cbc3]",
  WAITLISTED: "bg-[#f5ecd9] text-warn border-[#e8d6ae]",
  NO_REPLY: "bg-ivory-200 text-muted border-line",
  PENDING: "bg-ivory-200 text-muted border-line",
  AMBIGUOUS: "bg-[#f5ecd9] text-warn border-[#e8d6ae]",
  UNRESOLVED: "bg-[#f3e6e2] text-danger border-[#e6cbc3]",
  DRAFT: "bg-ivory-200 text-muted border-line",
  ACTIVE: "bg-[#e3efe6] text-ok border-[#c4dccb]",
  CLOSING: "bg-[#f5ecd9] text-warn border-[#e8d6ae]",
  CLOSED: "bg-forest-800 text-ivory-50 border-forest-800",
  SENT: "bg-[#e3efe6] text-ok border-[#c4dccb]",
  BLOCKED: "bg-[#f3e6e2] text-danger border-[#e6cbc3]",
  FAILED_RETRYABLE: "bg-[#f5ecd9] text-warn border-[#e8d6ae]",
  FAILED_PERMANENT: "bg-[#f3e6e2] text-danger border-[#e6cbc3]",
  PROCESSED: "bg-[#e3efe6] text-ok border-[#c4dccb]",
  FAILED: "bg-[#f3e6e2] text-danger border-[#e6cbc3]",
  REJECTED_CLOSED: "bg-[#f3e6e2] text-danger border-[#e6cbc3]",
  DONE: "bg-[#e3efe6] text-ok border-[#c4dccb]",
  SKIPPED: "bg-ivory-200 text-muted border-line",
  CANCELLED: "bg-ivory-200 text-muted border-line",
  RUNNING: "bg-[#f5ecd9] text-warn border-[#e8d6ae]",
};

export function Status({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="text-muted">—</span>;
  return <span className={`pill ${STATUS_STYLE[value] ?? "bg-ivory-200 text-muted border-line"}`}>{value.replace(/_/g, " ")}</span>;
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "brass" | "danger" }) {
  return (
    <div className="card px-4 py-3">
      <div className="eyebrow">{label}</div>
      <div className={`mt-1 font-display text-3xl font-semibold tabular ${tone === "brass" ? "text-brass-600" : tone === "danger" ? "text-danger" : "text-forest-800"}`}>{value}</div>
      {sub ? <div className="mt-0.5 text-xs text-muted">{sub}</div> : null}
    </div>
  );
}

export function ErrorBox({ error }: { error: ApiError | null | undefined }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-xl border border-[#e6cbc3] bg-[#f8ece8] px-4 py-3 text-sm text-danger">
      <div className="font-semibold">
        {error.code}: <span className="font-normal">{error.message}</span>
      </div>
      {error.details && error.details.length > 0 ? (
        <ul className="mt-2 space-y-1 text-[0.8rem] text-ink">
          {error.details.map((d, i) => (
            <li key={i} className="flex flex-wrap gap-x-2">
              {d.sheet ? <span className="font-mono text-xs text-muted">{d.sheet}{d.row ? ` · row ${d.row}` : ""}{d.column ? ` · ${d.column}` : ""}</span> : null}
              <span>{d.message}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {error.next_action ? <div className="mt-2 text-xs text-muted">Next: {error.next_action}</div> : null}
    </div>
  );
}

export function fmtTime(v: string | null | undefined) {
  if (!v) return "—";
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(v));
}

export function Section({ title, eyebrow, children, actions }: { title: string; eyebrow?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card p-5">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          {eyebrow ? <div className="eyebrow">{eyebrow}</div> : null}
          <h2 className="font-display text-2xl font-semibold text-forest-800">{title}</h2>
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
