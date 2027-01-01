import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../../integrations/presentation/integrations_screen.dart';

class AccountScreen extends StatelessWidget {
  const AccountScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final themeMode = AppScope.of(context).themeMode;
    return Scaffold(
      appBar: AppBar(title: const Text('Account')),
      body: PageBody(children: [
        const AppCard(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('Demo mode'),
            SizedBox(height: Space.xs),
            Text('You are not signed in. Sign-in arrives with the backend connection.'),
            SizedBox(height: Space.m),
            FilledButton(onPressed: null, child: Text('Sign in')),
          ]),
        ),
        const SizedBox(height: Space.m),
        AppCard(
          padding: EdgeInsets.zero,
          child: ListTile(
            leading: const Icon(Icons.hub_outlined),
            title: const Text('Integrations'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const IntegrationsScreen())),
          ),
        ),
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
        const Text('This build holds only synthetic data. It makes no network requests and stores no passwords or tokens. Your favorites and theme are saved on this phone, without encryption. Filters reset when the app closes. This demo has no separate accounts.'),
        const SectionHeader('About'),
        const Text('Nexus 0.1.0 · foundation build'),
      ]),
    );
  }
}
