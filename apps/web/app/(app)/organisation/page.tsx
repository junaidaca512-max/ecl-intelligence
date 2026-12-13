"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useSession } from "@/components/session";
import { Alert, Badge, Button, Card, DefinitionList, Field, Input, Loading, Modal, PageHeader, Select, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { fmtDateTime } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import { TENANT_KINDS } from "@/lib/types";

type Tenant = { id: string; name: string; kind: string; admins_see_all_clients: boolean; min_distinct_signoffs: number;
  data_region: string; created_at: string; is_admin: boolean };
type Member = { user_id: string; email: string; full_name: string | null; job_title: string | null; role: string;
  status: string; mfa_enrolled: boolean; last_sign_in_at: string | null; invited_pending: boolean };

export default function OrganisationPage() {
  const { tenant, me, refresh } = useSession();
  const org = useApi<Tenant>(tenant ? `/organisations/${tenant.tenant_id}` : null);
  const isAdmin = Boolean(org.data?.is_admin);
  const members = useApi<Member[]>(tenant && isAdmin ? `/organisations/${tenant.tenant_id}/members` : null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const save = useAction();

  async function update(changes: Partial<Tenant>) {
    if (!tenant) return;
    const ok = await save.run(() => api(`/organisations/${tenant.tenant_id}`, { method: "PATCH", body: changes }));
    if (ok) { org.reload(); refresh(); }
  }

  async function setMember(m: Member, role: string, status: string) {
    if (!tenant) return;
    const ok = await save.run(() => api(`/organisations/${tenant.tenant_id}/members/${m.user_id}`, { method: "PATCH", body: { role, status } }));
    if (ok) members.reload();
  }

  if (org.loading || !org.data) return org.error ? <Alert>{org.error}</Alert> : <Loading />;
  const t = org.data;

  return (
    <>
      <PageHeader title={t.name} subtitle="Organisation settings and members" />
      {!isAdmin && tenant?.role === "org_admin" && (
        <div className="mb-4"><Alert kind="warning">You are an administrator. Admin settings are hidden until you sign in with multi-factor authentication. <Link className="underline" href="/mfa?next=/organisation">Verify now</Link>.</Alert></div>
      )}
      {save.error && <div className="mb-4"><Alert>{save.error}</Alert></div>}
      <div className="grid gap-6">
        <Card title="Settings">
          <DefinitionList items={[
            ["Type", TENANT_KINDS[t.kind] ?? t.kind],
            ["Data region", t.data_region],
            ["Created", fmtDateTime(t.created_at)],
            ["Your role", tenant?.role === "org_admin" ? "Administrator" : "Member"],
          ]} />
          <div className="mt-6 grid gap-4 border-t border-slate-100 pt-4 md:grid-cols-2">
            <Field label="Administrator access to client data"
              hint="Off: administrators manage set-up but see a client's data only when they hold a role on its engagement (ethical walls).">
              <Select disabled={!isAdmin || save.busy} value={t.admins_see_all_clients ? "on" : "off"}
                onChange={(e) => update({ admins_see_all_clients: e.target.value === "on" })}>
                <option value="off">Off (engagement members only)</option>
                <option value="on">On (administrators see all clients)</option>
              </Select>
            </Field>
            <Field label="Sign-offs required for approval"
              hint="Three: preparer, reviewer and approver must be different people. Two: the reviewer may also approve; each such approval is logged as an exception.">
              <Select disabled={!isAdmin || save.busy} value={t.min_distinct_signoffs}
                onChange={(e) => update({ min_distinct_signoffs: Number(e.target.value) })}>
                <option value={3}>Three distinct people</option>
                <option value={2}>Two distinct people (logged exception)</option>
              </Select>
            </Field>
          </div>
        </Card>

        {isAdmin && (
          <Card title="Members" actions={<Button onClick={() => setInviteOpen(true)}>Invite member</Button>}>
            {members.loading ? <Loading /> : (
              <Table head={["Name", "E-mail", "Role", "MFA", "Status", "Last sign-in", ""]}>
                {(members.data ?? []).map((m) => (
                  <tr key={m.user_id}>
                    <Td>{m.full_name ?? <span className="text-slate-400">Profile not completed</span>}
                      {m.job_title && <div className="text-xs text-slate-500">{m.job_title}</div>}</Td>
                    <Td className="text-xs">{m.email}{m.invited_pending && <div className="text-amber-700">Invitation not yet accepted</div>}</Td>
                    <Td>{m.role === "org_admin" ? "Administrator" : "Member"}</Td>
                    <Td>{m.mfa_enrolled ? "Enrolled" : <span className="text-amber-700">Not set up</span>}</Td>
                    <Td><Badge value={m.status} /></Td>
                    <Td className="whitespace-nowrap text-xs text-slate-500">{fmtDateTime(m.last_sign_in_at)}</Td>
                    <Td>
                      {m.user_id !== me?.id && (
                        <Select aria-label={`Change ${m.full_name ?? m.email}`} value="" disabled={save.busy}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v === "admin") setMember(m, "org_admin", m.status);
                            if (v === "member") setMember(m, "member", m.status);
                            if (v === "deactivate") setMember(m, m.role, "archived");
                            if (v === "activate") setMember(m, m.role, "active");
                          }}>
                          <option value="">Change…</option>
                          {m.role !== "org_admin" && <option value="admin">Make administrator</option>}
                          {m.role === "org_admin" && <option value="member">Make member</option>}
                          {m.status === "active" ? <option value="deactivate">Deactivate</option> : <option value="activate">Reactivate</option>}
                        </Select>
                      )}
                    </Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        )}
      </div>
      <InviteModal open={inviteOpen} onClose={() => setInviteOpen(false)} tenantId={t.id} onDone={() => { setInviteOpen(false); members.reload(); }} />
    </>
  );
}

function InviteModal({ open, onClose, tenantId, onDone }: { open: boolean; onClose: () => void; tenantId: string; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState("member");
  const [result, setResult] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const res = await run(() => api<{ invitation_sent: boolean }>(`/organisations/${tenantId}/invitations`,
      { body: { email, full_name: fullName, role } }));
    if (res) {
      setResult(res.invitation_sent ? `Invitation e-mail sent to ${email}.` : `${email} already had an account and was added.`);
      setEmail(""); setFullName("");
      onDone();
    }
  }

  return (
    <Modal open={open} onClose={() => { setResult(null); onClose(); }} title="Invite a member">
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {result && <Alert kind="success">{result}</Alert>}
        <Field label="E-mail"><Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Full name"><Input required value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
        <Field label="Organisation role" hint="Engagement roles (preparer, reviewer, approver…) are given on each engagement.">
          <Select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="member">Member</option>
            <option value="org_admin">Administrator</option>
          </Select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" busy={busy}>Send invitation</Button>
        </div>
      </form>
    </Modal>
  );
}
