'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { api, apiDownload } from '../lib/api';
import { useDismiss } from '../lib/use-dismiss';
import { Chip, Empty, money, statusTone } from './ui';

type Field = {
  key: string;
  label: string;
  type: 'text' | 'code' | 'date' | 'money' | 'number' | 'boolean';
  hidden: boolean;
  sortable: boolean;
};
export type ReportDataset = {
  kind: string;
  label: string;
  description: string;
  searchHint: string;
  fields: Field[];
  filters: Array<{ key: string; label: string; options: Array<{ value: string; label: string }> }>;
};
type Row = Record<string, string | number | boolean | null>;
type Result = { rows: Row[]; total: number; page: number; pageSize: number; totalPages: number };

const TIME_ZONE = 'America/Toronto';
const PAGE_SIZES = [25, 50, 100];
const PRESETS = [
  { id: 'all', label: 'All time', days: 0 },
  { id: 'today', label: 'Today', days: 1 },
  { id: '7d', label: 'Last 7 days', days: 7 },
  { id: '30d', label: 'Last 30 days', days: 30 },
  { id: 'custom', label: 'Custom dates', days: 0 },
];

const dateTime = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  dateStyle: 'medium',
  timeStyle: 'short',
});

/** YYYY-MM-DD in Toronto, `ago` days back. */
function torontoDay(ago = 0) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ago);
  return d.toISOString().slice(0, 10);
}

function detailHref(kind: string, row: Row) {
  if (kind === 'rides') return `/rides/${row.id}`;
  if (kind === 'finance') return `/payments/${row.id}`;
  return `/users/${kind === 'drivers' ? row.userId : row.id}`;
}

function cell(field: Field, row: Row): ReactNode {
  const v = row[field.key];
  if (v == null || v === '') return '—';
  if (field.type === 'date') return dateTime.format(new Date(String(v)));
  if (field.type === 'money') return money(Number(v), String(row.currency || 'CAD'));
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (/status$/i.test(field.key)) {
    return <Chip tone={statusTone(String(v).replace(/ /g, '_'))}>{String(v)}</Chip>;
  }
  return String(v);
}

const hiddenKey = (kind: string) => `cango.report.${kind}.hidden`;

function loadHidden(d: ReportDataset): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(hiddenKey(d.kind)) ?? 'null') as unknown;
    if (Array.isArray(saved) && d.fields.some((f) => !saved.includes(f.key))) return new Set(saved as string[]);
  } catch {
    /* fall back to the default columns */
  }
  return new Set(d.fields.filter((f) => f.hidden).map((f) => f.key));
}

