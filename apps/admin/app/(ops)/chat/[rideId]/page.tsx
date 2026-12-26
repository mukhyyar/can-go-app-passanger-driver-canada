'use client';

import { useCallback, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { api, hasPermission } from '../../../../lib/api';
import { useAuth } from '../../../../lib/auth';
import { usePoll } from '../../../../lib/use-poll';
import { ReplyBox } from '../../../../components/reply-box';
import { useToast } from '../../../../components/toast';
import { Chip, statusTone, when } from '../../../../components/ui';

type ChatMsg = {
  id: string;
  senderId: string;
  senderName: string;
  senderRole?: string | null;
  body: string;
  flagged: boolean;
  deletedAt?: string | null;
  createdAt: string;
};

type ThreadPayload = {
  rideId: string;
  publicCode: string;
  status: string;
  fromLabel?: string;
  toLabel?: string;
  passenger?: { name?: string; userId?: string };
  driver?: { name?: string; userId?: string } | null;
  ended?: boolean;
  currentRide?: { id: string; publicCode: string } | null;
  messages: ChatMsg[];
};

export default function ChatThreadPage() {
  const { rideId } = useParams<{ rideId: string }>();
  const [data, setData] = useState<ThreadPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const { me } = useAuth();
  const toast = useToast();
  const canReply = hasPermission(me?.permissions, 'chat.reply');

  const opened = useRef(false);
  const load = useCallback(async () => {
    try {
      const refresh = opened.current ? '?refresh=1' : '';
      setData(await api<ThreadPayload>(`/admin/chat/threads/${rideId}${refresh}`));
      opened.current = true;
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, [rideId]);
  usePoll(load, 5000);

  async function send(body: string) {
    try {
      await api(`/admin/chat/threads/${rideId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      });
      await load();
      return true;
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
      return false;
    }
  }

  if (err && !data) return <p className="err">{err}</p>;
  if (!data) return <p className="muted">Loading conversation…</p>;

  const passengerName = data.passenger?.name ?? 'Passenger';
  const driverName = data.driver?.name ?? 'Driver';

  return (
    <div>
      <p className="muted" style={{ marginBottom: 8 }}>
        <Link href="/chat">← Ride chats</Link>
        {' · '}
        <Link href={`/rides/${data.rideId}`}>Open ride</Link>
      </p>
      <h1 className="page-title">{data.publicCode}</h1>
      <p className="page-sub">
        <Chip tone={statusTone(data.status)}>{data.status}</Chip>
        {' · '}
        {passengerName} ↔ {driverName}
        {data.fromLabel ? ` · ${data.fromLabel} → ${data.toLabel ?? '—'}` : ''}
      </p>

      <div
        className="panel"
        style={{
          maxWidth: 720,
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          background: 'var(--bg-soft, #f6f6f6)',
        }}
      >
        {data.messages.length === 0 && (
          <p className="muted">No messages in this thread yet.</p>
        )}
        {data.messages.map((m) => {
          const isDriver = String(m.senderRole ?? '').includes('DRIVER');
          const isPassenger = String(m.senderRole ?? '').includes('PASSENGER');
          const mineSide = isDriver ? 'flex-end' : 'flex-start';
          const label = isDriver
            ? driverName
            : isPassenger
              ? passengerName
              : m.senderName;
          return (
            <div
              key={m.id}
              style={{
                alignSelf: mineSide,
                maxWidth: '78%',
                opacity: m.deletedAt ? 0.65 : 1,
              }}
            >
              <div
                className="muted"
                style={{ fontSize: 11, marginBottom: 2 }}
              >
                {label} · {when(m.createdAt)}
                {m.flagged ? ' · flagged' : ''}
                {m.deletedAt ? ' · deleted' : ''}
              </div>
              <div
                style={{
                  background: isDriver ? '#e8f5e9' : '#fff',
                  border: '1px solid var(--border, #e5e5e5)',
                  borderRadius: 12,
                  padding: '8px 12px',
                  whiteSpace: 'pre-wrap',
                  textDecoration: m.deletedAt ? 'line-through' : undefined,
                }}
              >
                {m.body}
              </div>
            </div>
          );
        })}
      </div>
      {data.ended && (
        <div className="panel" role="status" style={{ maxWidth: 720, padding: 12, marginTop: 12 }}>
          <strong>This ride is not active, so nobody can reply in this chat.</strong>{' '}
          {data.currentRide ? (
            <>
              {passengerName} is on another ride now:{' '}
              <Link href={`/chat/${data.currentRide.id}`}>open the chat for {data.currentRide.publicCode}</Link>.
            </>
          ) : (
            'They can still read what you send. To get a reply, message them privately below.'
          )}
        </div>
      )}
      {canReply && (
        <div style={{ maxWidth: 720 }}>
          <ReplyBox
            placeholder={data.driver ? 'Message the passenger and the driver…' : 'Message the passenger…'}
            onSend={send}
          />
          <p className="muted" style={{ fontSize: 12 }}>
            {data.driver ? 'Both people on this ride see this message. ' : ''}To talk privately, message
            {data.driver?.userId && (
              <>
                {' '}
                <Link href={`/messages?role=DRIVER&user=${data.driver.userId}`}>the driver</Link> or
              </>
            )}{' '}
            <Link href={`/messages?role=PASSENGER&user=${data.passenger?.userId}`}>the passenger</Link>.
          </p>
        </div>
      )}
    </div>
  );
}
