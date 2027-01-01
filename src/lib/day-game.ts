/**
 * Hit / Shit of the Hour — free plays, snapshots, settlement.
 * Free mode: no stake. Fixed hourly prize from claims treasury (SHTy).
 * Round key = UTC hour `YYYY-MM-DDTHH` (stored in day_* tables as utc_day).
 */
import { tursoExecute } from "@/lib/turso";
import { PLAY_POT_ADDRESS } from "@/lib/shit-token";
import { rpc } from "@/lib/treasury";
import { repairLogoUrl } from "@/lib/token-logos";
import {
  DAY_GAME_MAX_PRIZE,
  capDayGamePrize,
  isUnpaidWinnerPayout,
  normalizePrizePool,
  resolveRetryPayoutAmount,
  roundHasUnpaidPayout,
} from "@/lib/day-game-prize";
import {
  AUTO_RETRY_MAX_PER_TICK,
  PAYOUT_CLAIM_TTL_MS,
  claimUpdateSucceeded,
  canAcquirePayoutClaim,
  isPayoutClaimActive,
  mergeWinnerChunkSig,
  parsePayoutClaim,
  remainingPayoutChunks,
  selectUnpaidRoundsForRetry,
  type WinnerPayoutRow,
} from "@/lib/day-game-payout";
import { logRpcFailure } from "@/lib/solana-rpc";
import {
  buildStaleClosedMeta,
  jackpotToCarryFromMeta,
  nextUtcHourKey,
  resolveStaleJackpotCarry,
  shouldSnapshotCloseOnSettle,
} from "@/lib/day-game-harden";

export {
  DAY_GAME_MAX_PRIZE,
  capDayGamePrize,
  isUnpaidWinnerPayout,
  normalizePrizePool,
  resolveRetryPayoutAmount,
  roundHasUnpaidPayout,
} from "@/lib/day-game-prize";
export {
  AUTO_RETRY_MAX_PER_TICK,
  PAYOUT_CLAIM_TTL_MS,
  canAcquirePayoutClaim,
  claimUpdateSucceeded,
  isPayoutClaimActive,
  mergeWinnerChunkSig,
  remainingPayoutChunks,
  selectUnpaidRoundsForRetry,
} from "@/lib/day-game-payout";
export {
  buildStaleClosedMeta,
  jackpotToCarryFromMeta,
  nextUtcHourKey,
  resolveStaleJackpotCarry,
  shouldSnapshotCloseOnSettle,
} from "@/lib/day-game-harden";

/** Legacy stake amount — free play uses 0 */
export const DAY_STAKE_AMOUNT = 0;
export const DAY_HOUSE_FEE_BPS = 0;
export const DAY_GAME_ENABLED = process.env.DAY_GAME_ENABLED !== "0";

/** Free Play of the Hour */
export const FREE_PLAY = process.env.PLAY_FREE !== "0";
/** 1 UP + 1 DOWN per wallet per UTC hour */
export const PLAY_MAX_PER_SIDE = 1;
/** Total slots = both sides (kept for API/UI that still read maxPicks) */
export const PLAY_MAX_PICKS = PLAY_MAX_PER_SIDE * 2;
/** Winning window: top N HIT % and bottom N SHIT % share the pot */
export const PLAY_WIN_WINDOW = 3;
/** Must still hold this much $TOKENSHIT (didn't dump claims) */
export const PLAY_MIN_BALANCE = Number(process.env.PLAY_MIN_BALANCE || 2_000);
/** Base prize each hour from SHTy; jackpot rolls on top if no winners */
export const HOUR_PRIZE = Number(process.env.PLAY_HOUR_PRIZE || 30_000);
/** @deprecated use DAY_GAME_MAX_PRIZE — alias kept for callers */
export const MAX_ROUND_PRIZE = DAY_GAME_MAX_PRIZE;
export const PLAY_REQUIRE_FOLLOW = process.env.PLAY_REQUIRE_FOLLOW !== "0";
/** Consecutive UTC hours of Play. Win that hour → extra SHTy bonus. */
export const PLAY_STREAK_HOURS = 5;
export const PLAY_STREAK_BONUS = Number(process.env.PLAY_STREAK_BONUS || 5_000);
/** SHTy must hold at least one hour prize before Play accepts locks */
export const PLAY_MIN_TREASURY_SHIT = Number(
  process.env.PLAY_MIN_TREASURY_SHIT || HOUR_PRIZE
);
/** SHTy SOL for prize sends. Claims gate is ~0.002; Play needs headroom. */
export const PLAY_MIN_TREASURY_SOL = Number(
  process.env.PLAY_MIN_TREASURY_SOL || 0.05
);

export type PlayTreasuryHealth = {
  ok: boolean;
  shit: number;
  sol: number;
  needShit: number;
  needSol: number;
  shitOk: boolean;
  solOk: boolean;
  /** True when balance RPC failed — payouts should still be attempted. */
  balanceCheckSkipped?: boolean;
  code:
    | "play_treasury_shit_low"
    | "play_treasury_sol_low"
    | "play_treasury_low"
    | null;
};

export async function playTreasuryHealth(): Promise<PlayTreasuryHealth> {
  const needShit = PLAY_MIN_TREASURY_SHIT;
  const needSol = PLAY_MIN_TREASURY_SOL;
  try {
    const { getTreasuryBalances } = await import("@/lib/treasury");
    const bal = await getTreasuryBalances();
    const shitOk = Number(bal.shit) >= needShit;
    const solOk = Number(bal.sol) >= needSol;
    const ok = shitOk && solOk;
    let code: PlayTreasuryHealth["code"] = null;
    if (!ok) {
      if (!shitOk && !solOk) code = "play_treasury_low";
      else if (!shitOk) code = "play_treasury_shit_low";
      else code = "play_treasury_sol_low";
    }
    return {
      ok,
      shit: Number(bal.shit) || 0,
      sol: Number(bal.sol) || 0,
      needShit,
      needSol,
      shitOk,
      solOk,
      code,
    };
  } catch (e) {
    // Never block a payout solely because the preflight balance check failed.
    logRpcFailure("playTreasuryHealth", e);
    console.warn(
      "[day-game] treasury balance check failed; treating as ok for payout attempt"
    );
    return {
      ok: true,
      shit: -1,
      sol: -1,
      needShit,
      needSol,
      shitOk: true,
      solOk: true,
      balanceCheckSkipped: true,
      code: null,
    };
  }
}

/** Round length */
export const ROUND_MS = 60 * 60 * 1000;

export type DaySide = "hit" | "shit";

/** Current UTC hour key: 2026-08-13T14 */
export function utcHourString(d = new Date()): string {
  const iso = d.toISOString(); // 2026-08-13T14:23:45.678Z
  return iso.slice(0, 13); // YYYY-MM-DDTHH
}

/** @deprecated use utcHourString — kept for import aliases */
export function utcDayString(d = new Date()): string {
  return utcHourString(d);
}

export function previousUtcHour(hourKey: string): string {
  const t = Date.parse(hourKey + ":00:00.000Z") - ROUND_MS;
  return utcHourString(new Date(t));
}

export function nextUtcHour(hourKey: string): string {
  return nextUtcHourKey(hourKey);
}

/** Strict UTC hour key: YYYY-MM-DDTHH with a real calendar date and hour 00-23. */
export function isHourKey(raw: string): boolean {
  const s = String(raw || "").trim();
  if (!/^[\x20-\x7E]+$/.test(s)) return false;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})$/.exec(s);
  if (!m) return false;
  const hh = Number(m[2]);
  if (!Number.isInteger(hh) || hh < 0 || hh > 23) return false;
  const t = Date.parse(`${m[1]}T${m[2]}:00:00.000Z`);
  if (!Number.isFinite(t)) return false;
  return utcHourString(new Date(t)) === s;
}

