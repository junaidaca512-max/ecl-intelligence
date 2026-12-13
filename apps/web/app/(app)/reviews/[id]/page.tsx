"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useSession } from "@/components/session";
import { Alert, Badge, Button, Card, DefinitionList, Field, Loading, Modal, PageHeader, Select, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { fmtDateTime, titleCase } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import { REVIEW_TYPES, type Comment, type ReviewItem } from "@/lib/types";
import { stageText } from "@/lib/workflow";

type Action = "submit" | "start" | "complete" | "return" | "reject" | "approve";

const ACTION_TEXT: Record<Action, { label: string; title: string; reason: "required" | "optional" | "none"; help: string }> = {
  submit: { label: "Submit for review", title: "Submit for review", reason: "optional", help: "The content is frozen and hashed (SHA-256) on submission. Choose a reviewer who is not you." },
  start: { label: "Start review", title: "Start review", reason: "none", help: "" },
  complete: { label: "Complete review", title: "Complete review", reason: "required", help: "Record your review conclusion. An approver then signs off separately." },
  return: { label: "Return to preparer", title: "Return to preparer", reason: "required", help: "Explain what needs to change." },
  reject: { label: "Reject", title: "Reject", reason: "required", help: "Rejection closes this item permanently. A new item must be raised to try again." },
  approve: { label: "Approve", title: "Approve", reason: "optional", help: "Approval is final. The frozen content is re-verified against its hash, the period status changes, and the record becomes read-only." },
};

export default function ReviewPage() {
  const { id } = useParams<{ id: string }>();
  const item = useApi<ReviewItem>(`/reviews/${id}`);
  const [action, setAction] = useState<Action | null>(null);

  if (item.error) return <Alert>{item.error}</Alert>;
  if (!item.data) return <Loading />;
  const r = item.data;
  const actions = (r.actions ?? []) as string[];
  const buttons = (Object.keys(ACTION_TEXT) as Action[]).filter((a) => actions.includes(a));

  return (
    <>
      <PageHeader title={r.title}
        crumbs={[{ href: "/reviews", label: "Reviews and approvals" }]}
        subtitle={<>{REVIEW_TYPES[r.object_type] ?? r.object_type} · version {r.object_version} · <Badge value={r.status} /></>}
        actions={<div className="flex flex-wrap gap-2">
          {buttons.map((a) => (
            <Button key={a} variant={a === "reject" || a === "return" ? "secondary" : "primary"} onClick={() => setAction(a)}>{ACTION_TEXT[a].label}</Button>
          ))}
        </div>} />
      <div className="grid gap-6">
        <Alert kind={r.status === "approved" ? "success" : r.status === "rejected" ? "error" : "info"}>{stageText(r.status, r.reviewed_at)}{r.closed_reason ? ` Reason: ${r.closed_reason}` : ""}</Alert>
        <Card title="Sign-off">
          <DefinitionList items={[
            ["Client", r.client_name],
            ["Engagement", <Link key="e" className="text-brand-700 hover:underline" href={`/engagements/${r.engagement_id}`}>{r.engagement_name}</Link>],
            ["Period", r.period_id ? <Link key="p" className="text-brand-700 hover:underline" href={`/periods/${r.period_id}`}>{r.period_label}</Link> : "—"],
            ["Preparer", r.preparer_name ?? "—"],
            ["Reviewer", `${r.reviewer_name ?? "—"}${r.reviewed_at ? ` (review completed ${fmtDateTime(r.reviewed_at)})` : ""}`],
            ["Approver", `${r.approver_name ?? "—"}${r.approved_at ? ` (${fmtDateTime(r.approved_at)})` : ""}`],
            ["Sign-offs required", r.min_distinct_signoffs === 2 ? "2 distinct people (exception allowed by your organisation, logged)" : "3 distinct people"],
            ["Content hash (SHA-256)", r.content_sha256 ? <code key="h" className="break-all text-xs">{r.content_sha256}</code> : "Set on submission"],
          ]} />
        </Card>
        <Card title="Content">
          <pre className="max-h-80 overflow-auto rounded bg-slate-50 p-3 text-xs">{JSON.stringify(r.content, null, 2)}</pre>
        </Card>
        <Comments item={r} onChange={item.reload} />
        <Card title="History">
          <ol className="grid gap-2 text-sm">
            {(r.events ?? []).map((e, i) => (
              <li key={i} className="border-l-2 border-slate-200 pl-3">
                <div><span className="font-medium">{e.actor_name}</span> · {e.from_status ? `${titleCase(e.from_status)} to ` : ""}{titleCase(e.to_status)} · <span className="text-slate-500">{fmtDateTime(e.at)}</span></div>
                {e.reason && <div className="text-slate-600">{e.reason}</div>}
              </li>
            ))}
          </ol>
        </Card>
      </div>
      {action && <ActionModal item={r} action={action} onClose={() => setAction(null)} onDone={() => { setAction(null); item.reload(); }} />}
    </>
  );
}

function ActionModal({ item, action, onClose, onDone }: { item: ReviewItem; action: Action; onClose: () => void; onDone: () => void }) {
  const { me } = useSession();
  const meta = ACTION_TEXT[action];
  const [reason, setReason] = useState("");
  const [reviewer, setReviewer] = useState(item.reviewer_id ?? "");
  const { busy, error, run } = useAction();
  const needsMfa = action === "approve" && !me?.mfa;

  async function submit(e: FormEvent) {
    e.preventDefault();
    let body: unknown;
    if (action === "submit") body = { reviewer_id: reviewer, note: reason || null };
    else if (action === "approve") body = { note: reason || null };
    else if (action !== "start") body = { reason };
    if (await run(() => api(`/reviews/${item.id}/${action}`, { method: "POST", body: body ?? {} }))) onDone();
  }

  return (
    <Modal open title={meta.title} onClose={onClose}>
      <form onSubmit={submit} className="grid gap-4">
        {error && <Alert>{error}</Alert>}
        {needsMfa && <Alert kind="warning">Approval needs a session verified with your authenticator app. <Link className="underline" href={`/mfa?next=/reviews/${item.id}`}>Verify now</Link>.</Alert>}
        {meta.help && <p className="text-sm text-slate-600">{meta.help}</p>}
        {action === "submit" && (
          <Field label="Reviewer" hint="Reviewers on this engagement, excluding you.">
            <Select required value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
              <option value="">Choose…</option>
              {(item.reviewer_candidates ?? []).map((c) => <option key={c.user_id} value={c.user_id}>{c.full_name}</option>)}
            </Select>
          </Field>
        )}
        {meta.reason !== "none" && (
          <Field label={meta.reason === "required" ? "Reason" : "Note (optional)"}>
            <Textarea required={meta.reason === "required"} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" busy={busy} disabled={needsMfa}>{meta.label}</Button>
        </div>
      </form>
    </Modal>
  );
}

function Comments({ item, onChange }: { item: ReviewItem; onChange: () => void }) {
  const { me } = useSession();
  // Mirrors the server rule: the query author, the reviewer or an approver (not the preparer) may resolve.
  const canResolve = (c: Comment) => c.author_id === me?.id || (me?.id !== item.preparer_id &&
    ((item.my_roles ?? []).includes("approver") || (item.reviewer_id === me?.id && (item.my_roles ?? []).includes("reviewer"))));
  const canComment = (item.actions ?? []).includes("comment");
  const comments = item.comments ?? [];
  const top = comments.filter((c) => !c.parent_id);
  const replies = (id: string) => comments.filter((c) => c.parent_id === id);
  const openQueries = comments.filter((c) => c.kind === "query" && !c.resolved_at).length;

  return (
    <Card title={`Comments and queries${openQueries ? ` (${openQueries} open ${openQueries === 1 ? "query" : "queries"})` : ""}`}>
      {openQueries > 0 && <div className="mb-3"><Alert kind="warning">Open queries must be answered and resolved before this item can be approved.</Alert></div>}
      <div className="grid gap-3">
        {top.length === 0 && <p className="text-sm text-slate-500">No comments yet.</p>}
        {top.map((c) => (
          <div key={c.id} className="rounded-md border border-slate-200 p-3">
            <CommentBody c={c} />
            {c.kind === "query" && !c.resolved_at && canComment && canResolve(c) && replies(c.id).some((x) => x.kind === "response") && (
              <ResolveButton id={c.id} onDone={onChange} />
            )}
            <div className="mt-2 grid gap-2 border-l-2 border-slate-100 pl-3">
              {replies(c.id).map((x) => <CommentBody key={x.id} c={x} />)}
              {canComment && c.kind === "query" && !c.resolved_at && <CommentForm itemId={item.id} parent={c} onDone={onChange} />}
            </div>
          </div>
        ))}
        {canComment && <CommentForm itemId={item.id} onDone={onChange} />}
      </div>
    </Card>
  );
}

function CommentBody({ c }: { c: Comment }) {
  return (
    <div className="text-sm">
      <div className="mb-1 flex items-center gap-2 text-xs text-slate-500">
        <span className="font-medium text-slate-700">{c.author_name}</span>
        <Badge value={c.kind} />
        {c.kind === "query" && <Badge value={c.resolved_at ? "resolved" : "open"} />}
        <span>{fmtDateTime(c.created_at)}</span>
        {c.resolved_at && <span>resolved by {c.resolved_by_name} {fmtDateTime(c.resolved_at)}</span>}
      </div>
      <p className="whitespace-pre-wrap">{c.body}</p>
    </div>
  );
}

function ResolveButton({ id, onDone }: { id: string; onDone: () => void }) {
  const { busy, error, run } = useAction();
  return (
    <div className="mt-2">
      {error && <Alert>{error}</Alert>}
      <Button variant="secondary" busy={busy} onClick={async () => { if (await run(() => api(`/comments/${id}/resolve`, { method: "POST" }))) onDone(); }}>Mark query resolved</Button>
    </div>
  );
}

function CommentForm({ itemId, parent, onDone }: { itemId: string; parent?: Comment; onDone: () => void }) {
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<"comment" | "query">("comment");
  const { busy, error, run } = useAction();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const payload = parent ? { kind: "response", body, parent_id: parent.id } : { kind, body };
    if (await run(() => api(`/reviews/${itemId}/comments`, { body: payload }))) { setBody(""); onDone(); }
  }
  return (
    <form onSubmit={submit} className="grid gap-2">
      {error && <Alert>{error}</Alert>}
      <Textarea aria-label={parent ? "Response" : "Comment"} required rows={2} placeholder={parent ? "Respond to this query" : "Add a comment or raise a query"}
        value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex gap-2">
        {!parent && (
          <Select aria-label="Type" value={kind} onChange={(e) => setKind(e.target.value as "comment" | "query")}>
            <option value="comment">Comment</option>
            <option value="query">Query (must be resolved)</option>
          </Select>
        )}
        <Button type="submit" variant="secondary" busy={busy}>{parent ? "Respond" : "Post"}</Button>
      </div>
    </form>
  );
}
