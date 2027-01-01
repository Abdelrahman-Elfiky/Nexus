import 'package:flutter/foundation.dart';

import '../../../core/load_state.dart';
import '../domain/dashboard_repository.dart';

/// The dashboard list with search, collections and favorites.
class LibraryController extends ChangeNotifier {
  LibraryController(this.repository, {Set<String> favorites = const {}, this.onFavoritesChanged}) : favorites = {...favorites};
  final DashboardRepository repository;
  final void Function(Set<String> ids)? onFavoritesChanged;

  LoadStatus status = LoadStatus.loading;
  String? message;
  List<DashboardSummary> all = const [];
  String query = '';
  String? collection;
  /// May name dashboards that are not in [all] right now; those are kept, and not shown.
  final Set<String> favorites;

  /// Filter choices per dashboard, so they are still there when it is reopened.
  final Map<String, Map<String, String>> controls = {};

  Future<void> load() async {
    status = LoadStatus.loading;
    notifyListeners();
    try {
      all = await repository.list();
      status = all.isEmpty ? LoadStatus.empty : LoadStatus.ready;
    } on OfflineException {
      status = LoadStatus.offline;
    } on RepositoryException catch (e) {
      status = LoadStatus.error;
      message = e.message;
    } catch (_) {
      status = LoadStatus.error;
      message = 'The dashboards could not be read.';
    }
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
