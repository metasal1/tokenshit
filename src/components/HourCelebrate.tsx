"use client";

import { hourSettleTweet, knownTokenX } from "@/lib/token-x-copy";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { EmojiIcon } from "@/components/EmojiIcon";
import { SHIT_SYMBOL } from "@/lib/shit-token";
import type { VrfRecord } from "@/lib/day-vrf-links";
import VrfProofLinks from "@/components/VrfProofLinks";
import { XLogo } from "@/components/XLogo";
import { TokenMark } from "@/components/TokenMark";

export type HourSettlePayload = {
  utcHour: string;
  hourLabel?: string;
  hit: {
    assetId: string | null;
    symbol: string;
    name: string;
    logo: string;
    twitter?: string | null;
    pct: number | null;
    winner: string | null;
    prize: number | null;
    fee: number | null;
    sig: string | null;
    vrf?: VrfRecord | null;
  };
  shit: {
    assetId: string | null;
    symbol: string;
    name: string;
    logo: string;
    twitter?: string | null;
    pct: number | null;
    winner: string | null;
    prize: number | null;
    fee: number | null;
    sig: string | null;
    vrf?: VrfRecord | null;
  };
};

function fmtPct(n: number | null) {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function fmtAmt(n: number | null) {
  if (n == null) return "—";
  return n.toLocaleString(undefined, { maximumFractionDigits: 0 });
}

/** Deterministic 0..1 from index — keeps render pure (no Math.random). */
function rainUnit(i: number, salt: number) {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/** Noto confetti rain — HIT then SHIT packs */
function EmojiRain({ pack }: { pack: "hit" | "shit" | "both" }) {
  const parts = useMemo(() => {
    const pool =
      pack === "hit"
        ? ["🎯", "✨", "🟩", "🎯"]
        : pack === "shit"
          ? ["💀", "💀", "🗑️", "💀"]
          : ["🎯", "💀", "✨", "💀", "🟩"];
    return Array.from({ length: 28 }, (_, i) => ({
      id: i,
      left: rainUnit(i, 1) * 100,
      delay: rainUnit(i, 2) * 0.55,
      size: 16 + rainUnit(i, 3) * 24,
      duration: 1.2 + rainUnit(i, 4) * 1.5,
      spin:
        (rainUnit(i, 5) > 0.5 ? 1 : -1) * (160 + rainUnit(i, 6) * 300),
      char: pool[Math.floor(rainUnit(i, 7) * pool.length)]!,
    }));
  }, [pack]);

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden z-0"
      aria-hidden
    >
      {parts.map((p) => (
        <div
          key={p.id}
          className="emoji"
          style={{
            position: "absolute",
            left: `${p.left}%`,
            top: "-48px",
            fontSize: `${p.size}px`,
            animation: `hourfall ${p.duration}s ease-in ${p.delay}s forwards`,
            ["--spin" as string]: `${p.spin}deg`,
          }}
        >
          {p.char}
        </div>
      ))}
      <style>{`
        @keyframes hourfall {
          0% { transform: translateY(0) rotate(0deg) scale(0.5); opacity: 0; }
          10% { opacity: 1; transform: translateY(6vh) rotate(calc(var(--spin) * 0.12)) scale(1); }
          80% { opacity: 1; }
          100% { transform: translateY(110vh) rotate(var(--spin)); opacity: 0; }
        }
        @keyframes hourpop {
          0% { transform: scale(0.4); opacity: 0; }
          60% { transform: scale(1.08); opacity: 1; }
          100% { transform: scale(1); opacity: 1; }
        }
        @keyframes hourglow {
          0%, 100% { filter: drop-shadow(0 0 8px rgba(57,255,20,0.35)); }
          50% { filter: drop-shadow(0 0 22px rgba(57,255,20,0.7)); }
        }
      `}</style>
    </div>
  );
}

function WinnerBlock({
  kind,
  data,
  showWallet,
}: {
  kind: "hit" | "shit";
  data: HourSettlePayload["hit"];
  showWallet: boolean;
}) {
  const hit = kind === "hit";
  return (
    <div
      className={`relative overflow-hidden rounded-xl border-2 p-3.5 space-y-2 ${
        hit
          ? "gta-hud-frame border-neon/60 bg-[#062010]"
          : "gta-hud-frame gta-hud-frame-danger border-[#ff2d55]/60 bg-[#1a060c]"
      }`}
      style={{ animation: "hourpop 0.55s ease-out both" }}
    >
      <div
        className={`font-orbitron text-[11px] uppercase font-black tracking-[0.16em] flex items-center gap-1.5 ${
          hit ? "text-[#39ff14]" : "text-[#ff6b81]"
        }`}
      >
        <EmojiIcon size={18}>{hit ? "🎯" : "💀"}</EmojiIcon>
        {hit ? "HIT of the hour" : "SHIT of the hour"}
      </div>
      <div className="flex items-center gap-3">
        <TokenMark
          logo={data.logo}
          symbol={data.symbol}
          assetId={data.assetId}
          size={48}
        />
        <div className="min-w-0 flex-1">
          {data.assetId ? (
            <Link
              href={`/token/${encodeURIComponent(data.assetId)}`}
              className="text-lg font-bold text-[#fff8e7] truncate hover:text-neon block"
            >
              {data.symbol || data.name || "—"}
            </Link>
          ) : (
            <div className="text-lg font-bold text-[#fff8e7] truncate">
              {data.symbol || data.name || "—"}
            </div>
          )}
          <div className="text-xs text-[#c8d5cc] truncate">{data.name}</div>
        </div>
        <div
          className={`text-right font-mono font-black text-base tabular-nums ${
            hit ? "text-[#39ff14] gta-led-glow" : "text-[#ff8fa3]"
          }`}
        >
          {fmtPct(data.pct)}
        </div>
      </div>
      {showWallet && (
        <div
          className="pt-2 border-t border-white/25 space-y-1.5"
          style={{ animation: "hourpop 0.45s ease-out 0.15s both" }}
        >
          <div className="text-[10px] uppercase tracking-[0.18em] text-[#c8d5cc] font-orbitron font-bold">
            Prize distribution
          </div>
          <div
            className={`font-mono text-sm break-all font-bold ${
              hit ? "text-[#39ff14]" : "text-[#ff8fa3]"
            }`}
          >
            {data.winner ? data.winner : "→ house / empty pot"}
          </div>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
            <span className="text-[#c8d5cc] font-orbitron uppercase tracking-wider text-[10px]">
              Winner
            </span>
            <span className="text-[#fff8e7] font-mono font-black">
              {fmtAmt(data.prize)} ${SHIT_SYMBOL}
            </span>
            {data.fee != null && data.fee > 0 && (
              <>
                <span className="text-[#c8d5cc]">·</span>
                <span className="text-[#c8d5cc] font-semibold">house</span>
                <span className="text-[#fff8e7] font-mono font-black">
                  {fmtAmt(data.fee)}
                </span>
              </>
            )}
          </div>
          {data.sig ? (
            <a
              href={`https://solscan.io/tx/${data.sig}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] text-neon-blue hover:underline font-mono"
            >
              on-chain payout {data.sig.slice(0, 10)}… →
            </a>
          ) : (
            <p className="text-[11px] text-[#c8d5cc]">No winner payout this side</p>
          )}
          {data.vrf && (
            <VrfProofLinks vrf={data.vrf} className="pt-1" />
          )}
        </div>
      )}
    </div>
  );
}

type Phase =
  | "curtain"
  | "hit_bag"
  | "hit_wallet"
  | "shit_bag"
  | "shit_wallet"
  | "done";

/**
 * End-of-hour celebration: staged reveal of HIT + SHIT bags and wallet winners.
 * Mounted sitewide so every visitor witnesses finalize + prize distribution.
 */
export default function HourCelebrate({
  payload,
  onClose,
}: {
  payload: HourSettlePayload;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("curtain");
  const [rain, setRain] = useState<"hit" | "shit" | "both" | null>("both");

  useEffect(() => {
    const steps: { p: Phase; t: number; rain?: typeof rain }[] = [
      { p: "curtain", t: 0, rain: "both" },
      { p: "hit_bag", t: 900, rain: "hit" },
      { p: "hit_wallet", t: 2200, rain: "hit" },
      { p: "shit_bag", t: 3800, rain: "shit" },
      { p: "shit_wallet", t: 5200, rain: "shit" },
      { p: "done", t: 6800, rain: "both" },
    ];
    const timers = steps.map(({ p, t, rain: r }) =>
      window.setTimeout(() => {
        setPhase(p);
        if (r) setRain(r);
      }, t)
    );
    try {
      if (navigator.vibrate) navigator.vibrate([20, 40, 20]);
    } catch {
      /* ignore */
    }
    return () => timers.forEach(clearTimeout);
  }, []);

  const showHit = phase !== "curtain";
  const showHitW = phase === "hit_wallet" || phase === "shit_bag" || phase === "shit_wallet" || phase === "done";
  const showShit = phase === "shit_bag" || phase === "shit_wallet" || phase === "done";
  const showShitW = phase === "shit_wallet" || phase === "done";

  const tweetText = useMemo(() => {
    return hourSettleTweet({
      hit: {
        symbol: payload.hit.symbol,
        handle: payload.hit.twitter,
        pct: payload.hit.pct,
        winner: payload.hit.winner,
        prize: payload.hit.prize,
      },
      shit: {
        symbol: payload.shit.symbol,
        handle: payload.shit.twitter,
        pct: payload.shit.pct,
        winner: payload.shit.winner,
        prize: payload.shit.prize,
      },
    });
  }, [payload]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const actionsReady = phase === "done" || showShitW;

  return (
    <div
      className="fixed inset-0 z-[300] flex items-end sm:items-center justify-center p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-6"
      role="dialog"
      aria-modal
      aria-label="Hour results — mission passed"
    >
      <button
        type="button"
        className="absolute inset-0 bg-black/80 backdrop-blur-sm"
        aria-label="Close"
        onClick={onClose}
      />
      {rain && <EmojiRain pack={rain} />}

      <div
        className="gta-hud-frame relative z-10 flex w-full max-w-md flex-col overflow-hidden rounded-xl border-2 border-neon/70 bg-[#0a0a0f] shadow-[0_0_60px_rgba(57,255,20,0.22),6px_6px_0_#050508] max-h-[calc(100dvh-1.5rem-env(safe-area-inset-bottom,0px))]"
        style={{ animation: "hourpop 0.4s ease-out both" }}
      >
        {/* Pinned header — GTA mission passed */}
        <div className="relative shrink-0 border-b-2 border-neon/35 bg-gradient-to-b from-neon/10 to-transparent px-4 pb-3 pt-4 text-center sm:px-5">
          <button
            type="button"
            onClick={onClose}
            className="absolute right-2 top-2 z-10 flex h-11 w-11 items-center justify-center rounded-lg text-[#b8c7bc] hover:bg-white/5 hover:text-[#fff8e7]"
            aria-label="Close"
          >
            <span className="text-2xl leading-none" aria-hidden>
              ×
            </span>
          </button>
          <div
            className="inline-flex items-center justify-center gap-2"
            style={{ animation: "hourglow 1.6s ease-in-out infinite" }}
          >
            <EmojiIcon size={26}>🎯</EmojiIcon>
            <EmojiIcon size={26}>💀</EmojiIcon>
          </div>
          <h2 className="mt-1 font-orbitron text-lg font-black uppercase tracking-[0.18em] text-neon gta-led-glow sm:text-xl">
            Mission passed
          </h2>
          <p className="gta-mission-strip mt-0.5 text-[9px] text-[#fff8e7]/90">
            Public finalize
          </p>
          <p className="mt-1 font-mono text-xs text-[#b8c7bc]">
            {payload.hourLabel || payload.utcHour}
          </p>
          {/* RESPECT + reward callout */}
          <div className="mx-auto mt-2.5 inline-flex max-w-full items-center gap-2 border border-neon/50 bg-black/60 px-3 py-1.5">
            <span className="font-orbitron text-[10px] font-black uppercase tracking-[0.2em] text-neon">
              Respect +
            </span>
            <span className="h-3 w-px bg-neon/40" aria-hidden />
            <span className="font-led text-sm font-black tabular-nums text-[#fff8e7] gta-led-glow">
              {fmtAmt(
                (payload.hit.prize || 0) +
                  (payload.shit.prize || 0) +
                  (payload.hit.fee || 0) +
                  (payload.shit.fee || 0)
              )}
            </span>
            <span className="font-orbitron text-[9px] uppercase tracking-wider text-[#b8c7bc]">
              ${SHIT_SYMBOL}
            </span>
          </div>
        </div>

        {/* Scrollable body */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5">
          {phase === "curtain" && (
            <div className="flex flex-col items-center gap-3 py-6">
              <EmojiIcon size={36} className="animate-spin" label="Revealing">
                💫
              </EmojiIcon>
              <p className="text-sm text-[#b8c7bc]">
                Finalizing · distributing prizes…
              </p>
            </div>
          )}

          {showHit && (
            <WinnerBlock kind="hit" data={payload.hit} showWallet={showHitW} />
          )}
          {showShit && (
            <WinnerBlock kind="shit" data={payload.shit} showWallet={showShitW} />
          )}
        </div>

        {/* Pinned footer actions — always reachable */}
        <div className="shrink-0 space-y-2 border-t-2 border-neon/25 bg-[#0a0a0f] px-4 py-3 sm:px-5">
          {actionsReady ? (
            <>
              <a
                href={`https://x.com/intent/tweet?text=${encodeURIComponent(tweetText)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-neon text-sm font-bold text-black hover:brightness-110"
              >
                <XLogo size={15} className="text-black" />
                Brag on X
              </a>
              <div className="grid grid-cols-2 gap-2">
                <Link
                  href="/play"
                  className="flex min-h-11 items-center justify-center rounded-xl border border-neon/50 bg-neon/10 text-sm font-bold text-neon hover:bg-neon/20"
                  onClick={onClose}
                >
                  Play next →
                </Link>
                <Link
                  href={`/play/${encodeURIComponent(payload.utcHour)}`}
                  className="flex min-h-11 items-center justify-center rounded-xl border border-white/25 text-sm text-[#fff8e7]/90 hover:bg-zinc-900"
                  onClick={onClose}
                >
                  Full receipt
                </Link>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="flex min-h-11 w-full items-center justify-center text-sm text-[#b8c7bc] hover:text-[#fff8e7]"
              >
                Close
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="flex min-h-11 w-full items-center justify-center text-sm text-[#b8c7bc] hover:text-[#fff8e7]"
            >
              Skip
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const LS_KEY = "tokenshit_hour_celebrate_v1";

function seenKey(hour: string) {
  return `${LS_KEY}:${hour}`;
}

export function markHourCelebrated(hour: string) {
  try {
    localStorage.setItem(seenKey(hour), "1");
  } catch {
    /* ignore */
  }
}

export function wasHourCelebrated(hour: string) {
  try {
    return localStorage.getItem(seenKey(hour)) === "1";
  } catch {
    return false;
  }
}

/** Map /api/day/prev JSON → celebration payload */
export function settleToPayload(data: {
  utcDay?: string;
  utcHour?: string;
  hourLabel?: string;
  round?: Record<string, unknown> | null;
  hitMeta?: { name?: string; symbol?: string; logo?: string; twitter?: string | null } | null;
  shitMeta?: { name?: string; symbol?: string; logo?: string; twitter?: string | null } | null;
  hitVrf?: VrfRecord | null;
  shitVrf?: VrfRecord | null;
  meta?: { hitVrf?: VrfRecord; shitVrf?: VrfRecord } | null;
}): HourSettlePayload | null {
  const r = data.round;
  if (!r || String(r.status) !== "settled") return null;
  const hour = String(data.utcHour || data.utcDay || "");
  if (!hour) return null;
  if (!data.hitVrf && data.meta?.hitVrf) data.hitVrf = data.meta.hitVrf;
  if (!data.shitVrf && data.meta?.shitVrf) data.shitVrf = data.meta.shitVrf;
  return {
    utcHour: hour,
    hourLabel: data.hourLabel,
    hit: {
      assetId: r.hitAssetId ? String(r.hitAssetId) : null,
      symbol: String(data.hitMeta?.symbol || r.hitAssetId || ""),
      name: String(data.hitMeta?.name || ""),
      logo: String(data.hitMeta?.logo || ""),
      twitter:
        data.hitMeta?.twitter ||
        knownTokenX(r.hitAssetId ? String(r.hitAssetId) : "", data.hitMeta?.symbol) ||
        null,
      pct: r.hitPct != null ? Number(r.hitPct) : null,
      winner: r.hitWinner ? String(r.hitWinner) : null,
      prize: r.hitPrize != null ? Number(r.hitPrize) : null,
      fee: r.hitFee != null ? Number(r.hitFee) : null,
      sig: r.hitSig ? String(r.hitSig) : null,
      vrf: (data.hitVrf as VrfRecord) || null,
    },
    shit: {
      assetId: r.shitAssetId ? String(r.shitAssetId) : null,
      symbol: String(data.shitMeta?.symbol || r.shitAssetId || ""),
      name: String(data.shitMeta?.name || ""),
      logo: String(data.shitMeta?.logo || ""),
      twitter:
        data.shitMeta?.twitter ||
        knownTokenX(r.shitAssetId ? String(r.shitAssetId) : "", data.shitMeta?.symbol) ||
        null,
      pct: r.shitPct != null ? Number(r.shitPct) : null,
      winner: r.shitWinner ? String(r.shitWinner) : null,
      prize: r.shitPrize != null ? Number(r.shitPrize) : null,
      fee: r.shitFee != null ? Number(r.shitFee) : null,
      sig: r.shitSig ? String(r.shitSig) : null,
      vrf: (data.shitVrf as VrfRecord) || null,
    },
  };
}

/**
 * Watches hour close → polls prev settle → opens celebration once.
 */
export function useHourCelebrate(opts: {
  nextCloseAt?: string | null;
  currentHour?: string | null;
  enabled?: boolean;
}) {
  const [payload, setPayload] = useState<HourSettlePayload | null>(null);
  const [waiting, setWaiting] = useState(false);

  const tryFetch = useCallback(async (closedHour: string) => {
    if (wasHourCelebrated(closedHour)) return null;
    const res = await fetch(`/api/day/${encodeURIComponent(closedHour)}`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = await res.json();
    return settleToPayload(data);
  }, []);

  useEffect(() => {
    if (opts.enabled === false) return;
    // On mount: if previous hour settled and not seen, celebrate
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/day/prev", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const p = settleToPayload(data);
        if (!p || cancelled) return;
        if (wasHourCelebrated(p.utcHour)) return;
        // Only auto-show if settled recently (within ~50 min of hour end — full next hour window)
        const endMs = Date.parse(
          p.utcHour.includes("T")
            ? p.utcHour + ":00:00.000Z"
            : p.utcHour + "T00:00:00.000Z"
        );
        const hourEnd = endMs + 60 * 60 * 1000;
        if (Date.now() - hourEnd > 50 * 60 * 1000) {
          markHourCelebrated(p.utcHour);
          return;
        }
        setPayload(p);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (opts.enabled === false || !opts.nextCloseAt) return;
    const closeAt = Date.parse(opts.nextCloseAt);
    if (!Number.isFinite(closeAt)) return;

    const ms = closeAt - Date.now();
    if (ms > 2 * 60 * 60 * 1000) return;

    // Capture the hour that is about to end (not the next one after rollover)
    const closingHour =
      opts.currentHour ||
      new Date(closeAt - 60_000).toISOString().slice(0, 13);

    const startWait = Math.max(0, ms + 1500); // slight delay past :00 for cron
    let poll: number | null = null;
    const t = window.setTimeout(() => {
      setWaiting(true);
      let tries = 0;
      poll = window.setInterval(async () => {
        tries += 1;
        try {
          const p = await tryFetch(closingHour);
          if (p) {
            setPayload(p);
            setWaiting(false);
            if (poll != null) clearInterval(poll);
            return;
          }
          // also try "prev" alias
          const res = await fetch("/api/day/prev", { cache: "no-store" });
          if (res.ok) {
            const data = await res.json();
            const p2 = settleToPayload(data);
            if (p2 && !wasHourCelebrated(p2.utcHour)) {
              setPayload(p2);
              setWaiting(false);
              if (poll != null) clearInterval(poll);
              return;
            }
          }
        } catch {
          /* retry */
        }
        if (tries >= 30) {
          setWaiting(false);
          if (poll != null) clearInterval(poll);
          try {
            window.dispatchEvent(
              new CustomEvent("tokenshit:settle-timeout", {
                detail: { hour: closingHour },
              })
            );
          } catch {
            /* */
          }
        }
      }, 4000);
    }, startWait);

    return () => {
      clearTimeout(t);
      if (poll != null) clearInterval(poll);
    };
  }, [opts.nextCloseAt, opts.currentHour, opts.enabled, tryFetch]);

  const dismiss = useCallback(() => {
    if (payload) markHourCelebrated(payload.utcHour);
    setPayload(null);
    setWaiting(false);
  }, [payload]);

  return { payload, waiting, dismiss, setPayload };
}
