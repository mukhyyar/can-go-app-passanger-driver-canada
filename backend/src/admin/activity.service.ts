import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { serviceNames } from '../marketplace/offered-services';
import { driverName } from '../drivers/driver-roster';

export const ACTIVITY_TYPES = {
  accounts: 'Accounts',
  money: 'Money',
  pricing: 'Pricing',
  kyc: 'KYC',
  team: 'Team & access',
  settings: 'Settings & content',
} as const;
export type ActivityType = keyof typeof ACTIVITY_TYPES;

/**
 * The admin actions worth showing, as "<admin> <text>". {t} is who or what it
 * was done to. Anything not listed is still stored in AuditLog, only not shown.
 */
const ACTIONS: Record<string, [ActivityType, string]> = {
  USER_SUSPEND: ['accounts', 'suspended {t}'],
  USER_UNSUSPEND: ['accounts', 'reactivated {t}'],
  USER_CREATE: ['accounts', 'created the account of {t}'],
  USER_ARCHIVED: ['accounts', 'deleted the account of {t}'],
  USER_UNARCHIVED: ['accounts', 'restored the account of {t}'],
  USER_PASSWORD_RESET: ['accounts', 'reset the password of {t}'],
  WATCHLIST_ADD: ['accounts', 'added {t} to the watchlist'],
  WATCHLIST_REMOVE: ['accounts', 'removed {t} from the watchlist'],
  'vip.approve': ['accounts', 'made {t} a VIP'],
  'vip.revoke': ['accounts', 'removed VIP from {t}'],
  DRIVER_SUSPENDED: ['accounts', 'suspended driver {t}'],
  DRIVER_UNSUSPENDED: ['accounts', 'reactivated driver {t}'],
  'driver.issue_warning': ['accounts', 'gave driver {t} a warning'],
  'driver.terminate': ['accounts', 'permanently terminated driver {t}'],
  'driver_cancellation.justification_override': [
    'accounts',
    'changed the decision on a cancellation by driver {t}',
  ],
  VEHICLE_STATUS_CHANGED: ['accounts', 'changed the vehicle status of {t}'],
  CASE_WARNING: ['accounts', 'gave a warning in {t}'],
  CASE_SUSPENSION: ['accounts', 'suspended the driver in {t}'],
  CASE_REINSTATEMENT: ['accounts', 'reinstated the driver in {t}'],
  CASE_DEACTIVATION: ['accounts', 'deactivated the driver in {t}'],

  PAYMENT_REFUND: ['money', 'refunded {t}'],
  PAYMENT_REFUND_FAIL: ['money', 'tried to refund {t}, but it failed'],
  WALLET_ADJUSTMENT: ['money', 'adjusted the wallet of {t}'],
  WALLET_HOLD_RELEASED: ['money', 'released held earnings of {t}'],
  PAYOUT_DETAILS_APPROVED: ['money', 'approved the payout details of {t}'],
  PAYOUT_DETAILS_REJECTED: ['money', 'rejected the payout details of {t}'],
  FINANCE_WALLETS_RECONCILED: ['money', 'synced the driver wallets'],

  PRICING_CHANGE: ['pricing', 'changed {t}'],
  'promo.create': ['pricing', 'added {t}'],
  PROMO_CHANGE: ['pricing', 'changed {t}'],
  PROMO_DELETE: ['pricing', 'deleted {t}'],
  VEHICLE_CATEGORY_UPSERT: ['pricing', 'changed {t}'],
  VEHICLE_CATEGORY_DELETE: ['pricing', 'deleted {t}'],
  WAITING_TIME_CHANGE: ['pricing', 'changed {t}'],
  CANCELLATION_POLICY_OWN: ['pricing', 'created {t}'],
  CANCELLATION_POLICY_SHARED: ['pricing', 'removed {t}'],

  'admin.kyc.approve': ['kyc', 'approved the KYC of {t}'],
  'admin.driver.reject_kyc': ['kyc', 'rejected the KYC of {t}'],
  'admin.kyc.request_changes': ['kyc', 'asked {t} for KYC changes'],
  'admin.driver.activate': ['kyc', 'activated driver {t}'],
  DRIVER_ACTIVATED_WITH_OVERRIDE: [
    'kyc',
    'activated driver {t} with an override',
  ],
  'admin.driver.deactivate': ['kyc', 'deactivated driver {t}'],
  KYC_OVERRIDE_USED: ['kyc', 'used a KYC override for {t}'],
  KYC_REOPENED: ['kyc', 'reopened the KYC of {t}'],
  KYC_RESET: ['kyc', 'reset the KYC of {t}'],
  KYC_APPLICANT_CHANGED: ['kyc', 'edited the KYC details of {t}'],
  KYC_DOCUMENT_SOFT_DELETED: ['kyc', 'deleted a KYC document of {t}'],

  TEAM_MEMBER_ADDED: ['team', 'added {t} to the team'],
  TEAM_ROLE_CHANGED: ['team', 'changed the role of {t}'],
  TEAM_MEMBER_DEACTIVATED: ['team', 'deactivated team member {t}'],
  TEAM_MEMBER_REACTIVATED: ['team', 'reactivated team member {t}'],
  TEAM_PASSWORD_RESET: ['team', 'reset the password of team member {t}'],
  TEAM_2FA_RESET: ['team', 'reset two-step sign-in for {t}'],
  TEAM_SIGNED_OUT: ['team', 'signed {t} out everywhere'],
  ROLE_PERMISSIONS_CHANGED: ['team', 'changed the permissions of {t}'],
  'auth.admin_password_change': ['team', 'changed their own password'],
  'auth.admin_2fa_enable': ['team', 'turned on their two-step sign-in'],
  'auth.admin_2fa_disable': ['team', 'turned off their two-step sign-in'],
  TEMP_ACCESS_CREATED: ['team', 'created temporary access to {t}'],
  TEMP_ACCESS_LOGIN: ['team', 'signed in as {t}'],
  TEMP_ACCESS_WRITE: ['team', 'made a change while signed in as {t}'],
  TEMP_ACCESS_REVOKED: ['team', 'ended temporary access to {t}'],
  USER_IMPERSONATE_REVOKE: ['team', 'ended a session as {t}'],

  FEATURE_FLAG: ['settings', 'changed {t}'],
  'cancellation_reason.update': ['settings', 'changed {t}'],
  'cms.upsert': ['settings', 'edited {t}'],
  'cms.delete': ['settings', 'deleted {t}'],
  'rating.moderate': ['settings', 'moderated a rating'],
};