export function ReportGrid({ dataset }: { dataset: ReportDataset }) {
  const router = useRouter();
  const [searchText, setSearchText] = useState('');
  const [q, setQ] = useState('');
  const [preset, setPreset] = useState('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [sort, setSort] = useState({ key: 'createdAt', dir: 'desc' as 'asc' | 'desc' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [hidden, setHidden] = useState(() => loadHidden(dataset));
  const [colsOpen, setColsOpen] = useState(false);
  const [data, setData] = useState<Result | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadErr, setDownloadErr] = useState<string | null>(null);
  const colsRef = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  useDismiss(colsRef, colsOpen, () => setColsOpen(false));

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(searchText.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [searchText]);

  const badDates = Boolean(from && to && from > to);

  /** What decides which rows match. The page and the download share it. */
  const matching = useMemo(() => {
    const p = new URLSearchParams({ sort: sort.key, dir: sort.dir });
    if (q) p.set('q', q);
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
    return p.toString();
  }, [q, from, to, filters, sort]);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    if (badDates) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErr(null);
    try {
      const r = await api<Result>(
        `/admin/reports/${dataset.kind}/rows?${matching}&page=${page}&pageSize=${pageSize}`,
      );
      if (mine === latest.current) setData(r);
    } catch (e) {
      if (mine !== latest.current) return;
      setData(null);
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, [dataset.kind, matching, page, pageSize, badDates]);
  useEffect(() => {
    void load();
  }, [load]);

  const columns = dataset.fields.filter((f) => !hidden.has(f.key));
  const total = data?.total ?? 0;
  const current = data?.page ?? 1;
  const filtered = Boolean(searchText || from || to || Object.values(filters).some(Boolean));
  // The count on the button must be for the filters on screen.
  const settled = !loading && !err && !badDates && searchText.trim() === q;

  function toggleColumn(key: string) {
    const next = new Set(hidden);
    if (next.has(key)) next.delete(key);
    else if (columns.length > 1) next.add(key);
    setHidden(next);
    try {
      localStorage.setItem(hiddenKey(dataset.kind), JSON.stringify([...next]));
    } catch {
      /* storage full or blocked: the choice lasts until the page is left */
    }
  }

  function choosePreset(id: string) {
    setPreset(id);
    if (id === 'custom') return;
    const days = PRESETS.find((p) => p.id === id)?.days ?? 0;
    setFrom(days ? torontoDay(days - 1) : '');
    setTo(days ? torontoDay() : '');
    setPage(1);
  }

  function clearFilters() {
    setSearchText('');
    setQ('');
    setFilters({});
    choosePreset('all');
  }

  function sortBy(key: string) {
    setSort((s) => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }));
    setPage(1);
  }

  async function download() {
    setDownloading(true);
    setDownloadErr(null);
    try {
      const fields = columns.map((c) => c.key).join(',');
      await apiDownload(
        `/admin/reports/${dataset.kind}?${matching}&fields=${fields}`,
        `canride-${dataset.kind}-${torontoDay()}.csv`,
      );
    } catch (e) {
      setDownloadErr(`Download failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="dg" data-selectable="0" data-clickable="1">
      <div className="table-toolbar" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">{dataset.label}</h1>
          <p className="page-sub" style={{ marginBottom: 0 }}>
            {dataset.description}. Times are Toronto time.
          </p>
        </div>
        <div className="row report-actions">
          <div className="dg-menu-anchor" ref={colsRef}>
            <button type="button" className="btn ghost sm" aria-expanded={colsOpen} onClick={() => setColsOpen((v) => !v)}>
              Columns ({columns.length}/{dataset.fields.length})
            </button>
            {colsOpen && (
              <div className="dg-pop">
                {dataset.fields.map((f) => (
                  <label key={f.key} className="dg-check-row">
                    <input type="checkbox" checked={!hidden.has(f.key)} onChange={() => toggleColumn(f.key)} />
                    {f.label}
                  </label>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            className="btn"
            disabled={!settled || downloading || total === 0}
            onClick={() => void download()}
            title="Downloads every matching record with the columns shown"
          >
            {downloading ? 'Downloading…' : `Download CSV (${total.toLocaleString()})`}
          </button>
        </div>
      </div>

      <div className="report-filters">
        <label style={{ flex: '1 1 240px', maxWidth: 380 }}>
          Search
          <input
            className="field"
            style={{ width: '100%' }}
            type="search"
            placeholder={dataset.searchHint}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </label>
        <label>
          Created
          <select className="field" value={preset} onChange={(e) => choosePreset(e.target.value)}>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        {preset === 'custom' && (
          <>
            <label>
              From
              <input className="field" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
            </label>
            <label>
              To
              <input className="field" type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
            </label>
          </>
        )}
        {dataset.filters.map((f) => (
          <label key={f.key}>
            {f.label}
            <select
              className="field"
              value={filters[f.key] ?? ''}
              onChange={(e) => {
                setFilters((cur) => ({ ...cur, [f.key]: e.target.value }));
                setPage(1);
              }}
            >
              <option value="">All</option>
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
        ))}
        {filtered && (
          <button type="button" className="btn ghost sm" onClick={clearFilters}>
            Clear filters
          </button>
        )}
      </div>

      {badDates && <p className="err">The “From” date must be before the “To” date.</p>}
      {downloadErr && <p className="err">{downloadErr}</p>}
      {err && (
        <div className="row">
          <p className="err" style={{ margin: 0 }}>{err}</p>
          <button type="button" className="btn ghost sm" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {!err && (
        <div className="panel table-wrap dg-wrap report-table" aria-busy={loading || badDates}>
          {!data ? (
            <div className="dg-skel">
              {Array.from({ length: 8 }, (_, i) => <div key={i} className="dg-skel-row" />)}
            </div>
          ) : (
            <table className="data dg-table">
              <thead>
                <tr className="dg-head-row">
                  {columns.map((c, i) => {
                    const on = sort.key === c.key;
                    return (
                      <th
                        key={c.key}
                        className={i === 0 ? 'dg-sticky-col' : ''}
                        aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                      >
                        <button type="button" className="dg-sort" disabled={!c.sortable} onClick={() => sortBy(c.key)}>
                          {c.label}
                          {on && <span className="dg-sort-ind">{sort.dir === 'asc' ? ' ↑' : ' ↓'}</span>}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {data.rows.length === 0 ? (
                  <tr className="dg-empty-row">
                    <td colSpan={columns.length}>
                      <Empty text={filtered ? 'No records match these filters' : 'No records yet'} />
                    </td>
                  </tr>
                ) : (
                  data.rows.map((row) => {
                    const href = detailHref(dataset.kind, row);
                    return (
                      <tr
                        key={String(row.id)}
                        className="clickable"
                        onClick={(e) => {
                          if (!(e.target as HTMLElement).closest('a')) router.push(href);
                        }}
                      >
                        {columns.map((c, i) => (
                          <td key={c.key} className={i === 0 ? 'dg-sticky-col' : ''}>
                            {i === 0 ? <Link href={href}>{cell(c, row)}</Link> : cell(c, row)}
                          </td>
                        ))}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>
      )}

      {data && !err && (
        <div className="dg-foot">
          <div className="row">
            <span className="muted">
              {total === 0
                ? '0 records'
                : `${((current - 1) * data.pageSize + 1).toLocaleString()}–${Math.min(current * data.pageSize, total).toLocaleString()} of ${total.toLocaleString()}`}
            </span>
            <select
              className="field dg-pagesize"
              aria-label="Records per page"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
            >
              {PAGE_SIZES.map((n) => <option key={n} value={n}>{n} / page</option>)}
            </select>
          </div>
          <div className="row">
            <button type="button" className="btn ghost sm" aria-label="First page" disabled={loading || current <= 1} onClick={() => setPage(1)}>«</button>
            <button type="button" className="btn ghost sm" disabled={loading || current <= 1} onClick={() => setPage(current - 1)}>Prev</button>
            <span className="muted">Page {current} / {data.totalPages}</span>
            <button type="button" className="btn ghost sm" disabled={loading || current >= data.totalPages} onClick={() => setPage(current + 1)}>Next</button>
            <button type="button" className="btn ghost sm" aria-label="Last page" disabled={loading || current >= data.totalPages} onClick={() => setPage(data.totalPages)}>»</button>
          </div>
        </div>
      )}
    </div>
  );
}
