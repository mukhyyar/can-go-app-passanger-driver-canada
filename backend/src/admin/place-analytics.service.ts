import { Injectable } from '@nestjs/common';
import { RideStatus, UserRole } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { asNum } from './admin.util';
import { changePct, pct, round2 } from './analytics.metrics';
import {
  CANCELLED,
  OPEN_REQ,
  PAID_STATUSES,
  type GroupBy,
} from './analytics.query';
import {
  addZonedDays,
  formatRangeLabel,
  fromZoned,
  iterateBuckets,
  resolveAnalyticsRange,
  sqlBucketFormat,
  startOfZonedDay,
  zonedParts,
  type DateRange,
} from './analytics.time';
import {
  canadaPlaces,
  PLACE_LEVELS,
  type Place,
  type PlaceIds,
  type PlaceLevel,
} from './geo/canada-places';
import { realOnly } from './real-only';

export type PlaceAnalyticsQuery = {
  range?: string;
  from?: string;
  to?: string;
  by?: string;
  place?: string;
  serviceType?: string;
};

type Row = {
  passengerId: string;
  fromLat: number;
  fromLng: number;
  toLat: number | null;
  toLng: number | null;
  status: RideStatus;
  serviceType: string;
  vehicles: string[];
  promoCode: string | null;
  current: boolean;
  bucket: string;
  dow: number;
  hour: number;
  paid: Prisma.Decimal | number | null;
  offered: boolean;
  first: boolean;
};
type Booking = Row & { at: PlaceIds };

const TIMEZONE = 'America/Toronto';
const DAY = 24 * 3600_000;
/** More borders than this only slow the map down. */
const MAX_BORDERS = 60;
const TOP = 10;

const OUTSIDE: Place = { id: 'outside', name: 'Outside Canada', within: '' };
const NOWHERE: PlaceIds = { zone: 'outside', city: 'outside', area: 'outside' };

function groupByFor(ms: number): GroupBy {
  if (ms <= 2 * DAY) return 'hour';
  if (ms <= 31 * DAY) return 'day';
  return ms <= 183 * DAY ? 'week' : 'month';
}

/**
 * As many days before, up to the same time of day, so that a morning is not
 * compared with the evening before it. This year goes against last year.
 */
export function periodBefore(range: string, { start, end }: DateRange) {
  const day = (d: Date) => startOfZonedDay(d, TIMEZONE);
  const lastDay = day(new Date(end.getTime() - 1));
  const days = Math.round((lastDay.getTime() - day(start).getTime()) / DAY) + 1;
  const earlier = (d: Date) => {
    if (range === 'this_year') {
      const p = zonedParts(d, TIMEZONE);
      return fromZoned(p.y - 1, p.m, p.d, p.h, p.min, TIMEZONE);
    }
    const time = d.getTime() - day(d).getTime();
    return new Date(addZonedDays(d, -days, TIMEZONE).getTime() + time);
  };
  return { start: earlier(start), end: earlier(end) };
}

/** "Dec 1 – Dec 30, 2026", or "Dec 30, 2026" for a single day. */
const label = ({ start, end }: DateRange) =>
  formatRangeLabel(start, end, TIMEZONE).replace(/^(.+) – \1,/, '$1,');

function countBy<T>(items: T[], key: (item: T) => string): Map<string, number> {
  const out = new Map<string, number>();
  for (const item of items) out.set(key(item), (out.get(key(item)) ?? 0) + 1);
  return out;
}

const ranked = (counts: Map<string, number>, max = TOP) =>
  [...counts]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
    .slice(0, max);

const customersOf = (bookings: Booking[]) =>
  new Set(bookings.map((b) => b.passengerId)).size;

function totals(bookings: Booking[]) {
  const count = (test: (b: Booking) => boolean) => bookings.filter(test).length;
  return {
    bookings: bookings.length,
    completed: count((b) => b.status === RideStatus.COMPLETED),
    customers: customersOf(bookings),
    newCustomers: count((b) => b.first),
    revenue: round2(bookings.reduce((sum, b) => sum + asNum(b.paid), 0)),
    cancelled: count((b) => CANCELLED.includes(b.status)),
    noOffers: count((b) => !b.offered && !OPEN_REQ.includes(b.status)),
  };
}

