/// The Account card for native sign-in: opens the native screens; shows who is signed in and signs out. The browser sign-in stays one tap away.
library;

import 'package:material_ui/material_ui.dart';

import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../application/auth_controller.dart';
import '../application/native_auth_controller.dart';
import 'native_sign_in_screen.dart';

class NativeSignInCard extends StatelessWidget {
  const NativeSignInCard({super.key, required this.controller, this.browser});
  final NativeAuthController controller;

  /// The existing browser controller, offered as a fallback.
  final AuthController? browser;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: controller,
    builder: (context, _) {
      final c = controller;
      return AppCard(
        key: const Key('native-sign-in-card'),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                IconTile(c.signedIn ? Icons.verified_user_rounded : Icons.lock_outline_rounded, tone: c.signedIn ? Tone.good : Tone.neutral),
                const SizedBox(width: Space.m),
                Expanded(child: Text(c.signedIn ? 'Signed in' : 'Not signed in', style: Theme.of(context).textTheme.titleMedium)),
              ],
            ),
            const SizedBox(height: Space.m),
            Text(
              c.signedIn ? 'You are signed in. Your workspace is ready.' : (c.error ?? 'Sign in with your Nexus account to see your own dashboards.'),
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted),
            ),
            const SizedBox(height: Space.m),
            if (c.signedIn)
              OutlinedButton(key: const Key('native-sign-out'), onPressed: c.busy ? null : c.signOut, child: const Text('Sign out'))
            else
              FilledButton(
                key: const Key('native-open'),
                onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => NativeSignInScreen(
                      controller: c,
                      onBrowserSignIn: browser == null
                          ? null
                          : () {
                              Navigator.of(context).pop();
                              browser!.signIn();
                            },
                    ),
                  ),
                ),
                child: const Text('Sign in'),
              ),
          ],
        ),
      );
    },
  );
}
