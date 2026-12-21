// Fonts for next/og ImageResponse.
// Prefer same-origin / local files so OG generation does not depend on
// GitHub or jsDelivr (those fetches were a common multi-second stall).

const MONOTON_FILE = "Monoton-Regular.ttf";
const INTER_REG_FILE = "Inter-Regular.ttf";
const INTER_BOLD_FILE = "Inter-Bold.ttf";

const MONOTON_FALLBACK =
  "https://raw.githubusercontent.com/google/fonts/main/ofl/monoton/Monoton-Regular.ttf";
const INTER_REG_FALLBACK =
  "https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-400-normal.ttf";
const INTER_BOLD_FALLBACK =
  "https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-700-normal.ttf";

const SITE = (
  process.env.SITE_URL ||
  process.env.NEXT_PUBLIC_SITE_URL ||
  "https://tokenshit.com"
).replace(/\/$/, "");

let monotonMem: ArrayBuffer | null = null;
let interMem: { regular: ArrayBuffer; bold: ArrayBuffer } | null = null;

async function fetchFont(url: string, ms = 2500): Promise<ArrayBuffer> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      next: { revalidate: 86400 },
    });
    if (!res.ok) throw new Error(`Font fetch failed ${res.status}: ${url}`);
    return res.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}

async function readLocalFont(file: string): Promise<ArrayBuffer | null> {
  try {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const buf = await readFile(join(process.cwd(), "public/brand/fonts", file));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  } catch {
    return null;
  }
}

async function loadFontFile(
  file: string,
  fallbackUrl: string
): Promise<ArrayBuffer> {
  const local = await readLocalFont(file);
  if (local && local.byteLength > 1000) return local;
  try {
    return await fetchFont(`${SITE}/brand/fonts/${file}`);
  } catch {
    return fetchFont(fallbackUrl);
  }
}

export async function loadMonoton(): Promise<ArrayBuffer> {
  if (monotonMem) return monotonMem;
  monotonMem = await loadFontFile(MONOTON_FILE, MONOTON_FALLBACK);
  return monotonMem;
}

export async function loadInter(): Promise<{
  regular: ArrayBuffer;
  bold: ArrayBuffer;
} | null> {
  if (interMem) return interMem;
  try {
    const [regular, bold] = await Promise.all([
      loadFontFile(INTER_REG_FILE, INTER_REG_FALLBACK),
      loadFontFile(INTER_BOLD_FILE, INTER_BOLD_FALLBACK),
    ]);
    interMem = { regular, bold };
    return interMem;
  } catch {
    return null;
  }
}
