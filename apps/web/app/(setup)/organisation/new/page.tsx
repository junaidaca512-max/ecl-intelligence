"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useSession } from "@/components/session";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { TENANT_KINDS } from "@/lib/types";

export default function NewOrganisationPage() {
  const router = useRouter();
  const { me, refresh, setTenant, signOut } = useSession();
  const [name, setName] = useState("");
  const [kind, setKind] = useState("corporate");
  const { busy, error, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const res = await run(() => api<{ id: string }>("/organisations", { body: { name, kind } }));
    if (res) {
      await refresh();
      setTenant(res.id);
      router.replace("/organisation");
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <h1 className="text-lg font-semibold">Set up your organisation</h1>
      <p className="text-sm text-slate-600">
        You are not a member of any organisation yet. If a colleague has invited you, ask them to add you. Otherwise
        create your organisation; you will be its administrator.
      </p>
      {me && !me.mfa && (
        <Alert kind="warning">
          Administrators must use multi-factor authentication. <Link className="font-medium underline" href="/mfa?next=/organisation/new">Set it up first</Link>.
        </Alert>
      )}
      {error && <Alert>{error}</Alert>}
      <Field label="Organisation name"><Input required minLength={2} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Type">
        <Select value={kind} onChange={(e) => setKind(e.target.value)}>
          {Object.entries(TENANT_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </Field>
      <Button type="submit" busy={busy} disabled={!me?.mfa} className="w-full">Create organisation</Button>
      <button type="button" onClick={signOut} className="w-full text-center text-xs text-slate-500 underline">Sign out</button>
    </form>
  );
}
