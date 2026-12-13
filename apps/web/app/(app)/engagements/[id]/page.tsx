"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { EvidencePanel } from "@/components/evidence";
import { useSession } from "@/components/session";
import { Alert, Badge, Button, Card, DefinitionList, Field, Input, Loading, Modal, PageHeader, Select, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import { ENGAGEMENT_TYPES, ROLE_LABELS, type Client, type Engagement } from "@/lib/types";

const UPLOAD_ROLES = ["manager", "preparer", "reviewer", "approver", "model_validator"];

export default function EngagementPage() {
  const { id } = useParams<{ id: string }>();
  const eng = useApi<Engagement>(`/engagements/${id}`);
  const [teamOpen, setTeamOpen] = useState(false);
  const [periodOpen, setPeriodOpen] = useState(false);
  const remove = useAction();

  if (eng.error) return <Alert>{eng.error}</Alert>;
  if (!eng.data) return <Loading />;
  const g = eng.data;
  const roles = g.my_roles ?? [];
  const canCreatePeriod = g.status === "active" && roles.some((r) => r === "manager" || r === "preparer");
  const canUpload = g.status === "active" && roles.some((r) => UPLOAD_ROLES.includes(r));
  const active = (g.members ?? []).filter((m) => !m.removed_at);
  const removed = (g.members ?? []).filter((m) => m.removed_at);

  return (
    <>
      <PageHeader title={g.name} crumbs={[{ href: "/clients", label: "Clients" }, { href: `/clients/${g.client_id}`, label: g.client_name ?? "Client" }]}
        subtitle={<>{ENGAGEMENT_TYPES[g.type] ?? g.type} · <span className="capitalize">{g.environment}</span> · <Badge value={g.status} /></>} />
      <div className="grid gap-6">
        <Card title="Details">
          <DefinitionList items={[
            ["Client", g.client_name ?? "—"],
            ["Dates", `${fmtDate(g.starts_on)} to ${fmtDate(g.ends_on)}`],
            ["Your roles", roles.length ? roles.map((r) => ROLE_LABELS[r] ?? r).join(", ") : "None (organisation admin view)"],
          ]} />
        </Card>
        <Card title="Reporting periods" actions={canCreatePeriod ? <Button onClick={() => setPeriodOpen(true)}>New period</Button> : undefined}>
          <Table head={["Period", "Entity", "Start", "Reporting date", "Status"]} empty="No reporting periods yet.">
            {(g.periods ?? []).map((p) => (
              <tr key={p.id}>
                <Td><Link className="font-medium text-brand-700 hover:underline" href={`/periods/${p.id}`}>{p.label}</Link></Td>
                <Td>{p.entity_name}</Td>
                <Td>{fmtDate(p.period_start)}</Td>
                <Td>{fmtDate(p.reporting_date)}</Td>
                <Td><Badge value={p.status} /></Td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card title="Engagement team" actions={g.can_manage ? <Button variant="secondary" onClick={() => setTeamOpen(true)}>Add team member</Button> : undefined}>
          {remove.error && <Alert>{remove.error}</Alert>}
          <Table head={["Name", "Job title", "Role", ""]} empty="No team members yet.">
            {active.map((m) => (
              <tr key={`${m.user_id}-${m.role}`}>
                <Td className="font-medium">{m.full_name}</Td>
                <Td>{m.job_title ?? "—"}</Td>
                <Td>{ROLE_LABELS[m.role] ?? m.role}</Td>
                <Td>{g.can_manage && (
                  <Button variant="ghost" busy={remove.busy} onClick={async () => {
                    if (await remove.run(() => api(`/engagements/${g.id}/members/${m.user_id}/${m.role}`, { method: "DELETE" }))) eng.reload();
                  }}>Remove</Button>
                )}</Td>
              </tr>
            ))}
          </Table>
          {removed.length > 0 && (
            <p className="mt-3 text-xs text-slate-500">Removed (kept for the audit trail): {removed.map((m) => `${m.full_name} (${ROLE_LABELS[m.role] ?? m.role})`).join(", ")}</p>
          )}
        </Card>
        <EvidencePanel engagementId={g.id} canUpload={canUpload} />
      </div>
      {teamOpen && <TeamModal engagement={g} onClose={() => setTeamOpen(false)} onSaved={() => { setTeamOpen(false); eng.reload(); }} />}
      {periodOpen && <PeriodModal engagement={g} onClose={() => setPeriodOpen(false)} />}
    </>
  );
}

function TeamModal({ engagement, onClose, onSaved }: { engagement: Engagement; onClose: () => void; onSaved: () => void }) {
  const colleagues = useApi<{ user_id: string; full_name: string; job_title: string | null }[]>(`/organisations/${engagement.tenant_id}/colleagues`);
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState("preparer");
  const { busy, error, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await run(() => api(`/engagements/${engagement.id}/members`, { body: { user_id: userId, role } }))) onSaved();
  }

  return (
    <Modal open title="Add team member" onClose={onClose}>
      <form onSubmit={submit} className="grid gap-4">
        {(error || colleagues.error) && <Alert>{error ?? colleagues.error}</Alert>}
        <Field label="Person" hint="People in your organisation. Invite new people from the Organisation page.">
          <Select required value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Choose…</option>
            {(colleagues.data ?? []).map((c) => <option key={c.user_id} value={c.user_id}>{c.full_name}{c.job_title ? `, ${c.job_title}` : ""}</option>)}
          </Select>
        </Field>
        <Field label="Role" hint="One person can hold several roles, but the workflow never lets the same person prepare and review, or review and approve (unless your organisation allows two sign-offs).">
          <Select value={role} onChange={(e) => setRole(e.target.value)}>
            {Object.entries(ROLE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" busy={busy}>Add</Button>
        </div>
      </form>
    </Modal>
  );
}

type StandardsVersion = { id: string; framework: string; version_label: string; effective_from: string };

function PeriodModal({ engagement, onClose }: { engagement: Engagement; onClose: () => void }) {
  const router = useRouter();
  const { me } = useSession();
  const client = useApi<Client>(`/clients/${engagement.client_id}`);
  const standards = useApi<StandardsVersion[]>("/standards");
  const ifrs9 = (standards.data ?? []).filter((s) => s.framework === "IFRS 9");
  const [f, setF] = useState({ entity_id: "", label: "", period_start: "", reporting_date: "", standards_version_id: "", comparative_period_id: "" });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const priors = (engagement.periods ?? []).filter((p) => p.entity_id === f.entity_id);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const r = await run(() => api<{ id: string }>("/periods", { body: { ...f, engagement_id: engagement.id,
      standards_version_id: f.standards_version_id || ifrs9[0]?.id, comparative_period_id: f.comparative_period_id || null } }));
    if (r) router.push(`/periods/${r.id}`);
  }

  return (
    <Modal open title="New reporting period" onClose={onClose}>
      <form onSubmit={submit} className="grid gap-4">
        {(error || client.error || standards.error) && <Alert>{error ?? client.error ?? standards.error}</Alert>}
        <Field label="Legal entity">
          <Select required value={f.entity_id} onChange={set("entity_id")}>
            <option value="">Choose…</option>
            {(client.data?.entities ?? []).filter((x) => x.status === "active").map((x) => <option key={x.id} value={x.id}>{x.legal_name}</option>)}
          </Select>
        </Field>
        <Field label="Label" hint="e.g. FY2026 or Q4 2026"><Input required maxLength={50} value={f.label} onChange={set("label")} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Period start"><Input required type="date" value={f.period_start} onChange={set("period_start")} /></Field>
          <Field label="Reporting date"><Input required type="date" value={f.reporting_date} onChange={set("reporting_date")} /></Field>
        </div>
        <Field label="Standards version" hint="The version of IFRS 9 that this period is measured under. Recorded and frozen with the period.">
          <Select required value={f.standards_version_id || ifrs9[0]?.id || ""} onChange={set("standards_version_id")}>
            {ifrs9.map((s) => <option key={s.id} value={s.id}>{s.framework}: {s.version_label} (effective {fmtDate(s.effective_from)})</option>)}
          </Select>
        </Field>
        <Field label="Comparative period">
          <Select value={f.comparative_period_id} onChange={set("comparative_period_id")}>
            <option value="">None</option>
            {priors.map((p) => <option key={p.id} value={p.id}>{p.label} ({fmtDate(p.reporting_date)})</option>)}
          </Select>
        </Field>
        {!me && <Loading />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" busy={busy}>Create period</Button>
        </div>
      </form>
    </Modal>
  );
}
