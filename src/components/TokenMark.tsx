"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { logoCandidates } from "@/lib/token-logos";

export function TokenMark({
  logo,
  symbol,
  mint,
  assetId,
  size = 28,
  href,
}: {
  logo?: string | null;
  symbol?: string | null;
  mint?: string | null;
  assetId?: string | null;
  size?: number;
  href?: string | null;
}) {
  const letter = (symbol || "?").replace(/^\$/, "").slice(0, 1).toUpperCase();
  const candidates = useMemo(
    () => logoCandidates({ logo, symbol, mint, assetId }),
    [logo, symbol, mint, assetId]
  );
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    setIdx(0);
  }, [logo, symbol, mint, assetId]);
  const src = candidates[idx] || "";
  const dim = `${size}px`;

  const mark = src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={symbol || ""}
      width={size}
      height={size}
      className="shrink-0 rounded-full bg-zinc-900 object-cover ring-1 ring-white/10"
      style={{ width: dim, height: dim }}
      onError={() => setIdx((i) => i + 1)}
    />
  ) : (
    <div
      className="flex shrink-0 items-center justify-center rounded-full bg-zinc-800 font-orbitron font-bold text-neon ring-1 ring-white/10"
      style={{ width: dim, height: dim, fontSize: Math.max(11, size * 0.38) }}
      aria-hidden
    >
      {letter}
    </div>
  );

  const to =
    href === null
      ? ""
      : href || (assetId ? `/token/${encodeURIComponent(assetId)}` : "");
  if (!to) return mark;
  return (
    <Link
      href={to}
      className="shrink-0 rounded-full hover:ring-2 hover:ring-neon/60"
      aria-label={symbol || "token"}
    >
      {mark}
    </Link>
  );
}
