/** /login: the email and SMS code flows, with only the Magic and Firebase SDKs and fetch mocked. */
import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const m = vi.hoisted(() => ({
  session: { authenticated: false, loading: false, refresh: vi.fn() },
  search: new URLSearchParams(),
  replace: vi.fn(),
  sendEmail: vi.fn(),
  sendSms: vi.fn(),
  magicLogout: vi.fn(),
  customToken: vi.fn(),
}));
vi.mock("magic-sdk", () => ({
  Magic: class { auth = { loginWithEmailOTP: m.sendEmail, loginWithSMS: m.sendSms }; user = { logout: m.magicLogout }; },
}));
vi.mock("firebase/auth", () => ({ signInWithCustomToken: m.customToken }));
vi.mock("@/lib/firebase", () => ({ auth: {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: m.replace }), useSearchParams: () => m.search }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("@/contexts/SessionContext", () => ({ useSession: () => m.session }));

import LoginPage from "../login/page";
import { countryOptions, guessCountry, needsCountry, parseIdentifier } from "@/lib/auth/login";

/** Stands in for Magic's PromiEvent: a promise for the token that also carries events. */
function login(kind: "email" | "sms") {
  const listeners = new Map<string, Array<() => void>>();
  let resolve!: (token: string) => void, reject!: (err: unknown) => void;
  const fire = (event: string) => { listeners.get(event)?.splice(0).forEach((fn) => fn()); };
  const flow = Object.assign(new Promise<string>((res, rej) => { resolve = res; reject = rej; }), {
    once: (event: string, fn: () => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), fn]);
      if (event === `${kind}-otp-sent`) queueMicrotask(() => fire(event));
    },
    emit: vi.fn((event: string, code?: string) => {
      if (event !== `verify-${kind}-otp`) return;
      if (code === "123456") resolve("did-token");
      else fire(`invalid-${kind}-otp`);
    }),
  });
  return { flow, resolve, reject };
}
const fetchMock = vi.fn();
const enter = (label: RegExp, value: string, button: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: button }));
};
let emails: ReturnType<typeof login>[];
let texts: ReturnType<typeof login>[];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_MAGIC_PUBLISHABLE_KEY", "pk_live_test");
  m.session = { authenticated: false, loading: false, refresh: vi.fn() };
  m.search = new URLSearchParams();
  emails = [];
  texts = [];
  m.sendEmail.mockImplementation(() => { emails.push(login("email")); return emails.at(-1)!.flow; });
  m.sendSms.mockImplementation(() => { texts.push(login("sms")); return texts.at(-1)!.flow; });
  m.magicLogout.mockResolvedValue(true);
  m.customToken.mockResolvedValue({});
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ firebaseToken: "custom" }) });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const expectSession = () =>
  waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/verify", expect.objectContaining({ body: JSON.stringify({ didToken: "did-token" }) }));
    expect(m.customToken).toHaveBeenCalledWith({}, "custom");
    expect(m.session.refresh).toHaveBeenCalled();
    expect(m.magicLogout).toHaveBeenCalled();
  });

describe("parseIdentifier", () => {
  it("tells emails from phone numbers", () => {
    expect(parseIdentifier(" Me@Example.com ", "US")).toEqual({ kind: "email", value: "me@example.com" });
    expect(parseIdentifier("+1 (415) 555-0123", "US")).toEqual({ kind: "phone", value: "+14155550123" });
  });
  it.each([
    ["(415) 555-0123", "US", "+14155550123"],
    ["1 415 555 0123", "US", "+14155550123"],
    ["07400 123456", "GB", "+447400123456"],
    ["98765 43210", "IN", "+919876543210"],
    ["+44 7400 123456", "US", "+447400123456"],
  ] as const)("reads %s typed in %s", (input, country, value) => {
    expect(parseIdentifier(input, country)).toEqual({ kind: "phone", value });
  });
  it.each([["", /Enter your/], ["me@", /doesn't look right/], ["41555", /phone number doesn't look right/], ["bob", /email address or a phone/]])(
    "explains what's wrong with %j", (input, message) => expect(() => parseIdentifier(input, "US")).toThrow(message));
});

describe("country picker", () => {
  afterEach(() => vi.restoreAllMocks());
  it("is only needed for a phone number without a country code", () => {
    expect(["415", "(415) 555"].map(needsCountry)).toEqual([true, true]);
    expect(["", "41", "+1415", "415@example.com", "bob"].map(needsCountry)).toEqual([false, false, false, false, false]);
  });
  it("starts from the browser's region, or the US without one", () => {
    const languages = vi.spyOn(navigator, "languages", "get");
    languages.mockReturnValue(["en", "en-GB"]);
    expect(guessCountry()).toBe("GB");
    languages.mockReturnValue(["en"]);
    expect(guessCountry()).toBe("US");
  });
  it("names countries in plain words", () => {
    expect(countryOptions()).toContainEqual({ code: "US", label: "United States (+1)" });
  });
});

