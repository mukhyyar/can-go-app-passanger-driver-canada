'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, hasPermission } from '../lib/api';
import { useAuth } from '../lib/auth';
import { usePoll } from '../lib/use-poll';
import { ReplyBox } from './reply-box';
import { useToast } from './toast';
import { Chip, statusTone, when } from './ui';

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

/** Passenger ↔ driver chat of one ride: inside Live Chat, and on its own page. */
export function RideChatThread({ rideId, onBack }: { rideId: string; onBack: () => void }) {
  const [data, setData] = useState<ThreadPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { me } = useAuth();
  const toast = useToast();
  const canReply = hasPermission(me?.permissions, 'chat.reply');
  const scroller = useRef<HTMLDivElement>(null);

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

  const lastId = data?.messages.at(-1)?.id;
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [lastId]);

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

  const close = (
    <button type="button" className="btn ghost sm" onClick={onBack}>
      Close
    </button>
  );
  if (!data) {
    return (
      <>
        <div>{close}</div>
        <p className={err ? 'err' : 'muted'}>{err ?? 'Loading conversation…'}</p>
      </>
    );
  }

  const passengerName = data.passenger?.name ?? 'Passenger';
  const driverName = data.driver?.name ?? 'Driver';

  return (
    <>
      <div className="live-chat-head">
        {close}
        <div>
          <strong>
            {passengerName} ↔ {driverName}
          </strong>
          <div className="muted live-chat-meta">
            {data.publicCode}
            {data.fromLabel ? ` · ${data.fromLabel} → ${data.toLabel ?? '—'}` : ''}
          </div>
        </div>
        <span className="row">
          <Chip tone={statusTone(data.status)}>{data.status}</Chip>
          <Link className="btn ghost sm" href={`/rides/${data.rideId}`}>
            Open ride
          </Link>
        </span>
      </div>
      {err && <p className="err">Could not refresh: {err}</p>}
      <div className="live-chat-messages" ref={scroller}>
        {!data.messages.length && <p className="muted">No messages in this thread yet.</p>}
        {data.messages.map((m) => {
          const isDriver = String(m.senderRole ?? '').includes('DRIVER');
          const isPassenger = String(m.senderRole ?? '').includes('PASSENGER');
          return (
            <div
              key={m.id}
              className={`bubble ${isDriver ? 'mine' : ''}`}
              style={m.deletedAt ? { opacity: 0.65 } : undefined}
            >
              <span className="muted bubble-meta">
                {isDriver ? driverName : isPassenger ? passengerName : m.senderName} · {when(m.createdAt)}
                {m.flagged ? ' · flagged' : ''}
                {m.deletedAt ? ' · deleted' : ''}
              </span>
              <span
                className="bubble-text"
                style={m.deletedAt ? { textDecoration: 'line-through' } : undefined}
              >
                {m.body}
              </span>
            </div>
          );
        })}
      </div>
      {data.ended && (
        <p className="live-chat-note" role="status">
          <strong>This ride is not active, so nobody can reply in this chat.</strong>{' '}
          {data.currentRide ? (
            <>
              {passengerName} is on another ride now:{' '}
              <Link href={`/chat/${data.currentRide.id}`}>open the chat for {data.currentRide.publicCode}</Link>.
            </>
          ) : (
            'They can still read what you send. To get a reply, message them privately below.'
          )}
        </p>
      )}
      {canReply && (
        <>
          <ReplyBox
            placeholder={data.driver ? 'Message the passenger and the driver…' : 'Message the passenger…'}
            onSend={send}
          />
          <p className="muted live-chat-note">
            {data.driver ? 'Both people on this ride see this message. ' : ''}To talk privately, message
            {data.driver?.userId && (
              <>
                {' '}
                <Link href={`/messages?role=DRIVER&user=${data.driver.userId}`}>the driver</Link> or
              </>
            )}{' '}
            <Link href={`/messages?role=PASSENGER&user=${data.passenger?.userId}`}>the passenger</Link>.
          </p>
        </>
      )}
    </>
  );
}
