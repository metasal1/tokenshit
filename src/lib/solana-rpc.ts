/**
 * Server-side read-only Solana JSON-RPC with ordered provider fallbacks.
 * Mirrors /api/rpc upstreams. Never logs secrets or full URLs with API keys.
 */

export const RPC_TIMEOUT_MS = 5_000;

/** Same order as src/app/api/rpc/route.ts */
const HARDCODED_FALLBACKS = [
  "https://cassandra-bq5oqs-fast-mainnet.helius-rpc.com",
  "https://viviyan-bkj12u-fast-mainnet.helius-rpc.com",
  "https://rpc.aex402.com",
  "https://solana.publicnode.com",
  "https://api.mainnet-beta.solana.com",
] as const;

/** PublicNode rejects these methods — skip it for them. */
const PUBLICNODE_UNSUPPORTED = new Set([
  "getTokenAccountsByOwner",
  "getParsedTokenAccountsByOwner",
  "getAssetsByOwner",
  "getAsset",
  "getProgramAccounts",
]);

export const TOKEN_PROGRAM_ID =
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID =
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export class SolanaRpcError extends Error {
  readonly code: string;
  constructor(message: string, code = "rpc_unavailable") {
    super(message);
    this.name = "SolanaRpcError";
    this.code = code;
  }
}

/** Host-only label — strips path/query (API keys). */
export function rpcHostLabel(url: string): string {
  try {
    return new URL(url).host || "rpc";
  } catch {
    return "rpc";
  }
}

function dedupeUrls(urls: Array<string | undefined | null>): string[] {
  const out: string[] = [];
  for (const u of urls) {
    if (!u || typeof u !== "string") continue;
    const trimmed = u.trim();
    if (!trimmed) continue;
    if (out.includes(trimmed)) continue;
    out.push(trimmed);
  }
  return out;
}

/**
 * Ordered read RPC URLs (env first, then /api/rpc hardcodes, ending on public mainnet).
 * Skips PublicNode for methods it rejects.
 */
export function getReadRpcUrls(method?: string): string[] {
  const urls = dedupeUrls([
    process.env.SOLANA_RPC_URL,
    process.env.HELIUS_RPC_URL,
    process.env.NEXT_PUBLIC_SOLANA_RPC_URL,
    ...HARDCODED_FALLBACKS,
  ]);
  if (method && PUBLICNODE_UNSUPPORTED.has(method)) {
    return urls.filter((u) => !/publicnode\.com/i.test(u));
  }
  return urls;
}

/** Helius-capable hosts only (for optional DAS methods like getAssetsByOwner). */
export function getHeliusRpcUrls(): string[] {
  return getReadRpcUrls().filter((u) => /helius/i.test(rpcHostLabel(u)));
}

function isRetryableHttpStatus(status: number): boolean {
  return (
    status === 401 ||
    status === 403 ||
    status === 402 ||
    status === 429 ||
    status >= 500
  );
}

function looksLikeJson(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith("{") || t.startsWith("[");
}

async function fetchWithTimeout(
  url: string,
  body: string,
  timeoutMs: number
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      cache: "no-store",
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export type SolanaRpcCallOptions = {
  /** Override timeout (default 5s). */
  timeoutMs?: number;
  /** Restrict to these URLs (e.g. Helius-only for DAS). */
  urls?: string[];
  /** JSON-RPC id */
  id?: number | string;
};

/**
 * JSON-RPC call with failover across providers.
 * Falls back on HTTP errors (401/403/429/5xx), timeouts, non-JSON bodies, and JSON-RPC errors.
 */
export async function solanaRpc<T = unknown>(
  method: string,
  params: unknown,
  opts: SolanaRpcCallOptions = {}
): Promise<T> {
  const urls = opts.urls ?? getReadRpcUrls(method);
  if (!urls.length) {
    throw new SolanaRpcError("No Solana RPC URLs configured", "no_rpc");
  }

  const timeoutMs = opts.timeoutMs ?? RPC_TIMEOUT_MS;
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id: opts.id ?? 1,
    method,
    params,
  });

  const failures: string[] = [];

  for (const url of urls) {
    const host = rpcHostLabel(url);
    try {
      const res = await fetchWithTimeout(url, payload, timeoutMs);
      // Always read as text first — never res.json() before ok/body checks
      // (Helius 429 returns plain text "max usage reached").
      const text = await res.text();
      const contentType = (res.headers.get("content-type") || "").toLowerCase();

      if (!res.ok) {
        const snippet = text.slice(0, 80).replace(/\s+/g, " ");
        failures.push(`${host}: HTTP ${res.status}${snippet ? ` ${snippet}` : ""}`);
        if (isRetryableHttpStatus(res.status)) continue;
        // Non-retryable HTTP — still try next provider (key misconfig etc.)
        continue;
      }

      const jsonContentType =
        !contentType ||
        contentType.includes("json") ||
        contentType.includes("text/plain");
      if (!jsonContentType && !looksLikeJson(text)) {
        failures.push(`${host}: unexpected content-type ${contentType}`);
        continue;
      }

      if (!looksLikeJson(text)) {
        failures.push(
          `${host}: non-JSON body (${text.slice(0, 40).replace(/\s+/g, " ")})`
        );
        continue;
      }

      let json: {
        result?: T;
        error?: { code?: number; message?: string };
      };
      try {
        json = JSON.parse(text) as typeof json;
      } catch {
        failures.push(`${host}: JSON parse failed`);
        continue;
      }

      if (json.error) {
        const msg = String(json.error.message || "RPC error");
        failures.push(`${host}: ${msg}`);
        // Method-not-supported / similar → try next
        continue;
      }

      return json.result as T;
    } catch (e) {
      const msg =
        e instanceof Error
          ? e.name === "AbortError"
            ? "timeout"
            : e.message
          : String(e);
      failures.push(`${host}: ${msg}`);
      continue;
    }
  }

  const detail = failures.slice(0, 6).join(" | ") || "all providers failed";
  throw new SolanaRpcError(
    `Solana RPC unavailable for ${method}: ${detail}`,
    "rpc_unavailable"
  );
}

