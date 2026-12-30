/** Login — an email and password. New accounts and forgotten passwords are confirmed with an emailed code. */
"use client";

import { Suspense, useEffect, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSession } from "@/contexts/SessionContext";
import { safeRedirectPath } from "@/lib/safe-redirect";
import { sendCode, setPassword, signIn } from "@/lib/auth/login";

/** "new" and "forgot" differ only in wording: both choose a password, then enter a code. */
type Mode = "sign-in" | "new" | "forgot";
type Step = { name: "form"; mode: Mode } | { name: "code"; mode: Mode } | { name: "finishing" };

const CODE_LENGTH = 6;
const RESEND_WAIT_MS = 30_000;
const MIN_PASSWORD = 8;

const TEXT: Record<Mode, { title: string; button: string }> = {
  "sign-in": { title: "Sign in", button: "Sign in" },
  new: { title: "Create your account", button: "Create account" },
  forgot: { title: "Choose a new password", button: "Email me a code" },
};

/** Offers another email, but only after the first has had time to arrive. */
function ResendButton({ onResend, disabled }: { onResend: () => void; disabled: boolean }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), RESEND_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!ready) return <p className="text-sm text-muted-foreground">Can&apos;t find it? It can take a minute. Check your spam folder too.</p>;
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
  const [step, setStep] = useState<Step>({ name: "form", mode: "sign-in" });
  const [email, setEmail] = useState("");
  const [password, setPasswordText] = useState("");
  const [code, setCode] = useState("");
  /** Bumped on every send, so the resend wait starts over. */
  const [sends, setSends] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && authenticated) router.replace(redirect);
  }, [authenticated, loading, redirect, router]);

  const go = (next: Step) => {
    setStep(next);
    setCode("");
    setError(null);
  };
  const switchMode = (mode: Mode) => {
    setPasswordText("");
    go({ name: "form", mode });
  };

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Sign-in failed. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    go({ name: "finishing" });
    await refresh();
  };
  const submitForm = (e: FormEvent, mode: Mode) => {
    e.preventDefault();
    void run(async () => {
      if (mode === "sign-in") {
        await signIn(email, password);
        await finish();
        return;
      }
      if (password.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters for your password.`);
      await sendCode(email);
      go({ name: "code", mode });
      setSends((n) => n + 1);
    });
  };
  const submitCode = (value: string) => run(async () => {
    await setPassword(email, value, password);
    await finish();
  });

  const errorText = error && <p id="login-error" role="alert" className="text-sm text-destructive">{error}</p>;
  const errorProps = { "aria-invalid": !!error, "aria-describedby": error ? "login-error" : undefined };
  const submitButton = (label: string, ready: boolean) => (
    <Button type="submit" className="w-full" disabled={busy || !ready}>
      {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{label}
    </Button>
  );
  const linkStyle = "block text-sm font-medium text-foreground underline underline-offset-4 disabled:opacity-50";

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
          <form onSubmit={(e) => { e.preventDefault(); void submitCode(code); }} className="space-y-4">
            <h1 className="text-2xl font-semibold">Check your email</h1>
            <label htmlFor="login-code" className="block text-muted-foreground">
              We sent a 6-digit code to <strong className="text-foreground">{email.trim()}</strong>. Enter it here.
            </label>
            <Input
              id="login-code" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} {...errorProps}
              className="h-12 text-center text-xl tracking-[0.4em]"
              onChange={(e) => {
                const next = e.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
                setCode(next);
                // Nothing left to decide once the last digit is in.
                if (next.length === CODE_LENGTH && next !== code) void submitCode(next);
              }}
            />
            {errorText}
            {submitButton("Continue", code.length === CODE_LENGTH)}
            <ResendButton key={sends} disabled={busy} onResend={() => void run(async () => { await sendCode(email); setCode(""); setSends((n) => n + 1); })} />
            <button type="button" onClick={() => go({ name: "form", mode: step.mode })} className="text-sm text-muted-foreground hover:text-foreground">Go back</button>
          </form>
        ) : (
          <form onSubmit={(e) => submitForm(e, step.mode)} className="space-y-4">
            <h1 className="text-2xl font-semibold">{TEXT[step.mode].title}</h1>
            <div className="space-y-2">
              <label htmlFor="login-email" className="block text-muted-foreground">Email</label>
              <Input id="login-email" type="email" autoComplete="username" placeholder="you@example.com" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} {...errorProps} />
            </div>
            <div className="space-y-2">
              <label htmlFor="login-password" className="block text-muted-foreground">
                {step.mode === "sign-in" ? "Password" : `Choose a password (at least ${MIN_PASSWORD} characters)`}
              </label>
              <div className="relative">
                <Input
                  key={step.mode} id="login-password" type={showPassword ? "text" : "password"} className="pr-16"
                  autoComplete={step.mode === "sign-in" ? "current-password" : "new-password"}
                  value={password} onChange={(e) => setPasswordText(e.target.value)} {...errorProps}
                />
                <button type="button" onClick={() => setShowPassword(!showPassword)} aria-pressed={showPassword} aria-label="Show password" className="absolute inset-y-0 right-3 text-sm text-muted-foreground hover:text-foreground">
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
            </div>
            {errorText}
            {submitButton(TEXT[step.mode].button, !!email.trim() && !!password)}
            {step.mode === "sign-in" && (
              <button type="button" disabled={busy} onClick={() => switchMode("forgot")} className={linkStyle}>Forgot your password?</button>
            )}
            <Button type="button" variant="outline" className="w-full" disabled={busy} onClick={() => switchMode(step.mode === "sign-in" ? "new" : "sign-in")}>
              {step.mode === "sign-in" ? "New here? Create an account" : "Back to sign in"}
            </Button>
          </form>
        )}
      </div>
    </main>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
