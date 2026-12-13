"use client";

import Link from "next/link";
import { useSession } from "@/components/session";
import { Alert, Badge, Card, Loading, PageHeader, Table, Td } from "@/components/ui";
import { qs } from "@/lib/api";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { REVIEW_TYPES, type Period, type ReviewItem } from "@/lib/types";

type Dashboard = {
  period_status: { status: string; n: number }[];
  recent_periods: (Period & { client_name: string })[];
  accessible_clients: number;
};

export default function DashboardPage() {
  const { tenant, me } = useSession();
  const dash = useApi<Dashboard>(tenant ? `/dashboard${qs({ tenant_id: tenant.tenant_id })}` : null);
  const tasks = useApi<ReviewItem[]>("/reviews?scope=mine");
  const count = (s: string) => dash.data?.period_status.find((p) => p.status === s)?.n ?? 0;
  const myTasks = (tasks.data ?? []).filter((t) => me?.engagements.some((e) => e.engagement_id === t.engagement_id && e.tenant_id === tenant?.tenant_id));

  return (
    <>
      <PageHeader title="Dashboard" subtitle={`${tenant?.tenant_name} · reporting periods and review tasks`} />
      <Alert kind="info">
        ECL calculation modules are added from Phase 3. This phase provides organisations, clients, engagements,
        reporting periods, the review and approval workflow, evidence and the audit log.
      </Alert>
      {dash.error && <div className="mt-4"><Alert>{dash.error}</Alert></div>}
      <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
        {[
          ["Clients you can access", dash.data?.accessible_clients ?? "—", "/clients"],
          ["Open periods", count("open"), "/clients"],
          ["Locked periods", count("locked"), "/clients"],
          ["Your review tasks", myTasks.length, "/reviews"],
        ].map(([label, value, href]) => (
          <Link key={String(label)} href={String(href)} className="rounded-lg border border-slate-200 bg-white p-4 hover:border-brand-600">
            <div className="text-xs uppercase tracking-wide text-slate-500">{label}</div>
            <div className="mt-1 text-2xl font-semibold">{value}</div>
          </Link>
        ))}
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card title="Your review tasks" actions={<Link className="text-sm text-brand-700 hover:underline" href="/reviews">All reviews</Link>}>
          {tasks.loading ? <Loading /> : (
            <Table head={["Item", "Client", "Status", "Updated"]} empty="Nothing is waiting for you.">
              {myTasks.slice(0, 8).map((t) => (
                <tr key={t.id}>
                  <Td><Link className="text-brand-700 hover:underline" href={`/reviews/${t.id}`}>{t.title}</Link>
                    <div className="text-xs text-slate-500">{REVIEW_TYPES[t.object_type] ?? t.object_type}</div></Td>
                  <Td>{t.client_name}</Td>
                  <Td><Badge value={t.status} /></Td>
                  <Td className="whitespace-nowrap text-xs text-slate-500">{fmtDateTime(t.submitted_at ?? t.created_at)}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        <Card title="Recent reporting periods">
          {dash.loading ? <Loading /> : (
            <Table head={["Period", "Client and entity", "Reporting date", "Status"]} empty="No periods yet.">
              {(dash.data?.recent_periods ?? []).map((p) => (
                <tr key={p.id}>
                  <Td><Link className="text-brand-700 hover:underline" href={`/periods/${p.id}`}>{p.label}</Link></Td>
                  <Td>{p.client_name}<div className="text-xs text-slate-500">{p.entity_name}</div></Td>
                  <Td className="whitespace-nowrap">{fmtDate(p.reporting_date)}</Td>
                  <Td><Badge value={p.status} /></Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
