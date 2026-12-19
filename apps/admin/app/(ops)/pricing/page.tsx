'use client';

import { useEffect, useState } from 'react';
import { api, hasPermission } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { DataGrid } from '../../../components/data-grid';
import { CancellationPolicyManager } from '../../../components/cancellation-policy-manager';
import { VehicleCategoriesManager } from '../../../components/vehicle-categories-manager';
import { FarePreview } from '../../../components/fare-preview';
import {
  BOOKABLE_SERVICES,
  confirmMessage,
  FareField,
  FarePayload,
  FareRow,
  payloadFromRow,
  serviceLabel,
  usesField,
  validateFare,
} from '../../../lib/fare';

const EMPTY_NEW = {
  serviceType: 'RIDE',
  vehicleClass: '*',
  currency: 'CAD',
  baseFare: '8',
  perKm: '1.4',
  perMinute: '0.25',
  perHour: '0',
  minFare: '12',
  minBidMultiplier: '0.8',
  maxBidMultiplier: '1.5',
  platformCommissionPct: '20',
  taxPct: '0',
  isActive: true,
};

function EditableNumber({
  row,
  field,
  disabled,
  width = 72,
}: {
  row: FareRow;
  field: string;
  disabled: boolean;
  width?: number;
}) {
  return (
    <input
      className="field"
      style={{ margin: 0, width }}
      defaultValue={String(row[field] ?? '')}
      disabled={disabled}
      onBlur={(e) => {
        row[field] = e.target.value;
      }}
    />
  );
}

const RATE_LABELS: [FareField, string][] = [
  ['baseFare', 'Base'],
  ['perKm', 'Per km'],
  ['perMinute', 'Per min'],
  ['perHour', 'Per hour'],
  ['minFare', 'Minimum'],
];

