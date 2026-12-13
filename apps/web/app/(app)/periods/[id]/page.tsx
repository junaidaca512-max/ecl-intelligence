"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { EvidencePanel } from "@/components/evidence";
import { Alert, Badge, Button, Card, DefinitionList, Field, Input, Loading, Modal, PageHeader, Table, Td, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import { REVIEW_TYPES, type Period } from "@/lib/types";
import { availableRequests, OPEN_REVIEW_STATUSES, type RequestType } from "@/lib/workflow";

export default function PeriodPage() {
  const { id } = useParams<{ id: string }>();
  const period = useApi<Period>(`/periods/${id}`);
  const [editOpen, setEditOpen] = useState(false);
  const [request, setRequest] = useState<RequestType | null>(null);

  if (period.error) return <Alert>{period.error}</Alert>;
  if (!period.data) return <Loading />;
  const p = period.data;
  const roles = p.my_roles ?? [];
  const canPrepare = roles.includes("manager") || roles.includes("preparer");
  const openReview = (p.reviews ?? []).find((r) => OPEN_REVIEW_STATUSES.includes(r.status));
  const requests = roles.includes("preparer") && !openReview ? availableRequests(p.status) : [];

  return (
    <>
      <PageHeader title={`${p.label}: ${p.entity_name}`}
        crumbs={[{ href: "/clients", label: "Clients" }, { href: `/clients/${p.client_id}`, label: p.client_name ?? "Client" },
          { href: `/engagements/${p.engagement_id}`, label: p.engagement_name ?? "Engagement" }]}
        subtitle={<>Reporting period · <Badge value={p.status} /></>}
        actions={<div className="flex gap-2">
          {canPrepare && p.status === "open" && !openReview && <Button variant="secondary" onClick={() => setEditOpen(true)}>Edit</Button>}
          {requests.map((r) => <Button key={r} onClick={() => setRequest(r)}>Request: {REVIEW_TYPES[r].toLowerCase()}</Button>)}
        </div>} />
      <div className="grid gap-6">
        {openReview && (
          <Alert kind="info">A {REVIEW_TYPES[openReview.object_type]?.toLowerCase() ?? "review"} request is in progress (<Link className="underline" href={`/reviews/${openReview.id}`}>{openReview.title}</Link>). The period cannot be edited until that request is approved or rejected.</Alert>
        )}
        {p.status !== "open" && (
          <Alert kind="warning">This period is {p.status}. Its data cannot be changed{p.status === "locked" ? " unless an approved reopen request unlocks it" : ""}.</Alert>
        )}
        <Card title="Period details">
          <DefinitionList items={[
            ["Client", p.client_name ?? "—"],
            ["Legal entity", p.entity_name ?? "—"],
            ["Functional currency", p.functional_currency ?? "—"],
            ["Period", `${fmtDate(p.period_start)} to ${fmtDate(p.reporting_date)}`],
            ["Standards version", p.standards_label ?? "—"],
            ["Comparative period", p.comparative_label ?? "None"],
            ["Locked", fmtDateTime(p.locked_at)],
            ["Closed", fmtDateTime(p.closed_at)],
          ]} />
          <p className="mt-4 text-xs text-slate-500">ECL calculations are added in later phases. In Phase 1 a period records the entity, dates and standards version, holds evidence, and is locked, reopened or closed only through an approved review.</p>
        </Card>
        <Card title="Status change requests">
          <Table head={["Request", "Version", "Status", "Submitted", "Approved"]} empty="No requests yet.">
            {(p.reviews ?? []).map((r) => (
              <tr key={r.id}>
                <Td><Link className="font-medium text-brand-700 hover:underline" href={`/reviews/${r.id}`}>{r.title}</Link><div className="text-xs text-slate-500">{REVIEW_TYPES[r.object_type] ?? r.object_type}</div></Td>
                <Td>v{r.object_version}</Td>
                <Td><Badge value={r.status} /></Td>
                <Td>{fmtDateTime(r.submitted_at)}</Td>
                <Td>{fmtDateTime(r.approved_at)}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        <EvidencePanel engagementId={p.engagement_id} periodId={p.id}
          canUpload={roles.some((r) => ["manager", "preparer", "reviewer", "approver", "model_validator"].includes(r))} />
      </div>
      {editOpen && <EditModal period={p} onClose={() => setEditOpen(false)} onSaved={() => { setEditOpen(false); period.reload(); }} />}
      {request && <RequestModal period={p} type={request} onClose={() => setRequest(null)} />}
    </>
  );
}

function EditModal({ period, onClose, onSaved }: { period: Period; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ label: period.label, period_start: period.period_start, reporting_date: period.reporting_date });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await run(() => api(`/periods/${period.id}`, { method: "PATCH", body: { ...f, comparative_period_id: period.comparative_period_id } }))) onSaved();
  }
  return (
    <Modal open title="Edit period" onClose={onClose}>
      <form onSubmit={submit} className="grid gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Label"><Input required maxLength={50} value={f.label} onChange={set("label")} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Period start"><Input required type="date" value={f.period_start} onChange={set("period_start")} /></Field>
          <Field label="Reporting date"><Input required type="date" value={f.reporting_date} onChange={set("reporting_date")} /></Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" busy={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function RequestModal({ period, type, onClose }: { period: Period; type: RequestType; onClose: () => void }) {
  const router = useRouter();
  const [title, setTitle] = useState(`${REVIEW_TYPES[type]}: ${period.label} ${period.entity_name ?? ""}`.trim());
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const r = await run(() => api<{ id: string }>("/reviews", { body: { engagement_id: period.engagement_id, object_type: type,
      object_id: period.id, title, content: { reason } } }));
    if (r) router.push(`/reviews/${r.id}`);
  }
  return (
    <Modal open title={`Request: ${REVIEW_TYPES[type].toLowerCase()}`} onClose={onClose}>
      <form onSubmit={submit} className="grid gap-4">
        {error && <Alert>{error}</Alert>}
        <p className="text-sm text-slate-600">This creates a draft review item. The change happens only after a different reviewer and approver sign it off.</p>
        <Field label="Title"><Input required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Reason"><Textarea required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" busy={busy}>Create draft</Button>
        </div>
      </form>
    </Modal>
  );
}
