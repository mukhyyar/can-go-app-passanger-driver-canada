import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gt_ui/gt_ui.dart';

void main() {
  group('GtOtpInput', () {
    testWidgets(
      'tapping already-focused OTP boxes still dispatches TextInput.show',
      (tester) async {
        await tester.pumpWidget(
          const MaterialApp(
            home: Scaffold(
              body: Padding(
                padding: EdgeInsets.all(24),
                child: GtOtpInput(autofocus: true),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        tester.testTextInput.log.clear();

        await tester.tap(find.byType(GtOtpInput));
        await tester.pump();

        expect(
          tester.testTextInput.log.any((m) => m.method == 'TextInput.show'),
          isTrue,
        );
      },
    );

    testWidgets(
      'app pause then resume reopens keyboard and keeps tap + input working',
      (tester) async {
        String? completed;
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Padding(
                padding: const EdgeInsets.all(24),
                child: GtOtpInput(
                  autofocus: true,
                  onCompleted: (code) => completed = code,
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        tester.testTextInput.log.clear();

        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        await tester.pump();
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        await tester.pump();

        expect(
          tester.testTextInput.log.any((m) => m.method == 'TextInput.show'),
          isTrue,
        );

        tester.testTextInput.log.clear();

        await tester.tap(find.byType(GtOtpInput));
        await tester.pump();

        expect(
          tester.testTextInput.log.any((m) => m.method == 'TextInput.show'),
          isTrue,
        );

        await tester.enterText(find.byType(TextField), '743212');
        await tester.pump();

        expect(completed, equals('743212'));
      },
    );

    testWidgets(
      'strips non-digit characters and fires onCompleted on 6 digits',
      (tester) async {
        final controller = TextEditingController();
        addTearDown(controller.dispose);
        String? completed;

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Padding(
                padding: const EdgeInsets.all(24),
                child: GtOtpInput(
                  controller: controller,
                  onCompleted: (code) => completed = code,
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        await tester.enterText(find.byType(TextField), '74-32 1299');
        await tester.pump();

        expect(controller.text, equals('743212'));
        expect(completed, equals('743212'));
      },
    );

    testWidgets(
      'tapping or updating selection on already-filled OTP does not re-fire onCompleted',
      (tester) async {
        final controller = TextEditingController();
        addTearDown(controller.dispose);
        var completedCount = 0;

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Padding(
                padding: const EdgeInsets.all(24),
                child: GtOtpInput(
                  controller: controller,
                  onCompleted: (_) => completedCount++,
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        await tester.enterText(find.byType(TextField), '743212');
        await tester.pump();
        expect(completedCount, equals(1));

        // Tapping box snaps cursor / changes selection only — must not re-submit.
        await tester.tap(find.byType(GtOtpInput));
        controller.selection = const TextSelection.collapsed(offset: 3);
        await tester.pump();
        await tester.tap(find.byType(GtOtpInput));
        await tester.pump();

        expect(completedCount, equals(1));
      },
    );

    test('friendlyOtpError separates incorrect, expired, attempts, and role errors', () {
      expect(
        friendlyOtpError('Incorrect verification code. Please check and try again.'),
        contains("doesn't look right"),
      );
      expect(
        friendlyOtpError('This verification code has expired. Please request a new code.'),
        contains('has expired'),
      );
      expect(
        friendlyOtpError('Too many incorrect attempts. Please request a new code.'),
        contains('Too many incorrect attempts'),
      );
      expect(
        friendlyOtpError(
          'Exception: This email address is already registered with a Driver account and cannot be used in the Passenger App.',
        ),
        equals(
          'This email address is already registered with a Driver account and cannot be used in the Passenger App.',
        ),
      );
    });
  });
}
