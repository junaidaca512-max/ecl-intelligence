"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useSession } from "@/components/session";
import { Alert, Button, Field, Input, Loading } from "@/components/ui";
import { supabase } from "@/lib/supabase";

type Enrolment = { factorId: string; qr: string; secret: string };

function MfaForm() {
  const router = useRouter();
  const params = useSearchParams();
  const { refresh } = useSession();
  const [factorId, setFactorId] = useState<string | null>(null);
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const next = (() => {
    const n = params.get("next");
    return n && n.startsWith("/") && !n.startsWith("//") ? n : "/";
  })();

  useEffect(() => {
    (async () => {
      const sb = supabase();
      const { data } = await sb.auth.mfa.listFactors();
      const verified = data?.totp.find((f) => f.status === "verified");
      if (verified) {
        setFactorId(verified.id);
      } else {
        // remove abandoned, unverified enrolments before starting a new one
        for (const f of data?.all ?? []) if (f.status !== "verified") await sb.auth.mfa.unenroll({ factorId: f.id });
        const { data: en, error: err } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app" });
        if (err || !en) setError(err?.message ?? "Could not start set-up");
        else {
          setEnrolment({ factorId: en.id, qr: en.totp.qr_code, secret: en.totp.secret });
          setFactorId(en.id);
        }
      }
      setLoading(false);
    })();
  }, []);

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!factorId) return;
    setBusy(true);
    setError(null);
    const { error: err } = await supabase().auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    setBusy(false);
    if (err) {
      setError("That code was not accepted. Check your authenticator app and try again.");
      return;
    }
    await refresh().catch(() => undefined);
    router.replace(next);
  }

  if (loading) return <Loading />;
  return (
    <form onSubmit={verify} className="space-y-4">
      <h1 className="text-lg font-semibold">{enrolment ? "Set up multi-factor authentication" : "Verify it's you"}</h1>
      {error && <Alert>{error}</Alert>}
      {enrolment ? (
        <>
          <p className="text-sm text-slate-600">
            Scan this code with an authenticator app (for example Microsoft or Google Authenticator), then enter the
            6-digit code it shows.
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={enrolment.qr} alt="QR code for your authenticator app" className="mx-auto h-44 w-44" />
          <p className="break-all text-center text-xs text-slate-500">Or enter this key: <code data-testid="totp-secret">{enrolment.secret}</code></p>
        </>
      ) : (
        <p className="text-sm text-slate-600">Enter the 6-digit code from your authenticator app.</p>
      )}
      <Field label="Code">
        <Input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code}
          onChange={(e) => setCode(e.target.value)} />
      </Field>
      <Button type="submit" busy={busy} className="w-full">Verify</Button>
      <button type="button" onClick={() => router.replace(next)} className="w-full text-center text-xs text-slate-500 underline">
        Not now
      </button>
    </form>
  );
}

export default function MfaPage() {
  return <Suspense><MfaForm /></Suspense>;
}
