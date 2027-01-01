import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildStaleClosedMeta,
  jackpotToCarryFromMeta,
  nextUtcHourKey,
  previousUtcHourKey,
  resolveStaleJackpotCarry,
  shouldSnapshotCloseOnSettle,
} from "./day-game-harden.ts";

describe("shouldSnapshotCloseOnSettle", () => {
  const nowHour = "2026-08-13T15";
  const justEnded = "2026-08-13T14";
  const older = "2026-08-13T10";

  it("takes a close snap when close_snap_at is null", () => {
    assert.equal(
      shouldSnapshotCloseOnSettle({
        closeSnapAt: null,
        roundKey: older,
        nowHour,
      }),
      true
    );
  });

  it("retakes close for the hour that just ended even if snap exists", () => {
    assert.equal(
      shouldSnapshotCloseOnSettle({
        closeSnapAt: "2026-08-13T14:59:00.000Z",
        roundKey: justEnded,
        nowHour,
      }),
      true
    );
  });

  it("does not overwrite an existing close on catch-up settle", () => {
    assert.equal(
      shouldSnapshotCloseOnSettle({
        closeSnapAt: "2026-08-13T10:59:00.000Z",
        roundKey: older,
        nowHour,
      }),
      false
    );
  });
});

describe("hour key helpers", () => {
  it("previous/next hour cross midnight", () => {
    assert.equal(previousUtcHourKey("2026-08-13T00"), "2026-08-12T23");
    assert.equal(nextUtcHourKey("2026-08-12T23"), "2026-08-13T00");
  });
});

describe("stale jackpot carry", () => {
  it("reads jackpot from meta, falling back to rolledAmount", () => {
    assert.equal(jackpotToCarryFromMeta({ jackpot: 90_000 }), 90_000);
    assert.equal(jackpotToCarryFromMeta({ rolledAmount: 60_000 }), 60_000);
    assert.equal(
      jackpotToCarryFromMeta({ jackpot: 30_000, rolledAmount: 90_000 }),
      30_000
    );
    assert.equal(jackpotToCarryFromMeta({}), 0);
  });

  it("carries forward without shrinking an existing next jackpot", () => {
    const r = resolveStaleJackpotCarry({
      fromKey: "2026-08-13T10",
      carry: 30_000,
      nextMeta: { jackpot: 60_000 },
    });
    assert.deepEqual(r, { jackpot: 60_000, skip: false });
  });

  it("skips when next already recorded this roll (idempotent)", () => {
    const r = resolveStaleJackpotCarry({
      fromKey: "2026-08-13T10",
      carry: 30_000,
      nextMeta: {
        jackpot: 30_000,
        rolledFrom: "2026-08-13T10",
        rolledAmount: 30_000,
      },
    });
    assert.equal(r.skip, true);
    assert.equal(r.jackpot, 30_000);
  });

  it("skips zero carry", () => {
    assert.deepEqual(
      resolveStaleJackpotCarry({
        fromKey: "2026-08-13T10",
        carry: 0,
        nextMeta: { jackpot: 10_000 },
      }),
      { jackpot: 10_000, skip: true }
    );
  });

  it("buildStaleClosedMeta preserves prior jackpot fields and records roll", () => {
    const meta = buildStaleClosedMeta(
      { jackpot: 30_000, rolledFrom: "2026-08-13T09", freePlay: true },
      {
        closedAt: "2026-08-13T12:00:00.000Z",
        rolledOut: 30_000,
        rolledTo: "2026-08-13T11",
      }
    );
    assert.equal(meta.staleClosed, true);
    assert.equal(meta.reason, "empty_past_round");
    assert.equal(meta.jackpot, 30_000);
    assert.equal(meta.rolledOut, 30_000);
    assert.equal(meta.rolledTo, "2026-08-13T11");
    assert.equal(meta.freePlay, true);
  });
});
