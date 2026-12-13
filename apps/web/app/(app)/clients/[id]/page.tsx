"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useSession } from "@/components/session";
import { Alert, Badge, Button, Card, Field, Input, Loading, Modal, PageHeader, Select, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { fmtDate, monthName } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import { ENGAGEMENT_TYPES, type Client, type Engagement, type Entity } from "@/lib/types";

const CURRENCIES = ["AED", "AUD", "AZN", "BDT", "BHD", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "EGP", "EUR", "GBP", "GHS",
  "HKD", "HUF", "IDR", "INR", "IQD", "JOD", "JPY", "KES", "KRW", "KWD", "KZT", "LKR", "LYD", "MAD", "MXN", "MYR", "NGN",
  "NOK", "NZD", "OMR", "PHP", "PKR", "PLN", "QAR", "SAR", "SEK", "SGD", "THB", "TND", "TRY", "USD", "UZS", "ZAR"];

export default function ClientPage() {
  const { id } = useParams<{ id: string }>();
  const { isAdmin, me } = useSession();
  const client = useApi<Client>(`/clients/${id}`);
  const [entity, setEntity] = useState<Entity | "new" | null>(null);
  const [engOpen, setEngOpen] = useState(false);

  if (client.error) return <Alert>{client.error}</Alert>;
  if (!client.data) return <Loading />;
  const c = client.data;
  const canAddEngagement = isAdmin && me?.mfa;

  return (
    <>
      <PageHeader title={c.name} crumbs={[{ href: "/clients", label: "Clients" }]}
        subtitle={<span className="capitalize">{c.environments.join(" and ")} environment · <Badge value={c.status} /></span>} />
      {!c.has_access && (
        <div className="mb-4"><Alert kind="info">You can manage this client&apos;s set-up, but its data is visible only to engagement team members (ethical walls). Add yourself to an engagement to work on it.</Alert></div>
      )}
      <div className="grid gap-6">
        <Card title="Legal entities" actions={c.can_manage && c.has_access ? <Button onClick={() => setEntity("new")}>Add entity</Button> : undefined}>
          <Table head={["Legal name", "Registration", "Jurisdiction", "Functional currency", "Year end", "Parent", "Status", ""]}
            empty={c.has_access ? "No entities yet." : "Not visible without an engagement role."}>
            {(c.entities ?? []).map((e) => (
              <tr key={e.id}>
                <Td className="font-medium">{e.legal_name}</Td>
                <Td>{e.registration_id ?? "—"}</Td>
                <Td>{e.jurisdiction}</Td>
                <Td>{e.functional_currency}</Td>
                <Td>{monthName(e.fiscal_year_end_month)}</Td>
                <Td>{c.entities?.find((p) => p.id === e.parent_entity_id)?.legal_name ?? "—"}</Td>
                <Td><Badge value={e.status} /></Td>
                <Td>{c.can_manage && <Button variant="ghost" onClick={() => setEntity(e)}>Edit</Button>}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card title="Engagements" actions={canAddEngagement ? <Button onClick={() => setEngOpen(true)}>New engagement</Button> : undefined}>
          <Table head={["Engagement", "Type", "Environment", "Dates", "Status"]} empty="No engagements yet.">
            {(c.engagements ?? []).map((g) => (
              <tr key={g.id}>
                <Td><Link className="font-medium text-brand-700 hover:underline" href={`/engagements/${g.id}`}>{g.name}</Link></Td>
                <Td>{ENGAGEMENT_TYPES[g.type] ?? g.type}</Td>
                <Td className="capitalize">{g.environment}</Td>
                <Td className="whitespace-nowrap">{fmtDate(g.starts_on)} to {fmtDate(g.ends_on)}</Td>
                <Td><Badge value={g.status} /></Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
      {entity && <EntityModal client={c} entity={entity === "new" ? null : entity} onClose={() => setEntity(null)}
        onSaved={() => { setEntity(null); client.reload(); }} />}
      <EngagementModal open={engOpen} client={c} onClose={() => setEngOpen(false)} />
    </>
  );
}

function EntityModal({ client, entity, onClose, onSaved }: { client: Client; entity: Entity | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    legal_name: entity?.legal_name ?? "",
    registration_id: entity?.registration_id ?? "",
    jurisdiction: entity?.jurisdiction ?? "",
    functional_currency: entity?.functional_currency ?? "USD",
    fiscal_year_end_month: entity?.fiscal_year_end_month ?? 12,
    parent_entity_id: entity?.parent_entity_id ?? "",
    status: entity?.status ?? "active",
  });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = { ...f, jurisdiction: f.jurisdiction.toUpperCase(), registration_id: f.registration_id || null,
      parent_entity_id: f.parent_entity_id || null, fiscal_year_end_month: Number(f.fiscal_year_end_month) };
    const ok = entity
      ? await run(() => api(`/entities/${entity.id}`, { method: "PATCH", body }))
      : await run(() => api(`/clients/${client.id}/entities`, { body: { ...body, status: undefined } }));
    if (ok) onSaved();
  }

  return (
    <Modal open title={entity ? "Edit entity" : "Add entity"} onClose={onClose}>
      <form onSubmit={submit} className="grid gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Legal name"><Input required value={f.legal_name} onChange={set("legal_name")} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Registration number"><Input value={f.registration_id} onChange={set("registration_id")} /></Field>
          <Field label="Jurisdiction" hint="ISO country code, e.g. AE, PK, GB"><Input required pattern="[A-Za-z]{2}" maxLength={2} value={f.jurisdiction} onChange={set("jurisdiction")} /></Field>
          <Field label="Functional currency">
            <Select value={f.functional_currency} onChange={set("functional_currency")}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</Select>
          </Field>
          <Field label="Financial year end">
            <Select value={f.fiscal_year_end_month} onChange={set("fiscal_year_end_month")}>
              {Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>{monthName(i + 1)}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Parent entity">
          <Select value={f.parent_entity_id} onChange={set("parent_entity_id")}>
            <option value="">None (top of group)</option>
            {(client.entities ?? []).filter((x) => x.id !== entity?.id).map((x) => <option key={x.id} value={x.id}>{x.legal_name}</option>)}
          </Select>
        </Field>
        {entity && (
          <Field label="Status"><Select value={f.status} onChange={set("status")}><option value="active">Active</option><option value="archived">Archived</option></Select></Field>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" busy={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function EngagementModal({ open, client, onClose }: { open: boolean; client: Client; onClose: () => void }) {
  const router = useRouter();
  const [f, setF] = useState({ name: "", type: "internal_ecl", environment: client.environments[0] ?? "corporate", starts_on: "", ends_on: "" });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const g = await run(() => api<Engagement>("/engagements", { body: { ...f, client_id: client.id,
      starts_on: f.starts_on || null, ends_on: f.ends_on || null } }));
    if (g) router.push(`/engagements/${g.id}`);
  }

  return (
    <Modal open={open} title="New engagement" onClose={onClose}>
      <form onSubmit={submit} className="grid gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Engagement name"><Input required value={f.name} onChange={set("name")} placeholder="e.g. FY2026 IFRS 9 ECL" /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Type"><Select value={f.type} onChange={set("type")}>{Object.entries(ENGAGEMENT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Environment"><Select value={f.environment} onChange={set("environment")}>{client.environments.map((v) => <option key={v} value={v} className="capitalize">{v}</option>)}</Select></Field>
          <Field label="Starts"><Input type="date" value={f.starts_on} onChange={set("starts_on")} /></Field>
          <Field label="Ends"><Input type="date" value={f.ends_on} onChange={set("ends_on")} /></Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" busy={busy}>Create engagement</Button>
        </div>
      </form>
    </Modal>
  );
}
