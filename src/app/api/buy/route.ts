import { type NextRequest } from "next/server";
import {
  BUY_FEE_BPS,
  SHIT_FEE_ATA,
  SHIT_MINT,
  SOL_MINT,
} from "@/lib/buy-fee";
import {
  buildSwapWithShitFallback,
  quoteWithShitFallback,
} from "@/lib/jup-route";
import { getClientIp, isSolanaAddress, rateLimitIp } from "@/lib/api-guard";

export const dynamic = "force-dynamic";

const MAX_BUY_LAMPORTS = 50 * 1e9;
const MIN_BUY_LAMPORTS = 1_000_000;

export async function GET(request: NextRequest) {
  const ip = getClientIp(request);
  const limited = await rateLimitIp({
    ip,
    bucket: "jup_quote",
    limit: 60,
    windowHours: 1,
  });
  if (limited) return limited;

  const sp = request.nextUrl.searchParams;
  const amountLamports = sp.get("amountLamports") || "100000000";
  if (!/^\d+$/.test(amountLamports)) {
    return Response.json({ error: "invalid amountLamports" }, { status: 400 });
  }
  const n = Number(amountLamports);
  if (n < MIN_BUY_LAMPORTS || n > MAX_BUY_LAMPORTS) {
    return Response.json(
      {
        error: `amountLamports must be ${MIN_BUY_LAMPORTS}–${MAX_BUY_LAMPORTS}`,
      },
      { status: 400 }
    );
  }
  const slippageBps = sp.get("slippageBps") || "150";
  const withFee = sp.get("fee") === "1";

  try {
    let quoted = await quoteWithShitFallback({
      inputMint: SOL_MINT,
      outputMint: SHIT_MINT,
      amount: amountLamports,
      slippageBps,
      platformFeeBps: withFee ? BUY_FEE_BPS : undefined,
    });
    if (!quoted.ok && withFee) {
      quoted = await quoteWithShitFallback({
        inputMint: SOL_MINT,
        outputMint: SHIT_MINT,
        amount: amountLamports,
        slippageBps,
      });
      if (quoted.ok) {
        return Response.json({
          quote: quoted.quote,
          feeBps: 0,
          feeAccount: null,
          inputMint: SOL_MINT,
          outputMint: SHIT_MINT,
          route: quoted.route,
          warning: quoted.warning,
        });
      }
    }
    if (!quoted.ok) {
      return Response.json(
        {
          error: quoted.error,
          code: quoted.code,
          hint: quoted.hint,
          links: quoted.links,
          data: quoted.data,
        },
        { status: quoted.status }
      );
    }
    return Response.json({
      quote: quoted.quote,
      feeBps: withFee ? BUY_FEE_BPS : 0,
      feeAccount: withFee ? SHIT_FEE_ATA : null,
      inputMint: SOL_MINT,
      outputMint: SHIT_MINT,
      route: quoted.route,
      warning: quoted.warning,
    });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const ip = getClientIp(request);
    const limited = await rateLimitIp({
      ip,
      bucket: "jup_swap_build",
      limit: 40,
      windowHours: 1,
    });
    if (limited) return limited;

    const body = await request.json();
    const quoteResponse = body.quoteResponse || body.quote;
    const userPublicKey = String(body.userPublicKey || "");
    if (!quoteResponse || !userPublicKey) {
      return Response.json(
        { error: "quoteResponse and userPublicKey required" },
        { status: 400 }
      );
    }
    if (!isSolanaAddress(userPublicKey)) {
      return Response.json({ error: "invalid userPublicKey" }, { status: 400 });
    }

    const inMint = String(
      (quoteResponse as { inputMint?: string }).inputMint || ""
    );
    const outMint = String(
      (quoteResponse as { outputMint?: string }).outputMint || ""
    );
    if (inMint && inMint !== SOL_MINT) {
      return Response.json({ error: "buy input must be SOL" }, { status: 400 });
    }
    if (outMint && outMint !== SHIT_MINT) {
      return Response.json(
        { error: "buy output must be TOKENSHIT" },
        { status: 400 }
      );
    }

    const useFee =
      body.fee === true ||
      body.fee === 1 ||
      (body.feeBps != null && Number(body.feeBps) > 0);

    const built = await buildSwapWithShitFallback({
      quoteResponse: quoteResponse as Record<string, unknown>,
      userPublicKey,
      feeAccount: useFee ? body.feeAccount || SHIT_FEE_ATA : null,
      preferLegacy: true,
    });
    if (!built.ok) {
      return Response.json(
        { error: built.error || "Could not build buy transaction — try again" },
        { status: built.status }
      );
    }
    return Response.json({
      ...built.data,
      feeBps: useFee && built.data.feeAccount !== null ? BUY_FEE_BPS : 0,
      feeAccount: useFee ? SHIT_FEE_ATA : null,
      legacy: built.legacy,
      route: built.route,
    });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
