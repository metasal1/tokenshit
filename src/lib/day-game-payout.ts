/**
 * Pure helpers for day-game unpaid payout retry: claim TTL, selection,
 * partial split-sig merge. Kept free of Turso/RPC so unit tests stay hermetic.
 */

export const PAYOUT_CLAIM_TTL_MS = 5 * 60_000;
/** Max unpaid rounds auto-retried per cron tick. */
export const AUTO_RETRY_MAX_PER_TICK = 3;

export type PayoutClaim = {
  id?: string;
  at?: string;
  doneAt?: string;
  split?: boolean;
};

export type UnpaidRoundCandidate = {
  utcDay: string;
  hitWinner?: string | null;
  shitWinner?: string | null;
  hitPrize?: number | null;
  shitPrize?: number | null;
  hitSig?: string | null;
  shitSig?: string | null;
  payoutError?: string | null;
  meta?: string | null;
  settledAt?: string | null;
};

export type WinnerPayoutRow = {
  wallet: string;
  tickets: number;
  amount: number;
  sig: string | null;
  /** Per-chunk signatures for split transfers (persisted ASAP). */
  chunkSigs?: string[];
  streakBonus?: number;
  streakSig?: string | null;
};

export function parsePayoutClaim(meta: unknown): PayoutClaim | null {
  if (!meta || typeof meta !== "object") return null;
  const c = (meta as { payoutClaim?: unknown }).payoutClaim;
  if (!c || typeof c !== "object") return null;
  return c as PayoutClaim;
}

/** True when an in-flight claim is still within TTL (blocks concurrent pay). */
export function isPayoutClaimActive(
  claim: PayoutClaim | null | undefined,
  nowMs = Date.now(),
  ttlMs = PAYOUT_CLAIM_TTL_MS
): boolean {
  if (!claim?.at) return false;
  if (claim.doneAt) return false;
  const at = Date.parse(String(claim.at));
  if (!Number.isFinite(at)) return false;
  const age = nowMs - at;
  return age >= 0 && age < ttlMs;
}

/**
 * Whether a conditional claim UPDATE should match this row.
 * Mirrors SQL: sigs empty AND (claim null OR expired).
 */
export function canAcquirePayoutClaim(opts: {
  hitSig?: string | null;
  shitSig?: string | null;
  claim?: PayoutClaim | null;
  nowMs?: number;
  ttlMs?: number;
}): boolean {
  const hasSig =
    !!String(opts.hitSig || "").trim() || !!String(opts.shitSig || "").trim();
  if (hasSig) return false;
  return !isPayoutClaimActive(opts.claim, opts.nowMs, opts.ttlMs);
}

/**
 * Select unpaid settled rounds for auto-retry: oldest first, require
 * payout_error (or unpaid), skip any with a payout sig, cap at limit.
 */
export function selectUnpaidRoundsForRetry(
  rounds: UnpaidRoundCandidate[],
  opts?: {
    limit?: number;
    nowMs?: number;
    requirePayoutError?: boolean;
    roundHasUnpaid: (r: UnpaidRoundCandidate) => boolean;
  }
): UnpaidRoundCandidate[] {
  const limit = Math.max(
    1,
    Math.min(AUTO_RETRY_MAX_PER_TICK, opts?.limit ?? AUTO_RETRY_MAX_PER_TICK)
  );
  const requireErr = opts?.requirePayoutError !== false;
  const sorted = [...rounds].sort((a, b) =>
    String(a.utcDay).localeCompare(String(b.utcDay))
  );
  const out: UnpaidRoundCandidate[] = [];
  for (const r of sorted) {
    if (out.length >= limit) break;
    const hasSig =
      !!String(r.hitSig || "").trim() || !!String(r.shitSig || "").trim();
    if (hasSig) continue;
    if (!opts?.roundHasUnpaid(r)) continue;
    if (requireErr && !String(r.payoutError || "").trim()) continue;
    out.push(r);
  }
  return out;
}

/** Remaining chunk amounts after already-persisted chunkSigs. */
export function remainingPayoutChunks(
  allChunks: number[],
  chunkSigs: string[] | null | undefined
): { remaining: number[]; paidCount: number } {
  const paidCount = Array.isArray(chunkSigs)
    ? chunkSigs.filter((s) => !!String(s || "").trim()).length
    : 0;
  return {
    paidCount,
    remaining: allChunks.slice(paidCount),
  };
}

/**
 * Merge a newly landed chunk signature into the winners array.
 * Sets `sig` to the first chunk sig once any chunk lands.
 */
export function mergeWinnerChunkSig(
  winners: WinnerPayoutRow[],
  wallet: string,
  signature: string
): WinnerPayoutRow[] {
  const sig = String(signature || "").trim();
  if (!sig) return winners.map((w) => ({ ...w }));
  return winners.map((w) => {
    if (w.wallet !== wallet) return { ...w };
    const prev = Array.isArray(w.chunkSigs) ? [...w.chunkSigs] : [];
    if (!prev.includes(sig)) prev.push(sig);
    return {
      ...w,
      sig: String(w.sig || "").trim() || sig,
      chunkSigs: prev,
    };
  });
}

/** True when rowsAffected from a conditional claim UPDATE means we won the race. */
export function claimUpdateSucceeded(rowsAffected: number | null | undefined): boolean {
  return Number(rowsAffected || 0) === 1;
}
