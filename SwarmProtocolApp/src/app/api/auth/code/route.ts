/**
 * POST /api/auth/code { email }: emails a 6-digit code, for a new account or a
 * forgotten password. The answer is the same whether or not an account exists.
 */
import { createCode, readEmail } from "@/lib/auth/accounts";
import { enforceLimits, loginRoute } from "@/lib/auth/login-route";
import { sendLoginCode } from "@/lib/auth/mailer";

export const POST = loginRoute(async (req, body) => {
  const email = readEmail(body.email);
  // Each code allows 5 guesses, so this also caps guessing at 50 a day per address.
  await enforceLimits(req, email, { name: "login-code", perIp: [20, 60], perEmail: [10, 24 * 60] });
  await sendLoginCode(email, await createCode(email));
});
