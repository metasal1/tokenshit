import { type NextRequest } from "next/server";
import {
  previousUtcHour,
  settleDay,
  snapshotPrices,
  utcHourString,
  DAY_GAME_ENABLED,
  FREE_PLAY,
  getHourPlayStats,
  getRound,
  isValidRoundKey,
  resolveRoundKey,
  sweepStaleDayRounds,
  autoRetryUnpaidDayPayouts,
  shouldSnapshotCloseOnSettle,
} from "@/lib/day-game";
import { sendTelegramMessage, escapeHtml } from "@/lib/telegram";
import { seedPlayHour } from "@/lib/play-seed";
import { getAssetX } from "@/lib/token-x";

export const dynamic = "force-dynamic";

function playStatsLine(s: {
  plays: number;
  players: number;
  hitPlays: number;
  shitPlays: number;
}): string {
  return (
    `👥 <b>${s.players}</b> player${s.players === 1 ? "" : "s"} · ` +
    `<b>${s.plays}</b> play${s.plays === 1 ? "" : "s"}` +
    ` (UP ${s.hitPlays} / DOWN ${s.shitPlays})`
  );
}

async function hourReportExtras(hour: string): Promise<string[]> {
  const lines: string[] = [];
  try {
    const stats = await getHourPlayStats(hour);
    lines.push(playStatsLine(stats));
  } catch {
    /* ignore */
  }
  try {
    const round = await getRound(hour);
    if (round) {
      const pot = Number(round.hitPot || 0) + Number(round.shitPot || 0);
      if (pot > 0) {
        lines.push(
          `🎒 pot <b>${Math.round(pot).toLocaleString()}</b> $TOKENSHIT ` +
            `(UP ${Math.round(Number(round.hitPot || 0)).toLocaleString()} / DOWN ${Math.round(Number(round.shitPot || 0)).toLocaleString()})`
        );
      }
    }
  } catch {
    /* ignore */
  }
  return lines;
}

function authorize(request: NextRequest): boolean {
  const secret =
    process.env.CRON_SECRET ||
    process.env.DAY_GAME_CRON_SECRET ||
    process.env.TOKENS_CRON_SECRET ||
    "";
  if (!secret) return process.env.NODE_ENV !== "production";
  const h =
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
    request.headers.get("x-cron-secret") ||
    "";
  return h === secret;
}

/**
 * POST /api/cron/day-game
 * action=open|close|settle|hourly
 * hourly (default for cadence): settle previous hour + open-snap current
 */
