'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, hasPermission } from '../lib/api';
import { useAuth } from '../lib/auth';
import { serviceLabel } from '../lib/fare';
import { useToast } from './toast';

const PLACES = [
  ['airportMin', 'Airport or port'],
  ['flightMin', 'With a flight number'],
  ['stationMin', 'Train station'],
  ['urgentMin', 'Urgent pickup'],
  ['otherMin', 'Anywhere else'],
] as const;

type Row = { serviceType: string } & Record<(typeof PLACES)[number][0], number | string>;

const isValid = (v: number | string) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 240;

/** Free waiting minutes per service, before a no-show can be declared. */
export function WaitingTimesManager() {
  const { me } = useAuth();
  const toast = useToast();
  const canEdit = hasPermission(me?.permissions, 'pricing.edit');
  const [rows, setRows] = useState<Row[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(() => {
    setErr(null);
    api<Row[]>('/admin/waiting-times')
      .then(setRows)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(load, [load]);

  async function save(row: Row) {
    if (!PLACES.every(([k]) => isValid(row[k]))) {
      setErr('Waiting time must be a whole number of minutes, from 1 to 240.');
      return;
    }
    setSaving(row.serviceType);
    setErr(null);
    try {
      await api(`/admin/waiting-times/${row.serviceType}`, {
        method: 'PUT',
        body: JSON.stringify(Object.fromEntries(PLACES.map(([k]) => [k, Number(row[k])]))),
      });
      toast.push(`${serviceLabel(row.serviceType)} waiting times saved`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(null);
    }
  }

  return (
    <div id="waiting" style={{ marginTop: 32 }}>
      <h2 style={{ fontSize: 20, fontWeight: 800, margin: '0 0 6px' }}>Free Waiting Time</h2>
      <p className="muted" style={{ margin: '0 0 6px', fontSize: 13.5 }}>
        Minutes the driver waits for free after the pickup time or their arrival, whichever is later. After that the
        ride can be marked as a no-show. Urgent means pickup within 30 minutes of booking. Changes apply to new
        requests only.
      </p>
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
        <strong>Driver app 1.0.2 and older</strong> always count 60 minutes for airports, ports and flights, and 30 for
        train stations. Keep those values until drivers have a newer app. The other two columns work now.
      </p>
      {err && <p className="err">{err}</p>}
      <div className="panel table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Service</th>
              {PLACES.map(([k, label]) => <th key={k}>{label}</th>)}
              {canEdit && <th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.serviceType}>
                <td><strong>{serviceLabel(row.serviceType)}</strong></td>
                {PLACES.map(([k, label]) => (
                  <td key={k}>
                    <input
                      className="field"
                      type="number"
                      min={1}
                      max={240}
                      step={1}
                      style={{ width: 80, margin: 0 }}
                      aria-label={`${serviceLabel(row.serviceType)}: ${label}, minutes`}
                      disabled={!canEdit || saving === row.serviceType}
                      value={row[k]}
                      onChange={(e) =>
                        setRows(rows.map((r) => (r.serviceType === row.serviceType ? { ...r, [k]: e.target.value } : r)))
                      }
                    />
                  </td>
                ))}
                {canEdit && (
                  <td>
                    <button type="button" className="btn sm" disabled={saving === row.serviceType} onClick={() => void save(row)}>
                      {saving === row.serviceType ? 'Saving…' : 'Save'}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
