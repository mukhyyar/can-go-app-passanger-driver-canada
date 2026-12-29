'use client';

import { Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ListPage, StatusCell, TimeCell } from '../../../components/list-page';
import { BOOKABLE_SERVICES, serviceLabel } from '../../../lib/fare';

function Inner() {
  const sp = useSearchParams();
  const bucket = sp.get('bucket') ?? '';
  const q = sp.get('q') ?? '';
  const service = sp.get('serviceType') ?? '';
  const query = (serviceType: string) =>
    new URLSearchParams({
      ...(bucket ? { bucket } : {}),
      ...(q ? { q } : {}),
      ...(serviceType ? { serviceType } : {}),
    }).toString();
  const title =
    bucket === 'requests' ? 'Ride requests' :
    bucket === 'active' ? 'Active trips' :
    bucket === 'completed' ? 'Completed rides' :
    bucket === 'cancelled' ? 'Cancelled rides' : 'Rides';
  const path = `/admin/rides?${query(service)}`;
  return (
    <ListPage
      title={title}
      toolbar={
        <div className="row" style={{ gap: 6 }} role="group" aria-label="Service">
          {[{ value: '', label: 'All' }, ...BOOKABLE_SERVICES].map((s) => (
            <Link
              key={s.value}
              href={`/rides?${query(s.value)}`}
              className={`btn sm ${service === s.value ? '' : 'ghost'}`}
              aria-current={service === s.value ? 'true' : undefined}
            >
              {s.label}
            </Link>
          ))}
        </div>
      }
      path={path} hrefFor={(r) => `/rides/${r.id}`}
      columns={[
        { key: 'publicCode', label: 'Code', type: 'text' },
        { key: 'status', label: 'Status', type: 'enum', render: (r) => <StatusCell value={r.status} /> },
        { key: 'serviceType', label: 'Service', type: 'enum', getValue: (r) => serviceLabel(String(r.serviceType)) },
        { key: 'pickupAt', label: 'Pickup', type: 'date', render: (r) => <TimeCell value={r.pickupAt} /> },
        { key: 'fromLabel', label: 'From', type: 'text' },
        { key: 'toLabel', label: 'To', type: 'text' },
      ]}
    />
  );
}

export default function Page() {
  return <Suspense><Inner /></Suspense>;
}
