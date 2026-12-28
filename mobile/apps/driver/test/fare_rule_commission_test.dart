import 'package:driver/offer/offer_helpers.dart';
import 'package:driver/screens/chats_screen.dart';
import 'package:driver/screens/offer_review_screen.dart';
import 'package:driver/services/push_service.dart';
import 'package:driver/state/app_state.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gt_mock/gt_mock.dart';
import 'package:provider/provider.dart';

final _pricing = PricingGuidance.fromJson({
  'guidanceAmount': 100,
  'minBid': 80,
  'maxBid': 150,
  'platformCommissionPct': 30,
  'byVehicleClass': {
    'economy': {
      'guidanceAmount': 100,
      'minBid': 80,
      'maxBid': 150,
      'platformCommissionPct': 30,
    },
    'van': {
      'guidanceAmount': 200,
      'minBid': 160,
      'maxBid': 300,
      'platformCommissionPct': 12.5,
    },
  },
});

Future<void> _review(
  WidgetTester tester, {
  required double fare,
  required String vehicleClass,
}) async {
  await tester.pumpWidget(
    ChangeNotifierProvider<AppState>.value(
      value: AppState(),
      child: MaterialApp(
        home: OfferReviewScreen(
          request: DriverRequest(
            id: 'r1',
            datetimeLabel: 'Fri',
            from: 'A',
            to: 'B',
            distance: '10 km',
            duration: '10 min',
            vehicleNeed: 'economy',
            passengers: 1,
            pricing: _pricing,
          ),
          draft: OfferDraft(outboundPrice: fare, validForSeconds: 3600),
          vehicle: DriverVehicle(
            id: 'v1',
            name: 'Car',
            plate: 'P',
            vehicleClass: vehicleClass,
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('shows the commission set in the fare rule', (tester) async {
    await _review(tester, fare: 100, vehicleClass: 'economy');
    expect(find.text('Marketplace fee (30%)'), findsOneWidget);
    expect(find.text('-CA\$30'), findsOneWidget);
    expect(find.text('CA\$70'), findsOneWidget);
  });

  testWidgets('uses the rule of the vehicle that is bidding', (tester) async {
    await _review(tester, fare: 200, vehicleClass: 'Van');
    expect(find.text('Marketplace fee (12.5%)'), findsOneWidget);
    expect(find.text('CA\$175'), findsOneWidget);
  });

  test('limits fall back to the ride when the server sends no classes', () {
    final p = PricingGuidance.fromJson({'minBid': 5, 'maxBid': 9});
    expect(p.forVehicleClass('van').minBid, 5);
    expect(p.platformCommissionPct, kDefaultCommissionPct);
    expect(_pricing.forVehicleClass('unknown').minBid, 80);
  });

  testWidgets('chats list offers a chat with support', (tester) async {
    await tester.pumpWidget(
      ChangeNotifierProvider<AppState>.value(
        value: AppState(),
        child: const MaterialApp(home: ChatsScreen()),
      ),
    );
    await tester.pump();
    expect(find.text('Chat with support'), findsOneWidget);
  });

  group('alerts while the app is open', () {
    late AppState app;
    late List<String> alerts;
    late VoidCallback open;
    late String? opened;
    late PushService push;

    setUp(() {
      app = AppState();
      alerts = [];
      opened = null;
      push = PushService(
        app,
        showAlert: (text, action, onTap) {
          alerts.add(text);
          open = onTap;
        },
        openPath: (p) => opened = p,
      );
    });

    RemoteMessage msg(Map<String, dynamic> data) => RemoteMessage(
      data: data,
      notification: const RemoteNotification(title: 'T', body: 'B'),
    );

    test('a notice without a trip is shown, also to offline drivers', () {
      push.handleForeground(msg({'targetRoles': 'DRIVER'}));
      expect(alerts, ['T\nB']);
      open();
      expect(opened, '/notifications');
    });

    test('a passenger notice is not shown', () {
      push.handleForeground(msg({'targetRoles': 'PASSENGER'}));
      expect(alerts, isEmpty);
    });

    test('offline drivers can open a support message', () {
      push.handleForeground(
        msg({'type': 'chat', 'rideId': AppState.supportChatId}),
      );
      expect(alerts, hasLength(1));
      open();
      expect(app.consumeChatDeepLinkPath(), '/chat/support-driver');
    });

    test('offline drivers still get no ride alerts', () {
      push.handleForeground(msg({'type': 'ride_request', 'rideId': 'r1'}));
      expect(alerts, isEmpty);
      expect(app.pendingRequestAlert, isNull);
    });
  });
}
