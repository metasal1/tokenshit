import { type NextRequest } from "next/server";
import { SHIT_DECIMALS, SHIT_MINT, SHIT_SYMBOL } from "@/lib/shit-token";
import {
  TOKEN_2022_PROGRAM_ID,
  getTokenUiBalance,
  logRpcFailure,
  tryDasFungibleBalance,
} from "@/lib/solana-rpc";

export const dynamic = "force-dynamic";

const NO_STORE = {
  "Cache-Control": "no-store",
} as const;

/**
 * GET /api/wallet/shit-balance?address=
 * TOKENSHIT (Token-2022) ui balance for a wallet.
 * Uses getTokenAccountsByOwner across mint + both token programs;
 * optional Helius DAS getAssetsByOwner only as a soft supplement.
 * Serves ≤5m stale cache when all RPCs fail (marked stale).
 */
export async function GET(request: NextRequest) {
  const address = request.nextUrl.searchParams.get("address") || "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
    return Response.json(
      { error: "Invalid address" },
      { status: 400, headers: NO_STORE }
    );
  }

  try {
    let bal = await getTokenUiBalance(address, SHIT_MINT, SHIT_DECIMALS);
    let stale = bal.stale;

    // Optional DAS when empty (index lag) — never fail the request if DAS is down
    if (Number(bal.raw) === 0 && !bal.stale) {
      const das = await tryDasFungibleBalance(
        address,
        SHIT_MINT,
        SHIT_DECIMALS
      );
      if (das && Number(das.raw) > 0) {
        bal = { ...das, stale: false };
        stale = false;
      }
    }

    return Response.json(
      {
        mint: SHIT_MINT,
        symbol: SHIT_SYMBOL,
        decimals: bal.decimals,
        raw: bal.raw,
        balance: bal.ui,
        stale,
        program: TOKEN_2022_PROGRAM_ID,
      },
      {
        headers: {
          "Cache-Control": stale ? "no-store" : "private, max-age=15",
        },
      }
    );
  } catch (e) {
    logRpcFailure("wallet/shit-balance", e);
    return Response.json(
      { error: "Balance lookup unavailable", code: "rpc_unavailable" },
      { status: 503, headers: NO_STORE }
    );
  }
}
