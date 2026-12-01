"use client";
import { useEffect, useState } from "react";
import { getAdminToken, setAdminToken } from "./ui";

/** Live mode only: the host pastes the ADMIN_API_TOKEN once per browser session (kept in sessionStorage). */
export function AdminToken() {
  // Start empty on both server and client (no hydration mismatch); read the stored token after mount.
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const t = getAdminToken();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of browser storage
    if (t) setSaved(true);
  }, []);
  // One-click sign-in: open /#admin=<token> (the hash never leaves the browser); it is saved for
  // this browser session and removed from the address bar at once.
  useEffect(() => {
    const m = location.hash.match(/^#admin=([A-Za-z0-9_-]{16,200})$/);
    if (!m) return;
    setAdminToken(m[1]);
    history.replaceState(null, "", location.pathname + location.search);
    location.reload();
  }, []);
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!value.trim()) return; // an empty Save never wipes a saved token
        setAdminToken(value.trim());
        setSaved(!!value.trim());
        location.reload();
      }}
    >
      <input
        type="password"
        aria-label="Admin token"
        placeholder={saved ? "Admin token saved" : "Admin token"}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="h-8 w-36 rounded-[6px] border border-line bg-ivory-50 px-3 text-[0.75rem] text-ink placeholder:text-muted"
      />
      <button className="btn btn-ghost btn-sm !min-h-8" type="submit">Save</button>
    </form>
  );
}
