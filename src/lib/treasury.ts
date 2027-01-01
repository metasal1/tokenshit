import {
  SHIT_MINT,
  TREASURY_ADDRESS,
  PLAY_POT_ADDRESS,
  rawToShit,
  shitToRaw,
} from "@/lib/shit-token";

import {
  broadcastRawTransaction,
  confirmSignatureFailover,
  getReadRpcUrls,
  logRpcFailure,
  rpcGetBalanceLamports,
  rpcGetLatestBlockhash,
  rpcGetSignatureStatuses,
  rpcGetTokenAccountAmount,
  solanaRpc,
} from "@/lib/solana-rpc";

/** Ordered RPC list for Connection callers (same as solana-rpc). */
const RPC_URLS: string[] = getReadRpcUrls();

/** @deprecated use RPC_URLS[0] — kept for Connection callers that need a string */
const RPC = RPC_URLS[0] || "https://api.mainnet-beta.solana.com";

/** Token-2022 program (mint is Token-2022, not classic SPL) */
const TOKEN_2022_PROGRAM_ID_STR = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function isTransientRpc(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /RPC HTTP (403|401|429|402|5\d\d)|403|401|429|rate limit|too many|load.?shed|ECONNRESET|fetch failed|socket|timeout|503|502|504|forbidden|unauthorized|rpc unavailable|non-JSON|busy/i.test(
    msg
  );
}

/**
 * JSON-RPC with multi-endpoint failover (delegates to shared solana-rpc —
 * never calls res.json() on plain-text 429 bodies).
 */
export async function rpc<T = unknown>(
  method: string,
  params: unknown[]
): Promise<T> {
  try {
    return await solanaRpc<T>(method, params);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      msg.includes("429")
        ? "Solana RPC busy (rate limit). Wait a few seconds and claim again."
        : msg || "Solana RPC unavailable — try again shortly."
    );
  }
}

/** web3 Connection with same failover list (tries until one works for a call). */
export async function withSolanaConnection<T>(
  fn: (conn: import("@solana/web3.js").Connection) => Promise<T>
): Promise<T> {
  const { Connection } = await import("@solana/web3.js");
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of RPC_URLS) {
      try {
        const conn = new Connection(url, {
          commitment: "confirmed",
          confirmTransactionInitialTimeout: 45_000,
          disableRetryOnRateLimit: false,
        });
        return await fn(conn);
      } catch (e) {
        lastErr = e instanceof Error ? e : new Error(String(e));
        if (isTransientRpc(lastErr)) {
          await sleep(180 + attempt * 220);
          continue;
        }
        throw lastErr;
      }
    }
  }
  throw new Error(
    /429|rate/i.test(lastErr?.message || "")
      ? "Solana RPC busy (rate limit). Wait a few seconds and claim again."
      : lastErr?.message || "Solana RPC unavailable — try again shortly."
  );
}

export async function getTreasuryBalances(): Promise<{
  address: string;
  mint: string;
  shit: number;
  shitRaw: string;
  sol: number;
  solLamports: number;
  ata?: string;
}> {
  const bal = await getWalletTokenBalances(TREASURY_ADDRESS);
  return {
    address: TREASURY_ADDRESS,
    mint: SHIT_MINT,
    ...bal,
  };
}

export async function getPlayPotBalances(): Promise<{
  address: string;
  mint: string;
  shit: number;
  shitRaw: string;
  sol: number;
  solLamports: number;
  ata?: string;
}> {
  const bal = await getWalletTokenBalances(PLAY_POT_ADDRESS);
  return {
    address: PLAY_POT_ADDRESS,
    mint: SHIT_MINT,
    ...bal,
  };
}

export async function getPlayRevBalances(): Promise<{
  address: string;
  mint: string;
  shit: number;
  shitRaw: string;
  sol: number;
  solLamports: number;
  ata?: string;
}> {
  const { PLAY_REV_ADDRESS } = await import("@/lib/shit-token");
  const bal = await getWalletTokenBalances(PLAY_REV_ADDRESS);
  return {
    address: PLAY_REV_ADDRESS,
    mint: SHIT_MINT,
    ...bal,
  };
}

