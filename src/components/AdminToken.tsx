"use client";
import { useState } from "react";
import { getAdminToken, setAdminToken } from "./ui";

/** Live mode only: the host pastes the ADMIN_API_TOKEN once per browser session (kept in sessionStorage). */
export function AdminToken() {
  const [value, setValue] = useState(() => (typeof window === "undefined" ? "" : getAdminToken() ?? ""));
  const [saved, setSaved] = useState(!!value);
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        setAdminToken(value.trim());
        setSaved(!!value.trim());
        location.reload();
      }}
    >
      <input
        type="password"
        aria-label="Admin token"
        placeholder={saved ? "Admin token set" : "Admin token"}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="w-36 rounded-full border border-forest-600 bg-forest-950 px-3 py-1 text-[0.7rem] text-ivory-100 placeholder:text-ivory-300"
      />
      <button className="pill border-brass-400 text-brass-300" type="submit">Save</button>
    </form>
  );
}
