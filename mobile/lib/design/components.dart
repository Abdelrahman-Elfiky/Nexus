/// Shared building blocks of the Nexus design system. Screens compose these; they do not restyle Material widgets themselves.
library;

import 'package:material_ui/material_ui.dart';

import 'tokens.dart';

/// How a card, pill or icon tile is tinted. Colour is a hint, never the only signal: each use also carries an icon or words.
enum Tone { neutral, accent, good, warn, bad }

({Color fg, Color bg}) toneColors(Palette p, Tone tone) => switch (tone) {
  Tone.neutral => (fg: p.muted, bg: p.subtle),
  Tone.accent => (fg: p.accent, bg: p.accentSoft),
  Tone.good => (fg: p.good, bg: p.goodSoft),
  Tone.warn => (fg: p.warn, bg: p.warnSoft),
  Tone.bad => (fg: p.bad, bg: p.badSoft),
};

/// The standard surface: a hairline border, soft depth in light mode, and a quiet press response when it is tappable.
class AppCard extends StatefulWidget {
  const AppCard({super.key, required this.child, this.onTap, this.padding = const EdgeInsets.all(Space.l), this.highlight = false, this.semanticLabel});
  final Widget child;
  final VoidCallback? onTap;
  final EdgeInsets padding;

  /// Tints the card with the accent: used for what needs the person's decision (an approval waiting).
  final bool highlight;
  final String? semanticLabel;

  @override
  State<AppCard> createState() => _AppCardState();
}

class _AppCardState extends State<AppCard> {
  bool _down = false;

  void _press(bool down) {
    if (widget.onTap != null && _down != down) setState(() => _down = down);
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final radius = BorderRadius.circular(Corner.l);
    final body = Padding(padding: widget.padding, child: widget.child);
    final surface = Material(
      color: widget.highlight ? p.accentSoft : p.card,
      shape: RoundedRectangleBorder(
        borderRadius: radius,
        side: BorderSide(color: widget.highlight ? p.accent.withValues(alpha: 0.28) : p.outline),
      ),
      clipBehavior: Clip.antiAlias,
      child: widget.onTap == null ? body : InkWell(onTap: widget.onTap, borderRadius: radius, child: body),
    );
    Widget card = DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: radius,
        boxShadow: [BoxShadow(color: p.shadow, blurRadius: 14, offset: const Offset(0, 4))],
      ),
      child: surface,
    );
    if (widget.onTap != null) {
      card = Listener(
        onPointerDown: (_) => _press(true),
        onPointerUp: (_) => _press(false),
        onPointerCancel: (_) => _press(false),
        child: AnimatedScale(scale: _down ? 0.985 : 1, duration: Motion.fast, curve: Motion.curve, child: card),
      );
    }
    return widget.semanticLabel == null ? card : Semantics(container: true, label: widget.semanticLabel, child: card);
  }
}

/// A rounded square holding one icon: the leading mark of rows and cards.
class IconTile extends StatelessWidget {
  const IconTile(this.icon, {super.key, this.tone = Tone.accent, this.size = 40});
  final IconData icon;
  final Tone tone;
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = toneColors(Palette.of(context), tone);
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: c.bg, borderRadius: BorderRadius.circular(size * 0.3)),
      child: Icon(icon, size: size * 0.52, color: c.fg),
    );
  }
}

/// A small label with an optional icon or dot: status, provenance, counts.
class StatusPill extends StatelessWidget {
  const StatusPill(this.label, {super.key, this.tone = Tone.neutral, this.icon, this.dot = false});
  final String label;
  final Tone tone;
  final IconData? icon;
  final bool dot;

  @override
  Widget build(BuildContext context) {
    final c = toneColors(Palette.of(context), tone);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Space.s + 1, vertical: 3),
      decoration: BoxDecoration(color: c.bg, borderRadius: BorderRadius.circular(Corner.pill)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (dot) ...[
            Container(
              width: 6,
              height: 6,
              decoration: BoxDecoration(color: c.fg, shape: BoxShape.circle),
            ),
            const SizedBox(width: 5),
          ] else if (icon != null) ...[
            Icon(icon, size: 13, color: c.fg),
            const SizedBox(width: 4),
          ],
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.labelSmall?.copyWith(color: c.fg),
            ),
          ),
        ],
      ),
    );
  }
}

/// Marks content that is synthetic or not from a live source, wherever it appears.
class DemoBadge extends StatelessWidget {
  const DemoBadge({super.key, this.label = 'DEMO DATA'});
  final String label;

