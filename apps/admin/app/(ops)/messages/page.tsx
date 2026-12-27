'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ReplyBox } from '../../../components/reply-box';
import { RideChatThread } from '../../../components/ride-chat-thread';
import { useToast } from '../../../components/toast';
import { Chip, when } from '../../../components/ui';
import { api, hasPermission } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { usePoll } from '../../../lib/use-poll';

type Role = 'DRIVER' | 'PASSENGER';
type Person = {
  userId: string;
  role: Role;
  name: string;
  email: string | null;
  phone: string | null;
  suspended: boolean;
  online: boolean | null;
};
type ChatRow = {
  id: string;
  person: Person;
  waitingSince: string | null;
  lastMessageAt: string;
  lastMessage: string;
  lastFromSupport: boolean;
};
/** Passenger ↔ driver chat of one ride. */
type RideChat = {
  id: string;
  rideId: string;
  publicCode: string;
  passengerName: string;
  driverName: string | null;
  messageCount: number;
  lastMessage: string | null;
  lastMessageAt: string;
};
type Conversation = {
  id: string | null;
  person: Person;
  waitingSince: string | null;
  seenAt: string | null;
  messages: Array<{
    id: string;
    fromSupport: boolean;
    senderName: string;
    body: string;
    createdAt: string;
  }>;
};

const FILTERS = [
  { id: 'all', label: 'All', query: '' },
  { id: 'waiting', label: 'Waiting for reply', query: 'waiting=1' },
  { id: 'drivers', label: 'Drivers', query: 'role=DRIVER' },
  { id: 'passengers', label: 'Passengers', query: 'role=PASSENGER' },
  { id: 'rides', label: 'Ride chats', query: '' },
];

