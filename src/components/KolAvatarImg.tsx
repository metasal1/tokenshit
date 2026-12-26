"use client";

import { useState } from "react";
import { kolAvatarSrc } from "@/lib/kol-avatar";

/** Resilient KOL avatar — primary → unavatar → letter on void. */
export default function KolAvatarImg({
  url,
  handle,
  className,
  size = 40,
}: {
  url: string | null | undefined;
  handle: string;
  className?: string;
  size?: number;
}) {
  const primary = kolAvatarSrc(url, handle, "medium");
  const fallback = `https://unavatar.io/twitter/${encodeURIComponent(handle)}`;
  const [src, setSrc] = useState(primary);
  const [failed, setFailed] = useState(false);
  const letter = (handle || "?").slice(0, 1).toUpperCase();

  if (failed) {
    return (
      <div
        className={className}
        style={{ width: size, height: size }}
        aria-hidden
      >
        <div className="flex h-full w-full items-center justify-center rounded-full bg-gradient-to-br from-zinc-800 to-zinc-950 border border-neon/25">
          <span className="font-orbitron text-sm text-neon/50">{letter}</span>
        </div>
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      className={className}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => {
        if (src !== fallback) setSrc(fallback);
        else setFailed(true);
      }}
    />
  );
}