export default function PricingPage() {
  const { me } = useAuth();
  const canEdit = hasPermission(me?.permissions, 'pricing.edit');
  const [rows, setRows] = useState<FareRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [newRule, setNewRule] = useState(EMPTY_NEW);
  const [classes, setClasses] = useState<string[]>([]);
  const [preview, setPreview] = useState<FarePayload | null>(null);

  function load() {
    setLoading(true);
    setErr(null);
    api<FareRow[]>('/admin/fare-rules')
      .then(setRows)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
    api<{ slug: string; active: boolean }[]>('/admin/vehicle-categories')
      .then((res) => setClasses(res.filter((c) => c.active).map((c) => c.slug)))
      .catch(() => setClasses([]));
  }, []);

  /** Validates and confirms; returns false when nothing was saved. */
  async function submit(path: string, row: FareRow) {
    const payload = payloadFromRow(row);
    const invalid = validateFare(payload);
    if (invalid) {
      setErr(invalid);
      return false;
    }
    if (!window.confirm(confirmMessage(payload))) return false;
    setSaving(true);
    setErr(null);
    try {
      await api(path, { method: 'PUT', body: JSON.stringify(payload) });
      load();
      return true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setSaving(false);
    }
  }

  const save = (row: FareRow) => submit(`/admin/fare-rules/${row.id}`, row);

  async function remove(row: FareRow) {
    const name = `${serviceLabel(String(row.serviceType))} ${row.currency} rule (class ${row.vehicleClass})`;
    const effect =
      row.currency === 'CAD' ? ' New quotes for this class will use the "*" rule.' : '';
    if (!window.confirm(`Permanently delete the ${name}?${effect}`)) return;
    setSaving(true);
    setErr(null);
    try {
      await api(`/admin/fare-rules/${row.id}`, { method: 'DELETE' });
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function create() {
    if (await submit('/admin/fare-rules', newRule)) setNewRule(EMPTY_NEW);
  }

  const newField = (field: keyof typeof EMPTY_NEW, label: string) => (
    <label style={{ fontSize: 12 }}>
      {label}
      <input
        className="field"
        style={{ width: 76, margin: 0, display: 'block' }}
        type="number"
        min={0}
        step="any"
        value={String(newRule[field])}
        onChange={(e) => setNewRule({ ...newRule, [field]: e.target.value })}
      />
    </label>
  );

  return (
    <div>
      <h1 className="page-title">Pricing & Policy</h1>
      <p className="page-sub" id="services">
        Service types, vehicle classes, CAD rates, bid bounds, commission, taxes & cancellation policy
      </p>
      <div style={{ display: 'flex', gap: 10, margin: '14px 0 16px' }}>
        <a href="#services" className="btn ghost sm" style={{ fontWeight: 700 }}>
          Fare Rules
        </a>
        <a href="#vehicle-categories" className="btn ghost sm" style={{ fontWeight: 700 }}>
          Vehicle Categories
        </a>
        <a href="#cancellation" className="btn ghost sm" style={{ fontWeight: 700 }}>
          Cancellation Policy
        </a>
      </div>
      <p className="muted" style={{ fontSize: 13 }}>
        Changes apply to new quotes only; existing offers keep their price and commission. The class
        rule is chosen by the first vehicle category on the passenger&apos;s request, falling back to
        &quot;*&quot;. Commission is deducted from the driver; the passenger marketplace fee is fixed
        at 20%. Driver app previews assume 20% commission.
      </p>
      {!canEdit && <p className="muted">Read-only — pricing.edit required to save.</p>}
      <DataGrid
        rows={rows}
        loading={loading}
        error={err}
        persistKey="fare-rules"
        onRefresh={load}
        toolbar={
          canEdit ? (
            <div className="row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
              <label style={{ fontSize: 12 }}>
                Service
                <select
                  className="field"
                  style={{ margin: 0, display: 'block' }}
                  value={newRule.serviceType}
                  onChange={(e) =>
                    setNewRule({
                      ...newRule,
                      serviceType: e.target.value,
                      perHour: e.target.value === 'PER_HOUR' ? '45' : '0',
                    })
                  }
                >
                  {BOOKABLE_SERVICES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ fontSize: 12 }}>
                Vehicle class
                <select
                  className="field"
                  style={{ margin: 0, display: 'block' }}
                  value={newRule.vehicleClass}
                  onChange={(e) => setNewRule({ ...newRule, vehicleClass: e.target.value })}
                >
                  <option value="*">* (all others)</option>
                  {classes.map((slug) => (
                    <option key={slug} value={slug}>
                      {slug}
                    </option>
                  ))}
                </select>
              </label>
              {RATE_LABELS.filter(([f]) => usesField(newRule.serviceType, f)).map(([f, label]) => (
                <span key={f}>{newField(f, label)}</span>
              ))}
              {newField('minBidMultiplier', 'Min bid ×')}
              {newField('maxBidMultiplier', 'Max bid ×')}
              {newField('platformCommissionPct', 'Commission %')}
              {newField('taxPct', 'Tax %')}
              <button className="btn sm" disabled={saving} onClick={create}>
                Add rule
              </button>
            </div>
          ) : null
        }
        columns={[
          {
            key: 'serviceType',
            label: 'Service',
            type: 'enum',
            render: (r) =>
              serviceLabel(String(r.serviceType)) +
              (r.currency === 'CAD' ? '' : ` (${r.currency}, unused)`),
          },
          { key: 'vehicleClass', label: 'Class', type: 'enum' },
          ...RATE_LABELS.map(([field, label]) => ({
            key: field,
            label,
            type: 'number' as const,
            align: 'right' as const,
            render: (r: FareRow) =>
              usesField(String(r.serviceType), field) ? (
                <EditableNumber row={r} field={field} disabled={!canEdit} />
              ) : (
                <span className="muted">—</span>
              ),
          })),
          {
            key: 'minBidMultiplier',
            label: 'Min bid ×',
            type: 'number',
            align: 'right',
            render: (r) => (
              <EditableNumber row={r} field="minBidMultiplier" disabled={!canEdit} width={64} />
            ),
          },
          {
            key: 'maxBidMultiplier',
            label: 'Max bid ×',
            type: 'number',
            align: 'right',
            render: (r) => (
              <EditableNumber row={r} field="maxBidMultiplier" disabled={!canEdit} width={64} />
            ),
          },
          {
            key: 'platformCommissionPct',
            label: 'Commission %',
            type: 'number',
            align: 'right',
            render: (r) => (
              <EditableNumber
                row={r}
                field="platformCommissionPct"
                disabled={!canEdit}
                width={56}
              />
            ),
          },
          {
            key: 'taxPct',
            label: 'Tax %',
            type: 'number',
            align: 'right',
            render: (r) => <EditableNumber row={r} field="taxPct" disabled={!canEdit} width={56} />,
          },
          {
            key: 'isActive',
            label: 'Active',
            type: 'boolean',
            render: (r) =>
              canEdit ? (
                <input
                  type="checkbox"
                  defaultChecked={r.isActive !== false}
                  onChange={(e) => {
                    r.isActive = e.target.checked;
                  }}
                />
              ) : (
                String(r.isActive !== false)
              ),
          },
          {
            key: 'act',
            label: '',
            filterable: false,
            sortable: false,
            render: (r) => (
              <div className="row" style={{ gap: 6 }}>
                <button className="btn ghost sm" onClick={() => setPreview(payloadFromRow(r))}>
                  Preview
                </button>
                {canEdit && r.currency === 'CAD' && (
                  <button className="btn sm" disabled={saving} onClick={() => save(r)}>
                    Save
                  </button>
                )}
                {canEdit && !(r.currency === 'CAD' && r.vehicleClass === '*') && (
                  <button className="btn ghost sm" disabled={saving} onClick={() => remove(r)}>
                    Delete
                  </button>
                )}
              </div>
            ),
          },
        ]}
      />

      {preview && <FarePreview rule={preview} onClose={() => setPreview(null)} />}

      <VehicleCategoriesManager />

      <CancellationPolicyManager />
    </div>
  );
}
