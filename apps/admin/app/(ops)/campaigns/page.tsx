'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { DataGrid } from '../../../components/data-grid';
import { Chip, Drawer, when } from '../../../components/ui';
import { api } from '../../../lib/api';
import type { GridColumn } from '../../../lib/grid';

type Campaign = {
  id: string;
  title: string;
  channel: string;
  segment: string;
  bodyText: string;
  imageUrl?: string | null;
  sentAt?: string | null;
  createdAt: string;
  sentBy?: string | null;
  sent?: number;
  failed?: number;
  noContact?: number;
};

const CHANNELS: Record<string, string> = { push: 'Push', sms: 'SMS', email: 'Email' };
const AUDIENCES: Record<string, string> = {
  PASSENGERS: 'All passengers',
  PASSENGERS_WITH_TOKEN: 'Passengers with the app',
  DRIVERS: 'All drivers',
  VIP: 'VIP passengers',
  GUESTS: 'Guests (in-app banner)',
};

const channel = (c: Campaign) => CHANNELS[c.channel] ?? c.channel;
const audience = (c: Campaign) => AUDIENCES[c.segment] ?? c.segment;

function result(c: Campaign): { text: string; tone: 'ok' | 'bad' | 'warn' | 'default' } {
  if (c.segment === 'GUESTS') return { text: 'Banner published', tone: 'ok' };
  if (c.sent == null) return { text: 'Not finished', tone: 'warn' };
  const parts = [`${c.sent} sent`];
  if (c.failed) parts.push(`${c.failed} failed`);
  if (c.noContact) parts.push(`${c.noContact} without contact`);
  return { text: parts.join(', '), tone: c.failed ? 'bad' : c.sent ? 'ok' : 'warn' };
}

const as = (r: Record<string, unknown>) => r as unknown as Campaign;

const COLUMNS: GridColumn[] = [
  {
    key: 'sentAt',
    label: 'Sent',
    type: 'date',
    getValue: (r) => as(r).sentAt ?? as(r).createdAt,
    render: (r) => when(as(r).sentAt ?? as(r).createdAt),
  },
  { key: 'title', label: 'Title', type: 'text' },
  { key: 'channel', label: 'Channel', type: 'enum', getValue: (r) => channel(as(r)) },
  { key: 'segment', label: 'Audience', type: 'enum', getValue: (r) => audience(as(r)) },
  {
    key: 'result',
    label: 'Result',
    type: 'text',
    getValue: (r) => result(as(r)).text,
    render: (r) => {
      const { text, tone } = result(as(r));
      return <Chip tone={tone}>{text}</Chip>;
    },
  },
  { key: 'sentBy', label: 'Sent by', type: 'text' },
];

export default function Page() {
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<Campaign | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setErr(null);
    api<Record<string, unknown>[]>('/admin/notifications/campaigns')
      .then(setRows)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  return (
    <div>
      <div className="table-toolbar">
        <div>
          <h1 className="page-title">Campaigns</h1>
          <p className="page-sub" style={{ marginBottom: 0 }}>
            Messages sent to a group, such as all drivers. The last 50 are shown; click one to read it. Messages to one person are in Delivery Logs on the Send tab.
          </p>
        </div>
        <Link className="btn" href="/notifications">New campaign</Link>
      </div>
      <DataGrid
        rows={rows}
        columns={COLUMNS}
        loading={loading}
        error={err}
        persistKey="campaigns-v2"
        selectable={false}
        onRefresh={load}
        onRowClick={(r) => setOpen(as(r))}
      />
      {open && (
        <Drawer title={open.title} onClose={() => setOpen(null)}>
          <div style={{ padding: 16, display: 'grid', gap: 14 }}>
            <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{open.bodyText}</p>
            {open.imageUrl && <img src={open.imageUrl} alt="" style={{ maxWidth: '100%', borderRadius: 8 }} />}
            <table className="data">
              <tbody>
                <tr><td className="muted">Channel</td><td>{channel(open)}</td></tr>
                <tr><td className="muted">Audience</td><td>{audience(open)}</td></tr>
                <tr><td className="muted">Result</td><td>{result(open).text}</td></tr>
                <tr><td className="muted">Sent</td><td>{when(open.sentAt ?? open.createdAt)}</td></tr>
                <tr><td className="muted">Sent by</td><td>{open.sentBy ?? '—'}</td></tr>
              </tbody>
            </table>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              For each person&apos;s result, see Delivery Logs on the Send tab.
            </p>
          </div>
        </Drawer>
      )}
    </div>
  );
}
