/** /login: signing in, creating an account and resetting a password, with only fetch mocked. */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const m = vi.hoisted(() => ({
  session: { authenticated: false, loading: false, refresh: vi.fn() },
  search: new URLSearchParams(),
  replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: m.replace }), useSearchParams: () => m.search }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("@/contexts/SessionContext", () => ({ useSession: () => m.session }));

import LoginPage from "../login/page";

const fetchMock = vi.fn();
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const refuse = (error: string) => fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ error }) });
const calls = () => fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)]);

beforeEach(() => {
  vi.clearAllMocks();
  m.session = { authenticated: false, loading: false, refresh: vi.fn() };
  m.search = new URLSearchParams();
  fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

// The show-password button is labelled "Show password", so match the field alone.
const passwordField = () => document.getElementById("login-password") as HTMLInputElement;
const typePassword = (value: string) => fireEvent.change(passwordField(), { target: { value } });

describe("signing in", () => {
  it("sends the email and password, then loads the session", async () => {
    render(<LoginPage />);
    type("Email", "me@example.com");
    typePassword("hunter2222");
    click("Sign in");
    await waitFor(() => expect(m.session.refresh).toHaveBeenCalled());
    expect(calls()).toEqual([["/api/auth/login", { email: "me@example.com", password: "hunter2222" }]]);
  });

  it("shows the server's message and stays put", async () => {
    refuse("That email and password don't match.");
    render(<LoginPage />);
    type("Email", "me@example.com");
    typePassword("wrong");
    click("Sign in");
    expect((await screen.findByRole("alert")).textContent).toMatch(/don't match/);
    expect(m.session.refresh).not.toHaveBeenCalled();
  });

  it("explains a dropped connection", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<LoginPage />);
    type("Email", "me@example.com");
    typePassword("hunter2222");
    click("Sign in");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Check your connection/);
  });

  it("goes where they were headed, but never off-site", () => {
    m.session.authenticated = true;
    m.search = new URLSearchParams({ redirect: "/jobs" });
    const { unmount } = render(<LoginPage />);
    expect(m.replace).toHaveBeenCalledWith("/jobs");
    unmount();
    m.search = new URLSearchParams({ redirect: "https://evil.com" });
    render(<LoginPage />);
    expect(m.replace).not.toHaveBeenCalledWith("https://evil.com");
  });
});

describe("new account and forgotten password", () => {
  const start = (button: RegExp, submit: string) => {
    render(<LoginPage />);
    click(button);
    type("Email", "me@example.com");
    typePassword("long enough");
    click(submit);
  };

  it.each([[/new here/i, "Create account"], [/forgot/i, "Email me a code"]])("%s: emails a code, and signs in on the last digit", async (button, submit) => {
    start(button, submit);
    await screen.findByText("Check your email");
    type(/6-digit code/, "12345a");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    type(/6-digit code/, "123456");
    await waitFor(() => expect(m.session.refresh).toHaveBeenCalled());
    expect(calls()).toEqual([
      ["/api/auth/code", { email: "me@example.com" }],
      ["/api/auth/set-password", { email: "me@example.com", code: "123456", password: "long enough" }],
    ]);
  });

  it("asks for a longer password before sending anything", async () => {
    render(<LoginPage />);
    click(/new here/i);
    type("Email", "me@example.com");
    typePassword("short");
    click("Create account");
    expect((await screen.findByRole("alert")).textContent).toMatch(/at least 8/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lets them fix a wrong code", async () => {
    start(/new here/i, "Create account");
    await screen.findByText("Check your email");
    refuse("That code isn't right.");
    type(/6-digit code/, "111111");
    expect((await screen.findByRole("alert")).textContent).toMatch(/isn't right/);
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).not.toBeDisabled());
    type(/6-digit code/, "222222");
    await waitFor(() => expect(m.session.refresh).toHaveBeenCalled());
  });

  it("offers another code after a wait", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    start(/new here/i, "Create account");
    await screen.findByText("Check your email");
    expect(screen.queryByText(/send it again/i)).toBeNull();
    await act(async () => {}); // let the resend timer start
    act(() => { vi.advanceTimersByTime(31_000); });
    fireEvent.click(screen.getByText(/send it again/i));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});
