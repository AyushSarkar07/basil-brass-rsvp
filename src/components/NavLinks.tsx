"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Events" },
  { href: "/events/new", label: "New event" },
  { href: "/architecture", label: "Architecture" },
  { href: "/api-docs", label: "API" },
];

export function NavLinks() {
  const path = usePathname();
  return (
    <nav aria-label="Main" className="flex flex-wrap items-center gap-1">
      {LINKS.map((l) => {
        const on = l.href === "/" ? path === "/" || (path.startsWith("/events/") && path !== "/events/new") : path.startsWith(l.href);
        return (
          <Link key={l.href} href={l.href} className="nav-link" aria-current={on ? "page" : undefined}>
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