  @override
  Widget build(BuildContext context) => StatusPill(label, tone: label.startsWith('DEMO') ? Tone.neutral : Tone.accent, dot: true);
}

class SectionHeader extends StatelessWidget {
  const SectionHeader(this.title, {super.key, this.action, this.subtitle});
  final String title;
  final String? subtitle;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(0, Space.xl, 0, Space.s),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Semantics(header: true, child: Text(title, style: theme.textTheme.titleMedium)),
                if (subtitle != null) Text(subtitle!, style: theme.textTheme.bodySmall),
              ],
            ),
          ),
          ?action,
        ],
      ),
    );
  }
}

/// Centered explanation for empty, offline, error and unavailable states.
class StateMessage extends StatelessWidget {
  const StateMessage({super.key, required this.icon, required this.title, required this.body, this.actionLabel, this.onAction, this.tone, this.secondaryLabel, this.onSecondary});
  final IconData icon;
  final String title;
  final String body;
  final String? actionLabel;
  final VoidCallback? onAction;
  final String? secondaryLabel;
  final VoidCallback? onSecondary;

  /// Defaults to accent; error states pass [Tone.bad], offline ones [Tone.warn].
  final Tone? tone;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tone = this.tone ?? (icon == Icons.error_outline ? Tone.bad : (icon == Icons.cloud_off ? Tone.warn : Tone.accent));
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(Space.xxl),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 360),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              IconTile(icon, tone: tone, size: 64),
              const SizedBox(height: Space.l),
              Text(title, style: theme.textTheme.titleLarge, textAlign: TextAlign.center),
              const SizedBox(height: Space.s),
              Text(
                body,
                style: theme.textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted),
                textAlign: TextAlign.center,
              ),
              if (actionLabel != null) ...[const SizedBox(height: Space.xl), FilledButton.tonal(onPressed: onAction, child: Text(actionLabel!))],
              if (secondaryLabel != null) TextButton(onPressed: onSecondary, child: Text(secondaryLabel!)),
            ],
          ),
        ),
      ),
    );
  }
}

/// An inline notice above content that is still shown (stale, offline, provenance).
class NoticeBar extends StatelessWidget {
  const NoticeBar({super.key, required this.icon, required this.text, this.tone = Tone.neutral});
  final IconData icon;
  final String text;
  final Tone tone;

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final c = toneColors(p, tone);
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: Space.m + 2, vertical: Space.m),
      decoration: BoxDecoration(color: c.bg, borderRadius: BorderRadius.circular(Corner.m)),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 18, color: tone == Tone.neutral ? p.muted : c.fg),
          const SizedBox(width: Space.m),
          Expanded(
            child: Text(text, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: p.ink, height: 1.35)),
          ),
        ],
      ),
    );
  }
}

/// Page padding with a readable maximum width.
class PageBody extends StatelessWidget {
  const PageBody({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.fromLTRB(Space.l, Space.xs, Space.l, Space.huge),
    children: [
      for (final child in children)
        Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 720),
            child: SizedBox(width: double.infinity, child: child),
          ),
        ),
    ],
  );
}

/// A large page title with an optional small line above it.
class PageTitle extends StatelessWidget {
  const PageTitle(this.title, {super.key, this.eyebrow, this.trailing});
  final String title;
  final String? eyebrow;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.only(top: Space.s, bottom: Space.m),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (eyebrow != null) Text(eyebrow!, style: theme.textTheme.labelMedium?.copyWith(color: Palette.of(context).muted)),
                Semantics(header: true, child: Text(title, style: theme.textTheme.headlineMedium)),
              ],
            ),
          ),
          ?trailing,
        ],
      ),
    );
  }
}

/// One row of a [ListGroup]: a leading icon tile, a title with an optional second line, and a trailing widget (a chevron by default).
class GroupTile extends StatelessWidget {
  const GroupTile({super.key, required this.icon, required this.title, this.subtitle, this.trailing, this.onTap, this.tone = Tone.accent});
  final IconData icon;
  final String title;
  final String? subtitle;
  final Widget? trailing;
  final VoidCallback? onTap;
  final Tone tone;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return InkWell(
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: kTouchTarget + Space.l),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: Space.l, vertical: Space.m),
          child: Row(
            children: [
              IconTile(icon, tone: tone, size: 36),
              const SizedBox(width: Space.m + 2),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: theme.textTheme.titleSmall),
                    if (subtitle != null) Text(subtitle!, style: theme.textTheme.bodySmall),
                  ],
                ),
              ),
              if (trailing != null) trailing! else if (onTap != null) Icon(Icons.chevron_right_rounded, color: Palette.of(context).muted),
            ],
          ),
        ),
      ),
    );
  }
}

