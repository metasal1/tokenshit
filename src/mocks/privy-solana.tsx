"use client";

export function toSolanaWalletConnectors(_opts?: {
  shouldAutoConnect?: boolean;
}) {
  return [];
}

export function useWallets() {
  return { wallets: [] as { address: string }[], ready: true };
}

export function useSignMessage() {
  return { signMessage: async () => ({ signature: "" }) };
}

export function useSignTransaction() {
  return { signTransaction: async () => ({}) };
}

export function useSignAndSendTransaction() {
  return { signAndSendTransaction: async () => ({ signature: "" }) };
}

export function useSendTransaction() {
  return { sendTransaction: async () => ({ signature: "" }) };
}

export function useExportWallet() {
  return { exportWallet: async () => {} };
}

export function useCreateWallet() {
  return { createWallet: async () => ({}) };
}

export function useFundWallet() {
  return { fundWallet: async () => {} };
}

export function useConnectWallet() {
  return { connectWallet: async () => {} };
}

export function useSolanaFundingPlugin() {
  return null;
}

export function useFundSolanaWallet() {
  return { fundWallet: async () => {} };
}

export default {
  toSolanaWalletConnectors,
  useWallets,
  useSignMessage,
  useSignTransaction,
  useSignAndSendTransaction,
  useSendTransaction,
  useCreateWallet,
};
