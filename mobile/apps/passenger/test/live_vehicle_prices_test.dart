import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gt_api/gt_api.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:passenger/screens/book/vehicle_preferences.dart';
import 'package:passenger/state/app_state.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Tokens extends TokenStore {
  _Tokens(this.token);
  final String? token;
  @override
  Future<String?> readAccess() async => token;
  @override
  Future<String?> readRefresh() async => token;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues({}));

  for (final signedIn in [true, false]) {
    testWidgets(
      'shows the portal price at start, ${signedIn ? 'signed in' : 'guest'}',
      (tester) async {
        var price = 100;
        final client = MockClient((req) async {
          if (req.url.path.endsWith('/marketplace/vehicle-categories')) {
            return http.Response(
              jsonEncode([
                {
                  'id': 'economy',
                  'name': 'Economy',
                  'fromPrice': 'from CA\$$price',
                },
              ]),
              200,
            );
          }
          if (req.url.path.endsWith('/auth/me')) {
            return http.Response(jsonEncode({'id': 'u1'}), 200);
          }
          return http.Response('[]', 200);
        });
        final state = AppState(
          session: CanGoSession(
            client: ApiClient(
              baseUrl: 'http://test',
              tokens: _Tokens(signedIn ? 'token' : null),
              httpClient: client,
            ),
          ),
        );
        for (var i = 0; i < 10; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: ListenableBuilder(
                listenable: state,
                builder: (_, __) =>
                    VehiclePreferences(state: state, showFromPrice: true),
              ),
            ),
          ),
        );
        expect(find.textContaining('CA\$100', findRichText: true), findsOneWidget);
        expect(find.textContaining('CA\$22', findRichText: true), findsNothing);

        price = 40; // changed in the portal while the app is open
        await state.loadVehicleCategories();
        await tester.pump();
        expect(find.textContaining('CA\$40', findRichText: true), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
        state.dispose();
      },
    );
  }
}