/** Legacy daily rounds used YYYY-MM-DD before the hourly migration. */
export function isLegacyDayKey(raw: string): boolean {
  const s = String(raw || "").trim();
  if (!/^[\x20-\x7E]+$/.test(s)) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00.000Z`);
  if (!Number.isFinite(t)) return false;
  return new Date(t).toISOString().slice(0, 10) === s;
}

export function isValidRoundKey(raw: string): boolean {
  return isHourKey(raw) || isLegacyDayKey(raw);
}

/** Aliases used by receipt URLs. Returns "" when the key is junk. */
export function resolveRoundKey(raw: string): string {
  let decoded = String(raw || "").trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return "";
  }
  if (decoded === "today" || decoded === "now") return utcHourString();
  if (decoded === "yesterday" || decoded === "prev" || decoded === "last") {
    return previousUtcHour(utcHourString());
  }
  return isValidRoundKey(decoded) ? decoded : "";
}

/** Consecutive Play hours ending at hourKey (this hour first). */
export async function playStreakHours(
  wallet: string,
  hourKey: string
): Promise<number> {
  const w = String(wallet || "").trim().toLowerCase();
  if (!w) return 0;
  const keys: string[] = [hourKey];
  let k = hourKey;
  for (let i = 1; i < PLAY_STREAK_HOURS; i++) {
    k = previousUtcHour(k);
    keys.push(k);
  }
  const ph = keys.map(() => "?").join(",");
  try {
    const r = await tursoExecute(
      `SELECT DISTINCT utc_day FROM day_stakes
       WHERE lower(wallet) = ? AND utc_day IN (${ph})`,
      [w, ...keys]
    );
    const have = new Set(r.rows.map((row) => String(row[0] || "")));
    let n = 0;
    for (const key of keys) {
      if (!have.has(key)) break;
      n += 1;
    }
    return n;
  } catch {
    return 0;
  }
}

/** @deprecated */
export function previousUtcDay(day: string): string {
  // If day-only key, treat as previous calendar day; if hour key, previous hour
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    const t = Date.parse(day + "T12:00:00.000Z") - 86400000;
    return new Date(t).toISOString().slice(0, 10);
  }
  return previousUtcHour(day);
}

export function nextUtcHourMs(from = Date.now()): number {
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

/** @deprecated */
export function nextUtcMidnightMs(from = Date.now()): number {
  return nextUtcHourMs(from);
}

export function formatHourLabel(hourKey: string): string {
  try {
    const t = Date.parse(
      hourKey.includes("T") ? hourKey + ":00:00.000Z" : hourKey + "T00:00:00.000Z"
    );
    if (!Number.isFinite(t)) return hourKey;
    return new Date(t).toISOString().replace(":00.000Z", "Z").slice(0, 16) + " UTC";
  } catch {
    return hourKey;
  }
}

let dayGameSchemaReady = false;
let dayGameSchemaPromise: Promise<void> | null = null;

export async function ensureDayGameSchema() {
  if (dayGameSchemaReady) return;
  if (dayGameSchemaPromise) return dayGameSchemaPromise;
  dayGameSchemaPromise = (async () => {
    await tursoExecute(
      `CREATE TABLE IF NOT EXISTS day_rounds (
      utc_day TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'open',
      hit_pot REAL NOT NULL DEFAULT 0,
      shit_pot REAL NOT NULL DEFAULT 0,
      open_snap_at TEXT,
      close_snap_at TEXT,
      settled_at TEXT,
      hit_asset_id TEXT,
      shit_asset_id TEXT,
      hit_pct REAL,
      shit_pct REAL,
      hit_winner TEXT,
      shit_winner TEXT,
      hit_prize REAL,
      shit_prize REAL,
      hit_fee REAL,
      shit_fee REAL,
      hit_sig TEXT,
      shit_sig TEXT,
      hit_fee_sig TEXT,
      shit_fee_sig TEXT,
      meta TEXT,
      payout_error TEXT,
      payout_error_at TEXT
    )`,
      []
    );
    await tursoExecute(
      `CREATE TABLE IF NOT EXISTS day_stakes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      utc_day TEXT NOT NULL,
      wallet TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      side TEXT NOT NULL,
      amount REAL NOT NULL,
      signature TEXT NOT NULL UNIQUE,
      twitter TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )`,
      []
    );
    await tursoExecute(
      `CREATE INDEX IF NOT EXISTS idx_day_stakes_day_side
     ON day_stakes(utc_day, side)`,
      []
    );
    await tursoExecute(
      `CREATE INDEX IF NOT EXISTS idx_day_stakes_day_wallet
     ON day_stakes(utc_day, wallet)`,
      []
    );
    // Free-play race guard is enforced via UNIQUE(signature) on
    // `free:{hour}:{walletLower}:side:{side}` — do not unique-index (wallet, side)
    // directly because Solana addresses are case-sensitive base58.
    await tursoExecute(
      `CREATE TABLE IF NOT EXISTS day_prices (
      utc_day TEXT NOT NULL,
      phase TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      price REAL NOT NULL,
      volume24h REAL NOT NULL DEFAULT 0,
      name TEXT,
      symbol TEXT,
      logo TEXT,
      snapped_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (utc_day, phase, asset_id)
    )`,
      []
    );
    // Soft migrations — ignore "duplicate column" on existing DBs
    for (const sql of [
      `ALTER TABLE day_rounds ADD COLUMN payout_error TEXT`,
      `ALTER TABLE day_rounds ADD COLUMN payout_error_at TEXT`,
    ]) {
      await tursoExecute(sql, []).catch(() => {});
    }
    dayGameSchemaReady = true;
  })().finally(() => {
    if (!dayGameSchemaReady) dayGameSchemaPromise = null;
  });
  return dayGameSchemaPromise;
}

export async function ensureRound(utcDay: string) {
  if (!isValidRoundKey(utcDay)) {
    throw new Error(`invalid round key: ${String(utcDay).slice(0, 80)}`);
  }
  await ensureDayGameSchema();
  await tursoExecute(
    `INSERT OR IGNORE INTO day_rounds (utc_day, status) VALUES (?, 'open')`,
    [utcDay]
  );
}

export type RoundMeta = {
  jackpot?: number;
  freePlay?: boolean;
  rolledFrom?: string;
  rolledAmount?: number;
  [k: string]: unknown;
};

export function parseRoundMeta(raw: string | null | undefined): RoundMeta {
  if (!raw) return {};
  try {
    const j = JSON.parse(raw);
    return j && typeof j === "object" ? (j as RoundMeta) : {};
  } catch {
    return {};
  }
}

/** Prize this hour = base + jackpot rolled from prior empty hours (capped at 1M). */
export async function getHourPrizePool(utcDay: string): Promise<{
  base: number;
  jackpot: number;
  total: number;
  capped?: boolean;
  uncappedTotal?: number;
}> {
  await ensureRound(utcDay);
  const r = await tursoExecute(
    `SELECT meta FROM day_rounds WHERE utc_day = ? LIMIT 1`,
    [utcDay]
  );
  const meta = parseRoundMeta(
    r.rows[0]?.[0] != null ? String(r.rows[0][0]) : null
  );
  const jackpot = Math.max(0, Math.floor(Number(meta.jackpot || 0)));
  const base = FREE_PLAY ? HOUR_PRIZE : 0;
  const pool = normalizePrizePool(base, jackpot, DAY_GAME_MAX_PRIZE);
  return {
    base: pool.base,
    jackpot: pool.jackpot,
    total: pool.total,
    capped: pool.capped,
    uncappedTotal: pool.uncappedTotal,
  };
}

export async function setHourJackpot(
  utcDay: string,
  jackpot: number,
  extra?: RoundMeta
): Promise<void> {
  await ensureRound(utcDay);
  const r = await tursoExecute(
    `SELECT meta FROM day_rounds WHERE utc_day = ? LIMIT 1`,
    [utcDay]
  );
  const meta = parseRoundMeta(
    r.rows[0]?.[0] != null ? String(r.rows[0][0]) : null
  );
  // Cap stored jackpot so next hour's base+jackpot cannot exceed DAY_GAME_MAX_PRIZE
  const base = FREE_PLAY ? HOUR_PRIZE : 0;
  const pool = normalizePrizePool(
    base,
    Math.max(0, Math.floor(Number(jackpot) || 0)),
    DAY_GAME_MAX_PRIZE
  );
  const next = {
    ...meta,
    ...extra,
    freePlay: true,
    jackpot: pool.jackpot,
    jackpotUncapped: pool.uncappedTotal - pool.base,
    jackpotCapped: pool.capped,
  };
  await tursoExecute(`UPDATE day_rounds SET meta = ? WHERE utc_day = ?`, [
    JSON.stringify(next),
    utcDay,
  ]);
}

/**
 * TOKENSHIT ui balance via shared RPC failover + fresh/stale cache.
 * Stale (≤5m) values are treated as valid for the play gate.
 * Throws only when RPC fails and no usable stale cache exists.
 */
export async function getWalletShitUi(wallet: string): Promise<number> {
  const { SHIT_MINT, SHIT_DECIMALS } = await import("@/lib/shit-token");
  const { getTokenUiBalance, logRpcFailure } = await import("@/lib/solana-rpc");
  try {
    const bal = await getTokenUiBalance(wallet, SHIT_MINT, SHIT_DECIMALS);
    return bal.ui;
  } catch (e) {
    logRpcFailure("getWalletShitUi", e);
    throw e;
  }
}

/**
 * Normalize hour key so leftover date-only rows never leak into the next hour.
 * Invalid / junk strings return "" instead of silently mapping to the current hour.
 */
export function normalizeHourKey(raw: string): string {
  const s = String(raw || "").trim();
  if (isHourKey(s) || isLegacyDayKey(s)) return s;
  return "";
}

export async function countWalletPicks(
  utcDay: string,
  wallet: string
): Promise<number> {
  const hour = normalizeHourKey(utcDay);
  if (!hour) return 0;
  const r = await tursoExecute(
    `SELECT COUNT(*) FROM day_stakes
     WHERE utc_day = ? AND lower(wallet) = lower(?)`,
    [hour, wallet]
  );
  return Number(r.rows[0]?.[0] || 0);
}

export async function countWalletSidePicks(
  utcDay: string,
  wallet: string,
  side: DaySide
): Promise<number> {
  const hour = normalizeHourKey(utcDay);
  if (!hour) return 0;
  const r = await tursoExecute(
    `SELECT COUNT(*) FROM day_stakes
     WHERE utc_day = ? AND lower(wallet) = lower(?) AND side = ?`,
    [hour, wallet, side]
  );
  return Number(r.rows[0]?.[0] || 0);
}

export type MajorSnap = {
  assetId: string;
  price: number;
  volume24h: number;
  name: string;
  symbol: string;
  logo: string;
  mint?: string | null;
  source?: string;
  /** Tokens.xyz 1h change when hour-open pct unavailable */
  change1h?: number | null;
};

/**
 * Live majors with multi-source USD prices.
 * Meta: Tokens.xyz. Price: Pyth → Jupiter → CG → Dex → txyz.
 */
export async function fetchRealMajorsLive(): Promise<MajorSnap[]> {
  const { priceMajorsLive } = await import("@/lib/live-prices");
  const priced = await priceMajorsLive();
  return priced.map((m) => ({
    assetId: m.assetId,
    price: m.price,
    volume24h: m.volume24h,
    name: m.name,
    symbol: m.symbol,
    logo: repairLogoUrl(m.logo, {
      mint: m.mint,
      symbol: m.symbol,
      assetId: m.assetId,
    }),
    mint: m.mint || null,
    source: m.source,
    change1h: m.txyzChange1h ?? null,
  }));
}

export async function snapshotPrices(
  utcDay: string,
  phase: "open" | "close"
): Promise<number> {
  if (!isValidRoundKey(utcDay)) {
    throw new Error(`invalid round key: ${String(utcDay).slice(0, 80)}`);
  }
  await ensureRound(utcDay);

  // OPEN must freeze once: re-running hourly must NOT overwrite hour baseline
  // (that made every live % read as 0 forever).
  if (phase === "open") {
    const existing = await tursoExecute(
      `SELECT COUNT(*) FROM day_prices WHERE utc_day = ? AND phase = 'open'`,
      [utcDay]
    );
    const n = Number(existing.rows[0]?.[0] || 0);
    if (n > 0) {
      return n;
    }
  }

  const majors = await fetchRealMajorsLive();
  const now = new Date().toISOString();
  for (const m of majors) {
    if (phase === "open") {
      // Insert-only for open — never clobber baseline
      await tursoExecute(
        `INSERT INTO day_prices
          (utc_day, phase, asset_id, price, volume24h, name, symbol, logo, snapped_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(utc_day, phase, asset_id) DO NOTHING`,
        [
          utcDay,
          phase,
          m.assetId,
          Number(m.price),
          Number(m.volume24h) || 0,
          m.name,
          m.symbol,
          m.logo,
          now,
        ]
      );
    } else {
      await tursoExecute(
        `INSERT INTO day_prices
          (utc_day, phase, asset_id, price, volume24h, name, symbol, logo, snapped_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(utc_day, phase, asset_id) DO UPDATE SET
           price = excluded.price,
           volume24h = excluded.volume24h,
           name = excluded.name,
           symbol = excluded.symbol,
           logo = excluded.logo,
           snapped_at = excluded.snapped_at`,
        [
          utcDay,
          phase,
          m.assetId,
          Number(m.price),
          Number(m.volume24h) || 0,
          m.name,
          m.symbol,
          m.logo,
          now,
        ]
      );
    }
  }
  const col = phase === "open" ? "open_snap_at" : "close_snap_at";
  if (phase === "open") {
    // Only set open_snap_at if still null
    await tursoExecute(
      `UPDATE day_rounds SET open_snap_at = COALESCE(open_snap_at, ?) WHERE utc_day = ?`,
      [now, utcDay]
    );
  } else {
    await tursoExecute(
      `UPDATE day_rounds SET ${col} = ? WHERE utc_day = ?`,
      [now, utcDay]
    );
  }
  return majors.length;
}

export async function getRound(utcDay: string) {
  if (!isValidRoundKey(utcDay)) return null;
  await ensureDayGameSchema();
  const r = await tursoExecute(
    `SELECT utc_day, status, hit_pot, shit_pot, open_snap_at, close_snap_at,
            settled_at, hit_asset_id, shit_asset_id, hit_pct, shit_pct,
            hit_winner, shit_winner, hit_prize, shit_prize, hit_fee, shit_fee,
            hit_sig, shit_sig, hit_fee_sig, shit_fee_sig, meta,
            payout_error, payout_error_at
     FROM day_rounds WHERE utc_day = ?`,
    [utcDay]
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    utcDay: String(row[0]),
    status: String(row[1]),
    hitPot: Number(row[2] || 0),
    shitPot: Number(row[3] || 0),
    openSnapAt: row[4] ? String(row[4]) : null,
    closeSnapAt: row[5] ? String(row[5]) : null,
    settledAt: row[6] ? String(row[6]) : null,
    hitAssetId: row[7] ? String(row[7]) : null,
    shitAssetId: row[8] ? String(row[8]) : null,
    hitPct: row[9] != null ? Number(row[9]) : null,
    shitPct: row[10] != null ? Number(row[10]) : null,
    hitWinner: row[11] ? String(row[11]) : null,
    shitWinner: row[12] ? String(row[12]) : null,
    hitPrize: row[13] != null ? Number(row[13]) : null,
    shitPrize: row[14] != null ? Number(row[14]) : null,
    hitFee: row[15] != null ? Number(row[15]) : null,
    shitFee: row[16] != null ? Number(row[16]) : null,
    hitSig: row[17] ? String(row[17]) : null,
    shitSig: row[18] ? String(row[18]) : null,
    hitFeeSig: row[19] ? String(row[19]) : null,
    shitFeeSig: row[20] ? String(row[20]) : null,
    meta: row[21] ? String(row[21]) : null,
    payoutError: row[22] ? String(row[22]) : null,
    payoutErrorAt: row[23] ? String(row[23]) : null,
  };
}

async function persistPayoutError(
  utcDay: string,
  details: Record<string, unknown>
): Promise<void> {
  const reason = JSON.stringify(details).slice(0, 4000);
  console.error("[day-game] payout failed", { utcDay, ...details });
  try {
    const r = await tursoExecute(
      `SELECT meta FROM day_rounds WHERE utc_day = ? LIMIT 1`,
      [utcDay]
    );
    const meta = parseRoundMeta(
      r.rows[0]?.[0] != null ? String(r.rows[0][0]) : null
    );
    const next = {
      ...meta,
      payoutError: details,
      payoutErrorAt: new Date().toISOString(),
    };
    await tursoExecute(
      `UPDATE day_rounds SET meta = ?, payout_error = ?, payout_error_at = datetime('now')
       WHERE utc_day = ?`,
      [JSON.stringify(next), reason, utcDay]
    );
  } catch (e) {
    console.error("[day-game] failed to persist payout_error", {
      utcDay,
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

export async function listStakes(utcDay: string, side?: DaySide) {
  await ensureDayGameSchema();
  if (side) {
    const r = await tursoExecute(
      `SELECT wallet, asset_id, side, amount, signature, twitter, created_at
       FROM day_stakes WHERE utc_day = ? AND side = ? ORDER BY id ASC`,
      [utcDay, side]
    );
    return r.rows.map((row) => ({
      wallet: String(row[0]),
      assetId: String(row[1]),
      side: String(row[2]) as DaySide,
      amount: Number(row[3]),
      signature: String(row[4]),
      twitter: row[5] ? String(row[5]) : null,
      createdAt: String(row[6] || ""),
    }));
  }
  const r = await tursoExecute(
    `SELECT wallet, asset_id, side, amount, signature, twitter, created_at
     FROM day_stakes WHERE utc_day = ? ORDER BY id ASC`,
    [utcDay]
  );
  return r.rows.map((row) => ({
    wallet: String(row[0]),
    assetId: String(row[1]),
    side: String(row[2]) as DaySide,
    amount: Number(row[3]),
    signature: String(row[4]),
    twitter: row[5] ? String(row[5]) : null,
    createdAt: String(row[6] || ""),
  }));
}

export type PastWinner = {
  utcHour: string;
  hourLabel: string;
  settledAt: string | null;
  assetId: string | null;
  symbol: string;
  name: string;
  logo: string;
  pct: number | null;
  winner: string | null; // wallet | SPLIT:N | null
  winners?: Array<{ wallet: string; tickets: number; amount: number; sig?: string | null }>;
  prize: number;
  fee: number;
  pot: number;
  sig: string | null;
  /** Settled with winner+prize but no payout signature */
  unpaid: boolean;
  payoutError?: string | null;
  vrf: import("@/lib/day-vrf-links").VrfRecord | null;
  vrfLink: import("@/lib/day-vrf-links").VrfLink | null;
};

/** Past settled HIT or SHIT winners (newest first). */
export async function listPastWinners(
  side: DaySide,
  limit = 50
): Promise<PastWinner[]> {
  await ensureDayGameSchema();
  const lim = Math.min(100, Math.max(1, Math.floor(limit)));
  const isHit = side === "hit";
  const r = await tursoExecute(
    isHit
      ? `SELECT utc_day, settled_at, hit_asset_id, hit_pct, hit_winner, hit_prize, hit_fee, hit_pot, hit_sig, meta, payout_error
         FROM day_rounds
         WHERE status = 'settled' AND hit_asset_id IS NOT NULL
         ORDER BY utc_day DESC
         LIMIT ${lim}`
      : `SELECT utc_day, settled_at, shit_asset_id, shit_pct, shit_winner, shit_prize, shit_fee, shit_pot, shit_sig, meta, payout_error
         FROM day_rounds
         WHERE status = 'settled' AND shit_asset_id IS NOT NULL
         ORDER BY utc_day DESC
         LIMIT ${lim}`,
    []
  );

  const { vrfPrimaryLink } = await import("@/lib/day-vrf-links");
  const hours = [
    ...new Set(r.rows.map((row) => String(row[0] || "")).filter(Boolean)),
  ];
  const priceMap = new Map<string, { name: string; symbol: string; logo: string }>();
  if (hours.length) {
    const ph = hours.map(() => "?").join(",");
    const prices = await tursoExecute(
      `SELECT utc_day, asset_id, name, symbol, logo, phase FROM day_prices
       WHERE utc_day IN (${ph})`,
      hours
    );
    for (const prow of prices.rows) {
      const hour = String(prow[0] || "");
      const assetId = String(prow[1] || "");
      const phase = String(prow[5] || "");
      const key = `${hour}|${assetId}`;
      const prev = priceMap.get(key);
      if (!prev || phase === "close") {
        priceMap.set(key, {
          name: String(prow[2] || ""),
          symbol: String(prow[3] || ""),
          logo: repairLogoUrl(String(prow[4] || ""), {
            symbol: String(prow[3] || ""),
            assetId: String(prow[1] || ""),
          }),
        });
      }
    }
  }
  const out: PastWinner[] = [];
  for (const row of r.rows) {
    const hour = String(row[0]);
    const assetId = row[2] ? String(row[2]) : null;
    let name = "";
    let symbol = "";
    let logo = "";
    if (assetId) {
      const metaPx = priceMap.get(`${hour}|${assetId}`);
      if (metaPx) {
        name = metaPx.name;
        symbol = metaPx.symbol;
        logo = metaPx.logo;
      }
    }
    let vrf = null;
    try {
      const metaRaw = row[9] ? String(row[9]) : "";
      if (metaRaw) {
        const meta = JSON.parse(metaRaw);
        vrf = isHit ? meta.hitVrf || null : meta.shitVrf || null;
      }
    } catch {
      vrf = null;
    }
    let winnersList:
      | Array<{
          wallet: string;
          tickets: number;
          amount: number;
          sig?: string | null;
        }>
      | undefined;
    try {
      const metaRaw2 = row[9] ? String(row[9]) : "";
      if (metaRaw2) {
        const meta2 = JSON.parse(metaRaw2) as Record<string, unknown>;
        const raw = isHit ? meta2.hitWinners : meta2.shitWinners;
        if (Array.isArray(raw)) {
          winnersList = raw
            .map((x) => {
              const o = x as Record<string, unknown>;
              return {
                wallet: String(o.wallet || ""),
                tickets: Number(o.tickets || 0),
                amount: Number(o.amount || 0),
                sig: o.sig != null ? String(o.sig) : null,
              };
            })
            .filter((w) => w.wallet);
        }
        // Free-play stores a shared `winners` array — surface it when side lists missing
        if (!winnersList?.length && Array.isArray(meta2.winners)) {
          winnersList = meta2.winners
            .map((x) => {
              const o = x as Record<string, unknown>;
              return {
                wallet: String(o.wallet || ""),
                tickets: Number(o.tickets || 0),
                amount: Number(o.amount || 0),
                sig: o.sig != null ? String(o.sig) : null,
              };
            })
            .filter((w) => w.wallet);
        }
        if (!winnersList?.length && vrf && typeof vrf === "object") {
          const shares = (vrf as { shares?: unknown }).shares;
          if (Array.isArray(shares)) {
            winnersList = shares
              .map((x) => {
                const o = x as Record<string, unknown>;
                return {
                  wallet: String(o.wallet || ""),
                  tickets: Number(o.tickets || 0),
                  amount: Number(o.amount || 0),
                  sig: null as string | null,
                };
              })
              .filter((w) => w.wallet);
          }
        }
      }
    } catch {
      /* */
    }
    const winner = row[4] ? String(row[4]) : null;
    const prize = Number(row[5] || 0);
    const sig = row[8] ? String(row[8]) : null;
    const unpaid = isUnpaidWinnerPayout({ winner, prize, sig });
    const payoutErrorCol = row[10] != null ? String(row[10]) : null;
    out.push({
      utcHour: hour,
      hourLabel: formatHourLabel(hour),
      settledAt: row[1] ? String(row[1]) : null,
      assetId,
      symbol: symbol || assetId || "—",
      name,
      logo,
      pct: row[3] != null ? Number(row[3]) : null,
      winner,
      winners: winnersList,
      prize,
      fee: Number(row[6] || 0),
      pot: Number(row[7] || 0),
      sig,
      unpaid,
      payoutError: payoutErrorCol,
      vrf,
      vrfLink: vrfPrimaryLink(vrf),
    });
  }
  return out;
}

/**
 * Idempotent cleanup for past open rounds and junk utc_day values.
 * Does not settle the current hour or the hour the cadence cron is closing.
 * Historical stakes are preserved. Empty stale rounds can be archived.
 * Staked stale rounds are left open and reported — they must not be
 * settled, forfeited, or paid from live prices without explicit review.
 *
 * Empty stale rounds carry any rolled jackpot (`meta.jackpot`) forward to the
 * next hour before closing, so a settlement stall cannot burn the jackpot.
 * Re-running the sweep does not double-count (status='open' gate + rolledFrom).
 */
export async function sweepStaleDayRounds(opts?: {
  limit?: number;
}): Promise<{
  junkDeleted: number;
  emptyClosed: number;
  staleHeld: string[];
  skipped: string[];
  jackpotsCarried?: number;
}> {
  await ensureDayGameSchema();
  const nowHour = utcHourString();
  const prevHour = previousUtcHour(nowHour);
  const limit = Math.min(80, Math.max(1, opts?.limit ?? 40));
  const skipped: string[] = [];
  const staleHeld: string[] = [];
  let junkDeleted = 0;
  let emptyClosed = 0;
  let jackpotsCarried = 0;

  const all = await tursoExecute(
    `SELECT utc_day, status, meta FROM day_rounds ORDER BY utc_day ASC`,
    []
  );

  for (const row of all.rows) {
    const key = row[0] == null ? "" : String(row[0]);
    const status = String(row[1] || "");
    const rawMeta = row[2] != null ? String(row[2]) : null;
    if (!isValidRoundKey(key)) {
      const stakes =
        row[0] == null
          ? await tursoExecute(
              `SELECT COUNT(*) FROM day_stakes WHERE utc_day IS NULL OR utc_day = ''`,
              []
            )
          : await tursoExecute(
              `SELECT COUNT(*) FROM day_stakes WHERE utc_day = ?`,
              [key]
            );
      const n = Number(stakes.rows[0]?.[0] || 0);
      if (n > 0) {
        skipped.push(key || "(null)");
        continue;
      }
      if (row[0] == null) {
        await tursoExecute(
          `DELETE FROM day_prices WHERE utc_day IS NULL OR utc_day = ''`,
          []
        );
        await tursoExecute(
          `DELETE FROM day_rounds WHERE utc_day IS NULL OR utc_day = ''`,
          []
        );
      } else {
        await tursoExecute(`DELETE FROM day_prices WHERE utc_day = ?`, [key]);
        await tursoExecute(`DELETE FROM day_rounds WHERE utc_day = ?`, [key]);
      }
      junkDeleted++;
      continue;
    }

    if (status !== "open") continue;
    if (key === nowHour || key === prevHour) continue;
    if (isHourKey(key) && key > prevHour) continue;

    const stakes = await tursoExecute(
      `SELECT COUNT(*) FROM day_stakes WHERE utc_day = ?`,
      [key]
    );
    const n = Number(stakes.rows[0]?.[0] || 0);
    if (n > 0) {
      staleHeld.push(key);
      continue;
    }
    if (emptyClosed >= limit) continue;

    const existingMeta = parseRoundMeta(rawMeta);
    const carry = jackpotToCarryFromMeta(existingMeta);
    const nextKey = isHourKey(key) ? nextUtcHour(key) : null;
    let rolledOut = 0;
    let rolledTo: string | null = null;

    if (carry > 0 && nextKey && isValidRoundKey(nextKey)) {
      const nextRow = await tursoExecute(
        `SELECT meta FROM day_rounds WHERE utc_day = ? LIMIT 1`,
        [nextKey]
      );
      const nextMeta = parseRoundMeta(
        nextRow.rows[0]?.[0] != null ? String(nextRow.rows[0][0]) : null
      );
      const decision = resolveStaleJackpotCarry({
        fromKey: key,
        carry,
        nextMeta,
      });
      if (!decision.skip) {
        await setHourJackpot(nextKey, decision.jackpot, {
          rolledFrom: key,
          rolledAmount: decision.jackpot,
        });
        jackpotsCarried += 1;
      }
      rolledOut = carry;
      rolledTo = nextKey;
    }

    const closedMeta = JSON.stringify(
      buildStaleClosedMeta(existingMeta, {
        closedAt: new Date().toISOString(),
        rolledOut,
        rolledTo,
      })
    );
    const upd = await tursoExecute(
      `UPDATE day_rounds
       SET status = 'settled',
           settled_at = COALESCE(settled_at, datetime('now')),
           hit_prize = COALESCE(hit_prize, 0),
           shit_prize = COALESCE(shit_prize, 0),
           meta = ?
       WHERE utc_day = ? AND status = 'open'`,
      [closedMeta, key]
    );
    // rowsAffected may be missing on some turso wrappers — count optimistic close
    const changed =
      typeof (upd as { rowsAffected?: number }).rowsAffected === "number"
        ? Number((upd as { rowsAffected?: number }).rowsAffected)
        : 1;
    if (changed > 0) emptyClosed++;
  }

  return { junkDeleted, emptyClosed, staleHeld, skipped, jackpotsCarried };
}

export type PeriodKey = "hour" | "day" | "week";

export type BoardAssetStat = {
  assetId: string;
  symbol: string;
  name: string;
  logo: string;
  wins: number;
  avgPct: number | null;
  bestPct: number | null;
  worstPct: number | null;
  totalPot: number;
  totalPrize: number;
};

export type BoardPeriodBucket = {
  /** hour key, YYYY-MM-DD, or YYYY-Www */
  key: string;
  label: string;
  rounds: number;
  hit: BoardAssetStat | null;
  shit: BoardAssetStat | null;
  /** top bags this period (ranked by wins then pot) */
  topHit: BoardAssetStat[];
  topShit: BoardAssetStat[];
};

function isoWeekKey(isoDay: string): { key: string; label: string } {
  // isoDay: YYYY-MM-DD
  const d = new Date(`${isoDay}T12:00:00.000Z`);
  if (!Number.isFinite(d.getTime())) {
    return { key: isoDay, label: isoDay };
  }
  // ISO week
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const y = t.getUTCFullYear();
  const key = `${y}-W${String(week).padStart(2, "0")}`;
  return { key, label: `Week ${week}, ${y}` };
}

function periodBucketKey(
  utcHour: string,
  period: PeriodKey
): { key: string; label: string } {
  // utcHour: YYYY-MM-DDTHH
  if (period === "hour") {
    return { key: utcHour, label: formatHourLabel(utcHour) };
  }
  const day = utcHour.slice(0, 10);
  if (period === "day") {
    return { key: day, label: day };
  }
  return isoWeekKey(day);
}

type RoundSideSnap = {
  assetId: string;
  pct: number | null;
  pot: number;
  prize: number;
  symbol: string;
  name: string;
  logo: string;
};

async function loadAssetMetaForRound(
  hour: string,
  assetId: string,
  cache: Map<string, { symbol: string; name: string; logo: string }>
): Promise<{ symbol: string; name: string; logo: string }> {
  const ck = `${hour}::${assetId}`;
  const hit = cache.get(ck);
  if (hit) return hit;
  const m = await tursoExecute(
    `SELECT name, symbol, logo FROM day_prices
     WHERE utc_day = ? AND asset_id = ?
     ORDER BY CASE phase WHEN 'close' THEN 0 ELSE 1 END
     LIMIT 1`,
    [hour, assetId]
  );
  const meta = m.rows[0]
    ? {
        name: String(m.rows[0][0] || ""),
        symbol: String(m.rows[0][1] || assetId),
        logo: repairLogoUrl(String(m.rows[0][2] || ""), {
          symbol: String(m.rows[0][1] || assetId),
          assetId,
        }),
      }
    : { name: assetId, symbol: assetId, logo: "" };
  cache.set(ck, meta);
  return meta;
}

function accumulate(
  map: Map<string, BoardAssetStat & { pctSum: number; pctN: number }>,
  snap: RoundSideSnap
) {
  const prev = map.get(snap.assetId);
  const pct = snap.pct != null && Number.isFinite(snap.pct) ? snap.pct : null;
  if (!prev) {
    map.set(snap.assetId, {
      assetId: snap.assetId,
      symbol: snap.symbol,
      name: snap.name,
      logo: snap.logo,
      wins: 1,
      avgPct: pct,
      bestPct: pct,
      worstPct: pct,
      totalPot: snap.pot,
      totalPrize: snap.prize,
      pctSum: pct ?? 0,
      pctN: pct != null ? 1 : 0,
    });
    return;
  }
  prev.wins += 1;
  prev.totalPot += snap.pot;
  prev.totalPrize += snap.prize;
  if (pct != null) {
    prev.pctSum += pct;
    prev.pctN += 1;
    prev.avgPct = prev.pctSum / prev.pctN;
    prev.bestPct =
      prev.bestPct == null ? pct : Math.max(prev.bestPct, pct);
    prev.worstPct =
      prev.worstPct == null ? pct : Math.min(prev.worstPct, pct);
  }
  if (!prev.logo && snap.logo) prev.logo = snap.logo;
  if (snap.symbol) prev.symbol = snap.symbol;
  if (snap.name) prev.name = snap.name;
}

function rankStats(
  map: Map<string, BoardAssetStat & { pctSum: number; pctN: number }>
): BoardAssetStat[] {
  return [...map.values()]
    .map(({ pctSum: _s, pctN: _n, ...rest }) => rest)
    .sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      if (b.totalPot !== a.totalPot) return b.totalPot - a.totalPot;
      return (b.avgPct ?? -Infinity) - (a.avgPct ?? -Infinity);
    });
}

/**
 * HIT + SHIT boards for hour / day / week.
 * - hour: each settled round is its own bucket
 * - day / week: bags ranked by # of hours won in that period
 */
export async function getHitShitPeriodBoards(
  period: PeriodKey,
  limitBuckets = 24
): Promise<{
  period: PeriodKey;
  buckets: BoardPeriodBucket[];
  /** flat top bags across the whole window */
  overallHit: BoardAssetStat[];
  overallShit: BoardAssetStat[];
  roundsScanned: number;
}> {
  await ensureDayGameSchema();
  const lim = Math.min(
    period === "week" ? 336 : 720,
    Math.max(
      24,
      Math.floor(limitBuckets) *
        (period === "hour" ? 1 : period === "day" ? 24 : 48)
    )
  );
  const r = await tursoExecute(
    `SELECT utc_day, settled_at,
            hit_asset_id, hit_pct, hit_pot, hit_prize,
            shit_asset_id, shit_pct, shit_pot, shit_prize
     FROM day_rounds
     WHERE status = 'settled'
       AND (hit_asset_id IS NOT NULL OR shit_asset_id IS NOT NULL)
     ORDER BY utc_day DESC
     LIMIT ${lim}`,
    []
  );

  // Prefetch metas for all assets in one query when possible
  const hourIds = r.rows.map((row) => String(row[0] || "")).filter(Boolean);
  const metaCache = new Map<
    string,
    { symbol: string; name: string; logo: string }
  >();
  if (hourIds.length) {
    // chunk IN list
    const uniqHours = [...new Set(hourIds)].slice(0, 200);
    for (let i = 0; i < uniqHours.length; i += 40) {
      const chunk = uniqHours.slice(i, i + 40);
      const ph = chunk.map(() => "?").join(",");
      try {
        const mr = await tursoExecute(
          `SELECT utc_day, asset_id, name, symbol, logo, phase FROM day_prices
           WHERE utc_day IN (${ph})
             AND phase IN ('close', 'open')`,
          chunk
        );
        // prefer close over open
        const best = new Map<string, { phase: string; meta: { name: string; symbol: string; logo: string } }>();
        for (const row of mr.rows) {
          const h = String(row[0] || "");
          const id = String(row[1] || "");
          const phase = String(row[5] || "");
          const key = `${h}::${id}`;
          const meta = {
            name: String(row[2] || ""),
            symbol: String(row[3] || id),
            logo: repairLogoUrl(String(row[4] || ""), {
              symbol: String(row[3] || id),
              assetId: id,
            }),
          };
          const prev = best.get(key);
          if (!prev || (phase === "close" && prev.phase !== "close")) {
            best.set(key, { phase, meta });
          }
        }
        for (const [k, v] of best) metaCache.set(k, v.meta);
      } catch {
        /* fall back to per-row */
      }
    }
  }

  type BucketAcc = {
    key: string;
    label: string;
    rounds: number;
    hitMap: Map<string, BoardAssetStat & { pctSum: number; pctN: number }>;
    shitMap: Map<string, BoardAssetStat & { pctSum: number; pctN: number }>;
  };

  const buckets = new Map<string, BucketAcc>();
  const overallHit = new Map<
    string,
    BoardAssetStat & { pctSum: number; pctN: number }
  >();
  const overallShit = new Map<
    string,
    BoardAssetStat & { pctSum: number; pctN: number }
  >();

  let roundsScanned = 0;
  for (const row of r.rows) {
    const hour = String(row[0] || "");
    if (!hour) continue;
    roundsScanned++;
    const { key, label } = periodBucketKey(hour, period);
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= limitBuckets) continue;
      b = {
        key,
        label,
        rounds: 0,
        hitMap: new Map(),
        shitMap: new Map(),
      };
      buckets.set(key, b);
    }
    b.rounds += 1;

    const hitId = row[2] ? String(row[2]) : null;
    const shitId = row[6] ? String(row[6]) : null;

    if (hitId) {
      const meta = await loadAssetMetaForRound(hour, hitId, metaCache);
      const snap: RoundSideSnap = {
        assetId: hitId,
        pct: row[3] != null ? Number(row[3]) : null,
        pot: Number(row[4] || 0),
        prize: Number(row[5] || 0),
        ...meta,
      };
      accumulate(b.hitMap, snap);
      accumulate(overallHit, snap);
    }
    if (shitId) {
      const meta = await loadAssetMetaForRound(hour, shitId, metaCache);
      const snap: RoundSideSnap = {
        assetId: shitId,
        pct: row[7] != null ? Number(row[7]) : null,
        pot: Number(row[8] || 0),
        prize: Number(row[9] || 0),
        ...meta,
      };
      accumulate(b.shitMap, snap);
      accumulate(overallShit, snap);
    }
  }

  const bucketList: BoardPeriodBucket[] = [...buckets.values()].map((b) => {
    const topHit = rankStats(b.hitMap);
    const topShit = rankStats(b.shitMap);
    return {
      key: b.key,
      label: b.label,
      rounds: b.rounds,
      hit: topHit[0] || null,
      shit: topShit[0] || null,
      topHit: topHit.slice(0, 8),
      topShit: topShit.slice(0, 8),
    };
  });

  // hour period: already newest first from query; day/week map insertion is newest first
  return {
    period,
    buckets: bucketList,
    overallHit: rankStats(overallHit).slice(0, 15),
    overallShit: rankStats(overallShit).slice(0, 15),
    roundsScanned,
  };
}

/** Verify user sent DAY_STAKE_AMOUNT TOKENSHIT to play pot (escrow) */
export async function verifyStakeTransfer(opts: {
  signature: string;
  wallet: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { SHIT_MINT, shitToRaw } = await import("@/lib/shit-token");
  const need = shitToRaw(DAY_STAKE_AMOUNT).toString();
  try {
    const tx = await rpc<{
      meta?: {
        err?: unknown;
        postTokenBalances?: Array<{
          mint: string;
          owner?: string;
          uiTokenAmount?: { amount?: string };
        }>;
        preTokenBalances?: Array<{
          mint: string;
          owner?: string;
          uiTokenAmount?: { amount?: string };
        }>;
      };
      transaction?: {
        message?: { accountKeys?: Array<string | { pubkey: string }> };
      };
    }>("getTransaction", [
      opts.signature,
      {
        encoding: "jsonParsed",
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      },
    ]);
    if (!tx) return { ok: false, error: "Transaction not found yet — retry" };
    if (tx.meta?.err) return { ok: false, error: "Transaction failed on-chain" };

    const pre = tx.meta?.preTokenBalances || [];
    const post = tx.meta?.postTokenBalances || [];
    // Stakes MUST land on play pot (rev…). Claims treasury is not a valid sink.
    const sink = PLAY_POT_ADDRESS;

    const preT =
      pre.find((b) => b.mint === SHIT_MINT && b.owner === sink)
        ?.uiTokenAmount?.amount || "0";
    const postT =
      post.find((b) => b.mint === SHIT_MINT && b.owner === sink)
        ?.uiTokenAmount?.amount || "0";
    const potDelta = BigInt(postT) - BigInt(preT);
    if (potDelta < BigInt(need)) {
      const preU =
        pre.find((b) => b.mint === SHIT_MINT && b.owner === opts.wallet)
          ?.uiTokenAmount?.amount || "0";
      const postU =
        post.find((b) => b.mint === SHIT_MINT && b.owner === opts.wallet)
          ?.uiTokenAmount?.amount || "0";
      const userDelta = BigInt(preU) - BigInt(postU);
      if (userDelta < BigInt(need)) {
        return {
          ok: false,
          error: `Need ${DAY_STAKE_AMOUNT} $TOKENSHIT to play pot`,
        };
      }
      return {
        ok: false,
        error: `Play must send ${DAY_STAKE_AMOUNT} $TOKENSHIT to pot ${sink.slice(0, 8)}…`,
      };
    }
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function recordStake(opts: {
  utcDay: string;
  wallet: string;
  assetId: string;
  side: DaySide;
  signature?: string;
  twitter?: string | null;
}): Promise<
  | {
      ok: true;
      hitPot: number;
      shitPot: number;
      ticketCount: number;
      freePlay: boolean;
      picksUsed: number;
      maxPicks: number;
    }
  | { ok: false; error: string; status: number }
> {
  if (!DAY_GAME_ENABLED) {
    return { ok: false, error: "Day game paused", status: 503 };
  }
  const hour = FREE_PLAY ? normalizeHourKey(opts.utcDay) : opts.utcDay;
  if (!hour || !isValidRoundKey(hour)) {
    return { ok: false, error: "invalid round key", status: 400 };
  }
  await ensureRound(hour);
  const round = await getRound(hour);
  if (!round || round.status !== "open") {
    return { ok: false, error: "Round not open for play", status: 400 };
  }

  if (FREE_PLAY) {
    const { fetchMajorsUniverse } = await import("@/lib/live-prices");
    const uni = await fetchMajorsUniverse();
    if (!uni.some((u) => u.assetId === opts.assetId)) {
      return {
        ok: false,
        error: "Play is majors only — pick a bag on the board",
        status: 400,
      };
    }
    const tw = (opts.twitter || "").replace(/^@/, "").trim();
    const [sideUsed, dup, balLookup, followOk] = await Promise.all([
      countWalletSidePicks(hour, opts.wallet, opts.side),
      tursoExecute(
        `SELECT id FROM day_stakes
         WHERE utc_day = ? AND lower(wallet) = lower(?) AND asset_id = ? LIMIT 1`,
        [hour, opts.wallet, opts.assetId]
      ),
      getWalletShitUi(opts.wallet).then(
        (ui) => ({ ok: true as const, ui }),
        () => ({ ok: false as const })
      ),
      (async (): Promise<boolean> => {
        if (!PLAY_REQUIRE_FOLLOW) return true;
        if (!tw) return false;
        const { hasClaimed } = await import("@/lib/claims");
        if (await hasClaimed("x_follow", { twitter: tw, wallet: opts.wallet })) {
          return true;
        }
        // Live X only if they never claimed Follow — otherwise we wait on dead APIs
        try {
          const { checkXFollowsTokenshit } = await import("@/lib/x-data");
          const live = await Promise.race([
            checkXFollowsTokenshit(tw),
            new Promise<{ ok: boolean; following: boolean }>((resolve) =>
              setTimeout(() => resolve({ ok: false, following: false }), 2500)
            ),
          ]);
          return !!(live.ok && live.following);
        } catch {
          return false;
        }
      })(),
    ]);

    if (sideUsed >= PLAY_MAX_PER_SIDE) {
      const label = opts.side === "hit" ? "UP" : "DOWN";
      return {
        ok: false,
        error: `Already used your 1 ${label} this hour — pick the other side or wait for the next hour`,
        status: 400,
      };
    }
    if (dup.rows.length) {
      return {
        ok: false,
        error: "Already played this token this hour — pick another bag",
        status: 409,
      };
    }
    const { playBalanceGate } = await import("@/lib/play-balance-gate");
    const balGate = playBalanceGate(balLookup, PLAY_MIN_BALANCE);
    if (!balGate.ok) {
      return {
        ok: false,
        error: balGate.error,
        status: balGate.status,
      };
    }
    if (PLAY_REQUIRE_FOLLOW && !followOk) {
      if (!tw) {
        return {
          ok: false,
          error: "Sign in with X and follow @Tokenshit_ to play",
          status: 403,
        };
      }
      return {
        ok: false,
        error:
          "Follow @Tokenshit_ and claim Follow on /claim first — required to Play",
        status: 403,
      };
    }

    // Open snap in background — do not block lock on live prices
    void ensureOpenSnapForAsset(hour, opts.assetId).catch(() => {});

    // Signature keys the side lock (1 UP + 1 DOWN). Asset is stored in the row;
    // UNIQUE(signature) closes the race where two concurrent POSTs both pass
    // countWalletSidePicks. Keep wallet casing intact (Solana base58 is case-sensitive).
    const signature =
      opts.signature?.trim() ||
      `free:${hour}:${opts.wallet.toLowerCase()}:side:${opts.side}`;

    try {
      await tursoExecute(
        `INSERT INTO day_stakes (utc_day, wallet, asset_id, side, amount, signature, twitter)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          hour,
          opts.wallet,
          opts.assetId,
          opts.side,
          0,
          signature,
          opts.twitter || null,
        ]
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/unique|UNIQUE/i.test(msg)) {
        return {
          ok: false,
          error: `Already used your 1 ${opts.side === "hit" ? "UP" : "DOWN"} this hour`,
          status: 409,
        };
      }
      return { ok: false, error: msg, status: 500 };
    }

    const prize = HOUR_PRIZE;
    const half = Math.floor(prize / 2);
    return {
      ok: true,
      hitPot: half,
      shitPot: prize - half,
      ticketCount: 1,
      freePlay: true,
      picksUsed: sideUsed + 1 + (opts.side === "hit" ? 0 : 0),
      maxPicks: PLAY_MAX_PICKS,
    };
  }

  // Freeze open price on first play of this bag (legacy paid)
  const openOk = await ensureOpenSnapForAsset(opts.utcDay, opts.assetId);
  if (!openOk) {
    return {
      ok: false,
      error: "Could not price this bag yet — try another or wait a moment",
      status: 400,
    };
  }

  // Legacy paid stake path (disabled when FREE_PLAY)
  if (!opts.signature || opts.signature.length < 40) {
    return { ok: false, error: "on-chain transfer signature required", status: 400 };
  }
  const ver = await verifyStakeTransfer({
    signature: opts.signature,
    wallet: opts.wallet,
  });
  if (!ver.ok) return { ok: false, error: ver.error, status: 400 };

  try {
    await tursoExecute(
      `INSERT INTO day_stakes (utc_day, wallet, asset_id, side, amount, signature, twitter)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        opts.utcDay,
        opts.wallet,
        opts.assetId,
        opts.side,
        1_000,
        opts.signature,
        opts.twitter || null,
      ]
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/unique|UNIQUE/i.test(msg)) {
      return { ok: false, error: "Signature already used", status: 409 };
    }
    return { ok: false, error: msg, status: 500 };
  }

  const col = opts.side === "hit" ? "hit_pot" : "shit_pot";
  await tursoExecute(
    `UPDATE day_rounds SET ${col} = ${col} + ? WHERE utc_day = ?`,
    [1_000, opts.utcDay]
  );
  const updated = await getRound(opts.utcDay);
  const tc = await tursoExecute(
    `SELECT COUNT(*) FROM day_stakes
     WHERE utc_day = ? AND wallet = ? AND asset_id = ? AND side = ?`,
    [opts.utcDay, opts.wallet, opts.assetId, opts.side]
  );
  return {
    ok: true,
    hitPot: updated?.hitPot || 0,
    shitPot: updated?.shitPot || 0,
    ticketCount: Number(tc.rows[0]?.[0] || 1),
    freePlay: false,
    picksUsed: await countWalletPicks(opts.utcDay, opts.wallet),
    maxPicks: 999,
  };
}

/** Lazy open snap — freeze price when bag is first played or entered. */
export async function ensureOpenSnapForAsset(
  utcDay: string,
  assetId: string
): Promise<boolean> {
  await ensureRound(utcDay);
  const existing = await tursoExecute(
    `SELECT price FROM day_prices WHERE utc_day = ? AND phase = 'open' AND asset_id = ? LIMIT 1`,
    [utcDay, assetId]
  );
  if (existing.rows.length) return true;

  const { priceAssetById } = await import("@/lib/live-prices");
  const priced = await priceAssetById(assetId);
  if (!priced || !(priced.price > 0)) return false;

  const now = new Date().toISOString();
  await tursoExecute(
    `INSERT INTO day_prices
      (utc_day, phase, asset_id, price, volume24h, name, symbol, logo, snapped_at)
     VALUES (?, 'open', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(utc_day, phase, asset_id) DO NOTHING`,
    [
      utcDay,
      assetId,
      Number(priced.price),
      Number(priced.volume24h) || 0,
      priced.name,
      priced.symbol,
      priced.logo,
      now,
    ]
  );
  // mark open snap time if empty
  await tursoExecute(
    `UPDATE day_rounds SET open_snap_at = COALESCE(open_snap_at, ?) WHERE utc_day = ?`,
    [now, utcDay]
  );
  return true;
}

/** Per-wallet ticket counts this hour (multi-play). */

/** Plays = stake rows; players = unique wallets for the hour. */
export async function getHourPlayStats(utcHour: string): Promise<{
  plays: number;
  players: number;
  hitPlays: number;
  shitPlays: number;
  hitPlayers: number;
  shitPlayers: number;
}> {
  await ensureDayGameSchema();
  const r = await tursoExecute(
    `SELECT
       COUNT(*) as plays,
       COUNT(DISTINCT wallet) as players,
       SUM(CASE WHEN side = 'hit' THEN 1 ELSE 0 END) as hit_plays,
       SUM(CASE WHEN side = 'shit' THEN 1 ELSE 0 END) as shit_plays,
       COUNT(DISTINCT CASE WHEN side = 'hit' THEN wallet END) as hit_players,
       COUNT(DISTINCT CASE WHEN side = 'shit' THEN wallet END) as shit_players
     FROM day_stakes WHERE utc_day = ?`,
    [utcHour]
  );
  const row = r.rows[0] || [];
  return {
    plays: Number(row[0] || 0),
    players: Number(row[1] || 0),
    hitPlays: Number(row[2] || 0),
    shitPlays: Number(row[3] || 0),
    hitPlayers: Number(row[4] || 0),
    shitPlayers: Number(row[5] || 0),
  };
}

export async function getMyTickets(
  utcDay: string,
  wallet: string
): Promise<Array<{ assetId: string; side: DaySide; tickets: number }>> {
  if (!wallet) return [];
  const r = await tursoExecute(
    `SELECT asset_id, side, COUNT(*) as n
     FROM day_stakes
     WHERE utc_day = ? AND lower(wallet) = lower(?)
     GROUP BY asset_id, side
     ORDER BY n DESC`,
    [utcDay, wallet]
  );
  return (r.rows || []).map((row) => ({
    assetId: String(row[0]),
    side: String(row[1]) as DaySide,
    tickets: Number(row[2] || 0),
  }));
}

/**
 * Ticket counts per asset this hour (for bag badges).
 */
export async function getTicketHeat(
  utcDay: string
): Promise<Map<string, { hit: number; shit: number }>> {
  const r = await tursoExecute(
    `SELECT asset_id, side, COUNT(*) FROM day_stakes
     WHERE utc_day = ?
     GROUP BY asset_id, side`,
    [utcDay]
  );
  const m = new Map<string, { hit: number; shit: number }>();
  for (const row of r.rows || []) {
    const id = String(row[0]);
    const side = String(row[1]);
    const n = Number(row[2] || 0);
    const cur = m.get(id) || { hit: 0, shit: 0 };
    if (side === "hit") cur.hit = n;
    else if (side === "shit") cur.shit = n;
    m.set(id, cur);
  }
  return m;
}

type PriceRow = {
  assetId: string;
  price: number;
  volume24h: number;
  name: string;
  symbol: string;
  logo: string;
};

async function loadPhase(
  utcDay: string,
  phase: "open" | "close"
): Promise<Map<string, PriceRow>> {
  const r = await tursoExecute(
    `SELECT asset_id, price, volume24h, name, symbol, logo FROM day_prices
     WHERE utc_day = ? AND phase = ?`,
    [utcDay, phase]
  );
  const m = new Map<string, PriceRow>();
  for (const row of r.rows) {
    m.set(String(row[0]), {
      assetId: String(row[0]),
      price: Number(row[1]),
      volume24h: Number(row[2] || 0),
      name: String(row[3] || ""),
      symbol: String(row[4] || ""),
      logo: repairLogoUrl(String(row[5] || ""), {
        symbol: String(row[4] || ""),
        assetId: String(row[0] || ""),
      }),
    });
  }
  return m;
}

/** Bags from open snap when live price APIs are slow/down */
export async function majorsFromOpenSnap(
  utcHour: string
): Promise<MajorSnap[]> {
  const open = await loadPhase(utcHour, "open");
  const out: MajorSnap[] = [];
  for (const row of open.values()) {
    if (!(row.price > 0)) continue;
    out.push({
      assetId: row.assetId,
      price: row.price,
      volume24h: row.volume24h || 0,
      name: row.name || row.symbol || row.assetId,
      symbol: row.symbol || row.assetId,
      logo: row.logo || "",
      source: "open-snap",
    });
  }
  return out;
}

/** Tie-break: higher volume24h only (close snapshot volume). */
function pickExtreme(
  moves: Array<{ assetId: string; pct: number; volume24h: number }>,
  mode: "max" | "min"
): { assetId: string; pct: number } | null {
  if (!moves.length) return null;
  const sorted = [...moves].sort((a, b) => {
    if (mode === "max") {
      if (b.pct !== a.pct) return b.pct - a.pct;
    } else {
      if (a.pct !== b.pct) return a.pct - b.pct;
    }
    // volume only tie-break (higher volume wins)
    return b.volume24h - a.volume24h;
  });
  const top = sorted[0]!;
  return { assetId: top.assetId, pct: top.pct };
}

function pickWindow(
  moves: Array<{ assetId: string; pct: number; volume24h: number }>,
  mode: "max" | "min",
  n: number
): Array<{ assetId: string; pct: number }> {
  if (!moves.length || n <= 0) return [];
  const sorted = [...moves].sort((a, b) => {
    if (mode === "max") {
      if (b.pct !== a.pct) return b.pct - a.pct;
    } else {
      if (a.pct !== b.pct) return a.pct - b.pct;
    }
    return b.volume24h - a.volume24h;
  });
  return sorted.slice(0, n).map((m) => ({ assetId: m.assetId, pct: m.pct }));
}

/** Detect stale/flat price board (all majors frozen). */
export function isPriceBoardHealthy(
  moves: Array<{ pct: number }>
): { ok: boolean; nearZeroRatio: number; spread: number; n: number } {
  const n = moves.length;
  if (n < 3) return { ok: false, nearZeroRatio: 1, spread: 0, n };
  let nearZero = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const m of moves) {
    if (Math.abs(m.pct) < 0.05) nearZero++;
    if (m.pct < min) min = m.pct;
    if (m.pct > max) max = m.pct;
  }
  const nearZeroRatio = nearZero / n;
  const spread = max - min;
  // Unhealthy if almost everything is flat OR total spread is noise
  const ok = !(nearZeroRatio >= 0.7 && spread < 0.25) && !(spread < 0.08 && n >= 5);
  return { ok, nearZeroRatio, spread, n };
}

function computeMovesFromSnaps(
  openM: Map<string, PriceRow>,
  closeM: Map<string, PriceRow>
): Array<{ assetId: string; pct: number; volume24h: number }> {
  const moves: Array<{ assetId: string; pct: number; volume24h: number }> = [];
  for (const [id, o] of openM) {
    const c = closeM.get(id);
    if (!c || o.price <= 0 || c.price <= 0) continue;
    // Guard absurd open/close ratio (bad pair / wrong mint)
    const ratio = c.price / o.price;
    if (!(ratio >= 0.35 && ratio <= 2.8)) {
      moves.push({
        assetId: id,
        pct: 0,
        volume24h: c.volume24h || o.volume24h || 0,
      });
      continue;
    }
    const pct = ((c.price - o.price) / o.price) * 100;
    moves.push({
      assetId: id,
      pct,
      volume24h: c.volume24h || o.volume24h || 0,
    });
  }
  return moves;
}

/**
 * Re-fetch close snapshot when board looks frozen.
 * Returns moves after retries.
 */
async function loadMovesWithCloseRetry(
  utcDay: string,
  openM: Map<string, PriceRow>
): Promise<{
  moves: Array<{ assetId: string; pct: number; volume24h: number }>;
  closeM: Map<string, PriceRow>;
  retries: number;
  healthy: ReturnType<typeof isPriceBoardHealthy>;
}> {
  let closeM = await loadPhase(utcDay, "close");
  if (closeM.size === 0) {
    await snapshotPrices(utcDay, "close");
    closeM = await loadPhase(utcDay, "close");
  }

  let moves = computeMovesFromSnaps(openM, closeM);
  let healthy = isPriceBoardHealthy(moves);
  let retries = 0;

  while (!healthy.ok && retries < 3) {
    retries++;
    await tursoExecute(
      `DELETE FROM day_prices WHERE utc_day = ? AND phase = 'close'`,
      [utcDay]
    );
    await tursoExecute(
      `UPDATE day_rounds SET close_snap_at = NULL WHERE utc_day = ?`,
      [utcDay]
    );
    // brief backoff via loop cost; CF has no sleep guarantee — snapshot is enough
    await snapshotPrices(utcDay, "close");
    closeM = await loadPhase(utcDay, "close");
    moves = computeMovesFromSnaps(openM, closeM);
    healthy = isPriceBoardHealthy(moves);
  }

  return { moves, closeM, retries, healthy };
}

export type LiveLeader = {
  assetId: string;
  name: string;
  symbol: string;
  logo: string;
  openPrice: number;
  price: number;
  pct: number;
  volume24h: number;
};

/**
 * Live HIT (best %) / SHIT (worst %) vs hour open snapshot.
 * Auto-takes open snap if missing.
 */
export async function getLiveLeaders(utcHour: string): Promise<{
  hitting: LiveLeader | null;
  shitting: LiveLeader | null;
  topHit: LiveLeader[];
  topShit: LiveLeader[];
  /** All compared majors with live hour % */
  moves: LiveLeader[];
  openCount: number;
  liveCount: number;
  compared: number;
}> {
  await ensureRound(utcHour);
  let openM = await loadPhase(utcHour, "open");
  if (openM.size === 0) {
    await snapshotPrices(utcHour, "open");
    openM = await loadPhase(utcHour, "open");
  }

  let live = await fetchRealMajorsLive();
  const liveById = new Map(live.map((m) => [m.assetId, m]));

  // If open snap is thin vs live universe (e.g. old 2-asset freeze), fill missing
  // assets at current live price as open (late joiners) OR full rebase if tiny.
  if (live.length >= 8 && openM.size > 0 && openM.size < Math.min(8, Math.floor(live.length * 0.35))) {
    // Full rebase — open was incomplete
    await tursoExecute(
      `DELETE FROM day_prices WHERE utc_day = ? AND phase = 'open'`,
      [utcHour]
    );
    await tursoExecute(
      `UPDATE day_rounds SET open_snap_at = NULL WHERE utc_day = ?`,
      [utcHour]
    );
    await snapshotPrices(utcHour, "open");
    openM = await loadPhase(utcHour, "open");
    live = await fetchRealMajorsLive();
    liveById.clear();
    for (const m of live) liveById.set(m.assetId, m);
  } else if (live.length > openM.size + 3) {
    // Insert-only fill for assets missing from open
    const now = new Date().toISOString();
    for (const m of live) {
      if (openM.has(m.assetId) || !(m.price > 0)) continue;
      await tursoExecute(
        `INSERT INTO day_prices
          (utc_day, phase, asset_id, price, volume24h, name, symbol, logo, snapped_at)
         VALUES (?, 'open', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(utc_day, phase, asset_id) DO NOTHING`,
        [
          utcHour,
          m.assetId,
          m.price,
          m.volume24h || 0,
          m.name || "",
          m.symbol || "",
          m.logo || "",
          now,
        ]
      );
    }
    openM = await loadPhase(utcHour, "open");
  }

  // If open was frozen on bad external feeds while live has
  // real divergence (or vice versa: all flat while multi-source moved),
  // re-baseline open once this hour.
  if (openM.size > 0 && live.length > 0) {
    let compared = 0;
    let nearZero = 0;
    let bigDiv = 0;
    for (const [id, o] of openM) {
      const L = liveById.get(id);
      if (!L || o.price <= 0 || L.price <= 0) continue;
      compared++;
      const abs = Math.abs((L.price - o.price) / o.price) * 100;
      if (abs < 0.03) nearZero++;
      if (abs >= 0.05) bigDiv++;
    }
    const shouldRebase =
      compared >= 5 &&
      ((nearZero / compared >= 0.75 && bigDiv >= 2) ||
        nearZero / compared >= 0.95);
    if (shouldRebase) {
      await tursoExecute(
        `DELETE FROM day_prices WHERE utc_day = ? AND phase = 'open'`,
        [utcHour]
      );
      await tursoExecute(
        `UPDATE day_rounds SET open_snap_at = NULL WHERE utc_day = ?`,
        [utcHour]
      );
      await snapshotPrices(utcHour, "open");
      openM = await loadPhase(utcHour, "open");
      live = await fetchRealMajorsLive();
      liveById.clear();
      for (const m of live) liveById.set(m.assetId, m);
    }
  }

  type Move = LiveLeader;
  const moves: Move[] = [];
  for (const [id, o] of openM) {
    if (o.price <= 0) continue;
    const L = liveById.get(id);
    if (!L || L.price <= 0) continue;
    // Guard: reject live prices that are absurd vs open (bad Dex pair, etc.)
    // e.g. SOL open $75 live $0.008 → −99.99%
    const ratio = L.price / o.price;
    if (!(ratio >= 0.35 && ratio <= 2.8)) {
      // Prefer open as "flat" rather than crown a garbage SHIT leader
      moves.push({
        assetId: id,
        name: L.name || o.name || id,
        symbol: L.symbol || o.symbol || "",
        logo: L.logo || "",
        openPrice: o.price,
        price: o.price,
        pct: 0,
        volume24h: L.volume24h || o.volume24h || 0,
      });
      continue;
    }
    const pct = ((L.price - o.price) / o.price) * 100;
    moves.push({
      assetId: id,
      name: L.name || o.name || id,
      symbol: L.symbol || o.symbol || "",
      logo: L.logo || "",
      openPrice: o.price,
      price: L.price,
      pct,
      volume24h: L.volume24h || o.volume24h || 0,
    });
  }

  const byHit = [...moves].sort((a, b) => {
    if (b.pct !== a.pct) return b.pct - a.pct;
    return b.volume24h - a.volume24h;
  });
  const byShit = [...moves].sort((a, b) => {
    if (a.pct !== b.pct) return a.pct - b.pct;
    return b.volume24h - a.volume24h;
  });

  // Never show the same bag as both HIT and SHIT when the board is flat
  let hitting = byHit[0] || null;
  let shitting = byShit[0] || null;
  if (
    hitting &&
    shitting &&
    hitting.assetId === shitting.assetId &&
    byShit.length > 1
  ) {
    shitting = byShit[1];
  }
  if (
    hitting &&
    shitting &&
    hitting.assetId === shitting.assetId &&
    byHit.length > 1
  ) {
    hitting = byHit[1];
  }

  return {
    hitting,
    shitting,
    topHit: byHit.slice(0, 5),
    topShit: byShit.slice(0, 5),
    moves,
    openCount: openM.size,
    liveCount: live.length,
    compared: moves.length,
  };
}

async function persistWinnerMetaProgress(
  utcDay: string,
  baseMeta: RoundMeta,
  winners: WinnerPayoutRow[],
  claim: { id: string; at: string; split?: boolean }
): Promise<void> {
  const next = {
    ...baseMeta,
    winners,
    payoutClaim: claim,
  };
  await tursoExecute(`UPDATE day_rounds SET meta = ? WHERE utc_day = ?`, [
    JSON.stringify(next),
    utcDay,
  ]);
}

/**
 * Pay a settled round that has winner+prize but null payout signature.
 * Default: cap each winner send at DAY_GAME_MAX_PRIZE.
 * split=true: pay the full recorded amount in sequential chunks <= TREASURY_MAX_SINGLE.
 * Atomic claim via conditional UPDATE + rowsAffected.
 */
export async function retryUnpaidDayPayout(
  utcDay: string,
  opts?: { split?: boolean }
): Promise<{
  ok: boolean;
  error?: string;
  result?: Record<string, unknown>;
}> {
  if (!isValidRoundKey(utcDay)) {
    return { ok: false, error: "invalid round key" };
  }
  await ensureDayGameSchema();

  const claimId = `retry:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
  const claimAt = new Date().toISOString();
  const claimExpiryIso = new Date(
    Date.now() - PAYOUT_CLAIM_TTL_MS
  ).toISOString();

  const before = await getRound(utcDay);
  if (!before || before.status !== "settled") {
    return { ok: false, error: "round not settled" };
  }
  // Already has a payout sig → skip (manual pays set hit_sig)
  if (
    String(before.hitSig || "").trim() ||
    String(before.shitSig || "").trim()
  ) {
    return {
      ok: true,
      result: {
        already: true,
        utcDay,
        paidOut: true,
        unpaid: false,
        skipped: "has_sig",
      },
    };
  }
  if (
    !roundHasUnpaidPayout({
      hitWinner: before.hitWinner,
      shitWinner: before.shitWinner,
      hitPrize: before.hitPrize,
      shitPrize: before.shitPrize,
      hitSig: before.hitSig,
      shitSig: before.shitSig,
    })
  ) {
    return {
      ok: true,
      result: {
        already: true,
        utcDay,
        paidOut: false,
        unpaid: false,
      },
    };
  }

  const meta = parseRoundMeta(before.meta);
  const existingClaim = parsePayoutClaim(meta);
  if (
    !canAcquirePayoutClaim({
      hitSig: before.hitSig,
      shitSig: before.shitSig,
      claim: existingClaim,
    })
  ) {
    return {
      ok: false,
      error: `payout retry already in progress (claim ${existingClaim?.id || "?"})`,
    };
  }

  const claimedMeta = {
    ...meta,
    payoutClaim: { id: claimId, at: claimAt, split: !!opts?.split },
  };

  // Atomic claim: single conditional UPDATE; only winner has rowsAffected === 1
  const claimRes = await tursoExecute(
    `UPDATE day_rounds SET meta = ?
     WHERE utc_day = ?
       AND status = 'settled'
       AND (hit_sig IS NULL OR TRIM(hit_sig) = '')
       AND (shit_sig IS NULL OR TRIM(shit_sig) = '')
       AND (
         json_extract(meta, '$.payoutClaim.at') IS NULL
         OR json_extract(meta, '$.payoutClaim.doneAt') IS NOT NULL
         OR json_extract(meta, '$.payoutClaim.at') < ?
       )`,
    [JSON.stringify(claimedMeta), utcDay, claimExpiryIso]
  );

  if (!claimUpdateSucceeded(claimRes.rowsAffected)) {
    // Fallback for DBs without json_extract / when meta was plain-text:
    // re-read and verify claim id (best-effort second gate).
    const raced = await getRound(utcDay);
    if (raced?.hitSig || raced?.shitSig) {
      return {
        ok: true,
        result: { already: true, utcDay, paidOut: true, race: "sig_appeared" },
      };
    }
    const racedClaim = parsePayoutClaim(parseRoundMeta(raced?.meta));
    if (racedClaim?.id !== claimId) {
      // Try legacy claim path (no json_extract) once more if rowsAffected was 0
      // because json_extract unavailable — overwrite when claim inactive.
      if (
        claimRes.rowsAffected === 0 &&
        canAcquirePayoutClaim({
          hitSig: raced?.hitSig,
          shitSig: raced?.shitSig,
          claim: racedClaim,
        })
      ) {
        const legacy = await tursoExecute(
          `UPDATE day_rounds SET meta = ?
           WHERE utc_day = ?
             AND status = 'settled'
             AND (hit_sig IS NULL OR TRIM(hit_sig) = '')
             AND (shit_sig IS NULL OR TRIM(shit_sig) = '')`,
          [JSON.stringify(claimedMeta), utcDay]
        );
        const locked = await getRound(utcDay);
        const lockedClaim = parsePayoutClaim(parseRoundMeta(locked?.meta));
        if (
          !claimUpdateSucceeded(legacy.rowsAffected) &&
          lockedClaim?.id !== claimId
        ) {
          return {
            ok: false,
            error: "lost payout claim race — another retry holds the lock",
          };
        }
      } else {
        return {
          ok: false,
          error: "lost payout claim race — another retry holds the lock",
        };
      }
    }
  }

  const locked = await getRound(utcDay);
  if (!locked) return { ok: false, error: "round disappeared" };
  if (locked.hitSig || locked.shitSig) {
    return {
      ok: true,
      result: { already: true, utcDay, paidOut: true, race: "sig_appeared" },
    };
  }
  const lockedMeta = parseRoundMeta(locked.meta);

  let winners: WinnerPayoutRow[] = [];
  if (Array.isArray(lockedMeta.winners)) {
    winners = (lockedMeta.winners as WinnerPayoutRow[])
      .map((w) => ({
        wallet: String(w?.wallet || "").trim(),
        tickets: Number(w?.tickets || 0),
        amount: Math.max(0, Math.floor(Number(w?.amount || 0))),
        sig: w?.sig != null ? String(w.sig) : null,
        chunkSigs: Array.isArray(w?.chunkSigs)
          ? w.chunkSigs.map((s) => String(s || "")).filter(Boolean)
          : undefined,
        streakBonus: w?.streakBonus != null ? Number(w.streakBonus) : undefined,
        streakSig: w?.streakSig != null ? String(w.streakSig) : null,
      }))
      .filter((w) => w.wallet && w.amount > 0);
  }

  if (!winners.length) {
    const hitPrize = Math.max(0, Math.floor(Number(locked.hitPrize || 0)));
    const shitPrize = Math.max(0, Math.floor(Number(locked.shitPrize || 0)));
    const hitW = String(locked.hitWinner || "").trim();
    const shitW = String(locked.shitWinner || "").trim();
    if (hitW && !hitW.startsWith("SPLIT") && hitW !== "ROLL" && hitPrize > 0) {
      winners.push({ wallet: hitW, tickets: 1, amount: hitPrize, sig: null });
    }
    if (
      shitW &&
      !shitW.startsWith("SPLIT") &&
      shitW !== "ROLL" &&
      shitPrize > 0 &&
      shitW !== hitW
    ) {
      winners.push({ wallet: shitW, tickets: 1, amount: shitPrize, sig: null });
    }
    if (
      !winners.length &&
      ((hitW.startsWith("SPLIT") && hitPrize > 0) ||
        (shitW.startsWith("SPLIT") && shitPrize > 0))
    ) {
      const err = "cannot retry SPLIT payout without meta.winners";
      await persistPayoutError(utcDay, {
        phase: "retry",
        reason: err,
        claimId,
      });
      return { ok: false, error: err };
    }
  }

  // Winners still needing remaining chunks (partial split support)
  const { sendShitFromTreasury } = await import("@/lib/treasury");
  const { maxSinglePayoutWhole } = await import("@/lib/security");
  const { findMatchingTokenTransfer } = await import("@/lib/solana-rpc");
  const { SHIT_MINT, TREASURY_ADDRESS, shitToRaw } = await import(
    "@/lib/shit-token"
  );
  const chunkMax = maxSinglePayoutWhole();

  // Soft treasury gate: RPC skip or real ok → proceed; only hard-stop on known low balance
  const treas = await playTreasuryHealth();
  if (!treas.ok && !treas.balanceCheckSkipped) {
    const err = `treasury not ready for retry (${treas.code})`;
    await persistPayoutError(utcDay, {
      phase: "retry",
      reason: err,
      treasury: { code: treas.code, shitOk: treas.shitOk, solOk: treas.solOk },
      claimId,
    });
    return { ok: false, error: err };
  }

  let firstSig: string | null = null;
  const allSigs: string[] = [];
  let paidTotal = 0;
  let updatedWinners: WinnerPayoutRow[] = winners.map((w) => ({ ...w }));
  const memoBase = `day-retry:${utcDay}${opts?.split ? ":split" : ":cap"}`;

  const effectiveChunkSigs = (w: WinnerPayoutRow): string[] => {
    if (Array.isArray(w.chunkSigs) && w.chunkSigs.length) {
      return w.chunkSigs.filter((s) => !!String(s || "").trim());
    }
    // Legacy: a single winner.sig means the first chunk already landed
    const s = String(w.sig || "").trim();
    return s ? [s] : [];
  };

  const unpaidWinners = updatedWinners.filter((w) => {
    const plan = resolveRetryPayoutAmount({
      recordedAmount: w.amount,
      split: opts?.split,
      maxPrize: DAY_GAME_MAX_PRIZE,
      chunkMax,
    });
    const { remaining } = remainingPayoutChunks(
      plan.chunks,
      effectiveChunkSigs(w)
    );
    return remaining.length > 0;
  });

  if (!unpaidWinners.length) {
    // Meta has sigs but columns don't — promote first winner sig
    const promote = updatedWinners
      .map((w) => String(w.sig || w.chunkSigs?.[0] || "").trim())
      .find(Boolean);
    if (promote) {
      firstSig = promote;
    } else {
      return {
        ok: true,
        result: {
          already: true,
          utcDay,
          paidOut: true,
          note: "winners have sigs in meta",
        },
      };
    }
  }

  for (const target of unpaidWinners) {
    const plan = resolveRetryPayoutAmount({
      recordedAmount: target.amount,
      split: opts?.split,
      maxPrize: DAY_GAME_MAX_PRIZE,
      chunkMax,
    });
    const { remaining, paidCount } = remainingPayoutChunks(
      plan.chunks,
      effectiveChunkSigs(target)
    );
    if (!remaining.length) {
      // Ensure firstSig from existing chunks
      const existing = target.chunkSigs?.[0] || target.sig;
      if (existing && !firstSig) firstSig = existing;
      continue;
    }

    try {
      for (let i = 0; i < remaining.length; i++) {
        const chunk = remaining[i]!;
        const chunkIndex = paidCount + i;
        const memo = `${memoBase}:c${chunkIndex}`;

        // Before re-sending, check on-chain for a matching transfer
        let signature: string | null = null;
        try {
          const hit = await findMatchingTokenTransfer({
            sourceOwner: TREASURY_ADDRESS,
            destOwner: target.wallet,
            mint: SHIT_MINT,
            amountRaw: shitToRaw(chunk).toString(),
            memoIncludes: memoBase,
          });
          if (hit?.signature) {
            signature = hit.signature;
            console.info("[day-game] reuse on-chain transfer", {
              utcDay,
              winner: target.wallet.slice(0, 4) + "…",
              chunk,
              sig: signature.slice(0, 8) + "…",
            });
          }
        } catch (e) {
          logRpcFailure("day-game matching transfer scan", e);
        }

        if (!signature) {
          const paid = await sendShitFromTreasury(target.wallet, chunk, {
            memo,
          });
          signature = paid.signature;
        }

        paidTotal += chunk;
        if (!firstSig) firstSig = signature;
        allSigs.push(signature);
        updatedWinners = mergeWinnerChunkSig(
          updatedWinners,
          target.wallet,
          signature
        );
        // Persist each split-transfer signature ASAP (partial failure safe)
        await persistWinnerMetaProgress(utcDay, lockedMeta, updatedWinners, {
          id: claimId,
          at: claimAt,
          split: !!opts?.split,
        });
      }
      const idx = updatedWinners.findIndex((w) => w.wallet === target.wallet);
      if (idx >= 0) {
        updatedWinners[idx] = {
          ...updatedWinners[idx]!,
          amount: plan.payTotal,
        };
      }
      if (plan.capped && target.amount > plan.payTotal) {
        console.error("[day-game] retry capped over-max prize", {
          utcDay,
          winner: target.wallet.slice(0, 4) + "…",
          recorded: target.amount,
          paid: plan.payTotal,
          split: !!opts?.split,
        });
      }
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      await persistPayoutError(utcDay, {
        phase: "retry",
        winner: target.wallet.slice(0, 4) + "…",
        amount: target.amount,
        payTotal: plan.payTotal,
        chunks: plan.chunks,
        split: !!opts?.split,
        reason,
        claimId,
        partialSigs: allSigs.map((s) => s.slice(0, 8) + "…"),
      });
      return {
        ok: false,
        error: reason,
        result: {
          utcDay,
          partialSigs: allSigs,
          paidTotal,
          claimId,
        },
      };
    }
  }

  if (!firstSig) {
    const err = "retry produced no signatures";
    await persistPayoutError(utcDay, { phase: "retry", reason: err, claimId });
    return { ok: false, error: err };
  }

  const nextMeta = {
    ...lockedMeta,
    winners: updatedWinners,
    payoutClaim: {
      id: claimId,
      at: claimAt,
      doneAt: new Date().toISOString(),
      split: !!opts?.split,
    },
    payoutRetry: {
      at: new Date().toISOString(),
      split: !!opts?.split,
      paidTotal,
      sigs: allSigs,
      capped: unpaidWinners.some(
        (w) =>
          resolveRetryPayoutAmount({
            recordedAmount: w.amount,
            split: opts?.split,
          }).capped
      ),
      recordedPrize:
        Number(locked.hitPrize || 0) + Number(locked.shitPrize || 0),
    },
    payoutError: null,
  };

  // Clear payout_error and store sig so /winners drops UNPAID badge
  await tursoExecute(
    `UPDATE day_rounds SET
        hit_sig = COALESCE(NULLIF(TRIM(hit_sig), ''), ?),
        shit_sig = COALESCE(NULLIF(TRIM(shit_sig), ''), ?),
        meta = ?,
        payout_error = NULL,
        payout_error_at = NULL
     WHERE utc_day = ?
       AND status = 'settled'
       AND (hit_sig IS NULL OR TRIM(hit_sig) = '')
       AND (shit_sig IS NULL OR TRIM(shit_sig) = '')`,
    [firstSig, firstSig, JSON.stringify(nextMeta), utcDay]
  );

  const after = await getRound(utcDay);
  const persistedSig = String(after?.hitSig || after?.shitSig || "").trim();
  if (!persistedSig) {
    return {
      ok: false,
      error: "failed to persist payout signature (concurrent update)",
      result: { utcDay, sigs: allSigs, paidTotal },
    };
  }
  if (persistedSig !== firstSig) {
    return {
      ok: true,
      result: {
        already: true,
        utcDay,
        paidOut: true,
        race: "sig_written_elsewhere",
        note: "on-chain sends may have completed; verify treasury txs",
        sigs: allSigs,
        persistedSig,
      },
    };
  }

  console.info("[day-game] payout retry succeeded", {
    utcDay,
    paidTotal,
    sig: firstSig.slice(0, 8) + "…",
    winners: updatedWinners.length,
  });

  return {
    ok: true,
    result: {
      utcDay,
      retried: true,
      split: !!opts?.split,
      paidTotal,
      firstSig,
      sigs: allSigs,
      winners: updatedWinners,
      claimId,
    },
  };
}

/**
 * Auto-retry unpaid settled rounds (winner+prize, no sig, payout_error set).
 * Oldest first, capped per tick. Skips rounds that already have hit_sig/shit_sig.
 */
export async function autoRetryUnpaidDayPayouts(opts?: {
  limit?: number;
  split?: boolean;
}): Promise<{
  scanned: number;
  attempted: string[];
  results: Array<{ utcDay: string; ok: boolean; error?: string; skipped?: string }>;
}> {
  await ensureDayGameSchema();
  const limit = opts?.limit ?? AUTO_RETRY_MAX_PER_TICK;
  const r = await tursoExecute(
    `SELECT utc_day, hit_winner, shit_winner, hit_prize, shit_prize,
            hit_sig, shit_sig, payout_error, meta, settled_at
     FROM day_rounds
     WHERE status = 'settled'
       AND (hit_sig IS NULL OR TRIM(hit_sig) = '')
       AND (shit_sig IS NULL OR TRIM(shit_sig) = '')
       AND payout_error IS NOT NULL
       AND TRIM(payout_error) != ''
     ORDER BY utc_day ASC
     LIMIT ?`,
    [Math.max(limit * 3, 12)]
  );

  const candidates = r.rows.map((row) => ({
    utcDay: String(row[0] || ""),
    hitWinner: row[1] != null ? String(row[1]) : null,
    shitWinner: row[2] != null ? String(row[2]) : null,
    hitPrize: row[3] != null ? Number(row[3]) : null,
    shitPrize: row[4] != null ? Number(row[4]) : null,
    hitSig: row[5] != null ? String(row[5]) : null,
    shitSig: row[6] != null ? String(row[6]) : null,
    payoutError: row[7] != null ? String(row[7]) : null,
    meta: row[8] != null ? String(row[8]) : null,
    settledAt: row[9] != null ? String(row[9]) : null,
  }));

  const selected = selectUnpaidRoundsForRetry(candidates, {
    limit,
    requirePayoutError: true,
    roundHasUnpaid: (x) =>
      roundHasUnpaidPayout({
        hitWinner: x.hitWinner,
        shitWinner: x.shitWinner,
        hitPrize: x.hitPrize,
        shitPrize: x.shitPrize,
        hitSig: x.hitSig,
        shitSig: x.shitSig,
      }),
  });

  const results: Array<{
    utcDay: string;
    ok: boolean;
    error?: string;
    skipped?: string;
  }> = [];
  const attempted: string[] = [];

  for (const round of selected) {
    // Skip active claims without attempting
    const claim = parsePayoutClaim(parseRoundMeta(round.meta));
    if (isPayoutClaimActive(claim)) {
      results.push({
        utcDay: round.utcDay,
        ok: false,
        skipped: "claim_active",
      });
      continue;
    }
    attempted.push(round.utcDay);
    console.info("[day-game] auto-retry unpaid round", { utcDay: round.utcDay });
    try {
      const out = await retryUnpaidDayPayout(round.utcDay, {
        split: !!opts?.split,
      });
      results.push({
        utcDay: round.utcDay,
        ok: out.ok,
        error: out.error,
        skipped: out.result?.skipped
          ? String(out.result.skipped)
          : out.result?.already
            ? "already"
            : undefined,
      });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.error("[day-game] auto-retry failed", {
        utcDay: round.utcDay,
        error,
      });
      results.push({ utcDay: round.utcDay, ok: false, error });
    }
  }

  return { scanned: candidates.length, attempted, results };
}

export async function settleDay(
  utcDay: string,
  opts?: { force?: boolean; split?: boolean; retryPayout?: boolean }
): Promise<{
  ok: boolean;
  error?: string;
  result?: Record<string, unknown>;
}> {
  if (!DAY_GAME_ENABLED) return { ok: false, error: "Day game paused" };
  if (!isValidRoundKey(utcDay)) return { ok: false, error: "invalid round key" };
  await ensureRound(utcDay);
  const round = await getRound(utcDay);
  if (!round) return { ok: false, error: "no round" };
  if (round.status === "settled") {
    const hasSig =
      !!String(round.hitSig || "").trim() ||
      !!String(round.shitSig || "").trim();
    const unpaid = roundHasUnpaidPayout({
      hitWinner: round.hitWinner,
      shitWinner: round.shitWinner,
      hitPrize: round.hitPrize,
      shitPrize: round.shitPrize,
      hitSig: round.hitSig,
      shitSig: round.shitSig,
    });

    // Winner+prize with a signature → already paid (do not re-send)
    if (hasSig) {
      return {
        ok: true,
        result: { already: true, utcDay, paidOut: true, unpaid: false },
      };
    }

    // Settled with winner+prize but null payout sig → eligible for payout retry
    if (unpaid) {
      if (opts?.force || opts?.retryPayout) {
        return retryUnpaidDayPayout(utcDay, { split: !!opts?.split });
      }
      return {
        ok: true,
        result: {
          already: true,
          utcDay,
          paidOut: false,
          unpaid: true,
          hint: "Pass action=retry (and optional split=true) to pay this round",
        },
      };
    }

    // Settled but no prizes left the pot — allow force re-rank only
    if (!opts?.force) {
      return {
        ok: true,
        result: { already: true, utcDay, paidOut: false, unpaid: false },
      };
    }
    // Reset status for re-settle of bag winners only
    await tursoExecute(
      `UPDATE day_rounds SET status = 'open', settled_at = NULL,
         hit_asset_id = NULL, shit_asset_id = NULL, hit_pct = NULL, shit_pct = NULL,
         hit_winner = NULL, shit_winner = NULL, hit_prize = NULL, shit_prize = NULL,
         hit_fee = NULL, shit_fee = NULL, hit_sig = NULL, shit_sig = NULL,
         hit_fee_sig = NULL, shit_fee_sig = NULL, close_snap_at = NULL,
         payout_error = NULL, payout_error_at = NULL
       WHERE utc_day = ?`,
      [utcDay]
    );
    await tursoExecute(
      `DELETE FROM day_prices WHERE utc_day = ? AND phase = 'close'`,
      [utcDay]
    );
  }

  // Ensure snapshots
  let openM = await loadPhase(utcDay, "open");
  if (openM.size === 0) {
    await snapshotPrices(utcDay, "open");
    openM = await loadPhase(utcDay, "open");
  }

  const loaded = await loadMovesWithCloseRetry(utcDay, openM);
  const { fetchMajorsUniverse } = await import("@/lib/live-prices");
  const allowed = new Set((await fetchMajorsUniverse()).map((u) => u.assetId));
  const moves =
    allowed.size > 0
      ? loaded.moves.filter((m) => allowed.has(m.assetId))
      : loaded.moves;
  const priceRetries = loaded.retries;
  const boardHealth = loaded.healthy;

  const hitBag = pickExtreme(moves, "max");
  let shitBag = pickExtreme(moves, "min");
  // Flat board: don't crown the same asset HIT and SHIT
  if (hitBag && shitBag && hitBag.assetId === shitBag.assetId) {
    const sortedAsc = [...moves].sort((a, b) => {
      if (a.pct !== b.pct) return a.pct - b.pct;
      return b.volume24h - a.volume24h;
    });
    const alt = sortedAsc.find((m) => m.assetId !== hitBag.assetId);
    if (alt) shitBag = { assetId: alt.assetId, pct: alt.pct };
  }

  const hitWindow = pickWindow(moves, "max", PLAY_WIN_WINDOW);
  let shitWindow = pickWindow(moves, "min", PLAY_WIN_WINDOW);
  if (hitBag) {
    shitWindow = shitWindow.filter((w) => w.assetId !== hitBag.assetId);
  }
  const hitIds = new Set(hitWindow.map((w) => w.assetId));
  const shitIds = new Set(shitWindow.map((w) => w.assetId));

  const hitStakes = await listStakes(utcDay, "hit");
  const shitStakes = await listStakes(utcDay, "shit");

  // Tickets = each play on any bag in the top/bottom window
  const hitTickets = hitStakes
    .filter((s) => hitIds.has(s.assetId))
    .map((s) => s.wallet);
  const shitTickets = shitStakes
    .filter((s) => shitIds.has(s.assetId))
    .map((s) => s.wallet);

  // ——— FREE PLAY settle: one prize pool from SHTy, share all correct picks ———
  if (FREE_PLAY) {
    const pool = await getHourPrizePool(utcDay);
    // Hard cap so no settled round can ever exceed TREASURY_MAX_SINGLE
    const prizePool = capDayGamePrize(pool.total, DAY_GAME_MAX_PRIZE);
    const allTickets = [...hitTickets, ...shitTickets];
    const { sendShitFromTreasury } = await import("@/lib/treasury");
    const treas = await playTreasuryHealth();

    const counts = new Map<string, number>();
    for (const w of allTickets) {
      const key = String(w || "").trim();
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const totalTickets = [...counts.values()].reduce((a, b) => a + b, 0);

    type W = {
      wallet: string;
      tickets: number;
      amount: number;
      sig: string | null;
      streakBonus?: number;
      streakSig?: string | null;
    };
    const winners: W[] = [];
    let paidTotal = 0;
    let firstSig: string | null = null;
    let rolled = 0;
    let payoutFailures = 0;
    const streakPays: Array<{
      wallet: string;
      amount: number;
      sig: string | null;
    }> = [];

    if (totalTickets <= 0 || prizePool <= 0) {
      // No winners → roll jackpot to next hour (capped). Do not roll a prize we cannot pay.
      const uncappedRoll = treas.ok
        ? prizePool > 0
          ? prizePool
          : HOUR_PRIZE + pool.jackpot
        : pool.jackpot;
      rolled = capDayGamePrize(uncappedRoll, DAY_GAME_MAX_PRIZE);
      const nextHour = (() => {
        const t = Date.parse(
          utcDay.includes("T") ? utcDay + ":00:00.000Z" : utcDay + "T00:00:00.000Z"
        );
        if (!Number.isFinite(t)) return utcDay;
        return new Date(t + ROUND_MS).toISOString().slice(0, 13);
      })();
      await setHourJackpot(nextHour, rolled, {
        rolledFrom: utcDay,
        rolledAmount: rolled,
      });
    } else {
      const entries = [...counts.entries()].sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        return a[0].localeCompare(b[0]);
      });
      let allocated = 0;
      const shares: Array<{ wallet: string; tickets: number; amount: number }> =
        [];
      for (const [wallet, n] of entries) {
        const amount = capDayGamePrize(
          Math.floor((prizePool * n) / totalTickets),
          DAY_GAME_MAX_PRIZE
        );
        shares.push({ wallet, tickets: n, amount });
        allocated += amount;
      }
      let rem = prizePool - allocated;
      let i = 0;
      while (rem > 0 && shares.length) {
        const s = shares[i % shares.length]!;
        if (s.amount < DAY_GAME_MAX_PRIZE) {
          s.amount += 1;
          rem -= 1;
        } else {
          // All shares at cap — drop remainder rather than exceed
          rem = 0;
          break;
        }
        i += 1;
      }
      for (const s of shares) {
        if (s.amount <= 0) {
          winners.push({ ...s, sig: null });
          continue;
        }
        if (!treas.ok) {
          winners.push({ ...s, sig: null });
          await persistPayoutError(utcDay, {
            phase: "settle",
            winner: s.wallet,
            amount: s.amount,
            reason: `treasury not ready (${treas.code})`,
            treasury: treas,
          });
          payoutFailures += 1;
          continue;
        }
        try {
          const paid = await sendShitFromTreasury(s.wallet, s.amount);
          winners.push({ ...s, sig: paid.signature });
          paidTotal += s.amount;
          if (!firstSig) firstSig = paid.signature;
          const streakN = await playStreakHours(s.wallet, utcDay);
          if (streakN >= PLAY_STREAK_HOURS && PLAY_STREAK_BONUS > 0) {
            try {
              const extra = await sendShitFromTreasury(
                s.wallet,
                PLAY_STREAK_BONUS
              );
              winners[winners.length - 1]!.streakBonus = PLAY_STREAK_BONUS;
              winners[winners.length - 1]!.streakSig = extra.signature;
              paidTotal += PLAY_STREAK_BONUS;
              streakPays.push({
                wallet: s.wallet,
                amount: PLAY_STREAK_BONUS,
                sig: extra.signature,
              });
            } catch (se) {
              const reason = se instanceof Error ? se.message : String(se);
              console.error("[day-game] streak bonus payout failed", {
                utcDay,
                winner: s.wallet,
                amount: PLAY_STREAK_BONUS,
                reason,
              });
              streakPays.push({
                wallet: s.wallet,
                amount: 0,
                sig: null,
              });
            }
          }
        } catch (pe) {
          const reason = pe instanceof Error ? pe.message : String(pe);
          winners.push({ ...s, sig: null });
          payoutFailures += 1;
          await persistPayoutError(utcDay, {
            phase: "settle",
            winner: s.wallet,
            amount: s.amount,
            reason,
          });
        }
      }
    }

    const hitWinners = winners.filter((w) =>
      hitTickets.some((t) => t === w.wallet)
    );
    const shitWinners = winners.filter((w) =>
      shitTickets.some((t) => t === w.wallet)
    );

    const meta = JSON.stringify({
      freePlay: true,
      prizePool,
      prizePoolCapped: pool.capped || pool.uncappedTotal !== prizePool,
      maxPrize: DAY_GAME_MAX_PRIZE,
      base: pool.base,
      jackpotIn: pool.jackpot,
      rolledOut: rolled,
      totalCorrectPicks: totalTickets,
      winners,
      streakPays,
      streakHours: PLAY_STREAK_HOURS,
      streakBonus: PLAY_STREAK_BONUS,
      hitTickets: hitTickets.length,
      shitTickets: shitTickets.length,
      moveCount: moves.length,
      priceRetries,
      boardHealth,
      force: !!opts?.force,
      splitMode: true,
      winWindow: PLAY_WIN_WINDOW,
      treasurySkip: treas.ok ? null : treas,
      payoutFailures,
      hitWindow,
      shitWindow,
    });

    const unpaidSettle =
      payoutFailures > 0 ||
      (winners.some((w) => w.amount > 0) && !firstSig);
    await tursoExecute(
      `UPDATE day_rounds SET
        status = 'settled',
        settled_at = datetime('now'),
        hit_asset_id = ?,
        shit_asset_id = ?,
        hit_pct = ?,
        shit_pct = ?,
        hit_winner = ?,
        shit_winner = ?,
        hit_prize = ?,
        shit_prize = ?,
        hit_fee = 0,
        shit_fee = 0,
        hit_sig = ?,
        shit_sig = ?,
        hit_pot = ?,
        shit_pot = ?,
        meta = ?,
        payout_error = CASE WHEN ? THEN payout_error ELSE NULL END,
        payout_error_at = CASE WHEN ? THEN payout_error_at ELSE NULL END
       WHERE utc_day = ?`,
      [
        hitBag?.assetId || null,
        shitBag?.assetId || null,
        hitBag != null ? Number(hitBag.pct) : null,
        shitBag != null ? Number(shitBag.pct) : null,
        hitWinners.length
          ? hitWinners.length === 1
            ? hitWinners[0]!.wallet
            : `SPLIT:${hitWinners.length}`
          : rolled
            ? "ROLL"
            : null,
        shitWinners.length
          ? shitWinners.length === 1
            ? shitWinners[0]!.wallet
            : `SPLIT:${shitWinners.length}`
          : rolled
            ? "ROLL"
            : null,
        hitWinners.reduce((a, w) => a + w.amount, 0),
        shitWinners.reduce((a, w) => a + w.amount, 0),
        firstSig,
        firstSig,
        Math.floor(prizePool / 2),
        prizePool - Math.floor(prizePool / 2),
        meta,
        unpaidSettle ? 1 : 0,
        unpaidSettle ? 1 : 0,
        utcDay,
      ]
    );

    return {
      ok: true,
      result: {
        utcDay,
        freePlay: true,
        prizePool,
        paidTotal,
        rolled,
        payoutFailures,
        unpaid: unpaidSettle,
        hitBag,
        shitBag,
        winners,
        hitTickets: hitTickets.length,
        shitTickets: shitTickets.length,
        priceRetries,
        boardHealth,
        force: !!opts?.force,
      },
    };
  }

  // re-read round pots after possible force reset
  const round2 = (await getRound(utcDay)) || round;
  const hitPot = round2.hitPot;
  const shitPot = round2.shitPot;

  async function settleSide(opts: {
    side: DaySide;
    pot: number;
    tickets: string[];
    bag: { assetId: string; pct: number } | null;
  }): Promise<{
    winner: string | null;
    winners: Array<{
      wallet: string;
      tickets: number;
      amount: number;
      sig: string | null;
    }>;
    prize: number;
    fee: number;
    prizeSig: string | null;
    feeSig: string | null;
    vrf: Record<string, unknown> | null;
    toTreasury: boolean;
  }> {
    const fee = Math.floor((opts.pot * DAY_HOUSE_FEE_BPS) / 10_000);
    const prize = capDayGamePrize(Math.max(0, opts.pot - fee), DAY_GAME_MAX_PRIZE);
    let winner: string | null = null;
    const winners: Array<{
      wallet: string;
      tickets: number;
      amount: number;
      sig: string | null;
    }> = [];
    let prizeSig: string | null = null;
    let feeSig: string | null = null;
    let vrf: Record<string, unknown> | null = null;

    const { sendShitFromPlayPot } = await import("@/lib/treasury");
    const { PLAY_REV_ADDRESS: revWallet } = await import("@/lib/shit-token");

    // Play → pot. Settle: pot → ALL winning tickets (split) 75%; pot → rev 25%.
    // Weight = ticket count per wallet (multi-play). No single-wallet VRF.
    if (opts.tickets.length === 0 || prize <= 0 || !opts.bag) {
      return {
        winner: null,
        winners: [],
        prize: 0,
        fee: 0,
        prizeSig: null,
        feeSig: null,
        vrf: { empty: true, reason: "no tickets or bag", mode: "split" },
        toTreasury: false,
      };
    }

    try {
      const counts = new Map<string, number>();
      for (const w of opts.tickets) {
        const key = String(w || "").trim();
        if (!key) continue;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      const totalTickets = [...counts.values()].reduce((a, b) => a + b, 0);
      if (totalTickets <= 0) {
        return {
          winner: null,
          winners: [],
          prize: 0,
          fee: 0,
          prizeSig: null,
          feeSig: null,
          vrf: { empty: true, reason: "no valid tickets", mode: "split" },
          toTreasury: false,
        };
      }

      const entries = [...counts.entries()].sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        return a[0].localeCompare(b[0]);
      });
      let allocated = 0;
      const shares: Array<{ wallet: string; tickets: number; amount: number }> =
        [];
      for (const [wallet, n] of entries) {
        const amount = Math.floor((prize * n) / totalTickets);
        shares.push({ wallet, tickets: n, amount });
        allocated += amount;
      }
      let rem = prize - allocated;
      let i = 0;
      while (rem > 0 && shares.length) {
        shares[i % shares.length]!.amount += 1;
        rem -= 1;
        i += 1;
      }

      vrf = {
        mode: "split",
        ticketCount: totalTickets,
        walletCount: shares.length,
        bag: opts.bag.assetId,
        side: opts.side,
        shares: shares.map((s) => ({
          wallet: s.wallet,
          tickets: s.tickets,
          amount: s.amount,
        })),
      };

      for (const s of shares) {
        if (s.amount <= 0) {
          winners.push({ ...s, sig: null });
          continue;
        }
        try {
          const paid = await sendShitFromPlayPot(s.wallet, s.amount);
          winners.push({ ...s, sig: paid.signature });
          if (!prizeSig) prizeSig = paid.signature;
        } catch (pe) {
          const reason = pe instanceof Error ? pe.message : String(pe);
          winners.push({ ...s, sig: null });
          await persistPayoutError(utcDay, {
            phase: "settle-side",
            side: opts.side,
            winner: s.wallet,
            amount: s.amount,
            reason,
          });
          vrf = {
            ...(vrf || {}),
            payError: reason,
            payErrorWallet: s.wallet,
          };
        }
      }

      const paidWallets = winners.filter((w) => w.amount > 0);
      if (paidWallets.length === 1) {
        winner = paidWallets[0]!.wallet;
      } else if (paidWallets.length > 1) {
        winner = `SPLIT:${paidWallets.length}`;
      }

      if (fee > 0) {
        try {
          const feePaid = await sendShitFromPlayPot(revWallet, fee);
          feeSig = feePaid.signature;
          vrf = {
            ...(vrf || {}),
            houseFee: fee,
            houseSink: revWallet,
            houseMode: "pot_to_rev",
          };
        } catch (fe) {
          vrf = {
            ...(vrf || {}),
            feeError: fe instanceof Error ? fe.message : String(fe),
            houseSink: revWallet,
          };
        }
      }
    } catch (e) {
      vrf = {
        mode: "split",
        error: e instanceof Error ? e.message : String(e),
      };
      return {
        winner,
        winners,
        prize: winners.some((w) => w.sig) ? prize : 0,
        fee,
        prizeSig,
        feeSig,
        vrf,
        toTreasury: false,
      };
    }

    return {
      winner,
      winners,
      prize,
      fee,
      prizeSig,
      feeSig,
      vrf,
      toTreasury: false,
    };
  }

  const hitRes = await settleSide({
    side: "hit",
    pot: hitPot,
    tickets: hitTickets,
    bag: hitBag,
  });
  const shitRes = await settleSide({
    side: "shit",
    pot: shitPot,
    tickets: shitTickets,
    bag: shitBag,
  });

  const meta = JSON.stringify({
    hitVrf: hitRes.vrf,
    shitVrf: shitRes.vrf,
    hitWinners: hitRes.winners,
    shitWinners: shitRes.winners,
    hitTickets: hitTickets.length,
    shitTickets: shitTickets.length,
    moveCount: moves.length,
    priceRetries,
    boardHealth,
    force: !!opts?.force,
    splitMode: true,
  });

  await tursoExecute(
    `UPDATE day_rounds SET
      status = 'settled',
      settled_at = datetime('now'),
      hit_asset_id = ?,
      shit_asset_id = ?,
      hit_pct = ?,
      shit_pct = ?,
      hit_winner = ?,
      shit_winner = ?,
      hit_prize = ?,
      shit_prize = ?,
      hit_fee = ?,
      shit_fee = ?,
      hit_sig = ?,
      shit_sig = ?,
      meta = ?
     WHERE utc_day = ?`,
    [
      hitBag?.assetId || null,
      shitBag?.assetId || null,
      hitBag != null ? Number(hitBag.pct) : null,
      shitBag != null ? Number(shitBag.pct) : null,
      hitRes.winner,
      shitRes.winner,
      Number(hitRes.prize) || 0,
      Number(shitRes.prize) || 0,
      Number(hitRes.fee) || 0,
      Number(shitRes.fee) || 0,
      hitRes.prizeSig,
      shitRes.prizeSig,
      meta,
      utcDay,
    ]
  );

  return {
    ok: true,
    result: {
      utcDay,
      hitBag,
      shitBag,
      hit: hitRes,
      shit: shitRes,
      hitTickets: hitTickets.length,
      shitTickets: shitTickets.length,
      priceRetries,
      boardHealth,
      force: !!opts?.force,
    },
  };
}
