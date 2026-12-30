/** POST /api/auth/login { email, password }: sets the session cookie. */
import { checkPassword, readEmail } from "@/lib/auth/accounts";
import { emailLimitKey, enforceLimits, loginRoute } from "@/lib/auth/login-route";
import { startSession } from "@/lib/auth/start-session";
import { resetRateLimit } from "@/lib/rate-limit-firestore";

export const POST = loginRoute(async (req, body) => {
  const email = readEmail(body.email);
  await enforceLimits(req, email, { name: "login", perIp: [10, 1], perEmail: [10, 15] });
  await startSession(req, await checkPassword(email, body.password), email);
  // Only failed tries should count against the account.
  await resetRateLimit(emailLimitKey("login", email)).catch(() => {});
});
