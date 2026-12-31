import { type NextRequest } from "next/server";
import { getClientIp, rateLimitIp } from "@/lib/api-guard";
import { getReadRpcUrls } from "@/lib/solana-rpc";

export const dynamic = "force-dynamic";

/**
 * Same-origin Solana JSON-RPC proxy.
 * Browser never sees the dedicated Helius URL — only /api/rpc.
 * Allowlist methods only (no admin/DAS abuse).
 * Upstream list shared with src/lib/solana-rpc.ts (all env + hardcodes + RPC_FALLBACK_URLS).
 */

const ALLOWED = new Set([
  "getHealth",
  "getSlot",
  "getBlockHeight",
  "getLatestBlockhash",
  "getRecentPrioritizationFees",
  "getBalance",
  "getAccountInfo",
  "getMultipleAccounts",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getParsedTokenAccountsByOwner",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getTransaction",
  "getFeeForMessage",
  "sendTransaction",
  "simulateTransaction",
  "getMinimumBalanceForRentExemption",
  "isBlockhashValid",
  "getEpochInfo",
  "getVersion",
]);

export async function POST(req: NextRequest) {
  const limited = await rateLimitIp({
    ip: getClientIp(req),
    bucket: "rpc_proxy",
    limit: 400,
    windowHours: 1,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null },
      { status: 400 }
    );
  }

  const batch = Array.isArray(body) ? body : [body];
  if (batch.length > 20) {
    return Response.json(
      {
        jsonrpc: "2.0",
        error: { code: -32600, message: "Batch too large" },
        id: null,
      },
      { status: 400 }
    );
  }

  for (const item of batch) {
    const method =
      item && typeof item === "object"
        ? String((item as { method?: string }).method || "")
        : "";
    if (!ALLOWED.has(method)) {
      return Response.json(
        {
          jsonrpc: "2.0",
          error: { code: -32601, message: `Method not allowed: ${method}` },
          id:
            item && typeof item === "object"
              ? (item as { id?: unknown }).id ?? null
              : null,
        },
        { status: 403 }
      );
    }
  }

  try {
    // Skip PublicNode when any batched method is unsupported there
    const methods = batch.map((item) =>
      item && typeof item === "object"
        ? String((item as { method?: string }).method || "")
        : ""
    );
    const needsNoPublicNode = methods.some((m) =>
      [
        "getTokenAccountsByOwner",
        "getParsedTokenAccountsByOwner",
      ].includes(m)
    );
    const upstreams = getReadRpcUrls(
      needsNoPublicNode ? "getTokenAccountsByOwner" : undefined
    );

    let lastStatus = 502;
    let lastText = "";
    for (const url of upstreams) {
      try {
        const upstream = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          cache: "no-store",
        });
        const text = await upstream.text();
        lastStatus = upstream.status;
        lastText = text;
        if (
          upstream.ok ||
          (upstream.status !== 429 &&
            upstream.status !== 402 &&
            upstream.status !== 403 &&
            upstream.status !== 401 &&
            upstream.status < 500)
        ) {
          return new Response(text, {
            status: upstream.status,
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
            },
          });
        }
      } catch {
        continue;
      }
    }
    if (lastText) {
      return new Response(lastText, {
        status: lastStatus,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      });
    }
    return Response.json(
      {
        jsonrpc: "2.0",
        error: { code: -32000, message: "RPC upstream unavailable" },
        id: null,
      },
      { status: 502 }
    );
  } catch {
    return Response.json(
      {
        jsonrpc: "2.0",
        error: { code: -32000, message: "RPC upstream unavailable" },
        id: null,
      },
      { status: 502 }
    );
  }
}

export async function GET() {
  return Response.json(
    { ok: true, proxy: true, methods: [...ALLOWED].sort() },
    { headers: { "Cache-Control": "public, max-age=300" } }
  );
}
