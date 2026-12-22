import { apiFetch } from "@/lib/api";
import type { CuratedListKey } from "@/lib/lists";
import { getRegistry, registryValueUsd } from "@/lib/registry";
import { repairLogoUrl } from "@/lib/token-logos";

export interface CuratedAssetItem {
  assetId: string;
  name: string;
  symbol: string;
  logo?: string;
  price?: number;
  priceChange24h?: number;
  marketCap?: number;
  volume24h?: number;
  mint?: string;
  kind?: string;
  /** When true, this row is an LST/yield variant under a parent asset */
  isVariant?: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mapCuratedRow(a: any): CuratedAssetItem {
  const asset = a.asset || a;
  const pv = (asset.primaryVariant || a.primaryVariant || {}) as Record<
    string,
    unknown
  >;
  const market = (pv.market || {}) as Record<string, unknown>;
  const name = String(
    asset.name || a.name || pv.name || pv.symbol || ""
  ).trim();
  const symbol = String(
    asset.symbol || a.symbol || pv.symbol || pv.name || ""
  ).trim();
  const mint = String(pv.mint || asset.mint || a.mint || "").trim() || null;
  const logo = repairLogoUrl(
    String(
      asset.imageUrl ||
        asset.logo ||
        a.imageUrl ||
        market.logoURI ||
        a.logo ||
        ""
    ).trim(),
    {
      mint,
      symbol,
      assetId: String(asset.assetId || asset.id || a.assetId || a.id || ""),
    }
  );
  return {
    assetId: (asset.assetId || asset.id || a.assetId || a.id || "") as string,
    name: name || symbol || "Unknown",
    symbol: symbol || (name ? name.slice(0, 12) : ""),
    logo: logo || undefined,
    price: (asset.stats?.price ??
      a.stats?.price ??
      market.price ??
      a.price ??
      undefined) as number | undefined,
    priceChange24h: (asset.stats?.priceChange24hPercent ??
      a.stats?.priceChange24hPercent ??
      a.priceChange24h ??
      undefined) as number | undefined,
    marketCap: (asset.stats?.marketCap ??
      a.stats?.marketCap ??
      market.marketCap ??
      a.marketCap ??
      undefined) as number | undefined,
    volume24h: (asset.stats?.volume24hUSD ??
      a.stats?.volume24hUSD ??
      market.volume24hUSD ??
      a.volume24h ??
      undefined) as number | undefined,
    mint: pv.mint ? String(pv.mint) : undefined,
    kind: pv.kind ? String(pv.kind) : undefined,
  };
}

/** Tokens.xyz collapses LSTs to asset=solana — expand yield variants tagged curated:lsts */
export async function fetchCuratedList(
  list: CuratedListKey | string
): Promise<CuratedAssetItem[]> {
  if (list === "lsts") {
    return fetchLstsExpanded();
  }
  if (list in REGISTRY_LISTS) {
    return fetchRegistryList(REGISTRY_LISTS[list]);
  }
  const PAGE = 500;
  const raw: unknown[] = [];
  let offset = 0;
  for (let i = 0; i < 40; i++) {
    const data = await apiFetch(
      `/assets/curated?list=${encodeURIComponent(list)}&groupBy=asset&limit=${PAGE}&offset=${offset}`
    );
    const batch: unknown[] = Array.isArray(data)
      ? data
      : data.assets || data.results || data.items || [];
    raw.push(...batch);
    const pag = data?.pagination as
      | { hasMore?: boolean; nextOffset?: number | null }
      | undefined;
    if (pag?.hasMore && typeof pag.nextOffset === "number") {
      offset = pag.nextOffset;
      continue;
    }
    if (batch.length < PAGE) break;
    offset += batch.length;
  }
  return raw.map(mapCuratedRow).filter((a) => a.assetId);
}

async function fetchLstsExpanded(): Promise<CuratedAssetItem[]> {
  try {
    const data = await apiFetch(`/assets/solana/variants`);
    const variants = (data.variants || data.results || []) as Record<
      string,
      unknown
    >[];
    const items: CuratedAssetItem[] = [];
    for (const v of variants) {
      const tags = (v.tags as string[]) || [];
      const kind = String(v.kind || "");
      const isLst =
        tags.includes("curated:lsts") ||
        kind === "yield" ||
        /staked|stake|lst|msol|jito/i.test(String(v.name || ""));
      if (!isLst) continue;
      if (kind === "native") continue;
      const market = (v.market || {}) as Record<string, unknown>;
      const mint = String(v.mint || "");
      const name = String(v.name || "LST");
      const symbol = lstSymbol(name, mint);
      items.push({
        assetId: "solana",
        name,
        symbol,
        logo:
          repairLogoUrl((market.logoURI as string) || "", {
            mint,
            symbol,
            assetId: "solana",
          }) || undefined,
        price: typeof market.price === "number" ? market.price : undefined,
        mint,
        kind,
        isVariant: true,
      });
    }
    // de-dupe by mint
    const seen = new Set<string>();
    const unique = items.filter((i) => {
      const k = i.mint || i.name;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    unique.sort((a, b) => (b.price || 0) - (a.price || 0));
    return unique;
  } catch {
    // fallback collapsed curated
    const data = await apiFetch(`/assets/curated?list=lsts&groupBy=asset`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw: any[] = Array.isArray(data)
      ? data
      : data.assets || data.results || [];
    return raw.map(mapCuratedRow);
  }
}

function lstSymbol(name: string, mint: string): string {
  const n = name.toLowerCase();
  const table: [RegExp, string][] = [
    [/jito/, "JitoSOL"],
    [/marinade|\(msol\)|msol/, "mSOL"],
    [/jupiter/, "JupSOL"],
    [/bonksol/, "bonkSOL"],
    [/hylo sol plus/, "hyloSOL+"],
    [/hylo/, "hyloSOL"],
    [/phantom/, "pSOL"],
    [/bybit|bbsol/, "bbSOL"],
    [/backpack/, "bpSOL"],
    [/binance|bnsol/, "BNSOL"],
    [/helius/, "hSOL"],
    [/drift/, "dSOL"],
    [/the vault|vsol/, "vSOL"],
    [/laine/, "laineSOL"],
    [/pico/, "picoSOL"],
    [/dyno/, "dynoSOL"],
    [/solayer/, "sSOL"],
    [/blaze|bsol/, "bSOL"],
    [/step/, "stepSOL"],
    [/jupsol/, "JupSOL"],
  ];
  for (const [re, sym] of table) {
    if (re.test(n)) return sym;
  }
  // Camel/compound already in name
  const m = name.match(/\b([A-Za-z]*SOL[+]?)\b/);
  if (m) return m[1];
  if (mint) return `${mint.slice(0, 4)}…`;
  return "LST";
}

/** Build assetId → category map from all curated lists (majors wins on overlap) */
export async function buildAssetCategoryMap(): Promise<
  Record<string, CuratedListKey>
> {
  // Order matters for overlap — first writer wins; put majors first
  const keys: CuratedListKey[] = [
    "majors",
    "stocks",
    "currencies",
    "rwas",
    "etfs",
    "metals",
  ];
  const map: Record<string, CuratedListKey> = {};

  // Sequential so majors always lands before other lists overwrite
  for (const key of keys) {
    try {
      const data = await apiFetch(
        `/assets/curated?list=${key}&groupBy=asset`
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const raw: any[] = Array.isArray(data)
        ? data
        : data.assets || data.results || [];
      for (const row of raw) {
        const id = String(row.assetId || row.id || row.asset?.id || "");
        if (id && !map[id]) map[id] = key;
      }
    } catch {
      /* skip */
    }
  }
  // SOL is crypto/majors; LSTs are variants of solana, not a separate asset category
  if (!map["solana"]) map["solana"] = "majors";
  else map["solana"] = "majors";
  return map;
}

/**
 * Full Foundation registry (tokens.xyz/registry, ~3.3k mints) exposed as list keys:
 *   registry → everything · registry-rwa → group=RWA · registry-stablecoins · registry-crypto
 * Curated `rwas` stays the small Tokens.xyz curated list (Play/ticker depend on it).
 */
const REGISTRY_LISTS: Record<string, string | null> = {
  registry: null,
  "registry-rwa": "RWA",
  "registry-stablecoins": "Stablecoins",
  "registry-crypto": "Crypto Native",
};

async function fetchRegistryList(
  group: string | null
): Promise<CuratedAssetItem[]> {
  const snap = await getRegistry();
  return snap.items
    .filter((it) => !group || it.group === group)
    .map((it) => ({
      assetId: it.assetId || `solana-${it.mint}`,
      name: it.name || it.symbol || it.mint.slice(0, 6),
      symbol: it.symbol || "",
      logo: it.logoURI || undefined,
      marketCap: registryValueUsd(it) ?? undefined,
      mint: it.mint,
      kind: it.assetClass || it.category || it.group || undefined,
      isVariant: !!it.assetId && it.assetId !== `solana-${it.mint}`,
    }));
}
