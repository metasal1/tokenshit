import { getTreasuryBalances, getPlayPotBalances, getPlayRevBalances } from "@/lib/treasury";
import {
  CLAIM_GH_FORK,
  CLAIM_X_FOLLOW,
  CLAIM_X_TWEET,
  CLAIM_X_VERIFIED,
  GLOBAL_TREASURY_DAILY_DROP,
  REFERRAL_REWARD_SHIT,
  SHIT_MINT,
  SHIT_SYMBOL,
  TREASURY_ADDRESS,
  PLAY_POT_ADDRESS,
  PLAY_REV_ADDRESS,
} from "@/lib/shit-token";
import {
  buildDropSchedule,
  getLastDrop,
  hasDroppedToday,
} from "@/lib/treasury-drop";

export const dynamic = "force-dynamic";
export const revalidate = 15;

export async function GET() {
  const now = new Date();
  try {
    const [bal, pot, lastDrop, droppedToday, rev] = await Promise.all([
      getTreasuryBalances(),
      getPlayPotBalances().catch(() => null),
      getLastDrop(),
      hasDroppedToday(now),
      getPlayRevBalances().catch(() => null),
    ]);
    const schedule = buildDropSchedule(now);

    const stale = !!(bal.stale || pot?.stale || rev?.stale);

    return Response.json(
      {
        ...bal,
        stale,
        symbol: SHIT_SYMBOL,
        mint: SHIT_MINT,
        treasury: TREASURY_ADDRESS,
        pot: pot
          ? {
              address: pot.address,
              shit: pot.shit,
              sol: pot.sol,
              stale: !!pot.stale,
            }
          : {
              address: PLAY_POT_ADDRESS,
              shit: 0,
              sol: 0,
            },
        rev: rev
          ? {
              address: rev.address,
              shit: rev.shit,
              sol: rev.sol,
              stale: !!rev.stale,
            }
          : {
              address: PLAY_REV_ADDRESS,
              shit: 0,
              sol: 0,
            },
        global: {
          ...schedule,
          droppedToday,
          lastDrop,
          serverNow: now.toISOString(),
          serverNowMs: now.getTime(),
        },
        claims: {
          x_tweet: CLAIM_X_TWEET,
          x_follow: CLAIM_X_FOLLOW,
          x_verified: CLAIM_X_VERIFIED,
          gh_fork: CLAIM_GH_FORK,
          referral: REFERRAL_REWARD_SHIT,
          daily_drop: GLOBAL_TREASURY_DAILY_DROP,
        },
      },
      {
        headers: {
          "Cache-Control": stale
            ? "public, s-maxage=5, stale-while-revalidate=30, max-age=5"
            : "public, s-maxage=15, stale-while-revalidate=60, max-age=10",
        },
      }
    );
  } catch (e) {
    const schedule = buildDropSchedule(now);
    const msg = e instanceof Error ? e.message : String(e);
    const rpcBusy = /rpc.?unavailable|rate limit|429|busy/i.test(msg);
    return Response.json(
      {
        error: rpcBusy
          ? "Balance lookup unavailable"
          : msg,
        code: rpcBusy ? "rpc_unavailable" : undefined,
        address: TREASURY_ADDRESS,
        mint: SHIT_MINT,
        shit: 0,
        sol: 0,
        pot: { address: PLAY_POT_ADDRESS, shit: 0, sol: 0 },
        rev: { address: PLAY_REV_ADDRESS, shit: 0, sol: 0 },
        global: {
          ...schedule,
          droppedToday: false,
          lastDrop: null,
          serverNow: now.toISOString(),
          serverNowMs: now.getTime(),
        },
      },
      { status: rpcBusy ? 503 : 500 }
    );
  }
}
