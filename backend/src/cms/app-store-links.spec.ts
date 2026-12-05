jest.mock('@nestjs/passport', () => ({
  AuthGuard: () => class MockAuthGuard {},
}));

import { APP_STORE_LINKS } from './app-store-links';
import { CmsPublicController } from './cms.controller';
import type { CmsService } from './cms.service';

describe('CMS Public App Store Links', () => {
  const controller = new CmsPublicController({} as CmsService);

  it('returns official Play Store and App Store placeholders for passenger and driver apps', () => {
    const result = controller.appLinks();
    expect(result).toEqual(APP_STORE_LINKS);
    expect(result.passenger.playStore).toBe(
      'https://play.google.com/store/apps/details?id=com.canride.passenger',
    );
    expect(result.driver.playStore).toBe(
      'https://play.google.com/store/apps/details?id=com.canride.driver',
    );
    expect(result.passenger).toHaveProperty('appStore');
    expect(result.driver).toHaveProperty('appStore');
  });
});
