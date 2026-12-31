/**
 * Pure play-gate decision from a balance lookup result.
 * RPC failure must never look like "have 0".
 */
export function playBalanceGate(
  lookup: { ok: true; ui: number } | { ok: false },
  minBalance = 2_000
):
  | { ok: true; ui: number }
  | { ok: false; status: 403 | 503; error: string } {
  if (!lookup.ok) {
    return {
      ok: false,
      status: 503,
      error: "Couldn't check $TOKENSHIT balance — retry",
    };
  }
  if (lookup.ui < minBalance) {
    return {
      ok: false,
      status: 403,
      error: `Hold at least ${minBalance.toLocaleString()} $TOKENSHIT to play (have ${Math.floor(lookup.ui).toLocaleString()}). Claim or buy — don't dump.`,
    };
  }
  return { ok: true, ui: lookup.ui };
}
