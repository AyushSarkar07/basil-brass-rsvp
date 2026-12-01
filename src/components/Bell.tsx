"use client";
import { useRef } from "react";

/** The brass desk bell from the marketing site. A tap rings it: the ding plays inside the click (so browsers allow it). */
export function Bell() {
  const stage = useRef<HTMLButtonElement>(null);
  const pool = useRef<HTMLAudioElement[]>([]);
  const next = useRef(0);

  const ring = () => {
    if (!pool.current.length) for (let i = 0; i < 3; i++) pool.current.push(Object.assign(new Audio("/bell/ding.mp3"), { preload: "auto", volume: 0.85 }));
    const a = pool.current[next.current++ % pool.current.length];
    try {
      a.currentTime = 0;
    } catch {
      /* not loaded yet */
    }
    a.preservesPitch = false;
    a.playbackRate = 0.97 + Math.random() * 0.06;
    a.play().catch(() => {});
    const el = stage.current;
    if (!el) return;
    el.classList.remove("is-ringing");
    void el.offsetWidth; // restart the animation on every tap
    el.classList.add("is-ringing");
  };

  return (
    <button ref={stage} type="button" onClick={ring} className="bell-stage aspect-[16/9] w-full md:aspect-auto md:h-full md:min-h-[320px]" aria-label="Ring the brass desk bell">
      {/* eslint-disable-next-line @next/next/no-img-element -- a fixed local poster, no optimisation needed */}
      <img src="/bell/poster.png" alt="" width={800} height={350} />
      <span className="ripple" aria-hidden />
      <span className="ripple" aria-hidden />
      <span className="absolute bottom-3 left-3 rounded-[2px] border border-line bg-ivory-50/90 px-2.5 py-1 text-xs font-semibold text-ink">Ring the bell</span>
    </button>
  );
}
