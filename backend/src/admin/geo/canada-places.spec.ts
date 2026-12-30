import { CanadaPlaces, canadaPlaces } from './canada-places';

/** A square ring in degrees. */
const square = (w: number, s: number, e: number, n: number) => [
  [w, s, w, n, e, n, e, s, w, s].map((v) => Math.round(v * 1e4)),
];

describe('places in Canada', () => {
  it.each([
    ['Union Station', 43.6453, -79.3806, 'Toronto', 'Toronto', 'M5J'],
    ['Pearson Airport', 43.6777, -79.6248, 'Peel', 'Mississauga', 'L4T'],
    ['Square One', 43.5931, -79.6424, 'Peel', 'Mississauga', 'L5B'],
    ['Markham City Hall', 43.8561, -79.337, 'York', 'Markham', 'L3R'],
    ['Calgary Tower', 51.0443, -114.0631, 'Calgary region', 'Calgary', 'T2P'],
  ])('%s', (_, lat, lng, zone, city, area) => {
    const places = canadaPlaces();
    const at = places.locate(lat, lng);
    expect(places.place(at!.zone)?.name).toBe(zone);
    expect(places.place(at!.city)?.name).toBe(city);
    expect(at!.area).toBe(area);
  });

  it('knows what is not in Canada', () => {
    expect(canadaPlaces().locate(24.8607, 67.0011)).toBeNull();
    expect(canadaPlaces().locate(40.7128, -74.006)).toBeNull();
  });

  it('takes the next place for a point just past the edge', () => {
    const places = new CanadaPlaces({
      zones: [['35', 'Zone', 'ON']],
      cities: [
        ['351', 'West', '35', square(-80, 43, -79.5, 44)],
        ['352', 'East', '35', square(-79.4, 43, -79, 44)],
      ],
      areas: [['M1A', square(-80, 43, -79, 44)]],
    });
    expect(places.locate(43.5, -79.7)?.city).toBe('351');
    // In the gap: 0.02 from West, 0.08 from East.
    expect(places.locate(43.5, -79.48)).toEqual({
      zone: '35',
      city: '351',
      area: 'M1A',
    });
    // 0.05 from both is too far to guess.
    expect(places.locate(43.5, -79.45)).toBeNull();
    expect(places.border('35')).toHaveLength(2);
  });
});