async function getWalletTokenBalances(owner: string): Promise<{
  shit: number;
  shitRaw: string;
  sol: number;
  solLamports: number;
  ata?: string;
}> {
  const [solBal, tokenAccs] = await Promise.all([
    rpc<{ value: number }>("getBalance", [owner]),
    rpc<{
      value: {
        pubkey?: string;
        account: {
          data: {
            parsed: {
              info: {
                tokenAmount: {
                  amount: string;
                  decimals: number;
                  uiAmount: number | null;
                };
              };
            };
          };
        };
      }[];
    }>("getTokenAccountsByOwner", [
      owner,
      { mint: SHIT_MINT },
      { encoding: "jsonParsed" },
    ]),
  ]);

  let shitRaw = BigInt(0);
  let shitUi = 0;
  let ata: string | undefined;
  for (const row of tokenAccs?.value || []) {
    const ta = row.account?.data?.parsed?.info?.tokenAmount;
    if (!ta) continue;
    shitRaw += BigInt(ta.amount || "0");
    if (ta.uiAmount != null) shitUi += ta.uiAmount;
    else shitUi = rawToShit(shitRaw);
    if (row.pubkey) ata = row.pubkey;
  }

  const lamports = solBal?.value ?? 0;
  return {
    shit: shitUi || rawToShit(shitRaw),
    shitRaw: shitRaw.toString(),
    sol: lamports / 1e9,
    solLamports: lamports,
    ata,
  };
}

/** Load treasury keypair from TREASURY_SECRET_JSON env (JSON byte array) */
export function loadTreasuryKeypair(): import("@solana/web3.js").Keypair {
  return loadKeypairFromEnv("TREASURY_SECRET_JSON");
}

/** Play pot escrow keypair — PLAY_POT_SECRET_JSON */
export function loadPlayPotKeypair(): import("@solana/web3.js").Keypair {
  return loadKeypairFromEnv("PLAY_POT_SECRET_JSON");
}

function loadKeypairFromEnv(
  envName: string
): import("@solana/web3.js").Keypair {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Keypair } = require("@solana/web3.js") as typeof import("@solana/web3.js");
  const raw = process.env[envName];
  if (!raw) throw new Error(`${envName} not configured`);
  const arr = JSON.parse(raw) as number[];
  if (!Array.isArray(arr) || arr.length !== 64) {
    throw new Error(`${envName} must be 64-byte JSON array`);
  }
  return Keypair.fromSecretKey(Uint8Array.from(arr));
}

function encodeSigBase58(sig: Uint8Array): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const bs58 = require("bs58") as {
    encode?: (b: Uint8Array) => string;
    default?: { encode: (b: Uint8Array) => string };
  };
  const enc = bs58.encode || bs58.default?.encode;
  if (!enc) throw new Error("bs58 encode unavailable");
  return enc(sig);
}

/**
 * Transfer whole $TOKENSHIT from treasury → recipient (Token-2022).
 *
 * Durable path for CF Workers:
 * - fresh blockhash each attempt (via solana-rpc failover)
 * - multi-provider broadcast of the same signed tx (same sig → no double pay)
 * - confirm via any healthy provider
 * - soft preflight balances (RPC failure never blocks the send)
 * - retry with NEW blockhash on expiry (never double-finalize same sig)
 */
export async function sendShitFromTreasury(
  recipient: string,
  amountWhole: number,
  opts?: { memo?: string }
): Promise<{ signature: string; amount: number }> {
  return sendShitFromPayer({
    label: "Treasury",
    loadPayer: loadTreasuryKeypair,
    recipient,
    amountWhole,
    applyTreasuryGates: true,
    // if claims treasury SOL is dust, pot can sponsor gas
    allowPlayPotFeePayer: true,
    memo: opts?.memo,
  });
}

/** Play pot → winner (or house fee → rev). Fee payer may be treasury if pot SOL thin. */
export async function sendShitFromPlayPot(
  recipient: string,
  amountWhole: number
): Promise<{ signature: string; amount: number }> {
  return sendShitFromPayer({
    label: "Play pot",
    loadPayer: loadPlayPotKeypair,
    recipient,
    amountWhole,
    applyTreasuryGates: false,
    // pot often has tokens but 0 SOL — SHTy pays gas when needed
    allowTreasuryFeePayer: true,
    maxConfirmMs: 14_000,
    maxAttempts: 2,
  });
}