export async function POST(request: NextRequest) {
  if (!authorize(request)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!DAY_GAME_ENABLED) {
    return Response.json({ error: "paused" }, { status: 503 });
  }

  try {
    const sp = request.nextUrl.searchParams;
    let action = sp.get("action") || "hourly";
    let day = sp.get("day") || sp.get("hour") || sp.get("round") || "";
    let split = sp.get("split") === "1" || sp.get("split") === "true";
    try {
      const body = await request.json();
      if (body?.action) action = String(body.action);
      if (body?.day) day = String(body.day);
      if (body?.hour) day = String(body.hour);
      if (body?.round) day = String(body.round);
      if (body?.split === true || body?.split === 1 || body?.split === "1") {
        split = true;
      }
    } catch {
      /* no body */
    }

    const nowHour = utcHourString();
    if (!day) {
      day = action === "open" ? nowHour : previousUtcHour(nowHour);
    } else {
      day = resolveRoundKey(day);
      if (!day || !isValidRoundKey(day)) {
        return Response.json(
          { error: "invalid hour key — use YYYY-MM-DDTHH" },
          { status: 400 }
        );
      }
    }

    if (action === "open") {
      const n = await snapshotPrices(day, "open");
      let seed: unknown = null;
      try {
        seed = FREE_PLAY ? { ok: true, skipped: true } : await seedPlayHour(day);
      } catch (e) {
        seed = { ok: false, reason: e instanceof Error ? e.message : String(e) };
      }
      return Response.json({
        ok: true,
        action: "open",
        hour: day,
        assets: n,
        seed,
      });
    }
    if (action === "close") {
      const n = await snapshotPrices(day, "close");
      return Response.json({ ok: true, action: "close", hour: day, assets: n });
    }
    if (action === "settle" || action === "retry") {
      const force = action === "retry" || sp.get("force") === "1";
      // Catch-up settles must not overwrite an existing close with live prices.
      // Retake only when close_snap_at is missing, or this is the hour that just ended.
      const existing = await getRound(day);
      if (
        shouldSnapshotCloseOnSettle({
          closeSnapAt: existing?.closeSnapAt,
          roundKey: day,
          nowHour,
        })
      ) {
        await snapshotPrices(day, "close");
      }
      const result = await settleDay(day, {
        force,
        split,
        retryPayout: action === "retry",
      });
      if (result.ok && result.result?.retried) {
        const r = result.result as {
          paidTotal?: number;
          firstSig?: string;
          split?: boolean;
        };
        try {
          await sendTelegramMessage(
            [
              `<b>PAYOUT RETRY</b> · ${escapeHtml(day)}`,
              `paid <b>${Number(r.paidTotal || 0).toLocaleString()}</b> $TOKENSHIT` +
                (r.split ? " (split)" : " (capped ≤1M)"),
              r.firstSig
                ? `<a href="https://solscan.io/tx/${escapeHtml(r.firstSig)}">payout tx</a>`
                : "",
              `<a href="https://tokenshit.com/winners">Winners</a>`,
            ]
              .filter(Boolean)
              .join("\n")
          );
        } catch {
          /* ignore */
        }
      } else if (result.ok && result.result && !result.result.already) {
        const r = result.result as {
          hitBag?: { assetId: string; pct: number };
          shitBag?: { assetId: string; pct: number };
          hit?: { winner: string | null; prize: number; fee: number };
          shit?: { winner: string | null; prize: number; fee: number };
          priceRetries?: number;
          boardHealth?: { ok: boolean; spread: number; nearZeroRatio: number };
          force?: boolean;
        };
        try {
          const extras = await hourReportExtras(day);
          await sendTelegramMessage(
            [
              `<b>$HIT OF THE DAY</b> · ${force ? "retry " : ""}${escapeHtml(day)}`,
              ...extras,
              r.hitBag
                ? `HIT: <code>${escapeHtml(r.hitBag.assetId)}</code> ${r.hitBag.pct.toFixed(2)}%`
                : "HIT bag: —",
              r.hit?.winner
                ? `HIT split: <code>${escapeHtml(r.hit.winner)}</code> +${Number(r.hit.prize).toLocaleString()}`
                : `HIT → empty / house`,
              r.shitBag
                ? `SHIT: <code>${escapeHtml(r.shitBag.assetId)}</code> ${r.shitBag.pct.toFixed(2)}%`
                : "SHIT bag: —",
              r.shit?.winner
                ? `SHIT split: <code>${escapeHtml(r.shit.winner)}</code> +${Number(r.shit.prize).toLocaleString()}`
                : `SHIT → empty / house`,
              r.boardHealth
                ? `board spread ${r.boardHealth.spread.toFixed(2)}% · retries ${r.priceRetries ?? 0}`
                : "",
              `<a href="https://tokenshit.com/winners">Winners</a>`,
            ]
              .filter(Boolean)
              .join("\n")
          );
        } catch {
          /* ignore */
        }
      }
      return Response.json(result);
    }

    // hourly tick: close+settle last hour, open current
    if (action === "hourly" || action === "daily") {
      const prev = previousUtcHour(nowHour);
      await snapshotPrices(prev, "close");
      const settled = await settleDay(prev);
      // Public witness: TG alert every fresh finalize (hourly path)
      if (settled.ok && settled.result && !(settled.result as { already?: boolean }).already) {
        const r = settled.result as {
          hitBag?: { assetId: string; pct: number };
          shitBag?: { assetId: string; pct: number };
          hit?: { winner: string | null; prize: number; fee: number; prizeSig?: string | null };
          shit?: { winner: string | null; prize: number; fee: number; prizeSig?: string | null };
        };
        try {
          const extras = await hourReportExtras(prev);
          const hitX = r.hitBag
            ? await getAssetX(r.hitBag.assetId, null)
            : "";
          const shitX = r.shitBag
            ? await getAssetX(r.shitBag.assetId, null)
            : "";
          const lines = [
            `🎬 <b>PLAY FOR PRIZES</b> · finalize · ${escapeHtml(prev)}`,
            ...extras,
            r.hitBag
              ? `🎯 HIT <code>${escapeHtml(r.hitBag.assetId)}</code> ${r.hitBag.pct.toFixed(2)}%${hitX ? ` @${escapeHtml(hitX)}` : ""}`
              : "🎯 HIT bag: —",
            r.hit?.winner
              ? `💰 HIT pot <b>+${Number(r.hit.prize).toLocaleString()}</b> split → <code>${escapeHtml(r.hit.winner)}</code>${r.hit.prizeSig ? `\n<a href="https://solscan.io/tx/${escapeHtml(r.hit.prizeSig)}">payout tx</a>` : ""}`
              : "HIT → empty / house",
            r.shitBag
              ? `💀 SHIT <code>${escapeHtml(r.shitBag.assetId)}</code> ${r.shitBag.pct.toFixed(2)}%${shitX ? ` @${escapeHtml(shitX)}` : ""}`
              : "💀 SHIT bag: —",
            r.shit?.winner
              ? `💰 SHIT pot <b>+${Number(r.shit.prize).toLocaleString()}</b> split → <code>${escapeHtml(r.shit.winner)}</code>${r.shit.prizeSig ? `\n<a href="https://solscan.io/tx/${escapeHtml(r.shit.prizeSig)}">payout tx</a>` : ""}`
              : "SHIT → empty / house",
            `👀 <a href="https://tokenshit.com/winners">Winners</a> · <a href="https://tokenshit.com/play">Play</a>`,
          ];
          await sendTelegramMessage(lines.join("\n"));
        } catch {
          /* ignore */
        }
      }
      const sweep = await sweepStaleDayRounds({ limit: 40 });
      // Auto-retry unpaid settled rounds (winner+prize, no sig, payout_error).
      // Skips rounds that already have hit_sig (e.g. manual pay). Oldest first.
      let unpaidRetry: unknown = null;
      try {
        unpaidRetry = await autoRetryUnpaidDayPayouts({ limit: 3 });
        const retriedOk = (
          unpaidRetry as {
            results?: Array<{ ok?: boolean; utcDay?: string }>;
          }
        )?.results?.filter((x) => x.ok);
        if (retriedOk?.length) {
          for (const row of retriedOk) {
            try {
              await sendTelegramMessage(
                [
                  `<b>AUTO PAYOUT RETRY</b> · ${escapeHtml(String(row.utcDay || ""))}`,
                  `<a href="https://tokenshit.com/winners">Winners</a>`,
                ].join("\n")
              );
            } catch {
              /* ignore */
            }
          }
        }
      } catch (e) {
        unpaidRetry = {
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        };
      }
      const openN = await snapshotPrices(nowHour, "open");
      // House spark into bag (smooth ~3.75k/hr, 90k/day cap)
      let seed: unknown = null;
      try {
        seed = FREE_PLAY
          ? { ok: true, skipped: true }
          : await seedPlayHour(nowHour);
      } catch (e) {
        seed = {
          ok: false,
          reason: e instanceof Error ? e.message : String(e),
        };
      }
      return Response.json({
        ok: true,
        cadence: "hourly",
        open: { hour: nowHour, assets: openN },
        settle: settled,
        sweep,
        unpaidRetry,
        seed,
      });
    }

    return Response.json(
      { error: "action must be open|close|settle|retry|hourly" },
      { status: 400 }
    );
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return POST(request);
}
