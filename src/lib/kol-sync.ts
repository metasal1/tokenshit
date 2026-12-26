/**
 * Auto-populate KOLs from an X list + pre-warm OG PNGs.
 *
 * Env:
 *   KOL_X_LIST_ID=2089701277962031475
 *   TWITTERAPI_IO_KEY=...
 *   KOL_SYNC_MIN_FOLLOWERS=10000 (optional)
 *   KOL_SYNC_STATUS=live|accepted (default live)
 *   SITE_URL=https://tokenshit.com
 */
import { tursoExecute } from "@/lib/turso";
import { ensureKolNomSchema, listApprovedKols } from "@/lib/kol-noms";

const DEFAULT_LIST = "2089701277962031475";
const LIST_TIMEOUT_MS = 8_000;
const PREWARM_CARD_TIMEOUT_MS = 6_000;
const PREWARM_BUDGET_MS = 12_000;

export type ListMember = {
  userName: string;
  name?: string;
  followers?: number;
  profilePicture?: string;
  isBlueVerified?: boolean;
};

export type KolSyncResult = {
  listId: string;
  fetched: number;
  inserted: number;
  updated: number;
  skipped: number;
  degraded: boolean;
  warnings: string[];
  prewarmed: { handle: string; ok: boolean; ms: number }[];
};

function ioKey(): string {
  return (
    process.env.TWITTERAPI_IO_KEY ||
    process.env.TWITTER_API_IO_KEY ||
    ""
  ).trim();
}

