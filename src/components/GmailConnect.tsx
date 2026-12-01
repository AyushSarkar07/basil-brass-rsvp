"use client";
import { useEffect, useState } from "react";
import { api, ErrorBox, getAdminToken, type ApiError } from "./ui";

type Status = { provider: string; email_mode: string; configured: boolean | null; connected: boolean; account: string | null; redirect_uri: string | null };

/** The sending inbox: Connect Gmail (Google's own consent screen), the connected address, Disconnect. */
export function GmailConnect() {
  const [s, setS] = useState<Status | null>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [note] = useState(() => (typeof window === "undefined" ? null : new URLSearchParams(location.search).get("gmail")));
  useEffect(() => {
    api<Status>("/api/v1/oauth/google/status").then((r) => r.ok && setS(r));
  }, []);
  if (!s || s.provider !== "gmail-oauth") return null;
  // Only the owner (who opened the app with the admin token) sees Connect / Disconnect in live mode.
  const owner = s.email_mode !== "live" || !!getAdminToken();
  const msg: Record<string, string> = {
    connected: "Gmail connected. Invitations and replies now go through this account.",
    denied: "Google sign-in was cancelled. Nothing was connected.",
    expired: "That sign-in link expired. Press Connect Gmail again.",
    error: "Google sign-in failed. Check the client ID, secret and redirect URI, then try again.",
  };
  return (
    <section className="card flex flex-wrap items-center justify-between gap-4 p-5">
      <div>
        <div className="eyebrow">Sending inbox</div>
        <div className="mt-1 text-sm text-ink">
          {s.connected ? (
            <>Invitations go out from <b>{s.account}</b>; guests&apos; replies are read from its inbox.</>
          ) : s.configured ? (
            <>No Gmail account connected yet. {s.email_mode === "live" ? "Nothing can be sent until you connect one." : "Mock mode: nothing is sent either way."}</>
          ) : (
            <>Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and TOKEN_ENCRYPTION_KEY to the environment to enable Connect Gmail.</>
          )}
        </div>
        {note && msg[note] ? <div className={`mt-1 text-xs ${note === "connected" ? "text-ok" : "text-danger"}`}>{msg[note]}</div> : null}
        <div className="mt-2"><ErrorBox error={err} /></div>
      </div>
      {s.configured && owner ? (
        s.connected ? (
          <button
            className="btn btn-ghost"
            disabled={busy}
            onClick={async () => {
              if (!confirm(`Disconnect ${s.account}? The app will stop sending until you connect again.`)) return;
              setBusy(true);
              const r = await api("/api/v1/oauth/google/disconnect", { method: "POST" });
              setBusy(false);
              if (r.ok) location.reload();
              else setErr(r.error ?? null);
            }}
          >
            Disconnect Gmail
          </button>
        ) : (
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const r = await api<{ url: string }>("/api/v1/oauth/google/start", { method: "POST" });
              setBusy(false);
              if (r.ok) location.href = r.url;
              else setErr(r.error ?? null);
            }}
          >
            Connect Gmail
          </button>
        )
      ) : null}
    </section>
  );
}
