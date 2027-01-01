import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  BALANCE_FRESH_MS,
  BALANCE_STALE_MS,
  CIRCUIT_COOLDOWN_MS,
  SolanaRpcError,
  broadcastRawTransaction,
  dedupeRpcUrls,
  getReadRpcUrls,
  getSolBalance,
  getTokenUiBalance,
  getWriteRpcUrls,
  isCircuitOpen,
  listRpcProviderHosts,
  parseRpcFallbackUrls,
  resetSolanaRpcStateForTests,
  rotateUrlList,
  rpcHostLabel,
  solanaRpc,
  sumTokenAccountUi,
  tripCircuit,
} from "./solana-rpc.ts";

describe("rpcHostLabel", () => {
  it("returns host only and strips query keys", () => {
    assert.equal(
      rpcHostLabel("https://mainnet.helius-rpc.com/?api-key=SECRET"),
      "mainnet.helius-rpc.com"
    );
    assert.equal(
      rpcHostLabel("https://api.mainnet-beta.solana.com"),
      "api.mainnet-beta.solana.com"
    );
  });
});

describe("parseRpcFallbackUrls + dedupe", () => {
  it("parses comma and newline lists", () => {
    assert.deepEqual(
      parseRpcFallbackUrls(
        "https://a.example,\nhttps://b.example\nhttps://c.example"
      ),
      ["https://a.example", "https://b.example", "https://c.example"]
    );
  });

  it("dedupes by host preferring first", () => {
    const urls = dedupeRpcUrls([
      "https://viviyan.example/?api-key=A",
      "https://viviyan.example/",
      "https://other.example",
    ]);
    assert.equal(urls.length, 2);
    assert.ok(urls[0]!.includes("api-key=A"));
  });
});

describe("getReadRpcUrls", () => {
  afterEach(() => {
    delete process.env.RPC_FALLBACK_URLS;
  });

  it("includes viviyan, both PublicNode hosts, and public mainnet", () => {
    const urls = getReadRpcUrls("getBalance");
    const hosts = urls.map(rpcHostLabel);
    assert.ok(hosts.includes("viviyan-bkj12u-fast-mainnet.helius-rpc.com"));
    assert.ok(hosts.includes("cassandra-bq5oqs-fast-mainnet.helius-rpc.com"));
    assert.ok(hosts.includes("api.mainnet-beta.solana.com"));
    assert.ok(hosts.some((h) => /publicnode/i.test(h)));
    assert.equal(hosts[hosts.length - 1], "api.mainnet-beta.solana.com");
  });

  it("skips PublicNode for token accounts", () => {
    const tokenUrls = getReadRpcUrls("getTokenAccountsByOwner");
    assert.ok(!tokenUrls.some((u) => /publicnode/i.test(u)));
  });

  it("merges RPC_FALLBACK_URLS before hardcodes", () => {
    process.env.RPC_FALLBACK_URLS = "https://extra-rpc.example/solana";
    const hosts = listRpcProviderHosts("getBalance");
    assert.ok(hosts.includes("extra-rpc.example"));
  });
});

describe("circuit breaker + rotate", () => {
  afterEach(() => {
    resetSolanaRpcStateForTests();
  });

  it("trips and opens for cooldown", () => {
    const url = "https://blocked.example";
    const t0 = 1_000_000;
    tripCircuit(url, CIRCUIT_COOLDOWN_MS, t0);
    assert.equal(isCircuitOpen(url, t0 + 1), true);
    assert.equal(isCircuitOpen(url, t0 + CIRCUIT_COOLDOWN_MS + 1), false);
  });

  it("rotateUrlList cycles start", () => {
    const urls = ["a", "b", "c"];
    assert.deepEqual(rotateUrlList(urls, 0), ["a", "b", "c"]);
    assert.deepEqual(rotateUrlList(urls, 1), ["b", "c", "a"]);
    assert.deepEqual(rotateUrlList(urls, 2), ["c", "a", "b"]);
  });
});

describe("sumTokenAccountUi", () => {
  it("sums matching mint accounts", () => {
    const mint = "Mint111111111111111111111111111111111111111";
    const rows = [
      {
        account: {
          data: {
            parsed: {
              info: {
                mint,
                tokenAmount: { amount: "1000000", decimals: 6, uiAmount: 1 },
              },
            },
          },
        },
      },
      {
        account: {
          data: {
            parsed: {
              info: {
                mint: "Other",
                tokenAmount: { amount: "999", decimals: 6, uiAmount: 0.000999 },
              },
            },
          },
        },
      },
    ];
    const summed = sumTokenAccountUi(rows, 6, mint);
    assert.equal(summed.raw, "1000000");
    assert.equal(summed.ui, 1);
  });
});

