import type { Metadata } from "next";
import { pageMeta } from "@/lib/seo";
import RegistryBrowser from "@/components/RegistryBrowser";

export const metadata: Metadata = pageMeta({
  title: "Registry",
  description:
    "The full Solana Foundation asset registry via Tokens.xyz — every classified Solana asset: RWAs, stablecoins, stocks, treasuries and crypto natives.",
  path: "/registry",
  og: "default",
});

export default function RegistryPage() {
  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-8 sm:px-6 pb-20">
      <header className="mb-6">
        <p className="font-orbitron text-[10px] uppercase tracking-[0.2em] text-neon">
          Solana Foundation · Tokens.xyz
        </p>
        <h1 className="mt-2 font-monoton text-3xl sm:text-4xl leading-none">
          <span className="neon-text">REGISTRY</span>
        </h1>
        <p className="mt-3 text-sm text-zinc-400 max-w-xl">
          Every classified Solana asset — RWAs, stablecoins, tokenized stocks,
          treasuries and crypto natives. Same dataset as{" "}
          <a
            href="https://tokens.xyz/registry"
            target="_blank"
            rel="noopener noreferrer"
            className="text-neon hover:underline"
          >
            tokens.xyz/registry
          </a>
          .
        </p>
      </header>
      <RegistryBrowser />
    </div>
  );
}
