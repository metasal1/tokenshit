/**
 * Pure helpers for day-game hardening:
 * - settle close-snapshot guard (do not overwrite catch-up closes)
 * - stale empty-round jackpot carry (never lose rolled jackpot)
 */

export const HARDEN_ROUND_MS = 60 * 60 * 1000;

export type HardenRoundMeta = {
  jackpot?: number;
  rolledAmount?: number;
  rolledFrom?: string;
  rolledOut?: number;
  rolledTo?: string | null;
  staleClosed?: boolean;
  reason?: string;
  closedAt?: string;
  stakeCount?: number;
  [k: string]: unknown;
};

/** Next UTC hour key after `hourKey` (`YYYY-MM-DDTHH`). */
export function nextUtcHourKey(hourKey: string): string {
  const t = Date.parse(hourKey + ":00:00.000Z");
  if (!Number.isFinite(t)) return hourKey;
  return new Date(t + HARDEN_ROUND_MS).toISOString().slice(0, 13);
}

/** Previous UTC hour key before `hourKey`. */
export function previousUtcHourKey(hourKey: string): string {
  const t = Date.parse(hourKey + ":00:00.000Z");
  if (!Number.isFinite(t)) return hourKey;
  return new Date(t - HARDEN_ROUND_MS).toISOString().slice(0, 13);
}

/**
 * On `action=settle`, only (re)take a close snapshot when the round has none
 * yet, or when settling the hour that just ended. Catch-up settles must not
 * overwrite an existing close with live prices.
 */
export function shouldSnapshotCloseOnSettle(opts: {
  closeSnapAt: string | null | undefined;
  roundKey: string;
  nowHour: string;
}): boolean {
  if (!opts.closeSnapAt) return true;
  return opts.roundKey === previousUtcHourKey(opts.nowHour);
}

/** Jackpot sitting on a round that must be preserved across a stale sweep. */
export function jackpotToCarryFromMeta(meta: HardenRoundMeta | null | undefined): number {
  if (!meta || typeof meta !== "object") return 0;
  const j = Math.max(0, Math.floor(Number(meta.jackpot || 0)));
  if (j > 0) return j;
  // Fallback: some rows only recorded rolledAmount when the jackpot was applied
  return Math.max(0, Math.floor(Number(meta.rolledAmount || 0)));
}

/**
 * Decide how much jackpot to write onto the next open round when closing a
 * stale empty round. Never shrinks an existing next jackpot; skips when this
 * round already recorded the same carry (idempotent re-sweep).
 */
export function resolveStaleJackpotCarry(opts: {
  fromKey: string;
  carry: number;
  nextMeta: HardenRoundMeta | null | undefined;
}): { jackpot: number; skip: boolean } {
  const carry = Math.max(0, Math.floor(Number(opts.carry) || 0));
  const next = opts.nextMeta && typeof opts.nextMeta === "object" ? opts.nextMeta : {};
  const existing = Math.max(0, Math.floor(Number(next.jackpot || 0)));

  if (carry <= 0) {
    return { jackpot: existing, skip: true };
  }

  // Already applied this round's roll onto next — do not double-count
  if (
    String(next.rolledFrom || "") === opts.fromKey &&
    Math.max(0, Math.floor(Number(next.rolledAmount || next.jackpot || 0))) >=
      carry
  ) {
    return { jackpot: Math.max(existing, carry), skip: true };
  }

  return { jackpot: Math.max(existing, carry), skip: false };
}

/** Meta written onto a stale-closed empty round (preserves prior fields). */
export function buildStaleClosedMeta(
  existing: HardenRoundMeta | null | undefined,
  opts: {
    closedAt: string;
    rolledOut: number;
    rolledTo: string | null;
  }
): HardenRoundMeta {
  const base =
    existing && typeof existing === "object" ? { ...existing } : {};
  return {
    ...base,
    staleClosed: true,
    reason: "empty_past_round",
    closedAt: opts.closedAt,
    stakeCount: 0,
    rolledOut: Math.max(0, Math.floor(Number(opts.rolledOut) || 0)),
    rolledTo: opts.rolledTo,
  };
}
