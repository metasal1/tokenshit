"use client";

import { useCallback, useEffect, useState, startTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { EmojiIcon } from "@/components/EmojiIcon";
import { SHIT_SYMBOL } from "@/lib/shit-token";
import VrfProofLinks from "@/components/VrfProofLinks";
import type { VrfLink, VrfRecord } from "@/lib/day-vrf-links";
import { HOUR_PRODUCT } from "@/lib/hour-product";
import { TokenMark } from "@/components/TokenMark";

type Winner = {
  utcHour: string;
  hourLabel: string;
  settledAt: string | null;
  assetId: string | null;
  symbol: string;
  name: string;
  logo: string;
  pct: number | null;
  winner: string | null;
  winners?: Array<{
    wallet: string;
    tickets: number;
    amount: number;
    sig?: string | null;
  }>;
  prize: number;
  fee: number;
  pot: number;
  sig: string | null;
  unpaid?: boolean;
  payoutError?: string | null;
  vrf?: VrfRecord | null;
  vrfLink?: VrfLink | null;
};

function fmtPct(n: number | null) {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function shortAddr(w: string | null) {
  if (!w) return "Treasury";
  if (w.length < 12) return w;
  return `${w.slice(0, 4)}…${w.slice(-4)}`;
}

export default function WinnersBoard({
  initialSide = "hit",
}: {
  initialSide?: "hit" | "shit";
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const fromQuery = searchParams.get("side");
  const side: "hit" | "shit" =
    fromQuery === "shit" || fromQuery === "hit"
      ? fromQuery
      : initialSide === "shit"
        ? "shit"
        : "hit";

  const hit = side === "hit";
  const [rows, setRows] = useState<Winner[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const setSide = useCallback(
    (next: "hit" | "shit") => {
      const base =
        pathname === "/hitters" || pathname === "/shitters"
          ? "/winners"
          : pathname || "/winners";
      router.replace(`${base}?side=${next}`, { scroll: false });
    },
    [pathname, router]
  );

  useEffect(() => {
    let cancelled = false;
    startTransition(() => {
      setRows(null);
      setErr(null);
    });
    fetch(`/api/day/winners?side=${side}&limit=60`, { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "load failed");
        if (!cancelled) setRows(d.winners || []);
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [side]);

  return (
    <div className="mx-auto w-full max-w-lg px-3 sm:px-4 pt-4 pb-10 space-y-4">
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-3">
        <div className="flex items-center gap-2">
          <EmojiIcon size={28}>{hit ? "🎯" : "💀"}</EmojiIcon>
          <div>
            <p className="text-[10px] font-orbitron uppercase tracking-[0.2em] text-neon">
              {HOUR_PRODUCT.name}
            </p>
            <h1 className="text-xl sm:text-2xl font-bold text-white font-orbitron tracking-wide">
              Winners
            </h1>
          </div>
        </div>
        <p className="text-xs text-zinc-500">
          Past bags · pot split across winning tickets. Newest first.
        </p>

        <div className="flex rounded-xl border border-border overflow-hidden text-sm font-bold font-orbitron tracking-wide uppercase">
          <button
            type="button"
            onClick={() => setSide("hit")}
            className={`flex-1 min-h-11 inline-flex items-center justify-center gap-1.5 transition-colors ${
              hit
                ? "bg-green-600 text-white"
                : "bg-zinc-950 text-zinc-500 hover:text-zinc-300"
            }`}
          >
            <EmojiIcon size={18}>🎯</EmojiIcon>
            HIT
          </button>
          <button
            type="button"
            onClick={() => setSide("shit")}
            className={`flex-1 min-h-11 inline-flex items-center justify-center gap-1.5 transition-colors ${
              !hit
                ? "bg-red-600 text-white"
                : "bg-zinc-950 text-zinc-500 hover:text-zinc-300"
            }`}
          >
            <EmojiIcon size={18}>💀</EmojiIcon>
            SHIT
          </button>
        </div>

        <div className="flex flex-wrap gap-3 text-[11px]">
          <Link href={HOUR_PRODUCT.path} className="text-neon-blue hover:underline">
            ← {HOUR_PRODUCT.name}
          </Link>
          <Link
            href={HOUR_PRODUCT.prevPath}
            className="text-zinc-500 hover:text-white"
          >
            Last hour
          </Link>
        </div>
      </div>

      {err && (
        <p className="text-sm text-red-400 border border-red-900/40 rounded-lg px-3 py-2">
          {err}
        </p>
      )}

      {!rows && !err && (
        <div className="flex justify-center py-12">
          <EmojiIcon size={32} className="animate-spin opacity-80" label="Loading">
            💫
          </EmojiIcon>
        </div>
      )}

      {rows && rows.length === 0 && (
        <div className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-zinc-500">
          No settled {hit ? "HIT" : "SHIT"} winners yet. Play this round.
        </div>
      )}

      <div className="space-y-2">
        {rows?.map((w, i) => (
          <Link
            key={w.utcHour}
            href={`/play/${encodeURIComponent(w.utcHour)}`}
            className={`block rounded-xl border p-3 sm:p-4 transition-colors hover:bg-zinc-900/80 ${
              hit
                ? "border-green-900/40 bg-green-950/20"
                : "border-red-900/40 bg-red-950/20"
            }`}
          >
            <div className="flex items-center gap-3">
              <div className="text-xs font-mono text-zinc-600 w-6 shrink-0">
                #{i + 1}
              </div>
              <TokenMark
                logo={w.logo}
                symbol={w.symbol}
                assetId={w.assetId}
                size={40}
                href={null}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="font-bold text-white truncate">
                    {w.symbol}
                  </span>
                  <span
                    className={`font-mono text-sm shrink-0 ${
                      hit ? "text-green-400" : "text-red-400"
                    }`}
                  >
                    {fmtPct(w.pct)}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500 truncate">
                  {w.hourLabel || w.utcHour}
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="flex items-center justify-end gap-1.5">
                  {w.unpaid ? (
                    <span
                      className="inline-flex items-center rounded border border-amber-400/70 bg-[#0a0a0f] px-1.5 py-0.5 font-orbitron text-[9px] font-bold uppercase tracking-[0.18em] text-amber-300 shadow-[0_0_12px_rgba(251,191,36,0.25)]"
                      title={
                        w.payoutError
                          ? `UNPAID · ${w.payoutError.slice(0, 120)}`
                          : "Settled winner — payout signature missing"
                      }
                    >
                      UNPAID
                    </span>
                  ) : null}
                  <div className="text-xs font-mono text-neon">
                    {w.winners && w.winners.length > 1
                      ? `SPLIT · ${w.winners.length}`
                      : shortAddr(
                          w.winner && String(w.winner).startsWith("SPLIT")
                            ? null
                            : w.winner
                        )}
                  </div>
                </div>
                <div
                  className={`text-[10px] ${
                    w.unpaid ? "text-[#39ff14]" : "text-zinc-500"
                  }`}
                >
                  {w.prize > 0
                    ? `${w.prize.toLocaleString()} $${SHIT_SYMBOL}`
                    : "empty"}
                  {w.unpaid ? (
                    <span className="ml-1 font-orbitron uppercase tracking-wider text-[#fff8e7]/80">
                      · pending
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
            {w.winners && w.winners.length > 0 ? (
              <div className="mt-2 space-y-1 border-t border-white/5 pt-2">
                {w.winners.map((p) => (
                  <div
                    key={p.wallet}
                    className="flex items-center justify-between gap-2 font-mono text-[10px] text-zinc-500"
                  >
                    <span className="truncate text-zinc-400">
                      {shortAddr(p.wallet)}
                      {p.tickets > 1 ? ` ×${p.tickets}` : ""}
                    </span>
                    <span className="shrink-0 text-neon">
                      +{Number(p.amount || 0).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            ) : w.winner && !String(w.winner).startsWith("SPLIT") ? (
              <div className="mt-2 break-all border-t border-white/5 pt-2 font-mono text-[10px] text-zinc-600">
                {w.winner}
              </div>
            ) : null}
            {w.winners && w.winners.length > 1 ? (
              <div className="mt-2 border-t border-white/5 pt-2 font-mono text-[10px] text-zinc-600">
                Split by tickets · 75% pot · 25% house
              </div>
            ) : (w.vrf || w.vrfLink) && !((w.vrf as { mode?: string } | null | undefined)?.mode === "split") ? (
              <div
                className="mt-2 pt-2 border-t border-white/5"
                onClick={(e) => e.preventDefault()}
              >
                {w.vrf ? (
                  <VrfProofLinks vrf={w.vrf} />
                ) : w.vrfLink ? (
                  <a
                    href={w.vrfLink.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex items-center gap-1.5 text-xs font-mono text-neon-blue hover:underline"
                  >
                    🎲 VRF proof
                    {w.vrfLink.detail ? ` · ${w.vrfLink.detail}` : ""} →
                  </a>
                ) : null}
              </div>
            ) : null}
          </Link>
        ))}
      </div>
    </div>
  );
}
