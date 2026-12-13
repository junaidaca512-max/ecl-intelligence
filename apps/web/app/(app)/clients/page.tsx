"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useSession } from "@/components/session";
import { Alert, Badge, Button, Card, Field, Input, Loading, Modal, PageHeader, Table, Td } from "@/components/ui";
import { api, qs } from "@/lib/api";
import { useAction, useApi } from "@/lib/hooks";
import type { Client } from "@/lib/types";

export default function ClientsPage() {
  const { tenant, isAdmin, me } = useSession();
  const clients = useApi<Client[]>(tenant ? `/clients${qs({ tenant_id: tenant.tenant_id })}` : null);
  const [open, setOpen] = useState(false);
  const canCreate = isAdmin && me?.mfa;

  return (
    <>
      <PageHeader title="Clients" subtitle="Clients, their legal entities and engagements"
        actions={canCreate ? <Button onClick={() => setOpen(true)}>New client</Button> : undefined} />
      {clients.error && <Alert>{clients.error}</Alert>}
      <Card>
        {clients.loading ? <Loading /> : (
          <Table head={["Client", "Environments", "Entities", "Engagements", "Your access", "Status"]}
            empty={isAdmin ? "No clients yet. Create the first one." : "You are not on any client engagement yet."}>
            {(clients.data ?? []).map((c) => (
              <tr key={c.id}>
                <Td><Link className="font-medium text-brand-700 hover:underline" href={`/clients/${c.id}`}>{c.name}</Link></Td>
                <Td className="capitalize">{c.environments.join(", ")}</Td>
                <Td>{c.has_access ? c.entity_count : "—"}</Td>
                <Td>{c.engagement_count}</Td>
                <Td>{c.has_access ? "Client data" : <span className="text-slate-500">Set-up only</span>}</Td>
                <Td><Badge value={c.status} /></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {tenant && <NewClientModal open={open} onClose={() => setOpen(false)} tenantId={tenant.tenant_id} />}
    </>
  );
}

function NewClientModal({ open, onClose, tenantId }: { open: boolean; onClose: () => void; tenantId: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [corporate, setCorporate] = useState(true);
  const [banking, setBanking] = useState(false);
  const { busy, error, setError, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const environments = [corporate && "corporate", banking && "banking"].filter(Boolean);
    if (environments.length === 0) { setError("Choose at least one environment."); return; }
    const c = await run(() => api<Client>("/clients", { body: { tenant_id: tenantId, name, environments } }));
    if (c) router.push(`/clients/${c.id}`);
  }

  return (
    <Modal open={open} onClose={onClose} title="New client">
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Client name"><Input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <fieldset className="text-sm">
          <legend className="mb-1 font-medium text-slate-700">Environments</legend>
          <label className="mr-4 inline-flex items-center gap-2"><input type="checkbox" checked={corporate} onChange={(e) => setCorporate(e.target.checked)} /> Corporate ECL</label>
          <label className="inline-flex items-center gap-2"><input type="checkbox" checked={banking} onChange={(e) => setBanking(e.target.checked)} /> Banking and financial institution ECL</label>
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" busy={busy}>Create client</Button>
        </div>
      </form>
    </Modal>
  );
}
