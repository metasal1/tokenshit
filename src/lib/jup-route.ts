/**
 * Jupiter routing for $TOKENSHIT.
 * Swap v1 quote currently flags the mint TOKEN_NOT_TRADABLE even though
 * Swap v2 / Ultra still return a live route (Pump.fun AMM + Raydium CP).
 * v1 /swap can still build a versioned tx from a v2 quoteResponse.
 */
import {
  JUP_QUOTE,
  JUP_SWAP,
  SHIT_MINT,
  jupHeaders,
} from "@/lib/buy-fee";
import { shitBuyUrl, shitChartUrl } from "@/lib/shit-token";

export const JUP_QUOTE_V2 =
  process.env.JUP_QUOTE_V2_URL || "https://lite-api.jup.ag/swap/v2/quote";
export const JUP_ORDER_V2 =
  process.env.JUP_ORDER_V2_URL || "https://lite-api.jup.ag/swap/v2/order";
export const JUP_ULTRA_ORDER =
  process.env.JUP_ULTRA_ORDER_URL || "https://lite-api.jup.ag/ultra/v1/order";

const RAYDIUM_POOL = "Hekn4oWpGpmWTpJTW9Fh6CcbhGWU8ene494HYsymKXQa";

export type JupQuoteResult = {
  ok: true;
  quote: Record<string, unknown>;
  route: "v1" | "v2" | "ultra";
  warning?: string;
};

export const THIN_LIQUIDITY_WARNING =
  "$TOKENSHIT liquidity is thin. Price can move a lot on modest size — use a small amount and check the quote before signing.";

export type JupQuoteFail = {
  ok: false;
  status: number;
  error: string;
  code?: string;
  hint?: string;
  links?: { jupiter: string; dexscreener: string; raydium: string };
  data?: unknown;
};

function involvesShit(inputMint: string, outputMint: string): boolean {
  return inputMint === SHIT_MINT || outputMint === SHIT_MINT;
}

function isNotTradable(data: Record<string, unknown>, text: string): boolean {
  const code = String(data.errorCode || data.code || "");
  const err = String(data.error || data.message || text);
  return (
    code === "TOKEN_NOT_TRADABLE" ||
    /not tradable/i.test(err)
  );
}

export function shitTradeLinks() {
  return {
    jupiter: shitBuyUrl(),
    dexscreener: shitChartUrl(),
    raydium: `https://dexscreener.com/solana/${RAYDIUM_POOL}`,
  };
}

export function friendlyUntradable(raw?: string): JupQuoteFail {
  return {
    ok: false,
    status: 409,
    code: "TOKEN_NOT_TRADABLE",
    error:
      "$TOKENSHIT does not have a safe automated route for this size right now.",
    hint:
      "Jupiter classic routing flagged the mint untradable and the fallback route also failed. Liquidity is thin — try a smaller amount, or swap on Jupiter / the Raydium pool.",
    links: shitTradeLinks(),
    data: raw ? { upstream: raw.slice(0, 200) } : undefined,
  };
}