function logSync(event: string, extra: Record<string, unknown> = {}) {
  console.log(
    JSON.stringify({
      src: "kols-sync",
      event,
      ...extra,
    })
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  ms: number
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchXListMembers(
  listId: string,
  maxPages = 8
): Promise<{ members: ListMember[]; warning?: string }> {
  const key = ioKey();
  if (!key) {
    return { members: [], warning: "TWITTERAPI_IO_KEY missing" };
  }

  const out: ListMember[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < maxPages; i++) {
    const url = new URL("https://api.twitterapi.io/twitter/list/members");
    url.searchParams.set("list_id", listId);
    if (cursor) url.searchParams.set("cursor", cursor);
    let res: Response;
    try {
      res = await fetchWithTimeout(
        url.toString(),
        { headers: { "X-API-Key": key } },
        LIST_TIMEOUT_MS
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return {
        members: out,
        warning: `list members fetch failed: ${msg.slice(0, 160)}`,
      };
    }
    if (res.status === 429) {
      return {
        members: out,
        warning: "list members rate limited (429)",
      };
    }
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      return {
        members: out,
        warning: `list members ${res.status}: ${t.slice(0, 200)}`,
      };
    }
    const data = (await res.json()) as {
      members?: ListMember[];
      has_next_page?: boolean;
      next_cursor?: string;
    };
    const batch = data.members || [];
    out.push(...batch);
    if (!data.has_next_page || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  const seen = new Set<string>();
  const members = out.filter((m) => {
    const h = (m.userName || "").replace(/^@/, "").toLowerCase();
    if (!h || seen.has(h)) return false;
    seen.add(h);
    return true;
  });
  return { members };
}

export async function upsertListMemberAsLive(m: ListMember): Promise<{
  handle: string;
  action: "insert" | "update" | "skip";
}> {
  await ensureKolNomSchema();
  const handle = (m.userName || "").replace(/^@/, "").toLowerCase();
  if (!handle) return { handle: "", action: "skip" };
  const min = Number(process.env.KOL_SYNC_MIN_FOLLOWERS || 10_000);
  const followers = Number(m.followers || 0);
  if (Number.isFinite(min) && min > 0 && followers < min) {
    return { handle, action: "skip" };
  }
  const status = (process.env.KOL_SYNC_STATUS || "live").toLowerCase() ===
    "accepted"
    ? "accepted"
    : "live";
  const name = m.name || handle;
  const avatar = (m.profilePicture || "")
    .replace("_normal", "_400x400")
    .replace("_bigger", "_400x400") || null;
  const note = `X list ${process.env.KOL_X_LIST_ID || DEFAULT_LIST} auto-sync`;

  const existing = await tursoExecute(
    `SELECT id, status FROM kol_nominations WHERE lower(handle)=lower(?) ORDER BY id ASC LIMIT 1`,
    [handle]
  );
  if (existing.rows[0]) {
    const id = Number(existing.rows[0][0]);
    await tursoExecute(
      `UPDATE kol_nominations SET
         status = ?,
         followers = ?,
         display_name = ?,
         avatar_url = COALESCE(?, avatar_url),
         source = CASE
           WHEN source IS NULL OR source = '' THEN 'x_list'
           WHEN source LIKE '%x_list%' THEN source
           ELSE source || ',x_list'
         END,
         note = CASE
           WHEN note IS NULL OR note = '' THEN ?
           WHEN note LIKE '%auto-sync%' OR note LIKE '%list%' THEN note
           ELSE note || ' | auto-sync'
         END
       WHERE id = ?`,
      [status, followers, name, avatar, note, id]
    );
    // Clear leftover pending duplicates for this handle (e.g. cented7 / airdropfinds)
    try {
      const { supersedeSiblingPending } = await import("@/lib/kol-noms");
      await supersedeSiblingPending(handle, id);
    } catch {
      /* non-fatal */
    }
    return { handle, action: "update" };
  }
  await tursoExecute(
    `INSERT INTO kol_nominations
       (handle, note, by_x, by_wallet, ip, status, followers, display_name, avatar_url, source)
     VALUES (?, ?, 'auto-sync', NULL, 'cron-kols-sync', ?, ?, ?, ?, 'x_list')`,
    [handle, note, status, followers, name, avatar]
  );
  return { handle, action: "insert" };
}

/** Bake OG into memory cache (direct call — no self-HTTP / CF loop). */
export async function prewarmKolOg(handle: string): Promise<{
  handle: string;
  ok: boolean;
  ms: number;
  status?: number;
  cache?: string | null;
}> {
  const h = handle.replace(/^@/, "").toLowerCase();
  const t0 = Date.now();
  try {
    const { getKolOgPngResponse } = await import("@/lib/kol-og-cache");
    const res = await Promise.race([
      getKolOgPngResponse(h),
      new Promise<Response>((_, reject) =>
        setTimeout(
          () => reject(new Error("prewarm timeout")),
          PREWARM_CARD_TIMEOUT_MS
        )
      ),
    ]);
    const buf = await res.arrayBuffer();
    const ok = res.ok && buf.byteLength > 64;
    return {
      handle: h,
      ok,
      ms: Date.now() - t0,
      status: res.status,
      cache: res.headers.get("x-kol-og-cache") || (ok ? "baked" : "empty"),
    };
  } catch (e) {
    return {
      handle: h,
      ok: false,
      ms: Date.now() - t0,
      cache: String(e).slice(0, 120),
    };
  }
}

export async function syncKolXListAndPrewarm(opts?: {
  prewarm?: boolean;
  prewarmLimit?: number;
}): Promise<KolSyncResult> {
  const listId = (process.env.KOL_X_LIST_ID || DEFAULT_LIST).trim();
  const warnings: string[] = [];
  const fetched = await fetchXListMembers(listId);
  if (fetched.warning) warnings.push(fetched.warning);

  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  const handles: string[] = [];
  for (const m of fetched.members) {
    try {
      const r = await upsertListMemberAsLive(m);
      if (r.action === "insert") inserted++;
      else if (r.action === "update") updated++;
      else skipped++;
      if (r.handle) handles.push(r.handle);
    } catch (e) {
      skipped++;
      warnings.push(
        `upsert ${m.userName || "?"}: ${e instanceof Error ? e.message : String(e)}`.slice(
          0,
          160
        )
      );
    }
  }

  const prewarmed: { handle: string; ok: boolean; ms: number }[] = [];
  if (opts?.prewarm !== false) {
    try {
      const approved = await listApprovedKols(80);
      const queue = [
        ...handles,
        ...approved.map((a) => a.handle).filter((h) => !handles.includes(h)),
      ];
      const limit = Math.min(opts?.prewarmLimit ?? 3, 8, queue.length);
      const budgetStart = Date.now();
      for (let i = 0; i < limit; i++) {
        if (Date.now() - budgetStart > PREWARM_BUDGET_MS) {
          warnings.push("prewarm budget exhausted");
          break;
        }
        const r = await prewarmKolOg(queue[i]!);
        prewarmed.push({ handle: r.handle, ok: r.ok, ms: r.ms });
      }
    } catch (e) {
      warnings.push(
        `prewarm skipped: ${e instanceof Error ? e.message : String(e)}`.slice(
          0,
          160
        )
      );
    }
  }

  const degraded = warnings.length > 0;
  logSync(degraded ? "degraded" : "ok", {
    listId,
    fetched: fetched.members.length,
    inserted,
    updated,
    skipped,
    prewarmed: prewarmed.length,
    warnings,
  });

  return {
    listId,
    fetched: fetched.members.length,
    inserted,
    updated,
    skipped,
    degraded,
    warnings,
    prewarmed,
  };
}
