"use client";

import { useEffect, useState } from "react";
import HourCelebrate, { useHourCelebrate } from "@/components/HourCelebrate";
import { EmojiIcon } from "@/components/EmojiIcon";
import { sfx } from "@/lib/sfx";

/** Client-safe UTC hour helpers (avoid polling heavy /api/day just for clock). */
function utcHourString(d = new Date()): string {
  return d.toISOString().slice(0, 13);
}

function nextUtcHourMs(from = Date.now()): number {
  const d = new Date(from);
  return Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours() + 1,
    0,
    0,
    0
  );
}

const missionBannerClass =
  "fixed left-1/2 -translate-x-1/2 z-[250] w-[min(96vw,28rem)] border-l-[3px] border-neon bg-black/95 shadow-[0_0_32px_rgba(57,255,20,0.18)] " +
  "top-[calc(var(--header-h,5.75rem)+0.35rem)] md:top-auto md:bottom-[calc(var(--dock-h,0px)+var(--footer-ticker-h,0px)+1rem)]";

function WaitingBanner({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div
      className={`${missionBannerClass} px-3 py-2.5 flex items-start gap-2.5 animate-[fadeIn_0.22s_ease-out]`}
      role="status"
    >
      <EmojiIcon
        size={20}
        className="mt-0.5 animate-spin shrink-0"
        label="Finalizing"
      >
        💫
      </EmojiIcon>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-bold text-neon font-orbitron uppercase tracking-[0.14em]">
          Finalizing hour
        </p>
        <p className="text-[11px] text-zinc-400 leading-snug mt-0.5">
          Bags + prize distribution on-chain · everyone watching
        </p>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="shrink-0 flex h-11 w-11 items-center justify-center text-zinc-500 hover:text-white -mr-1 -mt-1"
        aria-label="Dismiss"
      >
        ×
      </button>
    </div>
  );
}

/**
 * Sitewide witness for hour finalize + prize distribution.
 * Mount once in layout so every page (not just /play) sees the spectacle.
 */
export default function SettlementWitness() {
  const [nextCloseAt, setNextCloseAt] = useState<string | null>(null);
  const [currentHour, setCurrentHour] = useState<string | null>(null);
  const [dismissedForHour, setDismissedForHour] = useState<string | null>(
    null
  );

  // Local clock — no /api/day hammer. Refresh on tick + visibility.
  useEffect(() => {
    const sync = () => {
      const now = Date.now();
      setCurrentHour(utcHourString(new Date(now)));
      setNextCloseAt(new Date(nextUtcHourMs(now)).toISOString());
    };
    sync();
    const t = setInterval(sync, 30_000);
    const onVis = () => {
      if (document.visibilityState === "visible") sync();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  const { payload, waiting, dismiss } = useHourCelebrate({
    nextCloseAt,
    currentHour,
    enabled: true,
  });
  const [timeoutHour, setTimeoutHour] = useState<string | null>(null);
  const dismissedWaiting =
    Boolean(currentHour) && dismissedForHour === currentHour;

  useEffect(() => {
    const onT = (e: Event) => {
      const h = (e as CustomEvent).detail?.hour;
      if (h) {
        setTimeoutHour(String(h));
      }
    };
    window.addEventListener("tokenshit:settle-timeout", onT);
    return () => window.removeEventListener("tokenshit:settle-timeout", onT);
  }, []);

  // Fanfare when settle overlay opens
  useEffect(() => {
    if (!payload) return;
    try {
      sfx.potUp();
      window.setTimeout(() => sfx.hit(), 400);
      window.setTimeout(() => sfx.shit(), 1800);
    } catch {
      /* */
    }
    try {
      window.dispatchEvent(
        new CustomEvent("tokenshit:hour-settled", { detail: payload })
      );
    } catch {
      /* */
    }
  }, [payload?.utcHour]); // eslint-disable-line react-hooks/exhaustive-deps

  const showWaiting = waiting && !payload && !dismissedWaiting;
  const showTimeout = Boolean(timeoutHour && !payload && !waiting);

  return (
    <>
      {showWaiting ? (
        <WaitingBanner
          key={currentHour || "wait"}
          onDismiss={() => setDismissedForHour(currentHour)}
        />
      ) : null}
      {showTimeout && timeoutHour ? (
        <div
          className={`${missionBannerClass} border-amber-400 px-3 py-2.5 space-y-1.5`}
          role="status"
        >
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold text-amber-200 font-orbitron uppercase tracking-[0.14em]">
                Finalize delayed
              </p>
              <p className="text-[11px] text-zinc-400 leading-snug mt-0.5">
                Hour {timeoutHour} is taking longer than usual. Check winners —
                prizes may still land.
              </p>
            </div>
            <button
              type="button"
              className="shrink-0 flex h-11 w-11 items-center justify-center text-zinc-500 hover:text-white -mr-1 -mt-1"
              onClick={() => setTimeoutHour(null)}
              aria-label="Dismiss"
            >
              ×
            </button>
          </div>
          <div className="flex gap-3 pl-0.5">
            <a
              href="/winners"
              className="text-xs text-neon-blue hover:underline min-h-9 inline-flex items-center"
            >
              Winners
            </a>
            <a
              href={`/play/${encodeURIComponent(timeoutHour)}`}
              className="text-xs text-neon-blue hover:underline min-h-9 inline-flex items-center"
            >
              Receipt
            </a>
          </div>
        </div>
      ) : null}
      {payload && <HourCelebrate payload={payload} onClose={dismiss} />}
    </>
  );
}
