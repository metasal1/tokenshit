import { type NextRequest } from "next/server";
import { filterRegistry, getRegistry, registryFacets } from "@/lib/registry";

/**
 * Full Solana Foundation asset registry (tokens.xyz/registry), paged.
 *   /api/registry?limit=100&offset=0&group=RWA&category=Equities&class=Stocks&q=buidl&listed=1
 * limit 1–5000 (default 100). `total` = matching rows; `registryTotal` = whole registry.
 * `facets=1` adds group/category/class counts for the filtered set.
 */
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const limit = Math.min(5000, Math.max(1, Number(sp.get("limit")) || 100));
  const offset = Math.max(0, Number(sp.get("offset")) || 0);
  try {
    const snap = await getRegistry();
    const filtered = filterRegistry(snap.items, {
      group: sp.get("group"),
      category: sp.get("category"),
      assetClass: sp.get("class"),
      q: sp.get("q"),
      listed: sp.get("listed") === "1" || sp.get("listed") === "true",
    });
    const items = filtered.slice(offset, offset + limit);
    const nextOffset = offset + items.length;
    return Response.json(
      {
        source: "tokens.xyz/v2/registry",
        generatedAt: snap.generatedAt,
        syncedAt: snap.syncedAt,
        registryTotal: snap.items.length,
        total: filtered.length,
        limit,
        offset,
        count: items.length,
        hasMore: nextOffset < filtered.length,
        nextOffset: nextOffset < filtered.length ? nextOffset : null,
        ...(sp.get("facets") === "1"
          ? { facets: registryFacets(filtered) }
          : {}),
        items,
        attribution:
          "Taxonomy: Solana Foundation · classes/values: Allium, RWA.xyz · mcap: CoinGecko",
      },
      {
        headers: {
          "Cache-Control":
            "public, s-maxage=300, stale-while-revalidate=900, max-age=60",
          "CDN-Cache-Control": "public, s-maxage=300, stale-while-revalidate=900",
        },
      }
    );
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 502 });
  }
}
