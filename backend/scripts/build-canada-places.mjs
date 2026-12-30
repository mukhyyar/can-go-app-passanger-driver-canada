/**
 * Builds src/admin/geo/canada-places.json.gz, the boundaries behind the zones,
 * cities and areas on the Analytics page. Only needed again after a new census:
 *
 *   node scripts/build-canada-places.mjs
 *
 * Source: Statistics Canada, 2021 Census cartographic boundary files, used
 * under the Open Government Licence – Canada.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const API =
  'https://geo.statcan.gc.ca/geo_wa/rest/services/2021/Cartographic_boundary_files/MapServer';
const OUT = new URL('../src/admin/geo/canada-places.json.gz', import.meta.url);
/** Optional folder that keeps the downloaded pages, so a stopped run goes on. */
const CACHE = process.argv[2];
const PAGE = 100;
const WORKERS = 3;
const PROVINCES = {
  10: 'NL',
  11: 'PE',
  12: 'NS',
  13: 'NB',
  24: 'QC',
  35: 'ON',
  46: 'MB',
  47: 'SK',
  48: 'AB',
  59: 'BC',
  60: 'YT',
  61: 'NT',
  62: 'NU',
};

async function query(layer, params) {
  const search = new URLSearchParams({ where: '1=1', f: 'json', ...params });
  const res = await fetch(`${API}/${layer}/query?${search}`);
  // Long coastlines can run into the server's time limit; it then sends HTML.
  const json = await res.json().catch(() => ({ error: res.status }));
  if (json.error) throw new Error(JSON.stringify(json.error));
  return json;
}

/** One page; a page the server cannot finish is asked for in halves. */
async function page(name, id, start, size, params) {
  const saved = CACHE && `${CACHE}/${name}-${start}-${size}.json`;
  if (saved && existsSync(saved))
    return JSON.parse(readFileSync(saved, 'utf8'));
  let features;
  for (let attempt = 1; !features; attempt++) {
    try {
      ({ features } = await query(id, {
        ...params,
        orderByFields: 'OBJECTID',
        resultOffset: start,
        resultRecordCount: size,
      }));
    } catch (e) {
      if (size > 1) {
        const half = Math.ceil(size / 2);
        features = [
          ...(await page(name, id, start, half, params)),
          ...(await page(name, id, start + half, size - half, params)),
        ];
      } else if (attempt === 4) throw e;
      else await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (saved) writeFileSync(saved, JSON.stringify(features));
  console.log(name, start, features.length);
  return features;
}

/** Every record of a layer. `offset` is how far (in degrees) a border may be simplified. */
async function layer(name, id, outFields, offset) {
  const { count } = await query(id, { returnCountOnly: 'true' });
  const params = offset
    ? {
        outFields,
        outSR: '4326',
        maxAllowableOffset: offset,
        geometryPrecision: '4',
      }
    : { outFields, returnGeometry: 'false' };
  const starts = Array.from(
    { length: Math.ceil(count / PAGE) },
    (_, i) => i * PAGE,
  );
  const pages = [];
  const worker = async () => {
    for (let start; (start = starts.shift()) !== undefined;) {
      pages[start / PAGE] = await page(
        name,
        id,
        start,
        Math.min(PAGE, count - start),
        params,
      );
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));
  const features = pages.flat();
  if (features.length !== count)
    throw new Error(`${name}: ${features.length} of ${count}`);
  return features;
}

/** Douglas–Peucker: leaves out points closer than `max` to the line without them. */
function simplify(points, max) {
  const keep = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    const [[ax, ay], [bx, by]] = [points[from], points[to]];
    const length = Math.hypot(bx - ax, by - ay);
    let [far, at] = [max, 0];
    for (let i = from + 1; i < to; i++) {
      const [x, y] = points[i];
      const d = length
        ? Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / length
        : Math.hypot(x - ax, y - ay);
      if (d > far) [far, at] = [d, i];
    }
    if (at) {
      keep.add(at);
      stack.push([from, at], [at, to]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

/** Twice the area of a ring in square degrees. */
const area = (ring) =>
  Math.abs(
    ring.reduce((sum, [x, y], i) => {
      const [px, py] = ring[i ? i - 1 : ring.length - 1];
      return sum + px * y - x * py;
    }, 0),
  );

/** About 10 m for a downtown postal area, up to 500 m for an Arctic region. */
const detail = (size) =>
  Math.min(0.005, Math.max(0.0001, Math.sqrt(size) * 0.0005));

/** Borders without the thousands of small islands, which only add weight. */
function rings(f) {
  const all = (f.geometry?.rings ?? []).map((r) => [r, area(r)]);
  const largest = Math.max(0, ...all.map((r) => r[1]));
  return all
    .filter(
      ([, size]) =>
        size > largest / 200 || (size > 0.0002 && size > largest / 1000),
    )
    .map(([r, size]) =>
      simplify(r, detail(size)).flatMap(([x, y]) => [
        Math.round(x * 1e4),
        Math.round(y * 1e4),
      ]),
    )
    .filter((r) => r.length >= 8);
}
/** "Greater Sudbury / Grand Sudbury" keeps its English half. */
const english = (name) => name.split(' / ')[0].replace(/\s+/g, ' ').trim();

const cd = await layer('cd', 4, 'CDUID,CDNAME,PRUID');
const cma = await layer('cma', 6, 'CMANAME,CMATYPE,PRUID,LANDAREA');
const fsa = await layer('fsa', 14, 'CFSAUID', 0.0006);
const csd = await layer('csd', 9, 'CSDUID,CSDNAME', 0.001);

const cityNames = {};
for (const { attributes: a } of csd) {
  (cityNames[a.CSDUID.slice(0, 4)] ??= new Set()).add(english(a.CSDNAME));
}
/** Alberta has "Division No. 6"; people say "Calgary region". */
function zoneName(a) {
  const name = english(a.CDNAME);
  if (!name.startsWith('Division No')) return name;
  const main = cma
    .map((c) => c.attributes)
    .filter(
      (c) => c.PRUID === a.PRUID && cityNames[a.CDUID]?.has(english(c.CMANAME)),
    )
    .sort(
      (x, y) => x.CMATYPE.localeCompare(y.CMATYPE) || y.LANDAREA - x.LANDAREA,
    )[0];
  return main ? `${english(main.CMANAME)} region` : name;
}

const file = {
  zones: cd.map((f) => [
    f.attributes.CDUID,
    zoneName(f.attributes),
    PROVINCES[f.attributes.PRUID],
  ]),
  cities: csd
    .map((f) => [
      f.attributes.CSDUID,
      english(f.attributes.CSDNAME),
      f.attributes.CSDUID.slice(0, 4),
      rings(f),
    ])
    .filter((c) => c[3].length),
  areas: fsa
    .map((f) => [f.attributes.CFSAUID, rings(f)])
    .filter((a) => a[1].length),
};
const body = gzipSync(JSON.stringify(file), { level: 9 });
writeFileSync(OUT, body);
console.log(
  `${file.zones.length} zones, ${file.cities.length} cities, ${file.areas.length} areas, ${(body.length / 1e6).toFixed(1)} MB`,
);
