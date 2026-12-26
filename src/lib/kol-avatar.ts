/** Best-effort avatar URL for KOL cards (safe for client + server). */
export function kolAvatarSrc(
  avatarUrl: string | null | undefined,
  handle: string,
  /** Prefer medium for list thumbs; large for swipe posters */
  size: "medium" | "large" = "large"
): string {
  const h = (handle || "").replace(/^@/, "").toLowerCase();
  if (avatarUrl && /^https?:\/\//i.test(avatarUrl)) {
    const want = size === "medium" ? "_bigger." : "_400x400.";
    return avatarUrl
      .replace(/_normal\./, want)
      .replace(/_bigger\./, want)
      .replace(/_mini\./, want)
      .replace(/_400x400\./, want);
  }
  return `https://unavatar.io/twitter/${encodeURIComponent(h || "x")}`;
}
