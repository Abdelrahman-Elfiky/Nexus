import 'package:material_ui/material_ui.dart';

import '../app/shell_nav.dart';
import 'components.dart';

/// The one error state for a screen that loads from the backend: what went wrong in plain words, Try again, and for a real sign-in failure a way to Account.
class LoadFailureState extends StatelessWidget {
  const LoadFailureState({super.key, required this.title, required this.message, required this.onRetry, this.offline = false, this.needsSignIn = false});
  final String title;
  final String message;
  final VoidCallback onRetry;
  final bool offline;
  final bool needsSignIn;

  @override
  Widget build(BuildContext context) {
    final nav = ShellNav.maybeOf(context);
    return StateMessage(
      icon: needsSignIn ? Icons.lock_outline_rounded : (offline ? Icons.cloud_off : Icons.error_outline),
      tone: needsSignIn ? Tone.warn : null,
      title: needsSignIn ? 'Sign in again' : title,
      body: message,
      actionLabel: 'Try again',
      onAction: onRetry,
      secondaryLabel: needsSignIn && nav != null ? 'Open Account' : null,
      onSecondary: nav?.openAccount,
    );
  }
}
