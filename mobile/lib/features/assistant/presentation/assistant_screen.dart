import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';

class AssistantScreen extends StatefulWidget {
  const AssistantScreen({super.key});

  @override
  State<AssistantScreen> createState() => _AssistantScreenState();
}

class _AssistantScreenState extends State<AssistantScreen> {
  String? _dashboard;

  @override
  Widget build(BuildContext context) {
    final scope = AppScope.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Assistant')),
      body: Column(children: [
        Expanded(
          child: PageBody(children: [
            AppCard(
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Icon(Icons.lock_outline),
                const SizedBox(width: Space.m),
                Expanded(child: Text(scope.assistant.unavailableReason)),
              ]),
            ),
            const SectionHeader('Which dashboard'),
            ListenableBuilder(
              listenable: scope.library,
              builder: (context, _) => Wrap(spacing: Space.s, runSpacing: Space.s, children: [
                for (final d in scope.library.all) ChoiceChip(label: Text(d.title), selected: _dashboard == d.id, onSelected: (on) => setState(() => _dashboard = on ? d.id : null)),
              ]),
            ),
            const SectionHeader('What you will be able to ask'),
            for (final example in const ['Show me this month’s revenue.', 'Compare this month with the previous month.', 'Why did revenue decrease?', 'Add a chart showing performance by region.'])
              Padding(padding: const EdgeInsets.only(bottom: Space.s), child: AppCard(child: Text(example, style: TextStyle(color: Palette.of(context).muted)))),
            const SizedBox(height: Space.s),
            const Text('Changes to a dashboard will always wait for your approval.'),
          ]),
        ),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.all(Space.m),
            child: Row(children: [
              Expanded(child: TextField(key: const ValueKey('assistant-input'), enabled: scope.assistant.available, decoration: const InputDecoration(hintText: 'Assistant not connected', border: OutlineInputBorder(), isDense: true))),
              const SizedBox(width: Space.s),
              const IconButton.filled(tooltip: 'Send', onPressed: null, icon: Icon(Icons.arrow_upward)),
            ]),
          ),
        ),
      ]),
    );
  }
}
