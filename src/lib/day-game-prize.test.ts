import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DAY_GAME_MAX_PRIZE,
  capDayGamePrize,
  isUnpaidWinnerPayout,
  normalizePrizePool,
  resolveRetryPayoutAmount,
  roundHasUnpaidPayout,
  splitPayoutChunks,
} from "./day-game-prize.ts";

describe("DAY_GAME_MAX_PRIZE", () => {
  it("is 1_000_000", () => {
    assert.equal(DAY_GAME_MAX_PRIZE, 1_000_000);
  });
});

describe("capDayGamePrize", () => {
  it("floors and clamps to max", () => {
    assert.equal(capDayGamePrize(1_830_000), 1_000_000);
    assert.equal(capDayGamePrize(999_999.9), 999_999);
    assert.equal(capDayGamePrize(-5), 0);
    assert.equal(capDayGamePrize(NaN), 0);
  });
});

describe("normalizePrizePool", () => {
  it("keeps base and shrinks jackpot under the 1M cap", () => {
    const pool = normalizePrizePool(30_000, 2_000_000);
    assert.equal(pool.base, 30_000);
    assert.equal(pool.total, 1_000_000);
    assert.equal(pool.jackpot, 970_000);
    assert.equal(pool.capped, true);
    assert.equal(pool.uncappedTotal, 2_030_000);
  });

  it("passes through uncapped pools", () => {
    const pool = normalizePrizePool(30_000, 70_000);
    assert.deepEqual(
      {
        base: pool.base,
        jackpot: pool.jackpot,
        total: pool.total,
        capped: pool.capped,
      },
      { base: 30_000, jackpot: 70_000, total: 100_000, capped: false }
    );
  });
});

describe("splitPayoutChunks", () => {
  it("splits 1.83M into 1M + 830k", () => {
    assert.deepEqual(splitPayoutChunks(1_830_000, 1_000_000), [
      1_000_000,
      830_000,
    ]);
  });

  it("returns empty for zero", () => {
    assert.deepEqual(splitPayoutChunks(0, 1_000_000), []);
  });
});

describe("resolveRetryPayoutAmount", () => {
  it("caps by default for historical over-max prizes", () => {
    const plan = resolveRetryPayoutAmount({ recordedAmount: 1_830_000 });
    assert.equal(plan.payTotal, 1_000_000);
    assert.deepEqual(plan.chunks, [1_000_000]);
    assert.equal(plan.capped, true);
  });

  it("splits full amount when split=true", () => {
    const plan = resolveRetryPayoutAmount({
      recordedAmount: 1_830_000,
      split: true,
      chunkMax: 1_000_000,
    });
    assert.equal(plan.payTotal, 1_830_000);
    assert.deepEqual(plan.chunks, [1_000_000, 830_000]);
    assert.equal(plan.capped, false);
  });
});

describe("isUnpaidWinnerPayout / roundHasUnpaidPayout", () => {
  it("detects null-sig winners with prize", () => {
    assert.equal(
      isUnpaidWinnerPayout({
        winner: "AMfypXmUWuGr2wGHZi4DT1AUiuLDAbuE6oEku22s1wNV",
        prize: 1_830_000,
        sig: null,
      }),
      true
    );
    assert.equal(
      isUnpaidWinnerPayout({
        winner: "AMfypXmUWuGr2wGHZi4DT1AUiuLDAbuE6oEku22s1wNV",
        prize: 1_830_000,
        sig: "5abc",
      }),
      false
    );
    assert.equal(
      isUnpaidWinnerPayout({ winner: "ROLL", prize: 30_000, sig: null }),
      false
    );
  });

  it("treats settled null-sig rounds as unpaid for retry eligibility", () => {
    assert.equal(
      roundHasUnpaidPayout({
        hitWinner: "AMfypXmUWuGr2wGHZi4DT1AUiuLDAbuE6oEku22s1wNV",
        hitPrize: 1_830_000,
        hitSig: null,
        shitWinner: null,
        shitPrize: 0,
        shitSig: null,
      }),
      true
    );
    assert.equal(
      roundHasUnpaidPayout({
        hitWinner: "AMfypXmUWuGr2wGHZi4DT1AUiuLDAbuE6oEku22s1wNV",
        hitPrize: 1_000_000,
        hitSig: "sig",
        shitWinner: null,
        shitPrize: 0,
        shitSig: "sig",
      }),
      false
    );
  });
});