async function sendShitFromPayer(opts: {
  label: string;
  loadPayer: () => import("@solana/web3.js").Keypair;
  recipient: string;
  amountWhole: number;
  applyTreasuryGates: boolean;
  allowTreasuryFeePayer?: boolean;
  allowPlayPotFeePayer?: boolean;
  maxConfirmMs?: number;
  maxAttempts?: number;
  /** On-chain memo (default tokenshit.com) */
  memo?: string;
}): Promise<{ signature: string; amount: number }> {
  const { isBlacklistedWallet, treasurySendsAllowed, maxSinglePayoutWhole } =
    await import("@/lib/security");

  if (opts.applyTreasuryGates) {
    const gate = treasurySendsAllowed();
    if (!gate.ok) {
      throw new Error(`Treasury sends paused (${gate.reason})`);
    }
  }
  if (isBlacklistedWallet(opts.recipient)) {
    throw new Error("Recipient wallet blocked");
  }
  const amountWhole = opts.amountWhole;
  if (!Number.isFinite(amountWhole) || amountWhole <= 0) {
    throw new Error("Invalid amount");
  }
  if (opts.applyTreasuryGates) {
    const cap = maxSinglePayoutWhole();
    if (amountWhole > cap) {
      throw new Error(
        `Amount ${amountWhole} exceeds max single payout ${cap} (set TREASURY_MAX_SINGLE to raise)`
      );
    }
  }

  const { PublicKey, Transaction } = await import("@solana/web3.js");
  const {
    getAssociatedTokenAddress,
    createAssociatedTokenAccountIdempotentInstruction,
    createTransferCheckedInstruction,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  } = await import("@solana/spl-token");

  const TOKEN_2022_PROGRAM_ID = new PublicKey(TOKEN_2022_PROGRAM_ID_STR);
  const tokenAuthority = opts.loadPayer();
  const mint = new PublicKey(SHIT_MINT);
  const toOwner = new PublicKey(opts.recipient);
  const raw = shitToRaw(amountWhole);
  const decimals = 6;

  let feePayer = tokenAuthority;
  if (opts.allowTreasuryFeePayer) {
    let potLamports = 0;
    try {
      potLamports = await rpcGetBalanceLamports(
        tokenAuthority.publicKey.toBase58()
      );
    } catch (e) {
      logRpcFailure("treasury pot fee-payer balance", e);
      // Soft: try treasury fee payer path without knowing pot SOL
      potLamports = 0;
    }
    if (potLamports < 5_000_000) {
      try {
        const treasuryKp = loadTreasuryKeypair();
        let tLamports = 0;
        try {
          tLamports = await rpcGetBalanceLamports(
            treasuryKp.publicKey.toBase58()
          );
        } catch (e) {
          logRpcFailure("treasury fee-payer balance", e);
          // Soft: still try treasury as fee payer — on-chain fails safely
          feePayer = treasuryKp;
          tLamports = -1;
        }
        if (tLamports < 0 || tLamports >= 3_000_000) {
          feePayer = treasuryKp;
        } else {
          throw new Error(
            `Play pot needs SOL for fees (pot=${(potLamports / 1e9).toFixed(4)} treasury=${(tLamports / 1e9).toFixed(4)}). Top up potRvs… with ~0.2 SOL`
          );
        }
      } catch (e) {
        if (e instanceof Error && e.message.includes("top up")) throw e;
        throw new Error(
          `Play pot has no SOL for fees (${(potLamports / 1e9).toFixed(4)} SOL). Send ~0.2 SOL to pot wallet.`
        );
      }
    }
  } else if (opts.allowPlayPotFeePayer) {
    let tLamports = 0;
    try {
      tLamports = await rpcGetBalanceLamports(
        tokenAuthority.publicKey.toBase58()
      );
    } catch (e) {
      logRpcFailure("claims treasury fee-payer balance", e);
      tLamports = 0;
    }
    if (tLamports < 3_000_000) {
      try {
        const potKp = loadPlayPotKeypair();
        let pLamports = 0;
        try {
          pLamports = await rpcGetBalanceLamports(potKp.publicKey.toBase58());
        } catch (e) {
          logRpcFailure("play pot fee-payer balance", e);
          feePayer = potKp;
          pLamports = -1;
        }
        if (pLamports < 0 || pLamports >= 5_000_000) {
          feePayer = potKp;
        } else {
          throw new Error(
            `Claims treasury needs SOL for fees (treasury=${(tLamports / 1e9).toFixed(4)} pot=${(pLamports / 1e9).toFixed(4)}). Top up SHTy… with ~0.15 SOL`
          );
        }
      } catch (e) {
        if (e instanceof Error && /Top up|needs SOL/i.test(e.message)) throw e;
        throw new Error(
          `Claims treasury has no SOL for fees (${(tLamports / 1e9).toFixed(4)} SOL). Send ~0.15 SOL to treasury.`
        );
      }
    }
  }

  const fromAta = await getAssociatedTokenAddress(
    mint,
    tokenAuthority.publicKey,
    false,
    TOKEN_2022_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  const toAta = await getAssociatedTokenAddress(
    mint,
    toOwner,
    true,
    TOKEN_2022_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  // Soft preflight: never fail a payout solely because balance RPC failed.
  // On-chain transfer fails safely if funds are short.
  let fromAmount: bigint | null = null;
  try {
    const fromAcc = await rpcGetTokenAccountAmount(fromAta.toBase58());
    fromAmount = fromAcc?.amount ?? null;
  } catch (e) {
    logRpcFailure(`${opts.label} preflight token balance`, e);
    console.warn(
      `[treasury] skipping ${opts.label} preflight balance check (RPC); proceeding with send`
    );
  }
  if (fromAmount != null && fromAmount < raw) {
    console.warn(
      `[treasury] ${opts.label} preflight shows insufficient $TOKENSHIT (need ${amountWhole}, have ${rawToShit(fromAmount)}); still attempting on-chain send`
    );
  }

  let destExists = false;
  try {
    const destAcc = await rpcGetTokenAccountAmount(toAta.toBase58());
    destExists = destAcc != null;
  } catch (e) {
    logRpcFailure(`${opts.label} dest ATA lookup`, e);
    // Soft: assume may need create when applyTreasuryGates is false;
    // for claims, require ATA still — but only when we positively know it is missing.
    destExists = opts.applyTreasuryGates ? true : false;
  }

  const { memoInstruction, TX_MEMO_DEFAULT } = await import("@/lib/tx-memo");
  const ix = [];
  if (!destExists) {
    // Claims: never pay ATA rent. Farmers dump 2500 SHIT then CloseAccount
    // and pocket the rent we funded. Play pot may still create ATAs.
    if (opts.applyTreasuryGates) {
      // Only hard-fail when we positively observed a missing ATA
      try {
        const again = await rpcGetTokenAccountAmount(toAta.toBase58());
        if (again == null) {
          throw new Error("recipient_needs_ata");
        }
      } catch (e) {
        if (e instanceof Error && e.message === "recipient_needs_ata") throw e;
        // RPC failed twice — proceed; transfer fails on-chain if ATA missing
        console.warn(
          `[treasury] dest ATA check inconclusive; proceeding (recipient=${opts.recipient.slice(0, 4)}…)`
        );
      }
    } else {
      ix.push(
        createAssociatedTokenAccountIdempotentInstruction(
          feePayer.publicKey,
          toAta,
          toOwner,
          mint,
          TOKEN_2022_PROGRAM_ID,
          ASSOCIATED_TOKEN_PROGRAM_ID
        )
      );
    }
  }
  ix.push(
    createTransferCheckedInstruction(
      fromAta,
      mint,
      toAta,
      tokenAuthority.publicKey,
      raw,
      decimals,
      [],
      TOKEN_2022_PROGRAM_ID
    ),
    memoInstruction(opts.memo || TX_MEMO_DEFAULT, [feePayer.publicKey])
  );

  const MAX_ATTEMPTS = opts.maxAttempts ?? 4;
  const confirmMs = opts.maxConfirmMs ?? 45_000;
  let lastErr: Error | null = null;
  const triedSigs: string[] = [];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const latest = await rpcGetLatestBlockhash("confirmed");
      const tx = new Transaction().add(...ix);
      tx.feePayer = feePayer.publicKey;
      tx.recentBlockhash = latest.blockhash;
      if (feePayer.publicKey.equals(tokenAuthority.publicKey)) {
        tx.sign(tokenAuthority);
      } else {
        tx.sign(feePayer, tokenAuthority);
      }

      const rawTx = tx.serialize();
      const rawBase64 = Buffer.from(rawTx).toString("base64");
      const knownSig = tx.signature
        ? encodeSigBase58(tx.signature)
        : undefined;

      const { signature } = await broadcastRawTransaction(rawBase64, {
        signature: knownSig,
        maxProviders: 4,
      });
      triedSigs.push(signature);

      const status = await confirmSignatureFailover(
        signature,
        latest.lastValidBlockHeight,
        confirmMs
      );

      if (status === "confirmed") {
        return { signature, amount: amountWhole };
      }

      if (status === "failed") {
        throw new Error(`${opts.label} send failed on-chain (${signature})`);
      }

      // timeout/expired — if any tried sig landed, return it
      for (const sig of triedSigs) {
        try {
          const statuses = await rpcGetSignatureStatuses([sig]);
          const v = statuses[0];
          if (
            v &&
            !v.err &&
            (v.confirmationStatus === "confirmed" ||
              v.confirmationStatus === "finalized" ||
              v.confirmationStatus === "processed")
          ) {
            return { signature: sig, amount: amountWhole };
          }
        } catch {
          /* */
        }
      }

      if (attempt === MAX_ATTEMPTS && triedSigs.length) {
        return {
          signature: triedSigs[triedSigs.length - 1]!,
          amount: amountWhole,
        };
      }

      lastErr = new Error(
        `Signature ${signature} ${status === "expired" ? "expired" : "confirm timeout"} (attempt ${attempt}/${MAX_ATTEMPTS})`
      );
      await sleep(300 * attempt);
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      for (const sig of triedSigs) {
        try {
          const statuses = await rpcGetSignatureStatuses([sig]);
          const v = statuses[0];
          if (v && !v.err && v.confirmationStatus) {
            return { signature: sig, amount: amountWhole };
          }
        } catch {
          /* */
        }
      }
      if (/insufficient|0x1|no SOL|top up|recipient_needs_ata/i.test(lastErr.message)) {
        break;
      }
      await sleep(400 * attempt);
    }
  }

  throw lastErr || new Error(`${opts.label} send failed after retries`);
}
