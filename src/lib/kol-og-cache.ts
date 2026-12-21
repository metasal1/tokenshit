import { renderKolLoveOg } from "@/lib/kol-og";
import { normalizeKolHandle } from "@/lib/kol-noms";
import { tursoExecute } from "@/lib/turso";

const MEM = new Map<string, { at: number; buf: ArrayBuffer }>();
const MEM_TTL_MS = 60 * 60 * 1000;
const MEM_MAX = 80;
const RENDER_TIMEOUT_MS = 8_000;
const TURSO_TTL_MS = 24 * 60 * 60 * 1000;

const CACHE_HEADER =
  "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

function memGet(key: string): ArrayBuffer | null {
  const hit = MEM.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > MEM_TTL_MS) {
    MEM.delete(key);
    return null;
  }
  return hit.buf;
}

function memSet(key: string, buf: ArrayBuffer) {
  if (MEM.size >= MEM_MAX) {
    const keys = [...MEM.entries()]
      .sort((a, b) => a[1].at - b[1].at)
      .slice(0, 20)
      .map(([k]) => k);
    for (const k of keys) MEM.delete(k);
  }
  MEM.set(key, { at: Date.now(), buf });
}

async function cfCacheMatch(req: Request): Promise<Response | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (globalThis as any).caches?.default as Cache | undefined;
    if (!c) return null;
    return (await c.match(req)) || null;
  } catch {
    return null;
  }
}

async function cfCachePut(req: Request, res: Response): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (globalThis as any).caches?.default as Cache | undefined;
    if (!c) return;
    await c.put(req, res.clone());
  } catch {
    /* */
  }
}

function pngResponse(buf: ArrayBuffer, via: string): Response {
  return new Response(buf, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": CACHE_HEADER,
      "X-Kol-Og-Cache": via,
    },
  });
}

function bytesToB64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  if (typeof btoa === "function") return btoa(bin);
  return Buffer.from(bytes).toString("base64");
}

function b64ToBuf(b64: string): ArrayBuffer {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  const buf = Buffer.from(b64, "base64");
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

async function ensureOgTable() {
  await tursoExecute(
    `CREATE TABLE IF NOT EXISTS kol_og_cache (
      handle TEXT PRIMARY KEY,
      png_b64 TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    )`,
    []
  );
}

async function tursoGet(handle: string): Promise<ArrayBuffer | null> {
  try {
    await ensureOgTable();
    const r = await tursoExecute(
      `SELECT png_b64, updated_at FROM kol_og_cache WHERE handle = ? LIMIT 1`,
      [handle]
    );
    if (!r.rows[0]?.[0]) return null;
    const updatedAt = r.rows[0][1] != null ? String(r.rows[0][1]) : "";
    if (updatedAt) {
      const t = Date.parse(
        updatedAt.includes("T") ? updatedAt : updatedAt.replace(" ", "T") + "Z"
      );
      if (Number.isFinite(t) && Date.now() - t > TURSO_TTL_MS) return null;
    }
    const buf = b64ToBuf(String(r.rows[0][0]));
    return buf.byteLength > 64 ? buf : null;
  } catch {
    return null;
  }
}

async function tursoPut(handle: string, buf: ArrayBuffer) {
  try {
    await ensureOgTable();
    await tursoExecute(
      `INSERT INTO kol_og_cache (handle, png_b64, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(handle) DO UPDATE SET
         png_b64 = excluded.png_b64,
         updated_at = datetime('now')`,
      [handle, bytesToB64(buf)]
    );
  } catch {
    /* cache write is best-effort */
  }
}

async function renderWithTimeout(handle: string): Promise<ArrayBuffer> {
  const img = await Promise.race([
    renderKolLoveOg(handle),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("og render timeout")), RENDER_TIMEOUT_MS)
    ),
  ]);
  return img.arrayBuffer();
}

export async function getKolOgPngResponse(
  rawHandle: string,
  requestUrl?: string
): Promise<Response> {
  const handle = normalizeKolHandle(rawHandle);
  if (!handle) {
    return new Response("bad handle", { status: 400 });
  }

  const key = `kol-og:v12:${handle}`;
  const cacheUrl = `https://tokenshit.com/api/kols/card/${encodeURIComponent(handle)}?k=${key}`;
  const cacheReq = new Request(cacheUrl, { method: "GET" });
  void requestUrl;

  const mem = memGet(key);
  if (mem) return pngResponse(mem, "memory");

  const cached = await cfCacheMatch(cacheReq);
  if (cached && cached.ok) {
    const buf = await cached.arrayBuffer();
    if (buf.byteLength > 64) {
      memSet(key, buf);
      return pngResponse(buf, "cf");
    }
  }

  const durable = await tursoGet(handle);
  if (durable) {
    memSet(key, durable);
    const res = pngResponse(durable, "turso");
    void cfCachePut(cacheReq, res.clone());
    return res;
  }

  try {
    const buf = await renderWithTimeout(handle);
    if (buf.byteLength > 64) {
      memSet(key, buf);
      void tursoPut(handle, buf);
    }
    const res = pngResponse(buf, "miss");
    void cfCachePut(cacheReq, res.clone());
    return res;
  } catch (e) {
    const stale = await tursoGet(handle);
    if (stale) return pngResponse(stale, "stale");
    return new Response(
      e instanceof Error ? e.message : "og generation failed",
      {
        status: 504,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}
