'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { formatMetric, type KpiCard } from '../../lib/analytics';
import { api, hasPermission } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { BOOKABLE_SERVICES, serviceLabel } from '../../lib/fare';
import { downloadCsv, slugify, toCsv } from '../../lib/grid';
import { BarChart, HeatmapGrid } from '../charts';
import { Empty } from '../ui';
import { PlaceMap } from './place-map';
import { TrendChart } from './trend-chart';

type Level = 'zone' | 'city' | 'area';
type Count = { label: string; value: number };

export type PlaceRow = {
  id: string;
  name: string;
  within: string;
  bookings: number;
  previous: number;
  changePct: number | null;
  completed: number;
  customers: number;
  newCustomers: number;
  /** Null without access to money figures. */
  revenue: number | null;
  cancelledPct: number;
  noOffers: number;
  border: Array<Array<[number, number]>>;
};

type Report = {
  range: { label: string; previousLabel: string };
  currency: string;
  by: Level;
  groupBy: string;
  path: Array<{ id: string; name: string }>;
  kpis: Array<Pick<KpiCard, 'key' | 'label' | 'value' | 'previous' | 'changePct' | 'unit'>>;
  trend: Array<{ date: string; bookings: number; completed: number; newCustomers: number; revenue: number | null }>;
  places: PlaceRow[];
  services: Count[];
  vehicles: Count[];
  hours: Array<{ dow: number; hour: number; bookings: number }>;
  routes: Count[];
  promos: Array<{ code: string; bookings: number; newCustomers: number }>;
};

const RANGES = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: '90d', label: 'Last 90 days' },
  { id: 'this_year', label: 'This year' },
  { id: 'custom', label: 'Custom dates' },
];
const LEVELS: Array<{ id: Level; label: string }> = [
  { id: 'zone', label: 'Zones' },
  { id: 'city', label: 'Cities' },
  { id: 'area', label: 'Areas' },
];
const INSIDE: Record<Level, Level> = { zone: 'city', city: 'area', area: 'area' };
const NOTES: Record<string, string> = {
  bookings: 'Requests from customers',
  completed: 'Rides finished',
  customers: 'Different people who booked',
  newCustomers: 'Their first booking ever',
  signups: 'New passenger accounts',
  revenue: 'Paid by passengers, after refunds',
  noOffers: 'Requests that closed without any driver offer',
};
/** More of these is bad news. */
const LOWER_IS_BETTER = new Set(['noOffers']);
const RED = '#e50000';
const BLUE = '#1d4ed8';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-30T14" -> "14:00", "2026-12-30" -> "Dec 30", "2026-12" -> "Dec 2026". */
function bucketLabel(key: string) {
  const [, year, month, day, hour] = /^(\d+)-(\d+)(?:-(\d+))?(?:T(\d+))?$/.exec(key) ?? [];
  const name = MONTHS[Number(month) - 1];
  if (hour) return `${name} ${Number(day)}, ${hour}:00`;
  return day ? `${name} ${Number(day)}` : `${name} ${year}`;
}

function Change({ value, lowerIsBetter }: { value: number | null; lowerIsBetter?: boolean }) {
  if (value == null) return <span className="muted">new</span>;
  if (!value) return <span className="muted">no change</span>;
  const good = value > 0 !== Boolean(lowerIsBetter);
  return (
    <span className={`kpi-delta ${good ? 'ok' : 'bad'}`}>
      {value > 0 ? '↑' : '↓'} {Math.abs(value)}%
    </span>
  );
}

function Panel({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div className="panel">
      <h3>{title}</h3>
      {note && <p className="muted" style={{ margin: '-6px 0 10px' }}>{note}</p>}
      {children}
    </div>
  );
}

