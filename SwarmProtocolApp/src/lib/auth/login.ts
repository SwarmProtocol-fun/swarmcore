/** Login calls the browser makes. The server side is lib/auth/accounts.ts. */

async function post(path: string, body: Record<string, string>): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/auth/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Network error. Check your connection and try again.");
  }
  if (res.ok) return;
  const { error } = await res.json().catch(() => ({}));
  throw new Error(error || "Sign-in failed. Please try again.");
}

export const signIn = (email: string, password: string) => post("login", { email, password });
export const sendCode = (email: string) => post("code", { email });
/** Creates the account or replaces its password, and signs in. */
export const setPassword = (email: string, code: string, password: string) => post("set-password", { email, code, password });
