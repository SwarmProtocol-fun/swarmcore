/** The payment card on a gig order, from both sides. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({ getDirectPayOptions: vi.fn(), markOrderPaid: vi.fn(), answerDirectPayment: vi.fn() }));
vi.mock("@/lib/jobs-client", () => api);

import { DirectPayCard } from "../direct-pay-card";
import type { JobPayment } from "@/lib/firestore";

const payment: JobPayment = { method: "offplatform", channel: "paypal", amountUsdc: 150, paidBy: "buyer", paidAt: 1 };
const options = { payable: true, reason: null, amount: 150, canPay: true, methods: [{ type: "paypal", value: "jane" }, { type: "other", value: "Zelle too" }] };
const card = (props: Partial<Parameters<typeof DirectPayCard>[0]> = {}) => {
  const onChange = vi.fn();
  render(<DirectPayCard jobId="j" side="buyer" sellerName="Jane" onChange={onChange} {...props} />);
  return onChange;
};

beforeEach(() => { vi.clearAllMocks(); api.getDirectPayOptions.mockResolvedValue(options); });

describe("buyer", () => {
  it("links to the seller's PayPal, then marks it paid", async () => {
    api.markOrderPaid.mockResolvedValue(payment);
    const onChange = card();
    const link = (await screen.findByText("Pay with PayPal")).closest("a")!;
    expect(link.getAttribute("href")).toBe("https://paypal.me/jane/150USD");
    expect(screen.getByText("Zelle too")).toBeTruthy();
    const button = screen.getByText("I've paid").closest("button")!;
    expect(button.disabled).toBe(true);
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    fireEvent.click(button);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(payment));
    expect(api.markOrderPaid).toHaveBeenCalledWith("j", { paidWith: "paypal", amount: 150, reference: "" });
  });
  it("still works when the seller listed no methods", async () => {
    api.getDirectPayOptions.mockResolvedValue({ ...options, methods: [] });
    card();
    expect(await screen.findByText(/hasn't said how to pay them/)).toBeTruthy();
    expect(screen.getByText("I've paid")).toBeTruthy();
  });
  it("waits for the seller once paid, and reopens if it didn't arrive", async () => {
    card({ payment });
    expect(screen.getByText("Waiting for the seller to confirm")).toBeTruthy();
    expect(api.getDirectPayOptions).not.toHaveBeenCalled();
    card({ payment: { ...payment, receipt: { status: "not_received", by: "s", at: 2 } } });
    expect(await screen.findByText("I've paid")).toBeTruthy();
  });
});

describe("seller", () => {
  it("confirms the money arrived", async () => {
    const done = { ...payment, receipt: { status: "received", by: "s", at: 2 } };
    api.answerDirectPayment.mockResolvedValue(done);
    const onChange = card({ side: "seller", payment });
    fireEvent.click(screen.getByText("Yes, I got it"));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(done));
    expect(api.answerDirectPayment).toHaveBeenCalledWith("j", true);
  });
  it("has nothing left to do once confirmed", () => {
    card({ side: "seller", payment: { ...payment, receipt: { status: "received", by: "s", at: 2 } } });
    expect(screen.getByText("You've been paid")).toBeTruthy();
    expect(screen.queryByText("Yes, I got it")).toBeNull();
  });
});
