/**
 * Server-side read-only Solana JSON-RPC with ordered provider fallbacks,
 * circuit breaker, rotation, hedged parallel race, and short/stale balance cache.
 * Never logs secrets or full URLs with API keys.
 */

export const RPC_TIMEOUT_MS = 5_000;
export const CIRCUIT_COOLDOWN_MS = 60_000;
export const BALANCE_FRESH_MS = 30_000;
export const BALANCE_STALE_MS = 5 * 60_000;
/** Overall budget for a hedged parallel race after sequential fail. */
export const HEDGE_BUDGET_MS = 5_000;

/**
 * Hardcoded providers (same set as /api/rpc + old wallet default + confirmed public).
 * Env / secrets are prepended and win host de-dupe.
 */
const HARDCODED_FALLBACKS = [
  "https://cassandra-bq5oqs-fast-mainnet.helius-rpc.com",
  /** Old wallet/balances default — still serving today. */
  "https://viviyan-bkj12u-fast-mainnet.helius-rpc.com",
  "https://rpc.aex402.com",
  "https://solana.publicnode.com",
  /** Confirmed working PublicNode host (Workers may prefer one over the other). */
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
] as const;

/** PublicNode rejects these methods — skip both publicnode hosts for them. */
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

function isPublicNode(url: string): boolean {
  return /publicnode\.com/i.test(rpcHostLabel(url));
}

/** Parse comma/newline-separated RPC_FALLBACK_URLS secret. */
export function parseRpcFallbackUrls(raw?: string | null): string[] {
  if (!raw || typeof raw !== "string") return [];
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s));
}

/**
 * De-dupe by host, keeping first occurrence (env beats hardcoded).
 */
export function dedupeRpcUrls(urls: Array<string | undefined | null>): string[] {
  const out: string[] = [];
  const seenHost = new Set<string>();
  for (const u of urls) {
    if (!u || typeof u !== "string") continue;
    const trimmed = u.trim();
    if (!trimmed) continue;
    let host: string;
    try {
      host = new URL(trimmed).host.toLowerCase();
    } catch {
      continue;
    }
    if (seenHost.has(host)) continue;
    seenHost.add(host);
    out.push(trimmed);
  }
  return out;
}

/**
 * Ordered read RPC URLs from every configured source.
 * Skips PublicNode for methods it rejects.
 */
export function getReadRpcUrls(method?: string): string[] {
  const urls = dedupeRpcUrls([
    process.env.SOLANA_RPC_URL,
    process.env.HELIUS_RPC_URL,
    process.env.NEXT_PUBLIC_SOLANA_RPC_URL,
    ...parseRpcFallbackUrls(process.env.RPC_FALLBACK_URLS),
    ...HARDCODED_FALLBACKS,
  ]);
  if (method && PUBLICNODE_UNSUPPORTED.has(method)) {
    return urls.filter((u) => !isPublicNode(u));
  }
  return urls;
}

/** Redacted host list for PR / diagnostics (no secrets). */
export function listRpcProviderHosts(method?: string): string[] {
  return getReadRpcUrls(method).map(rpcHostLabel);
}

/** Helius-capable hosts only (for optional DAS methods like getAssetsByOwner). */
export function getHeliusRpcUrls(): string[] {
  return getReadRpcUrls().filter((u) => /helius/i.test(rpcHostLabel(u)));
}

// —— Circuit breaker + rotation (module-level; Worker isolate memory) ——

const circuitOpenUntil = new Map<string, number>();
let rotateCursor = 0;

export function tripCircuit(
  url: string,
  cooldownMs = CIRCUIT_COOLDOWN_MS,
  now = Date.now()
): void {
  circuitOpenUntil.set(rpcHostLabel(url), now + cooldownMs);
}

export function isCircuitOpen(url: string, now = Date.now()): boolean {
  const until = circuitOpenUntil.get(rpcHostLabel(url));
  if (until == null) return false;
  if (until <= now) {
    circuitOpenUntil.delete(rpcHostLabel(url));
    return false;
  }
  return true;
}

/** Rotate starting provider so the same host is not always first. */
export function rotateUrlList(urls: string[], startIndex: number): string[] {
  if (urls.length <= 1) return [...urls];
  const idx = ((startIndex % urls.length) + urls.length) % urls.length;
  return [...urls.slice(idx), ...urls.slice(0, idx)];
}

