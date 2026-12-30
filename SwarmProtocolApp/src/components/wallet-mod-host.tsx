/**
 * Tells the dashboard whether the org has any crypto mod (useCryptoEnabled),
 * and runs the crypto-wallet mod for orgs that installed that one, sharing its
 * wallet. The runtime sits beside the page, not around it, so
 * installing, loading or crashing it never remounts what the user is doing.
 */
"use client";

import { Component, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { useOrg } from "@/contexts/OrgContext";
import { CryptoContext, hasCryptoMod } from "@/lib/crypto-enabled";
import { clientMods } from "@/lib/mods/generated/client";
import { getOwnedItems } from "@/lib/skills";
import { WALLET_MOD_ID, WalletContext, type WalletSnapshot } from "@/lib/wallet";
import type { WalletRuntimeProps } from "@/lib/wallet/types";

class SilentBoundary extends Component<{ children: ReactNode; onError: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: Error) {
    console.error("[wallet] Wallet mod crashed:", err);
    this.props.onError();
  }
  render() { return this.state.failed ? null : this.props.children; }
}

interface Installed { orgId: string; wallet: boolean; crypto: boolean }

/** Null until known. Off if it can't be checked. */
function useCryptoMods(orgId: string | undefined): Installed | null {
  const [installed, setInstalled] = useState<Installed | null>(null);
  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    const check = () =>
      getOwnedItems(orgId)
        .then((items) => {
          if (!cancelled) setInstalled({ orgId, wallet: items.some((i) => i.skillId === WALLET_MOD_ID && i.enabled), crypto: hasCryptoMod(items) });
        })
        .catch((err) => {
          console.error("[wallet] Couldn't check which crypto mods are installed:", err);
          // Keep what we knew about this org, if anything.
          if (!cancelled) setInstalled((prev) => (prev?.orgId === orgId ? prev : { orgId, wallet: false, crypto: false }));
        });
    check();
    window.addEventListener("swarm-inventory-changed", check);
    return () => {
      cancelled = true;
      window.removeEventListener("swarm-inventory-changed", check);
    };
  }, [orgId]);
  return installed && installed.orgId === orgId ? installed : null;
}

export function WalletModHost({ children }: { children: ReactNode }) {
  const { currentOrg } = useOrg();
  const mods = useCryptoMods(currentOrg?.id);
  const installed = mods?.wallet ?? false;
  const [Runtime, setRuntime] = useState<ComponentType<WalletRuntimeProps> | null>(null);
  const [snapshot, setSnapshot] = useState<WalletSnapshot | null>(null);

  useEffect(() => {
    if (!installed) return;
    let cancelled = false;
    clientMods[WALLET_MOD_ID]?.()
      .then((mod) => { if (!cancelled) setRuntime(() => mod.default.wallet ?? null); })
      .catch((err) => console.error("[wallet] Wallet mod failed to load:", err));
    return () => {
      cancelled = true;
      setSnapshot(null);
    };
  }, [installed]);

  return (
    <WalletContext.Provider value={installed ? snapshot : null}>
      <CryptoContext.Provider value={currentOrg ? mods?.crypto ?? null : false}>{children}</CryptoContext.Provider>
      {installed && Runtime && (
        <SilentBoundary onError={() => setSnapshot(null)}><Runtime onChange={setSnapshot} /></SilentBoundary>
      )}
    </WalletContext.Provider>
  );
}
