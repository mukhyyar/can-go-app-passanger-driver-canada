export type ServiceType = 'RIDE' | 'PER_HOUR' | 'DELIVERY';

export type Place = {
  id: string;
  label: string;
  subtitle?: string;
  lat: number;
  lng: number;
  placeId?: string;
  /** [start, end) ranges in `label` matched by the query (Google-style bold). */
  highlights?: Array<[number, number]>;
};

export type Tokens = {
  accessToken: string;
  refreshToken: string | null;
};

export type AuthUser = {
  id: string;
  email?: string;
  fullName?: string | null;
  phoneE164?: string | null;
  role?: string;
  passenger?: { fullName?: string; isVip?: boolean } | null;
  driver?: { fullName?: string } | null;
};

export type ChildSeats = {
  infant: number;
  convertible: number;
  booster: number;
};

export type OfferPresentation = {
  vehicleDisplayName?: string;
  brand?: string;
  model?: string;
  year?: number | null;
  vehicleClass?: string;
  passengers?: number;
  baggage?: number;
  color?: string | null;
  plate?: string | null;
  imageUrl?: string | null;
  images?: Array<{ id: string; url: string }>;
  amenities?: Array<{ key: string; label: string }>;
  languages?: string[];
  carrierId?: string;
  passengerTotal?: number;
  rating?: {
    overall?: number;
    count?: number;
    communication?: number;
    driver?: number;
    vehicle?: number;
    completedRides?: number;
    yearsWithPlatform?: number;
  };
  reviews?: Array<{ stars: number; text: string; createdAt: string }>;
  priceBreakdown?: {
    ridePrice?: number;
    outboundPrice?: number;
    returnPrice?: number | null;
    discountedReturnPrice?: number | null;
    returnDiscountPct?: number;
    returnDiscountAmount?: number;
    enquiryDiscountPct?: number;
    enquiryDiscountAmount?: number;
    originalTotal?: number;
    discount?: number;
    promotion?: number;
    platformFee?: number;
    marketplaceFee?: number;
    taxes?: number;
    total?: number;
    currency?: string;
    includesNote?: string;
  };
};

export type RideOffer = {
  id: string;
  status?: string;
  bidAmount?: number;
  outboundPrice?: number;
  returnPrice?: number | null;
  currency?: string;
  vehicleClass?: string;
  vehicleId?: string | null;
  driverId?: string;
  priceSnapshot?: {
    passengerTotal?: number;
    originalPassengerTotal?: number;
    bidAmount?: number;
    outboundPrice?: number;
    returnPrice?: number;
    returnDiscountPct?: number;
    returnDiscountAmount?: number;
    enquiryDiscountPct?: number;
    enquiryDiscountAmount?: number;
    discountedReturnPrice?: number;
  };
  driver?: { fullName?: string | null; id?: string };
  vehicle?: { name?: string; vehicleClass?: string } | null;
  presentation?: OfferPresentation;
};

export type OfferDetail = { presentation: OfferPresentation };

export type Ride = {
  id: string;
  status: string;
  serviceType?: string;
  fromLabel?: string;
  toLabel?: string | null;
  fromLat?: number;
  fromLng?: number;
  toLat?: number | null;
  toLng?: number | null;
  pickupAt?: string;
  returnAt?: string | null;
  isRoundTrip?: boolean;
  vehicleClassIds?: string[];
  adults?: number;
  flight?: string | null;
  signage?: string | null;
  comment?: string | null;
  currency?: string;
  canEdit?: boolean;
  canCancel?: boolean;
  requestExpiresAt?: string;
  paymentExpiresAt?: string;
  enquiryDiscount?: {
    eligible?: boolean;
    discountPct?: number;
    availableAt?: string;
    expiresAt?: string;
  };
  viewCount?: number;
  offerCount?: number;
  shortId?: string;
  offers?: RideOffer[];
  selectedOfferId?: string | null;
  selectedOffer?: RideOffer | null;
  startPin?: string | null;
  priceSnapshot?: {
    distanceKm?: number;
    durationMin?: number;
    passengerTotal?: number;
  };
};

export type PaymentQuote = {
  paymentMode: 'FULL' | 'PARTIAL';
  totalAmount: number;
  totalCurrency: string;
  onlineAmount: number;
  onlineCurrency: string;
  cashAmount: number;
  cashCurrency: string;
  partialEnabled?: boolean;
};

export function friendlyRideStatus(status?: string): string {
  switch ((status ?? '').toUpperCase()) {
    case 'WAITING_FOR_OFFERS':
      return 'Waiting for Offers from Drivers';
    case 'OFFER_SELECTION':
      return 'Please choose offer and book';
    case 'PAYMENT_PENDING':
      return 'Payment pending';
    case 'BOOKED':
      return 'Booked';
    case 'DRIVER_EN_ROUTE':
      return 'Your driver is on the way';
    case 'DRIVER_ARRIVED':
      return 'Your driver has arrived';
    case 'TRIP_STARTED':
    case 'IN_PROGRESS':
      return 'Trip in progress';
    case 'EXPIRED':
      return 'Expired';
    case 'NO_SHOW':
      return 'No show';
    case 'PAYMENT_FAILED':
      return 'Payment failed';
    case 'COMPLETED':
      return 'Completed';
    default:
      if ((status ?? '').includes('CANCEL')) return 'Cancelled';
      return status?.replaceAll('_', ' ') ?? 'Unknown';
  }
}

export function formatMoney(amount?: number | null, currency = 'CAD'): string {
  if (amount == null || Number.isNaN(amount)) return '—';
  const code = currency.toUpperCase();
  const prefix =
    code === 'CAD' ? 'CA$' : code === 'EUR' ? '€' : `${code} `;
  const rounded = Math.round(amount * 100) / 100;
  const text =
    rounded === Math.floor(rounded)
      ? rounded.toLocaleString('en-US')
      : rounded.toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
  return `${prefix}${text}`;
}

export type SharedTrip = {
  rideId: string;
  shareToken: string;
  status: string;
  passengerFirstName: string;
  pickup: {
    label: string;
    lat: number;
    lng: number;
  };
  dropoff?: {
    label: string;
    lat: number;
    lng: number;
  } | null;
  driver?: {
    firstName: string;
    fullName: string;
    avatarUrl?: string | null;
    rating: number;
    totalTrips: number;
    vehicle?: {
      makeModel: string;
      color: string;
      plate: string;
      year?: number | null;
      vehicleClass: string;
    } | null;
  } | null;
  live?: {
    lat: number;
    lng: number;
    heading?: number;
    speedMps?: number;
    recordedAt?: string;
  } | null;
  eta?: {
    minutes: number;
    target: 'PICKUP' | 'DROPOFF';
    distanceKm: number;
    updatedAt: string;
  } | null;
  isCompleted: boolean;
  isCancelled: boolean;
  pickupAt: string;
  updatedAt: string;
};
