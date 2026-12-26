/**
 * Passwordless login (client side): one identifier, an email or a phone number.
 *
 * Magic emails or texts a 6-digit code. For our app its loginWithMagicLink()
 * calls the email-code API too, so it can't be relied on to send a link.
 * The right code gives a DID token, which signInWithToken() trades for our
 * httpOnly session cookie at POST /api/auth/verify.
 */
import { signInWithCustomToken } from "firebase/auth";
import {
  getCountries, getCountryCallingCode, isSupportedCountry, parsePhoneNumberFromString, type CountryCode,
} from "libphonenumber-js/min";
import { auth } from "@/lib/firebase";

export type { CountryCode };

export type LoginIdentifier = { kind: "email"; value: string } | { kind: "phone"; value: string };

/** The browser's region, as a starting point for the country picker. */
export function guessCountry(): CountryCode {
  for (const tag of navigator.languages ?? []) {
    try {
      const { region } = new Intl.Locale(tag);
      if (region && isSupportedCountry(region)) return region;
    } catch { /* malformed tag */ }
  }
  return "US";
}

/** Every country we can text, by name, e.g. "United States (+1)". */
export function countryOptions(): { code: CountryCode; label: string }[] {
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  return getCountries()
    .map((code) => ({ code, label: `${names.of(code) ?? code} (+${getCountryCallingCode(code)})` }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** True once the text is clearly a phone number with no country code, so we need to ask for the country. */
export function needsCountry(input: string): boolean {
  return /^[\d\s().-]+$/.test(input) && input.replace(/\D/g, "").length >= 3;
}

/** Reads what the user typed. Throws an Error with a message fit to show them. */
export function parseIdentifier(input: string, country: CountryCode): LoginIdentifier {
  const text = input.trim();
  if (!text) throw new Error("Enter your email or phone number.");
  if (text.includes("@")) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw new Error("That email address doesn't look right.");
    return { kind: "email", value: text.toLowerCase() };
  }
  if (!/^\+?[\d\s().-]+$/.test(text)) throw new Error("Enter an email address or a phone number.");
  const phone = parsePhoneNumberFromString(text, country);
  if (!phone?.isPossible()) throw new Error("That phone number doesn't look right. Check the digits and the country.");
  return { kind: "phone", value: phone.number };
}

async function createMagic() {
  const key = process.env.NEXT_PUBLIC_MAGIC_PUBLISHABLE_KEY;
  if (!key) throw new Error("Sign-in isn't set up on this site yet.");
  const { Magic } = await import("magic-sdk");
  return new Magic(key);
}
let magicClient: ReturnType<typeof createMagic> | null = null;
/** Loaded on first use: only /login needs it. */
function magic() {
  return (magicClient ??= createMagic().catch((err) => {
    magicClient = null;
    throw err;
  }));
}

const TOO_MANY = "Too many attempts. Wait a few minutes and try again.";

/** What each Magic event means for the person signing in. Email and SMS name theirs differently. */
const REFUSALS = {
  "invalid-email-otp": "That code isn't right. Check it and try again.",
  "invalid-sms-otp": "That code isn't right. Check it and try again.",
  "expired-email-otp": "That code has expired. Ask for a new one.",
  "expired-sms-otp": "That code has expired. Ask for a new one.",
  "max-attempts-reached": "Too many wrong codes. Ask for a new one.",
  "login-throttled": TOO_MANY,
};

/** The parts of Magic's email and SMS logins that we use; their own types share no supertype. */
interface MagicLogin extends Promise<string | null> {
  once(event: string, listener: () => void): unknown;
  emit(event: string, code?: string): unknown;
}

export interface CodeLogin {
  /** Resolves to a DID token. Rejects on a wrong code, which can then be tried again. */
  submitCode: (code: string) => Promise<string>;
  cancel: () => void;
}

/** Resolves once the code is on its way. */
export async function sendCode({ kind, value }: LoginIdentifier): Promise<CodeLogin> {
  const { auth: magicAuth } = await magic();
  const login = (kind === "email"
    ? magicAuth.loginWithEmailOTP({ email: value, showUI: false })
    : magicAuth.loginWithSMS({ phoneNumber: value, showUI: false })) as unknown as MagicLogin;
  const token = login.then((t) => {
    if (!t) throw new Error("Sign-in failed. Please try again.");
    return t;
  });
  token.catch(() => {}); // rejects on cancel, when nobody is waiting
  const refusal = () => new Promise<never>((_, reject) => {
    for (const [event, message] of Object.entries(REFUSALS)) login.once(event, () => reject(new Error(message)));
  });
  const sent = new Promise<void>((resolve) => { login.once(kind === "email" ? "email-otp-sent" : "sms-otp-sent", resolve); });
  await Promise.race([sent, token, refusal()]);
  return {
    submitCode: (code) => {
      const answer = Promise.race([token, refusal()]);
      login.emit(kind === "email" ? "verify-email-otp" : "verify-sms-otp", code);
      return answer;
    },
    cancel: () => { login.emit("cancel"); },
  };
}

/** Trades a Magic token for our session cookie. */
export async function signInWithToken(didToken: string): Promise<void> {
  try {
    const res = await fetch("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ didToken }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || "Sign-in failed. Please try again.");
    // For client Firestore reads. SessionContext retries this if it fails.
    if (body.firebaseToken) await signInWithCustomToken(auth, body.firebaseToken).catch(() => {});
  } finally {
    // Our cookie is the session. Don't leave Magic's own 7-day one behind it.
    void magic().then((m) => m.user.logout()).catch(() => {});
  }
}

/** "+1 415 555 0123" rather than "+14155550123". */
export function formatPhone(phone: string): string {
  return parsePhoneNumberFromString(phone)?.formatInternational() ?? phone;
}

/** Magic's RPCErrorCode values worth explaining. */
const MESSAGES: Record<number, string> = {
  [-32602]: "That email or phone number doesn't look right.",
  [-10001]: "That code has expired. Ask for a new one.",
  [-10002]: TOO_MANY,
  [-10010]: "We can't send messages to that address. Try another one.",
  [-10011]: "That email or phone number isn't allowed to sign in here.",
  [-10031]: "Too many wrong codes. Ask for a new one.",
  [-10034]: "The security check failed. Reload the page and try again.",
  [-10035]: TOO_MANY,
  [-10036]: "The security check failed. Reload the page and try again.",
};

/** A message to show the user for anything thrown above. */
export function loginErrorMessage(err: unknown, fallback = "Sign-in failed. Please try again."): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (code !== undefined) return MESSAGES[Number(code)] ?? fallback;
  return err instanceof Error && err.message ? err.message : fallback;
}
