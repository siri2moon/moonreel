"use client";

import { useState, type FormEvent } from "react";
import { Button, Card, ErrorNote, Field, inputClass } from "@/components/ui";
import { useI18n } from "@/i18n/client";

/** Only same-site paths are followed after login, never an absolute URL from the query string. */
function safeNext(): string {
  const next = new URLSearchParams(window.location.search).get("next") ?? "/";
  return next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export function LoginForm() {
  const { t } = useI18n();
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "login", ownerToken: token }),
      });
      if (res.ok) {
        window.location.assign(safeNext());
        return;
      }
      setError(res.status === 429 ? t.login.tooManyAttempts : t.login.invalid);
    } catch {
      setError(t.login.invalid);
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="max-w-md p-6">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label={t.login.tokenLabel} hint={t.login.tokenHint}>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={token}
            onChange={(e) => setToken(e.target.value)}
            className={inputClass}
          />
        </Field>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" disabled={pending || !token} className="self-start">
          {pending ? t.login.signingIn : t.login.signIn}
        </Button>
      </form>
    </Card>
  );
}
