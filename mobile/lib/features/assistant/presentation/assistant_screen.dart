import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../../dashboards/application/library_controller.dart';
import '../../connections/presentation/connections_screen.dart';
import '../../devmcp/presentation/dev_chat_view.dart';

class AssistantScreen extends StatefulWidget {
  const AssistantScreen({super.key});

  @override
  State<AssistantScreen> createState() => _AssistantScreenState();
}

class _AssistantScreenState extends State<AssistantScreen> {
  @override
  Widget build(BuildContext context) {
    final scope = AppScope.of(context);
    final session = scope.devSession, chat = scope.devChat;
    // Signed in with a real account: there is no chat in this app. The way to use Claude is Claude Desktop, so that is what this tab says.
    // The scripted TEST provider chat (a developer tool of debug builds) is only offered to a development pairing, never to a signed-in person.
    if (session != null && chat != null) {
      return ListenableBuilder(
        listenable: Listenable.merge([session, ?scope.auth]),
        builder: (context, _) {
          if (session.viaOAuth || (scope.auth?.signedIn ?? false)) return const ClaudeDesktopGuide();
          return Scaffold(
            appBar: AppBar(title: const Text('Assistant')),
            body: DevChatView(
              session: session,
              chat: chat,
              contextBar: DashboardContextBar(library: scope.library),
            ),
          );
        },
      );
    }
    return Scaffold(
      appBar: AppBar(title: const Text('Assistant')),
      body: Column(
        children: [
          Expanded(
            child: PageBody(
              children: [
                AppCard(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          const IconTile(Icons.auto_awesome_rounded, size: 44),
                          const SizedBox(width: Space.m),
                          Expanded(child: Text('Nexus Assistant', style: Theme.of(context).textTheme.titleMedium)),
                          const StatusPill('Not connected', icon: Icons.lock_outline_rounded),
                        ],
                      ),
                      const SizedBox(height: Space.m),
                      Text(scope.assistant.unavailableReason, style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted)),
                    ],
                  ),
                ),
                const SectionHeader('Which dashboard'),
                ListenableBuilder(
                  listenable: scope.library,
                  builder: (context, _) => Wrap(
                    spacing: Space.s,
                    runSpacing: Space.s,
                    children: [
                      for (final d in scope.library.all) ChoiceChip(label: Text(d.title), selected: scope.library.selectedId == d.id, onSelected: (on) => scope.library.select(on ? d.id : null)),
                    ],
                  ),
                ),
                const SectionHeader('What you will be able to ask'),
                for (final example in const ['Show me this month’s revenue.', 'Compare this month with the previous month.', 'Why did revenue decrease?', 'Add a chart showing performance by region.'])
                  Padding(
                    padding: const EdgeInsets.only(bottom: Space.s),
                    child: AppCard(
                      child: Row(
                        children: [
                          Icon(Icons.chat_bubble_outline_rounded, size: 18, color: Palette.of(context).muted),
                          const SizedBox(width: Space.m),
                          Expanded(child: Text(example, style: Theme.of(context).textTheme.bodyMedium)),
                        ],
                      ),
                    ),
                  ),
                const SizedBox(height: Space.s),
                const NoticeBar(icon: Icons.verified_user_outlined, tone: Tone.accent, text: 'Changes to a dashboard will always wait for your approval.'),
              ],
            ),
          ),
          ActionBar(
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    key: const ValueKey('assistant-input'),
                    enabled: scope.assistant.available,
                    decoration: const InputDecoration(hintText: 'Ask Claude in Claude Desktop'),
                  ),
                ),
                const SizedBox(width: Space.s),
                const IconButton.filled(tooltip: 'Send', onPressed: null, icon: Icon(Icons.arrow_upward_rounded)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// What a signed-in person sees on the Assistant tab: how to get a dashboard made by Claude, and that the approval is theirs, here. No chat, no status it
/// cannot know, nothing sent anywhere: it only explains, and opens the Claude connection screen.
class ClaudeDesktopGuide extends StatelessWidget {
  const ClaudeDesktopGuide({super.key});

  static const steps = <String>[
    'Open Claude Desktop on your computer.',
    'Connect Nexus to Claude: in Claude, open Settings, then Connectors, and add Nexus. Then allow it here, under Account > Claude connection.',
    'If your dashboard needs data, attach your CSV files in Claude Desktop.',
    'Ask Claude to prepare a dashboard proposal.',
    'Come back to this app. The proposal waits for you on Home and in Library. Review it, then approve it here.',
  ];

  @override
  Widget build(BuildContext context) {
    final scope = AppScope.of(context);
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Assistant')),
      body: PageBody(
        key: const ValueKey('assistant-guide'),
        children: [
          AppCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const IconTile(Icons.auto_awesome_rounded, size: 44),
                    const SizedBox(width: Space.m),
                    Expanded(child: Text('Ask Claude in Claude Desktop', style: theme.textTheme.titleMedium)),
                  ],
                ),
                const SizedBox(height: Space.m),
                Text(
                  'There is no chat in this app. Claude works in Claude Desktop and sends you dashboards to review here.',
                  key: const ValueKey('assistant-guide-intro'),
                  style: theme.textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted),
                ),
              ],
            ),
          ),
          const SectionHeader('How it works'),
          for (final (i, step) in steps.indexed)
            Padding(
              padding: const EdgeInsets.only(bottom: Space.s),
              child: AppCard(
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    CircleAvatar(radius: 14, child: Text('${i + 1}', style: theme.textTheme.labelLarge)),
                    const SizedBox(width: Space.m),
                    Expanded(
                      child: Text(step, key: ValueKey('assistant-guide-step-${i + 1}'), style: theme.textTheme.bodyMedium),
                    ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: Space.s),
          const NoticeBar(
            key: ValueKey('assistant-guide-approval'),
            icon: Icons.verified_user_outlined,
            tone: Tone.accent,
            text: 'Claude proposes dashboards. You approve them here in Nexus. Claude cannot approve or save anything for you.',
          ),
          if (scope.connections != null) ...[
            const SizedBox(height: Space.m),
            FilledButton.tonalIcon(
              key: const ValueKey('assistant-open-connection'),
              onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ConnectionsScreen(controller: scope.connections!))),
              icon: const Icon(Icons.link_rounded),
              label: const Text('Open Claude connection'),
            ),
          ],
        ],
      ),
    );
  }
}