describe("solanaRpc failover + hedge", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    mock.restoreAll();
    resetSolanaRpcStateForTests();
  });

  it("falls back past HTTP 429 non-JSON then succeeds", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("max usage reached", { status: 429 });
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: 42 } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const result = await solanaRpc<{ value: number }>(
      "getBalance",
      ["Addr"],
      {
        urls: [
          "https://primary.example/rpc?api-key=SECRET",
          "https://secondary.example",
        ],
        timeoutMs: 2000,
        noRotate: true,
        noHedge: true,
      }
    );
    assert.equal(result.value, 42);
    assert.equal(calls, 2);
    assert.equal(isCircuitOpen("https://primary.example/rpc?api-key=SECRET"), true);
  });

  it("hedges in parallel after sequential failure", async () => {
    const callsByHost = new Map<string, number>();
    globalThis.fetch = (async (_input: RequestInfo | URL) => {
      const host = rpcHostLabel(String(_input));
      const n = (callsByHost.get(host) || 0) + 1;
      callsByHost.set(host, n);
      // Sequential pass: all fail. Hedge pass: c succeeds.
      if (host === "c.example" && n >= 2) {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
          { status: 200 }
        );
      }
      return new Response("blocked", { status: 403 });
    }) as typeof fetch;

    const result = await solanaRpc<{ ok: boolean }>("getHealth", [], {
      urls: [
        "https://a.example",
        "https://b.example",
        "https://c.example",
      ],
      timeoutMs: 500,
      hedgeBudgetMs: 2000,
      noRotate: true,
      noCircuit: true,
    });
    assert.equal(result.ok, true);
    assert.ok((callsByHost.get("c.example") || 0) >= 2);
  });

  it("throws SolanaRpcError when all providers fail", async () => {
    globalThis.fetch = (async () =>
      new Response("max usage reached", { status: 429 })) as typeof fetch;

    await assert.rejects(
      () =>
        solanaRpc("getBalance", ["x"], {
          urls: ["https://dead.example"],
          timeoutMs: 1000,
          noHedge: true,
          noRotate: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof SolanaRpcError);
        assert.equal(err.code, "rpc_unavailable");
        assert.ok(!String(err.message).includes("api-key="));
        return true;
      }
    );
  });
});

describe("balance cache fresh/stale", () => {
  const originalFetch = globalThis.fetch;
  const mint = "TokenMint1111111111111111111111111111111111";
  const owner = "Owner1111111111111111111111111111111111111";

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resetSolanaRpcStateForTests();
  });

  function tokenAccountsResponse(amount: string) {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          value: [
            {
              account: {
                data: {
                  parsed: {
                    info: {
                      mint,
                      tokenAmount: {
                        amount,
                        decimals: 6,
                        uiAmount: Number(amount) / 1e6,
                      },
                    },
                  },
                },
              },
            },
          ],
        },
      }),
      { status: 200 }
    );
  }

  it("serves fresh cache within 30s without refetch", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return tokenAccountsResponse("1000000");
    }) as typeof fetch;

    const a = await getTokenUiBalance(owner, mint, 6);
    const b = await getTokenUiBalance(owner, mint, 6);
    assert.equal(a.ui, 1);
    assert.equal(a.stale, false);
    assert.equal(b.stale, false);
    assert.equal(calls, 1);
    assert.ok(BALANCE_FRESH_MS === 30_000);
  });

  it("serves stale cache when RPC fails after a prior success", async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      resetSolanaRpcStateForTests();
      let calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        if (calls === 1) return tokenAccountsResponse("5000000");
        return new Response("blocked", { status: 403 });
      }) as typeof fetch;

      const first = await getTokenUiBalance(owner, mint, 6);
      assert.equal(first.ui, 5);
      assert.equal(first.stale, false);

      now += BALANCE_FRESH_MS + 1;
      const stale = await getTokenUiBalance(owner, mint, 6);
      assert.equal(stale.ui, 5);
      assert.equal(stale.stale, true);
      assert.ok(BALANCE_STALE_MS > BALANCE_FRESH_MS);
    } finally {
      Date.now = realNow;
    }
  });

  it("getSolBalance caches lamports", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { value: 1_500_000_000 },
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const a = await getSolBalance(owner);
    const b = await getSolBalance(owner);
    assert.equal(a.sol, 1.5);
    assert.equal(b.stale, false);
    assert.equal(calls, 1);
  });
});

describe("broadcastRawTransaction multi-provider", () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = {
    SOLANA_RPC_URL: process.env.SOLANA_RPC_URL,
    HELIUS_RPC_URL: process.env.HELIUS_RPC_URL,
    NEXT_PUBLIC_SOLANA_RPC_URL: process.env.NEXT_PUBLIC_SOLANA_RPC_URL,
    RPC_FALLBACK_URLS: process.env.RPC_FALLBACK_URLS,
  };

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resetSolanaRpcStateForTests();
    for (const [k, v] of Object.entries(originalEnv)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("returns known signature when any provider accepts", async () => {
    process.env.SOLANA_RPC_URL = "https://a.example";
    process.env.HELIUS_RPC_URL = "https://b.example";
    process.env.NEXT_PUBLIC_SOLANA_RPC_URL = "https://c.example";
    process.env.RPC_FALLBACK_URLS = "";
    // Override hardcoded list by setting only these via getWriteRpcUrls —
    // hardcodes still append; force via broadcasting with mocked accept.

    let accepts = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const host = rpcHostLabel(String(input));
      if (host === "a.example") {
        accepts += 1;
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: "SigFromRpc11111111111111111111111111111111111",
          }),
          { status: 200 }
        );
      }
      return new Response("max usage reached", { status: 429 });
    }) as typeof fetch;

    // Patch getWriteRpcUrls path by calling broadcast with known signature;
    // providers come from env+hardcodes — any acceptance is enough.
    const out = await broadcastRawTransaction("AQID", {
      signature: "KnownSig1111111111111111111111111111111111111",
      maxProviders: 6,
      timeoutMs: 1500,
    });
    assert.equal(out.signature, "KnownSig1111111111111111111111111111111111111");
    assert.ok(out.hosts.length >= 1);
    assert.ok(accepts >= 1 || out.hosts.length >= 1);
    assert.ok(getWriteRpcUrls().length >= 3);
  });
});
