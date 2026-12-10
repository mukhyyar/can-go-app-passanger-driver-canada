'use client';

import Link from 'next/link';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { api } from '../../../lib/api';

type ReportKind = 'rides' | 'finance' | 'drivers' | 'users';
type ReportFieldDef = { key: string; label: string };
type ReportDatasetMeta = {
  kind: ReportKind;
  label: string;
  description: string;
  fields: ReportFieldDef[];
};

const FALLBACK_DATASETS: ReportDatasetMeta[] = [
  {
    kind: 'rides',
    label: 'Ride Reports',
    description: 'Booked, active, completed, and cancelled rides',
    fields: [
      { key: 'id', label: 'Ride ID' },
      { key: 'publicCode', label: 'Public Code' },
      { key: 'status', label: 'Status' },
      { key: 'serviceType', label: 'Service Type' },
      { key: 'from', label: 'Pickup Location' },
      { key: 'to', label: 'Drop-off Location' },
      { key: 'pickupAt', label: 'Pickup Time' },
      { key: 'currency', label: 'Currency' },
      { key: 'adults', label: 'Adults' },
      { key: 'isRoundTrip', label: 'Round Trip' },
      { key: 'promoCode', label: 'Promo Code' },
      { key: 'createdAt', label: 'Created At' },
    ],
  },
  {
    kind: 'finance',
    label: 'Financial Reports',
    description: 'Payments, fares, and payment gateway records',
    fields: [
      { key: 'id', label: 'Payment ID' },
      { key: 'rideId', label: 'Ride ID' },
      { key: 'rideCode', label: 'Ride Code' },
      { key: 'amount', label: 'Amount' },
      { key: 'currency', label: 'Currency' },
      { key: 'status', label: 'Status' },
      { key: 'provider', label: 'Provider' },
      { key: 'paymentMode', label: 'Payment Mode' },
      { key: 'paymentMethod', label: 'Payment Method' },
      { key: 'providerRef', label: 'Provider Ref' },
      { key: 'createdAt', label: 'Created At' },
    ],
  },
  {
    kind: 'drivers',
    label: 'Driver Reports',
    description: 'Driver profiles, KYC status, activation, and Stripe status',
    fields: [
      { key: 'id', label: 'Driver Profile ID' },
      { key: 'userId', label: 'User ID' },
      { key: 'fullName', label: 'Full Name' },
      { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone' },
      { key: 'approvalStatus', label: 'KYC Status' },
      { key: 'isActivated', label: 'Activated' },
      { key: 'drivingEnabled', label: 'Driving Enabled' },
      { key: 'suspended', label: 'Suspended' },
      { key: 'city', label: 'City' },
      { key: 'province', label: 'Province' },
      { key: 'stripeAccountStatus', label: 'Stripe Status' },
      { key: 'createdAt', label: 'Created At' },
    ],
  },
  {
    kind: 'users',
    label: 'User Reports',
    description:
      'Registered user accounts, roles, verification, and suspension status',
    fields: [
      { key: 'id', label: 'User ID' },
      { key: 'name', label: 'Full Name' },
      { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone' },
      { key: 'phoneVerified', label: 'Phone Verified' },
      { key: 'role', label: 'Role' },
      { key: 'suspended', label: 'Suspended' },
      { key: 'createdAt', label: 'Created At' },
    ],
  },
];

const SHORT_TAB_LABEL: Record<ReportKind, string> = {
  rides: 'Rides',
  finance: 'Financial',
  drivers: 'Drivers',
  users: 'Users',
};

function isValidKind(v: string | null): v is ReportKind {
  return v === 'rides' || v === 'finance' || v === 'drivers' || v === 'users';
}

function buildSelectionMap(
  list: ReportDatasetMeta[],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const ds of list) {
    out[ds.kind] = ds.fields.map((f) => f.key);
  }
  return out;
}

function formatError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw) as { message?: string | string[] };
    if (Array.isArray(parsed?.message)) return parsed.message.join(', ');
    if (typeof parsed?.message === 'string') return parsed.message;
  } catch {
    // Plain-text error message
  }
  return raw || 'Export failed';
}

