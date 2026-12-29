import 'package:driver/screens/trip_detail_screen.dart';
import 'package:driver/state/app_state.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gt_api/gt_api.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues({}));

  Future<void> open(WidgetTester t, String from, int? wait) async {
    final state = AppState()
      ..hasSeenWelcome = true
      ..loaded = true
      ..openRequests = [
        driverRequestFromServer({
          'id': 'r1',
          'fromLabel': from,
          'toLabel': '9 Main St',
          'pickupAt': '2026-09-28T20:30:00.000Z',
          'status': 'DRIVER_ARRIVED',
          'currency': 'CAD',
          'vehicleClassIds': ['economy'],
          'pickupWaitMin': wait,
        }),
      ];
    await t.pumpWidget(
      ChangeNotifierProvider<AppState>.value(
        value: state,
        child: const MaterialApp(home: TripDetailScreen(rideId: 'r1')),
      ),
    );
    await t.pump(const Duration(seconds: 1));
  }

  for (final (from, saved, label) in [
    ('Toronto Pearson Airport', 25, 'Airports and cruise ports (25 min wait)'),
    ('Toronto Pearson Airport', null, 'Airports and cruise ports (60 min wait)'),
    ('Union Station', 20, 'Train stations (20 min wait)'),
    ('12 King St W', 10, 'Other places (10 min wait)'),
  ]) {
    testWidgets('$from, $saved min from the server', (t) async {
      await open(t, from, saved);
      expect(find.textContaining(label), findsOneWidget);
      await t.pumpWidget(const SizedBox());
      await t.pump(const Duration(seconds: 5));
    });
  }
}
