import 'package:flutter_test/flutter_test.dart';
import 'package:gt_api/gt_api.dart';

void main() {
  group('AppStoreLinks models', () {
    test('parses JSON, normalizes blank URLs to null, and selects by platform', () {
      final links = AppStoreLinks.fromJson({
        'passenger': {
          'playStore':
              '  https://play.google.com/store/apps/details?id=com.canride.passenger  ',
          'appStore': '   ',
        },
        'driver': {
          'playStore':
              'https://play.google.com/store/apps/details?id=com.canride.driver',
          'appStore': 'https://apps.apple.com/app/id123456789',
        },
      });

      expect(
        links.passenger.urlForPlatform(isIos: false),
        'https://play.google.com/store/apps/details?id=com.canride.passenger',
      );
      expect(links.passenger.urlForPlatform(isIos: true), isNull);

      expect(
        links.driver.urlForPlatform(isIos: false),
        'https://play.google.com/store/apps/details?id=com.canride.driver',
      );
      expect(
        links.driver.urlForPlatform(isIos: true),
        'https://apps.apple.com/app/id123456789',
      );
    });

    test('defaults() includes Play Store URLs and null App Store URLs', () {
      final defaults = AppStoreLinks.defaults();
      expect(
        defaults.passenger.playStore,
        'https://play.google.com/store/apps/details?id=com.canride.passenger',
      );
      expect(defaults.passenger.appStore, isNull);
      expect(
        defaults.driver.playStore,
        'https://play.google.com/store/apps/details?id=com.canride.driver',
      );
      expect(defaults.driver.appStore, isNull);
    });
  });
}
