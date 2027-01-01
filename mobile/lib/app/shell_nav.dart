import 'package:flutter/widgets.dart';

/// Lets a screen inside a tab send the person to another tab (for example to Account, to sign in again) without knowing the shell.
class ShellNav extends InheritedWidget {
  const ShellNav({super.key, required this.openAccount, required super.child});
  final VoidCallback openAccount;

  static ShellNav? maybeOf(BuildContext context) => context.dependOnInheritedWidgetOfExactType<ShellNav>();

  @override
  bool updateShouldNotify(ShellNav oldWidget) => false;
}
