'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Chip, Drawer, EmptyState, when } from '../../../components/ui';
import { api } from '../../../lib/api';
import { humanize } from '../../../lib/format';

type Entry = {
  id: string;
  at: string;
  type: string;
  admin: string;
  text: string;
  target: { label: string; href: string | null } | null;
  reason: string | null;
  ip: string | null;
  code: string;
  recordId: string | null;
  changes: { field: string; from: unknown; to: unknown }[];
  facts: { field: string; value: unknown }[];
};
type Activity = {
  items: Entry[];
  total: number;
  page: number;
  pageSize: number;
  types: { id: string; label: string }[];
  admins: { id: string; name: string }[];
  user: { id: string; name: string } | null;
};

/** "rules.baseFare" -> "Rules › Base fare" */
function fieldLabel(key: string) {
  return key
    .split('.')
    .map((part) => {
      const words = part.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
      return words.charAt(0).toUpperCase() + words.slice(1);
    })
    .join(' › ')
    .replace(/\b(kyc|ip|vip|id)\b/gi, (w) => w.toUpperCase());
}

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v)) return when(v);
  return String(humanize(v));
}

/** Start of a chosen day, in the admin's own time zone. */
function dayStart(value: string, plus = 0) {
  if (!value) return '';
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d + plus).toISOString();
}

