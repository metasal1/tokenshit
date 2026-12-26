import type { NextConfig } from "next";
import path from "path";

const skipPrivy = process.env.NEXT_PUBLIC_SKIP_PRIVY === "1";

const securityHeaders = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=15552000; includeSubDomains; preload",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(), payment=(self), usb=(), clipboard-read=(self), clipboard-write=(self)",
  },
  {
    key: "Cross-Origin-Opener-Policy",
    value: "same-origin-allow-popups",
  },
  { key: "X-Powered-By", value: "" },
];

const nextConfig: NextConfig = {
  output: 'standalone',
  allowedDevOrigins: [
    "tokenshit.metasal.xyz",
    "*.trycloudflare.com",
    "*.vercel.app",
  ],
  poweredByHeader: false,
  eslint: {
    ignoreDuringBuilds: true,
  },
  ...(skipPrivy
    ? {
        webpack: (config: { resolve: { alias: Record<string, string> } }) => {
          config.resolve.alias = {
            ...config.resolve.alias,
            "@privy-io/react-auth/solana": path.resolve(
              __dirname,
              "src/mocks/privy-solana.tsx"
            ),
            "@privy-io/react-auth": path.resolve(
              __dirname,
              "src/mocks/privy-auth.tsx"
            ),
          };
          return config;
        },
      }
    : {}),
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        source: "/sitemap.xml",
        headers: [
          { key: "Cache-Control", value: "public, max-age=3600" },
        ],
      },
      {
        source: "/robots.txt",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/registry",
        destination: "/tokens",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