/// A card of rows separated by hairlines (settings, lists).
class ListGroup extends StatelessWidget {
  const ListGroup({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => AppCard(
    padding: EdgeInsets.zero,
    child: Column(
      children: [
        for (var i = 0; i < children.length; i++) ...[if (i > 0) Divider(indent: Space.l + 36 + Space.m + 2), children[i]],
      ],
    ),
  );
}

/// A headline figure: a small label, a large tabular number, and where it comes from.
class KpiTile extends StatelessWidget {
  const KpiTile({super.key, required this.label, required this.value, this.caption});
  final String label;
  final String value;
  final String? caption;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final p = Palette.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          style: theme.textTheme.labelMedium?.copyWith(color: p.muted),
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
        ),
        const SizedBox(height: Space.xs),
        FittedBox(
          fit: BoxFit.scaleDown,
          alignment: Alignment.centerLeft,
          child: Text(value, style: theme.textTheme.displaySmall),
        ),
        if (caption != null) ...[const SizedBox(height: Space.xs), Text(caption!, style: theme.textTheme.bodySmall, maxLines: 1, overflow: TextOverflow.ellipsis)],
      ],
    );
  }
}

/// A card for one dashboard component: title, optional description, an optional action, then the content.
class WidgetCard extends StatelessWidget {
  const WidgetCard({super.key, this.title, this.description, this.action, required this.child});
  final String? title;
  final String? description;
  final Widget? action;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (title != null || action != null)
            Row(
              children: [
                Expanded(child: Text(title ?? '', style: theme.textTheme.titleSmall)),
                ?action,
              ],
            ),
          if (description != null)
            Padding(
              padding: const EdgeInsets.only(top: Space.xxs),
              child: Text(description!, style: theme.textTheme.bodySmall),
            ),
          if (title != null || description != null || action != null) const SizedBox(height: Space.m),
          child,
        ],
      ),
    );
  }
}

/// A sticky bar at the bottom of a screen for the decision it asks for.
class ActionBar extends StatelessWidget {
  const ActionBar({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: p.card,
        border: Border(top: BorderSide(color: p.outline)),
        boxShadow: [BoxShadow(color: p.shadow, blurRadius: 18, offset: const Offset(0, -4))],
      ),
      child: SafeArea(
        top: false,
        child: Padding(padding: const EdgeInsets.fromLTRB(Space.l, Space.m, Space.l, Space.m), child: child),
      ),
    );
  }
}

/// A calm placeholder block that breathes while something loads. It never moves anything: it only changes colour.
class Skeleton extends StatefulWidget {
  const Skeleton({super.key, this.width, this.height = 14, this.radius = Corner.xs});
  final double? width;
  final double height;
  final double radius;

  @override
  State<Skeleton> createState() => _SkeletonState();
}

class _SkeletonState extends State<Skeleton> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1100))..repeat(reverse: true);

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return AnimatedBuilder(
      animation: _c,
      builder: (context, _) => Container(
        width: widget.width,
        height: widget.height,
        decoration: BoxDecoration(color: Color.lerp(p.subtle, p.outline, Curves.easeInOut.transform(_c.value)), borderRadius: BorderRadius.circular(widget.radius)),
      ),
    );
  }
}

/// A page-sized loading state: a title line and a few card outlines, in the shape of the content that is coming.
class LoadingState extends StatelessWidget {
  const LoadingState({super.key, this.cards = 3, this.label = 'Loading'});
  final int cards;
  final String label;

  @override
  Widget build(BuildContext context) => Semantics(
    label: label,
    liveRegion: true,
    child: ExcludeSemantics(
      child: PageBody(
        children: [
          const Padding(
            padding: EdgeInsets.only(top: Space.s, bottom: Space.l),
            child: Skeleton(width: 160, height: 28, radius: Corner.s),
          ),
          for (var i = 0; i < cards; i++)
            const Padding(
              padding: EdgeInsets.only(bottom: Space.m),
              child: AppCard(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Skeleton(width: 140, height: 16),
                    SizedBox(height: Space.m),
                    Skeleton(height: 12),
                    SizedBox(height: Space.s),
                    Skeleton(width: 220, height: 12),
                  ],
                ),
              ),
            ),
        ],
      ),
    ),
  );
}

/// A small spinner for the inside of a button or a row.
class InlineSpinner extends StatelessWidget {
  const InlineSpinner({super.key, this.size = 18});
  final double size;

  @override
  Widget build(BuildContext context) => SizedBox(width: size, height: size, child: const CircularProgressIndicator(strokeWidth: 2));
}
