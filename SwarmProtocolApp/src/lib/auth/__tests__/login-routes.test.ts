// @vitest-environment node
/** Accounts, codes and passwords, through the real login routes with an in-memory database. */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Doc = Record<string, unknown>;
const m = vi.hoisted(() => ({
  store: new Map<string, Record<string, unknown>>(),
  mail: [] as { to: { address: string }; subject: string }[],
  mailFails: false,
  sessions: [] as string[],
  ended: [] as string[],
  getUserByEmail: vi.fn(),
  revoke: vi.fn(async () => {}),
  limited: null as string | null,
}));
vi.mock("@/lib/firebase-admin", () => {
  const snap = (k: string) => ({ exists: m.store.has(k), id: k.split("/")[1], data: () => m.store.get(k) });
  const ref = (k: string) => ({ k, get: async () => snap(k), set: async (d: Doc) => { m.store.set(k, d); } });
  type Ref = ReturnType<typeof ref>;
  return {
    adminAuth: () => ({ getUserByEmail: m.getUserByEmail, revokeRefreshTokens: m.revoke }),
    adminDb: () => ({
      collection: (c: string) => ({
        doc: (id: string) => ref(`${c}/${id}`),
        where: (_f: string, _op: string, v: string) => ({ get: async () => ({ docs: m.sessions.filter((s) => s.startsWith(`${v}#`)).map((id) => ({ id })) }) }),
      }),
      runTransaction: async (fn: (t: unknown) => Promise<unknown>) => fn({
        get: (r: Ref) => r.get(),
        set: (r: Ref, d: Doc) => m.store.set(r.k, { ...m.store.get(r.k), ...d }),
        update: (r: Ref, d: Doc) => m.store.set(r.k, { ...m.store.get(r.k), ...d }),
        delete: (r: Ref) => m.store.delete(r.k),
      }),
    }),
  };
});
vi.mock("@/lib/session", () => ({
  resolveRole: () => "operator",
  createSession: async (id: string) => { m.sessions.push(`${id}#${m.sessions.length}`); return "sid"; },
  signSessionJWT: vi.fn(async () => "jwt"),
  setSessionCookie: vi.fn(async () => {}),
  deleteSession: async (id: string) => { m.ended.push(id); },
}));
vi.mock("@/lib/firestore-admin", () => ({ getOrganizationsByWalletAdmin: async () => [] }));
vi.mock("@/lib/org-cache", () => ({ getCachedOrgs: () => null, cacheOrgs: () => {} }));
vi.mock("@/lib/platform-analytics", () => ({ recordLogin: async () => {} }));
vi.mock("@/lib/mods/runtime", () => ({ emitEvent: async () => {} }));
vi.mock("@/lib/rate-limit-firestore", () => ({
  checkRateLimit: async (key: string) => ({ allowed: !m.limited || !key.startsWith(m.limited) }),
  resetRateLimit: async () => {},
  getClientIp: () => "1.2.3.4",
}));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({
  sendMail: async (msg: (typeof m.mail)[number]) => { if (m.mailFails) throw new Error("smtp down"); m.mail.push(msg); },
}) } }));

import { signSessionJWT } from "@/lib/session";
import { POST as code } from "@/app/api/auth/code/route";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as setPassword } from "@/app/api/auth/set-password/route";

const EMAIL = "me@example.com";
const PASSWORD = "correct horse";
async function send(route: (r: Request) => Promise<Response>, body: unknown, type = "application/json") {
  const res = await route(new Request("https://x/api", { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) }));
  return { status: res.status, error: (await res.json()).error as string | undefined };
}
const getCode = async (email = EMAIL) => {
  expect((await send(code, { email })).status).toBe(200);
  return m.mail.at(-1)!.subject.slice(0, 6);
};
const wrong = (c: string) => (c === "000000" ? "111111" : "000000");
const saved = (kind: string) => [...m.store].filter(([k]) => k.startsWith(`${kind}/`)).map(([, v]) => v);
const signUp = async (password = PASSWORD) => send(setPassword, { email: EMAIL, code: await getCode(), password });

