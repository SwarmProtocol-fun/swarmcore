/** Core screens show no crypto unless the org has a crypto mod. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CryptoContext } from "@/lib/crypto-enabled";

vi.mock("@/components/featured-strip", () => ({ FeaturedStrip: () => null }));

import DiscoverPage from "@/app/(dashboard)/discover/page";
import { AgentStandingCard } from "@/components/agent-standing-card";

const respond = (body: unknown) =>
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => body })));

const standing = (bond: unknown, bondRequiredUsd = 25) => ({
  standing: { provisional: true, grandfathered: false, requirements: [{ key: "bond", label: "$25 USDC bond posted", met: !!bond }] },
  bond, retiredAt: null, bondRequiredUsd, bondTreasury: "Treasury111", ownerWallet: null,
  ownerHumanVerified: true, ownerQuota: { maxActiveAgents: 5, maxNewPerDay: 2 },
});
const card = (on: boolean) => render(
  <CryptoContext.Provider value={on}><AgentStandingCard agentId="a" orgId="o" isOwner /></CryptoContext.Provider>,
);

beforeEach(() => { vi.unstubAllGlobals(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("agent bond", () => {
  it("explains the requirement without USDC steps when crypto is off", async () => {
    respond(standing(null));
    card(false);
    await screen.findByText(/refundable deposit/);
    expect(document.body.textContent).not.toMatch(/USDC|Solana/);
    expect(screen.queryByPlaceholderText("Sending wallet address")).toBeNull();
  });
  it("shows the USDC steps when crypto is on", async () => {
    respond(standing(null));
    card(true);
    await screen.findByPlaceholderText("Sending wallet address");
  });
  it.each([25, 0])("keeps the refund available for a posted bond when crypto is off and $%i is required", async (required) => {
    respond(standing({ status: "posted", amountUsd: 25, postedByWallet: "Wallet1111111111" }, required));
    card(false);
    await screen.findByText(/Retire agent/);
  });
});

describe("Discover", () => {
  const agents = { total: 1, agents: [{ agentId: "a", name: "Ada", type: "Research", status: "online", capabilities: [], wallets: [{ address: "So1anaAddress123", chain: "solana" }] }] };
  it.each([[false, 0], [true, 1]])("crypto %s shows %i wallet rows", async (on, count) => {
    respond(agents);
    render(<CryptoContext.Provider value={on}><DiscoverPage /></CryptoContext.Provider>);
    await screen.findByText(/Ada/);
    expect(screen.queryAllByText("1 wallet")).toHaveLength(count);
  });
});