const roleName = (r: Role) => (r === 'DRIVER' ? 'Driver' : 'Passenger');
const keyOf = (p: { userId: string; role: string }) => `${p.role}/${p.userId}`;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Inner() {
  const sp = useSearchParams();
  const router = useRouter();
  const { me } = useAuth();
  const canReply = hasPermission(me?.permissions, 'chat.reply');
  const rideId = sp.get('ride');
  const userId = rideId ? null : sp.get('user');
  const role: Role = sp.get('role') === 'PASSENGER' ? 'PASSENGER' : 'DRIVER';

  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ChatRow[] | null>(null);
  const [rides, setRides] = useState<RideChat[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [err, setErr] = useState<string | null>(null);

  const term = q.trim();
  const query = [FILTERS.find((f) => f.id === filter)?.query, term && `q=${encodeURIComponent(term)}`]
    .filter(Boolean)
    .join('&');
  // Only the newest request may fill the list.
  const latest = useRef(0);
  const loadList = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const next = await api<ChatRow[]>(`/admin/support-chats?${query}`);
      if (mine !== latest.current) return;
      setRows(next);
      setErr(null);
    } catch (e) {
      if (mine === latest.current) setErr(errorText(e));
    }
  }, [query]);
  usePoll(loadList, 5000);
  useEffect(() => {
    const t = setTimeout(() => void loadList(), 250);
    return () => clearTimeout(t);
  }, [loadList]);

  const loadRides = useCallback(async () => {
    try {
      setRides(await api<RideChat[]>('/admin/chat/threads'));
    } catch {
      // Keep the last list; the support chats show their own error.
    }
  }, []);
  usePoll(loadRides, 10_000);

  const peopleRole =
    filter === 'drivers' ? 'DRIVER' : filter === 'passengers' ? 'PASSENGER' : '';
  useEffect(() => {
    setPeople([]);
    if (!canReply || term.length === 1 || filter === 'waiting' || filter === 'rides') return;
    let stale = false;
    const t = setTimeout(() => {
      api<Person[]>(`/admin/support-chats/people?q=${encodeURIComponent(term)}${peopleRole && `&role=${peopleRole}`}`)
        .then((found) => !stale && setPeople(found))
        .catch(() => undefined);
    }, 250);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [term, canReply, filter, peopleRole]);

  const open = (p: { userId: string; role: Role }) =>
    router.replace(`/messages?role=${p.role}&user=${p.userId}`);
  const current = userId ? keyOf({ userId, role }) : null;
  const listed = new Set((rows ?? []).map((r) => keyOf(r.person)));
  const others = people.filter((p) => !listed.has(keyOf(p)));

  const needle = term.toLowerCase();
  const rideChats =
    filter === 'all' || filter === 'rides'
      ? rides.filter(
          (c) =>
            c.messageCount > 0 &&
            `${c.passengerName} ${c.driverName ?? ''} ${c.publicCode}`.toLowerCase().includes(needle),
        )
      : [];
  const chats = [
    ...(filter === 'rides' ? [] : (rows ?? [])).map((support) => ({ at: support.lastMessageAt, support, ride: null })),
    ...rideChats.map((ride) => ({ at: ride.lastMessageAt, support: null, ride })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div>
      <h1 className="page-title">Live Chat</h1>
      <p className="page-sub">
        Open a conversation to read it{canReply ? ', or search for a person to write to them' : ''}. The
        apps have no button to start a support chat yet, so support writes first.
      </p>
      <div className={`live-chat ${current || rideId ? 'has-open' : ''}`}>
        <section className="panel live-chat-list" aria-label="Conversations">
          <input
            type="search"
            className="field"
            placeholder={canReply ? 'Find a person to message…' : 'Search conversations…'}
            aria-label="Search by name, email or phone"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="tabs">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={filter === f.id ? 'active' : ''}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
          {err && <p className="err">{err}</p>}
          <div className="live-chat-rows">
            {chats.map(({ support: r, ride }) =>
              r ? (
                <button
                  key={r.id}
                  type="button"
                  className={`live-chat-row ${current === keyOf(r.person) ? 'active' : ''}`}
                  onClick={() => open(r.person)}
                >
                  <span className="live-chat-row-top">
                    <strong>{r.person.name}</strong>
                    {r.waitingSince && <Chip tone="warn">Waiting</Chip>}
                  </span>
                  <span className="muted live-chat-preview">
                    {r.lastFromSupport ? 'Support: ' : ''}
                    {r.lastMessage}
                  </span>
                  <span className="muted live-chat-meta">
                    {roleName(r.person.role)} · {when(r.lastMessageAt)}
                  </span>
                </button>
              ) : (
                <button
                  key={ride.id}
                  type="button"
                  className={`live-chat-row ${rideId === ride.rideId ? 'active' : ''}`}
                  onClick={() => router.replace(`/messages?ride=${ride.rideId}`)}
                >
                  <span className="live-chat-row-top">
                    <strong>
                      {ride.passengerName} ↔ {ride.driverName ?? 'Driver'}
                    </strong>
                    <Chip>Ride chat</Chip>
                  </span>
                  <span className="muted live-chat-preview">{ride.lastMessage}</span>
                  <span className="muted live-chat-meta">
                    {ride.publicCode} · {when(ride.lastMessageAt)}
                  </span>
                </button>
              ),
            )}
            {others.length > 0 && <p className="muted live-chat-heading">Start a new chat</p>}
            {others.map((p) => (
              <button key={keyOf(p)} type="button" className="live-chat-row" onClick={() => open(p)}>
                <strong>{p.name}</strong>
                <span className="muted live-chat-meta">
                  {roleName(p.role)}
                  {p.email ? ` · ${p.email}` : ''}
                </span>
              </button>
            ))}
            {!rows && !err && <p className="muted">Loading…</p>}
            {rows && !chats.length && !others.length && (
              <p className="muted">
                {term || filter !== 'all'
                  ? 'Nothing found.'
                  : canReply
                    ? 'No conversations yet. Search for a driver or passenger above to start one.'
                    : 'No conversations yet.'}
              </p>
            )}
          </div>
        </section>
        {(userId || rideId) && (
          <section className="panel live-chat-thread" aria-label="Messages">
            {rideId ? (
              <RideChatThread key={rideId} rideId={rideId} onBack={() => router.replace('/messages')} />
            ) : userId ? (
              <Thread
                key={current}
                userId={userId}
                role={role}
                canReply={canReply}
                onBack={() => router.replace('/messages')}
                onChanged={loadList}
              />
            ) : null}
          </section>
        )}
      </div>
    </div>
  );
}

function Thread({
  userId,
  role,
  canReply,
  onBack,
  onChanged,
}: {
  userId: string;
  role: Role;
  canReply: boolean;
  onBack: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [chat, setChat] = useState<Conversation | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  const markedAt = useRef<string | null>(null);
  const path = `/admin/support-chats/${role}/${userId}`;

  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const next = await api<Conversation>(path);
      if (mine !== latest.current) return;
      setChat(next);
      setErr(null);
      // Reading it here also clears it from this admin's bell.
      if (next.id && next.waitingSince && next.waitingSince !== markedAt.current) {
        markedAt.current = next.waitingSince;
        await api('/admin/notices/read', {
          method: 'POST',
          body: JSON.stringify({ kind: 'support_chat', id: next.id }),
        }).catch(() => {
          markedAt.current = null;
        });
      }
    } catch (e) {
      if (mine === latest.current) setErr(errorText(e));
    }
  }, [path]);
  usePoll(load, 4000);

  const lastId = chat?.messages.at(-1)?.id;
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [lastId]);

  async function send(body: string) {
    try {
      const res = await api<{ alert: 'sent' | 'viewing' | 'none' }>(path, {
        method: 'POST',
        body: JSON.stringify({ body }),
      });
      if (res.alert === 'none') {
        toast.push('Message saved, but no phone alert could be sent to this person.', 'bad');
      }
      await load();
      onChanged();
      return true;
    } catch (e) {
      toast.push(errorText(e), 'bad');
      return false;
    }
  }

  if (!chat) {
    return (
      <>
        <button type="button" className="btn ghost sm" onClick={onBack}>
          Close
        </button>
        <p className={err ? 'err' : 'muted'}>{err ?? 'Loading…'}</p>
      </>
    );
  }

  const { person } = chat;
  const lastReply = [...chat.messages].reverse().find((m) => m.fromSupport);
  const seen = Boolean(lastReply && chat.seenAt && chat.seenAt >= lastReply.createdAt);

  return (
    <>
      <div className="live-chat-head">
        <button type="button" className="btn ghost sm" onClick={onBack}>
          Close
        </button>
        <div>
          <strong>{person.name}</strong>
          <div className="muted live-chat-meta">
            {[roleName(person.role), person.phone, person.email].filter(Boolean).join(' · ')}
          </div>
        </div>
        <span className="row">
          {person.suspended && <Chip tone="bad">Suspended</Chip>}
          {person.online !== null && (
            <Chip tone={person.online ? 'ok' : 'warn'}>{person.online ? 'Online' : 'Offline'}</Chip>
          )}
          <Link className="btn ghost sm" href={`/users/${person.userId}`}>
            Open profile
          </Link>
        </span>
      </div>
      {err && <p className="err">Could not refresh: {err}</p>}
      <div className="live-chat-messages" ref={scroller}>
        {!chat.messages.length && <p className="muted">No messages with support yet. Chats with a driver or passenger are under the “Ride chats” tab.</p>}
        {chat.messages.map((m) => (
          <div key={m.id} className={`bubble ${m.fromSupport ? 'mine' : ''}`}>
            <span className="muted bubble-meta">
              {m.senderName} · {when(m.createdAt)}
              {m.id === lastReply?.id && seen ? ' · Seen' : ''}
            </span>
            <span className="bubble-text">{m.body}</span>
          </div>
        ))}
      </div>
      {person.online === false && (
        <p className="muted live-chat-note">
          This driver is offline. They get the phone alert, but can only open the chat after going online.
        </p>
      )}
      {canReply ? (
        <ReplyBox placeholder={`Message ${person.name}…`} onSend={send} />
      ) : (
        <p className="muted">Your role can read chats but not reply.</p>
      )}
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p className="muted">Loading…</p>}>
      <Inner />
    </Suspense>
  );
}
