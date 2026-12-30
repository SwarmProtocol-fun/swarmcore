/** Seller payment details: what we accept, and the links buyers get. */
import { describe, expect, it } from "vitest";
import { cleanPayMethods, isPaidWith, normalizePayValue, payLink } from "@/lib/direct-pay";

describe("normalizePayValue", () => {
  it.each([
    ["paypal", "https://www.paypal.me/JaneDoe", "JaneDoe"],
    ["paypal", "paypal.me/JaneDoe/25USD", "JaneDoe"],
    ["paypal", "https://www.paypal.com/paypalme/JaneDoe", "JaneDoe"],
    ["paypal", " @JaneDoe ", "JaneDoe"],
    ["venmo", "https://venmo.com/u/jane-doe", "jane-doe"],
    ["venmo", "@jane-doe", "jane-doe"],
    ["cashapp", "$janedoe", "janedoe"],
    ["cashapp", "https://cash.app/$janedoe", "janedoe"],
    ["card", "https://buy.stripe.com/abc123?x=1", "https://buy.stripe.com/abc123"],
    ["other", " Zelle ", "Zelle"],
  ] as const)("%s: %s", (type, raw, want) => expect(normalizePayValue(type, raw)).toBe(want));

  it.each([
    ["paypal", "jane@example.com"],
    ["paypal", "https://paypal.me.evil.com/jane"],
    ["paypal", "https://evil.com/paypal.me/jane"],
    ["paypal", "https://paypal.me@evil.com/jane"],
    ["venmo", "https://evil.com/u/jane-doe"],
    ["cashapp", "$123"],
    ["card", "https://buy.stripe.com.evil.com/abc"],
    ["card", "javascript:alert(1)"],
    ["card", "https://buy.stripe.com/"],
    ["other", "  "],
    ["paypal", 5],
  ] as const)("rejects %s: %s", (type, raw) => expect(normalizePayValue(type, raw)).toBeNull());
});

describe("payLink", () => {
  it("fills in the amount where the service supports it", () => {
    expect(payLink({ type: "paypal", value: "Jane" }, 49.5)).toBe("https://paypal.me/Jane/49.5USD");
    expect(payLink({ type: "cashapp", value: "jane" }, 50)).toBe("https://cash.app/$jane/50");
    expect(payLink({ type: "venmo", value: "jane-doe" }, 50)).toBe("https://venmo.com/u/jane-doe");
    expect(payLink({ type: "paypal", value: "Jane" }, null)).toBe("https://paypal.me/Jane");
  });
  it("never links a tampered stored value", () => {
    expect(payLink({ type: "card", value: "https://evil.com/pay" }, 50)).toBeNull();
    expect(payLink({ type: "other", value: "https://evil.com" }, 50)).toBeNull();
  });
});

it("cleanPayMethods drops junk, bad values and duplicates", () => {
  expect(cleanPayMethods([null, { type: "wat", value: "x" }, { type: "venmo", value: "!" }, { type: "cashapp", value: "$jane" }, { type: "cashapp", value: "$other" }]))
    .toEqual([{ type: "cashapp", value: "jane" }]);
  expect(cleanPayMethods(undefined)).toEqual([]);
});

it("isPaidWith ignores inherited keys", () => {
  expect(isPaidWith("paypal")).toBe(true);
  expect(isPaidWith("toString")).toBe(false);
});
