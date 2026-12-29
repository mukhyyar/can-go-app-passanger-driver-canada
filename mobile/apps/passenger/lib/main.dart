import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_web_plugins/url_strategy.dart';
import 'package:go_router/go_router.dart';
import 'package:gt_ui/gt_ui.dart';
import 'package:passenger/router.dart';
import 'package:passenger/services/push_service.dart';
import 'package:passenger/state/app_state.dart';
import 'package:provider/provider.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await initGoogleMapsAndroid();
  // So /offers/:id and other deep links work on Flutter web (not only /#/...).
  usePathUrlStrategy();

  if (!kIsWeb) {
    try {
      await Firebase.initializeApp();
      FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);
    } catch (e) {
      debugPrint('Firebase initialization skipped / failed: $e');
    }
  }

  runApp(const PassengerApp());
}

class PassengerApp extends StatefulWidget {
  const PassengerApp({super.key});

  @override
  State<PassengerApp> createState() => _PassengerAppState();
}

class _PassengerAppState extends State<PassengerApp> {
  late final AppState _state = AppState();
  late final GoRouter _router = createRouter(_state);
  late final PushService _push = PushService(
    _state,
    showAlert: _showAlert,
    openPath: (path) => _router.push(path),
    currentPath: () => _router.state.matchedLocation,
  );
  final _messenger = GlobalKey<ScaffoldMessengerState>();
  // Prices may have changed in the admin portal while the app was away.
  late final AppLifecycleListener _lifecycle = AppLifecycleListener(
    onResume: _state.loadVehicleCategories,
  );

  void _showAlert(String text, String action, VoidCallback onTap) {
    _messenger.currentState
      ?..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          behavior: SnackBarBehavior.floating,
          backgroundColor: GtColors.brand,
          duration: const Duration(seconds: 6),
          content: Text(text, maxLines: 4, overflow: TextOverflow.ellipsis),
          action: SnackBarAction(
            label: action,
            textColor: Colors.white,
            onPressed: onTap,
          ),
        ),
      );
  }

  @override
  void initState() {
    super.initState();
    _state.syncPushToken = _push.syncToken;
    _push.start();
    _lifecycle;
  }

  @override
  void dispose() {
    _state.syncPushToken = null;
    _push.stop();
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // IMPORTANT: Do not rebuild MaterialApp.router on every AppState notify.
    // That remounts the navigator and kicks the user off /offers back to /.
    return ChangeNotifierProvider.value(
      value: _state,
      child: MaterialApp.router(
        title: 'Can-Ride',
        theme: GtTheme.light(),
        debugShowCheckedModeBanner: false,
        scaffoldMessengerKey: _messenger,
        routerConfig: _router,
        builder: (context, child) {
          return ListenableBuilder(
            listenable: _state,
            builder: (context, _) {
              return GtSplashGate(
                ready: _state.ready,
                role: GtSplashRole.passenger,
                minDisplay: const Duration(milliseconds: 3200),
                child: GtSuspendedNotice(
                  message: _state.suspensionNotice,
                  onClose: _state.clearSuspensionNotice,
                  child: child ?? const SizedBox.shrink(),
                ),
              );
            },
          );
        },
      ),
    );
  }
}