export type ActivityQuery = {
  type?: string;
  adminId?: string;
  userId?: string;
  from?: string;
  to?: string;
  q?: string;
  page?: number;
};

const PAGE_SIZE = 25;
type Obj = Record<string, unknown>;
type Target = { label: string; href: string | null };
type Log = Prisma.AuditLogGetPayload<object>;

const obj = (v: unknown): Obj | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const day = (v?: string) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : undefined;
};

const SECRET = /password|secret|token|hash|otp|pin$/i;
/** Ids and bookkeeping that tell a reader nothing. */
const NOISE = /(^id|Ids?|createdAt|updatedAt|^reason|^before|^after)$/;

/** Nested values become "a.b" keys, so one changed price is one line. */
function flat(v: Obj, prefix = '', out: Obj = {}): Obj {
  for (const [k, x] of Object.entries(v)) {
    if (NOISE.test(k)) continue;
    const key = prefix + k;
    if (SECRET.test(k)) out[key] = 'Hidden';
    else if (obj(x)) flat(x as Obj, `${key}.`, out);
    else if (Array.isArray(x))
      out[key] = x
        .map((i) =>
          i && typeof i === 'object' ? JSON.stringify(i) : String(i),
        )
        .join(', ');
    else out[key] = x;
  }
  return out;
}

const blank = (v: unknown) => v === null || v === undefined || v === '';

