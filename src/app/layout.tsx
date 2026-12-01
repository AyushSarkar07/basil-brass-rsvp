import type { Metadata } from "next";
import { Hanken_Grotesk } from "next/font/google";
import Link from "next/link";
import { AdminToken } from "@/components/AdminToken";
import { NavLinks } from "@/components/NavLinks";
import { getConfig } from "@/lib/config";
import "./globals.css";

const hanken = Hanken_Grotesk({ variable: "--font-hanken", subsets: ["latin"], weight: ["400", "500", "600", "700"] });

export const metadata: Metadata = {
  title: "Basil & Brass — RSVP & Headcount",
  description: "Automated RSVP, guest management and headcount for Basil & Brass events.",
};

export const dynamic = "force-dynamic";

const SITE = "https://basil-brass-site.vercel.app";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const cfg = getConfig();
  return (
    <html lang="en" className={`${hanken.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-sm focus:bg-forest-800 focus:px-4 focus:py-2 focus:text-ivory-50">
          Skip to content
        </a>
        <header className="site-nav">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3">
            <Link href="/" className="flex items-center gap-2.5" aria-label="Basil & Brass RSVP desk, home">
              <span aria-hidden className="grid h-8 w-8 place-items-center rounded-[6px] bg-forest-800 text-[0.8rem] font-semibold tracking-tight text-ivory-50">B&amp;B</span>
              <span className="text-[1.05rem] font-semibold tracking-[-0.02em] text-ink">Basil &amp; Brass</span>
              <span className="hidden text-sm text-muted sm:inline">RSVP desk</span>
            </Link>
            <NavLinks />
            <div className="ml-auto flex flex-wrap items-center gap-2 text-[0.72rem]">
              {cfg.emailMode === "live" && !cfg.publicAccess ? <AdminToken /> : null}
              <span className={`pill ${cfg.emailMode === "mock" ? "border-line bg-ivory-200 text-muted" : "border-[#e6cbc3] bg-[#f8ece8] text-danger"}`}>
                {cfg.emailMode === "mock" ? "Mock email: nothing is really sent" : `Live email via ${cfg.emailProvider === "resend" ? "Resend" : "Gmail"}`}
              </span>
              <span className="pill border-line bg-ivory-50 text-muted" title="Reply interpreter in use">
                Interpreter: {cfg.aiProvider === "gemini" ? `Gemini (${cfg.geminiModel})` : "offline rules"}
              </span>
            </div>
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-7xl flex-1 px-5 py-10">{children}</main>
        <footer className="bg-ink text-ivory-200">
          <div className="mx-auto flex max-w-7xl flex-wrap items-end justify-between gap-6 px-5 py-10">
            <div>
              <div className="text-2xl font-normal tracking-[-0.03em] text-ivory-50">Basil &amp; Brass</div>
              <p className="mt-1 max-w-md text-sm text-[#9b9d93]">Client dinners and offsites in Pune. Emails go only to listed guests and the event host, never to caterers.</p>
            </div>
            <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
              <a href={SITE} className="link !text-ivory-100">Basil &amp; Brass website</a>
              <Link href="/architecture" className="link !text-ivory-100">How it works</Link>
              <Link href="/api-docs" className="link !text-ivory-100">API</Link>
            </nav>
          </div>
        </footer>
      </body>
    </html>
  );
}
