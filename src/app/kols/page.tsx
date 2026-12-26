import type { Metadata } from "next";
import Link from "next/link";
import { EmojiIcon } from "@/components/EmojiIcon";
import KolAvatarImg from "@/components/KolAvatarImg";
import { pageMeta } from "@/lib/seo";
import { listApprovedKols, listSwipeDeckKols } from "@/lib/kol-noms";
import KolsClient from "./KolsClient";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const metadata: Metadata = pageMeta({
  title: "KOLs",
  description:
    "HIT / SHIT court for CT KOLs. Swipe to recommend. Earn 2,500 $TOKENSHIT bounty on accepted 10k+ KOLs.",
  path: "/kols",
});

function fmtFollowers(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

export default async function KolsPage() {
  let deckRaw: Awaited<ReturnType<typeof listSwipeDeckKols>>["kols"] = [];
  let source: "pending" | "roster" = "roster";
  let approvedRaw: Awaited<ReturnType<typeof listApprovedKols>> = [];
  let loadError: string | null = null;
  try {
    const deck = await listSwipeDeckKols(500);
    deckRaw = deck.kols;
    source = deck.source;
    // Reuse roster when deck already is the approved list — avoid duplicate query
    if (source === "roster") {
      approvedRaw = deck.kols;
    } else {
      approvedRaw = await listApprovedKols(500);
    }
  } catch (e) {
    loadError = e instanceof Error ? e.message : "Could not load KOL deck";
  }

  const deckKols = deckRaw.map((k) => ({
    id: k.id,
    handle: k.handle,
    displayName: k.displayName,
    avatarUrl: k.avatarUrl,
    followers: k.followers,
    status: k.status,
  }));

  return (
    <main className="mx-auto w-full max-w-2xl px-4 pb-[calc(1.25rem+var(--dock-h,3.5rem)+var(--footer-ticker-h,0px))] pt-3 sm:pt-10">
      <div className="mb-3 text-center sm:mb-6">
        <p className="font-orbitron text-[10px] uppercase tracking-[0.28em] text-neon flex items-center justify-center gap-2">
          <EmojiIcon size={13}>🎯</EmojiIcon>
          HIT / SHIT COURT
          <EmojiIcon size={13}>💚</EmojiIcon>
        </p>
        <h1 className="mt-1.5 font-monoton text-3xl sm:text-5xl tracking-wide leading-none sm:mt-2">
          <span className="neon-text">KOL</span>
          <span className="neon-dollar">$</span>
        </h1>
        <p className="mt-1.5 text-xs text-zinc-400 max-w-sm mx-auto leading-snug sm:mt-2 sm:text-sm">
          <span className="sm:hidden">Left = SHIT · Right = HIT</span>
          <span className="hidden sm:inline">
            Swipe left = SHIT. Right = HIT &amp; recommend. Scout bounty on
            accepted 10k+ KOLs.
          </span>
        </p>
      </div>

      {loadError ? (
        <div className="mb-6 rounded-2xl border border-amber-500/40 bg-amber-950/30 p-4 text-center text-sm text-amber-100">
          Couldn’t load the KOL deck right now. Retry in a moment.
        </div>
      ) : null}

      <KolsClient
        initialKols={deckKols}
        totalApproved={approvedRaw.length}
        deckLabel={
          source === "pending" ? "Pending nominations" : "Live roster"
        }
      />

      <section id="roster" className="mt-8 sm:mt-10">
        <div className="mb-3 flex items-center justify-between px-0.5">
          <div className="font-orbitron text-[10px] uppercase tracking-[0.2em] text-zinc-400">
            Live roster
          </div>
          <span className="font-mono text-[10px] text-zinc-600">
            {approvedRaw.length} live
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
          {approvedRaw.slice(0, 12).map((k) => (
            <Link
              key={`${k.handle}-${k.id}`}
              href={`/kols/${encodeURIComponent(k.handle)}`}
              className="flex items-center gap-3 rounded-2xl border border-border bg-card/80 p-3 transition hover:border-neon/35 active:scale-[0.99]"
            >
              <KolAvatarImg
                url={k.avatarUrl}
                handle={k.handle}
                size={40}
                className="h-10 w-10 rounded-full border border-neon/25 object-cover bg-zinc-900"
              />
              <div className="min-w-0 flex-1 truncate">
                <div className="font-medium text-white truncate">
                  {k.displayName || `@${k.handle}`}
                </div>
                <div className="text-[11px] text-zinc-500 font-mono">
                  @{k.handle} · {fmtFollowers(k.followers)}
                </div>
              </div>
              {k.status === "live" && (
                <span className="shrink-0 rounded-md border border-neon/40 bg-neon/10 px-1.5 py-0.5 font-orbitron text-[9px] uppercase tracking-wider text-neon">
                  Live
                </span>
              )}
            </Link>
          ))}
        </div>
        {approvedRaw.length > 12 && (
          <p className="text-center text-[10px] text-zinc-500 mt-3">
            + more in the swipe deck above
          </p>
        )}
      </section>

      <div className="mt-10 flex flex-wrap justify-center gap-3 text-sm">
        <Link
          href="/claim"
          className="min-h-11 inline-flex items-center rounded-full border border-zinc-700 px-5 py-2.5 text-zinc-300 hover:border-zinc-500"
        >
          Claim + recommend
        </Link>
        <Link
          href="/play"
          className="min-h-11 inline-flex items-center rounded-full bg-neon px-5 py-2.5 font-bold text-black"
        >
          Play HIT / SHIT
        </Link>
      </div>
    </main>
  );
}
