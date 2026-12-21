"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";

interface Item {
  mint: string;
  symbol: string;
  name: string | null;
  logoURI: string | null;
  hasTokenPage: boolean;
  assetId: string | null;
  group: string | null;
  category: string | null;
  assetClass: string | null;
  alliumValueUsd: number | null;
  rwaValueUsd: number | null;
  marketCapUsd: number | null;
  rank: number;
}

interface Resp {
  registryTotal: number;
  total: number;
  items: Item[];
  hasMore: boolean;
  syncedAt: number | null;
  facets?: { groups: Record<string, number> };
}

const PAGE = 100;

function fmtUsd(n: number | null | undefined) {
  if (n == null || !isFinite(n)) return "—";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

export default function RegistryBrowser() {
  const [group, setGroup] = useState<string>("");
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<Resp | null>(null);
  const [groups, setGroups] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    const g = new URLSearchParams(window.location.search).get("group");
    if (g) setGroup(g);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => setPage(0), [group, dq]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const sp = new URLSearchParams({
      limit: String(PAGE),
      offset: String(page * PAGE),
    });
    if (group) sp.set("group", group);
    if (dq) sp.set("q", dq);
    if (!group && !dq && page === 0) sp.set("facets", "1");
    fetch(`/api/registry?${sp}`)
      .then((r) => r.json())
      .then((d: Resp & { error?: string }) => {
        if (cancelled) return;
        if (d.error) throw new Error(d.error);
        setData(d);
        if (d.facets?.groups) setGroups(d.facets.groups);
        setErr("");
      })
      .catch((e) => !cancelled && setErr(String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [group, dq, page]);

  const tabs = useMemo(
    () =>
      Object.entries(groups).sort((a, b) => b[1] - a[1]),
    [groups]
  );
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;

  return (
    <section>
      <div className="flex items-center gap-2 overflow-x-auto pb-2 mb-3 scrollbar-none">
        {[["", data?.registryTotal ?? 0] as [string, number], ...tabs].map(
          ([g, n]) => (
            <button
              key={g || "all"}
              type="button"
              onClick={() => setGroup(g)}
              className={`shrink-0 min-h-12 rounded-lg px-4 py-2 text-sm font-medium transition-all ${
                group === g
                  ? "bg-neon text-black"
                  : "bg-card border border-border text-zinc-400 hover:text-foreground hover:border-zinc-600"
              }`}
            >
              {g || "All"}
              {n ? (
                <span className="ml-1.5 opacity-60">{n.toLocaleString()}</span>
              ) : null}
            </button>
          )
        )}
      </div>
      <input
        className="mb-4 w-full max-w-md rounded-xl border border-border bg-zinc-950 px-3 py-3 text-base text-white outline-none focus:border-neon"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search name, ticker or mint"
        autoComplete="off"
      />
      {err && <p className="text-sm text-red-400 mb-4">{err}</p>}
      {data && (
        <p className="text-xs text-zinc-600 mb-4">
          {data.total.toLocaleString()}
          {data.total !== data.registryTotal
            ? ` of ${data.registryTotal.toLocaleString()}`
            : ""}{" "}
          assets · page {page + 1}/{pages}
          {data.syncedAt
            ? ` · synced ${new Date(data.syncedAt).toLocaleString()}`
            : ""}
        </p>
      )}
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className={`w-full text-sm ${loading ? "opacity-50" : ""}`}>
          <thead className="bg-card text-zinc-500 text-xs uppercase">
            <tr>
              <th className="px-3 py-2 text-left">#</th>
              <th className="px-3 py-2 text-left">Asset</th>
              <th className="px-3 py-2 text-left hidden md:table-cell">Group</th>
              <th className="px-3 py-2 text-left hidden sm:table-cell">Class</th>
              <th className="px-3 py-2 text-right">Value</th>
              <th className="px-3 py-2 text-right hidden md:table-cell">Mcap</th>
            </tr>
          </thead>
          <tbody>
            {(data?.items || []).map((it) => {
              const value = it.alliumValueUsd ?? it.rwaValueUsd;
              const label = (
                <span className="flex items-center gap-2 min-w-0">
                  {it.logoURI ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={it.logoURI}
                      alt=""
                      width={24}
                      height={24}
                      loading="lazy"
                      className="h-6 w-6 rounded-full shrink-0 bg-zinc-900"
                    />
                  ) : (
                    <span className="h-6 w-6 rounded-full bg-zinc-800 shrink-0" />
                  )}
                  <span className="font-semibold text-white">{it.symbol}</span>
                  <span className="truncate text-zinc-500">{it.name}</span>
                </span>
              );
              return (
                <tr key={it.mint} className="border-t border-border hover:bg-zinc-900/50">
                  <td className="px-3 py-2 text-zinc-600">{it.rank + 1}</td>
                  <td className="px-3 py-2 max-w-[18rem]">
                    {it.hasTokenPage && it.assetId ? (
                      <Link href={`/token/${encodeURIComponent(it.assetId)}`} className="hover:text-neon">
                        {label}
                      </Link>
                    ) : (
                      <a
                        href={`https://solscan.io/token/${it.mint}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {label}
                      </a>
                    )}
                  </td>
                  <td className="px-3 py-2 text-zinc-400 hidden md:table-cell">
                    {it.group || "—"}
                    {it.category ? <span className="text-zinc-600"> › {it.category}</span> : null}
                  </td>
                  <td className="px-3 py-2 text-zinc-400 hidden sm:table-cell">{it.assetClass || "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtUsd(value)}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-zinc-500 hidden md:table-cell">
                    {fmtUsd(it.marketCapUsd)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3">
        <button
          type="button"
          disabled={page === 0 || loading}
          onClick={() => setPage((p) => Math.max(0, p - 1))}
          className="min-h-12 rounded-lg border border-border px-4 text-sm disabled:opacity-30"
        >
          ← Prev
        </button>
        <p className="text-[11px] text-zinc-600 text-center">
          Taxonomy: Solana Foundation · values: Allium / RWA.xyz · mcap: CoinGecko
        </p>
        <button
          type="button"
          disabled={!data?.hasMore || loading}
          onClick={() => setPage((p) => p + 1)}
          className="min-h-12 rounded-lg border border-border px-4 text-sm disabled:opacity-30"
        >
          Next →
        </button>
      </div>
    </section>
  );
}
