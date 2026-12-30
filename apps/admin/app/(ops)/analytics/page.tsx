'use client';

import { Suspense } from 'react';
import { PlacesAnalytics } from '../../../components/analytics/places';

export default function Page() {
  return (
    <Suspense fallback={<p className="muted">Loading…</p>}>
      <PlacesAnalytics />
    </Suspense>
  );
}
