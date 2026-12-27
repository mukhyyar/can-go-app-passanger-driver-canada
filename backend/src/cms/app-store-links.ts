export interface PlatformStoreLinks {
  playStore: string | null;
  appStore: string | null;
}

export interface AppStoreLinksConfig {
  passenger: PlatformStoreLinks;
  driver: PlatformStoreLinks;
}

/**
 * Single source of truth for CAN-RIDE mobile store download URLs.
 * Update here (no `.env` required) when App Store listings go live or URLs change.
 */
export const APP_STORE_LINKS: AppStoreLinksConfig = {
  passenger: {
    playStore: 'https://play.google.com/store/apps/details?id=com.canride.passenger',
    appStore: null,
  },
  driver: {
    playStore: 'https://play.google.com/store/apps/details?id=com.canride.driver',
    appStore: 'https://apps.apple.com/us/app/can-ride-driver/id6826774293',
  },
};
