'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { api } from '../../../lib/api';
import { isPastDate, toLocalInputValue } from '../../../lib/datetime';
import { friendlyRideStatus, type Ride } from '../../../lib/types';
import { useAuth } from '../../../components/auth-provider';
import { AuthModal } from '../../../components/auth-modal';
import { MapPreview } from '../../../components/map-preview';
import { OfferCard } from '../../../components/offer-card';
import { RidePayment } from '../../../components/ride-payment';
import { SiteFooter } from '../../../components/site-footer';
import { SiteHeader } from '../../../components/site-header';

export default function RideDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { token, ready } = useAuth();
  const [authOpen, setAuthOpen] = useState(false);
  const [ride, setRide] = useState<Ride | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [payingOfferId, setPayingOfferId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editPickup, setEditPickup] = useState('');
  const [editComment, setEditComment] = useState('');
  const [editFlight, setEditFlight] = useState('');

  async function load(access = token) {
    if (!access) return;
    const data = await api<Ride>(`/rides/${params.id}`, { token: access });
    setRide(data);
    await api(`/rides/${params.id}/view`, {
      method: 'POST',
      token: access,
      body: '{}',
    }).catch(() => undefined);
  }

  useEffect(() => {
    if (!ready) return;
    if (!token) {
      setAuthOpen(true);
      return;
    }
    load().catch((e) => setError(e instanceof Error ? e.message : String(e)));
    const t = setInterval(() => {
      load().catch(() => undefined);
    }, 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, token, params.id]);

  async function openPay(offerId: string) {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/rides/${params.id}/validate-book`, {
        method: 'POST',
        token,
        body: JSON.stringify({ offerId }),
      });
      setPayingOfferId(offerId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!token || !ride) return;
    setBusy(true);
    try {
      const bookedCancel = ['BOOKED', 'DRIVER_EN_ROUTE', 'DRIVER_ARRIVED'];
      if (bookedCancel.includes(ride.status)) {
        await api(`/rides/${params.id}/transitions`, {
          method: 'POST',
          token,
          body: JSON.stringify({ status: 'PASSENGER_CANCELLED' }),
        });
      } else {
        await api(`/rides/${params.id}/cancel`, {
          method: 'POST',
          token,
          body: '{}',
        });
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function startEdit() {
    if (!ride) return;
    setEditPickup(
      ride.pickupAt ? toLocalInputValue(new Date(ride.pickupAt)) : '',
    );
    setEditComment(ride.comment ?? '');
    setEditFlight(ride.flight ?? '');
    setEditing(true);
  }

  async function saveEdit() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      if (editPickup) {
        const pDate = new Date(editPickup);
        if (isPastDate(pDate)) {
          setError('Pickup time cannot be in the past');
          return;
        }
        if (ride?.returnAt) {
          const rDate = new Date(ride.returnAt);
          if (rDate.getTime() <= pDate.getTime()) {
            setError('Pickup time cannot be after return time');
            return;
          }
        }
      }
      const pickupAt = editPickup
        ? new Date(editPickup).toISOString()
        : undefined;
      await api(`/rides/${params.id}`, {
        method: 'PATCH',
        token,
        body: JSON.stringify({
          ...(pickupAt ? { pickupAt } : {}),
          comment: editComment,
          flight: editFlight,
        }),
      });
      setEditing(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const from = ride
    ? {
        id: 'a',
        label: ride.fromLabel ?? 'A',
        lat: ride.fromLat ?? 0,
        lng: ride.fromLng ?? 0,
      }
    : null;
  const to =
    ride?.toLat != null && ride.toLng != null
      ? {
          id: 'b',
          label: ride.toLabel ?? 'B',
          lat: ride.toLat,
          lng: ride.toLng,
        }
      : null;
  const status = ride?.status ?? '';
  const waiting = status === 'WAITING_FOR_OFFERS';
  const choosing = waiting || status === 'OFFER_SELECTION';
  const paymentPending = status === 'PAYMENT_PENDING';
  // Once an offer is chosen, the others no longer matter.
  const offers = useMemo(() => {
    if (!ride) return [];
    if (choosing) return ride.offers ?? [];
    return ride.selectedOffer ? [ride.selectedOffer] : [];
  }, [ride, choosing]);
  // The payment stays open if the card is declined and the offer is released.
  const payable = choosing || paymentPending;

  return (
    <div className="page-wrap">
      <SiteHeader onLogin={() => setAuthOpen(true)} />
      <div className="layout">
        <div className="form-col">
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 8 }}>
            <button
              className="linkish"
              type="button"
              onClick={() => router.push('/')}
              style={{ fontWeight: 600 }}
            >
              ← Back to Home
            </button>
            <span style={{ color: '#cbd5e1' }}>|</span>
            <button
              className="linkish"
              type="button"
              onClick={() => router.push('/rides')}
            >
              My trips
            </button>
          </div>
          <h1 style={{ marginTop: 8 }}>{friendlyRideStatus(ride?.status)}</h1>
          {ride && (
            <p className="muted">
              {ride.fromLabel} {ride.toLabel ? `→ ${ride.toLabel}` : ''}
              {ride.priceSnapshot?.distanceKm != null
                ? ` · ${ride.priceSnapshot.distanceKm} km`
                : ''}
              {ride.viewCount != null ? ` · ${ride.viewCount} views` : ''}
            </p>
          )}
          {ride?.startPin &&
            ['BOOKED', 'DRIVER_EN_ROUTE', 'DRIVER_ARRIVED'].includes(
              (ride.status || '').toUpperCase(),
            ) && (
              <div
                style={{
                  marginTop: 16,
                  padding: '16px 20px',
                  backgroundColor: '#ffffff',
                  border: '1.5px solid rgba(229, 0, 0, 0.35)',
                  borderRadius: 14,
                  boxShadow: '0 4px 12px rgba(229, 0, 0, 0.08)',
                  textAlign: 'center',
                }}
              >
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 800,
                    color: '#e50000',
                    letterSpacing: 1.2,
                    textTransform: 'uppercase',
                  }}
                >
                  Ride Start PIN
                </div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'center',
                    gap: 10,
                    margin: '12px 0 10px',
                  }}
                >
                  {ride.startPin.split('').map((digit, i) => (
                    <span
                      key={i}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 44,
                        height: 52,
                        backgroundColor: '#f7f7f8',
                        border: '1.5px solid #e6e6e6',
                        borderRadius: 10,
                        fontSize: 26,
                        fontWeight: 900,
                        color: '#1a1a1a',
                      }}
                    >
                      {digit}
                    </span>
                  ))}
                </div>
                <p
                  style={{
                    margin: 0,
                    fontSize: 13,
                    color: '#5c5c5c',
                    fontWeight: 500,
                  }}
                >
                  Share this PIN with your driver to start your ride
                </p>
              </div>
            )}
          {error && <div className="error-banner">{error}</div>}
          {(ride?.enquiryDiscount?.eligible ||
            offers.some(
              (o) =>
                (o.presentation?.priceBreakdown?.enquiryDiscountAmount ??
                  o.priceSnapshot?.enquiryDiscountAmount ??
                  0) > 0,
            )) && (
            <div
              style={{
                marginTop: 12,
                padding: '10px 14px',
                borderRadius: 10,
                background: '#dcfce7',
                border: '1px solid #86efac',
                color: '#14532d',
                fontWeight: 700,
                fontSize: 13.5,
              }}
            >
              5% Special Offer Active — Complete your booking before this
              enquiry expires to save 5%!
            </div>
          )}
          {waiting && (
            <p className="muted">
              Drivers are bidding on your request. Your enquiry remains active in
              the background — you can return to Home to create another booking
              or track this enquiry anytime under My trips.
            </p>
          )}

          <div className="card-list" style={{ marginTop: 16 }}>
            {token &&
              offers.map((o) => (
                <OfferCard
                  key={o.id}
                  rideId={params.id}
                  offer={o}
                  currency={o.currency ?? ride?.currency ?? 'CAD'}
                  token={token}
                  showDriverName={!choosing}
                  busy={busy}
                  onBook={
                    choosing && o.status === 'ACTIVE' && payingOfferId !== o.id
                      ? () => void openPay(o.id)
                      : undefined
                  }
                />
              ))}
          </div>

          {ride && paymentPending && ride.selectedOfferId && !payingOfferId && (
            <div className="pay-panel">
              <h2>Complete your payment</h2>
              <p>
                This offer is held for you
                {ride.paymentExpiresAt
                  ? ` until ${new Date(ride.paymentExpiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
                  : ''}
                . Your ride is not booked until you pay.
              </p>
              <button
                type="button"
                className="cta"
                disabled={busy}
                onClick={() => void openPay(ride.selectedOfferId!)}
              >
                Pay now
              </button>
            </div>
          )}

          {ride && token && payingOfferId && payable && (
            <RidePayment
              key={payingOfferId}
              ride={ride}
              offerId={payingOfferId}
              token={token}
              onChanged={() => load()}
              onClose={() => setPayingOfferId(null)}
            />
          )}

          {ride &&
            (ride.canEdit === true ||
              ['WAITING_FOR_OFFERS', 'OFFER_SELECTION'].includes(ride.status)) && (
              <div style={{ marginTop: 12 }}>
                {!editing ? (
                  <button
                    className="linkish"
                    type="button"
                    disabled={busy}
                    onClick={startEdit}
                  >
                    Edit request
                  </button>
                ) : (
                  <div className="card" style={{ padding: 12 }}>
                    <label className="muted" style={{ display: 'block' }}>
                      Pickup
                      <input
                        type="datetime-local"
                        min={toLocalInputValue(new Date())}
                        value={editPickup}
                        onChange={(e) => setEditPickup(e.target.value)}
                        style={{ display: 'block', width: '100%', marginTop: 4 }}
                      />
                    </label>
                    <label
                      className="muted"
                      style={{ display: 'block', marginTop: 8 }}
                    >
                      Flight
                      <input
                        type="text"
                        value={editFlight}
                        onChange={(e) => setEditFlight(e.target.value)}
                        style={{ display: 'block', width: '100%', marginTop: 4 }}
                      />
                    </label>
                    <label
                      className="muted"
                      style={{ display: 'block', marginTop: 8 }}
                    >
                      Comment
                      <textarea
                        value={editComment}
                        onChange={(e) => setEditComment(e.target.value)}
                        rows={3}
                        style={{ display: 'block', width: '100%', marginTop: 4 }}
                      />
                    </label>
                    <div style={{ display: 'flex', gap: 12, marginTop: 12 }}>
                      <button
                        className="cta"
                        type="button"
                        disabled={busy}
                        onClick={saveEdit}
                      >
                        Save changes
                      </button>
                      <button
                        className="linkish"
                        type="button"
                        disabled={busy}
                        onClick={() => setEditing(false)}
                      >
                        Close
                      </button>
                    </div>
                    <p className="muted" style={{ marginTop: 8, fontSize: 12 }}>
                      Changing pickup time withdraws open offers so drivers can
                      rebid.
                    </p>
                  </div>
                )}
              </div>
            )}

          {ride &&
            (ride.canCancel === true ||
              [
                'WAITING_FOR_OFFERS',
                'OFFER_SELECTION',
                'PAYMENT_PENDING',
                'BOOKED',
                'DRIVER_EN_ROUTE',
                'DRIVER_ARRIVED',
              ].includes(ride.status)) && (
              <button
                className="linkish"
                type="button"
                disabled={busy}
                onClick={cancel}
                style={{ marginTop: 8 }}
              >
                Cancel request
              </button>
            )}
        </div>
        <aside className="side-col">
          {from && from.lat ? <MapPreview from={from} to={to} /> : null}
        </aside>
      </div>
      <AuthModal open={authOpen} onClose={() => setAuthOpen(false)} />
      <SiteFooter />
    </div>
  );
}
