import 'package:flutter/foundation.dart' show kDebugMode;
import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../design/brand.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import 'account_deletion_screen.dart';
import '../../auth/presentation/native_sign_in_card.dart';
import '../../auth/presentation/sign_in_card.dart';
import '../../connections/presentation/connections_screen.dart';
import '../../datasources/presentation/data_sources_card.dart';
import '../../devmcp/presentation/dev_backend_screen.dart';
import '../../integrations/presentation/integrations_screen.dart';

class AccountScreen extends StatelessWidget {
  const AccountScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final scope = AppScope.of(context);
    final themeMode = scope.themeMode;
    final dev = scope.devSession;
    return Scaffold(
      appBar: AppBar(title: const Text('Account')),
      body: PageBody(
        children: [
          if (scope.nativeAuth != null)
            ListenableBuilder(
              listenable: Listenable.merge([scope.nativeAuth!, if (scope.auth != null) scope.auth!]),
              builder: (context, _) => scope.auth != null && scope.auth!.signedIn ? SignInCard(controller: scope.auth!) : NativeSignInCard(controller: scope.nativeAuth!, browser: scope.auth),
            )
          else if (scope.auth != null)
            SignInCard(controller: scope.auth!)
          else
            const AppCard(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      IconTile(Icons.lock_outline_rounded, tone: Tone.neutral),
                      SizedBox(width: Space.m),
                      Expanded(
                        child: Text('Demo mode', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
                      ),
                    ],
                  ),
                  SizedBox(height: Space.m),
                  Text('You are not signed in. Sign-in arrives with the backend connection.'),
                  SizedBox(height: Space.m),
                  FilledButton(onPressed: null, child: Text('Sign in')),
                ],
              ),
            ),
          if (scope.dataSources != null && dev != null)
            DataSourcesSection(
              // The card belongs to a signed-in person: it stays while the sign-in itself stands, whatever the backend session does for a moment.
              listenable: Listenable.merge([dev, if (scope.auth != null) scope.auth!]),
              visible: () => dev.viaOAuth || (scope.auth?.signedIn ?? false),
              controller: scope.dataSources!,
            ),
          if (scope.connections != null && dev != null)
            SignedInGate(
              // Like the data sources card: the row belongs to a signed-in person and stays while the sign-in stands. What Claude is connected to,
              // loading and errors are shown inside the screen it opens, never by hiding this row.
              listenable: Listenable.merge([dev, if (scope.auth != null) scope.auth!]),
              visible: () => dev.viaOAuth || (scope.auth?.signedIn ?? false),
              child: Padding(
                padding: const EdgeInsets.only(top: Space.m),
                child: AppCard(
                  padding: EdgeInsets.zero,
                  child: GroupTile(
                    key: const Key('claude-connection'),
                    icon: Icons.link_rounded,
                    title: 'Claude connection',
                    subtitle: 'Choose what Claude may do for you',
                    onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ConnectionsScreen(controller: scope.connections!))),
                  ),
                ),
              ),
            ),
          if (scope.accountDeletion != null && dev != null)
            SignedInGate(
              listenable: Listenable.merge([dev, if (scope.auth != null) scope.auth!]),
              visible: () => dev.viaOAuth || (scope.auth?.signedIn ?? false),
              child: Padding(
                padding: const EdgeInsets.only(top: Space.m),
                child: AppCard(
                  padding: EdgeInsets.zero,
                  child: GroupTile(
                    key: const Key('delete-account'),
                    icon: Icons.delete_outline_rounded,
                    tone: Tone.neutral,
                    title: 'Delete account',
                    subtitle: 'Remove your account and all its data',
                    onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => AccountDeletionScreen(controller: scope.accountDeletion!))),
                  ),
                ),
              ),
            ),
          const SizedBox(height: Space.m),
          AppCard(
            padding: EdgeInsets.zero,
            child: GroupTile(
              icon: Icons.hub_rounded,
              tone: Tone.neutral,
              title: 'Integrations',
              onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const IntegrationsScreen())),
            ),
          ),
          if (dev != null && kDebugMode) ...[
            const SizedBox(height: Space.m),
            AppCard(
              padding: EdgeInsets.zero,
              child: GroupTile(
                key: const Key('dev-backend'),
                icon: Icons.developer_mode_rounded,
                tone: Tone.neutral,
                title: 'Development backend',
                subtitle: 'Debug build only · pair, consent, run MCP tools',
                onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => DevBackendScreen(controller: dev))),
              ),
            ),
          ],
          const SectionHeader('Appearance'),
          ValueListenableBuilder(
            valueListenable: themeMode,
            builder: (context, mode, _) => SegmentedButton<ThemeMode>(
              segments: const [
                ButtonSegment(value: ThemeMode.system, label: Text('System')),
                ButtonSegment(value: ThemeMode.light, label: Text('Light')),
                ButtonSegment(value: ThemeMode.dark, label: Text('Dark')),
              ],
              selected: {mode},
              onSelectionChanged: (s) => themeMode.value = s.first,
            ),
          ),
          const SectionHeader('Privacy'),
          Text(
            dev == null
                ? 'This build holds only synthetic data. It makes no network requests and stores no passwords or tokens. Your favorites and theme are saved on this phone, without encryption. Filters reset when the app closes. This demo has no separate accounts.'
                : !kDebugMode
                ? 'Your dashboards and data sources are loaded from your own Nexus workspace over HTTPS. Your sign-in tokens are kept in this phone\'s protected storage, never in logs. Your favorites and theme are saved on this phone, without encryption.'
                : 'This DEBUG build holds only synthetic data. Its only network traffic is the optional development backend (over HTTPS, or localhost on this PC), and its short-lived development tokens are kept in memory only, never saved. Your favorites and theme are saved on this phone, without encryption. Filters reset when the app closes. This demo has no separate accounts.',
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted),
          ),
          const SectionHeader('About'),
          Row(
            children: [
              const NexusMark(size: 28),
              const SizedBox(width: Space.m),
              Expanded(
                child: Text('Nexus 0.1.0 · foundation build', style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted)),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// Shows [child] while [visible] says there is a signed-in person. Loading, errors and a momentary backend-session change never remove it.
class SignedInGate extends StatelessWidget {
  const SignedInGate({super.key, required this.listenable, required this.visible, required this.child});
  final Listenable listenable;
  final bool Function() visible;
  final Widget child;

  @override
  Widget build(BuildContext context) => ListenableBuilder(listenable: listenable, builder: (context, _) => visible() ? child : const SizedBox.shrink());
}
