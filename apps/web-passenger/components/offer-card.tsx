'use client';

import { useEffect, useState } from 'react';
import { api, mediaUrl } from '../lib/api';
import { formatMoney, type OfferDetail, type RideOffer } from '../lib/types';

function offerPrice(o: RideOffer) {
  const pb = o.presentation?.priceBreakdown;
  const snap = o.priceSnapshot;
  const total = pb?.total ?? o.presentation?.passengerTotal ?? snap?.passengerTotal ?? o.bidAmount;
  const returnDisc = pb?.returnDiscountAmount ?? snap?.returnDiscountAmount ?? 0;
  const enquiryDisc = pb?.enquiryDiscountAmount ?? snap?.enquiryDiscountAmount ?? 0;
  const promo = pb?.promotion ?? 0;
  const discount = returnDisc + enquiryDisc + promo;
  const label =
    promo > 0
      ? returnDisc > 0 || enquiryDisc > 0
        ? 'Discounts including promo code'
        : 'Promo code discount'
      : returnDisc > 0 && enquiryDisc > 0
        ? '15% Return + 5% Enquiry Discount'
        : enquiryDisc > 0
          ? '5% Enquiry Discount'
          : '15% Return Ride Discount';
  return { total, discount, label };
}

function Photo({ src, alt }: { src?: string | null; alt: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const url = mediaUrl(src);
  if (!url || failed === url) {
    return (
      <span className="offer-photo offer-photo--none" role="img" aria-label="No vehicle photo">
        🚗
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img className="offer-photo" src={url} alt={alt} onError={() => setFailed(url)} />
  );
}

/** One driver's offer, with the driver and vehicle details behind a button. */
export function OfferCard({
  rideId,
  offer: o,
  currency,
  token,
  showDriverName,
  onBook,
  busy,
}: {
  rideId: string;
  offer: RideOffer;
  currency: string;
  token: string;
  /** The app names the driver once the offer is chosen, not while comparing. */
  showDriverName: boolean;
  onBook?: () => void;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const p = o.presentation;
  const vehicle = p?.vehicleDisplayName || o.vehicle?.name || 'Vehicle';
  const driverName = showDriverName ? o.driver?.fullName?.trim() : '';
  const { total, discount, label } = offerPrice(o);
  const plate = p?.plate?.trim();

  return (
    <div className="offer-card">
      <div className="offer-main">
        <Photo src={p?.imageUrl} alt={vehicle} />
        <div className="offer-info">
          <b>{driverName || vehicle}</b>
          {driverName && <p>{vehicle}</p>}
          <p className="muted">
            {p?.vehicleClass ?? o.vehicleClass ?? 'Vehicle'}
            {p?.passengers != null ? ` · ×${p.passengers}` : ''}
            {p?.baggage != null ? ` · bags ×${p.baggage}` : ''}
          </p>
          <p className="muted">
            {p?.rating?.count
              ? `★ ${p.rating.overall?.toFixed(1)} (${p.rating.count})`
              : 'New driver'}
          </p>
          {driverName && plate && (
            <p>
              License plate <b>{plate.toUpperCase()}</b>
            </p>
          )}
          {!!p?.amenities?.length && (
            <p className="muted">{p.amenities.slice(0, 3).map((a) => a.label).join(' · ')}</p>
          )}
          {discount > 0 && (
            <span className="offer-discount">
              {label} (-{formatMoney(discount, currency)})
            </span>
          )}
          <button
            type="button"
            className="linkish offer-more"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? 'Hide driver and vehicle' : 'View driver and vehicle'}
          </button>
        </div>
        <div className="offer-price">
          {discount > 0 && total != null && <s>{formatMoney(total + discount, currency)}</s>}
          <b>{formatMoney(total, currency)}</b>
          {onBook && (
            <button type="button" className="cta" disabled={busy} onClick={onBook}>
              Book
            </button>
          )}
        </div>
      </div>
      {open && <OfferDetails rideId={rideId} offerId={o.id} token={token} />}
    </div>
  );
}

function OfferDetails({ rideId, offerId, token }: { rideId: string; offerId: string; token: string }) {
  const [detail, setDetail] = useState<OfferDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api<OfferDetail>(`/rides/${rideId}/offers/${offerId}`, { token })
      .then((d) => active && setDetail(d))
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      active = false;
    };
  }, [rideId, offerId, token]);

  if (error) return <div className="error-banner">{error}</div>;
  const p = detail?.presentation;
  if (!p) return <p className="muted offer-details">Loading…</p>;

  const rating = p.rating;
  const years = rating?.yearsWithPlatform ?? 0;
  const facts = [
    ['Trips rated', String(rating?.completedRides ?? 0)],
    ['With CAN-RIDE', years > 0 ? `${years} ${years === 1 ? 'year' : 'years'}` : 'Under a year'],
    ['Languages', p.languages?.join(', ')],
    ['Vehicle', [p.vehicleDisplayName, p.color].filter(Boolean).join(' · ')],
    ['License plate', p.plate?.trim().toUpperCase()],
    ['Included', p.amenities?.map((a) => a.label).join(', ')],
  ].filter(([, v]) => v);

  return (
    <div className="offer-details">
      {!!p.images?.length && (
        <div className="offer-gallery">
          {p.images.map((i) => (
            <a key={i.id} href={mediaUrl(i.url) ?? undefined} target="_blank" rel="noreferrer">
              <Photo src={i.url} alt="Vehicle photo" />
            </a>
          ))}
        </div>
      )}
      <dl>
        {!!rating?.count && (
          <div>
            <dt>Rating</dt>
            <dd>
              ★ {rating.overall?.toFixed(1)} ({rating.count}) · communication{' '}
              {rating.communication?.toFixed(1)} · driver {rating.driver?.toFixed(1)} · vehicle{' '}
              {rating.vehicle?.toFixed(1)}
            </dd>
          </div>
        )}
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <b>Reviews</b>
      {(p.reviews ?? []).filter((r) => r.text).length === 0 ? (
        <p className="muted">No written reviews yet.</p>
      ) : (
        p.reviews!
          .filter((r) => r.text)
          .slice(0, 5)
          .map((r, i) => (
            <p key={i} className="offer-review">
              ★ {r.stars} · {r.text}
              <span className="muted"> {new Date(r.createdAt).toLocaleDateString()}</span>
            </p>
          ))
      )}
    </div>
  );
}
