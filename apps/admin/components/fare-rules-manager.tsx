'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, hasPermission } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  BOOKABLE_SERVICES,
  confirmMessage,
  FareField,
  FareRow,
  payloadFromRow,
  serviceLabel,
  usesField,
  usesFromPrice,
  validateFare,
} from '../lib/fare';
import { FarePreview } from './fare-preview';
import { Chip, Modal, money } from './ui';

type Category = { slug: string; name: string; basePrice: number; active: boolean };
type Editing = { id?: string; name: string; values: FareRow };

const RATES: [FareField, string][] = [
  ['baseFare', 'Base'],
  ['perKm', 'Per km'],
  ['perMinute', 'Per min'],
  ['perHour', 'Per hour'],
];

/** One row per vehicle category, so it is clear which rates each one uses. */
export function FareRulesManager({ refreshKey }: { refreshKey: number }) {
  const { me } = useAuth();
  const canEdit = hasPermission(me?.permissions, 'pricing.edit');
  const [service, setService] = useState('RIDE');
  const [rules, setRules] = useState<FareRow[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [editErr, setEditErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const [r, c] = await Promise.all([
        api<FareRow[]>('/admin/fare-rules'),
        api<Category[]>('/admin/vehicle-categories'),
      ]);
      setRules(r);
      setCategories(c);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const serviceRules = rules.filter((r) => r.serviceType === service && r.currency === 'CAD');
  const general = serviceRules.find((r) => r.vehicleClass === '*');
  const slugs = new Set(categories.map((c) => c.slug));
  const unused = loading
    ? []
    : rules.filter(
        (r) => r.currency !== 'CAD' || (r.vehicleClass !== '*' && !slugs.has(String(r.vehicleClass))),
      );
  const fields = RATES.filter(([f]) => usesField(service, f));
  const fromPrice = usesFromPrice(service);

  function edit(name: string, vehicleClass: string, rule: FareRow | undefined, category?: Category) {
    const values: FareRow = { ...payloadFromRow(rule ?? { ...general, isActive: true }), vehicleClass };
    if (category && fromPrice) values.minFare = category.basePrice;
    setEditErr(null);
    setEditing({ id: rule ? String(rule.id) : undefined, name, values });
  }

  async function save() {
    if (!editing) return;
    const payload = payloadFromRow(editing.values);
    const invalid = validateFare(payload);
    if (invalid) {
      setEditErr(invalid);
      return;
    }
    if (!window.confirm(confirmMessage(payload))) return;
    setSaving(true);
    setEditErr(null);
    try {
      await api(editing.id ? `/admin/fare-rules/${editing.id}` : '/admin/fare-rules', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setEditing(null);
      await load();
    } catch (e) {
      setEditErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function remove(rule: FareRow, message: string) {
    if (!window.confirm(message)) return;
    setSaving(true);
    setErr(null);
    try {
      await api(`/admin/fare-rules/${rule.id}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  function row(name: string, vehicleClass: string, category?: Category) {
    const own = serviceRules.find((r) => r.vehicleClass === vehicleClass);
    const active = own && own.isActive !== false;
    const used = active ? own : general;
    if (!used) return null;
    const p = payloadFromRow(used);
    return (
      <tr key={vehicleClass}>
        <td>
          <strong>{name}</strong>
          {category && !category.active && <span className="muted"> (hidden)</span>}
        </td>
        <td>
          {!category ? (
            <Chip tone="info">General rule</Chip>
          ) : active ? (
            <Chip tone="ok">Own rule</Chip>
          ) : (
            <Chip title={own ? 'This category has a rule, but it is inactive' : undefined}>
              {own ? 'Own rule inactive' : 'Uses general rule'}
            </Chip>
          )}
        </td>
        {fields.map(([f]) => (
          <td key={f}>{money(p[f], 'CAD')}</td>
        ))}
        <td>{money(category && fromPrice ? Number(category.basePrice) : p.minFare, 'CAD')}</td>
        <td>
          {p.minBidMultiplier}× to {p.maxBidMultiplier}×
        </td>
        <td>{p.platformCommissionPct}%</td>
        <td>{p.taxPct}%</td>
        {canEdit && (
          <td>
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className="btn ghost sm"
                disabled={saving}
                onClick={() => edit(name, vehicleClass, own, category)}
              >
                {own ? 'Edit' : 'Set own rates'}
              </button>
              {own && category && (
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={saving}
                  onClick={() =>
                    void remove(
                      own,
                      `Delete the ${serviceLabel(service)} rates for ${name}? New requests will use the general rule.`,
                    )
                  }
                >
                  Remove
                </button>
              )}
            </div>
          </td>
        )}
      </tr>
    );
  }

  const input = (field: string, label: string) => (
    <label key={field} style={{ fontSize: 12 }}>
      {label}
      <input
        className="field"
        style={{ width: 96, margin: 0, display: 'block' }}
        type="number"
        min={0}
        step="any"
        value={String(editing?.values[field] ?? '')}
        onChange={(e) => {
          const { value } = e.target;
          setEditing((cur) => cur && { ...cur, values: { ...cur.values, [field]: value } });
        }}
      />
    </label>
  );
  const editingGeneral = editing?.values.vehicleClass === '*';

  return (
    <div className="panel" id="services">
      <div className="tabs">
        {BOOKABLE_SERVICES.map((s) => (
          <button
            key={s.value}
            type="button"
            className={service === s.value ? 'active' : ''}
            onClick={() => setService(s.value)}
          >
            {s.label}
          </button>
        ))}
      </div>
      {err && <p className="err">{err}</p>}
      {loading ? (
        <p className="muted">Loading fare rules…</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="table" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>Vehicle category</th>
                <th>Rates from</th>
                {fields.map(([f, label]) => (
                  <th key={f}>{label}</th>
                ))}
                <th>Minimum fare</th>
                <th>Bids allowed</th>
                <th>Commission</th>
                <th>Tax</th>
                {canEdit && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {row('All other vehicles', '*')}
              {categories.map((c) => row(c.name, c.slug, c))}
            </tbody>
          </table>
        </div>
      )}
      {fromPrice && (
        <p className="muted" style={{ fontSize: 12 }}>
          The minimum fare of a category is the &quot;from&quot; price passengers see in the app. Change
          it under Vehicle Categories below.
        </p>
      )}

      {unused.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <strong>Unused rules</strong>
          <p className="muted" style={{ fontSize: 12, margin: '4px 0 8px' }}>
            These match no vehicle category, so they never affect a price.
          </p>
          {unused.map((r) => {
            const name = `${serviceLabel(String(r.serviceType))} · ${r.vehicleClass} · ${r.currency}`;
            return (
              <div key={String(r.id)} className="row" style={{ gap: 8, marginBottom: 6 }}>
                <span className="mono">{name}</span>
                {canEdit && (
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={saving}
                    onClick={() => void remove(r, `Delete the unused rule "${name}"?`)}
                  >
                    Delete
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <Modal
          title={`${serviceLabel(service)} rates: ${editing.name}`}
          onClose={() => setEditing(null)}
        >
          <div className="row" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
            {fields.map(([f, label]) => input(f, label))}
            {(editingGeneral || !fromPrice) && input('minFare', 'Minimum fare')}
            {input('minBidMultiplier', 'Min bid ×')}
            {input('maxBidMultiplier', 'Max bid ×')}
            {input('platformCommissionPct', 'Commission %')}
            {input('taxPct', 'Tax %')}
          </div>
          {!editingGeneral && (
            <label className="row" style={{ gap: 6, marginTop: 10, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={editing.values.isActive !== false}
                onChange={(e) => {
                  const isActive = e.target.checked;
                  setEditing((cur) => cur && { ...cur, values: { ...cur.values, isActive } });
                }}
              />
              Active (when off, this category uses the general rule)
            </label>
          )}
          <FarePreview rule={payloadFromRow(editing.values)} />
          {editErr && <p className="err">{editErr}</p>}
          <div className="row" style={{ gap: 8, marginTop: 14 }}>
            <button type="button" className="btn sm" disabled={saving} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save rates'}
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
