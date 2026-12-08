import { CMS_SEEDS } from './cms.defaults';
import { CmsService } from './cms.service';
import type { PrismaService } from '../prisma/prisma.service';

describe('CmsService.onModuleInit', () => {
  function makePrismaMock(existingBySlug: Record<string, Record<string, unknown> | null>) {
    return {
      cmsPage: {
        findUnique: jest.fn(({ where }: { where: { slug: string } }) =>
          Promise.resolve(existingBySlug[where.slug] ?? null),
        ),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
    };
  }

  it('replaces legacy admin stub rows containing "editable by Content Managers in Admin"', async () => {
    const legacyPrivacyRow = {
      slug: 'privacy',
      title: 'Privacy Policy',
      bodyMd:
        '### Retention\n\nWe keep ride and payment records.\n\n### Contact\n\nPrivacy questions: support@can-go.ca. This page is editable by Content Managers in Admin.',
      kind: 'legal',
      category: null,
      sortOrder: 20,
      published: true,
    };
    const prisma = makePrismaMock({ privacy: legacyPrivacyRow });
    const service = new CmsService(prisma as unknown as PrismaService);

    await service.onModuleInit();

    const privacySeed = CMS_SEEDS.find((s) => s.slug === 'privacy')!;
    expect(prisma.cmsPage.update).toHaveBeenCalledWith({
      where: { slug: 'privacy' },
      data: expect.objectContaining({
        title: privacySeed.title,
        bodyMd: privacySeed.bodyMd,
        published: true,
      }),
    });
  });

  it('replaces legacy rows that still reference @can-go.ca', async () => {
    const oldDomainTermsRow = {
      slug: 'terms',
      title: 'Service Agreement',
      bodyMd: `${'A'.repeat(120)}\n\nContact CAN-RIDE Support at support@can-go.ca for help.`,
      kind: 'legal',
      category: null,
      sortOrder: 10,
      published: true,
    };
    const prisma = makePrismaMock({ terms: oldDomainTermsRow });
    const service = new CmsService(prisma as unknown as PrismaService);

    await service.onModuleInit();

    const termsSeed = CMS_SEEDS.find((s) => s.slug === 'terms')!;
    expect(prisma.cmsPage.update).toHaveBeenCalledWith({
      where: { slug: 'terms' },
      data: expect.objectContaining({
        title: termsSeed.title,
        bodyMd: termsSeed.bodyMd,
        published: true,
      }),
    });
  });

  it('preserves customized rows using @can-rides.ca with no legacy markers', async () => {
    const customizedPrivacyRow = {
      slug: 'privacy',
      title: 'Custom Privacy Policy',
      bodyMd: `${'B'.repeat(120)}\n\nContact support@can-rides.ca for privacy questions across Canada.`,
      kind: 'legal',
      category: null,
      sortOrder: 20,
      published: true,
    };
    const prisma = makePrismaMock({ privacy: customizedPrivacyRow });
    const service = new CmsService(prisma as unknown as PrismaService);

    await service.onModuleInit();

    const privacyUpdateCall = prisma.cmsPage.update.mock.calls.find(
      ([arg]) => arg.where.slug === 'privacy',
    );
    expect(privacyUpdateCall).toBeDefined();
    expect(privacyUpdateCall![0].data).not.toHaveProperty('bodyMd');
  });
});
