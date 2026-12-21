/**
 * Durable asset logos for Play bags.
 * Prefer stored Turso cache → GCS mint art → known CDN map → empty.
 * Cached orbmarkets.io URLs are rewritten on read and never written back.
 */
import { tursoExecute } from "@/lib/turso";
import {
  gcsSolanaLogo,
  isUsableLogoUrl,
  knownLogo,
  knownLogoEntries,
  repairLogoUrl,
} from "@/lib/token-logos";

export {
  gcsSolanaLogo,
  isOrbLogoUrl,
  isUsableLogoUrl,
  knownLogo,
  logoCandidates,
  mintFromOrbLogoUrl,
  repairLogoUrl,
} from "@/lib/token-logos";

let schemaReady = false;

export async function ensureLogoSchema() {
  if (schemaReady) return;
  await tursoExecute(
    `CREATE TABLE IF NOT EXISTS asset_logos (
      asset_id TEXT PRIMARY KEY,
      symbol TEXT,
      logo TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`
  );
  await tursoExecute(
    `CREATE INDEX IF NOT EXISTS idx_asset_logos_symbol ON asset_logos(symbol)`
  );
  schemaReady = true;
}

/** All known symbol keys (for seeding). */
export function allKnownLogoRows(): Array<{
  assetId: string;
  symbol: string;
  logo: string;
}> {
  return knownLogoEntries().map(([symbol, logo]) => ({
    assetId: symbol.toLowerCase(),
    symbol,
    logo,
  }));
}

export async function upsertAssetLogos(
  rows: Array<{ assetId: string; symbol?: string; logo?: string | null }>
): Promise<void> {
  const clean = rows
    .map((r) => ({
      assetId: r.assetId,
      symbol: r.symbol,
      logo: repairLogoUrl(r.logo, {
        symbol: r.symbol,
        assetId: r.assetId,
      }),
    }))
    .filter((r) => r.assetId && r.logo && isUsableLogoUrl(r.logo));
  if (!clean.length) return;
  await ensureLogoSchema();
  const now = new Date().toISOString();
  // batch inserts (Workers can't do 500 sequential round-trips)
  const chunk = 40;
  for (let i = 0; i < Math.min(clean.length, 500); i += chunk) {
    const part = clean.slice(i, i + chunk);
    const values: Array<string | number | null> = [];
    const ph = part
      .map((r) => {
        values.push(
          r.assetId,
          (r.symbol || "").toUpperCase(),
          String(r.logo),
          now
        );
        return "(?, ?, ?, ?)";
      })
      .join(",");
    await tursoExecute(
      `INSERT INTO asset_logos (asset_id, symbol, logo, updated_at)
       VALUES ${ph}
       ON CONFLICT(asset_id) DO UPDATE SET
         logo = excluded.logo,
         symbol = COALESCE(NULLIF(excluded.symbol, ''), asset_logos.symbol),
         updated_at = excluded.updated_at`,
      values
    );
  }
}

/** Seed board symbols into Turso so open-snap / pyth paths always have logos. */
export async function seedKnownLogos(): Promise<void> {
  await upsertAssetLogos(allKnownLogoRows());
}

function storedLogo(
  logo: string,
  symbol: string,
  assetId: string
): string {
  return repairLogoUrl(logo, { symbol, assetId });
}

export async function loadLogoMaps(opts: {
  assetIds: string[];
  symbols: string[];
}): Promise<{ byId: Map<string, string>; bySym: Map<string, string> }> {
  const byId = new Map<string, string>();
  const bySym = new Map<string, string>();

  // Always load known first so we never show blank for board bags
  for (const [sym, logo] of knownLogoEntries()) {
    bySym.set(sym, logo);
    byId.set(sym.toLowerCase(), logo);
  }

  try {
    await ensureLogoSchema();
    const ids = [...new Set(opts.assetIds.filter(Boolean))].slice(0, 150);
    const syms = [
      ...new Set(opts.symbols.map((s) => s.toUpperCase()).filter(Boolean)),
    ].slice(0, 150);

    if (ids.length) {
      const ph = ids.map(() => "?").join(",");
      const r = await tursoExecute(
        `SELECT asset_id, logo, symbol FROM asset_logos WHERE asset_id IN (${ph})`,
        ids
      );
      for (const row of r.rows) {
        const id = String(row[0] || "");
        const logo = storedLogo(
          String(row[1] || ""),
          String(row[2] || ""),
          id
        );
        const sym = String(row[2] || "").toUpperCase();
        // Prefer non-empty stored (often better txyz/arweave art) over generic
        if (id && logo) byId.set(id, logo);
        if (sym && logo) bySym.set(sym, logo);
      }
    }
    if (syms.length) {
      const ph = syms.map(() => "?").join(",");
      const r = await tursoExecute(
        `SELECT asset_id, logo, symbol FROM asset_logos WHERE upper(symbol) IN (${ph})`,
        syms
      );
      for (const row of r.rows) {
        const id = String(row[0] || "");
        const logo = storedLogo(
          String(row[1] || ""),
          String(row[2] || ""),
          id
        );
        const sym = String(row[2] || "").toUpperCase();
        if (id && logo) byId.set(id, logo);
        if (sym && logo) bySym.set(sym, logo);
      }
    }
  } catch {
    /* turso blip — known map still works */
  }

  // ensure every requested symbol has known fallback
  for (const s of opts.symbols) {
    const u = s.toUpperCase();
    if (!bySym.has(u)) {
      const k = knownLogo(u);
      if (k) bySym.set(u, k);
    }
  }
  return { byId, bySym };
}

export function resolveLogo(
  assetId: string,
  symbol: string,
  current: string | null | undefined,
  maps: { byId: Map<string, string>; bySym: Map<string, string> },
  mint?: string | null
): string {
  if (
    current &&
    isUsableLogoUrl(current) &&
    !/jsdelivr|coingecko/i.test(String(current))
  ) {
    return String(current);
  }
  const gcs = gcsSolanaLogo(mint, symbol);
  if (gcs) return gcs;
  const repaired = repairLogoUrl(current, { mint, symbol, assetId });
  if (repaired) return repaired;
  const sym = (symbol || "").toUpperCase();
  return (
    maps.byId.get(assetId) ||
    maps.bySym.get(sym) ||
    maps.byId.get(assetId.toLowerCase()) ||
    maps.byId.get(sym.toLowerCase()) ||
    knownLogo(symbol) ||
    knownLogo(assetId) ||
    ""
  );
}
