import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OFFERED_SERVICE_TYPES } from './offered-services';

export type WaitingMinutes = {
  flightMin: number;
  airportMin: number;
  stationMin: number;
  urgentMin: number;
  otherMin: number;
};

export const DEFAULT_WAITING_MINUTES: WaitingMinutes = {
  flightMin: 60,
  airportMin: 60,
  stationMin: 30,
  urgentMin: 5,
  otherMin: 15,
};

/** Free waiting time per service, as set in the admin portal. */
@Injectable()
export class WaitingTimeService {
  constructor(private readonly prisma: PrismaService) {}

  async forService(serviceType: string): Promise<WaitingMinutes> {
    const row = await this.prisma.waitingTimeRule.findUnique({
      where: { serviceType },
    });
    return row ? pick(row) : DEFAULT_WAITING_MINUTES;
  }

  async list(): Promise<Array<{ serviceType: string } & WaitingMinutes>> {
    const rows = await this.prisma.waitingTimeRule.findMany();
    return OFFERED_SERVICE_TYPES.map((serviceType) => ({
      serviceType,
      ...pick(
        rows.find((r) => r.serviceType === serviceType) ??
          DEFAULT_WAITING_MINUTES,
      ),
    }));
  }

  /** Applies to new requests; each ride keeps the minutes it was created with. */
  async save(
    adminId: string,
    serviceType: string,
    minutes: WaitingMinutes,
    ip?: string,
  ) {
    const data = pick(minutes);
    const before = await this.forService(serviceType);
    await this.prisma.waitingTimeRule.upsert({
      where: { serviceType },
      create: { serviceType, ...data },
      update: data,
    });
    await this.prisma.auditLog.create({
      data: {
        actorId: adminId,
        action: 'WAITING_TIME_CHANGE',
        resource: 'WaitingTimeRule',
        resourceId: serviceType,
        ip,
        before,
        after: data,
      },
    });
    return { serviceType, ...data };
  }
}

function pick(m: WaitingMinutes): WaitingMinutes {
  return {
    flightMin: m.flightMin,
    airportMin: m.airportMin,
    stationMin: m.stationMin,
    urgentMin: m.urgentMin,
    otherMin: m.otherMin,
  };
}
