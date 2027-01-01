import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../core/failure_text.dart';
import '../../../core/load_state.dart';
import '../../../design/load_failure.dart';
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
    _future ??= _start();
  }

  Future<List<ActivityEvent>> _start() => AppScope.of(context).activity.recent()..ignore();

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Activity')),
      body: FutureBuilder(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            final error = snapshot.error;
            return LoadFailureState(
              offline: error is OfflineException,
              needsSignIn: failureNeedsSignIn(error),
              title: 'Activity unavailable',
              message: failureText(error, fallback: 'The feed could not be loaded.'),
              onRetry: () => setState(() {
                _future = _start();
              }),
            );
          }
          final events = snapshot.data;
          if (events == null) return const LoadingState(label: 'Loading activity', cards: 2);
          // Signed in to a live backend: the bundled sample events are never shown as if they were this customer's activity.
          final liveSession = AppScope.of(context).devSession;
          if (liveSession != null && liveSession.connected) {
            return const StateMessage(
              icon: Icons.notifications_none_rounded,
              title: 'No live activity yet',
              body: 'A live activity feed is not available in this version. Your dashboards and proposals are under Dashboards.',
            );
          }
          return PageBody(
            children: [
              const SectionHeader('Events', action: DemoBadge()),
              if (events.isEmpty) const StateMessage(icon: Icons.notifications_none_rounded, title: 'No activity yet', body: 'Refreshes, approvals and alerts will appear here.'),
              for (final e in events)
                Padding(
                  padding: const EdgeInsets.only(bottom: Space.s),
                  child: AppCard(
                    child: Row(
                      children: [
                        IconTile(e.kind == ActivityKind.warning ? Icons.warning_rounded : Icons.info_outline_rounded, tone: e.kind == ActivityKind.warning ? Tone.warn : Tone.neutral, size: 36),
                        const SizedBox(width: Space.m),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(e.title, style: Theme.of(context).textTheme.titleSmall),
                              Text('${e.detail} · ${e.at.toIso8601String().substring(0, 10)}', style: Theme.of(context).textTheme.bodySmall),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              const SectionHeader('Notifications'),
              const NoticeBar(icon: Icons.notifications_off_outlined, text: 'Notifications are not set up yet. These choices will work once the Nexus backend can send them.'),
              const SizedBox(height: Space.m),
              AppCard(
                padding: EdgeInsets.zero,
                child: Column(
                  children: [
                    for (final label in const ['Refresh failures', 'Source disconnections', 'Important metric changes', 'Security events'])
                      SwitchListTile(title: Text(label), value: false, onChanged: null),
                  ],
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}
