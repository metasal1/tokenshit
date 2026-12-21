/**
 * Client-safe token logo helpers.
 * Prefer explicit art → GCS Solana mint webp → verified symbol map.
 * orbmarkets.io is retired (HTTP 429) and never returned.
 */

const SIMPLR = "https://cdn.jsdelivr.net/gh/simplr-sh/coin-logos/images";
const GCS_SOLANA =
  "https://storage.googleapis.com/tokens-asset-logos-prd/solana";
const WSOL = "So11111111111111111111111111111111111111112";
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ORB_MINT_RE =
  /orbmarkets\.io\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})\/logo/i;
/** jsDelivr simplr paths that currently 403. */
const DEAD_SIMPLR_RE =
  /cdn\.jsdelivr\.net\/gh\/simplr-sh\/coin-logos\/images\/(?:arcium|fluent|official-trump)\//i;

export function isSolanaMintAddress(value?: string | null): boolean {
  return MINT_RE.test(String(value || "").trim());
}

export function isOrbLogoUrl(url?: string | null): boolean {
  return /orbmarkets\.io/i.test(String(url || ""));
}

export function mintFromOrbLogoUrl(url?: string | null): string {
  const m = String(url || "").match(ORB_MINT_RE);
  return m?.[1] || "";
}

export function isUsableLogoUrl(url?: string | null): boolean {
  const u = String(url || "").trim();
  if (!u.startsWith("http")) return false;
  if (isOrbLogoUrl(u)) return false;
  if (DEAD_SIMPLR_RE.test(u)) return false;
  return true;
}

/** CoinGecko id → logo via simplr CDN. */
function cg(id: string): string {
  return `${SIMPLR}/${id}/standard.png`;
}

function gcs(mint: string): string {
  return `${GCS_SOLANA}/${mint}.webp`;
}

/**
 * Full board + common majors symbol → logo URL.
 * simplr-sh where it still returns 200; GCS mint art for dead CDN ids.
 */
const KNOWN: Record<string, string> = {
  SOL: cg("solana"),
  BTC: cg("bitcoin"),
  ETH: cg("ethereum"),
  BNB: cg("binancecoin"),
  AVAX: cg("avalanche-2"),
  SUI: cg("sui"),
  NEAR: cg("near"),
  AAVE: cg("aave"),
  UNI: cg("uniswap"),
  LINK: cg("chainlink"),
  DOGE: cg("dogecoin"),
  WIF: cg("dogwifcoin"),
  JUP: cg("jupiter-exchange-solana"),
  JTO: cg("jito-governance-token"),
  RENDER: cg("render-token"),
  RNDR: cg("render-token"),
  INJ: cg("injective-protocol"),
  TIA: cg("celestia"),
  SEI: cg("sei-network"),
  APT: cg("aptos"),
  OP: cg("optimism"),
  ARB: cg("arbitrum"),
  POL: cg("polygon-ecosystem-token"),
  MATIC: cg("matic-network"),
  ATOM: cg("cosmos"),
  DOT: cg("polkadot"),
  LTC: cg("litecoin"),
  XRP: cg("ripple"),
  RIPPLE: cg("ripple"),
  TON: cg("the-open-network"),
  TRX: cg("tron"),
  ADA: cg("cardano"),
  HYPE: cg("hyperliquid"),
  TAO: cg("bittensor"),
  ZEC: cg("zcash"),
  ENA: cg("ethena"),
  PEPE: cg("pepe"),
  BONK: cg("bonk"),
  PYTH: cg("pyth-network"),
  MSOL: cg("msol"),
  JITOSOL: cg("jito-staked-sol"),
  JitoSOL: cg("jito-staked-sol"),
  W: cg("wormhole"),
  WETH: cg("weth"),
  USDC: cg("usd-coin"),
  USDT: cg("tether"),
  WBTC: cg("wrapped-bitcoin"),
  XSGD: cg("xsgd"),
  STETH: cg("staked-ether"),
  HBAR: cg("hedera-hashgraph"),
  FIL: cg("filecoin"),
  ICP: cg("internet-computer"),
  IMX: cg("immutable-x"),
  MKR: cg("maker"),
  CRV: cg("curve-dao-token"),
  LDO: cg("lido-dao"),
  GRT: cg("the-graph"),
  FET: cg("fetch-ai"),
  ONDO: cg("ondo-finance"),
  S: cg("sonic-3"),
  FARTCOIN: cg("fartcoin"),
  PENGU: cg("pudgy-penguins"),
  TRUMP: gcs("6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN"),
  VIRTUAL: cg("virtual-protocol"),
  AI16Z: cg("ai16z"),
  GOAT: cg("goatseus-maximus"),
  ARX: gcs("ARXwZkNAtzPfdcoqQiduJn8EPv9fKiDfGn2KyggyDrFs"),
  BLEND: gcs("BWsnyEa1XtsNRdgPaDoA1WVUonF7BBGZTd2zc72NQsWT"),
  FLUENT: gcs("BWsnyEa1XtsNRdgPaDoA1WVUonF7BBGZTd2zc72NQsWT"),
  CHZ: cg("chiliz"),
  STRK: cg("starknet"),
  MON: cg("monad"),
  PSG: cg("paris-saint-germain-fan-token"),
  AFC: cg("arsenal-fan-token"),
  WLD: cg("worldcoin"),
  ASTER: cg("aster"),
};

