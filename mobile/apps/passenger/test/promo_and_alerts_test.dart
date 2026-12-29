import 'dart:convert';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gt_api/gt_api.dart';
import 'package:gt_mock/gt_mock.dart';
import 'package:gt_ui/gt_ui.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:passenger/screens/book/extras_panel.dart';
import 'package:passenger/services/push_service.dart';
import 'package:passenger/state/app_state.dart';
import 'package:passenger/utils/discount_label.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

AppState _state(MockClient client) => AppState(
  session: CanGoSession(
    client: ApiClient(
      baseUrl: 'http://test',
      tokens: _Tokens()..access = null,
      httpClient: client,
    ),
  ),
);

http.Response _json(Object body, [int status = 200]) =>
    http.Response(jsonEncode(body), status);

OfferPriceBreakdown _breakdown(Map<String, dynamic> extra) =>
    OfferPriceBreakdown.fromJson({
      'ridePrice': 100,
      'platformFee': 20,
      'taxes': 5,
      ...extra,
    });

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues({}));

  group('discount label', () {
    test('promo only is no longer called a return discount', () {
      final b = _breakdown({
        'originalTotal': 125,
        'discount': 10,
        'promotion': 10,
        'total': 115,
      });
      expect(discountLabel(b, 'CAD'), 'Promo code Discount (-CA\$10)');
      expect(b.fullOriginalTotal, 125);
      expect(b.total, 115);
    });

    test('promo next to an enquiry discount counts both', () {
      // The server has taken the promo out of originalTotal and discount.
      final b = _breakdown({
        'originalTotal': 115,
        'discount': 5,
        'enquiryDiscountAmount': 5,
        'promotion': 10,
        'total': 110,
      });
      expect(
        discountLabel(b, 'CAD', applied: true),
        '5% Enquiry + Promo code Discount applied (-CA\$15)',
      );
      expect(b.fullOriginalTotal, 125);
      expect(b.fullOriginalTotal - b.fullDiscount, b.total);
    });

    test('labels without a promo stay as they were', () {
      expect(
        discountLabel(
          _breakdown({'originalTotal': 125, 'discount': 7.5}),
          'CAD',
        ),
        '15% Return Ride Discount (-CA\$7.50)',
      );
      expect(
        discountLabel(
          _breakdown({'returnPrice': 50, 'enquiryDiscountAmount': 5}),
          'CAD',
          applied: true,
        ),
        '15% Return + 5% Enquiry Discount applied (-CA\$12.50)',
      );
    });
  });

  group('checking a promo code', () {
    Future<AppState> check(MockClientHandler onCheck, WidgetTester t) async {
      final state = _state(
        MockClient(
          (r) async =>
              r.url.path == '/promos/check' ? onCheck(r) : _json({}, 404),
        ),
      );
      await t.pumpWidget(
        ChangeNotifierProvider.value(
          value: state,
          child: MaterialApp(
            home: Scaffold(
              body: SingleChildScrollView(
                child: Consumer<AppState>(
                  builder: (_, s, __) => ExtrasPanel(state: s),
                ),
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      state.isAuthenticated = true;
      state.setPromoEnabled(true);
      await t.pump();
      await t.enterText(find.byKey(const ValueKey('promo')), 'SAVE10');
      await t.pump();
      await t.ensureVisible(find.text('Apply'));
      await t.tap(find.text('Apply'));
      await t.pumpAndSettle();
      return state;
    }

    testWidgets('a good code shows its discount', (t) async {
      await check(
        (_) async => _json({'code': 'SAVE10', 'percentOff': 10}),
        t,
      );
      expect(
        find.text('Code applied: 10% off the ride fare'),
        findsOneWidget,
      );
      await t.enterText(find.byKey(const ValueKey('promo')), 'SAVE1');
      await t.pump();
      expect(find.textContaining('Code applied'), findsNothing);
    });

    testWidgets('a bad code shows the reason', (t) async {
      final s = await check(
        (_) async => _json({'message': 'Promo expired'}, 400),
        t,
      );
      expect(find.text('Promo expired'), findsOneWidget);
      expect(s.promoValid, isFalse);
    });
  });

  testWidgets('a code is checked for the chosen service', (t) async {
    final asked = <String>[];
    final s = _state(
      MockClient((r) async {
        if (r.url.path != '/promos/check') return _json({}, 404);
        final service = jsonDecode(r.body)['serviceType'] as String;
        asked.add(service);
        return service == 'PER_HOUR'
            ? _json({'code': 'H', 'percentOff': 10})
            : _json({
                'message': 'This promo code is only for hourly bookings',
              }, 400);
      }),
    );
    await t.pumpAndSettle();
    s.isAuthenticated = true;
    s.setPromoCode('H');
    await s.checkPromo();
    expect(s.promoMessage, 'This promo code is only for hourly bookings');

    s.setServiceType(ServiceType.perHour);
    expect(s.promoMessage, isNull, reason: 'the old answer no longer applies');
    await s.checkPromo();
    expect(s.promoValid, isTrue);
    expect(asked, ['RIDE', 'PER_HOUR']);
  });

  testWidgets('a suspended session tells the person why', (t) async {
    final store = _Tokens();
    final state = AppState(
      session: CanGoSession(
        client: ApiClient(
          baseUrl: 'http://test',
          tokens: store,
          httpClient: MockClient(
            (r) async => r.url.path == '/auth/refresh'
                ? _json({
                    'message': 'Your account is suspended. Reason: Test.',
                  }, 401)
                : _json({'message': 'Invalid or suspended user'}, 401),
          ),
        ),
      ),
    );
    await t.pumpWidget(
      MaterialApp(
        builder: (_, child) => ListenableBuilder(
          listenable: state,
          builder: (_, __) => GtSuspendedNotice(
            message: state.suspensionNotice,
            onClose: state.clearSuspensionNotice,
            child: child!,
          ),
        ),
        home: const Text('home'),
      ),
    );
    await t.pumpAndSettle();
    expect(state.isAuthenticated, isFalse);
    expect(store.access, isNull);
    expect(
      find.text('Your account is suspended. Reason: Test.'),
      findsOneWidget,
    );
    await t.tap(find.text('OK'));
    await t.pumpAndSettle();
    expect(find.text('Account suspended'), findsNothing);
    expect(find.text('home'), findsOneWidget);
  });

  group('alerts while the app is open', () {
    late List<String> alerts;
    late VoidCallback open;
    String? opened;
    var path = '/';
    late PushService push;

    setUp(() {
      alerts = [];
      opened = null;
      path = '/';
      push = PushService(
        _state(MockClient((_) async => _json({}, 404))),
        showAlert: (text, _, onTap) {
          alerts.add(text);
          open = onTap;
        },
        openPath: (p) => opened = p,
        currentPath: () => path,
      );
    });

    RemoteMessage msg(Map<String, dynamic> data) => RemoteMessage(
      data: data,
      notification: const RemoteNotification(title: 'T', body: 'B'),
    );

    test('a support message opens the support chat', () {
      final m = msg({'type': 'chat', 'rideId': AppState.supportChatId});
      push.handleForeground(m);
      expect(alerts, hasLength(1));
      open();
      expect(opened, '/ride/support-passenger/chat');

      path = opened!;
      push.handleForeground(m);
      expect(alerts, hasLength(1), reason: 'that chat is on screen');
    });

    test('offers are left to the live alerts', () {
      push.handleForeground(msg({'type': 'offer', 'rideId': 'r1'}));
      expect(alerts, isEmpty);
    });
  });

  test('chat times carry the date once they are not from today', () {
    final now = DateTime(2026, 12, 28, 18);
    expect(formatChatTime(DateTime(2026, 12, 28, 16, 50), now: now), '4:50 PM');
    expect(
      formatChatTime(DateTime(2026, 12, 26, 0, 5), now: now),
      'Dec 26, 12:05 AM',
    );
    expect(
      formatChatTime(DateTime(2025, 12, 28, 9), now: now),
      'Dec 28, 2025, 9:00 AM',
    );
  });
}

class _Tokens extends TokenStore {
  String? access = 'a';
  String? refresh = 'r';
  @override
  Future<String?> readAccess() async => access;
  @override
  Future<String?> readRefresh() async => refresh;
  @override
  Future<void> clear() async => access = refresh = null;
}
