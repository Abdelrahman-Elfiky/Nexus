import 'package:flutter/foundation.dart';

import '../../../core/failure_text.dart';
import '../../../core/load_state.dart';
import '../domain/dashboard_repository.dart';

/// The dashboard list with search, collections and favorites.
class LibraryController extends ChangeNotifier {
  LibraryController(this.repository, {Set<String> favorites = const {}, this.onFavoritesChanged}) : favorites = {...favorites};
  final DashboardRepository repository;
  final void Function(Set<String> ids)? onFavoritesChanged;

  int _loads = 0;
  LoadStatus status = LoadStatus.loading;
  String? message;

  /// The last load failed because the sign-in itself was rejected (not because the backend is down).
  bool needsSignIn = false;
  List<DashboardSummary> all = const [];
  String query = '';
  String? collection;

  /// May name dashboards that are not in [all] right now; those are kept, and not shown.
  final Set<String> favorites;

  /// Which dashboard the person is talking about (UI choice only; it holds an id, never dashboard content). Cleared if that dashboard
  /// is no longer in the list.
  String? selectedId;

  /// Counts finished loads, so a screen can tell that the list was replaced (for example when the source changes).
  int generation = 0;

  DashboardSummary? get selected => all.where((d) => d.id == selectedId).firstOrNull;

  DashboardContext? get context {
    final d = selected;
    return d == null ? null : DashboardContext(id: d.id, title: d.title, live: d.live, sources: d.sources);
  }

  void select(String? id) {
    if (selectedId == id) return;
    selectedId = id;
    notifyListeners();
  }

  /// Filter choices per dashboard, so they are still there when it is reopened.
  final Map<String, Map<String, String>> controls = {};

  Future<void> load() async {
    status = LoadStatus.loading;
    notifyListeners();
    final request = ++_loads;
    try {
      final next = await repository.list();
      if (request != _loads) return;
      all = next;
      status = all.isEmpty ? LoadStatus.empty : LoadStatus.ready;
      message = null;
      needsSignIn = false;
    } on OfflineException catch (e) {
      if (request != _loads) return;
      all = const [];
      status = LoadStatus.offline;
      message = e.message ?? offlineFallback;
      needsSignIn = false;
    } on RepositoryException catch (e) {
      if (request != _loads) return;
      all = const [];
      status = LoadStatus.error;
      message = e.message;
      needsSignIn = e is SessionExpiredException;
    } catch (_) {
      if (request != _loads) return;
      all = const [];
      status = LoadStatus.error;
      message = 'The dashboards could not be read.';
      needsSignIn = false;
    }
    if (selectedId != null && selected == null) selectedId = null;
    generation++;
    notifyListeners();
  }

  List<String> get collections => {for (final d in all) d.collection}.toList()..sort();

  /// Favorites first, then by title.
  List<DashboardSummary> get visible {
    final needle = query.trim().toLowerCase();
    return all.where((d) => (collection == null || d.collection == collection) && (needle.isEmpty || '${d.title} ${d.description ?? ''} ${d.collection}'.toLowerCase().contains(needle))).toList()
      ..sort((a, b) {
        final fav = (favorites.contains(b.id) ? 1 : 0) - (favorites.contains(a.id) ? 1 : 0);
        return fav != 0 ? fav : a.title.compareTo(b.title);
      });
  }

  void search(String value) {
    query = value;
    notifyListeners();
  }

  void showCollection(String? value) {
    collection = value;
    notifyListeners();
  }

  void toggleFavorite(String id) {
    if (!favorites.remove(id)) favorites.add(id);
    notifyListeners();
    onFavoritesChanged?.call({...favorites});
  }
}
