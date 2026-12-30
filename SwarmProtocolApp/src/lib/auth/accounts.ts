/**
 * Our own accounts: an email, a hashed password, and an emailed 6-digit code
 * that proves someone owns the address. Creating an account and resetting a
 * forgotten password are the same step (setPassword), so neither reveals
 * whether an email already has an account.
 *
 *   logins/{hash of email}      { email, accountId, passwordHash }
 *   loginCodes/{hash of email}  { codeHash, expiresAt, attempts }
 *
 * Both collections are closed to browsers by firestore.rules. Server-only.
 */
import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { deleteSession } from "@/lib/session";

export const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;

/** An error whose message is fit to show the visitor. */
export class LoginError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

interface Login { email: string; accountId: string; passwordHash: string | null }
interface LoginCode { codeHash: string; expiresAt: Timestamp; attempts: number }

export function readEmail(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/.test(email)) {
    throw new LoginError("That email address doesn't look right.", 400);
  }
  return email;
}

export function readNewPassword(raw: unknown): string {
  if (typeof raw !== "string" || raw.length < MIN_PASSWORD) throw new LoginError(`Use at least ${MIN_PASSWORD} characters for your password.`, 400);
  if (raw.length > MAX_PASSWORD) throw new LoginError("That password is too long.", 400);
  return raw;
}

/** Same as scripts/link-login.mjs. */
const emailKey = (email: string) => createHash("sha256").update(email).digest("hex");
const loginRef = (email: string) => adminDb().collection("logins").doc(emailKey(email));
const codeRef = (email: string) => adminDb().collection("loginCodes").doc(emailKey(email));

// ── Passwords ────────────────────────────────────────────────────────────

/** scrypt settings from OWASP's password storage guidance; 32 MB per hash. */
const N = 2 ** 15, R = 8, P = 3, KEY_LENGTH = 32;

function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, KEY_LENGTH, { N: n, r, p, maxmem: 256 * n * r }, (err, key) => (err ? reject(err) : resolve(key))));
}

/** The settings are stored with each hash, so they can be raised later. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return ["scrypt", N, R, P, salt.toString("base64"), (await derive(password, salt, N, R, P)).toString("base64")].join("$");
}

export async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [, n, r, p, salt, hash] = stored.split("$");
  const expected = Buffer.from(hash, "base64");
  const actual = await derive(password, Buffer.from(salt, "base64"), Number(n), Number(r), Number(p));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

let decoy: Promise<string> | undefined;

/** The account id for a correct email and password. */
export async function checkPassword(email: string, password: unknown): Promise<string> {
  const login = (await loginRef(email).get()).data() as Login | undefined;
  // Do the same work with no account, so timing doesn't reveal which emails have one.
  const stored = login?.passwordHash ?? (await (decoy ??= hashPassword(randomBytes(16).toString("hex"))));
  const usable = typeof password === "string" && password.length <= MAX_PASSWORD;
  const matches = await passwordMatches(usable ? password : "", stored);
  if (!usable || !matches || !login?.passwordHash) {
    throw new LoginError("That email and password don't match. Check them, or create an account if you're new.", 401);
  }
  return login.accountId;
}

// ── Codes ────────────────────────────────────────────────────────────────

function hashCode(email: string, code: string): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must be set (min 32 chars)");
  return createHmac("sha256", secret).update(`login-code:${email}:${code}`).digest("hex");
}

/** A new code for this address. Any earlier one stops working. */
export async function createCode(email: string): Promise<string> {
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  const doc: LoginCode = { codeHash: hashCode(email, code), expiresAt: Timestamp.fromMillis(Date.now() + CODE_TTL_MS), attempts: 0 };
  await codeRef(email).set(doc);
  return code;
}

/** 28 letters and digits, the same shape as the Firebase ids older accounts have. */
function newAccountId(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from({ length: 28 }, () => chars[randomInt(chars.length)]).join("");
}

/** The account this email had when Firebase handled login, so nobody loses theirs. */
async function firebaseAccountId(email: string): Promise<string | null> {
  try {
    const user = await adminAuth().getUserByEmail(email);
    return user.emailVerified ? user.uid : null;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "auth/user-not-found" || code === "auth/configuration-not-found") return null;
    throw err; // Carrying on could give them a second, empty account.
  }
}

/** With the emailed code: creates the account, or replaces its password and signs out every other device. */
export async function setPassword(email: string, code: unknown, password: string): Promise<string> {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new LoginError("Enter the 6-digit code from the email.", 400);
  const [passwordHash, oldId] = await Promise.all([
    hashPassword(password),
    loginRef(email).get().then((snap) => (snap.exists ? null : firebaseAccountId(email))),
  ]);
  const given = Buffer.from(hashCode(email, code), "hex");

  const result = await adminDb().runTransaction(async (txn) => {
    const [codeSnap, loginSnap] = [await txn.get(codeRef(email)), await txn.get(loginRef(email))];
    const saved = codeSnap.data() as LoginCode | undefined;
    if (!saved || saved.expiresAt.toMillis() < Date.now() || saved.attempts >= MAX_CODE_ATTEMPTS) return { error: "expired" as const };
    if (!timingSafeEqual(given, Buffer.from(saved.codeHash, "hex"))) {
      // Returned rather than thrown: throwing would undo the count.
      txn.update(codeRef(email), { attempts: saved.attempts + 1 });
      return { error: "wrong" as const };
    }
    const accountId = (loginSnap.data() as Login | undefined)?.accountId ?? oldId ?? newAccountId();
    txn.delete(codeRef(email));
    const login: Login = { email, accountId, passwordHash };
    txn.set(loginRef(email), { ...login, updatedAt: Timestamp.now() }, { merge: true });
    return { accountId };
  });

  if ("error" in result) {
    throw new LoginError(result.error === "wrong" ? "That code isn't right. Check it and try again." : "That code has expired. Ask for a new one.", 400);
  }
  await signOutEverywhere(result.accountId);
  return result.accountId;
}

async function signOutEverywhere(accountId: string): Promise<void> {
  const sessions = await adminDb().collection("sessions").where("walletAddress", "==", accountId).get();
  await Promise.all(sessions.docs.map((d) => deleteSession(d.id)));
  // The browser's database sign-in outlives our session. New accounts have none yet.
  await adminAuth().revokeRefreshTokens(accountId).catch((err) => {
    if (err?.code !== "auth/user-not-found") console.warn("[auth] Couldn't revoke database sign-ins:", err?.code ?? err);
  });
}
