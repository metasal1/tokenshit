import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { playBalanceGate } from "./play-balance-gate.ts";

describe("playBalanceGate", () => {
  it("returns 503 on RPC failure — never have 0", () => {
    const g = playBalanceGate({ ok: false }, 2_000);
    assert.equal(g.ok, false);
    if (g.ok) throw new Error("unreachable");
    assert.equal(g.status, 503);
    assert.match(g.error, /Couldn't check/i);
    assert.doesNotMatch(g.error, /have 0/);
  });

  it("blocks when balance is below min", () => {
    const g = playBalanceGate({ ok: true, ui: 0 }, 2_000);
    assert.equal(g.ok, false);
    if (g.ok) throw new Error("unreachable");
    assert.equal(g.status, 403);
    assert.match(g.error, /have 0/);
  });

  it("passes when balance meets min", () => {
    const g = playBalanceGate({ ok: true, ui: 151_417.63 }, 2_000);
    assert.equal(g.ok, true);
    if (!g.ok) throw new Error("unreachable");
    assert.equal(g.ui, 151_417.63);
  });

  it("keeps PLAY_MIN_BALANCE default at 2000", () => {
    const g = playBalanceGate({ ok: true, ui: 1_999 });
    assert.equal(g.ok, false);
    if (g.ok) throw new Error("unreachable");
    assert.equal(g.status, 403);
    assert.match(g.error, /2,000/);
  });
});
