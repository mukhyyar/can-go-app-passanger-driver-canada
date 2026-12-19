'use client';
import { useEffect, useState } from 'react';
import { api } from '../../../lib/api';
import { Chip } from '../../../components/ui';
import { DataGrid } from '../../../components/data-grid';

export default function PromosPage() {
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [code, setCode] = useState('');
  const [pct, setPct] = useState('10');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  function load() {
    setLoading(true);
    api<Array<Record<string, unknown>>>('/admin/promos')
      .then(setRows)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  async function run(request: Promise<unknown>) {
    setErr(null);
    try {
      await request;
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }
  async function create() {
    const percentOff = Number(pct);
    if (!/^[A-Z0-9_-]{3,32}$/i.test(code.trim())) {
      setErr('Code must be 3 to 32 letters, numbers, dashes or underscores');
      return;
    }
    if (!(percentOff >= 1 && percentOff <= 100)) {
      setErr('Percent off must be between 1 and 100');
      return;
    }
    const warning =
      percentOff > 40
        ? '\n\nCAN-RIDE pays the discount and still pays the driver in full. Above 40% this ' +
          'is more than the fee and commission combined, so each ride loses money.'
        : '';
    if (!window.confirm(`Create ${code.trim().toUpperCase()} for ${percentOff}% off the ride fare?${warning}`)) {
      return;
    }
    await run(api('/admin/promos', { method: 'POST', body: JSON.stringify({ code: code.trim(), percentOff }) }));
  }
  async function toggle(id: string, active: boolean) {
    await run(api(`/admin/promos/${id}`, { method: 'PATCH', body: JSON.stringify({ active: !active }) }));
  }
  return (
    <div>
      <h1 className="page-title">Promotions</h1>
      <p className="muted" style={{ fontSize: 13 }}>
        A code takes a percentage off the ride fare in the passenger&apos;s total. CAN-RIDE pays
        for it; the driver earns the same. A use is counted when the ride request is created.
      </p>
      {err && <p className="error">{err}</p>}
      <DataGrid
        rows={rows}
        loading={loading}
        error={err}
        persistKey="promos"
        onRefresh={load}
        toolbar={(
          <div className="row">
            <input className="field" style={{ width: 160, margin: 0 }} placeholder="CODE" value={code} onChange={(e) => setCode(e.target.value)} />
            <input className="field" style={{ width: 80, margin: 0 }} value={pct} onChange={(e) => setPct(e.target.value)} />
            <button className="btn sm" onClick={create}>Create</button>
          </div>
        )}
        columns={[
          { key: 'code', label: 'Code', type: 'text' },
          { key: 'percentOff', label: '% off', type: 'number' },
          { key: 'amountOff', label: 'Amount off', type: 'number' },
          {
            key: 'active',
            label: 'Status',
            type: 'boolean',
            render: (r) => <Chip tone={r.active ? 'ok' : 'default'}>{r.active ? 'active' : 'off'}</Chip>,
          },
          { key: 'usedCount', label: 'Uses', type: 'text', getValue: (r) => `${r.usedCount}/${r.maxUses ?? '∞'}` },
          {
            key: 'act',
            label: '',
            filterable: false,
            sortable: false,
            render: (r) => (
              <button className="btn ghost sm" onClick={() => toggle(String(r.id), Boolean(r.active))}>Toggle</button>
            ),
          },
        ]}
      />
    </div>
  );
}