export function PlacesAnalytics() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { me } = useAuth();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const range = params.get('range') ?? '30d';
  const [from, to] = [params.get('from') ?? '', params.get('to') ?? ''];
  const by = (params.get('by') ?? 'zone') as Level;
  const service = params.get('serviceType') ?? '';
  const waiting = range === 'custom' && !from;

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.replace(`${pathname}?${next}`, { scroll: false });
  };

  const query = params.toString();
  useEffect(() => {
    if (waiting) return;
    let stale = false;
    setLoading(true);
    api<Report>(`/admin/analytics/places?${query}`)
      .then((r) => {
        if (stale) return;
        setReport(r);
        setError(null);
      })
      .catch((e) => !stale && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [query, waiting]);

  const labels = useMemo(() => report?.trend.map((t) => bucketLabel(t.date)) ?? [], [report]);
  const seesMoney = Boolean(report?.kpis.some((k) => k.key === 'revenue'));
  const canExport =
    hasPermission(me?.permissions, 'analytics.export') || hasPermission(me?.permissions, 'reports.export');
  const open = (id: string) => {
    if (id !== 'outside') set({ place: id, by: INSIDE[report?.by ?? 'zone'] });
  };
  const levelName = LEVELS.find((l) => l.id === (report?.by ?? by))?.label ?? '';
  const top = report?.places.filter((p) => p.bookings).slice(0, 12) ?? [];
  /** Postal areas, and places sharing a name, also say what they are part of. */
  const barLabel = (p: PlaceRow) =>
    p.within && (report?.by === 'area' || top.some((o) => o !== p && o.name === p.name)) ? `${p.name} · ${p.within}` : p.name;

  const exportCsv = () => {
    if (!report) return;
    const columns = [
      ['name', levelName],
      ['within', report.by === 'zone' ? 'Province' : 'Part of'],
      ['bookings', 'Bookings'],
      ['previous', 'Previous period'],
      ['completed', 'Completed'],
      ['customers', 'Customers'],
      ['newCustomers', 'New customers'],
      ...(seesMoney ? [['revenue', `Sales (${report.currency})`]] : []),
      ['cancelledPct', 'Cancelled %'],
      ['noOffers', 'No driver offers'],
    ].map(([key, label]) => ({ key, label }));
    downloadCsv(`analytics-${slugify(levelName)}-${slugify(report.range.label)}.csv`, toCsv(report.places, columns));
  };

  return (
    <div className={`places-page ${loading && report ? 'loading' : ''}`}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <h1 className="page-title">Analytics</h1>
          <p className="page-sub">Where bookings and customers come from, by zone, city and area. Test rides are left out.</p>
        </div>
        {canExport && (
          <button className="btn ghost sm" onClick={exportCsv} disabled={!report}>
            Export CSV
          </button>
        )}
      </div>

      <div className="analytics-filters">
        <div className="row">
          {RANGES.map((r) => (
            <button
              key={r.id}
              className={`btn sm ${range === r.id ? '' : 'ghost'}`}
              onClick={() => set({ range: r.id, ...(r.id === 'custom' ? {} : { from: '', to: '' }) })}
            >
              {r.label}
            </button>
          ))}
          {range === 'custom' && (
            <>
              <input className="field" type="date" aria-label="From" style={{ width: 150, margin: 0 }} value={from} max={to || undefined} onChange={(e) => set({ from: e.target.value })} />
              <input className="field" type="date" aria-label="To" style={{ width: 150, margin: 0 }} value={to} min={from || undefined} onChange={(e) => set({ to: e.target.value })} />
            </>
          )}
          <select className="field" aria-label="Service" style={{ width: 150, margin: 0 }} value={service} onChange={(e) => set({ serviceType: e.target.value })}>
            <option value="">All services</option>
            {BOOKABLE_SERVICES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        {report && (
          <div className="row" style={{ marginTop: 10 }}>
            <button className={`btn sm ${report.path.length ? 'ghost' : ''}`} onClick={() => set({ place: '', by: 'zone' })}>
              All places
            </button>
            {report.path.map((p, i) => (
              <button
                key={p.id}
                className={`btn sm ${i === report.path.length - 1 ? '' : 'ghost'}`}
                onClick={() => set({ place: p.id, by: LEVELS[Math.min(i + 1, 2)].id })}
              >
                {p.name}
              </button>
            ))}
            <span className="muted">
              {report.range.label}, compared with {report.range.previousLabel}
            </span>
          </div>
        )}
      </div>

      {error && <p className="err">{error}</p>}
      {waiting && <Empty text="Choose the first day." />}
      {!report && !error && !waiting && <Empty text="Loading…" />}
      {report && (
        <>
          <div className="kpis">
            {report.kpis.map((k) => (
              <div className="kpi" key={k.key}>
                <div className="label">{k.label}</div>
                <div className="value">{formatMetric(k.value, k.unit, report.currency)}</div>
                <div style={{ fontSize: 12, marginTop: 4 }}>
                  {Boolean(k.changePct) && <Change value={k.changePct} lowerIsBetter={LOWER_IS_BETTER.has(k.key)} />}{' '}
                  <span className="muted">was {formatMetric(k.previous, k.unit, report.currency)}</span>
                </div>
                {NOTES[k.key] && <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>{NOTES[k.key]}</div>}
              </div>
            ))}
          </div>

          <div className="grid-2" style={seesMoney ? undefined : { gridTemplateColumns: '1fr' }}>
            <Panel title={`Bookings by ${report.groupBy}`}>
              <TrendChart
                title="Bookings and new customers over time"
                labels={labels}
                series={[
                  { label: 'Bookings', color: RED, values: report.trend.map((t) => t.bookings) },
                  { label: 'New customers', color: BLUE, values: report.trend.map((t) => t.newCustomers) },
                ]}
              />
            </Panel>
            {seesMoney && (
              <Panel title={`Sales by ${report.groupBy}`}>
                <TrendChart
                  title="Sales over time"
                  labels={labels}
                  series={[{ label: 'Sales', color: RED, values: report.trend.map((t) => t.revenue ?? 0) }]}
                  format={(n) => formatMetric(n, 'currency', report.currency)}
                  axisFormat={(n) => `$${n.toLocaleString('en-CA', { notation: 'compact' })}`}
                />
              </Panel>
            )}
          </div>

          <div className="tabs" role="group" aria-label="Group places by">
            {LEVELS.map((l) => (
              <button key={l.id} className={report.by === l.id ? 'active' : ''} aria-pressed={report.by === l.id} onClick={() => set({ by: l.id })}>
                {l.label}
              </button>
            ))}
            <span className="muted" style={{ alignSelf: 'center' }}>
              Zones are regions such as Peel or York. Areas are the first half of the postal code. Places go by the pickup.
            </span>
          </div>
          <div className="grid-2">
            <Panel title="Bookings on the map">
              <PlaceMap rows={report.places} onSelect={open} />
              <p className="muted" style={{ fontSize: 11, margin: '8px 0 0' }}>
                Borders: Statistics Canada, 2021 (Open Government Licence – Canada).
              </p>
            </Panel>
            <Panel title={`Top ${levelName.toLowerCase()}`} note={report.by === 'area' ? 'Click one to see only that area.' : 'Click one to look inside it.'}>
              <div className="bars-wide">
                <BarChart
                  items={top.map((p) => ({ label: barLabel(p), value: p.bookings }))}
                  onSelect={(label) => {
                    const row = top.find((p) => barLabel(p) === label);
                    if (row) open(row.id);
                  }}
                />
              </div>
            </Panel>
          </div>

          <div className="panel table-wrap" style={{ marginBottom: 14 }}>
            <h3>All {levelName.toLowerCase()}</h3>
            {report.places.length === 0 ? (
              <Empty text="No bookings in this period." />
            ) : (
              <table className="data">
                <thead>
                  <tr>
                    <th>{levelName.replace(/ies$/, 'y').replace(/s$/, '')}</th>
                    <th>{report.by === 'zone' ? 'Province' : 'Part of'}</th>
                    {['Bookings', 'Change', 'Completed', 'Customers', 'New customers', ...(seesMoney ? ['Sales'] : []), 'Cancelled', 'No driver offers'].map((h) => (
                      <th key={h} className="num">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.places.map((p) => (
                    <tr key={p.id} className={p.id === 'outside' ? '' : 'open'} onClick={() => open(p.id)}>
                      <td>
                        <strong>{p.name}</strong>
                      </td>
                      <td className="muted">{p.within}</td>
                      <td className="num">{p.bookings.toLocaleString()}</td>
                      <td className="num">
                        <Change value={p.changePct} />
                      </td>
                      <td className="num">{p.completed.toLocaleString()}</td>
                      <td className="num">{p.customers.toLocaleString()}</td>
                      <td className="num">{p.newCustomers.toLocaleString()}</td>
                      {seesMoney && <td className="num">{formatMetric(p.revenue, 'currency', report.currency)}</td>}
                      <td className="num">{p.cancelledPct}%</td>
                      <td className="num">{p.noOffers.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="grid-2">
            <Panel title="When customers book" note="Hour of the day, Toronto time.">
              <HeatmapGrid cells={report.hours} valueKey="bookings" />
            </Panel>
            <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
              <Panel title="Popular routes" note="City to city.">
                <div className="bars-wide">
                  <BarChart items={report.routes} />
                </div>
              </Panel>
              <Panel title="Services">
                <div className="bars-wide">
                  <BarChart items={report.services.map((s) => ({ ...s, label: serviceLabel(s.label) }))} />
                </div>
              </Panel>
              <Panel title="Vehicles customers ask for">
                <div className="bars-wide">
                  <BarChart items={report.vehicles} />
                </div>
              </Panel>
              <Panel title="Promo codes used">
                {report.promos.length === 0 ? (
                  <Empty text="No promo codes in this period." />
                ) : (
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Code</th>
                        <th className="num">Bookings</th>
                        <th className="num">New customers</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.promos.map((p) => (
                        <tr key={p.code}>
                          <td>{p.code}</td>
                          <td className="num">{p.bookings.toLocaleString()}</td>
                          <td className="num">{p.newCustomers.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Panel>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
