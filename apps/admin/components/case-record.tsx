'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { humanize } from '../lib/format';
import { useToast } from './toast';
import { Chip, Modal, when } from './ui';

type ActionType =
  | 'EXPLANATION_REQUEST'
  | 'WARNING'
  | 'SUSPENSION'
  | 'REINSTATEMENT'
  | 'DEACTIVATION';

type CaseHistory = {
  driver: {
    id: string;
    userId: string;
    name: string;
    warnings: number;
    suspended: boolean;
    suspendedUntil: string | null;
    deactivated: boolean;
    onTrip: number;
    booked: number;
  } | null;
  allowed: ActionType[];
  items: Array<{
    id: string;
    kind: string;
    by: string;
    text: string | null;
    data: {
      from?: string;
      to?: string | null;
      until?: string | null;
      replyBy?: string | null;
      warningNumber?: number;
      fromSupport?: boolean;
    };
    createdAt: string;
  }>;
};

const ACTIONS: Record<
  ActionType,
  { button: string; title: string; hint: string; reason: string; confirm: string; danger?: boolean }
> = {
  EXPLANATION_REQUEST: {
    button: 'Request explanation',
    title: 'Request an explanation',
    hint: 'Sent to the driver in Live Chat. Their replies are added to this case until it is closed.',
    reason: 'What should the driver explain?',
    confirm: 'Send request',
  },
  WARNING: {
    button: 'Issue warning',
    title: 'Issue a formal warning',
    hint: 'The driver gets this as a notification, and it counts on their record.',
    reason: 'Reason for the warning',
    confirm: 'Issue warning',
  },
  SUSPENSION: {
    button: 'Suspend',
    title: 'Suspend the account',
    hint: 'The driver is signed out at once and told by notification, SMS and email.',
    reason: 'Reason for the suspension',
    confirm: 'Suspend account',
    danger: true,
  },
  REINSTATEMENT: {
    button: 'End suspension',
    title: 'End the suspension',
    hint: 'The driver can sign in and go online again. They are told by notification, SMS and email.',
    reason: 'Why is the suspension ending?',
    confirm: 'End suspension',
  },
  DEACTIVATION: {
    button: 'Deactivate permanently',
    title: 'Deactivate the account permanently',
    hint: 'The driver is signed out at once and told by notification and email. This does not end by itself.',
    reason: 'Reason for the deactivation',
    confirm: 'Deactivate permanently',
    danger: true,
  },
};

const LENGTHS = [
  { value: '1', label: '1 day' },
  { value: '3', label: '3 days' },
  { value: '7', label: '7 days' },
  { value: '14', label: '14 days' },
  { value: '30', label: '30 days' },
];

function headline(i: CaseHistory['items'][number]) {
  switch (i.kind) {
    case 'OPENED':
      return 'Case opened';
    case 'NOTE':
      return 'Note';
    case 'STATUS':
      return `Status changed from ${humanize(i.data.from ?? '')} to ${humanize(i.data.to ?? '')}`;
    case 'ASSIGNED':
      return i.data.to ? `Assigned to ${i.data.to}` : 'Unassigned';
    case 'EXPLANATION_REQUEST':
      return `Explanation requested${i.data.replyBy ? `, reply by ${when(i.data.replyBy)}` : ''}`;
    case 'WARNING':
      return `Formal warning${i.data.warningNumber ? ` #${i.data.warningNumber}` : ''}`;
    case 'SUSPENSION':
      return i.data.until ? `Account suspended until ${when(i.data.until)}` : 'Account suspended';
    case 'SUSPENSION_ENDED':
      return 'Suspension period ended';
    case 'REINSTATEMENT':
      return 'Suspension ended early';
    case 'DEACTIVATION':
      return 'Account deactivated permanently';
    case 'MESSAGE':
      return i.data.fromSupport ? 'Message to the driver' : 'Reply from the driver';
    default:
      return humanize(i.kind);
  }
}

