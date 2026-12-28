import { BadRequestException, Injectable } from '@nestjs/common';
import {
  DriverApprovalStatus,
  Prisma,
  RideStatus,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { asNum, ridePublicCode } from './admin.util';
import { fromZoned, zonedParts } from './analytics.time';
import { resolveRideEconomics } from './finance-math.util';
import { realOnly } from './real-only';

/** Report days and times are Canadian (Eastern), whoever is looking. */
export const REPORT_TIME_ZONE = 'America/Toronto';
const MAX_PAGE_SIZE = 100;
const EXPORT_BATCH = 500;

type ReportKind = 'rides' | 'finance' | 'drivers' | 'users';
type FieldType = 'text' | 'code' | 'date' | 'money' | 'number' | 'boolean';
type Dir = 'asc' | 'desc';
type Cell = string | number | boolean | Date | null;
type Row = Record<string, Cell>;

type Field = {
  key: string;
  label: string;
  type?: FieldType;
  /** Off until the admin turns it on under Columns. */
  hidden?: boolean;
  /** Database order for this column. Without it the column cannot be sorted. */
  sort?: (dir: Dir) => object;
};

type Filter = {
  key: string;
  label: string;
  /** Fixed values. Without them the values in use are read from the database. */
  values?: string[];
  where: (value: string) => object;
};

type Dataset = {
  kind: ReportKind;
  label: string;
  description: string;
  searchHint: string;
  model: 'ride' | 'payment' | 'driverProfile' | 'user';
  fields: Field[];
  filters: Filter[];
  search: (q: string, driverIds: string[]) => object[];
  /** Needs the ids of drivers whose name matches the search. */
  searchesDrivers?: boolean;
  select: object;
};

export type ReportQuery = Record<string, unknown>;

type Table = {
  count(args: object): Promise<number>;
  findMany(args: object): Promise<Array<{ id: string }>>;
  groupBy(args: object): Promise<Array<Record<string, unknown>>>;
};

const column = (name: string) => (dir: Dir) => ({ [name]: dir });
const nullable = (name: string) => (dir: Dir) => ({
  [name]: { sort: dir, nulls: 'last' },
});
const has = (q: string) => ({ contains: q, mode: 'insensitive' as const });
/** "(416) 555-1234" finds +14165551234. */
const phone = (q: string) => ({
  contains: /^[+\d\s().-]{4,}$/.test(q) ? q.replace(/[^\d]/g, '') || q : q,
});
const rideId = (q: string) => has(q.replace(/^CG-RIDE-/i, ''));
const yesNo = (key: string, label: string, where: (on: boolean) => object) => ({
  key,
  label,
  values: ['true', 'false'],
  where: (v: string) => where(v === 'true'),
});

const passengerSelect = {
  select: { fullName: true, user: { select: { email: true } } },
} as const;

const rideSelect = {
  id: true,
  status: true,
  serviceType: true,
  fromLabel: true,
  toLabel: true,
  pickupAt: true,
  currency: true,
  adults: true,
  isRoundTrip: true,
  promoCode: true,
  createdAt: true,
  assignedDriverId: true,
  priceSnapshot: true,
  passenger: passengerSelect,
  financial: true,
} satisfies Prisma.RideSelect;

const paymentSelect = {
  id: true,
  rideId: true,
  amount: true,
  currency: true,
  status: true,
  provider: true,
  paymentMode: true,
  paymentMethod: true,
  providerRef: true,
  createdAt: true,
  ride: { select: { assignedDriverId: true, passenger: passengerSelect } },
} satisfies Prisma.PaymentSelect;

const driverSelect = {
  id: true,
  userId: true,
  fullName: true,
  approvalStatus: true,
  isActivated: true,
  drivingEnabled: true,
  city: true,
  province: true,
  stripeAccountStatus: true,
  createdAt: true,
  user: { select: { email: true, phoneE164: true, isSuspended: true } },
} satisfies Prisma.DriverProfileSelect;

const userSelect = {
  id: true,
  email: true,
  phoneE164: true,
  phoneVerifiedAt: true,
  role: true,
  isSuspended: true,
  adminName: true,
  createdAt: true,
  passengerProfile: { select: { fullName: true } },
  driverProfile: { select: { fullName: true } },
} satisfies Prisma.UserSelect;

type RideRow = Prisma.RideGetPayload<{ select: typeof rideSelect }>;
type PaymentRow = Prisma.PaymentGetPayload<{ select: typeof paymentSelect }>;
type DriverRow = Prisma.DriverProfileGetPayload<{
  select: typeof driverSelect;
}>;
type UserRow = Prisma.UserGetPayload<{ select: typeof userSelect }>;

const CREATED: Field = {
  key: 'createdAt',
  label: 'Created At',
  type: 'date',
  sort: column('createdAt'),
};

const DATASETS: Dataset[] = [
  {
    kind: 'rides',
    label: 'Ride Reports',
    description: 'Booked, active, completed, and cancelled rides',
    searchHint: 'Ride code, place, promo, passenger or driver',
    model: 'ride',
    select: rideSelect,
    fields: [
      { key: 'publicCode', label: 'Ride Code' },
      CREATED,
      { key: 'status', label: 'Status', type: 'code', sort: column('status') },
      {
        key: 'serviceType',
        label: 'Service Type',
        type: 'code',
        sort: column('serviceType'),
      },
      {
        key: 'passenger',
        label: 'Passenger',
        sort: (dir) => ({ passenger: { fullName: dir } }),
      },
      { key: 'driver', label: 'Driver' },
      { key: 'from', label: 'Pickup Location', sort: column('fromLabel') },
      { key: 'to', label: 'Drop-off Location', sort: nullable('toLabel') },
      {
        key: 'pickupAt',
        label: 'Pickup Time',
        type: 'date',
        sort: column('pickupAt'),
      },
      { key: 'fare', label: 'Ride Fare', type: 'money' },
      { key: 'passengerTotal', label: 'Passenger Total', type: 'money' },
      { key: 'currency', label: 'Currency', hidden: true },
      {
        key: 'adults',
        label: 'Adults',
        type: 'number',
        sort: column('adults'),
        hidden: true,
      },
      {
        key: 'isRoundTrip',
        label: 'Round Trip',
        type: 'boolean',
        sort: column('isRoundTrip'),
      },
      { key: 'promoCode', label: 'Promo Code', sort: nullable('promoCode') },
      { key: 'id', label: 'Ride ID', hidden: true },
    ],
    filters: [
      {
        key: 'status',
        label: 'Status',
        values: Object.values(RideStatus),
        where: (status) => ({ status }),
      },
      {
        key: 'serviceType',
        label: 'Service Type',
        where: (serviceType) => ({ serviceType }),
      },
    ],
    searchesDrivers: true,
    search: (q, driverIds) => [
      { id: rideId(q) },
      { fromLabel: has(q) },
      { toLabel: has(q) },
      { promoCode: has(q) },
      { passenger: { fullName: has(q) } },
      { passenger: { user: { email: has(q) } } },
      { assignedDriverId: { in: driverIds } },
    ],
  },
  {
    kind: 'finance',
    label: 'Financial Reports',
    description: 'Payments, fares, and payment gateway records',
    searchHint: 'Ride code, payment ref, passenger or driver',
    model: 'payment',
    select: paymentSelect,
    fields: [
      { key: 'rideCode', label: 'Ride Code' },
      CREATED,
      { key: 'passenger', label: 'Passenger' },
      { key: 'driver', label: 'Driver' },
      {
        key: 'amount',
        label: 'Amount',
        type: 'money',
        sort: column('amount'),
      },
      { key: 'currency', label: 'Currency', hidden: true },
      { key: 'status', label: 'Status', type: 'code', sort: column('status') },
      {
        key: 'provider',
        label: 'Provider',
        type: 'code',
        sort: column('provider'),
      },
      {
        key: 'paymentMode',
        label: 'Payment Mode',
        type: 'code',
        sort: column('paymentMode'),
      },
      {
        key: 'paymentMethod',
        label: 'Payment Method',
        type: 'code',
        sort: nullable('paymentMethod'),
      },
      { key: 'providerRef', label: 'Provider Ref' },
      { key: 'id', label: 'Payment ID', hidden: true },
      { key: 'rideId', label: 'Ride ID', hidden: true },
    ],
    filters: [
      { key: 'status', label: 'Status', where: (status) => ({ status }) },
      {
        key: 'provider',
        label: 'Provider',
        where: (provider) => ({ provider }),
      },
    ],
    searchesDrivers: true,
    search: (q, driverIds) => [
      { id: has(q) },
      { rideId: rideId(q) },
      { providerRef: has(q) },
      { ride: { passenger: { fullName: has(q) } } },
      { ride: { passenger: { user: { email: has(q) } } } },
      { ride: { assignedDriverId: { in: driverIds } } },
    ],
  },
  {
    kind: 'drivers',
    label: 'Driver Reports',
    description: 'Driver profiles, KYC status, activation, and Stripe status',
    searchHint: 'Name, email, phone or city',
    model: 'driverProfile',
    select: driverSelect,
    fields: [
      { key: 'fullName', label: 'Full Name', sort: column('fullName') },
      CREATED,
      {
        key: 'email',
        label: 'Email',
        sort: (dir) => ({ user: nullable('email')(dir) }),
      },
      { key: 'phone', label: 'Phone' },
      {
        key: 'approvalStatus',
        label: 'KYC Status',
        type: 'code',
        sort: column('approvalStatus'),
      },
      {
        key: 'isActivated',
        label: 'Activated',
        type: 'boolean',
        sort: column('isActivated'),
      },
      {
        key: 'drivingEnabled',
        label: 'Driving Enabled',
        type: 'boolean',
        sort: column('drivingEnabled'),
      },
      {
        key: 'suspended',
        label: 'Suspended',
        type: 'boolean',
        sort: (dir) => ({ user: { isSuspended: dir } }),
      },
      { key: 'city', label: 'City', sort: column('city') },
      { key: 'province', label: 'Province', sort: column('province') },
      {
        key: 'stripeAccountStatus',
        label: 'Stripe Status',
        type: 'code',
        sort: nullable('stripeAccountStatus'),
      },
      { key: 'id', label: 'Driver Profile ID', hidden: true },
      { key: 'userId', label: 'User ID', hidden: true },
    ],
    filters: [
      {
        key: 'approvalStatus',
        label: 'KYC Status',
        values: Object.values(DriverApprovalStatus),
        where: (approvalStatus) => ({ approvalStatus }),
      },
      yesNo('isActivated', 'Activated', (isActivated) => ({ isActivated })),
      yesNo('suspended', 'Suspended', (isSuspended) => ({
        user: { isSuspended },
      })),
    ],
    search: (q) => [
      { id: q },
      { userId: q },
      { fullName: has(q) },
      { city: has(q) },
      { user: { email: has(q) } },
      { user: { phoneE164: phone(q) } },
    ],
  },
  {
    kind: 'users',
    label: 'User Reports',
    description:
      'Registered user accounts, roles, verification, and suspension status',
    searchHint: 'Name, email or phone',
    model: 'user',
    select: userSelect,
    fields: [
      { key: 'name', label: 'Full Name' },
      CREATED,
      { key: 'email', label: 'Email', sort: nullable('email') },
      { key: 'phone', label: 'Phone' },
      { key: 'phoneVerified', label: 'Phone Verified', type: 'boolean' },
      { key: 'role', label: 'Role', type: 'code', sort: column('role') },
      {
        key: 'suspended',
        label: 'Suspended',
        type: 'boolean',
        sort: column('isSuspended'),
      },
      { key: 'id', label: 'User ID', hidden: true },
    ],
    filters: [
      {
        key: 'role',
        label: 'Role',
        values: Object.values(UserRole),
        where: (role) => ({ role }),
      },
      yesNo('phoneVerified', 'Phone Verified', (on) => ({
        phoneVerifiedAt: on ? { not: null } : null,
      })),
      yesNo('suspended', 'Suspended', (isSuspended) => ({ isSuspended })),
    ],
    search: (q) => [
      { id: q },
      { email: has(q) },
      { phoneE164: phone(q) },
      { adminName: has(q) },
      { passengerProfile: { fullName: has(q) } },
      { driverProfile: { fullName: has(q) } },
    ],
  },
];

const ACRONYMS = new Set(['kyc', 'sms', 'vip', 'id']);

/** PENDING_KYC -> "Pending KYC", requires_payment -> "Requires Payment". */
export function codeLabel(code: string): string {
  return code
    .split('_')
    .map((w) => {
      const lower = w.toLowerCase();
      return ACRONYMS.has(lower)
        ? lower.toUpperCase()
        : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function filterLabel(value: string) {
  if (value === 'true') return 'Yes';
  if (value === 'false') return 'No';
  return codeLabel(value);
}

function str(query: ReportQuery, key: string): string {
  const v = query[key];
  return typeof v === 'string' ? v.trim() : '';
}

/** Midnight in the report time zone, `addDays` after the given YYYY-MM-DD. */
function zonedDay(raw: string, name: string, addDays = 0): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const day = m && new Date(`${raw}T00:00:00Z`);
  if (
    !day ||
    Number.isNaN(day.getTime()) ||
    !day.toISOString().startsWith(raw)
  ) {
    throw new BadRequestException(`Invalid ${name} date`);
  }
  day.setUTCDate(day.getUTCDate() + addDays);
  return fromZoned(
    day.getUTCFullYear(),
    day.getUTCMonth() + 1,
    day.getUTCDate(),
    0,
    0,
    REPORT_TIME_ZONE,
  );
}

/** 2026-12-28 14:05, which spreadsheets read as a date. */
function csvDate(d: Date): string {
  const p = zonedParts(d, REPORT_TIME_ZONE);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${p.y}-${two(p.m)}-${two(p.d)} ${two(p.h)}:${two(p.min)}`;
}

function csvCell(value: Cell): string {
  let text: string;
  if (value == null) text = '';
  else if (value instanceof Date) text = csvDate(value);
  else if (typeof value === 'boolean') text = value ? 'Yes' : 'No';
  else text = String(value);
  // People choose their own names: never let a spreadsheet run one as a formula.
  if (/^[=+\-@\t\r]/.test(text) && !/^[+-]?\d+(\.\d+)?$/.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

const csvLine = (cells: Cell[]) => `${cells.map(csvCell).join(',')}\r\n`;

@Injectable()
export class ReportsService {
  /** Test accounts and test rides stay out of reports. */
  private readonly db: PrismaService;

  constructor(prisma: PrismaService) {
    this.db = realOnly(prisma);
  }

  /** What each report can show, search and filter by. */
  async schema() {
    return {
      timeZone: REPORT_TIME_ZONE,
      datasets: await Promise.all(
        DATASETS.map(async (d) => ({
          kind: d.kind,
          label: d.label,
          description: d.description,
          searchHint: d.searchHint,
          fields: d.fields.map((f) => ({
            key: f.key,
            label: f.label,
            type: f.type ?? 'text',
            hidden: Boolean(f.hidden),
            sortable: Boolean(f.sort),
          })),
          filters: await Promise.all(
            d.filters.map(async (f) => ({
              key: f.key,
              label: f.label,
              options: (f.values ?? (await this.valuesInUse(d, f.key))).map(
                (value) => ({ value, label: filterLabel(value) }),
              ),
            })),
          ),
        })),
      ),
    };
  }

  /** One page of a report. */
  async page(kind: string, query: ReportQuery) {
    const dataset = this.dataset(kind);
    const where = await this.where(dataset, query);
    const orderBy = this.orderBy(dataset, query);
    const size = Number(str(query, 'pageSize')) || 25;
    const pageSize = Math.min(Math.max(1, Math.floor(size)), MAX_PAGE_SIZE);
    const table = this.table(dataset);

    const total = await table.count({ where });
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const wanted = Math.floor(Number(str(query, 'page'))) || 1;
    const page = Math.min(Math.max(1, wanted), totalPages);
    const found = await table.findMany({
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: dataset.select,
    });
    return {
      rows: await this.toRows(dataset, found),
      total,
      page,
      pageSize,
      totalPages,
    };
  }

  /**
   * Every row that matches, as CSV text in pieces. The matching ids are read
   * once up front, so rows added meanwhile cannot shift or repeat others.
   */
  async csv(
    kind: string,
    query: ReportQuery,
  ): Promise<AsyncGenerator<string, void>> {
    const dataset = this.dataset(kind);
    const fields = this.fields(dataset, query);
    const table = this.table(dataset);
    const matches = await table.findMany({
      where: await this.where(dataset, query),
      orderBy: this.orderBy(dataset, query),
      select: { id: true },
    });
    return this.csvPieces(
      dataset,
      fields,
      matches.map((m) => m.id),
    );
  }

  private async *csvPieces(dataset: Dataset, fields: Field[], ids: string[]) {
    // The byte order mark makes Excel read accents (Montréal) correctly.
    yield `\uFEFF${csvLine(
      fields.map((f) => (f.type === 'date' ? `${f.label} (Toronto)` : f.label)),
    )}`;
    const table = this.table(dataset);
    for (let i = 0; i < ids.length; i += EXPORT_BATCH) {
      const batch = ids.slice(i, i + EXPORT_BATCH);
      const found = await table.findMany({
        where: { id: { in: batch } },
        select: dataset.select,
      });
      const position = new Map(batch.map((id, n) => [id, n]));
      found.sort((a, b) => position.get(a.id)! - position.get(b.id)!);
      const rows = await this.toRows(dataset, found);
      yield rows.map((r) => csvLine(fields.map((f) => r[f.key]))).join('');
    }
  }

  private dataset(kind: string): Dataset {
    const dataset = DATASETS.find((d) => d.kind === kind);
    if (!dataset) {
      throw new BadRequestException(`Unsupported report kind: ${kind}`);
    }
    return dataset;
  }

  private table(dataset: Dataset): Table {
    return this.db[dataset.model] as unknown as Table;
  }

  private fields(dataset: Dataset, query: ReportQuery): Field[] {
    if (query.fields === undefined) return dataset.fields;
    const keys = new Set(
      str(query, 'fields')
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
    );
    if (!keys.size) {
      throw new BadRequestException('Select at least one field to export');
    }
    return [...keys].map((key) => {
      const field = dataset.fields.find((f) => f.key === key);
      if (!field) throw new BadRequestException(`Unknown report field: ${key}`);
      return field;
    });
  }

  private orderBy(dataset: Dataset, query: ReportQuery): object[] {
    const key = str(query, 'sort') || 'createdAt';
    const sort = dataset.fields.find((f) => f.key === key)?.sort;
    if (!sort) throw new BadRequestException(`Cannot sort by ${key}`);
    // The id settles ties, so no row appears on two pages.
    return [sort(str(query, 'dir') === 'asc' ? 'asc' : 'desc'), { id: 'desc' }];
  }

  private async where(dataset: Dataset, query: ReportQuery): Promise<object> {
    const and: object[] = [];
    const from = str(query, 'from');
    const to = str(query, 'to');
    if (from && to && from > to) {
      throw new BadRequestException(
        '"from" date must be before or equal to "to" date',
      );
    }
    if (from) and.push({ createdAt: { gte: zonedDay(from, 'from') } });
    if (to) and.push({ createdAt: { lt: zonedDay(to, 'to', 1) } });
    for (const filter of dataset.filters) {
      const value = str(query, filter.key);
      if (!value) continue;
      if (filter.values && !filter.values.includes(value)) {
        throw new BadRequestException(`Unknown ${filter.label}: ${value}`);
      }
      and.push(filter.where(value));
    }
    const q = str(query, 'q').slice(0, 100);
    if (q) {
      const driverIds = dataset.searchesDrivers
        ? (
            await this.db.driverProfile.findMany({
              where: {
                OR: [{ fullName: has(q) }, { user: { email: has(q) } }],
              },
              select: { id: true },
            })
          ).map((d) => d.id)
        : [];
      and.push({ OR: dataset.search(q, driverIds) });
    }
    return { AND: and };
  }

  private async valuesInUse(dataset: Dataset, key: string): Promise<string[]> {
    const groups = await this.table(dataset).groupBy({ by: [key] });
    return groups
      .map((g) => g[key])
      .filter((v): v is string => typeof v === 'string' && v !== '')
      .sort();
  }

  private async driverNames(ids: Array<string | null>) {
    const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (!wanted.length) return new Map<string, string>();
    const drivers = await this.db.driverProfile.findMany({
      where: { id: { in: wanted } },
      select: { id: true, fullName: true, user: { select: { email: true } } },
    });
    return new Map(
      drivers.map((d) => [d.id, d.fullName || d.user?.email || '']),
    );
  }

  private async toRows(dataset: Dataset, found: object[]): Promise<Row[]> {
    const rows = await this.rawRows(dataset.kind, found);
    const codes = dataset.fields.filter((f) => f.type === 'code');
    for (const row of rows) {
      for (const f of codes) {
        const v = row[f.key];
        if (typeof v === 'string') row[f.key] = codeLabel(v);
      }
    }
    return rows;
  }

  private async rawRows(kind: ReportKind, found: object[]): Promise<Row[]> {
    if (kind === 'rides') {
      const rides = found as RideRow[];
      const names = await this.driverNames(
        rides.map((r) => r.assignedDriverId),
      );
      return rides.map((r) => {
        // No amounts until the passenger has chosen an offer.
        const money = resolveRideEconomics(r);
        return {
          id: r.id,
          publicCode: ridePublicCode(r.id),
          createdAt: r.createdAt,
          status: r.status,
          serviceType: r.serviceType,
          passenger: r.passenger.fullName || r.passenger.user?.email || '',
          driver: names.get(r.assignedDriverId ?? '') ?? '',
          from: r.fromLabel,
          to: r.toLabel,
          pickupAt: r.pickupAt,
          fare: money.grossFare || null,
          passengerTotal: money.passengerTotal || null,
          currency: r.currency,
          adults: r.adults,
          isRoundTrip: r.isRoundTrip,
          promoCode: r.promoCode,
        };
      });
    }
    if (kind === 'finance') {
      const payments = found as PaymentRow[];
      const names = await this.driverNames(
        payments.map((p) => p.ride.assignedDriverId),
      );
      return payments.map((p) => ({
        id: p.id,
        rideId: p.rideId,
        rideCode: ridePublicCode(p.rideId),
        createdAt: p.createdAt,
        passenger:
          p.ride.passenger.fullName || p.ride.passenger.user?.email || '',
        driver: names.get(p.ride.assignedDriverId ?? '') ?? '',
        amount: asNum(p.amount),
        currency: p.currency,
        status: p.status,
        provider: p.provider,
        paymentMode: p.paymentMode,
        paymentMethod: p.paymentMethod,
        providerRef: p.providerRef,
      }));
    }
    if (kind === 'drivers') {
      return (found as DriverRow[]).map((d) => ({
        id: d.id,
        userId: d.userId,
        fullName: d.fullName,
        createdAt: d.createdAt,
        email: d.user.email,
        phone: d.user.phoneE164,
        approvalStatus: d.approvalStatus,
        isActivated: d.isActivated,
        drivingEnabled: d.drivingEnabled,
        suspended: d.user.isSuspended,
        city: d.city,
        province: d.province,
        stripeAccountStatus: d.stripeAccountStatus,
      }));
    }
    return (found as UserRow[]).map((u) => ({
      id: u.id,
      name:
        u.driverProfile?.fullName ||
        u.passengerProfile?.fullName ||
        u.adminName ||
        '',
      createdAt: u.createdAt,
      email: u.email,
      phone: u.phoneE164,
      phoneVerified: Boolean(u.phoneVerifiedAt),
      role: u.role,
      suspended: u.isSuspended,
    }));
  }
}
