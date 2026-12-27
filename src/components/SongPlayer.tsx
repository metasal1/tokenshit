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
const PAUSE_KEY = "tokenshit_song_paused";
const VOL_KEY = "tokenshit_song_volume";
const PREFS_EVENT = "tokenshit:song-prefs";

const UNLOCK_EVENTS = ["pointerdown", "touchstart", "keydown"] as const;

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

function readPaused(): boolean {
  try {
    return localStorage.getItem(PAUSE_KEY) === "1";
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

function writePaused(next: boolean) {
  try {
    localStorage.setItem(PAUSE_KEY, next ? "1" : "0");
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

function userOptedOutOfAutoplay(): boolean {
  return readPaused() || readMuted();
}

export function SongPlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const removeUnlockRef = useRef<(() => void) | null>(null);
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

    let unlockAttached = false;

    const removeUnlock = () => {
      if (!unlockAttached) return;
      unlockAttached = false;
      for (const evt of UNLOCK_EVENTS) {
        window.removeEventListener(evt, onUnlock, true);
      }
      removeUnlockRef.current = null;
    };
    removeUnlockRef.current = removeUnlock;

    const onPlay = () => {
      setPlaying(true);
      removeUnlock();
    };
    const onPause = () => setPlaying(false);
    const onEnded = () => setPlaying(false);

    const tryPlay = () => {
      const p = el.play();
      if (p && typeof p.catch === "function") {
        return p.catch(() => {
          setPlaying(false);
        });
      }
      return Promise.resolve();
    };

    const onUnlock = (e: Event) => {
      // Player controls own this gesture (play / pause / mute) — don't steal it.
      if (e.target instanceof Element && e.target.closest("[data-song-player]")) {
        return;
      }
      if (userOptedOutOfAutoplay()) {
        removeUnlock();
        return;
      }
      removeUnlock();
      void tryPlay();
    };

    const attachUnlock = () => {
      if (unlockAttached || userOptedOutOfAutoplay()) return;
      unlockAttached = true;
      for (const evt of UNLOCK_EVENTS) {
        window.addEventListener(evt, onUnlock, { capture: true });
      }
      removeUnlockRef.current = removeUnlock;
    };

    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onEnded);

    // Autoplay on mount unless the user previously paused or muted.
    if (!userOptedOutOfAutoplay()) {
      const p = el.play();
      if (p && typeof p.then === "function") {
        void p.then(
          () => {
            // play event will sync UI + clear any unlock listeners
          },
          () => {
            // Browser blocked unmuted autoplay (e.g. NotAllowedError).
            setPlaying(false);
            attachUnlock();
          }
        );
      }
    }

    return () => {
      removeUnlock();
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onEnded);
    };
  }, []);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      writePaused(false);
      const p = el.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => setPlaying(false));
      }
    } else {
      writePaused(true);
      removeUnlockRef.current?.();
      el.pause();
    }
  }, []);

  const toggleMute = useCallback(() => {
    const next = !readMuted();
    writeMuted(next);
    if (next) {
      // Explicit mute: stop waiting to auto-start on first interaction.
      removeUnlockRef.current?.();
    }
  }, []);

  // Keep unlock listeners in sync when mute-all (or other shells) write MUTE_KEY.
  useEffect(() => {
    if (muted) removeUnlockRef.current?.();
  }, [muted]);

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

export function useSongPlayer(): SongPlayerCtx {
  const ctx = useContext(Ctx);
  if (!ctx) {
    throw new Error("SongPlayerControl must be used within SongPlayerProvider");
  }
  return ctx;
}

/** Persist song mute without needing the React control tree (e.g. mute-all). */
export function setSongMuted(next: boolean) {
  writeMuted(next);
}

export function isSongMuted(): boolean {
  return readMuted();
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

  // Mobile top bar: TOKENSHIT FM pill with play/pause + explicit song mute.
  if (compact) {
    return (
      <div
        data-song-player
        className={`inline-flex h-8 max-w-[9.5rem] items-center gap-0.5 rounded-full border border-zinc-700/80 bg-zinc-950/90 pl-1.5 pr-0.5 shadow-[0_0_0_1px_rgba(57,255,20,0.08)] backdrop-blur-md ${
          playing
            ? "border-neon/40 text-neon shadow-[0_0_12px_rgba(57,255,20,0.18)]"
            : "text-neon"
        }`}
        role="group"
        aria-label="TokenShit FM"
      >
        <EqBars active={playing && !muted} />
        <button
          type="button"
          onClick={togglePlay}
          aria-label={playing ? "Pause TokenShit FM" : "Play TokenShit FM"}
          title={playing ? "Pause TOKENSHIT FM" : "Play TOKENSHIT FM"}
          className="inline-flex h-7 items-center gap-0.5 rounded-full px-1 text-neon active:scale-95 transition-transform focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neon"
        >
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
        <button
          type="button"
          onClick={toggleMute}
          aria-label={muted ? "Unmute TokenShit FM" : "Mute TokenShit FM"}
          title={muted ? "Unmute song" : "Mute song"}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zinc-400 hover:text-amber-300 hover:bg-amber-500/10 active:scale-95 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-amber-400"
        >
          {muted ? (
            <svg
              width="12"
              height="12"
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
              width="12"
              height="12"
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

  return (
    <div
      data-song-player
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
