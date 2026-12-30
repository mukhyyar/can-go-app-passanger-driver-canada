import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

export type PlaceLevel = 'zone' | 'city' | 'area';
export const PLACE_LEVELS: PlaceLevel[] = ['zone', 'city', 'area'];

/** Closed rings as flat [lng, lat, lng, lat, …] in 1/10000 degree. */
type Rings = number[][];
type Shape = { id: string; rings: Rings; box: number[] };
export type Place = {
  id: string;
  name: string;
  /** What it belongs to, e.g. "Peel, ON". */
  within: string;
};
export type PlaceIds = Record<PlaceLevel, string>;

/**
 * canada-places.json.gz is made by scripts/build-canada-places.mjs from the
 * Statistics Canada 2021 boundary files (Open Government Licence – Canada):
 * zone = census division, city = census subdivision, area = first half of the
 * postal code.
 */
type PlacesFile = {
  zones: Array<[id: string, name: string, province: string]>;
  cities: Array<[id: string, name: string, zoneId: string, rings: Rings]>;
  areas: Array<[id: string, rings: Rings]>;
};

const SCALE = 1e4;
/** Half a degree. */
const CELL = 5000;
/** Pickups on a pier or a simplified edge still belong to the place next to it. */
const NEAR = 300;
const CACHE_MAX = 50_000;

const cellKey = (x: number, y: number) => `${x}:${y}`;

function boxOf(rings: Rings): number[] {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 2) {
      w = Math.min(w, ring[i]);
      e = Math.max(e, ring[i]);
      s = Math.min(s, ring[i + 1]);
      n = Math.max(n, ring[i + 1]);
    }
  }
  return [w, s, e, n];
}

function contains(rings: Rings, x: number, y: number): boolean {
  let inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const [xi, yi, xj, yj] = [r[i], r[i + 1], r[j], r[j + 1]];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

function distance(rings: Rings, x: number, y: number): number {
  let best = Infinity;
  for (const r of rings) {
    for (let i = 0; i + 3 < r.length; i += 2) {
      const [dx, dy] = [r[i + 2] - r[i], r[i + 3] - r[i + 1]];
      const len = dx * dx + dy * dy;
      const t = len
        ? Math.min(
            1,
            Math.max(0, ((x - r[i]) * dx + (y - r[i + 1]) * dy) / len),
          )
        : 0;
      best = Math.min(
        best,
        Math.hypot(x - r[i] - t * dx, y - r[i + 1] - t * dy),
      );
    }
  }
  return best;
}

class Layer {
  private readonly cells = new Map<string, Shape[]>();

  constructor(shapes: Array<{ id: string; rings: Rings }>) {
    for (const { id, rings } of shapes) {
      const box = boxOf(rings);
      const shape = { id, rings, box };
      const [w, s, e, n] = [
        box[0] - NEAR,
        box[1] - NEAR,
        box[2] + NEAR,
        box[3] + NEAR,
      ].map((v) => Math.floor(v / CELL));
      for (let cx = w; cx <= e; cx++) {
        for (let cy = s; cy <= n; cy++) {
          const key = cellKey(cx, cy);
          const list = this.cells.get(key);
          if (list) list.push(shape);
          else this.cells.set(key, [shape]);
        }
      }
    }
  }

  find(x: number, y: number): string | null {
    const near = (
      this.cells.get(cellKey(Math.floor(x / CELL), Math.floor(y / CELL))) ?? []
    ).filter(
      ({ box }) =>
        x >= box[0] - NEAR &&
        x <= box[2] + NEAR &&
        y >= box[1] - NEAR &&
        y <= box[3] + NEAR,
    );
    const hit = near.find((s) => contains(s.rings, x, y));
    if (hit) return hit.id;
    let best: string | null = null;
    let bestDistance = NEAR;
    for (const s of near) {
      const d = distance(s.rings, x, y);
      if (d < bestDistance) [best, bestDistance] = [s.id, d];
    }
    return best;
  }
}

export class CanadaPlaces {
  private readonly cities: Layer;
  private readonly areas: Layer;
  private readonly zoneOfCity = new Map<string, string>();
  private readonly places = new Map<string, Place>();
  private readonly shapes = new Map<string, Rings>();
  private readonly found = new Map<string, PlaceIds | null>();

  constructor(file: PlacesFile) {
    const zoneNames = new Map<string, string>();
    for (const [id, name, province] of file.zones) {
      zoneNames.set(id, `${name}, ${province}`);
      this.places.set(id, { id, name, within: province });
      this.shapes.set(id, []);
    }
    for (const [id, name, zoneId, rings] of file.cities) {
      this.zoneOfCity.set(id, zoneId);
      this.places.set(id, { id, name, within: zoneNames.get(zoneId) ?? '' });
      this.shapes.set(id, rings);
      // A zone is drawn as its cities.
      this.shapes.get(zoneId)?.push(...rings);
    }
    for (const [id, rings] of file.areas) {
      this.places.set(id, { id, name: id, within: '' });
      this.shapes.set(id, rings);
    }
    this.cities = new Layer(
      file.cities.map((c) => ({ id: c[0], rings: c[3] })),
    );
    this.areas = new Layer(file.areas.map((a) => ({ id: a[0], rings: a[1] })));
  }

  /** Null when the point is outside Canada. */
  locate(lat: number, lng: number): PlaceIds | null {
    const [x, y] = [Math.round(lng * SCALE), Math.round(lat * SCALE)];
    const key = cellKey(x, y);
    const known = this.found.get(key);
    if (known !== undefined) return known;
    const city = this.cities.find(x, y);
    const area = this.areas.find(x, y);
    const ids =
      city && area
        ? { zone: this.zoneOfCity.get(city) ?? '', city, area }
        : null;
    if (this.found.size >= CACHE_MAX) this.found.clear();
    this.found.set(key, ids);
    return ids;
  }

  place(id: string): Place | undefined {
    return this.places.get(id);
  }

  /** Border of a place for a map: rings of [lng, lat] in degrees. */
  border(id: string): Array<Array<[number, number]>> {
    return (this.shapes.get(id) ?? []).map((ring) => {
      const out: Array<[number, number]> = [];
      for (let i = 0; i < ring.length; i += 2) {
        out.push([ring[i] / SCALE, ring[i + 1] / SCALE]);
      }
      return out;
    });
  }
}

let loaded: CanadaPlaces | undefined;

/** Read once, on first use. */
export function canadaPlaces(): CanadaPlaces {
  loaded ??= new CanadaPlaces(
    JSON.parse(
      gunzipSync(
        readFileSync(join(__dirname, 'canada-places.json.gz')),
      ).toString(),
    ) as PlacesFile,
  );
  return loaded;
}