function triggerCsvDownload(csv: string, filename: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Inner() {
  const searchParams = useSearchParams();
  const rawKind = searchParams.get('kind');
  const requestedDataset = searchParams.get('dataset');
  const isCustom = !rawKind;

  const [datasets, setDatasets] =
    useState<ReportDatasetMeta[]>(FALLBACK_DATASETS);
  const [customKind, setCustomKind] = useState<ReportKind>(
    isValidKind(requestedDataset) ? requestedDataset : 'rides',
  );
  const [selectedByKind, setSelectedByKind] = useState<
    Record<string, string[]>
  >(() => buildSelectionMap(FALLBACK_DATASETS));
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (isValidKind(requestedDataset)) {
      setCustomKind(requestedDataset);
    }
  }, [requestedDataset]);

  useEffect(() => {
    let active = true;
    api<{ datasets: ReportDatasetMeta[] }>('/admin/reports/schema')
      .then((res) => {
        if (!active || !res?.datasets?.length) return;
        setDatasets(res.datasets);
        setSelectedByKind((prev) => {
          const next = { ...prev };
          for (const ds of res.datasets) {
            const validKeys = new Set(ds.fields.map((f) => f.key));
            if (!(ds.kind in next)) {
              next[ds.kind] = ds.fields.map((f) => f.key);
            } else {
              next[ds.kind] = next[ds.kind].filter((k) => validKeys.has(k));
            }
          }
          return next;
        });
      })
      .catch(() => {
        // Keep FALLBACK_DATASETS
      });
    return () => {
      active = false;
    };
  }, []);

  const presetKind: ReportKind = isValidKind(rawKind) ? rawKind : 'rides';
  const activeKind: ReportKind = isCustom ? customKind : presetKind;
  const activeDataset = useMemo(
    () => datasets.find((d) => d.kind === activeKind) ?? datasets[0],
    [datasets, activeKind],
  );

  const selectedSet = useMemo(
    () =>
      new Set(
        selectedByKind[activeKind] ?? activeDataset.fields.map((f) => f.key),
      ),
    [selectedByKind, activeKind, activeDataset],
  );

  const orderedSelectedFields = useMemo(
    () =>
      activeDataset.fields
        .map((f) => f.key)
        .filter((k) => selectedSet.has(k)),
    [activeDataset, selectedSet],
  );

  function toggleField(key: string) {
    setErr(null);
    setSelectedByKind((prev) => {
      const current = new Set(
        prev[activeKind] ?? activeDataset.fields.map((f) => f.key),
      );
      if (current.has(key)) current.delete(key);
      else current.add(key);
      return { ...prev, [activeKind]: Array.from(current) };
    });
  }

  function selectAllFields() {
    setErr(null);
    setSelectedByKind((prev) => ({
      ...prev,
      [activeKind]: activeDataset.fields.map((f) => f.key),
    }));
  }

  function uncheckAllFields() {
    setErr(null);
    setSelectedByKind((prev) => ({
      ...prev,
      [activeKind]: [],
    }));
  }

  async function runExport(customFields?: string[]) {
    if (customFields && customFields.length === 0) {
      setErr('Select at least one field to export.');
      return;
    }
    if (fromDate && toDate && fromDate > toDate) {
      setErr('"From" date must be before or equal to "To" date.');
      return;
    }

    setBusy(true);
    setErr(null);
    try {
      const params = new URLSearchParams();
      if (customFields) {
        params.set('fields', customFields.join(','));
      }
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);

      const qs = params.toString();
      const path = `/admin/reports/${activeKind}${qs ? `?${qs}` : ''}`;
      const csv = await api<string>(path, { rawText: true });
      const dateStamp = new Date().toISOString().slice(0, 10);
      const prefix = customFields ? 'canride-custom' : 'canride';
      triggerCsvDownload(csv, `${prefix}-${activeKind}-${dateStamp}.csv`);
    } catch (e) {
      setErr(formatError(e));
    } finally {
      setBusy(false);
    }
  }

  if (!isCustom) {
    return (
      <div>
        <h1 className="page-title">{activeDataset.label}</h1>
        <p className="page-sub">{activeDataset.description}</p>

        <div
          style={{
            background: '#fff',
            border: '1px solid var(--line)',
            borderRadius: 12,
            padding: 20,
            maxWidth: 820,
          }}
        >
          <div style={{ marginBottom: 16 }}>
            <div
              style={{
                fontSize: 12,
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: 'var(--muted)',
                marginBottom: 8,
              }}
            >
              Included Columns ({activeDataset.fields.length})
            </div>
            <div className="row" style={{ gap: 6 }}>
              {activeDataset.fields.map((f) => (
                <span key={f.key} className="chip">
                  {f.label}
                </span>
              ))}
            </div>
          </div>

          <div style={{ marginBottom: 18 }}>
            <div
              style={{
                fontSize: 12,
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: 'var(--muted)',
                marginBottom: 8,
              }}
            >
              Date Range (Optional)
            </div>
            <div className="row" style={{ gap: 10, alignItems: 'flex-end' }}>
              <label style={{ flex: '1 1 160px', maxWidth: 210 }}>
                <span
                  style={{
                    display: 'block',
                    fontSize: 12,
                    color: 'var(--muted)',
                    marginBottom: 4,
                  }}
                >
                  From
                </span>
                <input
                  type="date"
                  className="field"
                  style={{ marginBottom: 0 }}
                  value={fromDate}
                  onChange={(e) => {
                    setErr(null);
                    setFromDate(e.target.value);
                  }}
                />
              </label>
              <label style={{ flex: '1 1 160px', maxWidth: 210 }}>
                <span
                  style={{
                    display: 'block',
                    fontSize: 12,
                    color: 'var(--muted)',
                    marginBottom: 4,
                  }}
                >
                  To
                </span>
                <input
                  type="date"
                  className="field"
                  style={{ marginBottom: 0 }}
                  value={toDate}
                  onChange={(e) => {
                    setErr(null);
                    setToDate(e.target.value);
                  }}
                />
              </label>
              {(fromDate || toDate) && (
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => {
                    setFromDate('');
                    setToDate('');
                    setErr(null);
                  }}
                >
                  Clear dates
                </button>
              )}
            </div>
          </div>

          {err && (
            <div className="err" style={{ marginBottom: 14 }}>
              {err}
            </div>
          )}

          <div className="row" style={{ gap: 10 }}>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => runExport()}
            >
              {busy
                ? 'Exporting...'
                : `Download ${SHORT_TAB_LABEL[activeKind]} CSV`}
            </button>
            <Link
              href={`/reports?dataset=${activeKind}`}
              className="btn ghost"
            >
              Customize fields in Custom Export →
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <h1 className="page-title">Custom Export</h1>
      <p className="page-sub">
        Choose a dataset, select or uncheck the exact fields to include, and
        export a custom CSV.
      </p>

      <div
        style={{
          background: '#fff',
          border: '1px solid var(--line)',
          borderRadius: 12,
          padding: 20,
          maxWidth: 920,
        }}
      >
        <div style={{ marginBottom: 20 }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
              color: 'var(--muted)',
              marginBottom: 8,
            }}
          >
            1. Dataset
          </div>
          <div className="row" style={{ gap: 8 }}>
            {datasets.map((ds) => {
              const active = ds.kind === activeKind;
              return (
                <button
                  key={ds.kind}
                  type="button"
                  onClick={() => {
                    setCustomKind(ds.kind);
                    setErr(null);
                  }}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 10,
                    border: active
                      ? '1px solid var(--brand)'
                      : '1px solid var(--line)',
                    background: active ? 'var(--brand-soft)' : '#fff',
                    color: active ? 'var(--brand)' : 'var(--text)',
                    fontWeight: active ? 700 : 600,
                    cursor: 'pointer',
                  }}
                >
                  {SHORT_TAB_LABEL[ds.kind] ?? ds.label}
                </button>
              );
            })}
          </div>
          <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>
            {activeDataset.description}
          </p>
        </div>

        <div style={{ marginBottom: 20 }}>
          <div
            className="row"
            style={{
              justifyContent: 'space-between',
              marginBottom: 10,
              gap: 10,
            }}
          >
            <div className="row" style={{ gap: 8 }}>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: 'var(--muted)',
                }}
              >
                2. Fields to include
              </span>
              <span
                className={`chip ${orderedSelectedFields.length === 0 ? 'bad' : 'ok'}`}
              >
                {orderedSelectedFields.length} / {activeDataset.fields.length}{' '}
                selected
              </span>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="btn ghost sm"
                disabled={
                  orderedSelectedFields.length === activeDataset.fields.length
                }
                onClick={selectAllFields}
              >
                Select all
              </button>
              <button
                type="button"
                className="btn ghost sm"
                disabled={orderedSelectedFields.length === 0}
                onClick={uncheckAllFields}
              >
                Uncheck all
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
              gap: 10,
            }}
          >
            {activeDataset.fields.map((field) => {
              const checked = selectedSet.has(field.key);
              return (
                <label
                  key={field.key}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: checked
                      ? '1px solid var(--green)'
                      : '1px solid var(--line)',
                    background: checked ? 'var(--green-soft)' : '#fafafa',
                    cursor: 'pointer',
                    userSelect: 'none',
                    opacity: checked ? 1 : 0.78,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleField(field.key)}
                    style={{
                      marginTop: 2,
                      width: 16,
                      height: 16,
                      accentColor: 'var(--green)',
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  />
                  <span style={{ minWidth: 0 }}>
                    <span
                      style={{
                        display: 'block',
                        fontWeight: 700,
                        fontSize: 13,
                        lineHeight: 1.25,
                      }}
                    >
                      {field.label}
                    </span>
                    <span
                      className="mono muted"
                      style={{
                        display: 'block',
                        fontSize: 11,
                        marginTop: 2,
                      }}
                    >
                      {field.key}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        <div style={{ marginBottom: 20 }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
              color: 'var(--muted)',
              marginBottom: 8,
            }}
          >
            3. Date Range (Optional)
          </div>
          <div className="row" style={{ gap: 10, alignItems: 'flex-end' }}>
            <label style={{ flex: '1 1 160px', maxWidth: 210 }}>
              <span
                style={{
                  display: 'block',
                  fontSize: 12,
                  color: 'var(--muted)',
                  marginBottom: 4,
                }}
              >
                From
              </span>
              <input
                type="date"
                className="field"
                style={{ marginBottom: 0 }}
                value={fromDate}
                onChange={(e) => {
                  setErr(null);
                  setFromDate(e.target.value);
                }}
              />
            </label>
            <label style={{ flex: '1 1 160px', maxWidth: 210 }}>
              <span
                style={{
                  display: 'block',
                  fontSize: 12,
                  color: 'var(--muted)',
                  marginBottom: 4,
                }}
              >
                To
              </span>
              <input
                type="date"
                className="field"
                style={{ marginBottom: 0 }}
                value={toDate}
                onChange={(e) => {
                  setErr(null);
                  setToDate(e.target.value);
                }}
              />
            </label>
            {(fromDate || toDate) && (
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => {
                  setFromDate('');
                  setToDate('');
                  setErr(null);
                }}
              >
                Clear dates
              </button>
            )}
          </div>
        </div>

        {orderedSelectedFields.length === 0 && !err && (
          <div className="err" style={{ marginBottom: 14 }}>
            Select at least one field to export.
          </div>
        )}

        {err && (
          <div className="err" style={{ marginBottom: 14 }}>
            {err}
          </div>
        )}

        <div className="row" style={{ gap: 10 }}>
          <button
            type="button"
            className="btn"
            disabled={busy || orderedSelectedFields.length === 0}
            onClick={() => runExport(orderedSelectedFields)}
          >
            {busy
              ? 'Exporting...'
              : `Download Custom CSV (${orderedSelectedFields.length} ${orderedSelectedFields.length === 1 ? 'field' : 'fields'})`}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense>
      <Inner />
    </Suspense>
  );
}
