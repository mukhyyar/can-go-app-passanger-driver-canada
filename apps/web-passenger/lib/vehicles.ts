export type VehicleKind = 'sedan' | 'suv' | 'van' | 'minibus' | 'bus';

export type VehicleClass = {
  id: string;
  name: string;
  fromPrice: string;
  kind: VehicleKind;
  seats: number;
  seatsRange?: string;
  bags: number;
  isLuxury?: boolean;
  blurb: string;
};

/** Mirrors mobile `MockData.vehicleClasses` (order, names, icons, capacity). */
export const VEHICLE_CLASSES: VehicleClass[] = [
  {
    id: 'economy',
    name: 'Economy',
    fromPrice: 'from CA$22',
    kind: 'sedan',
    seats: 4,
    bags: 2,
    blurb: 'Everyday sedan for airport runs and city hops',
  },
  {
    id: 'comfort',
    name: 'Comfort',
    fromPrice: 'from CA$35',
    kind: 'sedan',
    seats: 4,
    bags: 2,
    blurb: 'Roomier sedan with extra ride comfort',
  },
  {
    id: 'suv_xl',
    name: 'SUV (XL)',
    fromPrice: 'from CA$55',
    kind: 'suv',
    seats: 8,
    seatsRange: '7 - 8',
    bags: 4,
    blurb: 'Extra-large SUV for family trips and luggage',
  },
  {
    id: 'van',
    name: 'Minivan (XXL)',
    fromPrice: 'from CA$85',
    kind: 'van',
    seats: 8,
    seatsRange: '7 - 8',
    bags: 6,
    blurb: 'Family and group transfers with room to spare',
  },
  {
    id: 'minibus',
    name: 'Mini bus',
    fromPrice: 'from CA$110',
    kind: 'minibus',
    seats: 25,
    seatsRange: '12 - 25',
    bags: 10,
    blurb: 'Crews, tours, and larger parties',
  },
  {
    id: 'premium',
    name: 'Premium',
    fromPrice: 'from CA$95',
    kind: 'sedan',
    seats: 4,
    bags: 2,
    isLuxury: true,
    blurb: 'Flagship sedan with extra space and finish',
  },
  {
    id: 'suv',
    name: 'Black SUV',
    fromPrice: 'from CA$75',
    kind: 'suv',
    seats: 6,
    bags: 4,
    isLuxury: true,
    blurb: 'Executive all-weather SUV with extra luggage space',
  },
];

/** Book starts with no class selected — passenger chooses. */
export const DEFAULT_VEHICLE_IDS: string[] = [];

export function vehicleImage(id: string) {
  const key = id.trim().toLowerCase();
  if (!key) return '/vehicles/economy.png';
  for (const vc of VEHICLE_CLASSES) {
    if (vc.id === key || vc.name.toLowerCase() === key) {
      return `/vehicles/${vc.id}.png`;
    }
  }
  if (key === 'sedan' || key.includes('sedan')) return '/vehicles/premium.png';
  if (
    key === 'suv_xl' ||
    key === 'suv (xl)' ||
    key === 'suv xl' ||
    key.includes('suv_xl')
  ) {
    return '/vehicles/suv_xl.png';
  }
  if (key.includes('suv')) return '/vehicles/suv.png';
  if (
    key === 'van' ||
    key === 'minivan' ||
    key === 'minivan (xxl)' ||
    key === 'mini van' ||
    key.includes('van')
  ) {
    return '/vehicles/van.png';
  }
  if (key === 'minibus' || key === 'mini bus' || key.includes('bus')) {
    return '/vehicles/minibus.png';
  }
  if (key === 'business') return '/vehicles/business.png';
  if (key === 'vip' || key.includes('vip')) return '/vehicles/vip.png';
  if (key.includes('comfort')) return '/vehicles/comfort.png';
  if (key.includes('economy') || key.includes('standard')) {
    return '/vehicles/economy.png';
  }
  if (key.includes('premium') || key.includes('luxury')) {
    return '/vehicles/premium.png';
  }
  return '/vehicles/economy.png';
}