/** What changed (old and new value) and the other facts stored with an action. */
export function activityDetails(log: {
  action?: string;
  before?: unknown;
  after?: unknown;
  meta?: unknown;
}) {
  const meta = { ...(obj(log.meta) ?? {}) };
  const before = obj(log.before) ?? obj(meta.before);
  const after = obj(log.after) ?? obj(meta.after);
  const changes: { field: string; from: unknown; to: unknown }[] = [];
  const facts: { field: string; value: unknown }[] = [];

  if (log.action === 'PAYMENT_REFUND') {
    // Payment on one side and refund on the other: not an old and a new value.
    return {
      changes,
      facts: [
        { field: 'refundAmount', value: after?.amount },
        { field: 'paymentAmount', value: before?.amount },
        { field: 'refundedEarlier', value: before?.refunded },
        { field: 'refundType', value: after?.type },
      ].filter((f) => !blank(f.value)),
    };
  }

  if (before && after) {
    const [b, a] = [flat(before), flat(after)];
    for (const field of new Set([...Object.keys(b), ...Object.keys(a)])) {
      if (blank(b[field]) && blank(a[field])) continue;
      // A key only one side has is extra information, not a change.
      if (!(field in b)) facts.push({ field, value: a[field] });
      else if (!(field in a)) facts.push({ field, value: b[field] });
      else if (b[field] !== a[field])
        changes.push({ field, from: b[field], to: a[field] });
    }
  }

  const pair = (from: string, to: string, field: string) => {
    if (!(from in meta) || !(to in meta)) return;
    if (meta[from] !== meta[to])
      changes.push({ field, from: meta[from], to: meta[to] });
    delete meta[from];
    delete meta[to];
  };
  for (const key of Object.keys(meta)) {
    if (!key.startsWith('previous')) continue;
    const name = key.slice(8);
    pair(key, `new${name}`, name.charAt(0).toLowerCase() + name.slice(1));
  }
  pair('from', 'to', 'role');
  pair('originalJustified', 'newJustified', 'justified');

  const rest = {
    ...flat(meta),
    ...(before && after ? {} : flat(before ?? after ?? {})),
  };
  for (const [field, value] of Object.entries(rest)) {
    if (!blank(value)) facts.push({ field, value });
  }
  return { changes, facts };
}

const PERSON = {
  id: true,
  role: true,
  email: true,
  phoneE164: true,
  adminName: true,
  passengerProfile: { select: { fullName: true } },
  driverProfile: { select: { fullName: true } },
} satisfies Prisma.UserSelect;
type Person = Prisma.UserGetPayload<{ select: typeof PERSON }>;

function personName(u: Person): string {
  return (
    u.adminName?.trim() ||
    u.driverProfile?.fullName?.trim() ||
    u.passengerProfile?.fullName?.trim() ||
    u.email ||
    u.phoneE164 ||
    'someone without a name'
  );
}

/** The Admin Activity page: important things admins did, in plain words. */
@Injectable()
export class ActivityService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ActivityQuery) {
    const page = Math.max(1, Math.floor(query.page || 1));
    const and: Prisma.AuditLogWhereInput[] = [
      {
        action: {
          in: Object.entries(ACTIONS)
            .filter(([, [type]]) => !query.type || type === query.type)
            .map(([action]) => action),
        },
      },
    ];
    if (query.adminId) and.push({ actorId: query.adminId });
    // Automatic entries only matter in the history of one person.
    if (query.userId) and.push({ OR: await this.about([query.userId]) });
    else and.push({ actorId: { not: null } });
    const [from, to] = [day(query.from), day(query.to)];
    if (from || to) and.push({ createdAt: { gte: from, lt: to } });
    const q = query.q?.trim();
    if (q) and.push({ OR: await this.matching(q) });