function nextRotated(urls: string[]): string[] {
  const idx = rotateCursor;
  rotateCursor += 1;
  return rotateUrlList(urls, idx);
}

/** Test helper — clears circuit, rotation, and balance caches. */
export function resetSolanaRpcStateForTests(): void {
  circuitOpenUntil.clear();
  rotateCursor = 0;
  tokenBalCache.clear();
  solBalCache.clear();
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

function shouldTripCircuit(status: number): boolean {
  return status === 403 || status === 429 || status >= 500;
}

function looksLikeJson(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith("{") || t.startsWith("[");
}

async function fetchWithTimeout(
  url: string,
  body: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Response> {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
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
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

export type SolanaRpcCallOptions = {
  /** Per-provider timeout (default 5s). */
  timeoutMs?: number;
  /** Overall hedge budget after sequential fail (default 5s). */
  hedgeBudgetMs?: number;
  /** Restrict to these URLs (e.g. Helius-only for DAS). */
  urls?: string[];
  /** JSON-RPC id */
  id?: number | string;
  /** Disable rotation (tests). */
  noRotate?: boolean;
  /** Disable circuit filter (tests). */
  noCircuit?: boolean;
  /** Disable hedged parallel race (tests). */
  noHedge?: boolean;
};

type AttemptOk<T> = { ok: true; result: T; host: string };
type AttemptFail = {
  ok: false;
  host: string;
  detail: string;
  trip: boolean;
};

async function attemptProvider<T>(
  url: string,
  payload: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<AttemptOk<T> | AttemptFail> {
  const host = rpcHostLabel(url);
  try {
    const res = await fetchWithTimeout(url, payload, timeoutMs, signal);
    // Always text first — never res.json() before ok/body checks
    const text = await res.text();
    const contentType = (res.headers.get("content-type") || "").toLowerCase();

    if (!res.ok) {
      const snippet = text.slice(0, 80).replace(/\s+/g, " ");
      return {
        ok: false,
        host,
        detail: `HTTP ${res.status}${snippet ? ` ${snippet}` : ""}`,
        trip: shouldTripCircuit(res.status),
      };
    }

    const jsonContentType =
      !contentType ||
      contentType.includes("json") ||
      contentType.includes("text/plain");
    if (!jsonContentType && !looksLikeJson(text)) {
      return {
        ok: false,
        host,
        detail: `unexpected content-type ${contentType}`,
        trip: false,
      };
    }

    if (!looksLikeJson(text)) {
      return {
        ok: false,
        host,
        detail: `non-JSON body (${text.slice(0, 40).replace(/\s+/g, " ")})`,
        trip: false,
      };
    }

    let json: {
      result?: T;
      error?: { code?: number; message?: string };
    };
    try {
      json = JSON.parse(text) as typeof json;
    } catch {
      return { ok: false, host, detail: "JSON parse failed", trip: false };
    }

    if (json.error) {
      const msg = String(json.error.message || "RPC error");
      return { ok: false, host, detail: msg, trip: false };
    }

    return { ok: true, result: json.result as T, host };
  } catch (e) {
    const msg =
      e instanceof Error
        ? e.name === "AbortError"
          ? "timeout"
          : e.message
        : String(e);
    // CF 525 often surfaces as fetch failed — don't trip unless HTTP status known
    return { ok: false, host, detail: msg, trip: false };
  }
}

/**
 * JSON-RPC call with failover: rotate → sequential (skip open circuits) →
 * hedged parallel race of remaining providers within time budget.
 */
export async function solanaRpc<T = unknown>(
  method: string,
  params: unknown,
  opts: SolanaRpcCallOptions = {}
): Promise<T> {
  const baseUrls = opts.urls ?? getReadRpcUrls(method);
  if (!baseUrls.length) {
    throw new SolanaRpcError("No Solana RPC URLs configured", "no_rpc");
  }

  const timeoutMs = opts.timeoutMs ?? RPC_TIMEOUT_MS;
  const hedgeBudgetMs = opts.hedgeBudgetMs ?? HEDGE_BUDGET_MS;
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id: opts.id ?? 1,
    method,
    params,
  });

  let urls = opts.noRotate ? [...baseUrls] : nextRotated(baseUrls);
  if (!opts.noCircuit) {
    urls = urls.filter((u) => !isCircuitOpen(u));
  }
  if (!urls.length) {
    // All circuits open — try full list anyway (better than hard fail)
    urls = opts.noRotate ? [...baseUrls] : nextRotated(baseUrls);
  }

  const failures: string[] = [];

  // 1) Sequential pass
  for (const url of urls) {
    const attempt = await attemptProvider<T>(url, payload, timeoutMs);
    if (attempt.ok) {
      console.info(`[solana-rpc] ${method} via ${attempt.host}`);
      return attempt.result;
    }
    failures.push(`${attempt.host}: ${attempt.detail}`);
    if (attempt.trip) tripCircuit(url);
    console.warn(
      `[solana-rpc] ${method} fail ${attempt.host}: ${attempt.detail}`
    );
  }

  // 2) Hedged parallel race of remaining / available providers
  if (!opts.noHedge) {
    let raceUrls = opts.urls ?? getReadRpcUrls(method);
    if (!opts.noCircuit) {
      const open = raceUrls.filter((u) => !isCircuitOpen(u));
      raceUrls = open.length ? open : raceUrls;
    }

    if (raceUrls.length) {
      const hedgeCtrl = new AbortController();
      const hedgeTimer = setTimeout(() => hedgeCtrl.abort(), hedgeBudgetMs);
      try {
        const winner = await Promise.any(
          raceUrls.map(async (url) => {
            const attempt = await attemptProvider<T>(
              url,
              payload,
              Math.min(timeoutMs, hedgeBudgetMs),
              hedgeCtrl.signal
            );
            if (!attempt.ok) {
              if (attempt.trip) tripCircuit(url);
              failures.push(`${attempt.host}: ${attempt.detail}`);
              throw new Error(`${attempt.host}: ${attempt.detail}`);
            }
            return attempt;
          })
        );
        hedgeCtrl.abort();
        console.info(`[solana-rpc] ${method} via ${winner.host} (hedged)`);
        return winner.result;
      } catch {
        // AggregateError or all failed
      } finally {
        clearTimeout(hedgeTimer);
      }
    }
  }

  const detail = failures.slice(0, 8).join(" | ") || "all providers failed";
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

// —— Balance caches (fresh 30s / stale ≤5m) ——

type CachedTokenBal = {
  raw: string;
  ui: number;
  decimals: number;
  at: number;
};
type CachedSolBal = { lamports: number; at: number };

const tokenBalCache = new Map<string, CachedTokenBal>();
const solBalCache = new Map<string, CachedSolBal>();

export type TokenBalanceResult = {
  raw: string;
  ui: number;
  decimals: number;
  stale: boolean;
};

export type SolBalanceResult = {
  lamports: number;
  sol: number;
  stale: boolean;
};

function tokenCacheKey(owner: string, mint: string): string {
  return `${owner.toLowerCase()}:${mint}`;
}

async function fetchTokenUiBalanceFresh(
  owner: string,
  mint: string,
  fallbackDecimals: number
): Promise<{ raw: string; ui: number; decimals: number }> {
  let mintOkEmpty: { raw: string; ui: number; decimals: number } | null = null;

  try {
    const byMint = await solanaRpc<{ value: TokenAccountRow[] }>(
      "getTokenAccountsByOwner",
      [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]
    );
    const summed = sumTokenAccountUi(byMint?.value, fallbackDecimals, mint);
    if (Number(summed.raw) > 0) return summed;
    mintOkEmpty = summed;
  } catch {
    // fall through to program scans
  }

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
  if (mintOkEmpty) return mintOkEmpty;

  throw new SolanaRpcError(
    `getTokenAccountsByOwner failed for mint: ${errors.slice(0, 3).join(" | ") || "unknown"}`,
    "rpc_unavailable"
  );
}

/**
 * TOKENSHIT / SPL ui balance with 30s fresh cache and ≤5m stale fallback.
 */
export async function getTokenUiBalance(
  owner: string,
  mint: string,
  fallbackDecimals: number
): Promise<TokenBalanceResult> {
  const key = tokenCacheKey(owner, mint);
  const cached = tokenBalCache.get(key);
  const now = Date.now();
  if (cached && now - cached.at < BALANCE_FRESH_MS) {
    return {
      raw: cached.raw,
      ui: cached.ui,
      decimals: cached.decimals,
      stale: false,
    };
  }

  try {
    const fresh = await fetchTokenUiBalanceFresh(
      owner,
      mint,
      fallbackDecimals
    );
    tokenBalCache.set(key, { ...fresh, at: now });
    return { ...fresh, stale: false };
  } catch (e) {
    if (cached && now - cached.at < BALANCE_STALE_MS) {
      console.warn(
        `[solana-rpc] serving stale token balance owner=${owner.slice(0, 4)}… mint=${mint.slice(0, 4)}… ageMs=${now - cached.at}`
      );
      return {
        raw: cached.raw,
        ui: cached.ui,
        decimals: cached.decimals,
        stale: true,
      };
    }
    throw e;
  }
}

/** SOL lamports with same fresh/stale cache policy. */
export async function getSolBalance(owner: string): Promise<SolBalanceResult> {
  const key = owner.toLowerCase();
  const cached = solBalCache.get(key);
  const now = Date.now();
  if (cached && now - cached.at < BALANCE_FRESH_MS) {
    return {
      lamports: cached.lamports,
      sol: cached.lamports / 1e9,
      stale: false,
    };
  }

  try {
    const balResult = await solanaRpc<{ value: number }>("getBalance", [
      owner,
      { commitment: "confirmed" },
    ]);
    const lamports = Number(balResult?.value ?? NaN);
    if (!Number.isFinite(lamports)) {
      throw new Error("Invalid getBalance result");
    }
    solBalCache.set(key, { lamports, at: now });
    return { lamports, sol: lamports / 1e9, stale: false };
  } catch (e) {
    if (cached && now - cached.at < BALANCE_STALE_MS) {
      console.warn(
        `[solana-rpc] serving stale SOL balance owner=${owner.slice(0, 4)}… ageMs=${now - cached.at}`
      );
      return {
        lamports: cached.lamports,
        sol: cached.lamports / 1e9,
        stale: true,
      };
    }
    throw e;
  }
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

// —— Write-path helpers (blockhash / send / confirm) ——

/** Providers healthy enough for send / confirm (same ordered list as reads). */
export function getWriteRpcUrls(): string[] {
  return getReadRpcUrls("sendTransaction");
}

export type LatestBlockhash = {
  blockhash: string;
  lastValidBlockHeight: number;
};

export async function rpcGetLatestBlockhash(
  commitment: "processed" | "confirmed" | "finalized" = "confirmed"
): Promise<LatestBlockhash> {
  const result = await solanaRpc<{
    value?: { blockhash?: string; lastValidBlockHeight?: number };
  }>("getLatestBlockhash", [{ commitment }]);
  const blockhash = String(result?.value?.blockhash || "");
  const lastValidBlockHeight = Number(result?.value?.lastValidBlockHeight);
  if (!blockhash || !Number.isFinite(lastValidBlockHeight)) {
    throw new SolanaRpcError(
      "Invalid getLatestBlockhash result",
      "rpc_unavailable"
    );
  }
  return { blockhash, lastValidBlockHeight };
}

export async function rpcGetBalanceLamports(owner: string): Promise<number> {
  const bal = await solanaRpc<{ value: number }>("getBalance", [
    owner,
    { commitment: "confirmed" },
  ]);
  const lamports = Number(bal?.value ?? NaN);
  if (!Number.isFinite(lamports)) {
    throw new SolanaRpcError("Invalid getBalance result", "rpc_unavailable");
  }
  return lamports;
}

export type TokenAccountAmount = {
  amount: bigint;
  decimals: number;
  uiAmount: number | null;
};

/** Parsed token account amount via getAccountInfo (Token / Token-2022). */
export async function rpcGetTokenAccountAmount(
  ata: string
): Promise<TokenAccountAmount | null> {
  const info = await solanaRpc<{
    value?: {
      data?: {
        parsed?: {
          info?: {
            tokenAmount?: {
              amount?: string;
              decimals?: number;
              uiAmount?: number | null;
            };
          };
        };
      };
    } | null;
  }>("getAccountInfo", [
    ata,
    { encoding: "jsonParsed", commitment: "confirmed" },
  ]);
  const ta = info?.value?.data?.parsed?.info?.tokenAmount;
  if (!ta?.amount) return null;
  return {
    amount: BigInt(ta.amount),
    decimals: Number(ta.decimals ?? 0),
    uiAmount: ta.uiAmount ?? null,
  };
}

export type SigStatusValue = {
  err: unknown;
  confirmationStatus?: string | null;
  slot?: number;
} | null;

export async function rpcGetSignatureStatuses(
  signatures: string[]
): Promise<SigStatusValue[]> {
  const st = await solanaRpc<{ value?: SigStatusValue[] }>(
    "getSignatureStatuses",
    [signatures, { searchTransactionHistory: true }]
  );
  return Array.isArray(st?.value) ? st.value : signatures.map(() => null);
}

function sleepMs(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Broadcast the same signed raw tx (base64) to several healthy providers.
 * Same signature everywhere → no double-pay. Returns once any provider accepts.
 */
export async function broadcastRawTransaction(
  rawBase64: string,
  opts?: {
    /** Known signature (preferred — avoids waiting on RPC echo). */
    signature?: string;
    maxProviders?: number;
    timeoutMs?: number;
  }
): Promise<{ signature: string; hosts: string[] }> {
  const urls = getWriteRpcUrls().filter((u) => !isCircuitOpen(u));
  const pool = (urls.length ? urls : getWriteRpcUrls()).slice(
    0,
    Math.max(1, opts?.maxProviders ?? 4)
  );
  if (!pool.length) {
    throw new SolanaRpcError("No RPC URLs for sendTransaction", "no_rpc");
  }

  const timeoutMs = opts?.timeoutMs ?? RPC_TIMEOUT_MS;
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "sendTransaction",
    params: [
      rawBase64,
      {
        encoding: "base64",
        skipPreflight: true,
        maxRetries: 2,
        preflightCommitment: "confirmed",
      },
    ],
  });

  const acceptedHosts: string[] = [];
  const failures: string[] = [];
  let echoedSig: string | null = opts?.signature
    ? String(opts.signature)
    : null;

  await Promise.all(
    pool.map(async (url) => {
      const host = rpcHostLabel(url);
      try {
        const attempt = await attemptProvider<string>(url, payload, timeoutMs);
        if (attempt.ok) {
          acceptedHosts.push(host);
          if (!echoedSig && typeof attempt.result === "string") {
            echoedSig = attempt.result;
          }
          console.info(`[solana-rpc] sendTransaction accepted via ${host}`);
          return;
        }
        failures.push(`${host}: ${attempt.detail}`);
        if (attempt.trip) tripCircuit(url);
        if (/already (been )?processed|already in block/i.test(attempt.detail)) {
          acceptedHosts.push(host);
          console.info(
            `[solana-rpc] sendTransaction already-processed via ${host}`
          );
        } else {
          console.warn(
            `[solana-rpc] sendTransaction fail ${host}: ${attempt.detail}`
          );
        }
      } catch (e) {
        failures.push(
          `${host}: ${e instanceof Error ? e.message : String(e)}`
        );
      }
    })
  );

  if (!acceptedHosts.length) {
    throw new SolanaRpcError(
      `sendTransaction failed on all providers: ${failures.slice(0, 6).join(" | ")}`,
      "rpc_unavailable"
    );
  }

  const signature = echoedSig || opts?.signature;
  if (!signature) {
    throw new SolanaRpcError(
      "sendTransaction accepted but no signature returned",
      "rpc_unavailable"
    );
  }
  return { signature, hosts: acceptedHosts };
}

/**
 * Poll confirmation via failover getSignatureStatuses / getBlockHeight.
 * Any healthy provider confirming is enough.
 */
export async function confirmSignatureFailover(
  signature: string,
  lastValidBlockHeight: number,
  timeoutMs = 45_000
): Promise<"confirmed" | "expired" | "timeout" | "failed"> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const statuses = await rpcGetSignatureStatuses([signature]);
      const v = statuses[0];
      if (v?.err) return "failed";
      if (
        v?.confirmationStatus === "confirmed" ||
        v?.confirmationStatus === "finalized"
      ) {
        return "confirmed";
      }
    } catch (e) {
      logRpcFailure("confirm getSignatureStatuses", e);
    }
    try {
      const h = await solanaRpc<number>("getBlockHeight", [
        { commitment: "confirmed" },
      ]);
      if (typeof h === "number" && h > lastValidBlockHeight) {
        const statuses = await rpcGetSignatureStatuses([signature]);
        const v = statuses[0];
        if (
          v &&
          !v.err &&
          (v.confirmationStatus === "confirmed" ||
            v.confirmationStatus === "finalized")
        ) {
          return "confirmed";
        }
        return "expired";
      }
    } catch {
      /* rpc blip */
    }
    await sleepMs(900);
  }
  try {
    const statuses = await rpcGetSignatureStatuses([signature]);
    const v = statuses[0];
    if (v?.err) return "failed";
    if (
      v?.confirmationStatus === "confirmed" ||
      v?.confirmationStatus === "finalized"
    ) {
      return "confirmed";
    }
  } catch {
    /* */
  }
  return "timeout";
}

