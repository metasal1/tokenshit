"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import {
  useWallets,
  useSignAndSendTransaction,
  useSignTransaction,
} from "@privy-io/react-auth/solana";
import { pickSolanaAddress } from "@/lib/privy-identity";
import { useSafeLogin } from "@/hooks/useSafeLogin";
import {
  SHIT_SYMBOL,
  PLAY_POT_ADDRESS,
  playPotPortfolioUrl,
} from "@/lib/shit-token";
import {
  b64ToBytes,
  friendlySolanaSendError,
  sendWithPrivyFallback,
} from "@/lib/solana-send";
import Link from "next/link";
import { EmojiIcon } from "@/components/EmojiIcon";
import { TokenMark } from "@/components/TokenMark";
import { HOUR_PRODUCT, PLAY_PRODUCT } from "@/lib/hour-product";
import { knownTokenX } from "@/lib/token-x-copy";
import { repairLogoUrl } from "@/lib/token-logos";
import { sfx } from "@/lib/sfx";

const PLAY_STAKE = 0; // free play
const DEFAULT_MAX_PICKS = 2;
const DEFAULT_MIN_BAL = 2_000;
const DEFAULT_HOUR_PRIZE = 30_000;

function fmtPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const s = n >= 0 ? `+${n.toFixed(1)}` : n.toFixed(1);
  return `${s}%`;
}

type Major = {
  assetId: string;
  name: string;
  symbol: string;
  logo: string;
  mint?: string | null;
  twitter?: string | null;
  price: number;
  pct?: number | null;
  openPrice?: number | null;
  hitPlays?: number;
  shitPlays?: number;
};

type Leader = {
  assetId: string;
  name: string;
  symbol: string;
  logo: string;
  mint?: string | null;
  openPrice: number;
  price: number;
  pct: number;
  volume24h: number;
};

type MyTicket = { assetId: string; side: "hit" | "shit"; tickets: number };

type DayStatus = {
  enabled: boolean;
  utcDay: string;
  utcHour?: string;
  msToClose: number;
  nextCloseAt: string;
  stakeAmount: number;
  freePlay?: boolean;
  maxPicks?: number;
  maxPerSide?: number;
  mySides?: { hit?: number; shit?: number };
  minBalance?: number;
  requireFollow?: boolean;
  prize?: { base: number; jackpot: number; total: number };
  streak?: { hours: number; need: number; bonus: number };
  funded?: boolean | null;
  treasuryPlay?: {
    ok: boolean;
    shit: number;
    sol: number;
    needShit: number;
    needSol: number;
    shitOk: boolean;
    solOk: boolean;
    code?: string | null;
  } | null;
  multiTicket?: boolean;
  houseSpark?: {
    enabled?: boolean;
    hourAmount?: number;
    dayCap?: number;
    seeded?: number;
    status?: string | null;
    signature?: string | null;
  };
  round: { hitPot: number; shitPot: number; status: string } | null;
  stats: {
    hitStakes: number;
    shitStakes: number;
    hitTickets: number;
    shitTickets: number;
    hitPlayers?: number;
    shitPlayers?: number;
    players?: number;
    plays?: number;
  };
  leaders?: {
    hitting: Leader | null;
    shitting: Leader | null;
    topHit?: Leader[];
    topShit?: Leader[];
    stakesOnHitting?: number;
    stakesOnShitting?: number;
  } | null;
  majors: Major[];
  majorsCount: number;
  myTickets?: MyTicket[];
};

function fmt(n: number) {
  return n.toLocaleString(undefined, { maximumFractionDigits: 0 });
}

function fmtPrice(n: number | null | undefined) {
  if (n == null || !Number.isFinite(n) || n <= 0) return "—";
  if (n >= 1000)
    return n.toLocaleString(undefined, { maximumFractionDigits: 0 });
  if (n >= 1) return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (n >= 0.01)
    return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
  return n.toLocaleString(undefined, { maximumFractionDigits: 6 });
}

