/**
 * One-time SOL gas drop so claimers can play without buying SOL.
 * 67 games × est. fee + buffer (see shit-token PLAY_GAS_*).
 */
import { tursoExecute } from "@/lib/turso";
import {
  PLAY_GAS_DROP_LAMPORTS,
  PLAY_GAS_DROP_SOL,
  PLAY_GAS_STARTER_GAMES,
} from "@/lib/shit-token";

let schemaReady = false;

export async function ensureGasDropSchema() {
  if (schemaReady) return;
  await tursoExecute(
    `CREATE TABLE IF NOT EXISTS sol_gas_drops (
      wallet TEXT PRIMARY KEY,
      twitter TEXT,
      lamports INTEGER NOT NULL,
      signature TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    )`
  );
  schemaReady = true;
}

export async function hasReceivedGasDrop(wallet: string): Promise<boolean> {
  await ensureGasDropSchema();
  const r = await tursoExecute(
    `SELECT wallet FROM sol_gas_drops WHERE lower(wallet) = lower(?) LIMIT 1`,
    [wallet]
  );
  return !!r.rows[0];
}

export async function hasReceivedGasDropForTwitter(
  twitter: string | null | undefined
): Promise<boolean> {
  const tw = String(twitter || "")
    .replace(/^@/, "")
    .trim()
    .toLowerCase();
  if (!tw) return false;
  await ensureGasDropSchema();
  const r = await tursoExecute(
    `SELECT wallet FROM sol_gas_drops WHERE lower(twitter) = ? LIMIT 1`,
    [tw]
  );
  return !!r.rows[0];
}

export async function gasDropsForIpToday(ip: string): Promise<number> {
  const key = `ip:${(ip || "").trim()}`;
  if (key === "ip:") return 0;
  await ensureGasDropSchema();
  try {
    const r = await tursoExecute(
      `SELECT COUNT(*) FROM sol_gas_drops
       WHERE twitter = ? AND created_at >= datetime('now', '-1 day')`,
      [key]
    );
    return Number(r.rows?.[0]?.[0] ?? 0);
  } catch {
    return 0;
  }
}

/**
 * Send starter SOL from claims treasury if wallet never received a drop
 * and current SOL is below a playable threshold.
 * Best-effort — never fails the parent claim.
 */
