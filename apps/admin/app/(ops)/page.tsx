'use client';

import { Suspense } from 'react';
import { AnalyticsWorkspace } from '../../components/analytics/workspace';

export default function DashboardPage() {
  return (
    <Suspense fallback={<p className="muted">Loading dashboard…</p>}>
      <AnalyticsWorkspace />
    </Suspense>
  );
}