function Details({ entry, type, onClose }: { entry: Entry; type: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus();
    };
  }, [onClose]);

  const rows: [string, React.ReactNode][] = [
    ['When', when(entry.at)],
    ['Admin', entry.admin],
    ['Reason', entry.reason ?? 'No reason was recorded'],
    ...entry.facts.map((f): [string, React.ReactNode] => [fieldLabel(f.field), show(f.value)]),
  ];
  return (
    <Drawer title="Activity details" onClose={onClose}>
      <div ref={box} tabIndex={-1} style={{ outline: 'none', overflowWrap: 'anywhere' }}>
        <Chip tone="info">{type}</Chip>
        <p style={{ fontSize: 17, margin: '10px 0 14px' }}>
          <strong>{entry.admin}</strong> {entry.text}
        </p>
        {entry.target?.href && (
          <p>
            <Link className="btn ghost sm" href={entry.target.href}>
              Open {entry.target.label}
            </Link>
          </p>
        )}
        {entry.changes.length > 0 && (
          <>
            <h4>What changed</h4>
            <table className="data">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                {entry.changes.map((c) => (
                  <tr key={c.field}>
                    <td>{fieldLabel(c.field)}</td>
                    <td className="muted">{show(c.from)}</td>
                    <td>
                      <strong>{show(c.to)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        <h4>Details</h4>
        <table className="data">
          <tbody>
            {rows.map(([label, value]) => (
              <tr key={label}>
                <td className="muted" style={{ width: '35%' }}>
                  {label}
                </td>
                <td>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted" style={{ fontSize: 12, marginTop: 14 }}>
          For support: {entry.code}
          {entry.recordId ? ` · record ${entry.recordId}` : ''}
          {entry.ip ? ` · IP ${entry.ip}` : ''}
        </p>
      </div>
    </Drawer>
  );
}

function ActivityPage() {
  const router = useRouter();
  const userId = useSearchParams().get('user') ?? '';
  const [type, setType] = useState('');
  const [adminId, setAdminId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Activity | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<Entry | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(text.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => setPage(1), [userId]);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    setLoading(true);
    const params = new URLSearchParams({ page: String(page) });
    const add = (k: string, v: string) => v && params.set(k, v);
    add('type', type);
    add('adminId', adminId);
    add('userId', userId);
    add('q', q);
    add('from', dayStart(from));
    add('to', dayStart(to, 1));
    try {
      const next = await api<Activity>(`/admin/activity?${params}`);
      if (mine !== latest.current) return;
      setData(next);
      setErr(null);
    } catch (e) {
      if (mine === latest.current) setErr(e instanceof Error ? e.message : String(e));
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, [page, type, adminId, userId, q, from, to]);
  useEffect(() => void load(), [load]);

  const close = useCallback(() => setOpen(null), []);
  const typeName = (id: string) => data?.types.find((t) => t.id === id)?.label ?? id;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const filtered = Boolean(type || adminId || from || to || text);
  const pick = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    setPage(1);
  };
  const field = { margin: 0, width: 'auto' } as const;

  return (
    <div>
      <h1 className="page-title">Admin activity</h1>
      <p className="page-sub">Important actions by the team. Click one to see the details.</p>
      {userId && (
        <p>
          Only what was done to <strong>{data?.user?.name ?? 'this account'}</strong>{' '}
          <button type="button" className="btn ghost sm" onClick={() => router.push('/audit')}>
            Show everyone
          </button>
        </p>
      )}
      <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <input
          className="field"
          style={{ ...field, flex: '1 1 220px' }}
          type="search"
          aria-label="Search"
          placeholder="Search a name, phone, email or reason"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <select className="field" style={field} aria-label="Type" value={type} onChange={pick(setType)}>
          <option value="">All types</option>
          {data?.types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        <select className="field" style={field} aria-label="Admin" value={adminId} onChange={pick(setAdminId)}>
          <option value="">All admins</option>
          {data?.admins.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <label className="row" style={{ gap: 6 }}>
          From
          <input className="field" style={field} type="date" value={from} max={to || undefined} onChange={pick(setFrom)} />
        </label>
        <label className="row" style={{ gap: 6 }}>
          To
          <input className="field" style={field} type="date" value={to} min={from || undefined} onChange={pick(setTo)} />
        </label>
        {filtered && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => {
              setType('');
              setAdminId('');
              setFrom('');
              setTo('');
              setText('');
              setPage(1);
            }}
          >
            Clear
          </button>
        )}
      </div>
      {err && <p className="err">{err}</p>}
      {data && data.items.length === 0 ? (
        <EmptyState
          title={filtered || userId ? 'Nothing matches' : 'No activity yet'}
          description={
            filtered || userId ? 'No important admin action fits these filters.' : 'Actions such as suspensions and refunds will appear here.'
          }
        />
      ) : (
        <div className="panel" style={{ padding: 0, overflowX: 'auto', opacity: loading && data ? 0.6 : 1 }}>
          <table className="data">
            <thead>
              <tr>
                <th>When</th>
                <th>What happened</th>
                <th>Reason</th>
                <th>Type</th>
              </tr>
            </thead>
            <tbody>
              {!data && !err && (
                <tr>
                  <td colSpan={4} className="muted">
                    Loading…
                  </td>
                </tr>
              )}
              {data?.items.map((entry) => (
                <tr key={entry.id} onClick={() => setOpen(entry)}>
                  <td style={{ whiteSpace: 'nowrap' }}>{when(entry.at)}</td>
                  <td>
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      style={{ all: 'unset', cursor: 'pointer', outline: 'revert' }}
                    >
                      <strong>{entry.admin}</strong> {entry.text}
                    </button>
                  </td>
                  <td className="muted" style={{ maxWidth: 280, overflowWrap: 'anywhere' }}>
                    {entry.reason ?? '—'}
                  </td>
                  <td>
                    <Chip tone="info">{typeName(entry.type)}</Chip>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > data.pageSize && (
        <div className="row" style={{ marginTop: 12, gap: 8 }}>
          <button type="button" className="btn ghost sm" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <span className="muted">
            Page {data.page} of {pages} · {data.total} actions
          </span>
          <button type="button" className="btn ghost sm" disabled={page >= pages || loading} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </div>
      )}
      {open && <Details entry={open} type={typeName(open.type)} onClose={close} />}
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p className="muted">Loading…</p>}>
      <ActivityPage />
    </Suspense>
  );
}