async function fetchJson(
  url: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; data: Record<string, unknown>; text: string }> {
  const res = await fetch(url, {
    ...init,
    headers: { ...jupHeaders(), ...(init?.headers || {}) },
    cache: "no-store",
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = {};
  }
  return { ok: res.ok, status: res.status, data, text };
}

function quoteLooksValid(data: Record<string, unknown>): boolean {
  return Boolean(data.outAmount && data.inAmount && data.inputMint && data.outputMint);
}

function ultraToQuote(
  data: Record<string, unknown>,
  slippageBps: string
): Record<string, unknown> {
  return {
    inputMint: data.inputMint,
    inAmount: data.inAmount,
    outputMint: data.outputMint,
    outAmount: data.outAmount,
    otherAmountThreshold: data.otherAmountThreshold,
    swapMode: data.swapMode || "ExactIn",
    slippageBps: data.slippageBps ?? Number(slippageBps),
    priceImpactPct: data.priceImpactPct,
    routePlan: data.routePlan,
    platformFee: data.platformFee ?? null,
    contextSlot: data.contextSlot ?? 0,
    timeTaken: data.timeTaken ?? 0,
    swapType: data.swapType,
    requestId: data.requestId,
    transactionVersion: data.transactionVersion ?? "v0",
  };
}

export async function quoteWithShitFallback(opts: {
  inputMint: string;
  outputMint: string;
  amount: string;
  slippageBps: string;
  platformFeeBps?: number;
}): Promise<JupQuoteResult | JupQuoteFail> {
  const v1 = new URL(JUP_QUOTE);
  v1.searchParams.set("inputMint", opts.inputMint);
  v1.searchParams.set("outputMint", opts.outputMint);
  v1.searchParams.set("amount", opts.amount);
  v1.searchParams.set("slippageBps", opts.slippageBps);
  v1.searchParams.set("maxAccounts", "40");
  if (opts.platformFeeBps && opts.platformFeeBps > 0) {
    v1.searchParams.set("platformFeeBps", String(opts.platformFeeBps));
  }

  const first = await fetchJson(v1.toString());
  if (first.ok && quoteLooksValid(first.data)) {
    return { ok: true, quote: first.data, route: "v1" };
  }

  const canFallback =
    involvesShit(opts.inputMint, opts.outputMint) &&
    (isNotTradable(first.data, first.text) || !first.ok);

  if (!canFallback) {
    return {
      ok: false,
      status: first.status || 502,
      error: String(
        first.data.error || first.data.message || first.text.slice(0, 200) || "quote failed"
      ),
      data: first.data,
    };
  }

  const v2 = new URL(JUP_QUOTE_V2);
  v2.searchParams.set("inputMint", opts.inputMint);
  v2.searchParams.set("outputMint", opts.outputMint);
  v2.searchParams.set("amount", opts.amount);
  v2.searchParams.set("slippageBps", opts.slippageBps);
  const second = await fetchJson(v2.toString());
  if (second.ok && quoteLooksValid(second.data)) {
    return {
      ok: true,
      quote: second.data,
      route: "v2",
      warning: THIN_LIQUIDITY_WARNING,
    };
  }

  const orderV2 = new URL(JUP_ORDER_V2);
  orderV2.searchParams.set("inputMint", opts.inputMint);
  orderV2.searchParams.set("outputMint", opts.outputMint);
  orderV2.searchParams.set("amount", opts.amount);
  orderV2.searchParams.set("slippageBps", opts.slippageBps);
  const orderRes = await fetchJson(orderV2.toString());
  if (orderRes.ok && orderRes.data.outAmount) {
    return {
      ok: true,
      quote: ultraToQuote(
        {
          ...orderRes.data,
          inputMint: opts.inputMint,
          outputMint: opts.outputMint,
        },
        opts.slippageBps
      ),
      route: "v2",
      warning: THIN_LIQUIDITY_WARNING,
    };
  }

  const ultra = new URL(JUP_ULTRA_ORDER);
  ultra.searchParams.set("inputMint", opts.inputMint);
  ultra.searchParams.set("outputMint", opts.outputMint);
  ultra.searchParams.set("amount", opts.amount);
  ultra.searchParams.set("slippageBps", opts.slippageBps);
  const third = await fetchJson(ultra.toString());
  if (third.ok && third.data.outAmount) {
    return {
      ok: true,
      quote: ultraToQuote(
        { ...third.data, inputMint: opts.inputMint, outputMint: opts.outputMint },
        opts.slippageBps
      ),
      route: "ultra",
      warning: THIN_LIQUIDITY_WARNING,
    };
  }

  return friendlyUntradable(
    String(second.data.error || third.data.error || first.text)
  );
}

export async function buildSwapWithShitFallback(opts: {
  quoteResponse: Record<string, unknown>;
  userPublicKey: string;
  feeAccount?: string | null;
  preferLegacy?: boolean;
}): Promise<
  | { ok: true; data: Record<string, unknown>; legacy: boolean; route: string }
  | { ok: false; status: number; error: string; data?: unknown }
> {
  const quote = opts.quoteResponse;
  const txVersion = quote.transactionVersion;
  const preferLegacy = opts.preferLegacy !== false && txVersion == null;
  const order = preferLegacy ? [true, false] : [false, true];

  let lastErr = "swap build failed";
  for (const legacy of order) {
    const payload: Record<string, unknown> = {
      quoteResponse: quote,
      userPublicKey: opts.userPublicKey,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: 100_000,
      asLegacyTransaction: legacy,
    };
    if (opts.feeAccount) payload.feeAccount = opts.feeAccount;
    const built = await fetchJson(JUP_SWAP, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (built.ok && built.data.swapTransaction) {
      return {
        ok: true,
        data: built.data,
        legacy,
        route: "v1",
      };
    }
    lastErr = String(
      built.data.error || built.data.message || built.text.slice(0, 200) || lastErr
    );
    if (opts.feeAccount) {
      const bare = { ...payload };
      delete bare.feeAccount;
      const retry = await fetchJson(JUP_SWAP, {
        method: "POST",
        body: JSON.stringify(bare),
      });
      if (retry.ok && retry.data.swapTransaction) {
        return { ok: true, data: retry.data, legacy, route: "v1" };
      }
    }
  }

  const inMint = String(quote.inputMint || "");
  const outMint = String(quote.outputMint || "");
  const amount = String(quote.inAmount || quote.amount || "");
  if (involvesShit(inMint, outMint) && amount) {
    const ultra = new URL(JUP_ULTRA_ORDER);
    ultra.searchParams.set("inputMint", inMint);
    ultra.searchParams.set("outputMint", outMint);
    ultra.searchParams.set("amount", amount);
    ultra.searchParams.set("taker", opts.userPublicKey);
    if (quote.slippageBps != null) {
      ultra.searchParams.set("slippageBps", String(quote.slippageBps));
    }
    const orderRes = await fetchJson(ultra.toString());
    const tx = String(orderRes.data.transaction || "");
    if (orderRes.ok && tx) {
      return {
        ok: true,
        data: {
          swapTransaction: tx,
          requestId: orderRes.data.requestId || null,
          lastValidBlockHeight: orderRes.data.lastValidBlockHeight || null,
        },
        legacy: false,
        route: "ultra",
      };
    }
    lastErr = String(
      orderRes.data.errorMessage ||
        orderRes.data.error ||
        lastErr
    );
  }

  return { ok: false, status: 502, error: lastErr };
}
