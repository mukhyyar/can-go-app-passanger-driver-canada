import 'api_client.dart';

class PlatformStoreLinks {
  const PlatformStoreLinks({
    this.playStore,
    this.appStore,
  });

  final String? playStore;
  final String? appStore;

  static String? _cleanUrl(dynamic raw) {
    if (raw is! String) return null;
    final trimmed = raw.trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  factory PlatformStoreLinks.fromJson(Map<String, dynamic>? json) {
    if (json == null) return const PlatformStoreLinks();
    return PlatformStoreLinks(
      playStore: _cleanUrl(json['playStore']),
      appStore: _cleanUrl(json['appStore']),
    );
  }

  String? urlForPlatform({required bool isIos}) => isIos ? appStore : playStore;
}

class AppStoreLinks {
  const AppStoreLinks({
    required this.passenger,
    required this.driver,
  });

  final PlatformStoreLinks passenger;
  final PlatformStoreLinks driver;

  factory AppStoreLinks.fromJson(Map<String, dynamic> json) {
    return AppStoreLinks(
      passenger: PlatformStoreLinks.fromJson(
        json['passenger'] is Map
            ? Map<String, dynamic>.from(json['passenger'] as Map)
            : null,
      ),
      driver: PlatformStoreLinks.fromJson(
        json['driver'] is Map
            ? Map<String, dynamic>.from(json['driver'] as Map)
            : null,
      ),
    );
  }

  factory AppStoreLinks.defaults() => const AppStoreLinks(
        passenger: PlatformStoreLinks(
          playStore:
              'https://play.google.com/store/apps/details?id=com.canride.passenger',
        ),
        driver: PlatformStoreLinks(
          playStore:
              'https://play.google.com/store/apps/details?id=com.canride.driver',
        ),
      );
}

class CmsApi {
  CmsApi(this.client);
  final ApiClient client;

  Future<AppStoreLinks> appLinks() async {
    final data = await client.get('/cms/app-links', auth: false);
    return AppStoreLinks.fromJson(data);
  }

  Future<Map<String, dynamic>> page(String slug) {
    return client.get('/cms/pages/$slug', auth: false);
  }

  Future<List<Map<String, dynamic>>> pages({String? kind}) async {
    final q = (kind == null || kind.isEmpty) ? '' : '?kind=$kind';
    final data = await client.get('/cms/pages$q', auth: false);
    final list = data['_list'];
    if (list is List) {
      return list
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
    }
    return const [];
  }
}
