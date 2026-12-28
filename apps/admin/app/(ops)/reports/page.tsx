'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ReportGrid, type ReportDataset } from '../../../components/report-grid';
import { api } from '../../../lib/api';

const KINDS = ['rides', 'finance', 'drivers', 'users'];

function Inner() {
  const router = useRouter();
  const params = useSearchParams();
  const kind = params.get('kind') ?? '';
  const known = KINDS.includes(kind);
  // Old Custom Export links: /reports and /reports?dataset=drivers.
  const dataset = params.get('dataset') ?? '';
  const fallback = KINDS.includes(dataset) ? dataset : 'rides';

  const [datasets, setDatasets] = useState<ReportDataset[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!known) router.replace(`/reports?kind=${fallback}`);
  }, [known, fallback, router]);

  const load = useCallback(() => {
    setErr(null);
    api<{ datasets: ReportDataset[] }>('/admin/reports/schema')
      .then((r) => setDatasets(r.datasets))
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(load, [load]);

  if (err) {
    return (
      <div>
        <h1 className="page-title">Reports</h1>
        <p className="err">{err}</p>
        <button type="button" className="btn ghost sm" onClick={load}>
          Try again
        </button>
      </div>
    );
  }
  const active = datasets?.find((d) => d.kind === kind);
  if (!active) return <p className="muted">Loading…</p>;
  return <ReportGrid key={active.kind} dataset={active} />;
}

export default function Page() {
  return (
    <Suspense>
      <Inner />
    </Suspense>
  );
}
