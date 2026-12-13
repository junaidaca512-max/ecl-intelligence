"use client";

import { useRef, useState, type FormEvent } from "react";
import { Alert, Button, Card, Field, Select, Table, Td, Textarea } from "@/components/ui";
import { api, download, qs } from "@/lib/api";
import { fmtBytes, fmtDateTime, titleCase } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { Evidence } from "@/lib/types";

/** Evidence files for an engagement (optionally one period): list, upload, and download with a hash check. */
export function EvidencePanel({ engagementId, periodId, canUpload }: { engagementId: string; periodId?: string; canUpload: boolean }) {
  const list = useApi<Evidence[]>(`/evidence${qs({ engagement_id: engagementId, period_id: periodId })}`);
  const [open, setOpen] = useState(false);
  const dl = useAction();
  return (
    <Card title="Evidence files" actions={canUpload ? <Button variant="secondary" onClick={() => setOpen(!open)}>{open ? "Close" : "Upload file"}</Button> : undefined}>
      {open && <UploadForm engagementId={engagementId} periodId={periodId} onDone={() => { setOpen(false); list.reload(); }} />}
      {list.error && <Alert>{list.error}</Alert>}
      {dl.error && <Alert>{dl.error}</Alert>}
      <Table head={["File", "Purpose", "Period", "Size", "SHA-256", "Uploaded", ""]} empty="No files yet.">
        {(list.data ?? []).map((f) => (
          <tr key={f.id}>
            <Td className="font-medium">{f.original_filename}{f.description && <div className="text-xs text-slate-500">{f.description}</div>}</Td>
            <Td>{titleCase(f.purpose)}</Td>
            <Td>{f.period_label ?? "—"}</Td>
            <Td>{fmtBytes(f.size_bytes)}</Td>
            <Td><code className="text-xs" title={f.sha256}>{f.sha256.slice(0, 12)}…</code></Td>
            <Td className="whitespace-nowrap">{fmtDateTime(f.uploaded_at)}<div className="text-xs text-slate-500">{f.uploaded_by_name}</div></Td>
            <Td><Button variant="ghost" busy={dl.busy} onClick={() => dl.run(() => download(`/evidence/${f.id}/download`, f.original_filename))}>Download</Button></Td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

function UploadForm({ engagementId, periodId, onDone }: { engagementId: string; periodId?: string; onDone: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [purpose, setPurpose] = useState("evidence");
  const [description, setDescription] = useState("");
  const { busy, error, setError, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) { setError("Choose a file"); return; }
    if (file.size > 50 * 1024 * 1024) { setError("File is larger than the 50 MB limit"); return; }
    const form = new FormData();
    form.set("engagement_id", engagementId);
    if (periodId) form.set("period_id", periodId);
    form.set("purpose", purpose);
    if (description.trim()) form.set("description", description.trim());
    form.set("file", file);
    if (await run(() => api("/evidence", { form }))) onDone();
  }

  return (
    <form onSubmit={submit} className="mb-4 grid gap-3 rounded-md border border-slate-200 bg-slate-50 p-4">
      {error && <Alert>{error}</Alert>}
      <Field label="File" hint="Up to 50 MB. A SHA-256 hash is recorded on upload and checked on every download.">
        <input ref={fileRef} type="file" aria-label="File" className="text-sm" />
      </Field>
      <Field label="Purpose">
        <Select value={purpose} onChange={(e) => setPurpose(e.target.value)}>
          <option value="evidence">Evidence</option>
          <option value="source_upload">Source data</option>
          <option value="report">Report</option>
        </Select>
      </Field>
      <Field label="Description"><Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      <div><Button type="submit" busy={busy}>Upload</Button></div>
    </form>
  );
}
