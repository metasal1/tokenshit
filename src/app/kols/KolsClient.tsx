"use client";

import { useMemo, useState } from "react";
import { EmojiIcon } from "@/components/EmojiIcon";
import KolSwipeDeck, { type KolCard } from "@/components/KolSwipeDeck";
import KolRecommendModal from "@/components/KolRecommendModal";

export default function KolsClient({
  initialKols,
  totalApproved,
  deckLabel = "KOLs",
}: {
  initialKols: KolCard[];
  totalApproved: number;
  deckLabel?: string;
}) {
  const [search, setSearch] = useState("");
  const [minFollowers, setMinFollowers] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [prefill, setPrefill] = useState("");
  const [passToast, setPassToast] = useState<string | null>(null);

  const filtered = useMemo(() => {
    let res = initialKols;
    const q = search.trim().toLowerCase();
    if (q) {
      res = res.filter(
        (k) =>
          k.handle.toLowerCase().includes(q) ||
          (k.displayName || "").toLowerCase().includes(q)
      );
    }
    if (minFollowers > 0) {
      res = res.filter((k) => (k.followers || 0) >= minFollowers);
    }
    const seen = new Set<string>();
    return res.filter((k) => {
      const h = k.handle.toLowerCase();
      if (seen.has(h)) return false;
      seen.add(h);
      return true;
    });
  }, [search, minFollowers, initialKols]);

  function openRecommendModal(k?: KolCard) {
    if (k) setPrefill(`@${k.handle}`);
    else setPrefill("");
    setModalOpen(true);
  }

  function handleSwipeRight(k: KolCard) {
    openRecommendModal(k);
  }

  function handleSwipeLeft(k: KolCard) {
    setPassToast(`SHIT · @${k.handle}`);
    window.setTimeout(() => setPassToast(null), 900);
  }

  return (
    <>
      {/* Mobile: search+filter row, full Recommend below — never clips at 360px */}
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-stretch sm:gap-1.5">
        <div className="flex min-w-0 flex-1 items-stretch gap-1.5">
          <input
            type="search"
            placeholder="Search…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="min-h-11 min-w-0 flex-1 border border-neon/25 bg-[#0a0a0f] px-2.5 py-2 text-sm text-[#fff8e7] placeholder:text-[#b8c7bc]/70"
          />

          <select
            value={minFollowers}
            onChange={(e) => setMinFollowers(Number(e.target.value))}
            className="min-h-11 w-[5.5rem] shrink-0 border border-neon/25 bg-[#0a0a0f] px-1.5 py-2 text-[11px] text-[#fff8e7] sm:w-auto sm:px-3 sm:text-sm"
            aria-label="Follower size"
          >
            <option value={0}>Any</option>
            <option value={10000}>10k+</option>
            <option value={25000}>25k+</option>
            <option value={50000}>50k+</option>
            <option value={100000}>100k+</option>
          </select>
        </div>

        <button
          type="button"
          onClick={() => openRecommendModal()}
          className="min-h-11 w-full shrink-0 border-2 border-black/30 bg-neon px-4 py-2 text-sm font-bold text-black shadow-[3px_3px_0_#050508] active:scale-[0.98] sm:w-auto"
        >
          + Recommend
        </button>
      </div>

      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <div className="gta-mission-strip min-w-0 truncate text-[10px] text-neon">
          {deckLabel}
        </div>
        <div className="shrink-0 font-mono text-[10px] text-[#b8c7bc]">
          {filtered.length} cards
          {filtered.length !== initialKols.length
            ? ` · filtered from ${initialKols.length}`
            : ""}
        </div>
      </div>

      <div className="relative mb-2 overflow-x-clip">
        <KolSwipeDeck
          key={`${search}-${minFollowers}`}
          kols={filtered}
          onSwipeRight={handleSwipeRight}
          onSwipeLeft={handleSwipeLeft}
        />
        {passToast && (
          <div className="pointer-events-none absolute left-1/2 top-6 z-30 -translate-x-1/2 rounded-full border border-red-500/40 bg-black/80 px-3 py-1.5 text-xs font-semibold text-red-300 animate-[fadeIn_0.2s_ease-out]">
            <span className="inline-flex items-center gap-1.5">
              <EmojiIcon size={12}>💀</EmojiIcon>
              {passToast}
            </span>
          </div>
        )}
      </div>

      <p className="mb-4 text-center text-[10px] text-zinc-500">
        {filtered.length} in deck · {totalApproved} approved total
      </p>

      <KolRecommendModal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setPrefill("");
        }}
        prefillHandle={prefill}
      />
    </>
  );
}
