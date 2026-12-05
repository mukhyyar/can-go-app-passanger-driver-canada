import 'package:flutter_test/flutter_test.dart';
import 'package:gt_api/gt_api.dart';

void main() {
  group('Apple OAuth config & Android redirect URI', () {
    test('OAuthConfig parses apple.serviceId from backend config', () {
      final cfg = OAuthConfig.fromJson({
        'google': {
          'enabled': true,
          'clientId': 'google-id',
          'localMock': false,
        },
        'apple': {
          'enabled': true,
          'clientId': 'com.canride.passenger',
          'serviceId': 'com.canride.auth',
          'localMock': false,
        },
      });

      expect(cfg.apple.enabled, isTrue);
      expect(cfg.apple.clientId, 'com.canride.passenger');
      expect(cfg.apple.serviceId, 'com.canride.auth');
      expect(cfg.apple.localMock, isFalse);
    });

    test('appleAndroidRedirectUri strips trailing slash and targets expected app', () {
      final api = AuthApi(
        ApiClient(baseUrl: 'https://www.can-rides.ca/api/'),
      );

      expect(
        api.appleAndroidRedirectUri('passenger').toString(),
        'https://www.can-rides.ca/api/auth/oauth/apple/callback/passenger',
      );
      expect(
        api.appleAndroidRedirectUri('driver').toString(),
        'https://www.can-rides.ca/api/auth/oauth/apple/callback/driver',
      );
    });
  });
}
