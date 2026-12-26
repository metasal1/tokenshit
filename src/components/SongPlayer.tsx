"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import styles from "./SongPlayer.module.css";

const AUDIO_SRC = "/audio/tokenshit.mp3";
const MUTE_KEY = "tokenshit_song_muted";
const VOL_KEY = "tokenshit_song_volume";
const PREFS_EVENT = "tokenshit:song-prefs";

type SongPlayerCtx = {
  playing: boolean;
  muted: boolean;
  volume: number;
  togglePlay: () => void;
  toggleMute: () => void;
  setVolume: (v: number) => void;
};

const Ctx = createContext<SongPlayerCtx | null>(null);

function readMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

function readVolume(): number {
  try {
    const raw = localStorage.getItem(VOL_KEY);
    if (raw == null) return 0.7;
    const n = Number(raw);
    if (!Number.isFinite(n)) return 0.7;
    return Math.min(1, Math.max(0, n));
  } catch {
    return 0.7;
  }
}

function writeMuted(next: boolean) {
  try {
    localStorage.setItem(MUTE_KEY, next ? "1" : "0");
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(PREFS_EVENT));
}

function writeVolume(next: number) {
  try {
    localStorage.setItem(VOL_KEY, String(next));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(PREFS_EVENT));
}

function subscribePrefs(onChange: () => void) {
  window.addEventListener(PREFS_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(PREFS_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function SongPlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const muted = useSyncExternalStore(subscribePrefs, readMuted, () => false);
  const volume = useSyncExternalStore(subscribePrefs, readVolume, () => 0.7);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.loop = true;
    el.preload = "metadata";
    el.muted = muted;
    el.volume = volume;
  }, [muted, volume]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => setPlaying(false);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onEnded);
    return () => {
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onEnded);
    };
  }, []);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      const p = el.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => setPlaying(false));
      }
    } else {
      el.pause();
    }
  }, []);

  const toggleMute = useCallback(() => {
    writeMuted(!readMuted());
  }, []);

  const setVolume = useCallback((v: number) => {
    const next = Math.min(1, Math.max(0, v));
    writeVolume(next);
    if (next > 0 && readMuted()) {
      writeMuted(false);
    }
  }, []);

  const value = useMemo(
    () => ({ playing, muted, volume, togglePlay, toggleMute, setVolume }),
    [playing, muted, volume, togglePlay, toggleMute, setVolume]
  );

  return (
    <Ctx.Provider value={value}>
      {/* Persistent audio lives in the root shell — survives client navigations */}
      <audio
        ref={audioRef}
        src={AUDIO_SRC}
        loop
        preload="metadata"
        playsInline
        aria-hidden
      />
      {children}
    </Ctx.Provider>
  );
}

function useSongPlayer(): SongPlayerCtx {
  const ctx = useContext(Ctx);
  if (!ctx) {
    throw new Error("SongPlayerControl must be used within SongPlayerProvider");
  }
  return ctx;
}

function EqBars({ active }: { active: boolean }) {
  return (
    <span
      className={`${styles.eq}${active ? ` ${styles.eqPlaying}` : ""}`}
      aria-hidden
    >
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

/** Compact on-brand play/pause + mute control for the header bar. */
export function SongPlayerControl({
  compact = false,
}: {
  compact?: boolean;
}) {
  const { playing, muted, togglePlay, toggleMute } = useSongPlayer();

  // Mobile top bar: single TOKENSHIT FM radio pill (SFX mute lives in hamburger).
  if (compact) {
    return (
      <button
        type="button"
        onClick={togglePlay}
        aria-label={playing ? "Pause TokenShit FM" : "Play TokenShit FM"}
        title={playing ? "Pause TOKENSHIT FM" : "Play TOKENSHIT FM"}
        className={`inline-flex h-8 max-w-[7.5rem] items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-950/90 pl-1.5 pr-2 shadow-[0_0_0_1px_rgba(57,255,20,0.08)] backdrop-blur-md active:scale-95 transition-transform focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neon ${
          playing ? "border-neon/40 text-neon shadow-[0_0_12px_rgba(57,255,20,0.18)]" : "text-neon"
        }`}
      >
        <EqBars active={playing && !muted} />
        {playing ? (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden className="shrink-0">
            <rect x="5" y="4" width="5" height="16" rx="1" />
            <rect x="14" y="4" width="5" height="16" rx="1" />
          </svg>
        ) : (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden className="shrink-0">
            <path d="M7 4.5v15l13-7.5L7 4.5z" />
          </svg>
        )}
        {playing ? (
          <span className="truncate font-orbitron text-[8px] uppercase tracking-[0.12em] text-amber-300/90">
            FM
          </span>
        ) : null}
      </button>
    );
  }

  return (
    <div
      className={`inline-flex h-8 items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-950/90 pl-2 pr-1 shadow-[0_0_0_1px_rgba(57,255,20,0.08)] backdrop-blur-md ${
        playing ? "border-neon/40 shadow-[0_0_12px_rgba(57,255,20,0.18)]" : ""
      }`}
      role="group"
      aria-label="TokenShit song player"
    >
      <EqBars active={playing && !muted} />
      <span className="font-orbitron text-[9px] uppercase tracking-[0.14em] text-amber-300/90 select-none pr-0.5">
        TOKENSHIT
      </span>
      <button
        type="button"
        onClick={togglePlay}
        aria-label={playing ? "Pause TokenShit song" : "Play TokenShit song"}
        title={playing ? "Pause song" : "Play song"}
        className="inline-flex h-7 w-7 items-center justify-center rounded-full text-neon hover:bg-neon/10 active:scale-95 transition-transform focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neon"
      >
        {playing ? (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <rect x="5" y="4" width="5" height="16" rx="1" />
            <rect x="14" y="4" width="5" height="16" rx="1" />
          </svg>
        ) : (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <path d="M7 4.5v15l13-7.5L7 4.5z" />
          </svg>
        )}
      </button>
      <button
        type="button"
        onClick={toggleMute}
        aria-label={muted ? "Unmute TokenShit song" : "Mute TokenShit song"}
        title={muted ? "Unmute song" : "Mute song"}
        className="inline-flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 hover:text-amber-300 hover:bg-amber-500/10 active:scale-95 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-amber-400"
      >
        {muted ? (
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden
          >
            <path d="M11 5L6 9H3v6h3l5 4V5z" />
            <path d="M22 9l-6 6M16 9l6 6" />
          </svg>
        ) : (
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden
          >
            <path d="M11 5L6 9H3v6h3l5 4V5z" />
            <path d="M15.5 8.5a4.5 4.5 0 0 1 0 7" />
            <path d="M18.5 5.5a8 8 0 0 1 0 13" />
          </svg>
        )}
      </button>
    </div>
  );
}
