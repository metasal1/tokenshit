/**
 * Day-game prize pot / payout helpers.
 * Round pots (incl. jackpot rollover) and individual winner sends are capped
 * so they never exceed the treasury single-transfer safety limit.
 */

/** Hard cap on day-game round prize pots (incl. rollover) and winner payouts. */
export const DAY_GAME_MAX_PRIZE = 1_000_000;

export type NormalizedPrizePool = {
  base: number;
  jackpot: number;
  total: number;
  /** base + jackpot before the 1M cap */
  uncappedTotal: number;
  capped: boolean;
};

/** Cap a whole-token amount at DAY_GAME_MAX_PRIZE (floor, non-negative). */
export function capDayGamePrize(
  amount: number,
  max: number = DAY_GAME_MAX_PRIZE
): number {
  const n = Math.max(0, Math.floor(Number(amount) || 0));
  const m = Math.max(0, Math.floor(Number(max) || 0));
  return Math.min(n, m);
}

/**
 * Normalize base + jackpot into a display/payout pool.
 * Prefer keeping `base`; shrink jackpot so total never exceeds `max`.
 */
export function normalizePrizePool(
  base: number,
  jackpot: number,
  max: number = DAY_GAME_MAX_PRIZE
): NormalizedPrizePool {
  const b = Math.max(0, Math.floor(Number(base) || 0));
  const j = Math.max(0, Math.floor(Number(jackpot) || 0));
  const uncappedTotal = b + j;
  const total = Math.min(uncappedTotal, Math.max(0, Math.floor(Number(max) || 0)));
  const cappedJackpot = Math.max(0, total - Math.min(b, total));
  return {
    base: Math.min(b, total),
    jackpot: cappedJackpot,
    total,
    uncappedTotal,
    capped: uncappedTotal > total,
  };
}

/** Split an amount into sequential chunks each <= chunkMax. */
export function splitPayoutChunks(
  amount: number,
  chunkMax: number
): number[] {
  const total = Math.max(0, Math.floor(Number(amount) || 0));
  const max = Math.max(1, Math.floor(Number(chunkMax) || 0));
  if (total <= 0) return [];
  const out: number[] = [];
  let rem = total;
  while (rem > 0) {
    const chunk = Math.min(rem, max);
    out.push(chunk);
    rem -= chunk;
  }
  return out;
}

/**
 * Resolve how much to send on retry for a recorded (possibly over-cap) prize.
 * - Default: cap at DAY_GAME_MAX_PRIZE (safe single transfer).
 * - split=true: pay the full recorded amount in chunks <= chunkMax.
 */
export function resolveRetryPayoutAmount(opts: {
  recordedAmount: number;
  split?: boolean;
  maxPrize?: number;
  chunkMax?: number;
}): { payTotal: number; chunks: number[]; capped: boolean } {
  const recorded = Math.max(0, Math.floor(Number(opts.recordedAmount) || 0));
  const maxPrize = opts.maxPrize ?? DAY_GAME_MAX_PRIZE;
  const chunkMax = opts.chunkMax ?? DAY_GAME_MAX_PRIZE;
  if (opts.split) {
    const chunks = splitPayoutChunks(recorded, chunkMax);
    return {
      payTotal: recorded,
      chunks,
      capped: false,
    };
  }
  const payTotal = capDayGamePrize(recorded, maxPrize);
  return {
    payTotal,
    chunks: payTotal > 0 ? [payTotal] : [],
    capped: recorded > payTotal,
  };
}

/** Settled round with a real winner + prize but no payout signature. */
export function isUnpaidWinnerPayout(opts: {
  winner: string | null | undefined;
  prize: number | null | undefined;
  sig: string | null | undefined;
}): boolean {
  const winner = String(opts.winner || "").trim();
  if (!winner || winner === "ROLL" || winner.startsWith("ROLL")) return false;
  const prize = Number(opts.prize || 0);
  if (!(prize > 0)) return false;
  const sig = String(opts.sig || "").trim();
  return !sig;
}

/** True when either HIT or SHIT side is unpaid on a free-play / split round. */
export function roundHasUnpaidPayout(opts: {
  hitWinner?: string | null;
  shitWinner?: string | null;
  hitPrize?: number | null;
  shitPrize?: number | null;
  hitSig?: string | null;
  shitSig?: string | null;
}): boolean {
  const anySig =
    !!String(opts.hitSig || "").trim() || !!String(opts.shitSig || "").trim();
  if (anySig) return false;
  return (
    isUnpaidWinnerPayout({
      winner: opts.hitWinner,
      prize: opts.hitPrize,
      sig: opts.hitSig,
    }) ||
    isUnpaidWinnerPayout({
      winner: opts.shitWinner,
      prize: opts.shitPrize,
      sig: opts.shitSig,
    })
  );
}
