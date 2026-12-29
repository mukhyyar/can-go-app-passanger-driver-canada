/** A vehicle category as set in the admin portal (Fare Rules → Vehicle Categories). */
export type VehicleClass = {
  id: string;
  name: string;
  fromPrice: string;
  passengerSeats: number;
  seatsRange: string | null;
  imageAsset: string;
};

function builtIn(
  id: string,
  name: string,
  price: number,
  passengerSeats: number,
  seatsRange: string | null = null,
  image = id,
): VehicleClass {
  return {
    id,
    name,
    fromPrice: `from CA$${price}`,
    passengerSeats,
    seatsRange,
    imageAsset: `assets/vehicles/${image}.png`,
  };
}

/**
 * Shown only when the server cannot be reached. The real list comes from the
 * admin portal; this copy matches the backend's DEFAULT_VEHICLE_CATEGORIES.
 */
export const FALLBACK_VEHICLE_CLASSES: VehicleClass[] = [
  builtIn('economy', 'Economy', 22, 4),
  builtIn('comfort', 'Comfort', 35, 4),
  builtIn('suv_xl', 'SUV (XL)', 55, 8, '7 - 8'),
  builtIn('van', '7-Seater / Minivan', 85, 8, '7 - 8'),
  builtIn('minibus', 'Mini bus', 110, 25, '12 - 25'),
  builtIn('premium', 'Premium', 65, 4),
  builtIn('suv', 'SUV', 75, 6),
  builtIn('luxury', 'Luxury Vehicle', 95, 4, null, 'premium'),
];

/** Book starts with no class selected — passenger chooses. */
export const DEFAULT_VEHICLE_IDS: string[] = [];

/** Pictures in public/vehicles, the same set the mobile app ships. */
const VEHICLE_IMAGES = new Set([
  'bus',
  'business',
  'comfort',
  'economy',
  'minibus',
  'premium',
  'suv',
  'suv_xl',
  'van',
  'vip',
]);

/** The picture set in the admin portal, or the closest match by name. */
export function vehicleClassImage(vc: VehicleClass) {
  const file = vc.imageAsset.split('/').pop()?.replace('.png', '') ?? '';
  if (VEHICLE_IMAGES.has(file)) return `/vehicles/${file}.png`;
  return `/vehicles/${closestImage(vc.name.toLowerCase())}.png`;
}

/** For categories added in the admin portal that have no picture of their own. */
function closestImage(name: string) {
  if (name.includes('suv')) return name.includes('xl') ? 'suv_xl' : 'suv';
  if (name.includes('van')) return 'van';
  if (name.includes('bus') && !name.includes('business')) return 'minibus';
  if (name.includes('business')) return 'business';
  if (name.includes('vip')) return 'vip';
  if (name.includes('comfort')) return 'comfort';
  if (name.includes('premium') || name.includes('luxury')) return 'premium';
  return 'economy';
}
