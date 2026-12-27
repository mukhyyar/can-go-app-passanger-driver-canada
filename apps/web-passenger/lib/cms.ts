import { api } from './api';

export type CmsPage = {
  id?: string;
  slug: string;
  title: string;
  bodyMd: string;
  kind?: string;
  category?: string | null;
  sortOrder?: number;
  published?: boolean;
  updatedAt?: string;
};

export async function fetchCmsPage(slug: string): Promise<CmsPage> {
  return api<CmsPage>(`/cms/pages/${slug}`);
}

export async function fetchCmsPages(kind?: string): Promise<CmsPage[]> {
  const q = kind ? `?kind=${encodeURIComponent(kind)}` : '';
  return api<CmsPage[]>(`/cms/pages${q}`);
}

export type PlatformStoreLinks = {
  playStore: string | null;
  appStore: string | null;
};

export type AppStoreLinks = {
  passenger: PlatformStoreLinks;
  driver: PlatformStoreLinks;
};

export const DEFAULT_APP_STORE_LINKS: AppStoreLinks = {
  passenger: {
    playStore: 'https://play.google.com/store/apps/details?id=com.canride.passenger',
    appStore: null,
  },
  driver: {
    playStore: 'https://play.google.com/store/apps/details?id=com.canride.driver',
    appStore: 'https://apps.apple.com/us/app/can-ride-driver/id6826774293',
  },
};

function cleanStoreUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizePlatformLinks(
  raw: Partial<PlatformStoreLinks> | undefined,
  fallback: PlatformStoreLinks,
): PlatformStoreLinks {
  if (!raw) return fallback;
  return {
    playStore:
      'playStore' in raw ? cleanStoreUrl(raw.playStore) : fallback.playStore,
    appStore:
      'appStore' in raw ? cleanStoreUrl(raw.appStore) : fallback.appStore,
  };
}

let cachedLinks: AppStoreLinks | null = null;
let inflightLinks: Promise<AppStoreLinks> | null = null;

export async function fetchAppStoreLinks(): Promise<AppStoreLinks> {
  if (cachedLinks) return cachedLinks;
  if (inflightLinks) return inflightLinks;
  inflightLinks = api<Partial<AppStoreLinks>>('/cms/app-links')
    .then((data) => {
      const normalized: AppStoreLinks = {
        passenger: normalizePlatformLinks(
          data?.passenger,
          DEFAULT_APP_STORE_LINKS.passenger,
        ),
        driver: normalizePlatformLinks(
          data?.driver,
          DEFAULT_APP_STORE_LINKS.driver,
        ),
      };
      cachedLinks = normalized;
      return normalized;
    })
    .catch(() => DEFAULT_APP_STORE_LINKS)
    .finally(() => {
      inflightLinks = null;
    });
  return inflightLinks;
}
