'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { api } from '../../../lib/api';
import { isPastDate, toLocalInputValue } from '../../../lib/datetime';
import {
  formatMoney,
  friendlyRideStatus,
  type OfferPresentation,
  type PaymentQuote,
  type Ride,
  type RideOffer,
} from '../../../lib/types';
import { useAuth } from '../../../components/auth-provider';
import { AuthModal } from '../../../components/auth-modal';
import { MapPreview } from '../../../components/map-preview';
import { SiteFooter } from '../../../components/site-footer';
import { SiteHeader } from '../../../components/site-header';

type CancellationTierItem = {
  tierKey: string;
  name: string;
  windowLabel: string;
  refundLabel: string;
  passengerDisplayTerms: string;
};

type QuoteResponse = {
  paymentQuote: PaymentQuote;
  priceBreakdown?: OfferPresentation['priceBreakdown'];
  partialEnabled?: boolean;
  cancellationPolicy?: {
    title?: string;
    body?: string;
    tiers?: CancellationTierItem[];
  };
  paymentMethods?: string[];
};

export default function RideDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { token, ready } = useAuth();
  const [authOpen, setAuthOpen] = useState(false);
  const [ride, setRide] = useState<Ride | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [payingOfferId, setPayingOfferId] = useState<string | null>(null);
  const [paymentMode, setPaymentMode] = useState<'FULL' | 'PARTIAL'>('FULL');
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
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
      const q = await api<QuoteResponse>('/payments/quote', {
        method: 'POST',
        token,
        body: JSON.stringify({
          rideId: params.id,
          offerId,
          paymentMode: 'FULL',
          platform: 'web',
        }),
      });
      setQuote(q);
      setPaymentMode('FULL');
      setPayingOfferId(offerId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function refreshQuote(mode: 'FULL' | 'PARTIAL') {
    if (!token || !payingOfferId) return;
    setPaymentMode(mode);
    const q = await api<QuoteResponse>('/payments/quote', {
      method: 'POST',
      token,
      body: JSON.stringify({
        rideId: params.id,
        offerId: payingOfferId,
        paymentMode: mode,
        platform: 'web',
      }),
    });
    setQuote(q);
  }

  async function confirmPay() {
    if (!token || !payingOfferId || !quote) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/rides/${params.id}/select-offer`, {
        method: 'POST',
        token,
        body: JSON.stringify({ offerId: payingOfferId }),
      });
      await api('/payments/intents', {
        method: 'POST',
        token,
        body: JSON.stringify({
          rideId: params.id,
          paymentMode,
          paymentMethod: 'CARD',
          termsAccepted: true,
          platform: 'web',
        }),
      });
      setPayingOfferId(null);
      setQuote(null);
      await load();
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
      ride.pickupAt
        ? new Date(ride.pickupAt).toISOString().slice(0, 16)
        : '',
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
  const offers = useMemo(() => ride?.offers ?? [], [ride]);
  const waiting = ride?.status === 'WAITING_FOR_OFFERS';
  const canBook =
    ride?.status === 'OFFER_SELECTION' ||
    ride?.status === 'WAITING_FOR_OFFERS';
  const pq = quote?.paymentQuote;
  const partialOk =
    quote?.partialEnabled === true || pq?.partialEnabled === true;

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
            {offers.map((o: RideOffer) => {
              const p = o.presentation;
              const pb = p?.priceBreakdown;
              const total =
                pb?.total ??
                p?.passengerTotal ??
                o.priceSnapshot?.passengerTotal ??
                o.bidAmount;
              const returnDisc =
                pb?.returnDiscountAmount ??
                o.priceSnapshot?.returnDiscountAmount ??
                0;
              const enquiryDisc =
                pb?.enquiryDiscountAmount ??
                o.priceSnapshot?.enquiryDiscountAmount ??
                0;
              const promo = pb?.promotion ?? 0;
              // Next to another discount, the API nets the promo out of
              // originalTotal (for the mobile app). Add it back to show it here.
              const promoNetted = returnDisc > 0 || enquiryDisc > 0 ? promo : 0;
              const discountAmount =
                (pb?.discount ?? returnDisc + enquiryDisc) + promoNetted;
              const originalTotal =
                pb?.originalTotal != null
                  ? pb.originalTotal + promoNetted
                  : (o.priceSnapshot?.originalPassengerTotal ??
                    (total != null && discountAmount > 0
                      ? total + discountAmount
                      : undefined));
              const discountLabel =
                promo > 0
                  ? promoNetted > 0
                    ? 'Discounts including promo code'
                    : 'Promo code discount'
                  : returnDisc > 0 && enquiryDisc > 0
                    ? '15% Return + 5% Enquiry Discount'
                    : enquiryDisc > 0
                      ? '5% Enquiry Discount'
                      : '15% Return Ride Discount';
              const title =
                p?.vehicleDisplayName ||
                o.vehicle?.name ||
                o.driver?.fullName ||
                'CAN-RIDE driver';
              const currency = o.currency ?? ride?.currency ?? 'CAD';
              return (
                <div key={o.id} className="offer-card">
                  <div style={{ display: 'flex', gap: 12, flex: 1 }}>
                    {p?.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={p.imageUrl}
                        alt={title}
                        style={{
                          width: 88,
                          height: 64,
                          objectFit: 'cover',
                          borderRadius: 8,
                        }}
                      />
                    ) : null}
                    <div>
                      <b>{title}</b>
                      <p className="muted" style={{ margin: '4px 0 0' }}>
                        {p?.vehicleClass ?? o.vehicleClass ?? 'Vehicle'}
                        {p?.passengers != null ? ` · ×${p.passengers}` : ''}
                        {p?.baggage != null ? ` · bags ×${p.baggage}` : ''}
                      </p>
                      {p?.rating && (
                        <p className="muted" style={{ margin: '4px 0 0' }}>
                          ★ {p.rating.overall?.toFixed(1) ?? '—'} (
                          {p.rating.count ?? 0})
                        </p>
                      )}
                      {!!p?.amenities?.length && (
                        <p className="muted" style={{ margin: '4px 0 0' }}>
                          {p.amenities
                            .slice(0, 3)
                            .map((a) => a.label)
                            .join(' · ')}
                        </p>
                      )}
                      {discountAmount > 0 && (
                        <div
                          style={{
                            marginTop: 6,
                            display: 'inline-block',
                            padding: '2px 8px',
                            borderRadius: 6,
                            background: '#dcfce7',
                            color: '#15803d',
                            fontSize: 12,
                            fontWeight: 700,
                          }}
                        >
                          {discountLabel} (-
                          {formatMoney(discountAmount, currency)})
                        </div>
                      )}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    {discountAmount > 0 && originalTotal != null && (
                      <div
                        style={{
                          fontSize: 13,
                          color: '#64748b',
                          textDecoration: 'line-through',
                        }}
                      >
                        {formatMoney(originalTotal, currency)}
                      </div>
                    )}
                    <b>{formatMoney(total, currency)}</b>
                    {canBook && o.status === 'ACTIVE' && (
                      <button
                        className="cta"
                        style={{ marginTop: 8, height: 40, minWidth: 120 }}
                        disabled={busy}
                        onClick={() => openPay(o.id)}
                      >
                        Book
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {payingOfferId && pq && (
            <div className="offer-card" style={{ marginTop: 16, display: 'column', alignItems: 'stretch' }}>
              <h3 style={{ margin: 0 }}>Payment</h3>
              {quote?.priceBreakdown && (
                <div
                  style={{
                    marginTop: 12,
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    fontSize: 13,
                  }}
                >
                  {quote.priceBreakdown.returnPrice != null &&
                    quote.priceBreakdown.returnPrice > 0 && (
                      <>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            marginBottom: 4,
                          }}
                        >
                          <span>Initial journey fare</span>
                          <span>
                            {formatMoney(
                              quote.priceBreakdown.outboundPrice,
                              pq.totalCurrency,
                            )}
                          </span>
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            marginBottom: 4,
                          }}
                        >
                          <span>Return journey fare</span>
                          <span>
                            {formatMoney(
                              quote.priceBreakdown.returnPrice,
                              pq.totalCurrency,
                            )}
                          </span>
                        </div>
                      </>
                    )}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      marginBottom: 4,
                    }}
                  >
                    <span>Ride fare</span>
                    <span>
                      {formatMoney(
                        quote.priceBreakdown.ridePrice,
                        pq.totalCurrency,
                      )}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      marginBottom: 4,
                    }}
                  >
                    <span>Platform fee (20%)</span>
                    <span>
                      {formatMoney(
                        quote.priceBreakdown.platformFee ??
                          quote.priceBreakdown.marketplaceFee,
                        pq.totalCurrency,
                      )}
                    </span>
                  </div>
                  {(quote.priceBreakdown.discount ??
                    (quote.priceBreakdown.returnDiscountAmount ?? 0) +
                      (quote.priceBreakdown.enquiryDiscountAmount ?? 0)) >
                    0 && (
                    <>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          marginBottom: 4,
                        }}
                      >
                        <span>Original fare</span>
                        <span style={{ textDecoration: 'line-through' }}>
                          {formatMoney(
                            quote.priceBreakdown.originalTotal,
                            pq.totalCurrency,
                          )}
                        </span>
                      </div>
                      {(quote.priceBreakdown.returnDiscountAmount ?? 0) > 0 && (
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            marginBottom: 4,
                            color: '#15803d',
                            fontWeight: 700,
                          }}
                        >
                          <span>15% Return ride discount</span>
                          <span>
                            -
                            {formatMoney(
                              quote.priceBreakdown.returnDiscountAmount,
                              pq.totalCurrency,
                            )}
                          </span>
                        </div>
                      )}
                      {(quote.priceBreakdown.enquiryDiscountAmount ?? 0) >
                        0 && (
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            marginBottom: 4,
                            color: '#15803d',
                            fontWeight: 700,
                          }}
                        >
                          <span>5% Enquiry discount</span>
                          <span>
                            -
                            {formatMoney(
                              quote.priceBreakdown.enquiryDiscountAmount,
                              pq.totalCurrency,
                            )}
                          </span>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
              <label style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <input
                  type="radio"
                  checked={paymentMode === 'FULL'}
                  onChange={() => refreshQuote('FULL')}
                />
                Pay in full now
              </label>
              {partialOk && (
                <label style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <input
                    type="radio"
                    checked={paymentMode === 'PARTIAL'}
                    onChange={() => refreshQuote('PARTIAL')}
                  />
                  Part now, rest in cash
                </label>
              )}
              <p style={{ marginTop: 12 }}>
                Final discounted fare{' '}
                <b>{formatMoney(pq.totalAmount, pq.totalCurrency)}</b>
              </p>
              {paymentMode === 'PARTIAL' && (
                <>
                  <p>
                    Pay now{' '}
                    <b>{formatMoney(pq.onlineAmount, pq.onlineCurrency)}</b>
                  </p>
                  <p>
                    Cash to driver{' '}
                    <b>{formatMoney(pq.cashAmount, pq.cashCurrency)}</b>
                  </p>
                </>
              )}
              {quote?.cancellationPolicy && (
                <div
                  style={{
                    marginTop: 12,
                    padding: '12px 14px',
                    borderRadius: 8,
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    fontSize: 12.5,
                  }}
                >
                  <div
                    style={{
                      fontWeight: 700,
                      marginBottom: 8,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <span>🛡️</span>
                    <span>
                      {quote.cancellationPolicy.title ??
                        'Cancellation Policy & Refund Terms'}
                    </span>
                  </div>
                  {quote.cancellationPolicy.tiers &&
                  quote.cancellationPolicy.tiers.length > 0 ? (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      {quote.cancellationPolicy.tiers.map((t) => (
                        <div
                          key={t.tierKey}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'baseline',
                            borderBottom: '1px dashed #e2e8f0',
                            paddingBottom: 4,
                          }}
                        >
                          <div>
                            <span style={{ fontWeight: 600 }}>
                              {t.windowLabel || t.name}
                            </span>
                            {t.passengerDisplayTerms && (
                              <div
                                style={{
                                  color: '#64748b',
                                  fontSize: 11,
                                  marginTop: 2,
                                }}
                              >
                                {t.passengerDisplayTerms}
                              </div>
                            )}
                          </div>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 6px',
                              borderRadius: 4,
                              background: t.refundLabel
                                .toLowerCase()
                                .includes('full')
                                ? '#dcfce7'
                                : t.refundLabel
                                    .toLowerCase()
                                    .includes('partial')
                                ? '#fef3c7'
                                : '#fee2e2',
                              color: t.refundLabel
                                .toLowerCase()
                                .includes('full')
                                ? '#166534'
                                : t.refundLabel
                                    .toLowerCase()
                                    .includes('partial')
                                ? '#92400e'
                                : '#991b1b',
                              whiteSpace: 'nowrap',
                              marginLeft: 8,
                            }}
                          >
                            {t.refundLabel}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="muted" style={{ margin: 0 }}>
                      {quote.cancellationPolicy.body}
                    </p>
                  )}
                </div>
              )}
              <button
                className="cta"
                style={{ marginTop: 12 }}
                disabled={busy}
                onClick={confirmPay}
              >
                Pay {formatMoney(pq.onlineAmount, pq.onlineCurrency)}
              </button>
              <button
                className="linkish"
                type="button"
                style={{ marginTop: 8 }}
                onClick={() => {
                  setPayingOfferId(null);
                  setQuote(null);
                }}
              >
                Cancel payment
              </button>
            </div>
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
