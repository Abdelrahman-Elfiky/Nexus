import 'package:flutter/foundation.dart' show kDebugMode;
import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../design/components.dart';
import '../data/switching_dashboard_repository.dart';

/// Says where the dashboards on screen come from, so the bundled demo is never taken for live backend content.
class SourceBanner extends StatelessWidget {
  const SourceBanner({super.key});

  @override
  Widget build(BuildContext context) {
    final scope = AppScope.of(context);
    final session = scope.devSession, repo = scope.dashboards;
    if (session == null || repo is! SwitchingDashboardRepository) return const SizedBox.shrink();
    return ListenableBuilder(
      listenable: session,
      builder: (context, _) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
        child: repo.live
            ? NoticeBar(
                key: const ValueKey('source-live'),
                icon: Icons.cloud_done_outlined,
                tone: Tone.good,
                text:
                    '${kDebugMode ? 'Live from the development backend (synthetic data).' : 'Live from your Nexus workspace.'}${repo.skipped > 0 ? ' ${repo.skipped} dashboard(s) could not be read by this app.' : ''}',
              )
            : const NoticeBar(
                key: ValueKey('source-demo'),
                icon: Icons.inventory_2_outlined,
                text: 'Bundled demo data, not from the backend. Pair the development backend under Account to see its dashboards.',
              ),
      ),
    );
  }
}
