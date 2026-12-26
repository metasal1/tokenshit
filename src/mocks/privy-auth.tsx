"use client";

/**
 * Dev/CI stub when NEXT_PUBLIC_SKIP_PRIVY=1 — satisfies Privy hooks/providers
 * so layout screenshots can run without a real Privy app ID.
 */
import React, { createContext, useContext, useMemo } from "react";

type StubPrivy = {
  ready: boolean;
  authenticated: boolean;
  user: null;
  login: () => Promise<void>;
  logout: () => Promise<void>;
  getAccessToken: () => Promise<string | null>;
  linkTwitter: () => Promise<void>;
  linkGithub: () => Promise<void>;
  connectWallet: () => Promise<void>;
};

const Ctx = createContext<StubPrivy | null>(null);

const stub: StubPrivy = {
  ready: true,
  authenticated: false,
  user: null,
  login: async () => {},
  logout: async () => {},
  getAccessToken: async () => null,
  linkTwitter: async () => {},
  linkGithub: async () => {},
  connectWallet: async () => {},
};

export function PrivyProvider({
  children,
}: {
  appId?: string;
  config?: unknown;
  children: React.ReactNode;
}) {
  const value = useMemo(() => stub, []);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePrivy(): StubPrivy {
  return useContext(Ctx) || stub;
}

export function useLogin() {
  return { login: stub.login };
}

export function useLogout() {
  return { logout: stub.logout };
}

export function useConnectWallet() {
  return { connectWallet: stub.connectWallet };
}

export function useLoginWithOAuth() {
  return {
    initOAuth: async () => {},
    state: { status: "initial" as const },
  };
}

export function useFundWallet() {
  return { fundWallet: async () => {} };
}

export type User = null;

export default { PrivyProvider, usePrivy };
