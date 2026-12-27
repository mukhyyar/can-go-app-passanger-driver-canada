'use client';

import { useParams, useRouter } from 'next/navigation';
import { RideChatThread } from '../../../../components/ride-chat-thread';

export default function ChatThreadPage() {
  const { rideId } = useParams<{ rideId: string }>();
  const router = useRouter();
  return (
    <div>
      <h1 className="page-title">Ride chat</h1>
      <section className="panel chat-page" aria-label="Messages">
        <RideChatThread key={rideId} rideId={rideId} onBack={() => router.push('/chat')} />
      </section>
    </div>
  );
}