export type ParsedTokenAmount = {
  amount: string;
  decimals: number;
  uiAmount: number | null;
};

export type TokenAccountRow = {
  pubkey?: string;
  account?: {
    data?: {
      parsed?: {
        info?: {
          mint?: string;
          tokenAmount?: ParsedTokenAmount;
        };
      };
    };
  };
};

export function sumTokenAccountUi(
  accounts: TokenAccountRow[] | undefined | null,
  fallbackDecimals: number,
  mintFilter?: string
): { raw: string; ui: number; decimals: number } {
  let raw = 0;
  let decimals = fallbackDecimals;
  for (const a of accounts || []) {
    const info = a?.account?.data?.parsed?.info;
    if (!info?.tokenAmount) continue;
    if (mintFilter && info.mint && info.mint !== mintFilter) continue;
    raw += Number(info.tokenAmount.amount || 0);
    if (typeof info.tokenAmount.decimals === "number") {
      decimals = info.tokenAmount.decimals;
    }
  }
  return { raw: String(raw), ui: raw / 10 ** decimals, decimals };
}

/**
 * TOKENSHIT / SPL ui balance via getTokenAccountsByOwner.
 * Tries mint filter first, then both token programs (PublicNode skipped).
 */
export async function getTokenUiBalance(
  owner: string,
  mint: string,
  fallbackDecimals: number
): Promise<{ raw: string; ui: number; decimals: number }> {
  let mintOkEmpty: { raw: string; ui: number; decimals: number } | null = null;

  // 1) Mint filter (works on most providers for classic + Token-2022)
  try {
    const byMint = await solanaRpc<{ value: TokenAccountRow[] }>(
      "getTokenAccountsByOwner",
      [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]
    );
    const summed = sumTokenAccountUi(byMint?.value, fallbackDecimals, mint);
    if (Number(summed.raw) > 0) return summed;
    // Empty may mean some RPCs omit Token-2022 under mint filter — try programs
    mintOkEmpty = summed;
  } catch {
    // fall through to program scans
  }

  // 2) Both token programs — filter mint client-side
  let raw = 0;
  let decimals = fallbackDecimals;
  let anySuccess = false;
  const errors: string[] = [];

  for (const programId of [TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID]) {
    try {
      const byProg = await solanaRpc<{ value: TokenAccountRow[] }>(
        "getTokenAccountsByOwner",
        [
          owner,
          { programId },
          { encoding: "jsonParsed", commitment: "confirmed" },
        ]
      );
      anySuccess = true;
      const part = sumTokenAccountUi(byProg?.value, fallbackDecimals, mint);
      raw += Number(part.raw);
      if (Number(part.raw) > 0) decimals = part.decimals;
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }

  if (anySuccess) {
    return { raw: String(raw), ui: raw / 10 ** decimals, decimals };
  }

  // Mint filter already succeeded with zero accounts — treat as real zero
  if (mintOkEmpty) return mintOkEmpty;

  throw new SolanaRpcError(
    `getTokenAccountsByOwner failed for mint: ${errors.slice(0, 3).join(" | ") || "unknown"}`,
    "rpc_unavailable"
  );
}

/**
 * Optional Helius DAS getAssetsByOwner fungible balance for a mint.
 * Returns null if no Helius URL or DAS unavailable (never throws for that).
 */
export async function tryDasFungibleBalance(
  owner: string,
  mint: string,
  fallbackDecimals: number
): Promise<{ raw: string; ui: number; decimals: number } | null> {
  const helius = getHeliusRpcUrls();
  if (!helius.length) return null;
  try {
    const result = await solanaRpc<{
      items?: Array<{
        id?: string;
        token_info?: { balance?: number | string; decimals?: number };
      }>;
    }>(
      "getAssetsByOwner",
      {
        ownerAddress: owner,
        displayOptions: { showFungible: true, showNativeBalance: false },
      },
      { urls: helius, id: 2 }
    );
    const items = result?.items || [];
    for (const item of items) {
      if (item?.id !== mint) continue;
      const info = item.token_info || {};
      const raw = Number(info.balance || 0);
      const decimals = info.decimals ?? fallbackDecimals;
      return { raw: String(raw), ui: raw / 10 ** decimals, decimals };
    }
    return { raw: "0", ui: 0, decimals: fallbackDecimals };
  } catch {
    return null;
  }
}

/** Redacted console error for wallet balance routes. */
export function logRpcFailure(context: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  // Strip any accidental api-key= / apiKey= query fragments
  const redacted = msg
    .replace(/api[-_]?key=[^&\s)"]+/gi, "api-key=REDACTED")
    .replace(/https?:\/\/[^\s)"]+/gi, (m) => {
      try {
        return new URL(m).host;
      } catch {
        return "rpc";
      }
    });
  console.error(`[${context}] ${redacted}`);
}
