"use client";

import { Fragment, useState } from "react";
import { useSession } from "@/components/session";
import { Alert, Button, Card, Field, Input, Loading, PageHeader, Select, Table, Td } from "@/components/ui";
import { download, qs } from "@/lib/api";
import { fmtDateTime, titleCase } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { Client } from "@/lib/types";

type AuditRow = {
  id: number; at: string; action: string; table_name: string | null; row_id: string | null; client_name: string | null;
  actor_name: string; request_id: string | null; before: unknown; after: unknown;
};

const TABLES = ["tenants", "tenant_memberships", "profiles", "clients", "entities", "engagements", "engagement_members",
  "reporting_periods", "review_items", "review_comments", "evidence_files"];
const PAGE = 100;

export default function AuditPage() {
  const { tenant } = useSession();
  const clients = useApi<Client[]>(tenant ? `/clients${qs({ tenant_id: tenant.tenant_id })}` : null);
  const [f, setF] = useState({ client_id: "", table: "", action: "", date_from: "", date_to: "" });
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const params = { tenant_id: tenant?.tenant_id, ...f };
  const log = useApi<AuditRow[]>(tenant ? `/audit${qs({ ...params, limit: PAGE, offset })}` : null);
  const exp = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setOffset(0); setF({ ...f, [k]: e.target.value }); };

  return (
    <>
      <PageHeader title="Audit log" subtitle="Every change to business records, with who, when, and before and after values. Entries cannot be edited or deleted."
        actions={<Button variant="secondary" busy={exp.busy} onClick={() => exp.run(() => download(`/audit/export.csv${qs(params)}`, "audit-log.csv"))}>Export CSV</Button>} />
      {exp.error && <div className="mb-4"><Alert>{exp.error}</Alert></div>}
      <Card>
        <div className="mb-4 grid gap-3 md:grid-cols-5">
          <Field label="Client">
            <Select value={f.client_id} onChange={set("client_id")}>
              <option value="">All</option>
              {(clients.data ?? []).filter((c) => c.has_access !== false).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Record type">
            <Select value={f.table} onChange={set("table")}>
              <option value="">All</option>
              {TABLES.map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}
            </Select>
          </Field>
          <Field label="Action">
            <Select value={f.action} onChange={set("action")}>
              <option value="">All</option>
              {["INSERT", "UPDATE", "EVIDENCE_DOWNLOAD", "AUDIT_EXPORT", "SOD_EXCEPTION", "INTEGRITY_FAILURE"].map((a) => <option key={a}>{a}</option>)}
            </Select>
          </Field>
          <Field label="From"><Input type="date" value={f.date_from} onChange={set("date_from")} /></Field>
          <Field label="To"><Input type="date" value={f.date_to} onChange={set("date_to")} /></Field>
        </div>
        {log.error && <Alert>{log.error}</Alert>}
        {log.loading && !log.data ? <Loading /> : (
          <Table head={["When", "Who", "Action", "Record", "Client", ""]} empty="No entries match.">
            {(log.data ?? []).map((a) => (
              <Fragment key={a.id}>
                <tr>
                  <Td className="whitespace-nowrap">{fmtDateTime(a.at)}</Td>
                  <Td>{a.actor_name}</Td>
                  <Td><code className="text-xs">{a.action}</code></Td>
                  <Td>{a.table_name ? titleCase(a.table_name) : "—"}</Td>
                  <Td>{a.client_name ?? "—"}</Td>
                  <Td><Button variant="ghost" onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? "Hide" : "Details"}</Button></Td>
                </tr>
                {open === a.id && (
                  <tr>
                    <td colSpan={6} className="bg-slate-50 p-3">
                      <div className="grid gap-3 md:grid-cols-2">
                        <div><div className="mb-1 text-xs font-medium">Before</div><pre className="max-h-64 overflow-auto text-xs">{a.before ? JSON.stringify(a.before, null, 2) : "—"}</pre></div>
                        <div><div className="mb-1 text-xs font-medium">After</div><pre className="max-h-64 overflow-auto text-xs">{a.after ? JSON.stringify(a.after, null, 2) : "—"}</pre></div>
                      </div>
                      <div className="mt-2 text-xs text-slate-500">Entry {a.id} · record {a.row_id ?? "—"} · request {a.request_id ?? "—"}</div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </Table>
        )}
        <div className="mt-3 flex justify-between">
          <Button variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Newer</Button>
          <Button variant="secondary" disabled={(log.data?.length ?? 0) < PAGE} onClick={() => setOffset(offset + PAGE)}>Older</Button>
        </div>
      </Card>
    </>
  );
}
