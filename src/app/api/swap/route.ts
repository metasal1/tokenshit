import { type NextRequest } from "next/server";
import { SHIT_MINT, SOL_MINT, USDC_MINT } from "@/lib/buy-fee";
import {
  buildSwapWithShitFallback,
  quoteWithShitFallback,
} from "@/lib/jup-route";
import { getClientIp, isSolanaAddress, rateLimitIp } from "@/lib/api-guard";

export const dynamic = "force-dynamic";

const ALLOWED = new Set([SHIT_MINT, SOL_MINT, USDC_MINT]);

function isMint(s: string) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && ALLOWED.has(s);
}

/**
 * GET /api/swap?inputMint=&outputMint=&amount=&slippageBps=150
 * amount = raw integer (e.g. USDC/TOKENSHIT 6dp: 1 USDC = 1000000)
 */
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
  const inputMint = String(sp.get("inputMint") || "");
  const outputMint = String(sp.get("outputMint") || "");
  const amount = String(sp.get("amount") || "");
  const slippageBps = sp.get("slippageBps") || "150";

  if (!isMint(inputMint) || !isMint(outputMint)) {
    return Response.json(
      {
        error:
          "inputMint/outputMint must be SOL, USDC, or TOKENSHIT (allowed mints only)",
      },
      { status: 400 }
    );
  }
  if (inputMint === outputMint) {
    return Response.json({ error: "Same mint" }, { status: 400 });
  }
  if (!/^\d+$/.test(amount) || amount === "0") {
    return Response.json(
      { error: "amount must be positive integer (raw units)" },
      { status: 400 }
    );
  }
  if (amount.length > 15) {
    return Response.json({ error: "amount too large" }, { status: 400 });
  }

  try {
    const quoted = await quoteWithShitFallback({
      inputMint,
      outputMint,
      amount,
      slippageBps,
    });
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
      inputMint,
      outputMint,
      amount,
      route: quoted.route,
      warning: quoted.warning,
    });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}

/**
 * POST /api/swap
 * Body: { quoteResponse, userPublicKey, asLegacyTransaction? }
 */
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
    const preferLegacy = body.asLegacyTransaction !== false;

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
    if (inMint && !ALLOWED.has(inMint)) {
      return Response.json(
        { error: "quote input mint not allowed" },
        { status: 400 }
      );
    }
    if (outMint && !ALLOWED.has(outMint)) {
      return Response.json(
        { error: "quote output mint not allowed" },
        { status: 400 }
      );
    }

    const built = await buildSwapWithShitFallback({
      quoteResponse: quoteResponse as Record<string, unknown>,
      userPublicKey,
      preferLegacy,
    });
    if (!built.ok) {
      return Response.json({ error: built.error }, { status: 502 });
    }
    return Response.json({
      ...built.data,
      legacy: built.legacy,
      route: built.route,
    });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
