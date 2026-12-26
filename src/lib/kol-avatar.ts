/** Best-effort avatar URL for KOL cards (safe for client + server). */
export function kolAvatarSrc(
  avatarUrl: string | null | undefined,
  handle: string
): string {
  const h = (handle || "").replace(/^@/, "").toLowerCase();
  if (avatarUrl && /^https?:\/\//i.test(avatarUrl)) {
    return avatarUrl
      .replace("_normal.", "_400x400.")
      .replace("_bigger.", "_400x400.");
  }
  return `https://unavatar.io/twitter/${encodeURIComponent(h || "x")}`;
}
