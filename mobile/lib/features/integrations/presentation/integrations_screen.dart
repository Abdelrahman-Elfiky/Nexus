import 'package:material_ui/material_ui.dart';

import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../domain/integration.dart';

class IntegrationsScreen extends StatelessWidget {
  const IntegrationsScreen({super.key});

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Integrations')),
        body: PageBody(children: [
          const Text('Nothing is connected. This build cannot connect to any source.'),
          const SizedBox(height: Space.m),
          for (final i in plannedIntegrations)
            Padding(
              padding: const EdgeInsets.only(bottom: Space.s),
              child: AppCard(
                child: Row(children: [
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(i.name, style: Theme.of(context).textTheme.titleSmall),
                      Text(i.summary, style: Theme.of(context).textTheme.bodySmall),
                    ]),
                  ),
                  const SizedBox(width: Space.s),
                  Text('Not available yet', style: Theme.of(context).textTheme.labelMedium?.copyWith(color: Palette.of(context).muted)),
                ]),
              ),
            ),
        ]),
      );
}
