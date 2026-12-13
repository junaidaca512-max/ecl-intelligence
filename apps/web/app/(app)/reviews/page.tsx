"use client";

import Link from "next/link";
import { useState } from "react";
import { Alert, Badge, Card, Loading, PageHeader, Select, Table, Td } from "@/components/ui";
import { qs } from "@/lib/api";
import { fmtDateTime } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { REVIEW_TYPES, type ReviewItem } from "@/lib/types";

const STATUSES = ["draft", "submitted", "in_review", "returned", "approved", "rejected", "superseded"];

export default function ReviewsPage() {
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [status, setStatus] = useState("");
  const list = useApi<ReviewItem[]>(`/reviews${qs({ scope, status: scope === "all" ? status : undefined })}`);

  return (
    <>
      <PageHeader title="Reviews and approvals" subtitle="Maker-checker sign-off. Nothing is approved automatically." />
      <Card actions={
        <div className="flex gap-2">
          <Select aria-label="Show" value={scope} onChange={(e) => setScope(e.target.value as "mine" | "all")}>
            <option value="mine">Waiting for me</option>
            <option value="all">All I can see</option>
          </Select>
          {scope === "all" && (
            <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Any status</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
            </Select>
          )}
        </div>}>
        {list.error && <Alert>{list.error}</Alert>}
        {list.loading && !list.data ? <Loading /> : (
          <Table head={["Item", "Client and engagement", "Period", "Status", "Preparer", "Reviewer", "Updated"]}
            empty={scope === "mine" ? "Nothing is waiting for you." : "No review items yet."}>
            {(list.data ?? []).map((r) => (
              <tr key={r.id}>
                <Td><Link className="font-medium text-brand-700 hover:underline" href={`/reviews/${r.id}`}>{r.title}</Link>
                  <div className="text-xs text-slate-500">{REVIEW_TYPES[r.object_type] ?? r.object_type} · v{r.object_version}</div></Td>
                <Td>{r.client_name}<div className="text-xs text-slate-500">{r.engagement_name}</div></Td>
                <Td>{r.period_label ?? "—"}</Td>
                <Td><Badge value={r.status} /></Td>
                <Td>{r.preparer_name ?? "—"}</Td>
                <Td>{r.reviewer_name ?? "—"}</Td>
                <Td className="whitespace-nowrap">{fmtDateTime(r.approved_at ?? r.submitted_at ?? r.created_at)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
