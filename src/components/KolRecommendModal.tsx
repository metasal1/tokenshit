"use client";

import { useEffect, useRef, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { EmojiIcon } from "@/components/EmojiIcon";
import { kolAvatarSrc } from "@/lib/kol-avatar";
import { KOL_SCOUT_REWARD_SHIT, MIN_KOL_FOLLOWERS } from "@/lib/shit-token";

type Props = {
  open: boolean;
  onClose: () => void;
  prefillHandle?: string;
};

type LookupOk = {
  ok: true;
  handle: string;
  followers: number;
  displayName?: string | null;
  avatarUrl?: string | null;
  meetsMin: boolean;
};

const LOOKUP_CLIENT_TIMEOUT_MS = 7_000;

export default function KolRecommendModal({
  open,
  onClose,
  prefillHandle = "",
}: Props) {
  const { authenticated, user, login, getAccessToken } = usePrivy();
  const [raw, setRaw] = useState(prefillHandle.replace(/^@/, ""));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"lookup" | "submit" | null>(null);
  const [lookup, setLookup] = useState<LookupOk | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [avatarBroken, setAvatarBroken] = useState(false);

  const lookupAbortRef = useRef<AbortController | null>(null);
  const lookupGenRef = useRef(0);
  const submitAbortRef = useRef<AbortController | null>(null);

  const twitter =
    user?.twitter?.username?.replace(/^@/, "").toLowerCase() || null;

  function abortLookup() {
    lookupAbortRef.current?.abort();
    lookupAbortRef.current = null;
  }

  async function runLookup(h: string) {
    if (!h) return;
    abortLookup();
    const gen = ++lookupGenRef.current;
    const ctrl = new AbortController();
    lookupAbortRef.current = ctrl;

    setErr(null);
    setMsg(null);
    setLookup(null);
    setAvatarBroken(false);
    setBusy("lookup");

    const timer = window.setTimeout(() => ctrl.abort(), LOOKUP_CLIENT_TIMEOUT_MS);
    try {
      const res = await fetch(
        `/api/kols/nominate?handle=${encodeURIComponent(h)}`,
        { cache: "no-store", signal: ctrl.signal }
      );
      if (gen !== lookupGenRef.current) return;
      const j = (await res.json().catch(() => ({}))) as LookupOk & {
        error?: string;
        ok?: boolean;
      };
      if (gen !== lookupGenRef.current) return;
      if (res.ok && j.ok) {
        setLookup(j as LookupOk);
        if (!j.meetsMin) {
          setErr(
            `@${j.handle} has ${j.followers.toLocaleString()} followers — needs ${MIN_KOL_FOLLOWERS.toLocaleString()}+`
          );
        }
      } else {
        setErr(j.error || "Lookup failed — try again");
      }
    } catch (e: unknown) {
      if (gen !== lookupGenRef.current) return;
      if (ctrl.signal.aborted || (e instanceof Error && e.name === "AbortError")) {
        setErr("X lookup timed out. Check the handle and try again.");
      } else {
        setErr(e instanceof Error ? e.message : "Lookup failed — try again");
      }
    } finally {
      window.clearTimeout(timer);
      if (lookupAbortRef.current === ctrl) lookupAbortRef.current = null;
      if (gen === lookupGenRef.current) setBusy(null);
    }
  }

  useEffect(() => {
    if (!open) {
      abortLookup();
      lookupGenRef.current += 1;
      setBusy(null);
      return;
    }
    const clean = prefillHandle.replace(/^@/, "").trim();
    setRaw(clean);
    setNote("");
    setErr(null);
    setMsg(null);
    setLookup(null);
    setAvatarBroken(false);
    setBusy(null);
    if (clean) {
      const t = window.setTimeout(() => {
        void runLookup(clean);
      }, 60);
      return () => {
        window.clearTimeout(t);
        abortLookup();
        lookupGenRef.current += 1;
      };
    }
    return () => {
      abortLookup();
      lookupGenRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional open/prefill gate
  }, [open, prefillHandle]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      abortLookup();
      submitAbortRef.current?.abort();
    };
  }, []);

  if (!open) return null;

  async function doLookup() {
    setErr(null);
    setMsg(null);
    const h = raw.trim();
    if (!h) {
      setErr("Paste an X handle");
      return;
    }
    const already =
      lookup?.ok &&
      String(lookup.handle || "").toLowerCase() ===
        h.replace(/^@/, "").toLowerCase();
    if (already && lookup.handle) {
      window.open(
        `https://x.com/${lookup.handle}`,
        "_blank",
        "noopener,noreferrer"
      );
      return;
    }
    await runLookup(h);
  }

  async function doSubmit() {
    setErr(null);
    setMsg(null);
    if (!authenticated || !twitter) {
      setErr("Sign in with X first");
      return;
    }
    if (!lookup?.meetsMin) return;

    submitAbortRef.current?.abort();
    const ctrl = new AbortController();
    submitAbortRef.current = ctrl;
    const timer = window.setTimeout(() => ctrl.abort(), 15_000);

    setBusy("submit");
    try {
      const token = await getAccessToken().catch(() => null);
      if (!token) {
        setErr("Session expired — sign in with X again");
        return;
      }
      const res = await fetch("/api/kols/nominate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "x-privy-token": token,
        },
        body: JSON.stringify({
          handle: lookup.handle,
          note: note.trim() || undefined,
          byX: twitter,
          source: "kols-page",
          accessToken: token,
        }),
        signal: ctrl.signal,
      });
      const j = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (!res.ok) {
        setErr(j.error || "Submit failed");
        return;
      }
      setMsg(j.message || `@${lookup.handle} nominated — thanks!`);
      window.setTimeout(() => {
        onClose();
        setRaw("");
        setNote("");
        setLookup(null);
        setMsg(null);
      }, 900);
    } catch (e: unknown) {
      if (ctrl.signal.aborted || (e instanceof Error && e.name === "AbortError")) {
        setErr("Submit timed out — try again");
      } else {
        setErr(e instanceof Error ? e.message : "Submit failed");
      }
    } finally {
      window.clearTimeout(timer);
      if (submitAbortRef.current === ctrl) submitAbortRef.current = null;
      setBusy(null);
    }
  }

  const avatar =
    lookup && !avatarBroken
      ? kolAvatarSrc(lookup.avatarUrl, lookup.handle)
      : null;

  return (
    <div
      className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Nominate a KOL"
    >
      <div
        className="w-full max-w-md rounded-t-3xl sm:rounded-3xl border border-neon/35 bg-card p-5 sm:p-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[0_-8px_40px_rgba(57,255,20,0.08)] animate-[fadeIn_0.25s_ease-out]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-zinc-700 sm:hidden" />
        <div className="flex items-center justify-between mb-3">
          <div>
            <p className="font-orbitron text-[10px] uppercase tracking-[0.2em] text-neon">
              Recommend
            </p>
            <h3 className="text-xl font-semibold text-white">Nominate a KOL</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-full text-xl leading-none text-zinc-400 hover:bg-white/5 hover:text-white"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <p className="text-xs text-zinc-400 mb-4 leading-snug">
          Need {MIN_KOL_FOLLOWERS.toLocaleString()}+ followers. Earn{" "}
          {KOL_SCOUT_REWARD_SHIT.toLocaleString()} $TOKENSHIT when accepted.
        </p>

        <div className="space-y-3">
          <input
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            placeholder="@handle or x.com/…"
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              setLookup(null);
              setErr(null);
              setMsg(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void doLookup();
              }
            }}
            className="w-full min-h-11 rounded-xl border border-border bg-background px-3 py-2.5 text-sm"
          />

          <button
            type="button"
            onClick={() => void doLookup()}
            disabled={busy !== null || !raw.trim()}
            className="w-full min-h-11 rounded-xl border border-zinc-600 py-2.5 text-sm font-semibold disabled:opacity-50 active:scale-[0.99]"
          >
            {busy === "lookup" ? (
              <span className="inline-flex items-center gap-2">
                <EmojiIcon size={14} className="animate-spin">
                  💫
                </EmojiIcon>
                Looking up…
              </span>
            ) : (
              "Lookup on X"
            )}
          </button>

          {busy === "lookup" && (
            <p className="text-[11px] text-zinc-500 text-center">
              Checking X profile… this usually takes a few seconds.
            </p>
          )}

          {lookup && (
            <div
              className={`flex gap-3 rounded-xl border p-3 ${
                lookup.meetsMin
                  ? "border-neon/40 bg-neon/5"
                  : "border-amber-800/50 bg-amber-950/30"
              }`}
            >
              {avatar && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={avatar}
                  className="h-12 w-12 rounded-full object-cover bg-zinc-900"
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarBroken(true)}
                />
              )}
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-semibold truncate text-white">
                  {lookup.displayName || `@${lookup.handle}`}
                </div>
                <div className="text-xs text-zinc-400 font-mono">
                  @{lookup.handle} · {lookup.followers.toLocaleString()}{" "}
                  followers
                </div>
                <a
                  href={`https://x.com/${lookup.handle}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] text-neon-blue hover:underline"
                >
                  Open on X
                </a>
              </div>
              <div
                className={
                  lookup.meetsMin
                    ? "text-neon text-xs font-bold"
                    : "text-amber-400 text-xs font-bold"
                }
              >
                {lookup.meetsMin ? "OK" : "LOW"}
              </div>
            </div>
          )}

          {lookup?.meetsMin && (
            <>
              <input
                type="text"
                placeholder="Why this KOL? (optional)"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="w-full min-h-11 rounded-xl border border-border bg-background px-3 py-2 text-sm"
                maxLength={200}
              />

              {!authenticated || !twitter ? (
                <button
                  type="button"
                  onClick={() => login()}
                  className="min-h-12 w-full rounded-xl bg-neon py-3 text-sm font-bold text-black active:scale-[0.99]"
                >
                  Sign in with X to submit
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void doSubmit()}
                  disabled={busy !== null}
                  className="min-h-12 w-full rounded-xl bg-neon py-3 text-sm font-bold text-black disabled:opacity-50 active:scale-[0.99] shadow-[0_0_24px_rgba(57,255,20,0.2)]"
                >
                  {busy === "submit" ? (
                    <span className="inline-flex items-center gap-2">
                      <EmojiIcon size={14} className="animate-spin">
                        💫
                      </EmojiIcon>
                      Submitting…
                    </span>
                  ) : (
                    `Submit @${lookup.handle} · earn ${KOL_SCOUT_REWARD_SHIT.toLocaleString()}`
                  )}
                </button>
              )}
            </>
          )}

          {err && (
            <div className="space-y-2">
              <p className="text-xs text-amber-400 leading-snug">{err}</p>
              {raw.trim() && busy === null && (
                <button
                  type="button"
                  onClick={() => void runLookup(raw.trim())}
                  className="text-[11px] font-semibold text-neon hover:underline"
                >
                  Retry lookup
                </button>
              )}
            </div>
          )}
          {msg && <p className="text-xs text-neon leading-snug">{msg}</p>}
        </div>

        <p className="mt-4 text-[10px] text-center text-zinc-500">
          X required · 5 noms / day · paid only on accept
        </p>
      </div>
    </div>
  );
}
