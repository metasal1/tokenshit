import { type NextRequest } from "next/server";
import { syncKolXListAndPrewarm } from "@/lib/kol-sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const secret =
    process.env.CRON_SECRET ||
    process.env.HERMES_CRON_SECRET ||
    process.env.TREASURY_DROP_SECRET ||
    "";
  if (!secret) return false;
  const auth = req.headers.get("authorization") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ")
    ? auth.slice(7).trim()
    : "";
  const header =
    req.headers.get("x-cron-secret") || req.headers.get("x-admin-secret") || "";
  return bearer === secret || header === secret;
}

/**
 * POST /api/cron/kols-sync
 * Auth: Bearer CRON_SECRET
 * Body optional: { prewarm?: boolean, prewarmLimit?: number }
 *
 * Upstream list/API failures degrade to 200 with structured warnings
 * instead of crashing the hourly cron with HTTP 500.
 */
export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  let prewarm = true;
  let prewarmLimit = 3;
  try {
    const body = (await req.json()) as {
      prewarm?: boolean;
      prewarmLimit?: number;
    };
    if (typeof body.prewarm === "boolean") prewarm = body.prewarm;
    if (typeof body.prewarmLimit === "number")
      prewarmLimit = Math.max(0, Math.min(8, body.prewarmLimit));
  } catch {
    /* empty body ok */
  }

  try {
    const result = await syncKolXListAndPrewarm({ prewarm, prewarmLimit });
    return Response.json({ ok: true, ...result });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(
      JSON.stringify({ src: "kols-sync", event: "crash", error })
    );
    return Response.json(
      {
        ok: false,
        degraded: true,
        error,
        warnings: [error],
      },
      { status: 200 }
    );
  }
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  return POST(req);
}
