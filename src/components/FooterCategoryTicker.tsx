"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LedNum } from "@/components/LedNum";

type Item = { assetId: string; symbol: string; pct: number | null };
type Lane = { key: string; label: string; count: number; items: Item[] };

const STORE = "tokenshit_footer_tickers";
const ROW = 26;
const PREFS_EVENT = "tokenshit:footer-tickers";

function fmtPct(n: number) {
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(1)}%`;
}

function isMobileViewport() {
  if (typeof window === "undefined") return true;
  return window.matchMedia("(max-width: 767px)").matches;
}

function readTickerOpen(): boolean {
  try {
    const v = localStorage.getItem(STORE);
    if (v === "1") return true;
    if (v === "0") return false;
  } catch {
    /* */
  }
  // First visit: collapsed on mobile so Lock / KOL actions stay clear.
  return !isMobileViewport();
}

function writeTickerOpen(next: boolean) {
  try {
    localStorage.setItem(STORE, next ? "1" : "0");
  } catch {
    /* */
  }
  window.dispatchEvent(new Event(PREFS_EVENT));
}

function subscribeTickerOpen(onChange: () => void) {
  window.addEventListener(PREFS_EVENT, onChange);
  window.addEventListener("storage", onChange);
  const mq = window.matchMedia("(max-width: 767px)");
  mq.addEventListener("change", onChange);
  return () => {
    window.removeEventListener(PREFS_EVENT, onChange);
    window.removeEventListener("storage", onChange);
    mq.removeEventListener("change", onChange);
  };
}

function LaneTape({
  lane,
  speedClass,
}: {
  lane: Lane;
  speedClass: string;
}) {
  const chips = lane.items.map((it) => {
    const up = it.pct != null && it.pct > 0;
    const down = it.pct != null && it.pct < 0;
    return (
      <Link
        key={it.assetId}
        href={`/token/${encodeURIComponent(it.assetId)}`}
        className="inline-flex items-center gap-1 hover:text-neon transition-colors px-2.5"
      >
        <span className="text-zinc-300">{it.symbol}</span>
        {it.pct != null ? (
          <span
            className={
              up ? "text-neon" : down ? "text-rose-400" : "text-zinc-500"
            }
          >
            <LedNum>{fmtPct(it.pct)}</LedNum>
          </span>
        ) : null}
      </Link>
    );
  });
  const loop = chips.length ? [...chips, ...chips, ...chips] : chips;

  return (
    <div
      className="flex h-[26px] items-center border-t border-border/50 bg-zinc-950/95 backdrop-blur"
      style={{ height: ROW }}
    >
      <span className="shrink-0 z-10 flex items-center gap-1.5 px-2 sm:px-2.5 border-r border-border/60 bg-zinc-950 min-w-[5.5rem]">
        <span className="text-neon font-orbitron uppercase tracking-wider text-[9px] sm:text-[10px]">
          {lane.label}
        </span>
        <span className="text-white font-semibold text-[10px]">
          <LedNum>{lane.count || "—"}</LedNum>
        </span>
      </span>
      <div className="relative min-w-0 flex-1 overflow-hidden h-full">
        <div
          className={`${speedClass} absolute left-0 top-0 flex h-full items-center whitespace-nowrap font-mono text-[10px] sm:text-[11px] text-zinc-300`}
        >
          {loop.length ? (
            loop.map((node, i) => (
              <span key={i} className="inline-flex items-center">
                {node}
                <span className="text-zinc-700 select-none" aria-hidden>
                  ◆
                </span>
              </span>
            ))
          ) : (
            <span className="px-3 text-zinc-600">—</span>
          )}
        </div>
      </div>
    </div>
  );
}

export default function FooterCategoryTicker() {
  const pathname = usePathname() || "/";
  const [lanes, setLanes] = useState<Lane[] | null>(null);
  const open = useSyncExternalStore(
    subscribeTickerOpen,
    readTickerOpen,
    () => false
  );
  const rootRef = useRef<HTMLDivElement | null>(null);

  // On /play and /kols, collapsed = compact TICKERS pill only (no strip covering Lock / nameplate)
  const compactRoutes =
    pathname === "/play" ||
    pathname.startsWith("/play/") ||
    pathname === "/kols" ||
    pathname.startsWith("/kols/");
  const pillOnly = compactRoutes && !open;

  // Publish measured ticker height so play/kols/main padding never guess.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    const publish = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      document.documentElement.style.setProperty(
        "--footer-ticker-h",
        `${Math.max(0, h)}px`
      );
    };

    publish();
    const ro = new ResizeObserver(() => publish());
    ro.observe(el);
    window.addEventListener("resize", publish);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", publish);
      document.documentElement.style.removeProperty("--footer-ticker-h");
    };
  }, [open, lanes, pillOnly]);

  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch("/api/category-ticker", { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => {
          if (alive && Array.isArray(d.lanes)) setLanes(d.lanes);
        })
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 120_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const toggle = () => {
    writeTickerOpen(!open);
  };

  const list = lanes || [];

  return (
    <div
      ref={rootRef}
      className="fixed inset-x-0 z-40 pointer-events-auto bottom-[calc(var(--dock-h,3.5rem)+env(safe-area-inset-bottom,0px))] md:bottom-0"
      role="region"
      aria-label="Category tickers"
    >
      {pillOnly ? (
        <div className="flex justify-end px-2 pb-0.5">
          <button
            type="button"
            onClick={toggle}
            className="min-h-8 px-2.5 rounded-t-md border border-b-0 border-border/70 bg-zinc-950/95 text-[9px] font-orbitron uppercase tracking-wider text-zinc-400 hover:text-neon"
            aria-expanded={false}
          >
            Tickers
          </button>
        </div>
      ) : open ? (
        <div className="border-t border-border/70 shadow-[0_-8px_24px_rgba(0,0,0,0.35)]">
          <div className="flex justify-end bg-zinc-950/95 px-2">
            <button
              type="button"
              onClick={toggle}
              className="min-h-8 px-2 text-[9px] font-orbitron uppercase tracking-wider text-zinc-500 hover:text-neon"
              aria-expanded
            >
              Hide
            </button>
          </div>
          {list.map((lane, i) => (
            <LaneTape
              key={lane.key}
              lane={lane}
              speedClass={`footer-ticker-track footer-ticker-track-${i + 1}`}
            />
          ))}
          {!list.length ? (
            <div
              className="border-t border-border/50 bg-zinc-950"
              style={{ height: ROW * 4 }}
              aria-hidden
            />
          ) : null}
        </div>
      ) : (
        <button
          type="button"
          onClick={toggle}
          className="flex h-[26px] w-full items-center justify-between gap-2 border-t border-border/70 bg-zinc-950/95 px-3 font-mono text-[10px] text-zinc-400 hover:text-zinc-200"
        >
          <span className="truncate">
            {(list.length
              ? list
              : [
                  { label: "Stocks", count: 0 },
                  { label: "Majors", count: 0 },
                  { label: "Metals", count: 0 },
                  { label: "RWA", count: 0 },
                ]
            ).map((l, i) => (
              <span key={l.label}>
                {i ? " · " : ""}
                <span className="text-neon">{l.label}</span>{" "}
                <LedNum>{l.count || "—"}</LedNum>
              </span>
            ))}
          </span>
          <span className="font-orbitron uppercase tracking-wider text-[9px] text-zinc-500 shrink-0">
            Show
          </span>
        </button>
      )}
    </div>
  );
}
