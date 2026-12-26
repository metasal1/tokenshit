import type { Metadata } from "next";
import Link from "next/link";
import { EmojiIcon } from "@/components/EmojiIcon";
import KolAvatarImg from "@/components/KolAvatarImg";
import { pageMeta } from "@/lib/seo";
import {
  countApprovedKols,
  listApprovedKols,
  listSwipeDeckKols,
} from "@/lib/kol-noms";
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
  let totalApproved = 0;
  let loadError: string | null = null;
  try {
    // Cap deck for faster mobile SSR/hydration; swipe rarely needs 500 at once
    const [deck, approvedCount] = await Promise.all([
      listSwipeDeckKols(100),
      countApprovedKols(),
    ]);
    deckRaw = deck.kols;
    source = deck.source;
    totalApproved = approvedCount;
    // Roster grid preview only — avoid shipping a second full deck payload
    if (source === "roster") {
      approvedRaw = deck.kols.slice(0, 12);
    } else {
      approvedRaw = (await listApprovedKols(12)).slice(0, 12);
    }
  } catch (e) {
    loadError = e instanceof Error ? e.message : "Could not load KOL deck";
  }

  type SlimKol = {
    id?: number;
    handle: string;
    displayName: string | null;
    avatarUrl: string | null;
    followers: number | null;
    status?: string;
  };

  // Local/CI without Turso: seed a tiny deck so swipe UI stays testable
  const demoDeck: SlimKol[] | null =
    process.env.NEXT_PUBLIC_SKIP_PRIVY === "1" && deckRaw.length === 0
      ? [
          {
            id: 1,
            handle: "tokenshit_",
            displayName: "TOKEN$HIT",
            avatarUrl: null,
            followers: 12_400,
            status: "live",
          },
          {
            id: 2,
            handle: "metasal",
            displayName: "Metasal",
            avatarUrl: null,
            followers: 48_200,
            status: "live",
          },
          {
            id: 3,
            handle: "solana",
            displayName: "Solana",
            avatarUrl: null,
            followers: 2_100_000,
            status: "live",
          },
        ]
      : null;

  if (demoDeck) {
    loadError = null;
    totalApproved = Math.max(totalApproved, demoDeck.length);
    source = "roster";
  }

  const deckKols: SlimKol[] = (demoDeck || deckRaw).map((k) => ({
    id: k.id,
    handle: k.handle,
    displayName: k.displayName,
    avatarUrl: k.avatarUrl,
    followers: k.followers,
    status: k.status,
  }));

  const rosterPreview: SlimKol[] = demoDeck
    ? demoDeck.slice(0, 12)
    : approvedRaw.slice(0, 12).map((k) => ({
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
        totalApproved={totalApproved || rosterPreview.length}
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
            {totalApproved || rosterPreview.length} live
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
          {rosterPreview.map((k) => (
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
        {(totalApproved || rosterPreview.length) > rosterPreview.length && (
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
