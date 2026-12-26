"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * Flat neon beta ticker under the header (no diagonal tilt).
 * Mobile: quiet strip + dismissible (localStorage).
 */
const MSG =
  "this app is currently in beta — shit will break — report it bugs@tokenshit.com";
const STORE = "tokenshit_beta_banner_v1";

function readDismissed(): boolean {
  try {
    return localStorage.getItem(STORE) === "0";
  } catch {
    return false;
  }
}

function subscribeDismissed(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener("tokenshit:beta-banner", onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener("tokenshit:beta-banner", onChange);
  };
}

export default function BetaScrollBanner() {
  const dismissed = useSyncExternalStore(
    subscribeDismissed,
    readDismissed,
    () => false
  );
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  if (mounted && dismissed) return null;

  const unit = (
    <span className="beta-banner-unit inline-flex items-center gap-4 px-4 shrink-0">
      <span aria-hidden className="text-black/45 md:text-black/45">
        ◆
      </span>
      <span>
        this app is currently in beta — shit will break — report it{" "}
        <a
          href="mailto:bugs@tokenshit.com"
          className="underline font-bold decoration-2 underline-offset-2 hover:opacity-80 pointer-events-auto"
          onClick={(e) => e.stopPropagation()}
        >
          bugs@tokenshit.com
        </a>
      </span>
      <span aria-hidden>◆</span>
    </span>
  );

  function dismiss() {
    try {
      localStorage.setItem(STORE, "0");
    } catch {
      /* */
    }
    window.dispatchEvent(new Event("tokenshit:beta-banner"));
    window.dispatchEvent(new Event("tokenshit:chrome-resize"));
  }

  return (
    <div
      className="beta-banner-root relative"
      role="status"
      aria-label={MSG}
      suppressHydrationWarning
    >
      <div className="beta-banner-strip flex items-center">
        <div className="beta-banner-track min-w-0 flex-1">
          {Array.from({ length: 8 }).map((_, i) => (
            <span key={i} className="inline-flex shrink-0">
              {unit}
            </span>
          ))}
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="md:hidden relative z-10 flex h-11 w-11 shrink-0 items-center justify-center text-neon pointer-events-auto"
          aria-label="Dismiss beta notice"
        >
          ×
        </button>
      </div>
    </div>
  );
}
