import 'package:material_ui/material_ui.dart';

import '../../../design/tokens.dart';

/// Horizontal scrolling that shows itself: when the child is wider than the space,
/// there is a scrollbar, a fade on the side with more content and a short hint.
class SidewaysScroll extends StatefulWidget {
  const SidewaysScroll({super.key, required this.child});
  final Widget child;

  @override
  State<SidewaysScroll> createState() => _SidewaysScrollState();
}

class _SidewaysScrollState extends State<SidewaysScroll> {
  final _controller = ScrollController();
  bool _more = false, _before = false, _scrollable = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  bool _measure(ScrollMetrics m) {
    if (m.axis != Axis.horizontal) return false;
    final next = (m.extentAfter > 0.5, m.extentBefore > 0.5, m.maxScrollExtent > 0.5);
    if (next != (_more, _before, _scrollable)) {
      setState(() {
        _more = next.$1;
        _before = next.$2;
        _scrollable = next.$3;
      });
    }
    return false;
  }

  Widget _fade(BuildContext context, {required bool right}) {
    final color = Palette.of(context).card;
    return Positioned(
      top: 0,
      bottom: 0,
      left: right ? null : 0,
      right: right ? 0 : null,
      width: Space.xxl,
      child: IgnorePointer(
        child: DecoratedBox(
          key: ValueKey(right ? 'more-right' : 'more-left'),
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: right ? Alignment.centerLeft : Alignment.centerRight,
              end: right ? Alignment.centerRight : Alignment.centerLeft,
              colors: [color.withValues(alpha: 0), color],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Stack(
        children: [
          NotificationListener<ScrollMetricsNotification>(
            onNotification: (n) => _measure(n.metrics),
            child: NotificationListener<ScrollUpdateNotification>(
              onNotification: (n) => _measure(n.metrics),
              child: Scrollbar(
                controller: _controller,
                thumbVisibility: true,
                child: SingleChildScrollView(
                  controller: _controller,
                  scrollDirection: Axis.horizontal,
                  // Room for the scrollbar, so it does not cover the last row.
                  padding: const EdgeInsets.only(bottom: Space.m),
                  child: widget.child,
                ),
              ),
            ),
          ),
          if (_before) _fade(context, right: false),
          if (_more) _fade(context, right: true),
        ],
      ),
      if (_scrollable)
        Padding(
          padding: const EdgeInsets.only(top: Space.xs),
          child: Text('Swipe sideways to see all columns', style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Palette.of(context).muted)),
        ),
    ],
  );
}
