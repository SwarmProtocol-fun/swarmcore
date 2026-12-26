/** Login — one field for an email or phone number. */
"use client";

import { Suspense, useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSession } from "@/contexts/SessionContext";
import { safeRedirectPath } from "@/lib/safe-redirect";
import {
  countryOptions, formatPhone, guessCountry, loginErrorMessage, needsCountry, parseIdentifier,
  sendCode, signInWithToken, type CodeLogin, type CountryCode, type LoginIdentifier,
} from "@/lib/auth/login";

type Step =
  | { name: "start" }
  | { name: "code"; id: LoginIdentifier; login: CodeLogin }
  | { name: "finishing" };

const CODE_LENGTH = 6;
const RESEND_WAIT_MS = 30_000;

/** Offers another email or text, but only after the first has had time to arrive. */
function ResendButton({ onResend, disabled }: { onResend: () => void; disabled: boolean }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), RESEND_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!ready) return <p className="text-sm text-muted-foreground">Nothing yet? It can take a minute.</p>;
  return (
    <button type="button" onClick={onResend} disabled={disabled} className="block text-sm font-medium text-foreground underline underline-offset-4 disabled:opacity-50">
      Didn&apos;t get it? Send it again
    </button>
  );
}

function LoginForm() {
  const router = useRouter();
  const redirect = safeRedirectPath(useSearchParams().get("redirect"));
  const { authenticated, loading, refresh } = useSession();
  const [step, setStep] = useState<Step>({ name: "start" });
  const [value, setValue] = useState("");
  const [pickedCountry, setPickedCountry] = useState<CountryCode | null>(null);
  /** Bumped on every send, so the resend wait starts over. */
  const [sends, setSends] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && authenticated) router.replace(redirect);
  }, [authenticated, loading, redirect, router]);

  const go = useCallback((next: Step) => {
    setStep(next);
    setValue("");
    setError(null);
  }, []);

  const askCountry = step.name === "start" && needsCountry(value);
  const country = pickedCountry ?? (askCountry ? guessCountry() : "US");
  const countries = useMemo(() => (askCountry ? countryOptions() : []), [askCountry]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const send = async (id: LoginIdentifier) => {
    let login: CodeLogin;
    try {
      login = await sendCode(id);
    } catch (err) {
      throw new Error(loginErrorMessage(err, id.kind === "email"
        ? "We couldn't email you a code. Please try again."
        : "We couldn't text that number. Try your email instead."));
    }
    go({ name: "code", id, login });
    setSends((n) => n + 1);
  };
  const checkCode = async (login: CodeLogin, code: string) => {
    const token = await login.submitCode(code);
    go({ name: "finishing" });
    try {
      await signInWithToken(token);
      await refresh();
    } catch (err) {
      go({ name: "start" }); // the code is used up
      throw err;
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (step.name === "start") {
        await send(parseIdentifier(value, country));
      } else if (step.name === "code") {
        await checkCode(step.login, value);
      }
    });
  };

  const errorText = error && <p id="login-error" role="alert" className="text-sm text-destructive">{error}</p>;
  const startOver = (
    <button type="button" onClick={() => { if (step.name === "code") step.login.cancel(); go({ name: "start" }); }} className="text-sm text-muted-foreground hover:text-foreground">
      Use a different email or number
    </button>
  );
  const submitButton = (label: string) => (
    <Button type="submit" className="w-full" disabled={busy || !value.trim()}>
      {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{label}
    </Button>
  );
  const field = { value, onChange: (e: { target: { value: string } }) => setValue(e.target.value), autoFocus: true, "aria-invalid": !!error, "aria-describedby": error ? "login-error" : undefined };

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm space-y-6">
        <Link href="/" className="flex items-center gap-2.5">
          <Image src="/logo.png" alt="" width={28} height={28} />
          <span className="font-display text-lg font-semibold tracking-tight">Swarm Protocol</span>
        </Link>

        {loading || authenticated || step.name === "finishing" ? (
          <div role="status" className="flex items-center gap-3 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" /> Signing you in…
          </div>
        ) : step.name === "code" ? (
          <form onSubmit={submit} className="space-y-4">
            <h1 className="text-2xl font-semibold">Enter your code</h1>
            <label htmlFor="login-code" className="block text-muted-foreground">
              {step.id.kind === "email" ? <>We emailed a 6-digit code to {step.id.value}.</> : <>We texted a 6-digit code to {formatPhone(step.id.value)}.</>}
            </label>
            <Input key="code" id="login-code" inputMode="numeric" autoComplete="one-time-code" className="h-12 text-center text-xl tracking-[0.4em]" {...field}
              onChange={(e) => {
                const code = e.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
                setValue(code);
                // Nothing left to decide once the last digit is in.
                if (code.length === CODE_LENGTH && code !== value) void run(() => checkCode(step.login, code));
              }} />
            {errorText}
            {submitButton("Sign in")}
            {step.id.kind === "email" && <p className="text-sm text-muted-foreground">Can&apos;t find the email? Look in your spam folder.</p>}
            <ResendButton key={sends} disabled={busy} onResend={() => void run(async () => { await send(step.id); step.login.cancel(); })} />
            {startOver}
          </form>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <h1 className="text-2xl font-semibold">Sign in or create an account</h1>
            <label htmlFor="login-id" className="block text-muted-foreground">Email or phone number</label>
            <Input key="id" id="login-id" autoComplete="username" placeholder="you@example.com" {...field} />
            {askCountry && (
              <div className="space-y-2">
                <label htmlFor="login-country" className="block text-sm text-muted-foreground">Country</label>
                <select
                  id="login-country"
                  value={country}
                  onChange={(e) => setPickedCountry(e.target.value as CountryCode)}
                  className="h-10 w-full rounded-md border border-input bg-card px-3 text-sm focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30"
                >
                  {countries.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                </select>
              </div>
            )}
            {errorText}
            {submitButton("Continue")}
            <p className="text-xs text-muted-foreground">No password needed. We&apos;ll email or text you a code. Your carrier may charge for texts.</p>
          </form>
        )}
      </div>
    </main>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
