'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { api, hasPermission } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { Chip, Modal, money } from '../../../components/ui';
import { BOOKABLE_SERVICES, serviceLabel } from '../../../lib/fare';
import { DataGrid } from '../../../components/data-grid';

type Promo = {
  id: string;
  code: string;
  percentOff: number | null;
  amountOff: number | null;
  maxUses: number | null;
  usedCount: number;
  active: boolean;
  endsAt: string | null;
  /** Empty = every service. */
  serviceTypes: string[];
};

const as = (r: Record<string, unknown>) => r as unknown as Promo;

function status(p: Promo): 'Active' | 'Off' | 'Expired' | 'Used up' {
  if (!p.active) return 'Off';
  if (p.endsAt && new Date(p.endsAt) < new Date()) return 'Expired';
  if (p.maxUses != null && p.usedCount >= p.maxUses) return 'Used up';
  return 'Active';
}

/** yyyy-mm-dd in the viewer's time zone, for a date input. */
function dateInput(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

const lossWarning = (percentOff: number) =>
  percentOff > 40
    ? 'CAN-RIDE pays the discount and still pays the driver in full. Above 40% this ' +
      'is more than the fee and commission combined, so each ride loses money.'
    : '';

type Kind = 'percent' | 'amount';

const valueError = (kind: Kind, n: number) =>
  kind === 'percent'
    ? n >= 1 && n <= 100 ? null : 'Percent off must be between 1 and 100'
    : n >= 0.01 ? null : 'Amount off must be more than 0';

function KindSelect({ kind, onChange, style }: { kind: Kind; onChange: (k: Kind) => void; style?: React.CSSProperties }) {
  return (
    <select className="field" style={style} aria-label="Discount type" value={kind} onChange={(e) => onChange(e.target.value as Kind)}>
      <option value="percent">% off</option>
      <option value="amount">CA$ off</option>
    </select>
  );
}

const servicesText = (types?: string[]) => (types?.length ? types.map(serviceLabel).join(', ') : 'All services');

/** All ticked is saved as "every service", so services added later are included. */
const servicesToSave = (picked: string[]) => (picked.length === BOOKABLE_SERVICES.length ? [] : picked);

function ServicePicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <span className="row" style={{ gap: 10 }} role="group" aria-label="Works for">
      {BOOKABLE_SERVICES.map((s) => (
        <label key={s.value} style={{ display: 'inline-flex', gap: 4, alignItems: 'center', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={value.includes(s.value)}
            onChange={(e) =>
              onChange(e.target.checked ? [...value, s.value] : value.filter((v) => v !== s.value))
            }
          />
          {s.label}
        </label>
      ))}
    </span>
  );
}

const ALL_SERVICES = BOOKABLE_SERVICES.map((s) => s.value);
const NO_SERVICE = 'Choose at least one service the code works for';

function EditPromo({ promo, onClose, onSaved }: { promo: Promo; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<Kind>(promo.percentOff != null ? 'percent' : 'amount');
  const isPercent = kind === 'percent';
  const [value, setValue] = useState(String(promo.percentOff ?? promo.amountOff ?? ''));
  const [maxUses, setMaxUses] = useState(promo.maxUses == null ? '' : String(promo.maxUses));
  const [ends, setEnds] = useState(dateInput(promo.endsAt));
  const [services, setServices] = useState(promo.serviceTypes?.length ? promo.serviceTypes : ALL_SERVICES);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    const n = Number(value);
    const problem = valueError(kind, n);
    if (problem) {
      setErr(problem);
      return;
    }
    const limit = maxUses.trim() ? Number(maxUses) : null;
    if (limit != null && !(Number.isInteger(limit) && limit >= 1)) {
      setErr('Maximum uses must be a whole number, or empty for no limit');
      return;
    }
    if (!services.length) {
      setErr(NO_SERVICE);
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await api(`/admin/promos/${promo.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          [isPercent ? 'percentOff' : 'amountOff']: n,
          maxUses: limit,
          serviceTypes: servicesToSave(services),
          // Unchanged dates are left out, so their exact time is kept.
          ...(ends === dateInput(promo.endsAt)
            ? {}
            : { endsAt: ends ? new Date(`${ends}T23:59:59`).toISOString() : null }),
        }),
      });
      onSaved();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
      setBusy(false);
    }
  }

  const warning = isPercent ? lossWarning(Number(value)) : '';
  return (
    <Modal title={`Edit ${promo.code}`} onClose={onClose}>
      <form onSubmit={save}>
        <p className="muted">Changes apply to new rides only. Rides already requested keep their discount.</p>
        <label>
          <span className="label-xs muted">Discount type</span>
          <KindSelect kind={kind} onChange={setKind} />
        </label>
        <label>
          <span className="label-xs muted">{isPercent ? 'Percent off' : 'Amount off (CAD)'}</span>
          <input className="field" type="number" step="any" value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        {warning && <p className="muted" style={{ color: 'var(--brand)' }}>{warning}</p>}
        <label>
          <span className="label-xs muted">Maximum uses (empty = no limit, used {promo.usedCount} so far)</span>
          <input className="field" type="number" min={1} step={1} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} />
        </label>
        <label>
          <span className="label-xs muted">Last day (empty = no end date)</span>
          <input className="field" type="date" value={ends} onChange={(e) => setEnds(e.target.value)} />
        </label>
        <div style={{ marginTop: 4 }}>
          <span className="label-xs muted" style={{ display: 'block' }}>Works for</span>
          <ServicePicker value={services} onChange={setServices} />
        </div>
        {err && <p className="err">{err}</p>}
        <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost sm" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn sm" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function PromosPage() {
  const { me } = useAuth();
  const canEdit = hasPermission(me?.permissions, 'promos.edit');
  const [editing, setEditing] = useState<Promo | null>(null);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [code, setCode] = useState('');
  const [value, setValue] = useState('10');
  const [kind, setKind] = useState<Kind>('percent');
  const [services, setServices] = useState(ALL_SERVICES);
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
    const n = Number(value);
    if (!/^[A-Z0-9_-]{3,32}$/i.test(code.trim())) {
      setErr('Code must be 3 to 32 letters, numbers, dashes or underscores');
      return;
    }
    const problem = valueError(kind, n);
    if (problem) {
      setErr(problem);
      return;
    }
    if (!services.length) {
      setErr(NO_SERVICE);
      return;
    }
    const isPercent = kind === 'percent';
    const warning = isPercent ? lossWarning(n) : '';
    if (!window.confirm(`Create ${code.trim().toUpperCase()} for ${isPercent ? `${n}%` : money(n)} off the ride fare?\n\nWorks for: ${servicesText(servicesToSave(services))}${warning && `\n\n${warning}`}`)) {
      return;
    }
    await run(api('/admin/promos', { method: 'POST', body: JSON.stringify({ code: code.trim(), [isPercent ? 'percentOff' : 'amountOff']: n, serviceTypes: servicesToSave(services) }) }));
  }
  async function toggle(id: string, active: boolean) {
    await run(api(`/admin/promos/${id}`, { method: 'PATCH', body: JSON.stringify({ active: !active }) }));
  }
  async function remove(p: Promo) {
    if (
      !window.confirm(
        `Delete ${p.code}?\n\nPassengers can no longer use it, and it leaves the promo results on the Retention page. ` +
          'Rides that already use it keep their discount.\n\nThis cannot be undone. To stop it for now, use "Turn off" instead.',
      )
    ) {
      return;
    }
    await run(api(`/admin/promos/${p.id}`, { method: 'DELETE' }));
  }
  return (
    <div>
      <h1 className="page-title">Promotions</h1>
      <p className="muted" style={{ fontSize: 13 }}>
        A code takes a percentage or a fixed CA$ amount off the ride fare in the passenger&apos;s total. CAN-RIDE pays
        for it; the driver earns the same. A use is counted when the ride request is created.
        In passenger app 1.0.2, a code limited to other services is refused when the customer books, not when they
        enter it.
      </p>
      {err && <p className="error">{err}</p>}
      <DataGrid
        rows={rows}
        loading={loading}
        error={err}
        persistKey="promos"
        onRefresh={load}
        selectable={false}
        toolbar={canEdit && (
          <div className="row">
            <input className="field" style={{ width: 160, margin: 0 }} placeholder="CODE" value={code} onChange={(e) => setCode(e.target.value)} />
            <input className="field" style={{ width: 80, margin: 0 }} aria-label="Discount" type="number" min={0} step="any" value={value} onChange={(e) => setValue(e.target.value)} />
            <KindSelect kind={kind} onChange={setKind} style={{ width: 100, margin: 0 }} />
            <ServicePicker value={services} onChange={setServices} />
            <button className="btn sm" onClick={create}>Create</button>
          </div>
        )}
        columns={[
          { key: 'code', label: 'Code', type: 'text' },
          {
            key: 'discount',
            label: 'Discount',
            type: 'text',
            getValue: (r) => (as(r).percentOff != null ? `${as(r).percentOff}% off` : `${money(as(r).amountOff ?? undefined)} off`),
          },
          { key: 'serviceTypes', label: 'Works for', type: 'text', getValue: (r) => servicesText(as(r).serviceTypes) },
          {
            key: 'active',
            label: 'Status',
            type: 'enum',
            getValue: (r) => status(as(r)),
            render: (r) => <Chip tone={status(as(r)) === 'Active' ? 'ok' : 'default'}>{status(as(r))}</Chip>,
          },
          { key: 'usedCount', label: 'Uses', type: 'text', getValue: (r) => `${r.usedCount}/${r.maxUses ?? '∞'}` },
          {
            key: 'endsAt',
            label: 'Last day',
            type: 'date',
            filterable: false,
            render: (r) => (r.endsAt ? new Date(String(r.endsAt)).toLocaleDateString() : 'No end date'),
          },
          ...(canEdit ? [{
            key: 'act',
            label: 'Actions',
            filterable: false,
            sortable: false,
            render: (r: Record<string, unknown>) => (
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <button className="btn ghost sm" onClick={() => setEditing(as(r))}>Edit</button>
                <button className="btn ghost sm" onClick={() => toggle(String(r.id), Boolean(r.active))}>
                  {r.active ? 'Turn off' : 'Turn on'}
                </button>
                <button className="btn danger sm" onClick={() => remove(as(r))}>Delete</button>
              </div>
            ),
          }] : []),
        ]}
      />
      {editing && (
        <EditPromo
          promo={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}
