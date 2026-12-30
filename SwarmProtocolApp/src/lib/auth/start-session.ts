/** Signs an account in: session record, cookie, and the login hooks. Server-only. */
import { resolveRole, createSession, signSessionJWT, setSessionCookie } from "@/lib/session";
import { getOrganizationsByWalletAdmin } from "@/lib/firestore-admin";
import { getCachedOrgs, cacheOrgs } from "@/lib/org-cache";
import { recordLogin } from "@/lib/platform-analytics";
import { emitEvent } from "@/lib/mods/runtime";

/** `accountId` is a random id, or a wallet address on accounts from the wallet-login era. */
export async function startSession(req: Request, accountId: string, email: string): Promise<void> {
  let orgs = getCachedOrgs(accountId);
  if (!orgs) {
    orgs = await getOrganizationsByWalletAdmin(accountId);
    cacheOrgs(accountId, orgs);
  }
  const owned = orgs.filter((o) => o.ownerAddress.toLowerCase() === accountId.toLowerCase()).map((o) => o.id);
  const role = resolveRole(accountId, owned);
  const sessionId = await createSession(accountId, role);
  await setSessionCookie(await signSessionJWT(accountId, sessionId, role, email));

  // Neither of these may hold up or fail a login.
  recordLogin(accountId, role, sessionId, req).catch((err) => console.warn("[auth] recordLogin failed:", err));
  emitEvent("auth.login", { address: accountId, role }).catch(() => {});
}