/// "Which dashboard is this conversation about?": shows the selection and lets the person change it. UI state only.
class DashboardContextBar extends StatelessWidget {
  const DashboardContextBar({super.key, required this.library});
  final LibraryController library;

  Future<void> _pick(BuildContext context) => showModalBottomSheet<void>(
    context: context,
    builder: (context) => SafeArea(
      child: ListenableBuilder(
        listenable: library,
        builder: (context, _) => ListView(
          shrinkWrap: true,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.l, 0, Space.l, Space.s),
              child: Text('Dashboard for this conversation', style: Theme.of(context).textTheme.titleMedium),
            ),
            if (library.all.isEmpty) const ListTile(title: Text('No dashboards are available.')),
            for (final d in library.all)
              ListTile(
                key: ValueKey('pick-${d.id}'),
                title: Text(d.title),
                subtitle: Text(d.live ? 'Dev backend · synthetic' : 'Bundled demo'),
                trailing: library.selectedId == d.id ? Icon(Icons.check_circle_rounded, color: Palette.of(context).accent) : null,
                onTap: () {
                  library.select(d.id);
                  Navigator.pop(context);
                },
              ),
            ListTile(
              key: const ValueKey('pick-none'),
              title: const Text('No dashboard'),
              onTap: () {
                library.select(null);
                Navigator.pop(context);
              },
            ),
          ],
        ),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: library,
    builder: (context, _) {
      final c = library.context;
      return Padding(
        padding: const EdgeInsets.symmetric(horizontal: Space.l, vertical: Space.xs),
        child: Row(
          children: [
            Icon(Icons.space_dashboard_outlined, size: 18, color: Palette.of(context).muted),
            const SizedBox(width: Space.s),
            Expanded(
              child: Text(
                c == null ? 'No dashboard selected' : '${c.title} · ${c.live ? 'dev backend' : 'bundled demo'}',
                key: const ValueKey('chat-context'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
            TextButton(key: const ValueKey('chat-context-change'), onPressed: () => _pick(context), child: const Text('Change')),
          ],
        ),
      );
    },
  );
}
