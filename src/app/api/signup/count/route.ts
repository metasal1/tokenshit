import { getPrivyUserCount } from "@/lib/privy-users";
import { tursoExecute } from "@/lib/turso";
import { requireCronSecret } from "@/lib/api-guard";

export const dynamic = "force-dynamic";

/**
 * GET /api/signup/count
 * Public ticker metric — Privy accounts (cached).
 * ?refresh=1 only with CRON_SECRET (expensive full page).
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const wantRefresh = url.searchParams.get("refresh") === "1";
    let force = false;
    if (wantRefresh) {
      const denied = requireCronSecret(request);
      if (denied) return denied;
      force = true;
    }

    const privy = await getPrivyUserCount({ force });

    let signups = 0;
    try {
      await tursoExecute(
        `CREATE TABLE IF NOT EXISTS email_signups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          email TEXT NOT NULL UNIQUE,
          created_at TEXT DEFAULT (datetime('now'))
        )`,
        []
      );
      const r = await tursoExecute(`SELECT COUNT(*) FROM email_signups`, []);
      signups = Number(r.rows[0]?.[0] ?? 0);
    } catch {
      /* ignore */
    }

    return Response.json(
      {
        users: privy.users,
        privyUsers: privy.users,
        signups,
        source: privy.source,
        cached: privy.cached,
        updatedAt: privy.updatedAt,
        ...(privy.error ? { error: privy.error } : {}),
      },
      {
        headers: {
          "Cache-Control":
            "public, max-age=30, s-maxage=300, stale-while-revalidate=3600",
        },
      }
    );
  } catch (e) {
    return Response.json(
      { users: 0, privyUsers: 0, signups: 0, error: String(e) },
      { status: 500 }
    );
  }
}
