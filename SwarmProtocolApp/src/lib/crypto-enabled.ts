/**
 * Core has no crypto of its own: screens that involve wallets or chains show
 * only for orgs that installed a mod tagged "crypto" in the Market. The value
 * comes from components/wallet-mod-host.tsx.
 */
"use client";

import { createContext, useContext } from "react";
import { SKILL_REGISTRY, type OwnedItem } from "@/lib/skills";

export const CryptoContext = createContext<boolean | null>(false);

/** Null while we're still finding out. Treat that as off, unless you'd rather show a spinner. */
export const useCryptoEnabled = (): boolean | null => useContext(CryptoContext);

export function hasCryptoMod(owned: Pick<OwnedItem, "skillId" | "enabled">[]): boolean {
  const on = new Set(owned.filter((i) => i.enabled).map((i) => i.skillId));
  return SKILL_REGISTRY.some((s) => on.has(s.id) && s.tags.includes("crypto"));
}
