"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, Mail } from "lucide-react";
import { PasswordField } from "@/features/session/components/PasswordField";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuthStore } from "@/stores/auth-store";

type FormAlert = {
  title: string;
  detail: string;
};

/** Formats remaining lockout time as M:SS for the disabled submit button. */
function formatRetryCountdown(retryAt: number, now: number) {
  const remainingMs = Math.max(0, retryAt - now);
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

/** Sign-in form with error Alert and rate-limit countdown. */
export function SignInForm({ returnTo }: { returnTo: string }) {
  const router = useRouter();
  const signIn = useAuthStore((state) => state.signIn);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [alert, setAlert] = useState<FormAlert | null>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [submitting, setSubmitting] = useState(false);

  const isLocked = retryAt !== null && now < retryAt;

  useEffect(() => {
    if (!isLocked) {
      return;
    }
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [isLocked]);

  /** Submits credentials and maps store results onto the design Alert. */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isLocked || submitting) {
      return;
    }

    setSubmitting(true);
    const result = await signIn(email, password);
    setSubmitting(false);

    if (result.status === "ok") {
      router.push(returnTo);
      router.refresh();
      return;
    }

    if (result.status === "invalid") {
      setRetryAt(null);
      setAlert({
        title: "Email or password is incorrect.",
        detail: "Check both and try again.",
      });
      return;
    }

    if (result.status === "unavailable") {
      setRetryAt(null);
      setAlert({
        title: "Sign-in is temporarily unavailable.",
        detail: "Please try again in a few moments.",
      });
      return;
    }

    setRetryAt(result.retryAt);
    setNow(Date.now());
    setAlert({
      title: "Too many sign-in attempts.",
      detail: "Please wait a minute and try again.",
    });
  }

  return (
    <form className="flex w-full flex-col" onSubmit={handleSubmit}>
      <h1 className="text-4xl font-semibold tracking-tight text-foreground">
        Sign in
      </h1>
      <p className="mt-3 max-w-sm text-base leading-6 text-muted-foreground">
        Use the email address your Auctra invitation was sent to.
      </p>

      {alert ? (
        <Alert
          variant="destructive"
          className="mt-6 border-danger-border bg-danger-surface px-3 py-3 text-danger"
        >
          <CircleAlert />
          <AlertTitle className="font-semibold">{alert.title}</AlertTitle>
          <AlertDescription className="text-danger">
            {alert.detail}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="mt-6 grid gap-2">
        <Label htmlFor="email" className="text-sm font-semibold text-foreground">
          Email address
        </Label>
        <div className="relative">
          <Mail
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            id="email"
            type="email"
            required
            autoComplete="email"
            disabled={isLocked || submitting}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="user@gmail.com"
            className="h-12 rounded-lg pl-10 text-sm"
          />
        </div>
      </div>

      <div className="mt-4">
        <PasswordField
          id="password"
          value={password}
          onChange={setPassword}
          disabled={isLocked || submitting}
        />
      </div>

      <Button
        type="submit"
        disabled={isLocked || submitting}
        className="mt-6 h-12 w-full rounded-lg text-sm font-medium disabled:bg-disabled-control disabled:text-disabled-control-foreground disabled:opacity-100"
      >
        {isLocked && retryAt
          ? `Try again in ${formatRetryCountdown(retryAt, now)}`
          : "Sign in"}
      </Button>

      <p className="mt-6 text-sm leading-6 text-muted-foreground">
        Trouble signing in? Ask your Auctra administrator to resend your
        invitation.
      </p>
    </form>
  );
}