    const where = { AND: and };
    const [total, logs, adminIds, subject] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
      this.prisma.auditLog.findMany({
        where: {
          action: { in: Object.keys(ACTIONS) },
          actorId: { not: null },
        },
        distinct: ['actorId'],
        select: { actorId: true },
      }),
      query.userId
        ? this.prisma.user.findUnique({
            where: { id: query.userId },
            select: PERSON,
          })
        : null,
    ]);
    const admins = await this.prisma.user.findMany({
      where: { id: { in: adminIds.map((a) => a.actorId as string) } },
      select: PERSON,
    });
    const names = new Map(admins.map((a) => [a.id, personName(a)]));
    const targets = await this.targets(logs);

    return {
      items: logs.map((log) => {
        const [type, stored] = ACTIONS[log.action];
        // Price entries also cover adding (no old value) and deleting (no new one).
        const phrase =
          type === 'pricing' && !log.before && log.after
            ? stored.replace('changed', 'added')
            : type === 'pricing' && log.before && !log.after
              ? stored.replace('changed', 'deleted')
              : stored;
        const target = targets.get(log.id) ?? null;
        const meta = obj(log.meta) ?? {};
        return {
          id: log.id,
          at: log.createdAt,
          type,
          admin: log.actorId
            ? (names.get(log.actorId) ?? 'Unknown admin')
            : 'System',
          text: phrase.replace('{t}', () => target?.label ?? 'a deleted record'),
          target: phrase.includes('{t}') ? target : null,
          reason: log.reason?.trim() || text(meta.reason) || null,
          ip: log.ip,
          code: log.action,
          recordId: log.resourceId,
          ...activityDetails(log),
        };
      }),
      total,
      page,
      pageSize: PAGE_SIZE,
      types: Object.entries(ACTIVITY_TYPES).map(([id, label]) => ({
        id,
        label,
      })),
      admins: admins
        .map((a) => ({ id: a.id, name: personName(a) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      user:
        query.userId && subject
          ? { id: subject.id, name: personName(subject) }
          : null,
    };
  }

  /** Entries done to these people, whichever of their records was touched. */
  private async about(userIds: string[]): Promise<Prisma.AuditLogWhereInput[]> {
    const mine = { userId: { in: userIds } };
    const [drivers, passengers] = await Promise.all([
      this.prisma.driverProfile.findMany({
        where: mine,
        select: { id: true },
      }),
      this.prisma.passengerProfile.findMany({
        where: mine,
        select: { id: true },
      }),
    ]);
    const driverIds = drivers.map((d) => d.id);
    const passengerIds = passengers.map((p) => p.id);
    const payments = await this.prisma.payment.findMany({
      where: {
        refunds: { some: {} },
        ride: {
          OR: [
            { passengerId: { in: passengerIds } },
            { assignedDriverId: { in: driverIds } },
          ],
        },
      },
      select: { id: true },
    });
    return [
      {
        resourceId: {
          in: [
            ...userIds,
            ...driverIds,
            ...passengerIds,
            ...payments.map((p) => p.id),
          ],
        },
      },
      ...driverIds.map((id) => ({ meta: { path: ['driverId'], equals: id } })),
    ];
  }

  private async matching(q: string): Promise<Prisma.AuditLogWhereInput[]> {
    const like = { contains: q, mode: 'insensitive' as const };
    const people = await this.prisma.user.findMany({
      where: {
        OR: [
          { email: like },
          { phoneE164: { contains: q } },
          { adminName: like },
          { driverProfile: { fullName: like } },
          { passengerProfile: { fullName: like } },
        ],
      },
      select: { id: true },
      take: 25,
    });
    const ids = people.map((p) => p.id);
    return [
      { reason: like },
      { meta: { path: ['reason'], string_contains: q } },
      { resourceId: q },
      { actorId: { in: ids } },
      ...(ids.length ? await this.about(ids) : []),
    ];
  }

  /** Name and page of what each entry was about. */
  private async targets(logs: Log[]): Promise<Map<string, Target>> {
    const ids = (resource: string) => [
      ...new Set(
        logs
          .filter((l) => l.resource === resource && l.resourceId)
          .map((l) => l.resourceId as string),
      ),
    ];
    const driverOf = (l: Log) =>
      text(obj(l.meta)?.driverId) ||
      (l.resource === 'DriverProfile' ? l.resourceId : null);
    const [users, drivers, passengers, payments, cases, roles, flags, promos] =
      await Promise.all([
        this.prisma.user.findMany({
          where: { id: { in: ids('User') } },
          select: PERSON,
        }),
        this.prisma.driverProfile.findMany({
          where: {
            id: { in: logs.map(driverOf).filter((x): x is string => !!x) },
          },
          select: {
            id: true,
            userId: true,
            fullName: true,
            user: { select: PERSON },
          },
        }),
        this.prisma.passengerProfile.findMany({
          where: { id: { in: ids('PassengerProfile') } },
          select: { id: true, userId: true, user: { select: PERSON } },
        }),
        this.prisma.payment.findMany({
          where: { id: { in: ids('Payment') } },
          select: {
            id: true,
            ride: { select: { passenger: { select: { fullName: true } } } },
          },
        }),
        this.prisma.supportCase.findMany({
          where: { id: { in: ids('SupportCase') } },
          select: { id: true, title: true },
        }),
        this.prisma.adminRole.findMany({
          where: { id: { in: ids('AdminRole') } },
          select: { id: true, name: true },
        }),
        this.prisma.featureFlag.findMany({
          where: { id: { in: ids('FeatureFlag') } },
          select: { id: true, key: true },
        }),
        this.prisma.promoCode.findMany({
          where: { id: { in: ids('PromoCode') } },
          select: { id: true, code: true },
        }),
      ]);
    const found = new Map<string, Target>();
    for (const u of users) {
      const team = u.role === 'ADMIN' || u.role === 'SUPER_ADMIN';
      found.set(`User:${u.id}`, {
        label: personName(u),
        href: team ? '/admins' : `/users/${u.id}`,
      });
    }
    for (const p of passengers) {
      found.set(`PassengerProfile:${p.id}`, {
        label: personName(p.user),
        href: `/users/${p.userId}`,
      });
    }
    for (const p of payments) {
      found.set(`Payment:${p.id}`, {
        label: `${p.ride.passenger.fullName || 'a passenger'}'s payment`,
        href: `/payments/${p.id}`,
      });
    }
    for (const c of cases) {
      found.set(`SupportCase:${c.id}`, {
        label: `case “${c.title}”`,
        href: `/cases?case=${c.id}`,
      });
    }
    for (const r of roles) {
      found.set(`AdminRole:${r.id}`, {
        label: `the ${r.name} role`,
        href: '/roles',
      });
    }
    for (const f of flags) {
      found.set(`FeatureFlag:${f.id}`, {
        label: `the setting “${f.key}”`,
        href: '/flags',
      });
    }
    for (const p of promos) {
      found.set(`PromoCode:${p.id}`, {
        label: `promo code ${p.code}`,
        href: '/promos',
      });
    }
    const byDriver = new Map(drivers.map((d) => [d.id, d]));

    // Things that may be gone since: use the name stored with the entry.
    const stored = (l: Log): Target | null => {
      const [a, b, m] = [obj(l.after), obj(l.before), obj(l.meta)];
      const name = (k: string) => text(a?.[k]) || text(b?.[k]) || text(m?.[k]);
      switch (l.resource) {
        case 'FareRule': {
          const n = name('name') || name('serviceType') || name('vehicleClass');
          return {
            label: n ? `the fare rule “${n}”` : 'a fare rule',
            href: '/pricing',
          };
        }
        case 'PromoCode':
          return {
            label: name('code') ? `promo code ${name('code')}` : 'a promo code',
            href: '/promos',
          };
        case 'WaitingTimeRule':
          return {
            label: `the free waiting time for ${serviceNames([l.resourceId ?? ''])}`,
            href: '/pricing',
          };
        case 'CancellationPolicy':
          return {
            label: `the separate cancellation policy for ${serviceNames([l.resourceId ?? ''])}`,
            href: '/pricing',
          };
        case 'CatalogItem':
          return {
            label: `the vehicle category “${name('title') || name('slug')}”`,
            href: '/pricing',
          };
        case 'CmsPage':
          return {
            label: `the page “${name('title') || name('slug')}”`,
            href: '/cms',
          };
        case 'ProviderCancellationReason':
          return {
            label: `the cancellation reason “${name('code')}”`,
            href: null,
          };
        default:
          return null;
      }
    };

    const out = new Map<string, Target>();
    for (const l of logs) {
      const d = byDriver.get(driverOf(l) ?? '');
      const wallet = l.resource === 'DriverWalletEntry';
      const t =
        found.get(`${l.resource}:${l.resourceId}`) ??
        (d
          ? {
              label: driverName(d),
              href: wallet ? `/wallet/${d.id}` : `/users/${d.userId}`,
            }
          : stored(l));
      if (t) out.set(l.id, t);
    }
    return out;
  }
}
