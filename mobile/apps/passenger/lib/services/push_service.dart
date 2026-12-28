import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:passenger/state/app_state.dart';

/// Top-level FCM background handler (must be a top-level or static function).
@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  await Firebase.initializeApp();
}

/// Push / deep-link helper.
///
/// Web: no FCM — optional query deep links only.
/// Mobile: Firebase Messaging token registration + notification open handling.
class PushService with WidgetsBindingObserver {
  PushService(
    this.app, {
    this.showAlert,
    this.openPath,
    this.currentPath,
  });

  final AppState app;

  /// Shows an alert with one button on top of the open screen.
  final void Function(String text, String action, VoidCallback onTap)?
      showAlert;

  /// Opens a page of the app.
  final void Function(String path)? openPath;

  /// Page on screen, so a chat that is open does not alert about itself.
  final String Function()? currentPath;
  bool _started = false;
  bool _listening = false;
  bool _tokenSyncedForSession = false;
  StreamSubscription<String>? _tokenRefreshSub;
  StreamSubscription<RemoteMessage>? _foregroundSub;
  StreamSubscription<RemoteMessage>? _openedSub;

  /// Start lifecycle observers and FCM wiring.
  Future<void> start() async {
    if (_started) return;
    _started = true;
    WidgetsBinding.instance.addObserver(this);
    _ensureAuthListener();

    if (kIsWeb || Firebase.apps.isEmpty) return;

    try {
      final messaging = FirebaseMessaging.instance;
      await messaging.requestPermission(
        alert: true,
        badge: true,
        sound: true,
      );

      // On iOS, allow heads-up banners, sound, and badge while the app is in the foreground
      await messaging.setForegroundNotificationPresentationOptions(
        alert: true,
        badge: true,
        sound: true,
      );

      _tokenRefreshSub = messaging.onTokenRefresh.listen((token) {
        unawaited(_registerToken(token));
      });

      _foregroundSub = FirebaseMessaging.onMessage.listen(handleForeground);
      _openedSub = FirebaseMessaging.onMessageOpenedApp.listen(_handleMessage);

      final initial = await messaging.getInitialMessage();
      if (initial != null) {
        _handleMessage(initial);
      }

      await syncToken();
    } catch (e) {
      debugPrint('PushService.start: $e');
    }
  }

  void _ensureAuthListener() {
    if (_listening) return;
    _listening = true;
    app.addListener(_onAppChanged);
  }

  void _onAppChanged() {
    if (!app.isAuthenticated) {
      _tokenSyncedForSession = false;
      return;
    }
    if (_tokenSyncedForSession) return;
    if (!app.ready) return;
    unawaited(syncToken());
  }

  bool _syncing = false;

  /// Fetch current FCM token and POST to backend when authenticated.
  Future<void> syncToken() async {
    if (kIsWeb || Firebase.apps.isEmpty || !app.isAuthenticated || _syncing) {
      return;
    }
    _syncing = true;
    try {
      if (defaultTargetPlatform == TargetPlatform.iOS) {
        // Wait/poll for APNs token to resolve from Apple (takes 1-3 seconds on startup)
        String? apnsToken = await FirebaseMessaging.instance.getAPNSToken();
        var retries = 0;
        while (apnsToken == null && retries < 10) {
          await Future<void>.delayed(const Duration(milliseconds: 500));
          apnsToken = await FirebaseMessaging.instance.getAPNSToken();
          retries++;
        }
        if (apnsToken == null) {
          // On iOS Simulator or if APNs handshake is delayed, do NOT lock _tokenSyncedForSession.
          // Leaving it false allows lifecycle resume or retry to sync once APNs is available.
          debugPrint('PushService.syncToken: APNs token not available yet.');
          return;
        }
      }

      final token = await FirebaseMessaging.instance.getToken();
      if (token != null && token.length >= 10) {
        await _registerToken(token);
        _tokenSyncedForSession = true;
      }
    } catch (e) {
      // Do NOT set _tokenSyncedForSession = true on error so it can retry on next resume/trigger
      debugPrint('PushService.syncToken: $e');
    } finally {
      _syncing = false;
    }
  }

  Future<void> _registerToken(String token) async {
    await app.registerPushTokenIfAvailable(
      token: token,
      platform: defaultTargetPlatform.name,
    );
  }

  /// Shows [message] while the app is open. Android shows nothing by itself
  /// then; iOS already does.
  void _showInApp(RemoteMessage message, String action, VoidCallback onOpen) {
    if (defaultTargetPlatform != TargetPlatform.android) return;
    final title = message.notification?.title?.trim() ?? '';
    final body = message.notification?.body?.trim() ?? '';
    final text = [title, body].where((s) => s.isNotEmpty).join('\n');
    if (text.isEmpty) return;
    showAlert?.call(text, action, onOpen);
  }

  @visibleForTesting
  void handleForeground(RemoteMessage message) {
    final data = message.data;
    final rideId = data['rideId']?.toString() ?? '';
    final isSupport = rideId == AppState.supportChatId;
    if (rideId.isNotEmpty && !isSupport) app.refreshRide(rideId);

    final roles = data['targetRoles']?.toString() ?? '';
    if (roles.isNotEmpty && !roles.contains('PASSENGER')) return;
    if (rideId.isEmpty) {
      // Account notices and announcements have no ride to open.
      _showInApp(message, 'View', () => openPath?.call('/notifications'));
    } else if (data['type'] == 'chat') {
      // Offers and ride updates already alert through the live connection.
      final path = '/ride/$rideId/chat';
      if (currentPath?.call() != path) {
        _showInApp(message, 'Open', () => openPath?.call(path));
      }
    }
    unawaited(app.refreshUnreadNotificationCount());
  }

  void _handleMessage(RemoteMessage message) {
    final data = message.data;
    final targetRoles = (data['targetRoles']?.toString() ?? '')
        .split(',')
        .map((s) => s.trim())
        .where((s) => s.isNotEmpty)
        .toList();
    if (targetRoles.isNotEmpty &&
        !targetRoles.contains('PASSENGER') &&
        !targetRoles.contains('PASSENGER_WEB')) {
      return;
    }
    final rideId = data['rideId']?.toString();
    if (rideId == null || rideId.isEmpty) return;
    handleOfferDeepLink(
      rideId: rideId,
      offerId: data['offerId']?.toString(),
      type: data['type']?.toString(),
    );
    unawaited(app.refreshUnreadNotificationCount());
  }

  void stop() {
    if (!_started && !_listening) return;
    if (_listening) {
      app.removeListener(_onAppChanged);
      _listening = false;
    }
    if (_started) {
      WidgetsBinding.instance.removeObserver(this);
    }
    unawaited(_tokenRefreshSub?.cancel());
    unawaited(_foregroundSub?.cancel());
    unawaited(_openedSub?.cancel());
    _tokenRefreshSub = null;
    _foregroundSub = null;
    _openedSub = null;
    _started = false;
    _tokenSyncedForSession = false;
  }

  /// Handle a notification / deep-link payload with rideId (+ optional offerId).
  void handleOfferDeepLink({
    required String rideId,
    String? offerId,
    String? type,
  }) {
    app.applyDeepLink(rideId: rideId, offerId: offerId, type: type);
    app.refreshRide(rideId);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      app.onAppResumed();
      unawaited(syncToken());
    }
  }
}
