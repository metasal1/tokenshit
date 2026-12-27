"use client";

import { useCallback, useSyncExternalStore } from "react";
import { isMuted as isSfxMuted, setMuted as setSfxMuted } from "@/lib/sfx";
import { setSongMuted, useSongPlayer } from "@/components/SongPlayer";

function subscribeSfx(onChange: () => void) {
  window.addEventListener("tokenshit:sfx-toggle", onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener("tokenshit:sfx-toggle", onChange);
    window.removeEventListener("storage", onChange);
  };
}

/**
 * Mute-all control for the header / hamburger menu.
 * Toggles vote SFX (`tokenshit_sfx_muted`) AND the TokenShit FM song
 * (`tokenshit_song_muted`) together so mobile users can silence the track
 * that survives navigations between /, /play, and /kols.
 */
export default function SfxMuteToggle() {
  const { muted: songMuted } = useSongPlayer();
  const sfxMuted = useSyncExternalStore(
    subscribeSfx,
    isSfxMuted,
    () => false
  );

  const allMuted = songMuted && sfxMuted;

  const onClick = useCallback(() => {
    const next = !allMuted;
    setSfxMuted(next);
    setSongMuted(next);
  }, [allMuted]);

  return (
    <button
      type="button"
      onClick={onClick}
      title={allMuted ? "Unmute all audio" : "Mute all audio"}
      aria-label={allMuted ? "Unmute all audio" : "Mute all audio"}
      className="inline-flex items-center justify-center h-8 w-8 rounded-md border border-zinc-700 text-zinc-400 hover:border-neon hover:text-neon transition-colors text-sm"
    >
      <span className="emoji" aria-hidden>
        {allMuted ? "🔇" : "🔊"}
      </span>
    </button>
  );
}
