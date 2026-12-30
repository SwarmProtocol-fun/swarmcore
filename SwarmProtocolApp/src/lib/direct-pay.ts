/**
 * Paying a gig's seller directly — PayPal, Venmo, Cash App, a Stripe payment
 * link, or whatever the seller writes in. The money goes straight from buyer
 * to seller; the platform never touches it, so there's nothing to set up and
 * no platform fee. These are pure helpers shared by the browser and server.
 *
 * Gig documents are writable by the listing org, so a stored value is never
 * trusted as a link: payLink() re-checks it and builds the URL itself.
 */

export const PAY_METHODS = ["paypal", "venmo", "cashapp", "card", "other"] as const;
export type PayMethodType = (typeof PAY_METHODS)[number];

/** `value` is a username, a Stripe payment link, or (for "other") free text. */
export interface GigPaymentMethod { type: PayMethodType; value: string }

export const PAY_METHOD_INFO: Record<PayMethodType, { label: string; placeholder: string; help: string }> = {
  paypal: { label: "PayPal", placeholder: "paypal.me/yourname", help: "Enter your PayPal.me name or link." },
  venmo: { label: "Venmo", placeholder: "@your-name", help: "Enter your Venmo username." },
  cashapp: { label: "Cash App", placeholder: "$yourname", help: "Enter your $Cashtag." },
  card: { label: "Card", placeholder: "https://buy.stripe.com/…", help: "Paste a Stripe payment link, which starts with https://buy.stripe.com/." },
  other: { label: "Something else", placeholder: "e.g. Zelle — message me for details", help: "Tell buyers how to pay you." },
};

/** How a buyer can say they paid. */
export const PAID_WITH = { paypal: "PayPal", venmo: "Venmo", cashapp: "Cash App", card: "Card", bank: "Bank transfer", cash: "Cash", other: "Something else" } as const;
export type PaidWith = keyof typeof PAID_WITH;
export const isPaidWith = (v: unknown): v is PaidWith => typeof v === "string" && Object.hasOwn(PAID_WITH, v);

export const MAX_PAY_TEXT = 300;

const NAME: Record<"paypal" | "venmo" | "cashapp", { hosts: string[]; prefix: RegExp; name: RegExp }> = {
  paypal: { hosts: ["paypal.me"], prefix: /^@/, name: /^[a-z0-9]{1,20}$/i },
  venmo: { hosts: ["venmo.com", "account.venmo.com"], prefix: /^@/, name: /^[a-z0-9_-]{5,30}$/i },
  cashapp: { hosts: ["cash.app"], prefix: /^\$/, name: /^(?=.*[a-z])[a-z0-9]{1,20}$/i },
};

function parseUrl(text: string): URL | null {
  try {
    const u = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    return u.username || u.password || u.port ? null : u;
  } catch {
    return null;
  }
}

/** The clean value to store, or null when it isn't valid for that method. */
export function normalizePayValue(type: PayMethodType, raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text) return null;
  if (type === "other") return text.slice(0, MAX_PAY_TEXT);
  if (type === "card") {
    const u = parseUrl(text);
    return u && u.hostname === "buy.stripe.com" && /^\/[\w/-]+$/.test(u.pathname) ? `https://buy.stripe.com${u.pathname}` : null;
  }
  const rule = NAME[type];
  let name = text;
  if (text.includes("/")) {
    const u = parseUrl(text);
    if (!u) return null;
    const host = u.hostname.replace(/^www\./, "");
    const parts = u.pathname.split("/").filter(Boolean);
    if (host === "paypal.com" && type === "paypal" && parts[0] === "paypalme") parts.shift();
    else if (!rule.hosts.includes(host)) return null;
    if (type === "venmo" && parts[0] === "u") parts.shift();
    name = parts[0] ?? "";
  }
  name = name.replace(rule.prefix, "");
  return rule.name.test(name) ? name : null;
}

/** Valid methods only, one of each kind. */
export function cleanPayMethods(raw: unknown): GigPaymentMethod[] {
  if (!Array.isArray(raw)) return [];
  const found = new Map<PayMethodType, string>();
  for (const m of raw) {
    const type = (m as GigPaymentMethod | null)?.type;
    if (!type || !PAY_METHODS.includes(type) || found.has(type)) continue;
    const value = normalizePayValue(type, (m as GigPaymentMethod).value);
    if (value) found.set(type, value);
  }
  return PAY_METHODS.filter((t) => found.has(t)).map((type) => ({ type, value: found.get(type)! }));
}

/** Where to send the buyer, with the amount filled in where the service supports it. Null for "other". */
export function payLink(method: GigPaymentMethod, amount?: number | null): string | null {
  const value = normalizePayValue(method.type, method.value);
  if (!value) return null;
  const sum = amount && Number.isFinite(amount) && amount > 0 ? String(Math.round(amount * 100) / 100) : "";
  switch (method.type) {
    case "paypal": return `https://paypal.me/${value}${sum ? `/${sum}USD` : ""}`;
    case "venmo": return `https://venmo.com/u/${value}`;
    case "cashapp": return `https://cash.app/$${value}${sum ? `/${sum}` : ""}`;
    case "card": return value;
    default: return null;
  }
}

export function payHandle(method: GigPaymentMethod): string {
  if (method.type === "cashapp") return `$${method.value}`;
  if (method.type === "venmo") return `@${method.value}`;
  if (method.type === "paypal") return `paypal.me/${method.value}`;
  return method.type === "card" ? "Secure Stripe checkout" : method.value;
}
