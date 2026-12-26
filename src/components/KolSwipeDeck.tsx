"use client";

import React, { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { EmojiIcon } from "@/components/EmojiIcon";
import { kolAvatarSrc } from "@/lib/kol-avatar";

export type KolCard = {
  id?: number;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  followers: number | null;
  status?: string;
};

type Props = {
  kols: KolCard[];
  onSwipeRight?: (k: KolCard) => void;
  onSwipeLeft?: (k: KolCard) => void;
};

function fmtFollowers(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function Avatar({
  url,
  handle,
  className,
}: {
  url: string | null;
  handle: string;
  className?: string;
}) {
  const primary = kolAvatarSrc(url, handle);
  const fallback = `https://unavatar.io/twitter/${encodeURIComponent(handle)}`;
  const [src, setSrc] = useState(primary);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      key={`${handle}-${primary}`}
      src={src}
      alt=""
      className={className}
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => {
        if (src !== fallback) setSrc(fallback);
      }}
    />
  );
}

export default function KolSwipeDeck({
  kols: initialKols,
  onSwipeRight,
  onSwipeLeft,
}: Props) {
  // Parent remounts this component via `key` when filters / deck source change
  const [deck, setDeck] = useState<KolCard[]>(initialKols);
  const [dragX, setDragX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [exitFlash, setExitFlash] = useState<"hit" | "shit" | null>(null);
  const startX = useRef(0);
  const dragXRef = useRef(0);
  const flying = useRef(false);

  const top = deck[0];
  const remaining = deck.length;

  const resetDrag = useCallback(() => {
    setDragX(0);
    dragXRef.current = 0;
    setIsDragging(false);
  }, []);

  const removeTop = useCallback(
    (dir: "left" | "right") => {
      const card = deck[0];
      if (!card || flying.current) return;
      flying.current = true;
      setExitFlash(dir === "right" ? "hit" : "shit");
      if (dir === "right") onSwipeRight?.(card);
      if (dir === "left") onSwipeLeft?.(card);
      window.setTimeout(() => {
        setDeck((d) => d.slice(1));
        resetDrag();
        setExitFlash(null);
        flying.current = false;
      }, 160);
    },
    [deck, onSwipeLeft, onSwipeRight, resetDrag]
  );

  const onPointerDown = (e: React.PointerEvent) => {
    if (flying.current) return;
    // Ignore primary button only for mouse; touch always ok
    if (e.pointerType === "mouse" && e.button !== 0) return;
    setIsDragging(true);
    startX.current = e.clientX;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!isDragging || flying.current) return;
    const dx = e.clientX - startX.current;
    dragXRef.current = dx;
    setDragX(dx);
  };

  const finishDrag = () => {
    if (!isDragging || flying.current) return;
    const threshold = 72;
    const dx = dragXRef.current;
    if (dx > threshold) {
      setDragX(420);
      removeTop("right");
    } else if (dx < -threshold) {
      setDragX(-420);
      removeTop("left");
    } else {
      resetDrag();
    }
  };

  const swipeManual = (dir: "left" | "right") => {
    if (!top || flying.current) return;
    setDragX(dir === "right" ? 420 : -420);
    removeTop(dir);
  };

  if (!top) {
    return (
      <div className="rounded-3xl border border-border bg-gradient-to-b from-card to-[#0c0c14] p-8 text-center animate-[fadeIn_0.35s_ease-out]">
        <div className="mb-3 flex justify-center">
          <EmojiIcon size={40}>🎉</EmojiIcon>
        </div>
        <p className="text-lg font-semibold text-white">Deck cleared</p>
        <p className="text-sm text-zinc-500 mt-1">
          Adjust filters or reload for more KOLs.
        </p>
        <button
          type="button"
          onClick={() => setDeck(initialKols)}
          className="mt-5 min-h-11 rounded-full border border-neon/60 px-5 py-2 text-sm font-semibold text-neon hover:bg-neon/10 active:scale-95 transition"
        >
          Reload deck
        </button>
      </div>
    );
  }

  const rotate = Math.max(Math.min(dragX / 14, 16), -16);
  const opacity = Math.max(0.55, 1 - Math.abs(dragX) / 340);
  const showRightHint = dragX > 28 || exitFlash === "hit";
  const showLeftHint = dragX < -28 || exitFlash === "shit";
  const edgeGlow =
    dragX > 20
      ? "shadow-[0_0_40px_rgba(57,255,20,0.25)]"
      : dragX < -20
        ? "shadow-[0_0_40px_rgba(248,113,113,0.22)]"
        : "shadow-xl";

  return (
    <div className="select-none">
      <div className="relative mx-auto h-[min(440px,calc(100dvh-22rem-var(--footer-ticker-h,0px)))] w-full max-w-[min(100%,360px)] sm:max-w-[380px] sm:h-[min(440px,70vh)]">
        {deck.slice(1, 3).map((k, i) => (
          <div
            key={`${k.handle}-stack-${i}`}
            className="absolute inset-0 rounded-3xl border border-border bg-card"
            style={{
              transform: `scale(${1 - (i + 1) * 0.045}) translateY(${(i + 1) * 11}px)`,
              zIndex: 10 - i,
              opacity: 0.45 - i * 0.12,
            }}
            aria-hidden
          />
        ))}

        <div
          className={`absolute inset-0 z-20 touch-none cursor-grab active:cursor-grabbing ${
            isDragging ? "cursor-grabbing" : ""
          }`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={resetDrag}
        >
          <div
            className={`relative h-full w-full overflow-hidden rounded-3xl border-2 border-border bg-card ${edgeGlow}`}
            style={{
              transform: `translateX(${dragX}px) rotate(${rotate}deg)`,
              transition: isDragging
                ? "none"
                : "transform 200ms cubic-bezier(0.2, 0.85, 0.25, 1), box-shadow 200ms ease",
              opacity,
            }}
          >
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(57,255,20,0.07),_transparent_55%)]" />

            <div className="relative h-[58%] w-full bg-zinc-950 sm:h-[260px]">
              <Avatar
                key={top.handle}
                url={top.avatarUrl}
                handle={top.handle}
                className="absolute inset-0 h-full w-full object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 h-3/4 bg-gradient-to-t from-black via-black/50 to-transparent" />

              {top.status && (
                <div
                  className={`absolute top-3 right-3 rounded-md border px-2 py-0.5 font-orbitron text-[10px] uppercase tracking-[0.14em] ${
                    top.status === "live"
                      ? "border-neon/50 bg-black/70 text-neon"
                      : top.status === "pending"
                        ? "border-amber-400/40 bg-black/70 text-amber-300"
                        : "border-white/20 bg-black/60 text-zinc-300"
                  }`}
                >
                  {top.status === "live" ? "LIVE" : top.status.toUpperCase()}
                </div>
              )}

              <div
                className={`absolute right-4 top-6 rounded-xl border-2 border-neon bg-neon/15 px-3.5 py-1 font-orbitron text-lg font-black text-neon rotate-12 transition ${
                  showRightHint ? "opacity-100 scale-100" : "opacity-0 scale-90"
                }`}
              >
                HIT
              </div>
              <div
                className={`absolute left-4 top-6 rounded-xl border-2 border-red-500 bg-red-500/15 px-3.5 py-1 font-orbitron text-lg font-black text-red-400 -rotate-12 transition ${
                  showLeftHint ? "opacity-100 scale-100" : "opacity-0 scale-90"
                }`}
              >
                SHIT
              </div>
            </div>

            <div className="relative p-4 pt-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-xl font-semibold text-white">
                    {top.displayName || `@${top.handle}`}
                  </div>
                  <div className="font-mono text-sm text-neon-blue/85">
                    @{top.handle}
                  </div>
                </div>
                <div className="shrink-0 pt-0.5 text-right font-mono text-xs text-zinc-400">
                  <span className="text-zinc-200">{fmtFollowers(top.followers)}</span>
                  <br />
                  followers
                </div>
              </div>

              <div className="mt-3.5 flex items-center gap-2">
                <Link
                  href={`/kols/${encodeURIComponent(top.handle)}`}
                  className="inline-flex min-h-9 items-center gap-1 rounded-full border border-border px-3.5 py-1.5 text-xs text-zinc-300 hover:border-neon/40"
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  View card →
                </Link>

                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    swipeManual("right");
                  }}
                  className="ml-auto inline-flex min-h-9 items-center gap-1 rounded-full border border-neon/70 bg-neon/10 px-3.5 py-1.5 text-xs font-semibold text-neon hover:bg-neon/20 active:scale-95 transition"
                >
                  Recommend <EmojiIcon size={12}>💚</EmojiIcon>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-4 mb-1 flex items-center justify-center gap-5 sm:mt-5">
        <button
          type="button"
          onClick={() => swipeManual("left")}
          className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-red-900/70 bg-red-950/40 text-red-400 transition hover:border-red-500/70 active:scale-95"
          aria-label="Swipe left — SHIT"
        >
          <EmojiIcon size={26}>💀</EmojiIcon>
        </button>

        <div className="min-w-[4.5rem] text-center font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-500">
          <span className="text-zinc-300">{remaining}</span> left
        </div>

        <button
          type="button"
          onClick={() => swipeManual("right")}
          className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-neon/70 bg-neon/15 text-neon transition hover:border-neon active:scale-95 shadow-[0_0_24px_rgba(57,255,20,0.15)]"
          aria-label="Swipe right — HIT / recommend"
        >
          <EmojiIcon size={26}>💚</EmojiIcon>
        </button>
      </div>

      <p className="mt-2.5 pb-2 text-center text-[10px] text-zinc-500">
        Swipe or tap · right = HIT (recommend) · left = SHIT (pass)
      </p>
    </div>
  );
}