function fmtCountdown(ms: number) {
  if (ms <= 0) return "00:00";
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const mm = m % 60;
  const sec = s % 60;
  return `${String(mm).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

async function fetchTransferTx(
  wallet: string,
  opts?: { side?: string; symbol?: string; assetId?: string }
): Promise<string> {
  const res = await fetch("/api/day/build-transfer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      wallet,
      side: opts?.side,
      symbol: opts?.symbol,
      assetId: opts?.assetId,
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.transaction) {
    throw new Error(data.error || "Could not build play transfer");
  }
  return data.transaction as string;
}

type SearchHit = {
  assetId: string;
  name: string;
  symbol: string;
  logo: string;
  mint?: string | null;
};

function mapSearchResults(data: unknown): SearchHit[] {
  const root = data as { results?: unknown[]; assets?: unknown[] };
  const rows = (root.results || root.assets || []) as Record<string, unknown>[];
  const out: SearchHit[] = [];
  for (const row of rows) {
    const a = (row.asset as Record<string, unknown>) || row;
    const pv = (a.primaryVariant as Record<string, unknown>) || {};
    const market = (pv.market as Record<string, unknown>) || {};
    const assetId = String(a.assetId || a.id || row.assetId || "").trim();
    if (!assetId) continue;
    const mint = String(pv.mint || a.mint || "").trim() || null;
    const symbol = String(a.symbol || pv.symbol || "");
    out.push({
      assetId,
      name: String(a.name || pv.name || a.symbol || assetId),
      symbol,
      mint,
      logo: repairLogoUrl(String(a.imageUrl || market.logoURI || a.logo || ""), {
        mint,
        symbol,
        assetId,
      }),
    });
  }
  return out;
}

function toMajor(m: Major | SearchHit | Leader): Major {
  return {
    assetId: m.assetId,
    name: m.name,
    symbol: m.symbol,
    logo: m.logo,
    mint: "mint" in m ? (m as Major).mint : null,
    price: "price" in m ? Number((m as Major).price || 0) : 0,
    pct: "pct" in m ? ((m as Major).pct ?? null) : null,
    hitPlays: "hitPlays" in m ? (m as Major).hitPlays : 0,
    shitPlays: "shitPlays" in m ? (m as Major).shitPlays : 0,
  };
}

/**
 * Mobile-first play — less chrome, loud SFX, clear loop.
 */
export default function DayGamePanel({
  compactTitle: _c = false,
  dense: _d = false,
}: {
  compactTitle?: boolean;
  dense?: boolean;
} = {}) {
  const { ready, authenticated, getAccessToken, user } = usePrivy();
  const twitter = user?.twitter?.username || null;
  const { safeLogin } = useSafeLogin();
  const { wallets } = useWallets();
  const { signAndSendTransaction } = useSignAndSendTransaction();
  const { signTransaction } = useSignTransaction();
  const wallet = useMemo(
    () => pickSolanaAddress(wallets, user),
    [wallets, user]
  );

  const [status, setStatus] = useState<DayStatus | null>(null);
  const [q, setQ] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<Major | null>(null);
  const [cart, setCart] = useState<
    Array<{ assetId: string; side: "hit" | "shit"; symbol: string; name: string; logo: string }>
  >([]);
  const [side, setSide] = useState<"hit" | "shit">("hit");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [justPlayed, setJustPlayed] = useState(false);
  const [solBalUi, setSolBalUi] = useState<number | null>(null);
  const [shitBalUi, setShitBalUi] = useState<number | null>(null);
  const [shitBalErr, setShitBalErr] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const prevPots = useRef<{ hit: number; shit: number } | null>(null);
  const lastBagTap = useRef<{ id: string; t: number } | null>(null);
  const hourKeyRef = useRef<string | null>(null);

  const load = useCallback(() => {
    const w = wallet ? `?wallet=${encodeURIComponent(wallet)}` : "";
    const ac = new AbortController();
    const kill = setTimeout(() => ac.abort(), 20_000);
    fetch(`/api/day${w}`, { cache: "no-store", signal: ac.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`Play API ${r.status}`);
        return r.json();
      })
      .then((d) => {
        setStatus(d);
        setLoadErr(null);
        setLoading(false);
      })
      .catch((e) => {
        setLoading(false);
        setLoadErr(
          e?.name === "AbortError"
            ? "Play is slow right now — retry."
            : String(e?.message || e || "Could not load play")
        );
      })
      .finally(() => clearTimeout(kill));
    if (wallet) {
      fetch(`/api/wallet/balances?address=${encodeURIComponent(wallet)}`, {
        cache: "no-store",
      })
        .then(async (r) => {
          const bd: unknown = await r.json().catch(() => null);
          if (
            !r.ok ||
            !bd ||
            typeof bd !== "object" ||
            typeof (bd as { shit?: unknown }).shit !== "number" ||
            !Number.isFinite((bd as { shit: number }).shit)
          ) {
            setShitBalErr(true);
            return;
          }
          const data = bd as { sol?: unknown; shit: number };
          const s = Number(data.sol);
          if (Number.isFinite(s)) setSolBalUi(s);
          setShitBalUi(data.shit);
          setShitBalErr(false);
        })
        .catch(() => {
          setShitBalErr(true);
        });
    } else {
      setShitBalUi(null);
      setShitBalErr(false);
      setSolBalUi(null);
    }
  }, [wallet]);

  useEffect(() => {
    setMounted(true);
    load();
    const a = setInterval(load, 12_000);
    const b = setInterval(() => setTick((t) => t + 1), 1000);
    return () => {
      clearInterval(a);
      clearInterval(b);
    };
  }, [load]);

  useEffect(() => {
    const s = q.trim();
    if (s.length < 2) {
      setSearchHits([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    const t = window.setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(s)}&limit=24`, {
        cache: "no-store",
      })
        .then((r) => r.json())
        .then((d) => {
          if (alive) setSearchHits(mapSearchResults(d));
        })
        .catch(() => {
          if (alive) setSearchHits([]);
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, 280);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);

  const msLeft = useMemo(() => {
    if (!mounted || !status?.nextCloseAt) return 0;
    return Math.max(0, Date.parse(status.nextCloseAt) - Date.now());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.nextCloseAt, tick, mounted]);

  const countdown = useMemo(() => fmtCountdown(msLeft), [msLeft]);
  const urgent = msLeft > 0 && msLeft < 5 * 60 * 1000;

  useEffect(() => {
    if (!status?.round) return;
    const hit = status.round.hitPot || 0;
    const shit = status.round.shitPot || 0;
    const prev = prevPots.current;
    if (prev && (hit > prev.hit || shit > prev.shit)) {
      sfx.potUp();
    }
    prevPots.current = { hit, shit };
  }, [status?.round?.hitPot, status?.round?.shitPot]);

  useEffect(() => {
    if (!justPlayed) return;
    const t = window.setTimeout(() => setJustPlayed(false), 20_000);
    return () => clearTimeout(t);
  }, [justPlayed]);

  const myMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of status?.myTickets || []) {
      if (t.side !== side) continue;
      m.set(t.assetId, (m.get(t.assetId) || 0) + t.tickets);
    }
    return m;
  }, [status?.myTickets, side]);


  // New UTC hour → wipe cart + stale tickets so max resets
  useEffect(() => {
    const h = status?.utcHour || null;
    if (!h) return;
    if (hourKeyRef.current && hourKeyRef.current !== h) {
      setCart([]);
      setSelected(null);
      setJustPlayed(false);
      setMsg(null);
      setErr(null);
    }
    hourKeyRef.current = h;
  }, [status?.utcHour]);


  useEffect(() => {
    const ms = status?.msToClose;
    if (ms == null || ms > 2_000) return;
    const tmr = window.setTimeout(() => load(), Math.max(500, ms + 400));
    return () => window.clearTimeout(tmr);
  }, [status?.msToClose, load]);

  const myTotal = useMemo(() => {
    let n = 0;
    for (const t of status?.myTickets || []) n += t.tickets;
    return n;
  }, [status?.myTickets]);

  const bags = useMemo(() => {
    const list = status?.majors || [];
    const s = q.trim().toLowerCase();
    let out: Major[];
    if (s.length >= 2 && searchHits.length) {
      const byId = new Map(list.map((m) => [m.assetId, m]));
      out = searchHits.map((h) => byId.get(h.assetId) || toMajor(h));
    } else {
      out = [...list];
      if (s) {
        out = out.filter(
          (m) =>
            m.symbol.toLowerCase().includes(s) ||
            m.name.toLowerCase().includes(s) ||
            m.assetId.toLowerCase().includes(s)
        );
      }
    }
    // Always sort by hour % — HIT: best first · SHIT: worst first
    out.sort((a, b) => {
      const ap = a.pct;
      const bp = b.pct;
      const aNull = ap == null || !Number.isFinite(ap);
      const bNull = bp == null || !Number.isFinite(bp);
      if (aNull && bNull) {
        return (a.symbol || "").localeCompare(b.symbol || "");
      }
      if (aNull) return 1;
      if (bNull) return -1;
      if (side === "hit") {
        if (bp !== ap) return (bp as number) - (ap as number);
      } else {
        if (ap !== bp) return (ap as number) - (bp as number);
      }
      // tie-break: more plays, then symbol
      const playsA = (a.hitPlays || 0) + (a.shitPlays || 0);
      const playsB = (b.hitPlays || 0) + (b.shitPlays || 0);
      if (playsB !== playsA) return playsB - playsA;
      return (a.symbol || "").localeCompare(b.symbol || "");
    });
    return out;
  }, [status?.majors, q, side, searchHits]);

  function toggleCart(bag: Major) {
    sfx.tap();
    const playedAssets = new Set((status?.myTickets || []).map((x) => x.assetId));
    if (playedAssets.has(bag.assetId)) {
      setErr("Already played this token this hour");
      sfx.error();
      return;
    }
    setSelected(bag);
    setErr(null);
    setCart((prev) => {
      if (prev.some((c) => c.assetId === bag.assetId)) {
        return prev.filter((c) => c.assetId !== bag.assetId);
      }
      const sideUsed =
        (status?.mySides?.[side] || 0) +
        prev.filter((c) => c.side === side).length;
      if (sideUsed >= 1) {
        setErr(`Already have 1 ${side === "hit" ? "UP" : "DOWN"} this hour`);
        sfx.error();
        return prev;
      }
      return [
        ...prev,
        {
          assetId: bag.assetId,
          side,
          symbol: bag.symbol,
          name: bag.name,
          logo: bag.logo,
        },
      ];
    });
  }

  async function play(_bag?: Major | SearchHit | null) {
    if (busy) return;
    if (!authenticated || !ready) {
      safeLogin();
      return;
    }
    if (!wallet) {
      setErr("Link a Solana wallet to play");
      sfx.error();
      return;
    }
    if (!twitter) {
      setErr("Sign in with X — follow @Tokenshit_ required to Play");
      sfx.error();
      return;
    }
    if (status?.funded === false) {
      setErr(
        "Play payouts paused. Treasury needs more $TOKENSHIT and SOL."
      );
      sfx.error();
      return;
    }

    const maxP = status?.maxPicks ?? DEFAULT_MAX_PICKS;
    const minBal = status?.minBalance ?? DEFAULT_MIN_BAL;
    const playedAssets = new Set((status?.myTickets || []).map((x) => x.assetId));
    const remaining = Math.max(0, maxP - playedAssets.size);

    let queue = cart.filter((c) => !playedAssets.has(c.assetId));
    if (!queue.length && selected && !playedAssets.has(selected.assetId)) {
      queue = [
        {
          assetId: selected.assetId,
          side,
          symbol: selected.symbol,
          name: selected.name,
          logo: selected.logo,
        },
      ];
    }
    if (!queue.length) {
      setErr("Add 1 UP and/or 1 DOWN, then Lock");
      sfx.error();
      return;
    }
    if (queue.length > remaining) queue = queue.slice(0, remaining);
    if (remaining <= 0) {
      setErr("Used 1 UP and 1 DOWN this hour — wait for the next hour");
      sfx.error();
      return;
    }

    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      setPhase(
        queue.length > 1
          ? `Locking ${queue.length} free picks…`
          : "Locking free pick…"
      );
      let have: number | null = shitBalUi;
      if (have == null) {
        try {
          const br = await fetch(
            `/api/wallet/shit-balance?address=${encodeURIComponent(wallet)}`,
            { cache: "no-store" }
          );
          const bd: unknown = await br.json().catch(() => null);
          if (br.ok && bd && typeof bd === "object") {
            const n = Number(
              (bd as { ui?: unknown; balance?: unknown; shit?: unknown }).ui ??
                (bd as { balance?: unknown }).balance ??
                (bd as { shit?: unknown }).shit
            );
            if (Number.isFinite(n)) {
              have = n;
              setShitBalUi(n);
              setShitBalErr(false);
            }
          }
        } catch {
          /* */
        }
      }
      if (have == null) {
        setShitBalErr(true);
        throw new Error("Couldn't check $TOKENSHIT balance — retry");
      }
      if (have < minBal) {
        throw new Error(
          `Hold at least ${minBal.toLocaleString()} $${SHIT_SYMBOL} to play (have ${Math.floor(have).toLocaleString()}). Claim or buy — don't dump.`
        );
      }
      sfx.tap();
      const token = await getAccessToken();
      const res = await fetch("/api/day", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "x-privy-token": token || "",
        },
        body: JSON.stringify({
          wallet,
          picks: queue.map((q) => ({ assetId: q.assetId, side: q.side })),
          accessToken: token,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        lockedCount?: number;
        picksUsed?: number;
        maxPicks?: number;
  maxPerSide?: number;
  mySides?: { hit?: number; shit?: number };
        locked?: Array<{ ok?: boolean }>;
      };
      if (!res.ok) throw new Error(String(data.error || "Play failed"));
      const n = Number(data.lockedCount || 0);
      const used = Number(data.picksUsed || playedAssets.size + n);
      const max = Number(data.maxPicks || maxP);
      const left = Math.max(0, max - used);
      setMsg(
        n > 0
          ? `Locked ${n} free pick${n === 1 ? "" : "s"} · ${left} left this hour`
          : data.error || "Nothing locked"
      );
      setCart([]);
      setSelected(null);
      setPhase(null);
      setJustPlayed(n > 0);
      sfx.lock();
      if (side === "hit") sfx.hit();
      else sfx.shit();
      load();
    } catch (e) {
      setPhase(null);
      const raw = e instanceof Error ? e.message : String(e);
      setErr(
        /RPC HTTP 403|RPC HTTP 401|forbidden/i.test(raw)
          ? "Solana RPC blocked. Try Lock again."
          : /RPC HTTP 429|rate limit|RPC busy/i.test(raw)
            ? "Solana RPC busy. Wait a few seconds and Lock again."
            : raw
      );
      sfx.error();
    } finally {
      setBusy(false);
    }
  }

  function pickBag(m: Major | SearchHit | Leader) {
    sfx.unlock();
    setMsg(null);
    const bag = toMajor(m);
    const now = Date.now();
    const last = lastBagTap.current;
    if (last && last.id === bag.assetId && now - last.t < 380) {
      lastBagTap.current = null;
      void play(bag);
      return;
    }
    lastBagTap.current = { id: bag.assetId, t: now };
    toggleCart(bag);
  }


  function setSideSafe(next: "hit" | "shit") {
    sfx.unlock();
    if (next === "hit") sfx.sideUp();
    else sfx.sideDown();
    setSide(next);
  }

  if (!ready || loading || !status) {
    return (
      <div className="flex h-full min-h-[12rem] flex-col items-center justify-center gap-3 px-4">
        {loadErr ? (
          <>
            <p className="text-center text-sm text-red-400">{loadErr}</p>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                setLoadErr(null);
                load();
              }}
              className="min-h-11 rounded-xl bg-neon px-5 text-sm font-bold text-black"
            >
              Retry Play
            </button>
          </>
        ) : (
          <EmojiIcon size={28} className="animate-spin opacity-90">
            💫
          </EmojiIcon>
        )}
      </div>
    );
  }

  const hitPot = status.round?.hitPot || 0;
  const shitPot = status.round?.shitPot || 0;
  const L = status.leaders;
  const myOnSelected = selected ? myMap.get(selected.assetId) || 0 : 0;
  const sideLabel = side === "hit" ? "UP" : "DOWN";
  const potForSide = side === "hit" ? hitPot : shitPot;

  const playedN = new Set((status?.myTickets || []).map((x) => x.assetId)).size;
  const maxPui = status?.maxPicks ?? DEFAULT_MAX_PICKS;
  const cartN = cart.length;
  const cta = busy
    ? phase || "Working…"
    : !authenticated
      ? "Login to play"
      : status?.funded === false
        ? "Payouts paused"
        : cartN > 0
        ? `Lock ${cartN} free pick${cartN === 1 ? "" : "s"} · ${sideLabel}`
        : playedN >= maxPui
          ? "Max 1 UP + 1 DOWN this hour"
          : "Tap 1 UP + 1 DOWN then Lock";

  return (
    <div
      className="flex min-h-0 flex-col md:h-full md:overflow-hidden"
      onPointerDown={() => sfx.unlock()}
    >
      {/* HUD — no card chrome */}
      <div className="shrink-0">
        <div className="flex items-end justify-between gap-2 px-3 py-1 md:gap-3 md:py-2">
          <div>
            <div className="font-orbitron text-[8px] uppercase tracking-[0.18em] text-zinc-500 md:text-[9px]">
              Prize this hour
            </div>
            <div className="font-led text-[1.25rem] font-black tabular-nums leading-none text-neon tracking-tight md:text-[1.65rem]">
              {fmt(
                status?.prize?.total ??
                  (hitPot + shitPot || DEFAULT_HOUR_PRIZE)
              )}
            </div>
          </div>
          <div className="text-right">
            <div className="font-orbitron text-[8px] uppercase tracking-wider text-zinc-500 md:text-[9px]">
              {urgent ? "Closing" : "Closes"}
            </div>
            <div
              className={`font-led text-[1.25rem] font-black tabular-nums leading-none tracking-tight md:text-[1.65rem] ${
                urgent ? "text-amber-300" : "text-white"
              }`}
            >
              {countdown}
            </div>
          </div>
        </div>

        {status?.funded === false && (
          <div className="border-t border-amber-400/40 bg-amber-500/15 px-3 py-2">
            <p className="text-[11px] font-semibold text-amber-100 leading-snug">
              Play payouts paused. House needs{" "}
              {status.treasuryPlay && !status.treasuryPlay.shitOk
                ? `${status.treasuryPlay.needShit.toLocaleString()} $TOKENSHIT`
                : ""}
              {status.treasuryPlay &&
              !status.treasuryPlay.shitOk &&
              !status.treasuryPlay.solOk
                ? " and "
                : ""}
              {status.treasuryPlay && !status.treasuryPlay.solOk
                ? `${status.treasuryPlay.needSol} SOL`
                : ""}
              {!status.treasuryPlay ? "more $TOKENSHIT and SOL" : ""}. Locks are off until refill.
            </p>
          </div>
        )}

        {/* one-line leaders */}
        {(L?.hitting || L?.shitting) && (
          <div className="flex items-center gap-2 border-t border-white/5 px-3 py-0.5 md:py-1.5">
            {L?.hitting && (
              <button
                type="button"
                onClick={() => {
                  setSideSafe("hit");
                  pickBag(L.hitting!);
                }}
                className="flex min-w-0 flex-1 items-center gap-1.5"
              >
                <TokenMark
                  logo={L.hitting.logo}
                  symbol={L.hitting.symbol}
                  mint={L.hitting.mint}
                  assetId={L.hitting.assetId}
                  size={20}
                  href={null}
                />
                <span className="truncate text-xs font-bold text-white">
                  {L.hitting.symbol}
                </span>
                <span className="font-mono text-[11px] font-bold text-green-400">
                  {fmtPct(L.hitting.pct)}
                </span>
              </button>
            )}
            {L?.shitting && (
              <button
                type="button"
                onClick={() => {
                  setSideSafe("shit");
                  pickBag(L.shitting!);
                }}
                className="flex min-w-0 flex-1 items-center justify-end gap-1.5"
              >
                <span className="font-mono text-[11px] font-bold text-red-400">
                  {fmtPct(L.shitting.pct)}
                </span>
                <span className="truncate text-xs font-bold text-white">
                  {L.shitting.symbol}
                </span>
                <TokenMark
                  logo={L.shitting.logo}
                  symbol={L.shitting.symbol}
                  mint={L.shitting.mint}
                  assetId={L.shitting.assetId}
                  size={20}
                  href={null}
                />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-2.5 gap-y-0.5 bg-transparent px-3 py-0.5 font-mono text-[10px] text-zinc-400 md:gap-x-3 md:gap-y-1 md:py-1.5 md:text-[11px]">
        <span>
          <b className="text-neon">{status?.stats?.players ?? 0}</b> playing
        </span>
        <span className="text-zinc-600">·</span>
        <span>
          <b className="text-zinc-200">{status?.stats?.plays ?? 0}</b> picks
        </span>
        <span className="text-zinc-600">·</span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className={`rounded-md px-1.5 py-0.5 font-orbitron text-[9px] font-bold uppercase tracking-wide ${
              status?.mySides?.hit
                ? "bg-neon/25 text-neon"
                : "bg-zinc-800 text-zinc-500"
            }`}
          >
            {status?.mySides?.hit ? "UP ✓" : "UP"}
          </span>
          <span
            className={`rounded-md px-1.5 py-0.5 font-orbitron text-[9px] font-bold uppercase tracking-wide ${
              status?.mySides?.shit
                ? "bg-red-500/25 text-red-300"
                : "bg-zinc-800 text-zinc-500"
            }`}
          >
            {status?.mySides?.shit ? "DOWN ✓" : "DOWN"}
          </span>
        </span>
        {cart.length > 0 && (
          <>
            <span className="text-zinc-600">·</span>
            <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
              cart {cart.length}
            </span>
          </>
        )}
      </div>

      {/* Paid-play only: free / gasless rounds do not spend user SOL for fees. */}
      {authenticated &&
        wallet &&
        !(status?.freePlay ?? true) &&
        solBalUi != null &&
        solBalUi < 0.002 && (
          <div className="flex shrink-0 flex-col gap-1.5 border-y bg-amber-500/10 px-3 py-2">
            <p className="text-[11px] text-amber-100 leading-snug">
              <b className="text-amber-300">Low SOL</b> — need ~0.01 SOL for
              play fees
              {solBalUi != null ? ` (have ${solBalUi.toFixed(4)})` : ""}.
            </p>
            <div className="flex gap-2">
              <Link
                href="/claim"
                className="flex-1 rounded-lg border border-amber-400/40 bg-amber-500/15 py-2 text-center text-[11px] font-bold text-amber-100"
              >
                Love gas (free plays)
              </Link>
              <Link
                href="/swap"
                className="flex-1 rounded-lg bg-neon py-2 text-center text-[11px] font-bold text-black"
              >
                Buy SOL / SHIT
              </Link>
            </div>
          </div>
        )}

      {/* Always surface hold requirement before Lock — never gated behind Low SOL. */}
      {authenticated && wallet && shitBalErr && shitBalUi == null && (
        <div className="relative z-20 flex shrink-0 items-center justify-between gap-2 border-y border-zinc-700/80 bg-[#0a0a0f] px-3 py-1.5 md:py-2">
          <p className="text-[11px] text-[#fff8e7]/80 leading-snug">
            Couldn&apos;t check ${SHIT_SYMBOL} balance
          </p>
          <button
            type="button"
            onClick={() => load()}
            className="shrink-0 rounded-md border border-[#39ff14]/40 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-[#39ff14] hover:bg-[#39ff14]/10"
          >
            Retry
          </button>
        </div>
      )}
      {authenticated &&
        wallet &&
        shitBalUi != null &&
        shitBalUi < (status?.minBalance ?? DEFAULT_MIN_BAL) && (
          <div className="relative z-20 flex shrink-0 flex-col gap-1 border-y border-neon/35 bg-[#0a0a0f] px-3 py-1.5 shadow-[0_0_0_1px_rgba(57,255,20,0.12)] md:gap-1.5 md:py-2">
            <p className="text-[11px] text-[#fff8e7] leading-snug">
              Need {(status?.minBalance ?? DEFAULT_MIN_BAL).toLocaleString()} ${SHIT_SYMBOL} held to play (have{" "}
              {fmt(shitBalUi)}).
            </p>
            <div className="flex gap-2">
              <Link
                href="/claim"
                className="flex-1 rounded-lg border border-neon/40 py-1.5 text-center text-[11px] font-bold text-neon md:py-2"
              >
                Claim free
              </Link>
              <Link
                href="/swap"
                className="flex-1 rounded-lg bg-neon py-1.5 text-center text-[11px] font-bold text-black md:py-2"
              >
                Buy
              </Link>
            </div>
          </div>
        )}

      {/* Side pills */}
      <div className="shrink-0 px-3 py-1 md:py-2">
        <div className="grid grid-cols-2 gap-1 rounded-2xl bg-zinc-950 p-0.5 md:gap-1.5 md:p-1">
          <button
            type="button"
            onClick={() => setSideSafe("hit")}
            className={`cursor-hit flex min-h-8 items-center justify-center gap-1 rounded-xl font-orbitron text-xs font-black md:min-h-11 md:gap-1.5 md:text-sm ${
              side === "hit"
                ? "bg-neon text-black shadow-[0_0_20px_rgba(57,255,20,0.35)]"
                : "text-zinc-500"
            }`}
          >
            <EmojiIcon size={16}>🎯</EmojiIcon> UP
          </button>
          <button
            type="button"
            onClick={() => setSideSafe("shit")}
            className={`cursor-shit flex min-h-8 items-center justify-center gap-1 rounded-xl font-orbitron text-xs font-black md:min-h-11 md:gap-1.5 md:text-sm ${
              side === "shit"
                ? "bg-red-500 text-white shadow-[0_0_20px_rgba(239,68,68,0.35)]"
                : "text-zinc-500"
            }`}
          >
            <EmojiIcon size={16}>💀</EmojiIcon> DOWN
          </button>
        </div>
      </div>

      {/* Bags */}
      <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-hidden">
        <div className="flex shrink-0 flex-col gap-1 px-3 pt-1 md:gap-2 md:pt-2">
          <div className="flex items-center gap-2">
            <h2 className="shrink-0 font-orbitron text-[9px] font-bold uppercase tracking-[0.14em] text-neon md:text-[11px] md:tracking-[0.16em]">
              Pick your token
              <span className="text-zinc-500"> · </span>
              <span className="tabular-nums text-[#fff8e7]">
                {bags.length} bags
              </span>
            </h2>
            {myTotal > 0 && (
              <span className="shrink-0 rounded-full bg-neon/15 px-2 py-0.5 font-mono text-[10px] font-bold text-neon">
                you ×{myTotal}
              </span>
            )}
          </div>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search…"
            className="min-h-8 w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-base text-white placeholder:text-zinc-600 focus:border-neon/40 focus:outline-none md:min-h-10"
            enterKeyHint="search"
          />
        </div>

        <div
          className={`min-h-[22rem] px-3 py-1 pb-28 md:min-h-0 md:flex-1 md:overflow-y-auto md:overscroll-contain md:py-2 md:pb-6 ${
            side === "hit" ? "cursor-hit" : "cursor-shit"
          }`}
        >
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 md:grid-cols-5 md:gap-2 lg:grid-cols-6 xl:grid-cols-8">
            {bags.map((m) => {
              const inCart = cart.some((c) => c.assetId === m.assetId);
              const on =
                selected?.assetId === m.assetId || inCart;
              const pct = m.pct;
              const pctKnown = pct != null && Number.isFinite(pct);
              const pctUp = pctKnown && (pct as number) >= 0;
              const mine = myMap.get(m.assetId) || 0;
              const playedAny = (status?.myTickets || []).some(
                (t) => t.assetId === m.assetId
              );
              const cartSide = cart.find((c) => c.assetId === m.assetId)?.side;
              return (
                <button
                  key={m.assetId}
                  type="button"
                  disabled={busy || playedAny}
                  onClick={() => pickBag(m)}
                  title={
                    playedAny
                      ? "Already locked this hour"
                      : "Tap to add · double-tap to lock"
                  }
                  className={`relative flex min-h-[4.5rem] flex-col items-center gap-0.5 rounded-2xl border p-1.5 transition active:scale-[0.97] disabled:opacity-55 md:min-h-[5.5rem] md:p-2 ${
                    playedAny
                      ? "border-neon/35 bg-neon/5"
                      : on
                        ? side === "hit" || cartSide === "hit"
                          ? "border-green-400 bg-green-950/70 ring-2 ring-green-400/40 vote-pop"
                          : "border-red-400 bg-red-950/70 ring-2 ring-red-400/40 vote-pop"
                        : "border-zinc-800 bg-zinc-950/90 hover:border-zinc-600"
                  }`}
                >
                  <TokenMark
                    logo={m.logo}
                    symbol={m.symbol}
                    mint={m.mint}
                    assetId={m.assetId}
                    size={40}
                    href={null}
                  />
                  <span className="w-full truncate text-center text-[10px] font-bold text-zinc-100 md:text-[11px]">
                    {m.symbol || m.name}
                  </span>
                  <span
                    className={`font-mono text-[12px] font-black tabular-nums leading-none md:text-[13px] ${
                      !pctKnown
                        ? "text-zinc-500"
                        : pctUp
                          ? "text-green-400"
                          : "text-red-400"
                    }`}
                  >
                    {fmtPct(pct)}
                  </span>
                  <span className="hidden font-mono text-[9px] tabular-nums text-zinc-500 md:inline">
                    ${fmtPrice(m.price)}
                  </span>
                  {(m.hitPlays || m.shitPlays) ? (
                    <span className="hidden font-mono text-[8px] tabular-nums text-zinc-600 md:inline">
                      <span className="text-green-500/80">{m.hitPlays || 0}↑</span>
                      {" "}
                      <span className="text-red-400/80">{m.shitPlays || 0}↓</span>
                    </span>
                  ) : null}
                  {playedAny && (
                    <span className="absolute -right-1 -top-1 rounded-full bg-neon px-1.5 font-orbitron text-[9px] font-bold uppercase tracking-wide text-black">
                      Locked
                    </span>
                  )}
                  {!playedAny && mine > 0 && (
                    <span className="absolute -right-1 -top-1 rounded-full bg-neon px-1.5 font-mono text-[10px] font-bold text-black">
                      ×{mine}
                    </span>
                  )}
                  {!playedAny && inCart && (
                    <span
                      className={`absolute -left-1 -top-1 rounded-full px-1.5 font-orbitron text-[9px] font-bold uppercase ${
                        cartSide === "hit"
                          ? "bg-neon text-black"
                          : "bg-red-500 text-white"
                      }`}
                    >
                      {cartSide === "hit" ? "UP" : "DOWN"}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {!bags.length && (
            <div className="flex h-24 items-center justify-center text-sm text-zinc-600">
              {searching ? "…" : "No bags"}
            </div>
          )}
        </div>
      </div>

      {/* Lock HUD — opaque bar, neon top edge, no card bleed-through */}
      <div
        className={`sticky bottom-[var(--dock-h,3.5rem)] z-20 shrink-0 space-y-1.5 border-t-2 px-3 pb-1.5 pt-1.5 md:relative md:bottom-auto md:space-y-2 md:pb-2.5 md:pt-2.5 ${
          justPlayed
            ? "border-neon bg-neon/10 lock-flash"
            : "border-neon bg-[#0a0a0f]"
        } shadow-[0_-12px_32px_rgba(0,0,0,0.55)]`}
      >
        {selected ? (
          <div className="flex items-center gap-2.5">
            <TokenMark
              logo={selected.logo}
              symbol={selected.symbol}
              mint={selected.mint}
              assetId={selected.assetId}
              size={36}
              href={null}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-black text-white">
                  {selected.symbol || selected.name}
                </span>
                <span
                  className={`rounded px-1 py-0.5 font-orbitron text-[9px] font-bold ${
                    side === "hit"
                      ? "bg-neon/25 text-neon"
                      : "bg-red-500/25 text-red-300"
                  }`}
                >
                  {sideLabel}
                </span>
                <span
                  className={`font-mono text-[11px] font-bold tabular-nums ${
                    selected.pct == null
                      ? "text-zinc-500"
                      : selected.pct >= 0
                        ? "text-neon"
                        : "text-red-400"
                  }`}
                >
                  {fmtPct(selected.pct)}
                </span>
                <span className="font-mono text-[10px] text-zinc-500">
                  ${fmtPrice(selected.price)}
                </span>
              </div>
              <p className="font-mono text-[10px] text-zinc-600">
                FREE pick
                {myOnSelected ? ` · you ×${myOnSelected}` : ""}
                {" · "}
                {(status?.myTickets || []).length}/
                1 UP + 1 DOWN this hour
                {" · pot "}
                {fmt(potForSide)}
                {status?.houseSpark?.seeded
                  ? ` · spark ${fmt(status.houseSpark.seeded)}`
                  : ""}
              </p>
            </div>
          </div>
        ) : (
          <p className="text-center text-[11px] text-zinc-500 md:text-xs">
            Tap bag to cart · double-tap to lock · 1 UP + 1 DOWN
          </p>
        )}

        {(err || msg || phase) && (
          <div
            className={`relative z-30 rounded-md border px-2.5 py-1.5 text-center text-[11px] font-medium leading-snug shadow-[0_8px_24px_rgba(0,0,0,0.65)] md:py-2 ${
              err
                ? "border-red-400/55 bg-[#1a0808] text-red-200"
                : msg
                  ? "border-neon/45 bg-[#07140a] text-neon"
                  : "border-zinc-600/60 bg-[#0a0a0f] text-zinc-300"
            }`}
            role={err ? "alert" : "status"}
          >
            {err || msg || phase}
          </div>
        )}

        {justPlayed && !err && !busy && (
          <div className="flex gap-2">
            <a
              href={`https://x.com/intent/tweet?text=${encodeURIComponent(
                (() => {
                  const handle =
                    selected?.twitter ||
                    knownTokenX(selected?.assetId, selected?.symbol);
                  const tag = selected?.symbol
                    ? `$${String(selected.symbol).replace(/^\$/, "")}`
                    : "";
                  return `Locked ${sideLabel}${tag ? ` ${tag}` : ""}${
                    handle ? ` @${handle}` : ""
                  } on ${PLAY_PRODUCT.tweetName} @Tokenshit_ — FREE pick in the pot.\n\nhttps://tokenshit.com/play`;
                })()
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 rounded-xl border border-zinc-600 py-2.5 text-center text-xs font-semibold text-zinc-200 hover:border-neon"
            >
              Brag on X
            </a>
            <button
              type="button"
              onClick={() => {
                setJustPlayed(false);
                setMsg(null);
              }}
              className="flex-1 rounded-xl border border-neon/40 bg-neon/10 py-2.5 text-center text-xs font-bold text-neon"
            >
              Play again
            </button>
          </div>
        )}


        {cart.length > 0 && (
          <div className="flex flex-wrap gap-1.5 justify-center px-1">
            {cart.map((c) => (
              <button
                key={c.assetId}
                type="button"
                onClick={() =>
                  setCart((prev) => prev.filter((x) => x.assetId !== c.assetId))
                }
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                  c.side === "hit"
                    ? "border-neon/40 bg-neon/15 text-neon"
                    : "border-red-500/40 bg-red-500/15 text-red-300"
                }`}
              >
                <TokenMark
                  logo={c.logo}
                  symbol={c.symbol}
                  assetId={c.assetId}
                  size={14}
                  href={null}
                />
                {c.symbol} · {c.side === "hit" ? "UP" : "DOWN"} ×
              </button>
            ))}
          </div>
        )}

        <button
          type="button"
          disabled={
            busy ||
            !status.enabled ||
            status.funded === false ||
            (authenticated && cart.length === 0)
          }
          onClick={() => void play()}
          className={`flex min-h-[2.75rem] w-full items-center justify-center gap-2 rounded-none font-orbitron text-xs font-black uppercase tracking-wide transition active:scale-[0.99] disabled:opacity-40 md:min-h-[3.25rem] md:text-sm ${
            side === "hit"
              ? "cursor-hit bg-neon text-black shadow-[0_0_28px_rgba(57,255,20,0.35)]"
              : "cursor-shit bg-red-500 text-white shadow-[0_0_28px_rgba(239,68,68,0.35)]"
          }`}
        >
          {busy && (
            <EmojiIcon size={16} className="animate-spin">
              💫
            </EmojiIcon>
          )}
          {cta}
        </button>

        <p className="hidden text-center font-mono text-[9px] text-zinc-600 md:block">
          FREE · correct picks split{" "}
          {fmt(status?.prize?.total ?? DEFAULT_HOUR_PRIZE)} ${SHIT_SYMBOL}/hr
          {(status?.prize?.jackpot || 0) > 0
            ? ` · jackpot +${fmt(status!.prize!.jackpot)}`
            : ""}
          {status?.streak
            ? ` · streak ${status.streak.hours}/${status.streak.need} · win +${fmt(status.streak.bonus)}`
            : ""}
          {" · "}
          <Link href={HOUR_PRODUCT.winnersPath} className="text-zinc-400">
            winners
          </Link>
          {" · "}
          <a
            href={playPotPortfolioUrl()}
            target="_blank"
            rel="noopener noreferrer"
            className="text-zinc-500"
            title={PLAY_POT_ADDRESS}
          >
            pot
          </a>
        </p>

        {err && /claim|buy|balance|Need|SOL|\$TOKENSHIT|TOKENSHIT/i.test(err) && (
          <div className="flex gap-2">
            <Link
              href="/claim"
              className="flex-1 rounded-xl border border-zinc-700 py-2.5 text-center text-xs font-semibold text-zinc-200"
            >
              {/SOL|gas|fee/i.test(err) ? "Love gas" : "Claim"}
            </Link>
            <Link
              href="/swap"
              className="flex-1 rounded-xl bg-neon py-2.5 text-center text-xs font-bold text-black"
            >
              Buy
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
