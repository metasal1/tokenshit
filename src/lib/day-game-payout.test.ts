import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AUTO_RETRY_MAX_PER_TICK,
  PAYOUT_CLAIM_TTL_MS,
  canAcquirePayoutClaim,
  claimUpdateSucceeded,
  isPayoutClaimActive,
  mergeWinnerChunkSig,
  remainingPayoutChunks,
  selectUnpaidRoundsForRetry,
} from "./day-game-payout.ts";
import { roundHasUnpaidPayout } from "./day-game-prize.ts";

describe("payout claim atomicity helpers", () => {
  it("treats fresh claim as active and expired claim as acquirable", () => {
    const now = Date.parse("2026-12-31T09:00:00.000Z");
    const fresh = {
      id: "retry:1",
      at: new Date(now - 60_000).toISOString(),
    };
    const expired = {
      id: "retry:0",
      at: new Date(now - PAYOUT_CLAIM_TTL_MS - 1).toISOString(),
    };
    assert.equal(isPayoutClaimActive(fresh, now), true);
    assert.equal(isPayoutClaimActive(expired, now), false);
    assert.equal(
      canAcquirePayoutClaim({
        hitSig: null,
        shitSig: null,
        claim: fresh,
        nowMs: now,
      }),
      false
    );
    assert.equal(
      canAcquirePayoutClaim({
        hitSig: null,
        shitSig: null,
        claim: expired,
        nowMs: now,
      }),
      true
    );
  });

  it("never acquires claim when hit_sig already set (manual pay)", () => {
    assert.equal(
      canAcquirePayoutClaim({
        hitSig: "5abcManualSig",
        shitSig: null,
        claim: null,
      }),
      false
    );
  });

  it("rowsAffected === 1 means claim won the race", () => {
    assert.equal(claimUpdateSucceeded(1), true);
    assert.equal(claimUpdateSucceeded(0), false);
    assert.equal(claimUpdateSucceeded(undefined), false);
  });
});

describe("partial split chunk sigs", () => {
  it("computes remaining chunks after partial persistence", () => {
    const all = [1_000_000, 830_000];
    assert.deepEqual(remainingPayoutChunks(all, []), {
      paidCount: 0,
      remaining: [1_000_000, 830_000],
    });
    assert.deepEqual(remainingPayoutChunks(all, ["sig1"]), {
      paidCount: 1,
      remaining: [830_000],
    });
    assert.deepEqual(remainingPayoutChunks(all, ["sig1", "sig2"]), {
      paidCount: 2,
      remaining: [],
    });
  });

  it("mergeWinnerChunkSig appends and sets first sig", () => {
    const winners = [
      { wallet: "AAA", tickets: 1, amount: 1_830_000, sig: null as string | null },
      { wallet: "BBB", tickets: 1, amount: 10, sig: null as string | null },
    ];
    const once = mergeWinnerChunkSig(winners, "AAA", "sig1");
    assert.equal(once[0]!.sig, "sig1");
    assert.deepEqual(once[0]!.chunkSigs, ["sig1"]);
    assert.equal(once[1]!.sig, null);

    const twice = mergeWinnerChunkSig(once, "AAA", "sig2");
    assert.equal(twice[0]!.sig, "sig1");
    assert.deepEqual(twice[0]!.chunkSigs, ["sig1", "sig2"]);
  });
});

describe("retry selection", () => {
  it("picks oldest unpaid-with-error first and skips rounds with sig", () => {
    const selected = selectUnpaidRoundsForRetry(
      [
        {
          utcDay: "2026-12-31T08",
          hitWinner: "W1",
          hitPrize: 30_000,
          hitSig: "ALREADY_PAID",
          payoutError: "old",
        },
        {
          utcDay: "2026-12-31T07",
          hitWinner: "W2",
          hitPrize: 30_000,
          hitSig: null,
          payoutError: "rpc busy",
        },
        {
          utcDay: "2026-12-31T09",
          hitWinner: "W3",
          hitPrize: 30_000,
          hitSig: null,
          payoutError: "rpc busy",
        },
        {
          utcDay: "2026-12-31T06",
          hitWinner: "W4",
          hitPrize: 30_000,
          hitSig: null,
          payoutError: null,
        },
      ],
      {
        limit: AUTO_RETRY_MAX_PER_TICK,
        requirePayoutError: true,
        roundHasUnpaid: (r) =>
          roundHasUnpaidPayout({
            hitWinner: r.hitWinner,
            shitWinner: r.shitWinner,
            hitPrize: r.hitPrize,
            shitPrize: r.shitPrize,
            hitSig: r.hitSig,
            shitSig: r.shitSig,
          }),
      }
    );
    assert.deepEqual(
      selected.map((r) => r.utcDay),
      ["2026-12-31T07", "2026-12-31T09"]
    );
  });

  it("caps at max per tick", () => {
    const rounds = Array.from({ length: 10 }, (_, i) => ({
      utcDay: `2026-12-30T${String(i).padStart(2, "0")}`,
      hitWinner: "W",
      hitPrize: 1,
      hitSig: null,
      payoutError: "x",
    }));
    const selected = selectUnpaidRoundsForRetry(rounds, {
      limit: 3,
      roundHasUnpaid: () => true,
    });
    assert.equal(selected.length, 3);
    assert.equal(selected[0]!.utcDay, "2026-12-30T00");
  });
});