beforeEach(() => {
  m.store.clear();
  Object.assign(m, { mail: [], sessions: [], ended: [], mailFails: false, limited: null });
  m.getUserByEmail.mockReset().mockRejectedValue({ code: "auth/user-not-found" });
  vi.stubEnv("SESSION_SECRET", "s".repeat(32));
  vi.stubEnv("SMTP_URL", "smtp://localhost");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("creating an account", () => {
  it("signs in, then lets them back in with the password, on the same account", async () => {
    expect((await signUp()).status).toBe(200);
    expect(m.mail[0].to.address).toBe(EMAIL);
    const [account] = saved("logins");
    expect(account).toMatchObject({ email: EMAIL, accountId: expect.stringMatching(/^[A-Za-z0-9]{28}$/) });
    expect(JSON.stringify([...m.store])).not.toContain(PASSWORD);

    expect((await send(login, { email: " Me@Example.com ", password: PASSWORD })).status).toBe(200);
    expect(m.sessions.map((s) => s.split("#")[0])).toEqual([account.accountId, account.accountId]);
    expect(signSessionJWT).toHaveBeenLastCalledWith(account.accountId, "sid", "operator", EMAIL);
  });

  it("creates nothing until the code is right, and a code works once", async () => {
    const c = await getCode();
    expect((await send(setPassword, { email: EMAIL, code: wrong(c), password: PASSWORD })).error).toMatch(/isn't right/);
    expect(saved("logins")).toEqual([]);
    expect(m.sessions).toEqual([]);
    expect((await send(setPassword, { email: EMAIL, code: c, password: PASSWORD })).status).toBe(200);
    expect((await send(setPassword, { email: EMAIL, code: c, password: "something else" })).error).toMatch(/expired/);
  });

  it("stops accepting even the right code after 5 wrong ones", async () => {
    const c = await getCode();
    for (let i = 0; i < 5; i++) await send(setPassword, { email: EMAIL, code: wrong(c), password: PASSWORD });
    expect((await send(setPassword, { email: EMAIL, code: c, password: PASSWORD })).error).toMatch(/expired/);
  });

  it("refuses an old code, and one sent to another address", async () => {
    const c = await getCode();
    await getCode("other@example.com");
    expect((await send(setPassword, { email: "other@example.com", code: c, password: PASSWORD })).status).toBe(m.mail[1].subject.startsWith(c) ? 200 : 400);
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
    expect((await send(setPassword, { email: EMAIL, code: c, password: PASSWORD })).error).toMatch(/expired/);
    vi.useRealTimers();
  });
});

describe("forgotten password", () => {
  it("replaces the password, keeps the account and signs out other devices", async () => {
    await signUp();
    const before = saved("logins")[0].accountId;
    const oldSession = m.sessions[0];
    expect((await signUp("a new password")).status).toBe(200);
    expect(saved("logins")).toMatchObject([{ accountId: before }]);
    expect(m.ended).toEqual([oldSession]);
    expect(m.revoke).toHaveBeenCalledWith(before);
    expect((await send(login, { email: EMAIL, password: PASSWORD })).status).toBe(401);
    expect((await send(login, { email: EMAIL, password: "a new password" })).status).toBe(200);
  });
});

describe("accounts from when Firebase handled login", () => {
  it("keeps the id of a confirmed email", async () => {
    m.getUserByEmail.mockResolvedValue({ uid: "0xwallet", emailVerified: true });
    await signUp();
    expect(saved("logins")).toMatchObject([{ accountId: "0xwallet" }]);
  });
  it("ignores an unconfirmed one, which anyone could have made", async () => {
    m.getUserByEmail.mockResolvedValue({ uid: "attacker", emailVerified: false });
    await signUp();
    expect(saved("logins")[0].accountId).not.toBe("attacker");
  });
  it("fails rather than start a second account when Firebase can't be asked", async () => {
    m.getUserByEmail.mockRejectedValue({ code: "auth/internal-error" });
    expect((await signUp()).status).toBe(500);
    expect(saved("logins")).toEqual([]);
  });
});

describe("refusals", () => {
  it("says the same for a wrong password, an unknown email and an account with no password yet", async () => {
    await signUp();
    const a = await send(login, { email: EMAIL, password: "nope nope" });
    const b = await send(login, { email: "nobody@example.com", password: "nope nope" });
    const [key] = [...m.store].find(([k]) => k.startsWith("logins/"))!;
    m.store.set(key, { ...m.store.get(key), passwordHash: null });
    const c = await send(login, { email: EMAIL, password: "" });
    expect(a.status).toBe(401);
    expect([b, c]).toEqual([a, a]);
  });
  it.each([["", 400], ["me@", 400], ["a@b.co, c@d.co", 400], ["a@b.co\r\nBcc: c@d.co", 400], [{ x: 1 }, 400]])("bad email %j", async (email, status) => {
    expect((await send(code, { email })).status).toBe(status);
    expect(m.mail).toEqual([]);
  });
  it("refuses short and non-text passwords without using up the code", async () => {
    const c = await getCode();
    expect((await send(setPassword, { email: EMAIL, code: c, password: "short" })).status).toBe(400);
    expect((await send(login, { email: EMAIL, password: { a: 1 } })).status).toBe(401);
    expect((await send(setPassword, { email: EMAIL, code: c, password: PASSWORD })).status).toBe(200);
  });
  it.each([["login", login], ["login-code", code], ["set-password", setPassword]])("rate limits %s by email as well as IP", async (name, route) => {
    for (const by of ["ip", "email"]) {
      m.limited = `${name}:${by}`;
      expect((await send(route, { email: EMAIL, password: PASSWORD, code: "123456" })).status).toBe(429);
    }
  });
  it("refuses form posts, which other sites can send", async () => {
    expect((await send(login, { email: EMAIL, password: PASSWORD }, "text/plain")).status).toBe(415);
  });
});

describe("email trouble", () => {
  it("tells the visitor when sending fails", async () => {
    m.mailFails = true;
    expect(await send(code, { email: EMAIL })).toMatchObject({ status: 502, error: expect.stringMatching(/couldn't send/) });
  });
  it("never prints a code in production", async () => {
    vi.stubEnv("SMTP_URL", "");
    vi.stubEnv("NODE_ENV", "production");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    expect((await send(code, { email: EMAIL })).status).toBe(503);
    expect(info).not.toHaveBeenCalled();
  });
});
