"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useSession } from "@/components/session";
import { Alert, Button, Field, Input } from "@/components/ui";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";

export default function ProfilePage() {
  const router = useRouter();
  const { me, session, refresh } = useSession();
  const [fullName, setFullName] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const { busy, error, run } = useAction();

  useEffect(() => {
    if (me?.profile) {
      setFullName(me.profile.full_name);
      setJobTitle(me.profile.job_title ?? "");
    } else {
      const invited = session?.user.user_metadata?.full_name;
      if (typeof invited === "string") setFullName(invited);
    }
  }, [me, session]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() => api("/me/profile", { method: "PUT", body: { full_name: fullName, job_title: jobTitle || null } }));
    if (ok) {
      await refresh();
      router.replace("/");
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <h1 className="text-lg font-semibold">Your profile</h1>
      <p className="text-sm text-slate-600">Your name appears on review history, approvals and the audit log.</p>
      {error && <Alert>{error}</Alert>}
      <Field label="Full name"><Input required maxLength={200} value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
      <Field label="Job title (optional)"><Input maxLength={200} value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} /></Field>
      <Button type="submit" busy={busy} className="w-full">Save and continue</Button>
    </form>
  );
}
