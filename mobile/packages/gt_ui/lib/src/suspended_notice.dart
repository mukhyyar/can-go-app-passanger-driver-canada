import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import 'theme.dart';

/// Shows why an account was suspended, on top of whatever is on screen.
class GtSuspendedNotice extends StatelessWidget {
  const GtSuspendedNotice({
    super.key,
    required this.message,
    required this.onClose,
    required this.child,
  });

  static const supportEmail = 'support@can-rides.ca';

  /// Null while there is nothing to show.
  final String? message;
  final VoidCallback onClose;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final text = message;
    return Stack(
      children: [
        child,
        if (text != null) ...[
          const ModalBarrier(color: Colors.black54, dismissible: false),
          SafeArea(
            child: AlertDialog(
              scrollable: true,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(16),
              ),
              icon: const Icon(
                Icons.gpp_maybe_outlined,
                color: GtColors.red,
                size: 40,
              ),
              title: const Text('Account suspended'),
              content: Text(text),
              actions: [
                TextButton(
                  onPressed: () => launchUrl(
                    Uri(scheme: 'mailto', path: supportEmail),
                  ).catchError((_) => false),
                  child: const Text('Email support'),
                ),
                FilledButton(
                  style: FilledButton.styleFrom(
                    backgroundColor: GtColors.brand,
                  ),
                  onPressed: onClose,
                  child: const Text('OK'),
                ),
              ],
            ),
          ),
        ],
      ],
    );
  }
}
