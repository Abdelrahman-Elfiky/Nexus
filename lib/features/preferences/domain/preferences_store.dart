/// The only things Nexus keeps on the phone: the theme and favorite dashboard IDs.
///
/// Deliberately narrow: there is no generic read or write, and nothing here can take a filter value,
/// a dashboard definition or data. The phone never owns business content; that stays in the cloud.
library;

import 'package:material_ui/material_ui.dart';

/// A fixed placeholder until there is sign-in. This is NOT user or workspace isolation.
/// A real scope must be built from opaque backend IDs, never from names a person can read.
const demoScope = 'demo';

const maxFavorites = 200;

/// The NDS contract's ID shape. Anything else is not a dashboard ID and is not stored.
final _id = RegExp(r'^[a-z0-9][a-z0-9_-]{0,63}$');

Set<String> validFavorites(Iterable<String> ids) => ids.where(_id.hasMatch).toSet().take(maxFavorites).toSet();

abstract interface class PreferencesStore {
  Future<ThemeMode> readTheme();
  Future<void> writeTheme(ThemeMode theme);

  /// Throws when what is saved cannot be read, so that it is not taken for an empty list.
  Future<Set<String>> readFavorites();
  Future<void> writeFavorites(Set<String> ids);
}

/// What is restored before the first screen.
class Preferences {
  const Preferences({this.theme = ThemeMode.system, this.favorites = const {}, this.favoritesRead = true});
  final ThemeMode theme;
  final Set<String> favorites;

  /// False when the saved favorites could not be read. They may still be there, so they must not be overwritten.
  final bool favoritesRead;
}

/// Never fails and never holds up startup for long: whatever cannot be read is the default.
Future<Preferences> loadPreferences(PreferencesStore store, {Duration timeout = const Duration(seconds: 2)}) async {
  Future<T?> read<T>(Future<T> Function() from) async {
    try {
      return await from().timeout(timeout);
    } catch (_) {
      return null;
    }
  }

  final (theme, favorites) = await (read(store.readTheme), read(store.readFavorites)).wait;
  return Preferences(theme: theme ?? ThemeMode.system, favorites: favorites ?? const {}, favoritesRead: favorites != null);
}
