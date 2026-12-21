import type { MetadataRoute } from "next";

/**
 * Robots + AI crawlers. Sitemap at apex.
 * Google ignores the non-standard Host directive; omit it.
 */
export default function robots(): MetadataRoute.Robots {
  const disallow = ["/admin", "/api/", "/test"];
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow,
      },
      { userAgent: "GPTBot", allow: "/", disallow },
      { userAgent: "ChatGPT-User", allow: "/", disallow },
      { userAgent: "ClaudeBot", allow: "/", disallow },
      { userAgent: "anthropic-ai", allow: "/", disallow },
      { userAgent: "PerplexityBot", allow: "/", disallow },
      { userAgent: "Google-Extended", allow: "/", disallow },
      { userAgent: "Googlebot", allow: "/", disallow },
      { userAgent: "Bingbot", allow: "/", disallow },
    ],
    sitemap: "https://tokenshit.com/sitemap.xml",
  };
}
