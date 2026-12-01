import type { Metadata } from "next";
import { Cormorant_Garamond, Manrope } from "next/font/google";
import Link from "next/link";
import { AdminToken } from "@/components/AdminToken";
import { getConfig } from "@/lib/config";
import "./globals.css";

const cormorant = Cormorant_Garamond({ variable: "--font-cormorant", subsets: ["latin"], weight: ["500", "600", "700"] });
const manrope = Manrope({ variable: "--font-manrope", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Basil & Brass — RSVP & Headcount",
  description: "Automated RSVP, guest management and headcount for Basil & Brass events.",
};

export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const cfg = getConfig();
  return (
    <html lang="en" className={`${cormorant.variable} ${manrope.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        <header className="border-b border-line bg-forest-900 text-ivory-100">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-8 gap-y-3 px-5 py-4">
            <Link href="/" className="flex items-baseline gap-3">
              <span className="font-display text-2xl font-semibold tracking-[0.18em]">BASIL &amp; BRASS</span>
              <span className="hidden text-[0.65rem] uppercase tracking-[0.2em] text-brass-300 sm:inline">RSVP desk</span>
            </Link>
            <nav className="flex items-center gap-5 text-sm text-ivory-200">
              <Link href="/" className="hover:text-brass-300">Events</Link>
              <Link href="/events/new" className="hover:text-brass-300">New event</Link>
              <Link href="/architecture" className="hover:text-brass-300">Architecture</Link>
              <Link href="/api-docs" className="hover:text-brass-300">API</Link>
            </nav>
            <div className="ml-auto flex flex-wrap items-center gap-2 text-[0.7rem]">
              {cfg.emailMode === "live" ? <AdminToken /> : null}
              <span className={`pill ${cfg.emailMode === "mock" ? "border-brass-400 text-brass-300" : "border-red-300 text-red-200"}`}>
                {cfg.emailMode === "mock" ? "MOCK EMAIL — nothing is really sent" : `LIVE EMAIL via ${cfg.emailProvider === "resend" ? "Resend" : "Gmail"}`}
              </span>
              <span className="pill border-forest-600 text-ivory-200" title="Reply interpreter in use">
                Interpreter: {cfg.aiProvider === "gemini" ? `Gemini (${cfg.geminiModel})` : "offline rules"}
              </span>
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-5 py-8">{children}</main>
        <footer className="border-t border-line py-6 text-center text-xs text-muted">
          Basil &amp; Brass, Pune · Emails go only to listed guests and the event host — never to caterers.
        </footer>
      </body>
    </html>
  );
}
