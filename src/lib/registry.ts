/**
 * Solana Foundation asset registry (Project Canon) via Tokens.xyz API v2.
 * GET https://api.tokens.xyz/v2/registry — the dataset behind tokens.xyz/registry.
 * Docs: https://docs.tokens.xyz/registry/endpoints
 */
import { apiHeaders, TOKENS_XYZ_API_BASE } from "@/lib/api";
import { repairLogoUrl } from "@/lib/token-logos";

export interface RegistryItem {
  mint: string;
  symbol: string;
  name: string | null;
  logoURI: string | null;
  hasTokenPage: boolean;
  assetId: string | null;
  group: string | null;
  category: string | null;
  assetClass: string | null;
  alliumClass: string | null;
  alliumValueUsd: number | null;
  rwaClass: string | null;
  rwaValueUsd: number | null;
  marketCapUsd: number | null;
  rank: number;
}

export interface RegistrySnapshot {
  generatedAt: string | null;
  syncedAt: number | null;
  total: number;
  items: RegistryItem[];
}

/** v2 lives on the same host/key as v1 */
const V2_BASE = TOKENS_XYZ_API_BASE.replace(/\/v1$/, "") + "/v2";

const TTL_MS = 5 * 60 * 1000;
let cached: { at: number; snap: RegistrySnapshot } | null = null;
let inflight: Promise<RegistrySnapshot> | null = null;

async function fetchRegistryPage(
  limit: number,
  offset: number
): Promise<RegistrySnapshot> {
  const res = await fetch(
    `${V2_BASE}/registry?limit=${limit}&offset=${offset}`,
    { headers: apiHeaders(), cache: "no-store" }
  );
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `Tokens.xyz registry ${res.status}: ${body.slice(0, 240) || res.statusText}`
    );
  }
  return (await res.json()) as RegistrySnapshot;
}

/**
 * Whole registry (~3.3k rows, ~1.5MB) — one upstream call at limit=5000,
 * paging defensively if it ever grows past that. Memoised per isolate for 5 min
 * (matches upstream cache window) so concurrent requests share one fetch.
 */
export async function getRegistry(): Promise<RegistrySnapshot> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.snap;
  if (inflight) return inflight;
  inflight = (async () => {
    const PAGE = 5000;
    const first = await fetchRegistryPage(PAGE, 0);
    const items = [...(first.items || [])].map((it) => ({
      ...it,
      logoURI:
        repairLogoUrl(it.logoURI, {
          mint: it.mint,
          symbol: it.symbol,
          assetId: it.assetId,
        }) || null,
    }));
    let offset = items.length;
    for (let i = 0; i < 5 && offset < (first.total || 0); i++) {
      const next = await fetchRegistryPage(PAGE, offset);
      if (!next.items?.length) break;
      items.push(
        ...next.items.map((it) => ({
          ...it,
          logoURI:
            repairLogoUrl(it.logoURI, {
              mint: it.mint,
              symbol: it.symbol,
              assetId: it.assetId,
            }) || null,
        }))
      );
      offset += next.items.length;
    }
    const snap: RegistrySnapshot = {
      generatedAt: first.generatedAt ?? null,
      syncedAt: first.syncedAt ?? null,
      total: first.total ?? items.length,
      items,
    };
    cached = { at: Date.now(), snap };
    return snap;
  })();
  try {
    return await inflight;
  } catch (e) {
    // serve stale on upstream failure
    if (cached) return cached.snap;
    throw e;
  } finally {
    inflight = null;
  }
}

export interface RegistryQuery {
  group?: string | null;
  category?: string | null;
  assetClass?: string | null;
  q?: string | null;
  /** only mints with a tokens.xyz page (assetId set) */
  listed?: boolean;
  limit?: number;
  offset?: number;
}

export function filterRegistry(items: RegistryItem[], f: RegistryQuery) {
  const q = (f.q || "").trim().toLowerCase();
  return items.filter((it) => {
    if (f.group && it.group !== f.group) return false;
    if (f.category && it.category !== f.category) return false;
    if (f.assetClass && it.assetClass !== f.assetClass) return false;
    if (f.listed && !it.hasTokenPage) return false;
    if (q) {
      const hay = `${it.symbol} ${it.name || ""} ${it.mint} ${it.assetId || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** group → category → class counts for UI facets */
export function registryFacets(items: RegistryItem[]) {
  const groups: Record<string, number> = {};
  const categories: Record<string, number> = {};
  const classes: Record<string, number> = {};
  for (const it of items) {
    const g = it.group || "Unclassified";
    groups[g] = (groups[g] || 0) + 1;
    if (it.category) categories[it.category] = (categories[it.category] || 0) + 1;
    if (it.assetClass) classes[it.assetClass] = (classes[it.assetClass] || 0) + 1;
  }
  return { groups, categories, classes };
}

/** Registry value used for display: Allium → RWA.xyz → CoinGecko mcap */
export function registryValueUsd(it: RegistryItem): number | null {
  return it.alliumValueUsd ?? it.rwaValueUsd ?? it.marketCapUsd ?? null;
}
