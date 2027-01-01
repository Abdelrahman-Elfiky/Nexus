/// The sign-in card on the Account screen. States: not set up, signed out, signing in (with cancel), signed in (identity, sign out), failed or expired (retry).
library;

import 'package:material_ui/material_ui.dart';

import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../application/auth_controller.dart';

class SignInCard extends StatelessWidget {
  const SignInCard({super.key, required this.controller});
  final AuthController controller;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: controller,
    builder: (context, _) {
      final c = controller;
      final (title, body) = switch (c.status) {
        AuthStatus.signedIn => ('Signed in', 'Your organization: ${c.identity?.orgId ?? ''} · role: ${c.identity?.role ?? ''}'),
        AuthStatus.signingIn => ('Signing in…', c.message ?? ''),
        AuthStatus.expired => ('Sign-in ended', c.message ?? 'Sign in again.'),
        AuthStatus.failed => ('Could not sign in', c.message ?? 'Try again.'),
        AuthStatus.signedOut => (
          c.configured ? 'Not signed in' : 'Sign-in not set up',
          c.message ?? (c.configured ? 'Sign in with your Nexus account to see your own dashboards.' : 'This build has no sign-in configuration.'),
        ),
      };
      return AppCard(
        key: const Key('sign-in-card'),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                IconTile(
                  c.status == AuthStatus.signedIn ? Icons.verified_user_rounded : Icons.lock_outline_rounded,
                  tone: c.status == AuthStatus.signedIn ? Tone.good : (c.status == AuthStatus.failed || c.status == AuthStatus.expired ? Tone.warn : Tone.neutral),
                ),
                const SizedBox(width: Space.m),
                Expanded(child: Text(title, style: Theme.of(context).textTheme.titleMedium)),
              ],
            ),
            const SizedBox(height: Space.m),
            Text(body, style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted)),
            const SizedBox(height: Space.m),
            if (c.status == AuthStatus.signedIn)
              OutlinedButton(key: const Key('sign-out'), onPressed: c.busy ? null : c.signOut, child: const Text('Sign out'))
            else if (c.status == AuthStatus.signingIn)
              Row(
                children: [
                  const InlineSpinner(),
                  const SizedBox(width: Space.m),
                  TextButton(key: const Key('cancel-sign-in'), onPressed: c.cancelSignIn, child: const Text('Cancel')),
                ],
              )
            else
              FilledButton(key: const Key('sign-in'), onPressed: c.configured && !c.busy ? c.signIn : null, child: Text(c.status == AuthStatus.signedOut ? 'Sign in' : 'Try again')),
          ],
        ),
      );
    },
  );
}
