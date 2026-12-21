/**
 * Privy account count for public ticker.
 * Paginated GET /api/v1/users — cached in Turso to avoid full scans every poll.
 * Public reads never block on Privy: stale cache is returned immediately and
 * refresh happens in the background with 429 backoff.
 */
import { tursoExecute } from "@/lib/turso";
import { getCloudflareContext } from "@opennextjs/cloudflare";

const PRIVY_APP_ID =
  process.env.NEXT_PUBLIC_PRIVY_APP_ID || process.env.PRIVY_APP_ID || "";
const PRIVY_APP_SECRET = process.env.PRIVY_APP_SECRET || "";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const BACKOFF_MS = 30 * 60 * 1000;
const MAX_PAGES = 200;
const PAGE_TIMEOUT_MS = 8_000;

let refreshInFlight: Promise<void> | null = null;

async function ensureCache() {
  await tursoExecute(
    `CREATE TABLE IF NOT EXISTS app_stats (
      key TEXT PRIMARY KEY,
      value_num REAL,
      value_text TEXT,
      updated_at TEXT DEFAULT (datetime('now'))
    )`,
    []
  );
}

function basicAuth(): string {
  const raw = `${PRIVY_APP_ID}:${PRIVY_APP_SECRET}`;
  if (typeof btoa === "function") {
    return btoa(raw);
  }
  return Buffer.from(raw, "utf8").toString("base64");
}

function scheduleBackground(task: Promise<unknown>) {
  try {
    const ctx = getCloudflareContext().ctx as {
      waitUntil?: (p: Promise<unknown>) => void;
    };
    if (typeof ctx?.waitUntil === "function") {
      ctx.waitUntil(task);
      return;
    }
  } catch {
    /* not on CF / no request context */
  }
  void task;
}

async function fetchPrivyUserCountFresh(): Promise<number> {
  if (!PRIVY_APP_ID || !PRIVY_APP_SECRET) {
    throw new Error("Privy app credentials missing");
  }
  const auth = basicAuth();
  let cursor: string | null = null;
  let total = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL("https://auth.privy.io/api/v1/users");
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("cursor", cursor);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PAGE_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(url.toString(), {
        headers: {
          Authorization: `Basic ${auth}`,
          "privy-app-id": PRIVY_APP_ID,
          "User-Agent": "TokenShit/1.0",
        },
        cache: "no-store",
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`Privy users ${res.status}: ${t.slice(0, 160)}`);
    }
    const json = (await res.json()) as {
      data?: unknown[];
      next_cursor?: string | null;
    };
    const batch = Array.isArray(json.data) ? json.data.length : 0;
    total += batch;
    cursor = json.next_cursor || null;
    if (!cursor || batch === 0) break;
  }
  return total;
}

async function readCache(): Promise<{
  users: number;
  updatedAt: string | null;
  ageMs: number | null;
} | null> {
  try {
    await ensureCache();
    const r = await tursoExecute(
      `SELECT value_num, updated_at FROM app_stats WHERE key = 'privy_users' LIMIT 1`,
      []
    );
    if (!r.rows.length) return null;
    const users = Number(r.rows[0][0] ?? 0);
    const updatedAt = r.rows[0][1] != null ? String(r.rows[0][1]) : null;
    let ageMs: number | null = null;
    if (updatedAt) {
      const t = Date.parse(updatedAt.includes("T") ? updatedAt : updatedAt.replace(" ", "T") + "Z");
      if (Number.isFinite(t)) ageMs = Date.now() - t;
    }
    return { users, updatedAt, ageMs };
  } catch {
    return null;
  }
}

async function writeCache(users: number) {
  await ensureCache();
  await tursoExecute(
    `INSERT INTO app_stats (key, value_num, updated_at)
     VALUES ('privy_users', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET
       value_num = excluded.value_num,
       updated_at = datetime('now')`,
    [users]
  );
}

async function readBackoffUntil(): Promise<number> {
  try {
    await ensureCache();
    const r = await tursoExecute(
      `SELECT value_num FROM app_stats WHERE key = 'privy_users_backoff_until' LIMIT 1`,
      []
    );
    return Number(r.rows[0]?.[0] || 0);
  } catch {
    return 0;
  }
}

async function writeBackoff(msFromNow: number) {
  await ensureCache();
  await tursoExecute(
    `INSERT INTO app_stats (key, value_num, updated_at)
     VALUES ('privy_users_backoff_until', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET
       value_num = excluded.value_num,
       updated_at = datetime('now')`,
    [Date.now() + msFromNow]
  );
}

async function refreshPrivyCount(): Promise<void> {
  try {
    const users = await fetchPrivyUserCountFresh();
    await writeCache(users);
    await tursoExecute(
      `DELETE FROM app_stats WHERE key = 'privy_users_backoff_until'`,
      []
    ).catch(() => {});
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const rateLimited = /429|too_many_requests|Too many requests/i.test(msg);
    await writeBackoff(rateLimited ? BACKOFF_MS : 5 * 60 * 1000).catch(() => {});
    console.error(
      JSON.stringify({ src: "privy-users", event: "refresh_failed", error: msg })
    );
  }
}

function kickRefresh() {
  if (refreshInFlight) return;
  refreshInFlight = refreshPrivyCount().finally(() => {
    refreshInFlight = null;
  });
  scheduleBackground(refreshInFlight);
}

/**
 * Cached Privy account count. force=true bypasses TTL (cron only).
 */
export async function getPrivyUserCount(opts?: {
  force?: boolean;
}): Promise<{
  users: number;
  source: "privy" | "cache" | "fallback";
  cached: boolean;
  updatedAt?: string | null;
  error?: string;
}> {
  const cached = await readCache();
  const backoffUntil = await readBackoffUntil();
  const inBackoff = backoffUntil > Date.now();
  const freshEnough =
    cached &&
    cached.ageMs != null &&
    cached.ageMs >= 0 &&
    cached.ageMs < CACHE_TTL_MS;

  if (!opts?.force && cached && cached.users > 0) {
    if (!freshEnough && !inBackoff) kickRefresh();
    return {
      users: cached.users,
      source: freshEnough ? "cache" : "fallback",
      cached: true,
      updatedAt: cached.updatedAt,
      ...(inBackoff ? { error: "Privy refresh backing off after rate limit" } : {}),
    };
  }

  if (!opts?.force && inBackoff) {
    return {
      users: cached?.users || 0,
      source: "fallback",
      cached: Boolean(cached),
      updatedAt: cached?.updatedAt,
      error: "Privy refresh backing off after rate limit",
    };
  }

  try {
    const users = await fetchPrivyUserCountFresh();
    await writeCache(users).catch(() => {});
    return {
      users,
      source: "privy",
      cached: false,
      updatedAt: new Date().toISOString(),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/429|too_many_requests/i.test(msg)) {
      await writeBackoff(BACKOFF_MS).catch(() => {});
    }
    if (cached && cached.users > 0) {
      return {
        users: cached.users,
        source: "fallback",
        cached: true,
        updatedAt: cached.updatedAt,
        error: msg,
      };
    }
    return {
      users: 0,
      source: "fallback",
      cached: false,
      error: msg,
    };
  }
}