/** Bookings by zone, city and postal area, placed by their pickup point. */
@Injectable()
export class PlaceAnalyticsService {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    this.prisma = realOnly(prisma);
  }

  async report(q: PlaceAnalyticsQuery) {
    const range = resolveAnalyticsRange({
      range: q.range ?? '30d',
      from: q.from,
      to: q.to,
      timezone: TIMEZONE,
    });
    const { start, end } = range.current;
    const previous = periodBefore(range.range, range.current);
    const groupBy = groupByFor(end.getTime() - start.getTime());
    const by = PLACE_LEVELS.includes(q.by as PlaceLevel)
      ? (q.by as PlaceLevel)
      : 'zone';

    const places = canadaPlaces();
    const rows = await this.bookings(
      previous,
      range.current,
      groupBy,
      q.serviceType,
    );
    const all = rows
      .map((r) => ({
        ...r,
        at: places.locate(r.fromLat, r.fromLng) ?? NOWHERE,
      }))
      .filter((b) => !q.place || Object.values(b.at).includes(q.place));
    const now = all.filter((b) => b.current);
    const before = all.filter((b) => !b.current);

    const [cur, prev] = [totals(now), totals(before)];
    const kpi = (
      key: string,
      label: string,
      value: number,
      previous: number,
      unit: 'count' | 'currency' = 'count',
    ) => ({
      key,
      label,
      value,
      previous,
      changePct: changePct(value, previous),
      unit,
    });
    const kpis = [
      kpi('bookings', 'Bookings', cur.bookings, prev.bookings),
      kpi('completed', 'Completed', cur.completed, prev.completed),
      kpi('customers', 'Customers', cur.customers, prev.customers),
      kpi('newCustomers', 'New customers', cur.newCustomers, prev.newCustomers),
      kpi('revenue', 'Sales', cur.revenue, prev.revenue, 'currency'),
      kpi('noOffers', 'No driver offers', cur.noOffers, prev.noOffers),
    ];
    if (!q.place && !q.serviceType) {
      const [signups, earlier] = await Promise.all([
        this.signups(start, end),
        this.signups(previous.start, previous.end),
      ]);
      kpis.splice(4, 0, kpi('signups', 'Sign-ups', signups, earlier));
    }

    return {
      range: {
        label: label(range.current),
        previousLabel:
          label(previous) +
          (range.range === 'today' ? ' up to the same time' : ''),
      },
      currency: 'CAD',
      by,
      groupBy,
      path: this.path(q.place, now[0] ?? before[0]),
      kpis,
      trend: this.trend(now, iterateBuckets(start, end, TIMEZONE, groupBy)),
      places: this.table(by, now, before),
      services: ranked(countBy(now, (b) => b.serviceType)),
      vehicles: await this.vehicles(now),
      hours: [...countBy(now, (b) => `${b.dow}-${b.hour}`)].map(
        ([key, bookings]) => {
          const [dow, hour] = key.split('-').map(Number);
          return { dow, hour, bookings };
        },
      ),
      routes: this.routes(now),
      promos: ranked(
        countBy(
          now.filter((b) => b.promoCode),
          (b) => b.promoCode ?? '',
        ),
      ).map(({ label, value }) => ({
        code: label,
        bookings: value,
        newCustomers: now.filter((b) => b.promoCode === label && b.first)
          .length,
      })),
    };
  }

  private bookings(
    previous: DateRange,
    { start, end }: DateRange,
    groupBy: GroupBy,
    serviceType?: string,
  ): Promise<Row[]> {
    const { trunc, fmt } = sqlBucketFormat(groupBy);
    const local = Prisma.sql`(r."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${TIMEZONE})`;
    return this.prisma.$queryRaw<Row[]>`
      SELECT
        r."passengerId", r."fromLat", r."fromLng", r."toLat", r."toLng",
        r."status"::text AS status, r."serviceType",
        r."vehicleClassIds" AS vehicles, NULLIF(r."promoCode", '') AS "promoCode",
        r."createdAt" >= ${start} AS current,
        to_char(date_trunc(${trunc}, ${local}), ${fmt}) AS bucket,
        EXTRACT(DOW FROM ${local})::int AS dow,
        EXTRACT(HOUR FROM ${local})::int AS hour,
        (
          SELECT SUM(p."amount" - COALESCE((
            SELECT SUM(f."amount") FROM "Refund" f
            WHERE f."paymentId" = p.id AND f."status" = 'succeeded'
          ), 0))
          FROM "Payment" p
          WHERE p."rideId" = r.id AND p."currency" ILIKE 'CAD'
            AND p."status" = ANY(${PAID_STATUSES}::text[])
        ) AS paid,
        EXISTS (SELECT 1 FROM "Offer" o WHERE o."rideId" = r.id) AS offered,
        NOT EXISTS (
          SELECT 1 FROM "Ride" e
          WHERE e."passengerId" = r."passengerId" AND e."isTest" = false
            AND (e."createdAt", e.id) < (r."createdAt", r.id)
        ) AS first
      FROM "Ride" r
      WHERE r."isTest" = false
        AND r."createdAt" >= ${previous.start} AND r."createdAt" < ${end}
        AND (r."createdAt" < ${previous.end} OR r."createdAt" >= ${start})
        ${serviceType ? Prisma.sql`AND r."serviceType" = ${serviceType}` : Prisma.empty}
    `;
  }

  private signups(start: Date, end: Date) {
    return this.prisma.user.count({
      where: { role: UserRole.PASSENGER, createdAt: { gte: start, lt: end } },
    });
  }

  /** Categories customers asked for, by the names set under Fare Rules. */
  private async vehicles(now: Booking[]) {
    const counts = ranked(
      countBy(
        now.flatMap((b) => b.vehicles),
        (v) => v,
      ),
    );
    const names = await this.prisma.catalogItem.findMany({
      where: { serviceType: 'VEHICLE_CATEGORY' },
      select: { slug: true, title: true },
    });
    return counts.map(({ label, value }) => ({
      label: names.find((n) => n.slug === `vc-${label}`)?.title ?? label,
      value,
    }));
  }

  /** The chosen place and what it is part of, widest first. */
  private path(id: string | undefined, sample: Booking | undefined) {
    if (!id) return [];
    const at = sample?.at;
    const level = at && PLACE_LEVELS.find((l) => at[l] === id);
    if (!at || !level) {
      return [{ id, name: canadaPlaces().place(id)?.name ?? id }];
    }
    return PLACE_LEVELS.slice(0, PLACE_LEVELS.indexOf(level) + 1).map((l) => ({
      id: at[l],
      name: canadaPlaces().place(at[l])?.name ?? OUTSIDE.name,
    }));
  }

  private trend(now: Booking[], buckets: string[]) {
    const groups = new Map<string, Booking[]>(buckets.map((b) => [b, []]));
    for (const b of now) groups.get(b.bucket)?.push(b);
    return [...groups].map(([date, list]) => {
      const { bookings, completed, newCustomers, revenue } = totals(list);
      return { date, bookings, completed, newCustomers, revenue };
    });
  }

  private table(by: PlaceLevel, now: Booking[], before: Booking[]) {
    const groups = new Map<string, Booking[]>();
    for (const b of now) {
      const list = groups.get(b.at[by]);
      if (list) list.push(b);
      else groups.set(b.at[by], [b]);
    }
    const earlier = countBy(before, (b) => b.at[by]);
    // A place that went quiet is news too.
    for (const id of earlier.keys()) if (!groups.has(id)) groups.set(id, []);

    const places = canadaPlaces();
    return [...groups]
      .map(([id, list]) => {
        const place = places.place(id) ?? OUTSIDE;
        const t = totals(list);
        const previous = earlier.get(id) ?? 0;
        // A postal area is named after the city most of its pickups are in.
        const city =
          by === 'area' &&
          ranked(
            countBy(list, (b) => b.at.city),
            1,
          )[0]?.label;
        return {
          ...t,
          id,
          name: place.name,
          within: (city && places.place(city)?.name) || place.within,
          cancelledPct: pct(t.cancelled, t.bookings),
          previous,
          changePct: changePct(t.bookings, previous),
        };
      })
      .sort((a, b) => b.bookings - a.bookings || b.previous - a.previous)
      .map((row, i) => ({
        ...row,
        border: i < MAX_BORDERS && row.bookings ? places.border(row.id) : [],
      }));
  }

  private routes(now: Booking[]) {
    const places = canadaPlaces();
    const name = (id?: string) => (id && places.place(id)?.name) || '';
    return ranked(
      countBy(
        now.flatMap((b) => {
          if (b.toLat == null || b.toLng == null) return [];
          const to = name(places.locate(b.toLat, b.toLng)?.city);
          const from = name(b.at.city);
          return from && to ? [`${from} → ${to}`] : [];
        }),
        (route) => route,
      ),
    );
  }
}
