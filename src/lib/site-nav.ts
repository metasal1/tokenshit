export type NavAccent = "neon" | "amber" | "sky" | undefined;

export type NavItem = {
  href: string;
  label: string;
  primary?: boolean;
  accent?: NavAccent;
  match?: "prefix" | "exact";
  badge?: string;
  emoji?: string;
};

export const SITE_NAV: NavItem[] = [
  { href: "/play", label: "Play", primary: true, accent: "neon", match: "prefix" },
  { href: "/claim", label: "Claim", primary: true, accent: "amber", match: "prefix" },
  {
    href: "/kols",
    label: "KOLs",
    primary: true,
    accent: "neon",
    match: "prefix",
    badge: "2.5K",
  },
  { href: "/memes", label: "Memes", primary: true, match: "prefix" },
  { href: "/make", label: "Make", primary: true, accent: "neon", match: "prefix" },
  { href: "/tokens", label: "Tokens", primary: false, match: "prefix" },
  { href: "/registry", label: "Registry", primary: false, match: "prefix" },
  {
    href: "/referrals",
    label: "Refer",
    primary: true,
    match: "prefix",
  },
  { href: "/swap", label: "Buy", primary: false, match: "prefix" },
  { href: "/store", label: "Store", primary: false, match: "prefix" },
  { href: "/stats", label: "Stats", primary: false, match: "prefix" },
  { href: "/winners", label: "Winners", primary: false, match: "prefix" },
  { href: "/whales", label: "Whales", primary: false, match: "prefix" },
  { href: "/chat", label: "Chat", primary: false, match: "exact" },
  { href: "/stickers", label: "Stickers", primary: false, match: "exact" },
  { href: "/shitpaper", label: "Shitpaper", primary: false, match: "prefix" },
];

/** Mobile bottom dock — badge omitted (count lives in top ticker) */
export const MOBILE_DOCK: NavItem[] = [
  { href: "/play", label: "Play", accent: "neon" },
  { href: "/claim", label: "Claim", accent: "amber" },
  { href: "/kols", label: "KOLs", accent: "neon" },
  { href: "/referrals", label: "Refer" },
];

/** Hamburger menu sections (Play / Social / Info) */
export const MOBILE_MENU_SECTIONS: { title: string; hrefs: string[] }[] = [
  {
    title: "Play",
    hrefs: ["/play", "/claim", "/kols", "/memes", "/make", "/referrals"],
  },
  {
    title: "Social",
    hrefs: ["/chat", "/stickers", "/whales", "/winners"],
  },
  {
    title: "Info",
    hrefs: ["/tokens", "/registry", "/swap", "/store", "/stats", "/shitpaper"],
  },
];

export function navIsActive(pathname: string, item: NavItem): boolean {
  const path = pathname.split("?")[0] || "/";
  if (item.match === "exact") return path === item.href;
  if (item.href === "/") return path === "/";
  return path === item.href || path.startsWith(`${item.href}/`);
}
