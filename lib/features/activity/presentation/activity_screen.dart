import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../domain/activity.dart';

class ActivityScreen extends StatefulWidget {
  const ActivityScreen({super.key});

  @override
  State<ActivityScreen> createState() => _ActivityScreenState();
}

class _ActivityScreenState extends State<ActivityScreen> {
  Future<List<ActivityEvent>>? _future;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _future ??= AppScope.of(context).activity.recent();
  }

  @override
  Widget build(BuildContext context) {
    final palette = Palette.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Activity')),
      body: FutureBuilder(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.hasError) return const StateMessage(icon: Icons.error_outline, title: 'Activity unavailable', body: 'The feed could not be loaded.');
          final events = snapshot.data;
          if (events == null) return const Center(child: CircularProgressIndicator());
          return PageBody(children: [
            const SectionHeader('Events', action: DemoBadge()),
            if (events.isEmpty) const Text('No activity yet.'),
            for (final e in events)
              Padding(
                padding: const EdgeInsets.only(bottom: Space.s),
                child: AppCard(
                  child: Row(children: [
                    Icon(e.kind == ActivityKind.warning ? Icons.warning_rounded : Icons.info_outline, color: e.kind == ActivityKind.warning ? palette.bad : palette.muted),
                    const SizedBox(width: Space.m),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(e.title, style: Theme.of(context).textTheme.titleSmall),
                        Text('${e.detail} · ${e.at.toIso8601String().substring(0, 10)}', style: Theme.of(context).textTheme.bodySmall),
                      ]),
                    ),
                  ]),
                ),
              ),
            const SectionHeader('Notifications'),
            const Text('Notifications are not set up yet. These choices will work once the Nexus backend can send them.'),
            const SizedBox(height: Space.s),
            AppCard(
              padding: EdgeInsets.zero,
              child: Column(children: [
                for (final label in const ['Refresh failures', 'Source disconnections', 'Important metric changes', 'Security events'])
                  SwitchListTile(title: Text(label), value: false, onChanged: null),
              ]),
            ),
          ]);
        },
      ),
    );
  }
}
