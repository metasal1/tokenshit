"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { EmojiIcon } from "@/components/EmojiIcon";
import { LedNum } from "@/components/LedNum";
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

/** Wanted-poster heat from follower count (1–5). */
function heatStars(followers: number | null | undefined): number {
  const n = followers ?? 0;
  if (n >= 100_000) return 5;
  if (n >= 50_000) return 4;
  if (n >= 25_000) return 3;
  if (n >= 10_000) return 2;
  return 1;
}

function preloadAvatar(url: string | null, handle: string) {
  if (typeof window === "undefined") return;
  const src = kolAvatarSrc(url, handle);
  const img = new Image();
  img.decoding = "async";
  img.src = src;
}

function Avatar({
  url,
  handle,
  className,
  onReady,
}: {
  url: string | null;
  handle: string;
  className?: string;
  onReady?: () => void;
}) {
  // Parent remounts via key={handle} so local state resets per card
  const primary = kolAvatarSrc(url, handle);
  const fallback = `https://unavatar.io/twitter/${encodeURIComponent(handle)}`;
  const [src, setSrc] = useState(primary);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const letter = (handle || "?").slice(0, 1).toUpperCase();
  const readyOnce = useRef(false);

  const markReady = useCallback(() => {
    setLoaded(true);
    if (!readyOnce.current) {
      readyOnce.current = true;
      onReady?.();
    }
  }, [onReady]);

  // Cached images often finish before onLoad attaches (SSR/hydration) — sync via ref
  const imgRef = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node) return;
      if (node.complete && node.naturalWidth > 0) markReady();
    },
    [markReady]
  );

  if (failed) {
    return (
      <div
        className={`${className || ""} flex items-center justify-center bg-gradient-to-br from-zinc-900 via-[#0a0a0f] to-zinc-950`}
        aria-hidden
      >
        <span className="font-monoton text-5xl text-neon/40">{letter}</span>
      </div>
    );
  }

  return (
    <>
      {!loaded && (
        <div
          className={`${className || ""} absolute inset-0 animate-pulse bg-gradient-to-br from-zinc-900 via-[#12121a] to-zinc-950`}
          aria-hidden
        />
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={imgRef}
        src={src}
        alt=""
        className={`${className || ""} ${loaded ? "opacity-100" : "opacity-0"} transition-opacity duration-200`}
        referrerPolicy="no-referrer"
        draggable={false}
        decoding="async"
        fetchPriority="high"
        onLoad={markReady}
        onError={() => {
          if (src !== fallback) {
            setSrc(fallback);
            setLoaded(false);
          } else {
            setFailed(true);
            markReady();
          }
        }}
      />
    </>
  );
}

export default function KolSwipeDeck({
  kols: initialKols,
  onSwipeRight,
  onSwipeLeft,
}: Props) {
  // Parent remounts this component via `key` when filters / deck source change
  const [deck, setDeck] = useState<KolCard[]>(initialKols);
  const [isDragging, setIsDragging] = useState(false);
  const [exitFlash, setExitFlash] = useState<"hit" | "shit" | null>(null);
  const [readyHandle, setReadyHandle] = useState<string | null>(null);
  const startX = useRef(0);
  const dragXRef = useRef(0);
  const flying = useRef(false);
  const cardLayerRef = useRef<HTMLDivElement | null>(null);
  const hintRightRef = useRef<HTMLDivElement | null>(null);
  const hintLeftRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const rafRef = useRef(0);

  const top = deck[0];
  const remaining = deck.length;
  const cardReady = !!top && readyHandle === top.handle;

  // Preload next 1–2 card avatars so swipes don't pop in empty posters
  useEffect(() => {
    const next = deck.slice(1, 3);
    for (const k of next) {
      preloadAvatar(k.avatarUrl, k.handle);
    }
  }, [deck]);

  const applyDragVisual = useCallback((dx: number, animate: boolean) => {
    const el = cardLayerRef.current;
    if (!el) return;
    const rotate = Math.max(Math.min(dx / 14, 16), -16);
    const opacity = Math.max(0.55, 1 - Math.abs(dx) / 340);
    el.style.transform = `translate3d(${dx}px, 0, 0) rotate(${rotate}deg)`;
    el.style.opacity = String(opacity);
    el.style.transition = animate
      ? "transform 200ms cubic-bezier(0.2, 0.85, 0.25, 1), opacity 200ms ease"
      : "none";

    const showRight = dx > 28;
    const showLeft = dx < -28;
    if (hintRightRef.current) {
      hintRightRef.current.style.opacity = showRight ? "1" : "0";
      hintRightRef.current.style.transform = showRight
        ? "rotate(12deg) scale(1)"
        : "rotate(12deg) scale(0.9)";
    }
    if (hintLeftRef.current) {
      hintLeftRef.current.style.opacity = showLeft ? "1" : "0";
      hintLeftRef.current.style.transform = showLeft
        ? "rotate(-12deg) scale(1)"
        : "rotate(-12deg) scale(0.9)";
    }
  }, []);

  const resetDrag = useCallback(() => {
    dragXRef.current = 0;
    draggingRef.current = false;
    setIsDragging(false);
    applyDragVisual(0, true);
  }, [applyDragVisual]);

  useLayoutEffect(() => {
    applyDragVisual(0, false);
  }, [top?.handle, applyDragVisual]);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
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
        dragXRef.current = 0;
        draggingRef.current = false;
        setIsDragging(false);
        setExitFlash(null);
        flying.current = false;
      }, 160);
    },
    [deck, onSwipeLeft, onSwipeRight]
  );

  const onPointerDown = (e: React.PointerEvent) => {
    if (flying.current) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    draggingRef.current = true;
    setIsDragging(true);
    startX.current = e.clientX;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!draggingRef.current || flying.current) return;
    const dx = e.clientX - startX.current;
    dragXRef.current = dx;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      applyDragVisual(dx, false);
    });
  };

  const finishDrag = () => {
    if (!draggingRef.current || flying.current) return;
    const threshold = 72;
    const dx = dragXRef.current;
    if (dx > threshold) {
      applyDragVisual(420, true);
      removeTop("right");
    } else if (dx < -threshold) {
      applyDragVisual(-420, true);
      removeTop("left");
    } else {
      resetDrag();
    }
  };

  const swipeManual = (dir: "left" | "right") => {
    if (!top || flying.current) return;
    applyDragVisual(dir === "right" ? 420 : -420, true);
    removeTop(dir);
  };

  if (!top) {
    return (
      <div className="gta-hud-frame rounded-sm border-2 border-neon/40 bg-gradient-to-b from-card to-[#0c0c14] p-8 text-center animate-[fadeIn_0.35s_ease-out]">
        <div className="mb-3 flex justify-center">
          <EmojiIcon size={40}>🎉</EmojiIcon>
        </div>
        <p className="text-lg font-semibold text-[#fff8e7]">Deck cleared</p>
        <p className="text-sm text-[#b8c7bc] mt-1">
          Adjust filters or reload for more KOLs.
        </p>
        <button
          type="button"
          onClick={() => setDeck(initialKols)}
          className="mt-5 min-h-11 border-2 border-neon/60 bg-neon/10 px-5 py-2 text-sm font-semibold text-neon hover:bg-neon/20 active:scale-95 transition"
        >
          Reload deck
        </button>
      </div>
    );
  }

  const showRightHint = exitFlash === "hit";
  const showLeftHint = exitFlash === "shit";
  const stars = heatStars(top.followers);

  return (
    <div className="select-none">
      <div className="relative mx-auto h-[min(480px,calc(100dvh-var(--header-h,5.75rem)-var(--dock-h,3.5rem)-var(--footer-ticker-h,0px)-9.5rem))] w-full max-w-[min(100%,360px)] sm:max-w-[380px] sm:h-[min(440px,70vh)]">
        {deck.slice(1, 3).map((k, i) => (
          <div
            key={`${k.handle}-stack-${i}`}
            className="gta-poster-frame absolute inset-0 rounded-sm bg-card"
            style={{
              transform: `translate3d(0, ${(i + 1) * 11}px, 0) scale(${1 - (i + 1) * 0.045})`,
              zIndex: 10 - i,
              opacity: 0.45 - i * 0.12,
              willChange: "transform",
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
          {/*
            Static gta-poster-frame shadow rides on the same GPU layer as
            transform — never mutate box-shadow mid-drag (PR #520).
          */}
          <div
            ref={cardLayerRef}
            className="gta-poster-frame relative flex h-full w-full flex-col overflow-hidden rounded-sm bg-card will-change-transform"
            style={{
              transform: "translate3d(0, 0, 0)",
              backfaceVisibility: "hidden",
            }}
          >
            {/* Full-bleed character poster */}
            <div className="relative min-h-0 flex-1 w-full bg-zinc-950">
              <Avatar
                key={top.handle}
                url={top.avatarUrl}
                handle={top.handle}
                className="absolute inset-0 h-full w-full object-cover"
                onReady={() => setReadyHandle(top.handle)}
              />
              <div className="absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-black via-black/75 to-transparent" />

              {!cardReady && (
                <div className="pointer-events-none absolute inset-0 z-[5] flex items-center justify-center bg-black/20">
                  <div className="h-8 w-8 rounded-full border-2 border-neon/40 border-t-neon animate-spin" />
                </div>
              )}

              {/* Wanted heat + status — top strip */}
              <div className="absolute left-3 top-3 z-[6] flex flex-col gap-1">
                <div
                  className="gta-wanted-stars"
                  aria-label={`Heat level ${stars} of 5`}
                  title={`Heat ${stars}/5`}
                >
                  {"★★★★★".slice(0, stars)}
                  <span className="text-white/25">
                    {"★★★★★".slice(stars)}
                  </span>
                </div>
                {top.status && (
                  <div
                    className={`w-fit border px-2 py-0.5 font-orbitron text-[10px] uppercase tracking-[0.14em] ${
                      top.status === "live"
                        ? "border-neon/50 bg-black/80 text-neon"
                        : top.status === "pending"
                          ? "border-amber-400/40 bg-black/80 text-amber-300"
                          : "border-white/20 bg-black/70 text-[#fff8e7]/80"
                    }`}
                  >
                    {top.status === "live" ? "LIVE" : top.status.toUpperCase()}
                  </div>
                )}
              </div>

              {/* WASTED-style stamps — opacity/transform only (composited) */}
              <div
                ref={hintRightRef}
                className="gta-stamp absolute right-3 top-8 border-neon text-2xl text-neon sm:text-[1.65rem]"
                style={{
                  opacity: showRightHint ? 1 : 0,
                  transform: showRightHint
                    ? "rotate(14deg) scale(1)"
                    : "rotate(14deg) scale(0.88)",
                  transition: "opacity 120ms ease, transform 120ms ease",
                  willChange: "opacity, transform",
                }}
              >
                HIT
              </div>
              <div
                ref={hintLeftRef}
                className="gta-stamp absolute left-3 top-8 border-[#ff2d55] text-2xl text-[#ff6b81] sm:text-[1.65rem]"
                style={{
                  opacity: showLeftHint ? 1 : 0,
                  transform: showLeftHint
                    ? "rotate(-14deg) scale(1)"
                    : "rotate(-14deg) scale(0.88)",
                  transition: "opacity 120ms ease, transform 120ms ease",
                  willChange: "opacity, transform",
                }}
              >
                SHIT
              </div>

              {/* GTA lower-third nameplate banner */}
              <div className="gta-nameplate absolute inset-x-0 bottom-0 px-3 pb-3 pt-10">
                <div className="mb-1.5 border-y-2 border-neon/70 bg-black/70 px-2 py-1">
                  <div className="truncate font-orbitron text-sm font-black uppercase tracking-[0.14em] text-[#fff8e7] sm:text-base">
                    {top.displayName || `@${top.handle}`}
                  </div>
                </div>
                <div className="flex items-end justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-sm text-neon-blue">
                      @{top.handle}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-led text-base text-neon tabular-nums tracking-tight gta-led-glow">
                      <LedNum>{fmtFollowers(top.followers)}</LedNum>
                    </div>
                    <div className="font-orbitron text-[8px] uppercase tracking-[0.16em] text-[#b8c7bc]">
                      followers
                    </div>
                  </div>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <Link
                    href={`/kols/${encodeURIComponent(top.handle)}`}
                    className="inline-flex min-h-11 items-center gap-1 border border-white/25 bg-black/60 px-3 py-1.5 text-xs font-semibold text-[#fff8e7] hover:border-neon/40"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    View card
                  </Link>
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      swipeManual("right");
                    }}
                    className="ml-auto inline-flex min-h-11 items-center gap-1 border-2 border-neon/70 bg-neon/15 px-3 py-1.5 text-xs font-bold text-neon hover:bg-neon/25 active:scale-95 transition"
                  >
                    Recommend <EmojiIcon size={12}>💚</EmojiIcon>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-2.5 mb-1 flex items-center justify-center gap-5">
        <button
          type="button"
          onClick={() => swipeManual("left")}
          className="flex h-14 w-14 items-center justify-center border-2 border-[#ff2d55]/70 bg-[#1a060c] text-[#ff6b81] shadow-[3px_3px_0_#0a0a0f] transition hover:border-[#ff2d55] active:scale-95"
          aria-label="Swipe left — SHIT"
        >
          <EmojiIcon size={26}>💀</EmojiIcon>
        </button>

        <div className="min-w-[4.5rem] text-center font-orbitron text-[10px] uppercase tracking-[0.2em] text-[#b8c7bc]">
          <span className="font-led text-[#fff8e7]">{remaining}</span> left
        </div>

        <button
          type="button"
          onClick={() => swipeManual("right")}
          className="flex h-14 w-14 items-center justify-center border-2 border-neon/70 bg-neon/15 text-neon shadow-[3px_3px_0_#0a0a0f] transition hover:border-neon active:scale-95"
          aria-label="Swipe right — HIT / recommend"
        >
          <EmojiIcon size={26}>💚</EmojiIcon>
        </button>
      </div>

      <p className="mt-1.5 pb-1 text-center text-[10px] text-[#b8c7bc]">
        Swipe or tap · right = HIT · left = SHIT
      </p>
    </div>
  );
}
