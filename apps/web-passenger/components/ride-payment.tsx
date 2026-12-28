'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { loadStripe } from '@stripe/stripe-js/pure';
import type { Stripe, StripeElements } from '@stripe/stripe-js';
import { api, ApiError } from '../lib/api';
import { formatMoney, type OfferPresentation, type PaymentQuote, type Ride } from '../lib/types';

type Tier = {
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
  cancellationPolicy?: { title?: string; body?: string; tiers?: Tier[] };
};

type IntentResponse = {
  payment?: { providerRef?: string | null; status?: string };
  paymentQuote: PaymentQuote;
  clientSecret?: string;
  paymentProvider?: string;
  stripePublishableKey?: string | null;
};

type ConfirmResponse = { booked?: boolean; alreadyBooked?: boolean; paymentStatus?: string };

type Mode = 'FULL' | 'PARTIAL';
type Session = {
  clientSecret: string;
  publishableKey: string;
  intentId?: string;
  quote: PaymentQuote;
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Pays for one offer: price and terms, then Stripe's card form. The offer is
 * held for the passenger from "Continue to payment" and booked only after
 * Stripe has taken the money.
 */
export function RidePayment({
  ride,
  offerId,
  token,
  onChanged,
  onClose,
}: {
  ride: Ride;
  offerId: string;
  token: string;
  /** Re-reads the ride. */
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [mode, setMode] = useState<Mode>('FULL');
  const [accepted, setAccepted] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [formReady, setFormReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Stripe has taken the money; the booking is still being confirmed. */
  const [paid, setPaid] = useState(false);

  const panelRef = useRef<HTMLElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const stripeRef = useRef<{ stripe: Stripe; elements: StripeElements } | null>(null);

  useEffect(() => {
    panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  useEffect(() => {
    let active = true;
    setError(null);
    api<QuoteResponse>('/payments/quote', {
      method: 'POST',
      token,
      body: JSON.stringify({ rideId: ride.id, offerId, paymentMode: mode, platform: 'web' }),
    })
      .then((q) => active && setQuote(q))
      .catch((e: unknown) => active && setError(errorText(e)));
    return () => {
      active = false;
    };
  }, [ride.id, offerId, token, mode]);

  // Stripe's own form, so card numbers never touch this site.
  const secret = session?.clientSecret;
  const publishableKey = session?.publishableKey;
  useEffect(() => {
    if (!secret || !publishableKey) return;
    let active = true;
    let unmount = () => {};
    setFormReady(false);
    loadStripe(publishableKey)
      .then((stripe) => {
        if (!active || !cardRef.current) return;
        if (!stripe) throw new Error('unavailable');
        const elements = stripe.elements({
          clientSecret: secret,
          appearance: { variables: { colorPrimary: '#e50000', borderRadius: '10px' } },
        });
        const form = elements.create('payment', { layout: 'tabs' });
        form.on('ready', () => active && setFormReady(true));
        form.on('loaderror', (e) => {
          if (active) setError(e.error.message ?? 'The card form could not be loaded. Please try again.');
        });
        form.mount(cardRef.current);
        stripeRef.current = { stripe, elements };
        unmount = () => form.destroy();
      })
      .catch(() => {
        if (active) {
          setSession(null);
          setError('The card form could not be loaded. Check your connection, turn off any ad blocker and try again.');
        }
      });
    return () => {
      active = false;
      stripeRef.current = null;
      unmount();
    };
  }, [secret, publishableKey]);

  /** True once the server has seen the payment and booked the ride. */
  async function confirmBooking(intentId?: string): Promise<boolean> {
    const r = await api<ConfirmResponse>('/payments/confirm', {
      method: 'POST',
      token,
      body: JSON.stringify({ rideId: ride.id, ...(intentId ? { paymentIntentId: intentId } : {}) }),
    });
    return Boolean(r.booked || r.alreadyBooked);
  }

  /**
   * Holds the offer and returns its payment. Safe to repeat: the same offer and
   * amount always give the same Stripe payment. Null means it is already paid.
   */
  async function prepare(): Promise<Session | null> {
    if (ride.status === 'PAYMENT_PENDING') {
      const alreadyPaid = await confirmBooking().catch((e: unknown) => {
        if (e instanceof ApiError && (e.status === 404 || e.status === 400)) return false;
        throw e;
      });
      if (alreadyPaid) return null;
    }
    const held = await api<Ride>(`/rides/${ride.id}/select-offer`, {
      method: 'POST',
      token,
      body: JSON.stringify({ offerId }),
    });
    if (held.status === 'BOOKED') return null;
    const intent = await api<IntentResponse>('/payments/intents', {
      method: 'POST',
      token,
      body: JSON.stringify({
        rideId: ride.id,
        paymentMode: mode,
        paymentMethod: 'CARD',
        termsAccepted: accepted,
        platform: 'web',
      }),
    });
    if (intent.payment?.status === 'succeeded' && (await confirmBooking())) return null;
    if (!intent.clientSecret || !intent.stripePublishableKey || intent.paymentProvider !== 'stripe') {
      throw new Error('Card payment is not available right now. Please try again later.');
    }
    return {
      clientSecret: intent.clientSecret,
      publishableKey: intent.stripePublishableKey,
      intentId: intent.payment?.providerRef ?? undefined,
      quote: intent.paymentQuote,
    };
  }

  /** The money is taken. Wait for the booking; Stripe also tells the server itself. */
  async function finish(intentId?: string) {
    setPaid(true);
    setError(null);
    for (let i = 0; i < 8; i++) {
      if (await confirmBooking(intentId).catch(() => false)) {
        await onChanged().catch(() => undefined);
        onClose();
        return;
      }
      await sleep(1500);
    }
    setError(
      'Your payment went through and we are still confirming the booking. Please do not pay again. Check again in a moment.',
    );
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const start = () =>
    run(async () => {
      const next = await prepare();
      await onChanged().catch(() => undefined);
      if (next) setSession(next);
      else onClose();
    });

  const pay = (e: FormEvent) => {
    e.preventDefault();
    const form = stripeRef.current;
    if (!form || !session || busy) return;
    void run(async () => {
      const checked = await form.elements.submit();
      if (checked.error) {
        setError(checked.error.message ?? 'Please check your card details.');
        return;
      }
      // A declined card or a long pause gives the offer back. Hold it again
      // first, so nobody pays for a ride that is no longer available.
      const next = await prepare();
      if (!next) {
        await onChanged().catch(() => undefined);
        onClose();
        return;
      }
      if (next.clientSecret !== session.clientSecret) {
        setSession(next);
        setError('The payment was renewed. Please check the amount and enter your card again.');
        return;
      }
      const result = await form.stripe.confirmPayment({
        elements: form.elements,
        redirect: 'if_required',
        confirmParams: { return_url: window.location.href },
      });
      const status = result.error ? result.error.payment_intent?.status : result.paymentIntent.status;
      if (status === 'succeeded' || status === 'processing') {
        await finish(session.intentId);
        return;
      }
      setError(result.error?.message ?? 'The payment was not completed. Your ride has not been booked.');
      await onChanged().catch(() => undefined);
    });
  };

  const pq = session?.quote ?? quote?.paymentQuote;
  const pb = quote?.priceBreakdown;
  const cur = pq?.totalCurrency;
  const partialOk = quote?.partialEnabled === true || quote?.paymentQuote.partialEnabled === true;
  const heldUntil =
    session && ride.status === 'PAYMENT_PENDING' && ride.paymentExpiresAt
      ? new Date(ride.paymentExpiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : null;

  const rows: Array<[string, number | null | undefined, 'minus'?]> = pb
    ? [
        ...((pb.returnPrice ?? 0) > 0
          ? ([
              ['Initial journey fare', pb.outboundPrice],
              ['Return journey fare', pb.returnPrice],
            ] as Array<[string, number | null | undefined]>)
          : []),
        ['Ride fare', pb.ridePrice],
        ['Platform fee', pb.platformFee ?? pb.marketplaceFee],
        ['Taxes', pb.taxes || null],
        ['15% Return ride discount', pb.returnDiscountAmount || null, 'minus'],
        ['5% Enquiry discount', pb.enquiryDiscountAmount || null, 'minus'],
        ['Promo code', pb.promotion || null, 'minus'],
      ]
    : [];
  const policy = quote?.cancellationPolicy;

  return (
    <section className="pay-panel" ref={panelRef} aria-label="Payment">
      <h2>Payment</h2>
      {!pq && !error && <p className="muted">Loading…</p>}
      {pq && (
        <>
          <div className="pay-box">
            {rows.map(([label, amount, minus]) =>
              amount == null ? null : (
                <div key={label} className={`pay-row${minus ? ' pay-row--minus' : ''}`}>
                  <span>{label}</span>
                  <span>
                    {minus && '-'}
                    {formatMoney(amount, cur)}
                  </span>
                </div>
              ),
            )}
            <div className="pay-row pay-row--total">
              <span>Total</span>
              <span>{formatMoney(pq.totalAmount, cur)}</span>
            </div>
            {pq.paymentMode === 'PARTIAL' && (
              <>
                <div className="pay-row">
                  <span>Pay now</span>
                  <span>{formatMoney(pq.onlineAmount, pq.onlineCurrency)}</span>
                </div>
                <div className="pay-row">
                  <span>Cash to driver</span>
                  <span>{formatMoney(pq.cashAmount, pq.cashCurrency)}</span>
                </div>
              </>
            )}
          </div>

          {partialOk && !session && (
            <div className="pay-modes">
              {(
                [
                  ['FULL', 'Pay in full now'],
                  ['PARTIAL', 'Part now, rest in cash'],
                ] as const
              ).map(([m, label]) => (
                <label key={m}>
                  <input type="radio" name="pay-mode" checked={mode === m} disabled={busy} onChange={() => setMode(m)} />
                  {label}
                </label>
              ))}
            </div>
          )}

          {policy && (
            <details className="pay-box" open={!session}>
              <summary>{policy.title ?? 'Cancellation Policy & Refund Terms'}</summary>
              {policy.tiers?.length ? (
                policy.tiers.map((t) => {
                  const refund = t.refundLabel.toLowerCase();
                  const tone = refund.includes('full') ? 'full' : refund.includes('partial') ? 'partial' : 'fee';
                  return (
                    <div key={t.tierKey} className="pay-tier">
                      <div>
                        <b>{t.windowLabel || t.name}</b>
                        {t.passengerDisplayTerms && <p>{t.passengerDisplayTerms}</p>}
                      </div>
                      <span className={`pay-tag pay-tag--${tone}`}>{t.refundLabel}</span>
                    </div>
                  );
                })
              ) : (
                <p>{policy.body}</p>
              )}
            </details>
          )}
        </>
      )}

      {!session && pq && (
        <>
          <label className="pay-terms">
            <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
            <span>
              I accept the{' '}
              <Link href="/terms" target="_blank">Terms of Service</Link>,{' '}
              <Link href="/privacy" target="_blank">Privacy Policy</Link> and the cancellation terms above.
            </span>
          </label>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <button type="button" className="cta" disabled={busy || !accepted} onClick={() => void start()}>
            {busy ? 'Please wait…' : 'Continue to payment'}
          </button>
        </>
      )}

      {session && (
        <form onSubmit={pay}>
          {heldUntil && !paid && <p className="muted">This offer is held for you until {heldUntil}.</p>}
          <div hidden={paid}>
            {!formReady && !error && <p className="muted">Loading the secure card form…</p>}
            <div ref={cardRef} />
          </div>
          {error && <div className="error-banner" role="alert">{error}</div>}
          {paid ? (
            <button
              type="button"
              className="cta"
              disabled={busy}
              onClick={() => void run(() => finish(session.intentId))}
            >
              {busy ? 'Confirming your booking…' : 'Check again'}
            </button>
          ) : (
            <button type="submit" className="cta" disabled={busy || !formReady}>
              {busy ? 'Processing…' : `Pay ${formatMoney(session.quote.onlineAmount, session.quote.onlineCurrency)}`}
            </button>
          )}
          <p className="muted pay-note">Secured by Stripe. Your ride is booked only after payment succeeds.</p>
        </form>
      )}

      {!pq && error && <div className="error-banner" role="alert">{error}</div>}
      {!paid && (
        <button type="button" className="linkish" disabled={busy} onClick={onClose}>
          Close payment
        </button>
      )}
    </section>
  );
}
