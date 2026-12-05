import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gt_mock/gt_mock.dart';
import 'package:gt_ui/gt_ui.dart';
import 'package:passenger/screens/book/book_screen.dart';
import 'package:passenger/screens/book/route_map_adjust_bar.dart';
import 'package:passenger/screens/book/route_map_controls.dart';
import 'package:passenger/state/app_state.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  SharedPreferences.setMockInitialValues({});

  group('AppState route booking integrity', () {
    test('blocks submit without authoritative driving route', () {
      final state = AppState();
      state.setFrom(MockData.places.first);
      state.setTo(MockData.places.last);
      expect(state.canSubmitWithCurrentRoute, isFalse);
      expect(state.hasAuthoritativeDrivingRoute, isFalse);
    });

    test('allows submit when selected route has positive distance', () {
      final state = AppState();
      state.setFrom(MockData.places.first);
      state.setTo(MockData.places.last);
      state.setAvailableRoutes(const [
        GtRouteOption(
          id: 'r1',
          summary: 'Via Hwy 2 S',
          distanceKm: 12.4,
          durationMin: 18,
          isFastest: true,
        ),
        GtRouteOption(
          id: 'r2',
          summary: 'Via AB-201 S',
          distanceKm: 13.1,
          durationMin: 22,
        ),
      ]);
      expect(state.hasAuthoritativeDrivingRoute, isTrue);
      expect(state.canSubmitWithCurrentRoute, isTrue);
      expect(state.selectedRoute?.distanceKm, 12.4);
    });

    test('rejects synthetic zero-distance and failed recalc', () {
      final state = AppState();
      state.setFrom(MockData.places.first);
      state.setTo(MockData.places.last);
      state.setAvailableRoutes(const [
        GtRouteOption(
          id: 'fallback_0',
          summary: 'Direct route',
          distanceKm: 0,
          durationMin: 0,
          isFastest: true,
        ),
      ]);
      expect(state.hasAuthoritativeDrivingRoute, isFalse);
      expect(state.canSubmitWithCurrentRoute, isFalse);

      state.setAvailableRoutes(const []);
      state.setRouteRecalcFailed(true);
      expect(state.canSubmitWithCurrentRoute, isFalse);
    });

    test('setFrom clears routes and recalc failure flag', () {
      final state = AppState();
      state.setFrom(MockData.places.first);
      state.setTo(MockData.places.last);
      state.setAvailableRoutes(const [
        GtRouteOption(
          id: 'r1',
          summary: 'Via Hwy 2 S',
          distanceKm: 10,
          durationMin: 15,
        ),
      ]);
      state.setRouteRecalcFailed(true);
      final prevSeq = state.routeRequestSeq;
      state.setFrom(MockData.places.first);
      expect(state.availableRoutes, isEmpty);
      expect(state.routeRecalcFailed, isFalse);
      expect(state.routeRequestSeq, greaterThan(prevSeq));
    });

    test('setFrom/setTo with identical coords preserves valid authoritative route', () {
      final state = AppState();
      final from = MockData.places.first;
      final to = MockData.places.last;
      state.setFrom(from);
      state.setTo(to);
      state.setAvailableRoutes(const [
        GtRouteOption(
          id: 'r1',
          summary: 'Via Hwy 2 S',
          distanceKm: 12.4,
          durationMin: 18,
          isFastest: true,
        ),
      ]);
      final prevSeq = state.routeRequestSeq;

      state.setFrom(Place(
        id: 'pin-from-copy',
        label: 'Adjusted label',
        subtitle: '',
        lat: from.lat,
        lng: from.lng,
      ));
      expect(state.availableRoutes, hasLength(1));
      expect(state.canSubmitWithCurrentRoute, isTrue);
      expect(state.routeRequestSeq, prevSeq);

      state.setTo(Place(
        id: 'pin-to-copy',
        label: 'Adjusted to label',
        subtitle: '',
        lat: to.lat,
        lng: to.lng,
      ));
      expect(state.availableRoutes, hasLength(1));
      expect(state.canSubmitWithCurrentRoute, isTrue);
      expect(state.routeRequestSeq, prevSeq);
    });

    test('setFrom/setTo with changed coords clears routes and increments request seq', () {
      final state = AppState();
      final from = MockData.places.first;
      final to = MockData.places.last;
      state.setFrom(from);
      state.setTo(to);
      state.setAvailableRoutes(const [
        GtRouteOption(
          id: 'r1',
          summary: 'Via Hwy 2 S',
          distanceKm: 12.4,
          durationMin: 18,
          isFastest: true,
        ),
      ]);
      final prevSeq = state.routeRequestSeq;

      state.setFrom(Place(
        id: 'moved-from',
        label: 'Moved Pickup',
        subtitle: '',
        lat: from.lat + 0.01,
        lng: from.lng + 0.01,
      ));
      expect(state.availableRoutes, isEmpty);
      expect(state.routeRecalcFailed, isFalse);
      expect(state.routeRequestSeq, prevSeq + 1);
    });

    test('per-hour without dropoff does not require driving route', () {
      final state = AppState();
      state.setServiceType(ServiceType.perHour);
      state.setFrom(MockData.places.first);
      expect(state.canSubmitWithCurrentRoute, isTrue);
    });
  });

  group('RouteMapAdjustBar', () {
    testWidgets('Cancel invokes callback; Confirm disabled while geocoding',
        (tester) async {
      var cancelled = false;
      var confirmed = false;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: RouteMapAdjustBar(
              title: 'Adjust pickup',
              addressLabel: 'Searching address…',
              geocoding: true,
              confirming: false,
              onConfirm: () => confirmed = true,
              onCancel: () => cancelled = true,
            ),
          ),
        ),
      );

      expect(find.text('Confirm location'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pump();
      expect(cancelled, isTrue);

      // Confirm is disabled while geocoding.
      await tester.tap(find.text('Confirm location'));
      await tester.pump();
      expect(confirmed, isFalse);
    });

    testWidgets('Confirm works when ready', (tester) async {
      var confirmed = false;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: RouteMapAdjustBar(
              title: 'Adjust drop-off',
              addressLabel: '123 Main St',
              geocoding: false,
              confirming: false,
              onConfirm: () => confirmed = true,
              onCancel: () {},
            ),
          ),
        ),
      );
      await tester.tap(find.text('Confirm location'));
      await tester.pump();
      expect(confirmed, isTrue);
    });
  });

  group('RouteMapControls', () {
    testWidgets('fires recenter / zoom / adjust callbacks', (tester) async {
      final hits = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: RouteMapControls(
              onRecenter: () => hits.add('recenter'),
              onZoomIn: () => hits.add('in'),
              onZoomOut: () => hits.add('out'),
              onAdjustPickup: () => hits.add('pickup'),
              onAdjustDropoff: () => hits.add('drop'),
            ),
          ),
        ),
      );

      await tester.tap(find.byIcon(Icons.center_focus_strong_rounded));
      await tester.tap(find.byIcon(Icons.add_rounded));
      await tester.tap(find.byIcon(Icons.remove_rounded));
      await tester.tap(find.byIcon(Icons.trip_origin_rounded));
      await tester.tap(find.byIcon(Icons.flag_rounded));
      await tester.pump();

      expect(hits, ['recenter', 'in', 'out', 'pickup', 'drop']);
    });
  });

  group('ServiceMode switching', () {
    testWidgets('switching between hour and delivery in BookScreen does not crash or get stuck',
        (tester) async {
      SharedPreferences.setMockInitialValues({});
      final state = AppState();
      state.setFrom(MockData.places.first);
      state.setTo(MockData.places.last);
      state.setTermsAccepted(true);

      await tester.pumpWidget(
        ChangeNotifierProvider<AppState>.value(
          value: state,
          child: const MaterialApp(
            home: BookScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Switch to PER HOUR
      await tester.tap(find.text('PER HOUR'));
      await tester.pumpAndSettle();
      expect(state.serviceType, ServiceType.perHour);

      // Switch to DELIVERY
      await tester.tap(find.text('DELIVERY'));
      await tester.pumpAndSettle();
      expect(state.serviceType, ServiceType.delivery);

      // Switch back to PER HOUR
      await tester.tap(find.text('PER HOUR'));
      await tester.pumpAndSettle();
      expect(state.serviceType, ServiceType.perHour);

      // Switch back to DELIVERY
      await tester.tap(find.text('DELIVERY'));
      await tester.pumpAndSettle();
      expect(state.serviceType, ServiceType.delivery);
    });
  });
}
