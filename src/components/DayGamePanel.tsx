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
        .then((r) => (r.ok ? r.json() : null))
        .then((bd) => {
          if (!bd) return;
          const s = Number(bd.sol);
          const n = Number(bd.shit ?? bd.tokenshit ?? bd.balance);
          if (Number.isFinite(s)) setSolBalUi(s);
          if (Number.isFinite(n)) setShitBalUi(n);
        })
        .catch(() => {});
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
          if (br.ok) {
            const bd = await br.json();
            const n = Number(bd.ui ?? bd.balance ?? bd.shit);
            if (Number.isFinite(n)) have = n;
          }
        } catch {
          /* */
        }
      }
      if (have != null && have < minBal) {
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
      className="flex h-full min-h-0 flex-col"
      onPointerDown={() => sfx.unlock()}
    >
      {/* HUD — GTA mission-briefing frame */}
      <div className="gta-hud-frame shrink-0 border border-neon/35 bg-[#0c0c14]/90 mx-0.5 mt-0.5">
        <div className="border-b border-neon/25 bg-neon/5 px-3 py-1">
          <p className="gta-mission-strip text-center text-[9px]">
            Mission · Hit / Shit hour
          </p>
        </div>
        <div className="flex items-end justify-between gap-3 px-3 py-2">
          <div>
            <div className="font-orbitron text-[9px] uppercase tracking-[0.18em] text-[#b8c7bc]">
              Prize this hour
            </div>
            <div className="font-led text-[1.65rem] font-black tabular-nums leading-none text-neon tracking-tight gta-led-glow">
              {fmt(
                status?.prize?.total ??
                  (hitPot + shitPot || DEFAULT_HOUR_PRIZE)
              )}
            </div>
          </div>
          <div className="text-right">
            <div className="font-orbitron text-[9px] uppercase tracking-wider text-[#b8c7bc]">
              {urgent ? "Closing" : "Closes"}
            </div>
            <div
              className={`font-led text-[1.65rem] font-black tabular-nums leading-none tracking-tight ${
                urgent
                  ? "text-amber-300 gta-led-glow-warn"
                  : "text-[#fff8e7] gta-led-glow"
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
          <div className="flex items-center gap-2 border-t border-white/10 px-3 py-1.5">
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
                <span className="truncate text-xs font-bold text-[#fff8e7]">
                  {L.hitting.symbol}
                </span>
                <span className="font-mono text-[11px] font-bold text-[#39ff14]">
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
                <span className="font-mono text-[11px] font-bold text-[#ff6b81]">
                  {fmtPct(L.shitting.pct)}
                </span>
                <span className="truncate text-xs font-bold text-[#fff8e7]">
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

      <div className="flex shrink-0 flex-wrap items-center justify-center gap-1.5 px-3 py-1.5">
        <span className="gta-stat-pill">
          <b className="font-led text-[11px] text-neon">{status?.stats?.players ?? 0}</b>
          <span className="text-[#b8c7bc]">playing</span>
        </span>
        <span className="gta-stat-pill">
          <b className="font-led text-[11px] text-[#fff8e7]">{status?.stats?.plays ?? 0}</b>
          <span className="text-[#b8c7bc]">picks</span>
        </span>
        <span
          className={`gta-stat-pill ${
            status?.mySides?.hit
              ? "border-neon/60 text-neon"
              : "border-white/15 text-[#b8c7bc]"
          }`}
        >
          {status?.mySides?.hit ? "UP ✓" : "UP"}
        </span>
        <span
          className={`gta-stat-pill ${
            status?.mySides?.shit
              ? "border-[#ff2d55]/60 text-[#ff6b81]"
              : "border-white/15 text-[#b8c7bc]"
          }`}
        >
          {status?.mySides?.shit ? "DOWN ✓" : "DOWN"}
        </span>
        {cart.length > 0 && (
          <span className="gta-stat-pill border-amber-400/50 text-amber-300">
            cart {cart.length}
          </span>
        )}
      </div>

      {authenticated &&
        wallet &&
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

      {authenticated &&
        wallet &&
        shitBalUi != null &&
        shitBalUi < (status?.minBalance ?? DEFAULT_MIN_BAL) &&
        !(solBalUi != null && solBalUi < 0.002) && (
          <div className="flex shrink-0 flex-col gap-1.5 border-y bg-neon/5 px-3 py-2">
            <p className="text-[11px] text-zinc-200 leading-snug">
              Need {(status?.minBalance ?? DEFAULT_MIN_BAL).toLocaleString()} ${SHIT_SYMBOL} held to play (have{" "}
              {fmt(shitBalUi)}).
            </p>
            <div className="flex gap-2">
              <Link
                href="/claim"
                className="flex-1 rounded-lg border border-neon/40 py-2 text-center text-[11px] font-bold text-neon"
              >
                Claim free
              </Link>
              <Link
                href="/swap"
                className="flex-1 rounded-lg bg-neon py-2 text-center text-[11px] font-bold text-black"
              >
                Buy
              </Link>
            </div>
          </div>
        )}

      {/* Side pills — arcade HUD controls */}
      <div className="shrink-0 px-3 py-2">
        <div className="grid grid-cols-2 gap-2 bg-[#050508] p-1.5 border border-white/10">
          <button
            type="button"
            onClick={() => setSideSafe("hit")}
            aria-pressed={side === "hit"}
            className={`cursor-hit flex min-h-11 items-center justify-center gap-1.5 border-2 font-orbitron text-sm font-black uppercase tracking-[0.12em] transition active:scale-[0.98] ${
              side === "hit"
                ? "border-neon bg-neon text-black shadow-[3px_3px_0_#0a0a0f,0_0_20px_rgba(57,255,20,0.35)]"
                : "border-neon/35 bg-transparent text-[#b8c7bc] hover:border-neon/60 hover:text-neon"
            }`}
          >
            <EmojiIcon size={16}>🎯</EmojiIcon>
            <span className="hidden min-[380px]:inline">UP · HIT</span>
            <span className="min-[380px]:hidden">UP</span>
          </button>
          <button
            type="button"
            onClick={() => setSideSafe("shit")}
            aria-pressed={side === "shit"}
            className={`cursor-shit flex min-h-11 items-center justify-center gap-1.5 border-2 font-orbitron text-sm font-black uppercase tracking-[0.12em] transition active:scale-[0.98] ${
              side === "shit"
                ? "border-[#ff2d55] bg-[#ff2d55] text-white shadow-[3px_3px_0_#0a0a0f,0_0_20px_rgba(255,45,85,0.35)]"
                : "border-[#ff2d55]/35 bg-transparent text-[#b8c7bc] hover:border-[#ff2d55]/60 hover:text-[#ff6b81]"
            }`}
          >
            <EmojiIcon size={16}>💀</EmojiIcon>
            <span className="hidden min-[380px]:inline">DOWN · SHIT</span>
            <span className="min-[380px]:hidden">DOWN</span>
          </button>
        </div>
      </div>

      {/* Bags */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 px-3 pt-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search…"
            className="min-h-10 w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-base text-white placeholder:text-zinc-600 focus:border-neon/40 focus:outline-none"
            enterKeyHint="search"
          />
          {myTotal > 0 && (
            <span className="shrink-0 rounded-full bg-neon/15 px-2 py-1 font-mono text-[10px] font-bold text-neon">
              you ×{myTotal}
            </span>
          )}
        </div>

        <div
          className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2 pb-6 ${
            side === "hit" ? "cursor-hit" : "cursor-shit"
          }`}
        >
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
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
                  className={`relative flex min-h-[5.5rem] flex-col items-center gap-0.5 rounded-2xl border p-2 transition active:scale-[0.97] disabled:opacity-55 ${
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
                  <span className="w-full truncate text-center text-[11px] font-bold text-zinc-100">
                    {m.symbol || m.name}
                  </span>
                  <span
                    className={`font-mono text-[13px] font-black tabular-nums leading-none ${
                      !pctKnown
                        ? "text-zinc-500"
                        : pctUp
                          ? "text-green-400"
                          : "text-red-400"
                    }`}
                  >
                    {fmtPct(pct)}
                  </span>
                  <span className="font-mono text-[9px] tabular-nums text-zinc-500">
                    ${fmtPrice(m.price)}
                  </span>
                  {(m.hitPlays || m.shitPlays) ? (
                    <span className="font-mono text-[8px] tabular-nums text-zinc-600">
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
            <div className="flex h-24 items-center justify-center text-sm text-[#b8c7bc]">
              {searching ? "…" : "No bags"}
            </div>
          )}
        </div>
      </div>

      {/* Lock HUD — opaque bar, neon top edge, cohesive nocturnal strip */}
      <div
        className={`gta-hud-frame shrink-0 space-y-2 border-t-2 px-3 pb-2.5 pt-2.5 ${
          justPlayed
            ? "border-neon bg-neon/10 lock-flash"
            : "border-neon bg-[#0a0a0f]"
        } shadow-[0_-12px_32px_rgba(0,0,0,0.55)]`}
      >
        <p className="gta-mission-strip text-center text-[8px] text-neon/80">
          Lock bar · Token$hit FM sync
        </p>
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
                <span className="truncate text-sm font-black text-[#fff8e7]">
                  {selected.symbol || selected.name}
                </span>
                <span
                  className={`border px-1 py-0.5 font-orbitron text-[9px] font-bold ${
                    side === "hit"
                      ? "border-neon/50 bg-neon/25 text-neon"
                      : "border-[#ff2d55]/50 bg-[#ff2d55]/20 text-[#ff6b81]"
                  }`}
                >
                  {sideLabel}
                </span>
                <span
                  className={`font-mono text-[11px] font-bold tabular-nums ${
                    selected.pct == null
                      ? "text-[#b8c7bc]"
                      : selected.pct >= 0
                        ? "text-neon"
                        : "text-[#ff6b81]"
                  }`}
                >
                  {fmtPct(selected.pct)}
                </span>
                <span className="font-mono text-[10px] text-[#b8c7bc]">
                  ${fmtPrice(selected.price)}
                </span>
              </div>
              <p className="font-mono text-[10px] text-white/75">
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
          <p className="text-center text-xs text-[#b8c7bc]">
            Tap bag to cart · double-tap to lock · 1 UP + 1 DOWN
          </p>
        )}

        {(err || msg || phase) && (
          <p
            className={`text-center text-[11px] font-medium ${
              err ? "text-[#ff6b81]" : msg ? "text-neon" : "text-[#b8c7bc]"
            }`}
          >
            {err || msg || phase}
          </p>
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
          className={`flex min-h-[3.25rem] w-full items-center justify-center gap-2 rounded-none border-2 font-orbitron text-sm font-black uppercase tracking-[0.14em] transition active:scale-[0.99] disabled:opacity-40 ${
            side === "hit"
              ? "cursor-hit border-black/40 bg-neon text-black shadow-[3px_3px_0_#050508,0_0_28px_rgba(57,255,20,0.35)]"
              : "cursor-shit border-black/40 bg-[#ff2d55] text-white shadow-[3px_3px_0_#050508,0_0_28px_rgba(255,45,85,0.35)]"
          }`}
        >
          {busy && (
            <EmojiIcon size={16} className="animate-spin">
              💫
            </EmojiIcon>
          )}
          {cta}
        </button>

        <p className="text-center font-mono text-[9px] text-[#b8c7bc]">
          FREE · correct picks split{" "}
          {fmt(status?.prize?.total ?? DEFAULT_HOUR_PRIZE)} ${SHIT_SYMBOL}/hr
          {(status?.prize?.jackpot || 0) > 0
            ? ` · jackpot +${fmt(status!.prize!.jackpot)}`
            : ""}
          {status?.streak
            ? ` · streak ${status.streak.hours}/${status.streak.need} · win +${fmt(status.streak.bonus)}`
            : ""}
          {" · "}
          <Link href={HOUR_PRODUCT.winnersPath} className="text-[#fff8e7]/80">
            winners
          </Link>
          {" · "}
          <a
            href={playPotPortfolioUrl()}
            target="_blank"
            rel="noopener noreferrer"
            className="text-white/75"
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
