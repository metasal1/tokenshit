"use client";

import { useCallback, useEffect, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { useWallets } from "@privy-io/react-auth/solana";
import { SHIT_SYMBOL } from "@/lib/shit-token";
import { BalanceSkeleton } from "@/components/StatLoader";

function fmt(n: number) {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  if (n >= 1)
    return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (n <= 0) return "0";
  return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

/**
 * User $TOKENSHIT balance — sits next to Referrals in nav.
 */
export default function ShitBalanceBadge({
  className = "",
}: {
  className?: string;
}) {
  const { ready, authenticated, user, login } = usePrivy();
  const { wallets } = useWallets();
  const [bal, setBal] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  const address = (() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const list = (wallets || []) as any[];
    return (
      list[0]?.address ||
      user?.wallet?.address ||
      null
    ) as string | null;
  })();

  const load = useCallback(() => {
    if (!authenticated || !address) {
      setBal(null);
      setFailed(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    fetch(`/api/wallet/shit-balance?address=${encodeURIComponent(address)}`, {
      cache: "no-store",
    })
      .then(async (r) => {
        const d: unknown = await r.json().catch(() => null);
        if (!r.ok) {
          setFailed(true);
          // Keep prior bal if any; never coerce errors to 0
          return;
        }
        const balance =
          d && typeof d === "object" && "balance" in d
            ? (d as { balance: unknown }).balance
            : null;
        if (typeof balance === "number" && Number.isFinite(balance)) {
          setBal(balance);
          setFailed(false);
        } else {
          setFailed(true);
        }
      })
      .catch(() => {
        setFailed(true);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [authenticated, address]);

  useEffect(() => {
    let alive = true;
    const run = () => {
      if (!alive) return;
      if (!authenticated || !address) return;
      load();
    };
    // Defer so we don't sync-setState inside the effect body
    const kick = window.setTimeout(() => {
      if (!alive) return;
      if (!authenticated || !address) return;
      load();
    }, 0);
    const t = setInterval(run, 45_000);
    const onFocus = () => run();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      clearTimeout(kick);
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [authenticated, address, load]);

  if (!ready) return null;

  if (!authenticated) {
    return (
      <button
        type="button"
        onClick={() => login()}
        className={`inline-flex items-center gap-1 text-xs px-2 py-1.5 min-h-9 rounded-md border border-zinc-800 text-zinc-500 hover:border-neon hover:text-neon transition-colors font-mono ${className}`}
        title="Login to see $TOKENSHIT balance"
      >
        <span className="text-neon/70">$</span>
        <span>—</span>
      </button>
    );
  }

  const showSkeleton = loading && bal == null && !failed;
  const display = bal == null ? "—" : fmt(bal);

  return (
    <button
      type="button"
      onClick={() => {
        if (failed) {
          load();
          return;
        }
        window.dispatchEvent(new CustomEvent("tokenshit:open-wallet"));
      }}
      className={`inline-flex items-center gap-1 text-xs px-2 py-1.5 min-h-9 rounded-md border border-neon/30 bg-neon/5 text-zinc-200 hover:border-neon hover:text-white transition-colors font-mono ${className}`}
      title={
        failed
          ? `Couldn't load $${SHIT_SYMBOL} — tap to retry`
          : `Your $${SHIT_SYMBOL} · open wallet`
      }
    >
      <span className="text-neon font-semibold">$</span>
      {showSkeleton ? (
        <BalanceSkeleton className="h-3.5 w-10" />
      ) : (
        <span
          className={`font-bold tabular-nums ${failed && bal == null ? "text-zinc-500" : "text-neon"}`}
        >
          {display}
        </span>
      )}
    </button>
  );
}