export function knownLogo(symbol: string | null | undefined): string {
  if (!symbol) return "";
  const s = symbol.toUpperCase().replace(/^\$/, "").trim();
  if (KNOWN[s]) return KNOWN[s]!;
  if (s === "JITOSOL") return KNOWN.JITOSOL!;
  return "";
}

export function knownLogoEntries(): Array<[string, string]> {
  return Object.entries(KNOWN);
}

/** Reliable Solana mint logo from the Tokens.xyz GCS bucket. */
export function gcsSolanaLogo(
  mint?: string | null,
  symbol?: string | null
): string {
  let m = String(mint || "").trim();
  if (!m && String(symbol || "").toUpperCase() === "SOL") m = WSOL;
  if (!isSolanaMintAddress(m)) return "";
  return gcs(m);
}

export function mintFromAssetId(assetId?: string | null): string {
  const id = String(assetId || "").trim();
  if (isSolanaMintAddress(id)) return id;
  if (/^solana-/i.test(id)) {
    const rest = id.replace(/^solana-/i, "");
    if (isSolanaMintAddress(rest)) return rest;
  }
  return "";
}

export type LogoHint = {
  logo?: string | null;
  symbol?: string | null;
  mint?: string | null;
  assetId?: string | null;
};

function resolveMint(opts: LogoHint): string {
  const explicit = String(opts.mint || "").trim();
  if (isSolanaMintAddress(explicit)) return explicit;
  const fromOrb = mintFromOrbLogoUrl(opts.logo);
  if (fromOrb) return fromOrb;
  return mintFromAssetId(opts.assetId);
}

/**
 * Deduplicated fallback chain:
 * explicit usable logo → GCS mint webp → known symbol map.
 */
export function logoCandidates(opts: LogoHint): string[] {
  const out: string[] = [];
  const add = (url: string) => {
    if (url && isUsableLogoUrl(url) && !out.includes(url)) out.push(url);
  };
  if (isUsableLogoUrl(opts.logo)) add(String(opts.logo).trim());
  add(gcsSolanaLogo(resolveMint(opts), opts.symbol));
  add(knownLogo(opts.symbol));
  add(knownLogo(opts.assetId));
  return out;
}

/** First usable logo, rewriting cached orbmarkets / dead CDN URLs. */
export function repairLogoUrl(
  logo?: string | null,
  opts: Omit<LogoHint, "logo"> = {}
): string {
  return logoCandidates({ ...opts, logo })[0] || "";
}
