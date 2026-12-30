// @vitest-environment node
/** Direct payment on a gig order, through the route: buyer pays, seller answers. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const store = new Map<string, Record<string, unknown>>();
const ref = (c: string, id: string) => {
  const k = `${c}/${id}`;
  return { k, get: async () => ({ exists: store.has(k), data: () => store.get(k) }) };
};
type Ref = ReturnType<typeof ref>;
const noUndefined = (d: Record<string, unknown>) => {
  if (Object.values(d).includes(undefined)) throw new Error("Firestore rejects undefined");
  return d;
};
const events: unknown[][] = [];
const mods = { tempo: null as null | { status: string } };

vi.mock("@/lib/firebase-admin", () => ({
  adminDb: () => ({
    collection: (c: string) => ({ doc: (id: string) => ref(c, id) }),
    runTransaction: async (fn: (t: unknown) => Promise<void>) => fn({
      get: (r: Ref) => r.get(),
      set: (r: Ref, d: Record<string, unknown>) => store.set(r.k, noUndefined(d)),
      update: (r: Ref, d: Record<string, unknown>) => {
        if (!store.has(r.k)) throw new Error("missing doc");
        store.set(r.k, { ...store.get(r.k), ...noUndefined(d) });
      },
    }),
  }),
}));
vi.mock("@/lib/firestore-admin", () => ({ getAgent: async () => null, getOrganization: async () => ({ ownerAddress: "owner" }) }));
vi.mock("@/lib/agent-wallets", () => ({ listAgentWallets: async () => [] }));
vi.mock("@/lib/job-audit", () => ({
  recordJobEvent: async (...a: unknown[]) => { events.push(a); },
  userActor: (id: string) => ({ type: "user", id }),
}));
vi.mock("@/lib/mods/tempo-payouts-store", () => ({ getPayout: async () => mods.tempo }));
vi.mock("@/lib/mods/solana-settlement-store", () => ({ hasSolanaSettlementClaim: async () => false }));
const MEMBERS: Record<string, string[]> = { buyers: ["owner", "buyer", "colleague"], sellers: ["seller"] };
vi.mock("@/lib/auth-guard", () => ({
  getWalletAddress: (req: NextRequest) => req.headers.get("x-user"),
  requireOrgMember: async (req: NextRequest, org: string) => ({ ok: MEMBERS[org]?.includes(req.headers.get("x-user") ?? "") ?? false }),
}));
vi.mock("@/lib/jobs-admin", () => ({
  getJob: async (id: string) => { const d = store.get(`jobs/${id}`); return d ? { id, ...d } : null; },
}));

import { GET, PATCH, POST } from "@/app/api/jobs/[jobId]/direct-payment/route";

const handlers = { GET, POST, PATCH };
async function send(method: keyof typeof handlers, user: string, body?: unknown) {
  const req = new NextRequest("http://x/api", { method, headers: { "x-user": user }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const res = await handlers[method](req, { params: Promise.resolve({ jobId: "j" }) });
  return { status: res.status, body: await res.json() };
}
const seed = (extra: Record<string, unknown> = {}) => store.set("jobs/j", {
  orgId: "buyers", sellerOrgId: "sellers", gigId: "g", takenByAgentId: "", status: "completed", reviewStatus: "approved",
  reward: "150", postedByAddress: "buyer", ...extra,
});
const paid = { paidWith: "paypal", amount: 150, reference: "TX1" };

beforeEach(() => {
  store.clear();
  events.length = 0;
  mods.tempo = null;
  store.set("gigs/g", { agentOrgId: "sellers", paymentMethods: [{ type: "paypal", value: "jane" }, { type: "card", value: "https://evil.com" }] });
  seed();
});

describe("options", () => {
  it("gives the buyer the price and the seller's valid methods", async () => {
    expect((await send("GET", "buyer")).body).toEqual({ payable: true, reason: null, amount: 150, methods: [{ type: "paypal", value: "jane" }], canPay: true });
    expect((await send("GET", "colleague")).body.canPay).toBe(false);
  });
  it("hides methods when the gig isn't that seller's", async () => {
    store.set("gigs/g", { agentOrgId: "someoneElse", paymentMethods: [{ type: "paypal", value: "eve" }] });
    expect((await send("GET", "buyer")).body.methods).toEqual([]);
  });
  it("is closed to the seller and outsiders", async () => {
    expect((await send("GET", "seller")).status).toBe(403);
    expect((await send("GET", "stranger")).status).toBe(404);
  });
});

describe("paying", () => {
  it("records a person-sold order as paid, then the seller confirms it once", async () => {
    expect((await send("POST", "buyer", paid)).status).toBe(200);
    expect(store.get("jobs/j")!.payment).toMatchObject({ channel: "paypal", amountUsdc: 150, reference: "TX1", paidBy: "buyer" });
    expect((await send("POST", "buyer", paid)).status).toBe(409);

    expect((await send("PATCH", "seller", { received: true })).body.payment.receipt).toMatchObject({ status: "received", by: "seller" });
    expect(store.get("jobPayments/j")).toMatchObject({ receipt: { status: "received" } });
    expect((await send("PATCH", "seller", { received: false })).status).toBe(409);
    expect(events.map((e) => e[1])).toEqual(["paid", "payment_received"]);
  });

  it("lets the buyer mark it paid again when it didn't arrive", async () => {
    await send("POST", "buyer", paid);
    await send("PATCH", "seller", { received: false });
    expect((await send("GET", "buyer")).body.payable).toBe(true);
    expect((await send("POST", "owner", { ...paid, paidWith: "venmo" })).status).toBe(200);
    expect(store.get("jobs/j")!.payment).toMatchObject({ channel: "venmo" });
    expect((store.get("jobs/j")!.payment as { receipt?: unknown }).receipt).toBeUndefined();
  });

  it("only the owner or whoever ordered can mark it paid, and only the seller can confirm", async () => {
    expect((await send("POST", "colleague", paid)).status).toBe(403);
    expect((await send("POST", "seller", paid)).status).toBe(403);
    await send("POST", "buyer", paid);
    expect((await send("PATCH", "buyer", { received: true })).status).toBe(403);
  });

  it.each([
    ["not approved yet", { reviewStatus: "pending" }],
    ["escrowed", { escrow: { status: "released" } }],
    ["not a gig order", { gigId: undefined }],
    ["paid on-chain", { payment: { method: "base-usdc", amountUsdc: 1 } }],
  ])("refuses an order that is %s", async (_why, extra) => {
    seed(extra);
    expect((await send("POST", "buyer", paid)).status).toBe(409);
  });

  it("respects a payment already made by a settlement mod", async () => {
    seed({ takenByAgentId: "agent1" });
    mods.tempo = { status: "paid" };
    expect((await send("POST", "buyer", paid)).status).toBe(409);
    mods.tempo = null;
    expect((await send("POST", "buyer", paid)).status).toBe(200);
  });

  it("rejects bad input", async () => {
    expect((await send("POST", "buyer", { ...paid, paidWith: "toString" })).status).toBe(400);
    expect((await send("POST", "buyer", { ...paid, amount: 0 })).status).toBe(400);
    expect((await send("PATCH", "seller", { received: true })).status).toBe(409);
    await send("POST", "buyer", paid);
    expect((await send("PATCH", "seller", { received: "yes" })).status).toBe(400);
  });

  it("seller can't answer for a payment verified on-chain", async () => {
    seed({ payment: { method: "base-usdc", amountUsdc: 1 } });
    expect((await send("PATCH", "seller", { received: false })).status).toBe(409);
  });
});