describe("login page", () => {
  it("signs in with an emailed code", async () => {
    render(<LoginPage />);
    enter(/email or phone/i, "me@example.com", "Continue");
    expect(await screen.findByText(/emailed a 6-digit code to me@example.com/)).toBeInTheDocument();
    expect(m.sendEmail).toHaveBeenCalledWith({ email: "me@example.com", showUI: false });
    fireEvent.change(screen.getByLabelText(/6-digit code/i), { target: { value: "123456" } });
    await expectSession();
    expect(emails[0].flow.emit).toHaveBeenCalledWith("verify-email-otp", "123456");
  });

  it("cancels the login when the visitor starts over", async () => {
    render(<LoginPage />);
    enter(/email or phone/i, "me@example.com", "Continue");
    await screen.findByText("Enter your code");
    fireEvent.click(screen.getByRole("button", { name: /different email/i }));
    expect(emails[0].flow.emit).toHaveBeenCalledWith("cancel");
    expect(screen.getByLabelText(/email or phone/i)).toBeInTheDocument();
  });

  it.each([[-32603, "Try your email instead"], [-10002, "Too many attempts"]])("explains a text that can't be sent (%s)", async (code, message) => {
    render(<LoginPage />);
    m.sendSms.mockImplementation(() => { const l = login("email"); l.reject(Object.assign(new Error("raw"), { code })); return l.flow; });
    enter(/email or phone/i, "415 555 0123", "Continue");
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });

  it("says so when login has no key", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_MAGIC_PUBLISHABLE_KEY", "");
    const { sendCode } = await import("@/lib/auth/login");
    await expect(sendCode({ kind: "email", value: "me@example.com" })).rejects.toThrow("isn't set up");
  });

  it("signs in with a texted code, after a wrong one", async () => {
    render(<LoginPage />);
    enter(/email or phone/i, "+1 415 555 0123", "Continue");
    expect(await screen.findByText("Enter your code")).toBeInTheDocument();
    expect(m.sendSms).toHaveBeenCalledWith({ phoneNumber: "+14155550123", showUI: false });
    enter(/6-digit code/i, "000000", "Sign in");
    expect(await screen.findByRole("alert")).toHaveTextContent("That code isn't right");
    enter(/6-digit code/i, "123456", "Sign in");
    await expectSession();
  });

  it("texts a number typed without a country code, in the country picked", async () => {
    render(<LoginPage />);
    expect(screen.queryByLabelText("Country")).toBeNull();
    fireEvent.change(screen.getByLabelText(/email or phone/i), { target: { value: "07400 123456" } });
    fireEvent.change(screen.getByLabelText("Country"), { target: { value: "GB" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/\+44 7400 123456/)).toBeInTheDocument();
    expect(m.sendSms).toHaveBeenCalledWith({ phoneNumber: "+447400123456", showUI: false });
  });

  it("signs in once, without a click, when the last digit is in", async () => {
    render(<LoginPage />);
    enter(/email or phone/i, "415 555 0123", "Continue");
    await screen.findByText("Enter your code");
    fireEvent.change(screen.getByLabelText(/6-digit code/i), { target: { value: "123 45" } });
    expect(texts[0].flow.emit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/6-digit code/i), { target: { value: "123 456" } });
    await expectSession();
    expect(texts[0].flow.emit).toHaveBeenCalledTimes(1);
    expect(texts[0].flow.emit).toHaveBeenCalledWith("verify-sms-otp", "123456");
  });

  it.each([["me@example.com", "Enter your code", m.sendEmail], ["415 555 0123", "Enter your code", m.sendSms]])(
    "can send again to %s after a short wait", async (id, heading, send) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        render(<LoginPage />);
        enter(/email or phone/i, id, "Continue");
        await screen.findByText(heading);
        expect(screen.queryByRole("button", { name: /send it again/i })).toBeNull();
        await act(async () => {}); // let the wait start
        act(() => { vi.advanceTimersByTime(30_000); });
        fireEvent.click(screen.getByRole("button", { name: /send it again/i }));
        await waitFor(() => expect(screen.queryByRole("button", { name: /send it again/i })).toBeNull());
        expect(send).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

  it("starts over when our server refuses the sign-in", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: "Too many login attempts. Please try again later." }) });
    render(<LoginPage />);
    enter(/email or phone/i, "+14155550123", "Continue");
    await screen.findByText("Enter your code");
    enter(/6-digit code/i, "123456", "Sign in");
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many login attempts");
    expect(screen.getByLabelText(/email or phone/i)).toBeInTheDocument();
    expect(m.magicLogout).toHaveBeenCalled();
    expect(m.session.refresh).not.toHaveBeenCalled();
  });

  it.each([["redirect=/lending", "/lending"], ["redirect=https://evil.com", "/dashboard"]])("sends a signed-in user with ?%s to %s", async (q, target) => {
    m.session.authenticated = true;
    m.search = new URLSearchParams(q);
    render(<LoginPage />);
    await waitFor(() => expect(m.replace).toHaveBeenCalledWith(target));
  });
});
