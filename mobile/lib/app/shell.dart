import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../design/tokens.dart';
import 'shell_nav.dart';
import '../features/account/presentation/account_screen.dart';
import '../features/activity/presentation/activity_screen.dart';
import '../features/assistant/presentation/assistant_screen.dart';
import '../features/dashboards/presentation/library_screen.dart';
import '../features/overview/presentation/overview_screen.dart';

const _destinations = [
  (Icons.home_outlined, Icons.home_rounded, 'Home'),
  (Icons.dashboard_outlined, Icons.dashboard_rounded, 'Library'),
  (Icons.auto_awesome_outlined, Icons.auto_awesome, 'Assistant'),
  (Icons.notifications_none_rounded, Icons.notifications_rounded, 'Activity'),
  (Icons.person_outline_rounded, Icons.person_rounded, 'Account'),
];

/// Bottom bar on phones, side rail on wider screens. Each tab keeps its state.
class AppShell extends StatefulWidget {
  const AppShell({super.key});

  @override
  State<AppShell> createState() => _AppShellState();
}

class _AppShellState extends State<AppShell> {
  int _index = 0;

  void _go(int i) {
    // Otherwise the search keyboard stays open over the next tab, or comes back later.
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() => _index = i);
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= Breakpoint.medium;
    final tabs = _Tabs(
      index: _index,
      children: [
        OverviewScreen(onShowLibrary: () => _go(1), onShowActivity: () => _go(3)),
        const LibraryScreen(),
        const AssistantScreen(),
        const ActivityScreen(),
        const AccountScreen(),
      ],
    );
    final pages = ShellNav(openAccount: () => _go(4), child: tabs);
    // Back on another tab returns to Home. On Home the app asks to leave itself (MainActivity
    // then backgrounds it): left to Android's default, the activity is destroyed with its state.
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        if (_index == 0) {
          SystemNavigator.pop();
        } else {
          _go(0);
        }
      },
      child: Scaffold(
        body: wide
            ? Row(
                children: [
                  NavigationRail(
                    selectedIndex: _index,
                    onDestinationSelected: _go,
                    labelType: NavigationRailLabelType.all,
                    destinations: [for (final (icon, on, label) in _destinations) NavigationRailDestination(icon: Icon(icon), selectedIcon: Icon(on), label: Text(label))],
                  ),
                  VerticalDivider(width: 1, color: Palette.of(context).outline),
                  Expanded(child: pages),
                ],
              )
            : pages,
        bottomNavigationBar: wide
            ? null
            : DecoratedBox(
                decoration: BoxDecoration(
                  border: Border(top: BorderSide(color: Palette.of(context).outline)),
                ),
                child: NavigationBar(
                  selectedIndex: _index,
                  onDestinationSelected: _go,
                  destinations: [for (final (icon, on, label) in _destinations) NavigationDestination(icon: Icon(icon), selectedIcon: Icon(on), label: label)],
                ),
              ),
      ),
    );
  }
}

/// An [IndexedStack] (every tab keeps its state) whose content fades in briefly when the tab changes.
class _Tabs extends StatefulWidget {
  const _Tabs({required this.index, required this.children});
  final int index;
  final List<Widget> children;

  @override
  State<_Tabs> createState() => _TabsState();
}

class _TabsState extends State<_Tabs> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: Motion.base, value: 1);

  @override
  void didUpdateWidget(_Tabs old) {
    super.didUpdateWidget(old);
    if (old.index != widget.index) _c.forward(from: 0.35);
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FadeTransition(
    opacity: CurvedAnimation(parent: _c, curve: Motion.curve),
    child: IndexedStack(index: widget.index, children: widget.children),
  );
}
