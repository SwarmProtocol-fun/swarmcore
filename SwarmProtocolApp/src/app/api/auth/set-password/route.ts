/**
 * POST /api/auth/set-password { email, code, password }: creates the account or
 * resets its password, then signs in. The code comes from /api/auth/code.
 */
import { readEmail, readNewPassword, setPassword } from "@/lib/auth/accounts";
import { enforceLimits, loginRoute } from "@/lib/auth/login-route";
import { startSession } from "@/lib/auth/start-session";

export const POST = loginRoute(async (req, body) => {
  const email = readEmail(body.email);
  const password = readNewPassword(body.password);
  await enforceLimits(req, email, { name: "set-password", perIp: [20, 10], perEmail: [30, 60] });
  await startSession(req, await setPassword(email, body.code, password), email);
});
