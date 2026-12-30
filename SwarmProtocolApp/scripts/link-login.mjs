#!/usr/bin/env node
/**
 * Attach an email to an existing account, such as one from the wallet-login
 * era, so its owner can sign in and keep their orgs, agents and role. They
 * then use "Forgot your password?" to choose a password.
 *
 * Whoever controls that email gets full access to the account. Check that the
 * person asking really owns the account first.
 *
 * Dry run by default; pass --apply to write.
 *
 *   node --env-file=.env.local scripts/link-login.mjs <account id> <email>
 *   node --env-file=.env.local scripts/link-login.mjs <account id> <email> --apply
 *
 * The account id is a wallet address on older accounts.
 * Needs NEXT_PUBLIC_FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY.
 */
import { createHash } from "node:crypto";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";

const apply = process.argv.includes("--apply");
const [account, contact] = process.argv.slice(2).filter((a) => a !== "--apply");
const isEvm = /^0x[0-9a-fA-F]{40}$/.test(account ?? "");
const isOther = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(account ?? "") || /^[A-Za-z0-9]{28}$/.test(account ?? "");
if (!(isEvm || isOther) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact ?? "")) {
  console.error("Usage: link-login.mjs <account id> <email> [--apply]");
  process.exit(1);
}

const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
if (!projectId || !clientEmail || !privateKey) {
  console.error("Missing NEXT_PUBLIC_FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY");
  process.exit(1);
}

const db = getFirestore(initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) }));
const accountId = isEvm ? account.toLowerCase() : account; // same rule as canonicalizeWalletAddress
const email = contact.toLowerCase();
const ref = db.collection("logins").doc(createHash("sha256").update(email).digest("hex")); // same as lib/auth/accounts.ts

const login = (await ref.get()).data();
if (login && login.accountId !== accountId) {
  console.error(`${email} already signs in to another account (${login.accountId}). Delete logins/${ref.id} first if that account is empty.`);
  process.exit(1);
}
const [orgs, profile] = await Promise.all([
  db.collection("organizations").where("members", "array-contains", accountId).get(),
  db.collection("profiles").doc(accountId).get(),
]);
console.log(`Account ${accountId}: member of ${orgs.size} org(s)`);
if (orgs.empty && !profile.exists) {
  console.error("Nothing is stored under that account id. Check it.");
  process.exit(1);
}

if (login) console.log(`${email} already signs in to it.`);
else if (!apply) console.log(`Dry run: pass --apply to let ${email} sign in to it.`);
else {
  await ref.create({ email, accountId, passwordHash: null, updatedAt: Timestamp.now() });
  console.log(`Done. ${email} can now use "Forgot your password?" to sign in to ${accountId}.`);
}
