import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  getReadRpcUrls,
  rpcHostLabel,
  solanaRpc,
  sumTokenAccountUi,
  SolanaRpcError,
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

describe("getReadRpcUrls", () => {
  it("ends with public mainnet and skips PublicNode for token accounts", () => {
    const urls = getReadRpcUrls("getBalance");
    assert.ok(urls.length >= 2);
    assert.equal(urls[urls.length - 1], "https://api.mainnet-beta.solana.com");
    assert.ok(urls.some((u) => /publicnode/i.test(u)));

    const tokenUrls = getReadRpcUrls("getTokenAccountsByOwner");
    assert.ok(!tokenUrls.some((u) => /publicnode/i.test(u)));
    assert.equal(
      tokenUrls[tokenUrls.length - 1],
      "https://api.mainnet-beta.solana.com"
    );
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
    assert.equal(summed.decimals, 6);
  });

  it("returns zero for empty", () => {
    const summed = sumTokenAccountUi([], 6);
    assert.equal(summed.raw, "0");
    assert.equal(summed.ui, 0);
  });
});

describe("solanaRpc failover", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    mock.restoreAll();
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
      }
    );
    assert.equal(result.value, 42);
    assert.equal(calls, 2);
  });

  it("falls back on JSON-RPC error", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            error: { code: -32601, message: "Method not found" },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
        { status: 200 }
      );
    }) as typeof fetch;

    const result = await solanaRpc<{ ok: boolean }>("getHealth", [], {
      urls: ["https://a.example", "https://b.example"],
      timeoutMs: 2000,
    });
    assert.equal(result.ok, true);
  });

  it("throws SolanaRpcError when all providers fail", async () => {
    globalThis.fetch = (async () =>
      new Response("max usage reached", { status: 429 })) as typeof fetch;

    await assert.rejects(
      () =>
        solanaRpc("getBalance", ["x"], {
          urls: ["https://dead.example"],
          timeoutMs: 1000,
        }),
      (err: unknown) => {
        assert.ok(err instanceof SolanaRpcError);
        assert.equal(err.code, "rpc_unavailable");
        assert.ok(!String(err.message).includes("api-key="));
        return true;
      }
    );
  });

  it("falls through on ok=false plain-text body without calling JSON.parse crash", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("max usage reached", {
          status: 429,
          headers: { "Content-Type": "text/plain" },
        });
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: 7 } }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }) as typeof fetch;

    const result = await solanaRpc<{ value: number }>("getBalance", ["x"], {
      urls: ["https://a.example/?api-key=SECRET", "https://b.example"],
      timeoutMs: 2000,
    });
    assert.equal(result.value, 7);
    assert.equal(calls, 2);
  });
});
