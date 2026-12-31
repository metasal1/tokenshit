import { type NextRequest } from "next/server";
import { SHIT_DECIMALS, SHIT_MINT, SHIT_SYMBOL } from "@/lib/shit-token";
import { USDC_MINT } from "@/lib/buy-fee";
import {
  getSolBalance,
  getTokenUiBalance,
  logRpcFailure,
} from "@/lib/solana-rpc";

export const dynamic = "force-dynamic";

const USDC_DECIMALS = 6;

const NO_STORE = {
  "Cache-Control": "no-store",
} as const;

/**
 * GET /api/wallet/balances?address=
 * SOL + USDC + TOKENSHIT ui balances for swap desk / wallet sheet.
 * Serves ≤5m stale cache when all RPCs fail (marked stale).
 * Returns 503 only when RPC fails and no usable stale value exists.
 */
export async function GET(request: NextRequest) {
  const address = request.nextUrl.searchParams.get("address") || "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
    return Response.json(
      { error: "Invalid address" },
      { status: 400, headers: NO_STORE }
    );
  }

  const { getClientIp, rateLimitIp } = await import("@/lib/api-guard");
  const limited = await rateLimitIp({
    ip: getClientIp(request),
    bucket: "wallet_bal",
    limit: 120,
    windowHours: 1,
  });
  if (limited) return limited;

  try {
    const [solBal, usdc, shit] = await Promise.all([
      getSolBalance(address),
      getTokenUiBalance(address, USDC_MINT, USDC_DECIMALS),
      getTokenUiBalance(address, SHIT_MINT, SHIT_DECIMALS),
    ]);

    const stale = !!(solBal.stale || usdc.stale || shit.stale);

    return Response.json(
      {
        address,
        sol: solBal.sol,
        lamports: String(solBal.lamports),
        usdc: usdc.ui,
        usdcRaw: usdc.raw,
        shit: shit.ui,
        shitRaw: shit.raw,
        symbol: SHIT_SYMBOL,
        stale,
        mints: {
          usdc: USDC_MINT,
          shit: SHIT_MINT,
        },
      },
      {
        headers: {
          "Cache-Control": stale ? "no-store" : "private, max-age=10",
        },
      }
    );
  } catch (e) {
    logRpcFailure("wallet/balances", e);
    return Response.json(
      { error: "Balance lookup unavailable", code: "rpc_unavailable" },
      { status: 503, headers: NO_STORE }
    );
  }
}