export type MatchingTransferHit = {
  signature: string;
  amountRaw: string;
  memo?: string;
};

/**
 * Scan recent txs for a matching SPL transfer (amount + optional memo substring).
 * Used before re-sending a payout chunk so partial retries never double-pay.
 */
export async function findMatchingTokenTransfer(opts: {
  sourceOwner: string;
  destOwner: string;
  mint: string;
  amountRaw: string;
  memoIncludes?: string;
  limit?: number;
}): Promise<MatchingTransferHit | null> {
  const limit = Math.min(40, Math.max(5, opts.limit ?? 25));
  let sigs: Array<{ signature?: string }> = [];
  try {
    const res = await solanaRpc<Array<{ signature?: string }>>(
      "getSignaturesForAddress",
      [opts.sourceOwner, { limit }]
    );
    sigs = Array.isArray(res) ? res : [];
  } catch (e) {
    logRpcFailure("findMatchingTokenTransfer signatures", e);
    return null;
  }

  const need = BigInt(opts.amountRaw);
  for (const row of sigs) {
    const signature = String(row?.signature || "").trim();
    if (!signature) continue;
    try {
      const tx = await solanaRpc<{
        meta?: {
          err?: unknown;
          preTokenBalances?: Array<{
            mint?: string;
            owner?: string;
            uiTokenAmount?: { amount?: string };
          }>;
          postTokenBalances?: Array<{
            mint?: string;
            owner?: string;
            uiTokenAmount?: { amount?: string };
          }>;
          logMessages?: string[];
        };
        transaction?: {
          message?: {
            instructions?: Array<{
              parsed?: { type?: string; info?: Record<string, unknown> };
              program?: string;
              programId?: string;
              data?: string;
            }>;
          };
        };
      }>("getTransaction", [
        signature,
        {
          encoding: "jsonParsed",
          commitment: "confirmed",
          maxSupportedTransactionVersion: 0,
        },
      ]);
      if (!tx || tx.meta?.err) continue;

      if (opts.memoIncludes) {
        const needle = opts.memoIncludes;
        const logs = tx.meta?.logMessages || [];
        const hasMemoLog = logs.some((l) => l.includes(needle));
        const ixs = tx.transaction?.message?.instructions || [];
        const hasMemoIx = ixs.some((ix) => {
          if (typeof ix.data === "string" && ix.data.includes(needle)) {
            return true;
          }
          const prog = String(ix.program || ix.programId || "");
          if (/memo/i.test(prog)) {
            const info = ix.parsed?.info as { memo?: string } | undefined;
            if (info?.memo && String(info.memo).includes(needle)) return true;
          }
          return false;
        });
        if (!hasMemoLog && !hasMemoIx) continue;
      }

      const pre = tx.meta?.preTokenBalances || [];
      const post = tx.meta?.postTokenBalances || [];
      const preDest =
        pre.find((b) => b.mint === opts.mint && b.owner === opts.destOwner)
          ?.uiTokenAmount?.amount || "0";
      const postDest =
        post.find((b) => b.mint === opts.mint && b.owner === opts.destOwner)
          ?.uiTokenAmount?.amount || "0";
      const preSrc =
        pre.find((b) => b.mint === opts.mint && b.owner === opts.sourceOwner)
          ?.uiTokenAmount?.amount || "0";
      const postSrc =
        post.find((b) => b.mint === opts.mint && b.owner === opts.sourceOwner)
          ?.uiTokenAmount?.amount || "0";

      const destDelta = BigInt(postDest) - BigInt(preDest);
      const srcDelta = BigInt(preSrc) - BigInt(postSrc);
      if (destDelta === need || srcDelta === need) {
        return {
          signature,
          amountRaw: opts.amountRaw,
          memo: opts.memoIncludes,
        };
      }
    } catch (e) {
      logRpcFailure("findMatchingTokenTransfer tx", e);
    }
  }
  return null;
}