export async function maybeDropPlayGas(opts: {
  wallet: string;
  twitter?: string | null;
  ip?: string | null;
  /** Skip "already has SOL" soft skip — still once-per-wallet via table */
  force?: boolean;
}): Promise<{
  dropped: boolean;
  signature?: string;
  lamports?: number;
  sol?: number;
  games?: number;
  reason?: string;
}> {
  const wallet = opts.wallet.trim();
  if (!wallet) return { dropped: false, reason: "no_wallet" };
  const tw = String(opts.twitter || "")
    .replace(/^@/, "")
    .trim()
    .toLowerCase();
  if (!tw) return { dropped: false, reason: "no_twitter" };

  try {
    await ensureGasDropSchema();
    if (await hasReceivedGasDrop(wallet)) {
      return { dropped: false, reason: "already" };
    }
    if (await hasReceivedGasDropForTwitter(opts.twitter)) {
      return { dropped: false, reason: "already_twitter" };
    }
    if (opts.ip && (await gasDropsForIpToday(opts.ip)) >= 1) {
      return { dropped: false, reason: "ip_day_cap" };
    }

    const { PublicKey, SystemProgram, Transaction } =
      await import("@solana/web3.js");
    const { loadTreasuryKeypair } = await import("@/lib/treasury");
    const { solanaRpc, logRpcFailure } = await import("@/lib/solana-rpc");

    const to = new PublicKey(wallet);
    let bal: number;
    try {
      const balRes = await solanaRpc<{ value: number }>("getBalance", [
        wallet,
        { commitment: "confirmed" },
      ]);
      bal = Number(balRes?.value ?? 0);
    } catch (e) {
      logRpcFailure("gas-drop getBalance", e);
      return { dropped: false, reason: "rpc_unavailable" };
    }
    // Already has ≥ starter pack of gas — don't free-SOL farm (unless force love claim with near-zero)
    if (!opts.force && bal >= PLAY_GAS_DROP_LAMPORTS) {
      return { dropped: false, reason: "already_funded", sol: bal / 1e9 };
    }
    if (opts.force && bal >= PLAY_GAS_DROP_LAMPORTS) {
      return { dropped: false, reason: "already_funded", sol: bal / 1e9 };
    }

    const { isBlacklistedWallet, treasurySendsAllowed } = await import(
      "@/lib/security"
    );
    if (isBlacklistedWallet(wallet)) {
      return { dropped: false, reason: "blocked" };
    }
    const gate = treasurySendsAllowed();
    if (!gate.ok) {
      return { dropped: false, reason: gate.reason || "paused" };
    }

    let payer: import("@solana/web3.js").Keypair;
    try {
      payer = loadTreasuryKeypair();
    } catch (e) {
      return {
        dropped: false,
        reason: e instanceof Error ? e.message : "no_treasury_key",
      };
    }

    let signature: string;
    try {
      const {
        broadcastRawTransaction,
        confirmSignatureFailover,
        rpcGetBalanceLamports,
        rpcGetLatestBlockhash,
      } = await import("@/lib/solana-rpc");

      let payerBal: number;
      try {
        payerBal = await rpcGetBalanceLamports(payer.publicKey.toBase58());
      } catch (e) {
        logRpcFailure("gas-drop payer balance", e);
        // Soft: still attempt send; on-chain fails if SOL short
        payerBal = PLAY_GAS_DROP_LAMPORTS + 50_000_000;
      }
      if (payerBal < PLAY_GAS_DROP_LAMPORTS + 50_000_000) {
        throw new Error(`treasury_low_sol:${(payerBal / 1e9).toFixed(4)}`);
      }

      const { memoInstruction } = await import("@/lib/tx-memo");
      const { blockhash, lastValidBlockHeight } =
        await rpcGetLatestBlockhash("confirmed");
      const tx = new Transaction({
        feePayer: payer.publicKey,
        blockhash,
        lastValidBlockHeight,
      }).add(
        SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: to,
          lamports: PLAY_GAS_DROP_LAMPORTS,
        }),
        memoInstruction("tokenshit.com/gas", [payer.publicKey])
      );
      tx.sign(payer);
      const rawBase64 = Buffer.from(tx.serialize()).toString("base64");
      const sent = await broadcastRawTransaction(rawBase64, {
        maxProviders: 4,
      });
      signature = sent.signature;
      await confirmSignatureFailover(
        signature,
        lastValidBlockHeight,
        45_000
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/treasury_low_sol/.test(msg)) {
        return { dropped: false, reason: msg };
      }
      throw e;
    }

    try {
      await tursoExecute(
        `INSERT INTO sol_gas_drops (wallet, twitter, lamports, signature)
         VALUES (?, ?, ?, ?)`,
        [wallet, tw, PLAY_GAS_DROP_LAMPORTS, signature]
      );
      if (opts.ip) {
        await tursoExecute(
          `INSERT OR IGNORE INTO sol_gas_drops (wallet, twitter, lamports, signature)
           VALUES (?, ?, ?, ?)`,
          [
            `ip:${opts.ip.trim()}`,
            `ip:${opts.ip.trim()}`,
            0,
            `ip:${signature}`,
          ]
        );
      }
    } catch (e) {
      // unique race — ok
      const msg = e instanceof Error ? e.message : String(e);
      if (!/unique|UNIQUE/i.test(msg)) {
        console.error("sol_gas_drops insert", msg);
      }
    }

    return {
      dropped: true,
      signature,
      lamports: PLAY_GAS_DROP_LAMPORTS,
      sol: PLAY_GAS_DROP_SOL,
      games: PLAY_GAS_STARTER_GAMES,
    };
  } catch (e) {
    console.error("maybeDropPlayGas", e);
    return {
      dropped: false,
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}