/** Driver discipline and the full history of a case. */
export function CaseRecord({
  caseId,
  version,
  children,
}: {
  caseId: string;
  /** Changes whenever the case itself was updated, to reload the history. */
  version: string;
  /** Note form, shown under the history. */
  children?: React.ReactNode;
}) {
  const [data, setData] = useState<CaseHistory | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [action, setAction] = useState<ActionType | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const next = await api<CaseHistory>(`/admin/cases/${caseId}/history`);
      if (mine !== latest.current) return;
      setData(next);
      setErr(null);
    } catch (e) {
      if (mine === latest.current) setErr(e instanceof Error ? e.message : String(e));
    }
  }, [caseId]);
  useEffect(() => {
    void load();
  }, [load, version]);

  const count = data?.items.length;
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [count]);

  if (!data) return <p className={err ? 'err' : 'muted'}>{err ?? 'Loading history…'}</p>;
  const { driver, allowed } = data;

  return (
    <>
      {driver && (
        <div className="case-driver">
          <div className="label-xs">Action on driver</div>
          <div className="row">
            <Link href={`/users/${driver.userId}`}>
              <strong>{driver.name}</strong>
            </Link>
            <Chip tone={driver.warnings ? 'warn' : 'default'}>
              {driver.warnings} {driver.warnings === 1 ? 'warning' : 'warnings'}
            </Chip>
            {driver.deactivated ? (
              <Chip tone="bad">Deactivated</Chip>
            ) : driver.suspended ? (
              <Chip tone="bad">
                {driver.suspendedUntil ? `Suspended until ${when(driver.suspendedUntil)}` : 'Suspended'}
              </Chip>
            ) : null}
          </div>
          {allowed.length > 0 && (
            <div className="row">
              {allowed.map((a) => (
                <button
                  key={a}
                  type="button"
                  className={`btn sm ${ACTIONS[a].danger ? 'danger' : 'ghost'}`}
                  onClick={() => setAction(a)}
                >
                  {ACTIONS[a].button}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div>
        <div className="label-xs">Case history</div>
        {err && <p className="err">Could not refresh: {err}</p>}
        <div className="case-history" ref={list}>
          {data.items.map((i) => (
            <div key={i.id} className={`case-event kind-${i.kind.toLowerCase()}`}>
              <div className="case-event-top">
                <strong>{headline(i)}</strong>
                <span className="muted">
                  {i.by} · {when(i.createdAt)}
                </span>
              </div>
              {i.text && <div className="case-event-text">{i.text}</div>}
            </div>
          ))}
        </div>
        {children}
      </div>

      {action && driver && (
        <ActionDialog
          caseId={caseId}
          type={action}
          driver={driver}
          onClose={() => setAction(null)}
          onDone={(next) => {
            latest.current++;
            setData(next);
            setAction(null);
          }}
        />
      )}
    </>
  );
}

function ActionDialog({
  caseId,
  type,
  driver,
  onClose,
  onDone,
}: {
  caseId: string;
  type: ActionType;
  driver: NonNullable<CaseHistory['driver']>;
  onClose: () => void;
  onDone: (next: CaseHistory) => void;
}) {
  const toast = useToast();
  const spec = ACTIONS[type];
  const [reason, setReason] = useState('');
  const [days, setDays] = useState(type === 'EXPLANATION_REQUEST' ? '3' : '7');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const timed = type === 'SUSPENSION' || type === 'EXPLANATION_REQUEST';
  const stopsDriving = type === 'SUSPENSION' || type === 'DEACTIVATION';

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const next = await api<CaseHistory>(`/admin/cases/${caseId}/actions`, {
        method: 'POST',
        body: JSON.stringify({
          type,
          reason: reason.trim(),
          days: timed && days ? Number(days) : undefined,
        }),
      });
      toast.push('Done and added to the case history');
      onDone(next);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Modal title={`${spec.title}: ${driver.name}`} onClose={onClose}>
      <p className="muted">{spec.hint}</p>
      {stopsDriving && driver.onTrip > 0 && (
        <p className="err">This driver is on a trip right now. They will be signed out during it.</p>
      )}
      {stopsDriving && driver.booked > 0 && (
        <p className="err">
          {driver.booked} booked {driver.booked === 1 ? 'ride is' : 'rides are'} still assigned to this driver and
          will not be reassigned automatically.
        </p>
      )}
      {timed && (
        <label className="label-xs">
          {type === 'SUSPENSION' ? 'How long' : 'Time to reply'}
          <select className="field" value={days} onChange={(e) => setDays(e.target.value)}>
            {LENGTHS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
            <option value="">{type === 'SUSPENSION' ? 'Until someone ends it' : 'No deadline'}</option>
          </select>
        </label>
      )}
      <label className="label-xs">
        {spec.reason}
        <textarea
          className="field"
          rows={4}
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      {type !== 'REINSTATEMENT' && (
        <p className="muted">The driver reads this text. Leave out anything that identifies the passenger.</p>
      )}
      {err && <p className="err">{err}</p>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn ghost sm" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={`btn sm ${spec.danger ? 'danger' : ''}`}
          disabled={busy || reason.trim().length < 4}
          onClick={() => void submit()}
        >
          {busy ? 'Saving…' : spec.confirm}
        </button>
      </div>
    </Modal>
  );
}
