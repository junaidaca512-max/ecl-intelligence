"use client";

import { Alert, Badge, Card, Loading, PageHeader, Table, Td } from "@/components/ui";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { useApi } from "@/lib/hooks";

type Reference = { id: string; standard: string; paragraph: string; topic: string; source_url: string; verified_at: string | null; verified_by_name: string | null };
type Version = { id: string; framework: string; version_label: string; effective_from: string; source_url: string; notes: string | null; references: Reference[] };

export default function StandardsPage() {
  const versions = useApi<Version[]>("/standards");
  return (
    <>
      <PageHeader title="Standards register" subtitle="The versions of IFRS that periods are measured under, and the paragraphs the platform relies on. Paragraph text is not reproduced: follow the links to the authorised source." />
      {versions.error && <Alert>{versions.error}</Alert>}
      {!versions.data ? <Loading /> : (
        <div className="grid gap-6">
          <Alert kind="warning">Paragraph references marked “Not verified” were drafted from knowledge and must be checked against the authorised IFRS text before the methodology is frozen.</Alert>
          {versions.data.map((v) => (
            <Card key={v.id} title={`${v.framework}: ${v.version_label}`}>
              <p className="mb-3 text-sm text-slate-600">Effective {fmtDate(v.effective_from)} · <a className="text-brand-700 underline" href={v.source_url} target="_blank" rel="noreferrer">IFRS Foundation source</a>{v.notes ? ` · ${v.notes}` : ""}</p>
              <Table head={["Paragraph", "Topic", "Verification"]} empty="No references recorded.">
                {v.references.map((r) => (
                  <tr key={r.id}>
                    <Td className="whitespace-nowrap font-medium"><a className="text-brand-700 hover:underline" href={r.source_url} target="_blank" rel="noreferrer">{r.standard} {r.paragraph}</a></Td>
                    <Td>{r.topic}</Td>
                    <Td>{r.verified_at ? <span>Verified by {r.verified_by_name} {fmtDateTime(r.verified_at)}</span> : <Badge value="not_verified" label="Not verified" />}</Td>
                  </tr>
                ))}
              </Table>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
