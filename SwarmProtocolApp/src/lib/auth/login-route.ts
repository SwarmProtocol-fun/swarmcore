/** What the /api/auth login routes share: input checks, rate limits, errors. Server-only. */
import { checkRateLimit, getClientIp } from "@/lib/rate-limit-firestore";
import { LoginError } from "./accounts";

const MINUTE = 60_000;

/** `perIp` and `perEmail` are [tries, minutes]. */
export interface Limits { name: string; perIp: [number, number]; perEmail: [number, number] }

export const emailLimitKey = (name: string, email: string) => `${name}:email:${email}`;

async function limit(key: string, [max, minutes]: [number, number]): Promise<void> {
  const { allowed } = await checkRateLimit(key, { max, windowMs: minutes * MINUTE });
  if (!allowed) throw new LoginError("Too many attempts. Wait a while and try again.", 429);
}

export async function enforceLimits(req: Request, email: string, { name, perIp, perEmail }: Limits): Promise<void> {
  await limit(`${name}:ip:${getClientIp(req)}`, perIp);
  await limit(emailLimitKey(name, email), perEmail);
}

export function loginRoute(handler: (req: Request, body: Record<string, unknown>) => Promise<void>) {
  return async (req: Request): Promise<Response> => {
    try {
      // Other sites can't send JSON here, so they can't sign a visitor in to someone else's account.
      if (!req.headers.get("content-type")?.startsWith("application/json")) throw new LoginError("Send JSON.", 415);
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object") throw new LoginError("Send JSON.", 400);
      await handler(req, body as Record<string, unknown>);
      return Response.json({ ok: true });
    } catch (err) {
      if (err instanceof LoginError) return Response.json({ error: err.message }, { status: err.status });
      console.error("[auth] Login request failed:", err);
      return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
    }
  };
}
