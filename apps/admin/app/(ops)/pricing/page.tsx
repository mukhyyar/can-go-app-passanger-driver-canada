'use client';

import { useState } from 'react';
import { hasPermission } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { CancellationPolicyManager } from '../../../components/cancellation-policy-manager';
import { FareRulesManager } from '../../../components/fare-rules-manager';
import { WaitingTimesManager } from '../../../components/waiting-times-manager';
import { VehicleCategoriesManager } from '../../../components/vehicle-categories-manager';

export default function PricingPage() {
  const { me } = useAuth();
  const canEdit = hasPermission(me?.permissions, 'pricing.edit');
  const [refreshKey, setRefreshKey] = useState(0);

  return (
    <div>
      <h1 className="page-title">Pricing & Policy</h1>
      <p className="page-sub">
        Service types, vehicle classes, CAD rates, bid bounds, commission, taxes & cancellation policy
      </p>
      <div style={{ display: 'flex', gap: 10, margin: '14px 0 16px' }}>
        <a href="#services" className="btn ghost sm" style={{ fontWeight: 700 }}>
          Fare Rules
        </a>
        <a href="#vehicle-categories" className="btn ghost sm" style={{ fontWeight: 700 }}>
          Vehicle Categories
        </a>
        <a href="#waiting" className="btn ghost sm" style={{ fontWeight: 700 }}>
          Waiting Time
        </a>
        <a href="#cancellation" className="btn ghost sm" style={{ fontWeight: 700 }}>
          Cancellation Policy
        </a>
      </div>
      <p className="muted" style={{ fontSize: 13 }}>
        Each driver&apos;s bid limits, commission and tax come from the category of the vehicle they
        bid with. Changes apply to new requests only. Commission is deducted from the driver; the
        passenger marketplace fee is fixed at 20%. The driver app shows this commission from version 1.0.2; older versions show 20%.
      </p>
      {!canEdit && <p className="muted">Read-only — pricing.edit required to save.</p>}

      <FareRulesManager refreshKey={refreshKey} />

      <VehicleCategoriesManager onSaved={() => setRefreshKey((k) => k + 1)} />

      <WaitingTimesManager />

      <CancellationPolicyManager />
    </div>
  );
}
