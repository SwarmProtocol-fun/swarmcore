/**
 * Server side of login: turns a Magic DID token into an account id.
 *
 * Magic proves who owns the email or phone. The account itself is still a
 * Firebase user, found by that email or phone, because its uid is what orgs,
 * roles and Firestore rules are keyed to.
 */
import { Magic } from "@magic-sdk/admin";
import { parsePhoneNumberFromString } from "libphonenumber-js/min";
import { adminAuth } from "@/lib/firebase-admin";

/** Clients choose their token's lifespan, so check its age ourselves. */
const MAX_TOKEN_AGE_SECONDS = 10 * 60;

/** The sign-in was refused. Anything else thrown here is our fault or Magic's. */
export class LoginRefused extends Error {}

let client: Promise<Magic> | null = null;
function magic(): Promise<Magic> {
  client ??= (async () => {
    const secret = process.env.MAGIC_SECRET_KEY;
    if (!secret) throw new Error("MAGIC_SECRET_KEY is not set");
    const sdk = await Magic.init(secret);
    // Without it the SDK silently accepts tokens issued to other Magic apps.
    if (!sdk.clientId) throw new Error("Magic returned no client id for MAGIC_SECRET_KEY");
    return sdk;
  })().catch((err) => {
    client = null; // try again on the next login
    throw err;
  });
  return client;
}

export async function accountIdFromMagicToken(didToken: string): Promise<string> {
  const sdk = await magic();
  let issuer: string;
  try {
    sdk.token.validate(didToken);
    const claim = sdk.token.decode(didToken)[1];
    if (!(Date.now() / 1000 - claim.iat <= MAX_TOKEN_AGE_SECONDS)) throw new Error("token is too old");
    issuer = claim.iss;
  } catch (err) {
    throw new LoginRefused(err instanceof Error ? err.message : "invalid token");
  }

  const user = await sdk.users.getMetadataByIssuer(issuer);
  // Social logins can carry an email the provider never verified.
  if (user.oauthProvider) throw new LoginRefused("social logins are not supported");
  if (user.email) return accountForEmail(user.email.toLowerCase());
  const phone = user.phoneNumber && parsePhoneNumberFromString(user.phoneNumber)?.number;
  if (phone) return accountForPhone(phone);
  throw new LoginRefused("no email or phone number on the Magic user");
}

async function accountForEmail(email: string): Promise<string> {
  const auth = adminAuth();
  const found = await orNull(auth.getUserByEmail(email));
  if (found?.emailVerified) return enabled(found);
  if (found) {
    // Someone signed up to Firebase directly with an address they never proved.
    // Reusing their user would give them access to the real owner's account.
    await auth.updateUser(found.uid, { email: `unverified-${found.uid.toLowerCase()}@example.invalid` });
  }
  return createOrFind({ email, emailVerified: true }, () => auth.getUserByEmail(email));
}

async function accountForPhone(phoneNumber: string): Promise<string> {
  const auth = adminAuth();
  const found = await orNull(auth.getUserByPhoneNumber(phoneNumber));
  return found ? enabled(found) : createOrFind({ phoneNumber }, () => auth.getUserByPhoneNumber(phoneNumber));
}

type Account = { uid: string; disabled: boolean; emailVerified: boolean };
type NewAccount = { email: string; emailVerified: true } | { phoneNumber: string };

function enabled(user: Account): string {
  if (user.disabled) throw new LoginRefused("account is disabled");
  return user.uid;
}

/** Two first sign-ins at once: the loser uses the account the winner made. */
async function createOrFind(account: NewAccount, find: () => Promise<Account>): Promise<string> {
  try {
    return (await adminAuth().createUser(account)).uid;
  } catch (err) {
    if (!/already-exists$/.test((err as { code?: string }).code ?? "")) throw err;
    const user = await find();
    if ("email" in account && !user.emailVerified) throw new LoginRefused("email was claimed by an unverified user");
    return enabled(user);
  }
}

async function orNull<T>(lookup: Promise<T>): Promise<T | null> {
  try {
    return await lookup;
  } catch (err) {
    if ((err as { code?: string }).code === "auth/user-not-found") return null;
    throw err;
  }
}
