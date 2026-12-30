/** The Market's Crypto badge, and which built-in items carry the tag behind it. */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/lib/firebase", () => ({ db: {}, auth: {}, storage: {} }));

import { MarketItemCard } from "@/components/market/market-item-card";
import { SKILL_REGISTRY } from "@/lib/skills";

const noop = () => {};
const card = (id: string) =>
  render(<MarketItemCard item={SKILL_REGISTRY.find((s) => s.id === id)!} busy={false} onGet={noop} onRemove={noop} onSubscribe={noop} onCancelSub={noop} />);

describe("Crypto tag", () => {
  it("is on every crypto item and nothing else", () => {
    expect(SKILL_REGISTRY.filter((s) => s.tags.includes("crypto")).map((s) => s.id).sort()).toEqual([
      "blockchain-tools", "crypto-wallet", "ethereum", "hyperliquid-trading", "polymarket-trading",
      "robinhood-trading", "solana-settlement", "tagem-wallet", "tempo-settlement",
    ]);
  });
  it("shows on the card", () => {
    card("ethereum");
    expect(screen.getByText("Crypto")).toBeInTheDocument();
  });
  it("stays off other cards", () => {
    card("opengym");
    expect(screen.queryByText("Crypto")).toBeNull();
  });
});
