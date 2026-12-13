"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Field, Input } from "@/components/ui";
import { supabase } from "@/lib/supabase";

/** Landing page for invitation links: the new user sets their password. */
export default function AcceptInvitePage() {
  const router = useRouter();
  const [hasSession, setHasSession] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // supabase-js reads the invitation token from the URL fragment on load.
    const t = setTimeout(async () => {
      const { data } = await supabase().auth.getSession();
      setHasSession(Boolean(data.session));
    }, 300);
    return () => clearTimeout(t);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("The passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    const { error: err } = await supabase().auth.updateUser({ password });
    setBusy(false);
    if (err) {
      setError(err.message.includes("weak") || err.message.includes("Password")
        ? "Use at least 12 characters with upper and lower case letters, a digit and a symbol."
        : err.message);
      return;
    }
    router.replace("/onboarding/profile");
  }

  return (
    <div className="flex min-h-screen items-start justify-center px-4 py-16">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="mb-4 text-lg font-semibold">Accept your invitation</h1>
        {hasSession === null && <p className="text-sm text-slate-500">Checking your invitation…</p>}
        {hasSession === false && (
          <Alert>This invitation link is invalid or has expired. Ask your administrator to send a new one.</Alert>
        )}
        {hasSession && (
          <form onSubmit={submit} className="space-y-4">
            {error && <Alert>{error}</Alert>}
            <Field label="Choose a password" hint="At least 12 characters, with upper and lower case letters, a digit and a symbol.">
              <Input type="password" autoComplete="new-password" required minLength={12} value={password}
                onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Field label="Confirm password">
              <Input type="password" autoComplete="new-password" required value={confirm}
                onChange={(e) => setConfirm(e.target.value)} />
            </Field>
            <Button type="submit" busy={busy} className="w-full">Set password and continue</Button>
          </form>
        )}
      </div>
    </div>
  );
}
