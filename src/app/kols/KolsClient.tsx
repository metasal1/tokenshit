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
    // Client-side handle dedupe as a last line of defense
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
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <input
          type="search"
          placeholder="Search handle or name…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-h-11 flex-1 rounded-xl border border-border bg-background px-3 py-2.5 text-sm placeholder:text-zinc-600"
        />

        <select
          value={minFollowers}
          onChange={(e) => setMinFollowers(Number(e.target.value))}
          className="min-h-11 rounded-xl border border-border bg-background px-3 py-2.5 text-sm"
        >
          <option value={0}>Any size</option>
          <option value={10000}>10k+ followers</option>
          <option value={25000}>25k+</option>
          <option value={50000}>50k+</option>
          <option value={100000}>100k+</option>
        </select>

        <button
          type="button"
          onClick={() => openRecommendModal()}
          className="min-h-11 rounded-xl bg-neon px-4 py-2.5 text-sm font-bold text-black active:scale-[0.98] shadow-[0_0_20px_rgba(57,255,20,0.15)]"
        >
          + Recommend
        </button>
      </div>

      <div className="mb-3 flex items-center justify-between px-1">
        <div className="font-orbitron text-[10px] uppercase tracking-[0.22em] text-neon/85">
          {deckLabel}
        </div>
        <div className="font-mono text-[10px] text-zinc-500">
          {filtered.length} cards
          {filtered.length !== initialKols.length
            ? ` · filtered from ${initialKols.length}`
            : ""}
        </div>
      </div>

      <div className="relative mb-2">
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

      <p className="mb-6 text-center text-[10px] text-zinc-500">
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
