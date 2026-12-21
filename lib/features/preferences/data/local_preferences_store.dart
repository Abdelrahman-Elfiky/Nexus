/// [PreferencesStore] on `shared_preferences`: ordinary app-private storage, NOT encrypted.
/// Only non-sensitive UI settings may go here.
library;

import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../domain/preferences_store.dart';

class LocalPreferencesStore implements PreferencesStore {
  LocalPreferencesStore({this.scope = demoScope}) {
    if (!RegExp(r'^[A-Za-z0-9_.-]{1,128}$').hasMatch(scope)) throw ArgumentError.value(scope, 'scope', 'not an opaque ID');
  }

  final String scope;
  final _prefs = SharedPreferencesAsync();

  /// The theme belongs to the device; favorites belong to a scope.
  static const themeKey = 'nexus.v1.theme';
  String get favoritesKey => 'nexus.v1.favorites.$scope';

  @override
  Future<ThemeMode> readTheme() async {
    try {
      return ThemeMode.values.asNameMap()[await _prefs.getString(themeKey)] ?? ThemeMode.system;
    } catch (_) {
      return ThemeMode.system;
    }
  }

  @override
  Future<void> writeTheme(ThemeMode theme) async {
    try {
      await _prefs.setString(themeKey, theme.name);
    } catch (_) {
      // Losing a preference must not disturb the app.
    }
  }

  @override
  Future<Set<String>> readFavorites() async {
    try {
      return validFavorites(await _prefs.getStringList(favoritesKey) ?? const []);
    } on TypeError {
      // Something that is not a list sits under our key: there are no favorites to protect.
      // Any other failure is passed on.
      return {};
    }
  }

  @override
  Future<void> writeFavorites(Set<String> ids) async {
    try {
      await _prefs.setStringList(favoritesKey, validFavorites(ids).toList());
    } catch (_) {
      // As above.
    }
  }
}
