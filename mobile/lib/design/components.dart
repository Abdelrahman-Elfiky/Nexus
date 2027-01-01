/// Shared building blocks.
library;

import 'package:material_ui/material_ui.dart';

import 'tokens.dart';

class AppCard extends StatelessWidget {
  const AppCard({super.key, required this.child, this.onTap, this.padding = const EdgeInsets.all(Space.l)});
  final Widget child;
  final VoidCallback? onTap;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) {
    final body = Padding(padding: padding, child: child);
    return Card(clipBehavior: Clip.antiAlias, child: onTap == null ? body : InkWell(onTap: onTap, child: body));
  }
}

class SectionHeader extends StatelessWidget {
  const SectionHeader(this.title, {super.key, this.action});
  final String title;
  final Widget? action;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(0, Space.xl, 0, Space.m),
        child: Row(children: [Expanded(child: Text(title, style: Theme.of(context).textTheme.titleMedium)), ?action]),
      );
}

/// Marks content that is synthetic, wherever it appears.
class DemoBadge extends StatelessWidget {
  const DemoBadge({super.key, this.label = 'DEMO DATA'});
  final String label;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Space.s, vertical: 2),
      decoration: BoxDecoration(color: colors.tertiaryContainer, borderRadius: BorderRadius.circular(Corner.s)),
      child: Text(label, style: Theme.of(context).textTheme.labelSmall?.copyWith(color: colors.onTertiaryContainer, fontWeight: FontWeight.w700)),
    );
  }
}

/// Centered explanation for empty, offline, error and unavailable states.
class StateMessage extends StatelessWidget {
  const StateMessage({super.key, required this.icon, required this.title, required this.body, this.actionLabel, this.onAction});
  final IconData icon;
  final String title;
  final String body;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(Space.xxl),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(icon, size: 44, color: theme.colorScheme.primary),
          const SizedBox(height: Space.l),
          Text(title, style: theme.textTheme.titleMedium, textAlign: TextAlign.center),
          const SizedBox(height: Space.s),
          Text(body, style: theme.textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted), textAlign: TextAlign.center),
          if (actionLabel != null) ...[const SizedBox(height: Space.l), FilledButton.tonal(onPressed: onAction, child: Text(actionLabel!))],
        ]),
      ),
    );
  }
}

/// A thin notice above content that is still shown (stale or offline).
class NoticeBar extends StatelessWidget {
  const NoticeBar({super.key, required this.icon, required this.text});
  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      width: double.infinity,
      color: colors.secondaryContainer,
      padding: const EdgeInsets.symmetric(horizontal: Space.l, vertical: Space.s),
      child: Row(children: [
        Icon(icon, size: 18, color: colors.onSecondaryContainer),
        const SizedBox(width: Space.s),
        Expanded(child: Text(text, style: TextStyle(color: colors.onSecondaryContainer))),
      ]),
    );
  }
}

/// Page padding with a readable maximum width.
class PageBody extends StatelessWidget {
  const PageBody({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => ListView(
        padding: const EdgeInsets.fromLTRB(Space.l, Space.s, Space.l, Space.xxl),
        children: [
          for (final child in children) Center(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 720), child: SizedBox(width: double.infinity, child: child))),
        ],
      );
}
