import 'package:flutter/foundation.dart';

import '../../../core/load_state.dart';
import '../../../nds/model/dashboard.dart';
import '../../../nds/validation/nds_reader.dart';
import '../domain/dashboard_repository.dart';

const staleAfter = Duration(minutes: 15);

/// One open dashboard. A failed refresh keeps the last data and says so.
class ViewerController extends ChangeNotifier {
  ViewerController(this.repository, this.id, {DateTime Function()? clock, Map<String, String>? controls})
      : _clock = clock ?? DateTime.now,
        controls = controls ?? {};
  final DashboardRepository repository;
  final String id;
  final DateTime Function() _clock;

  LoadStatus status = LoadStatus.loading;
  String? message;

  /// Why the data still shown may not be current.
  String? notice;
  NdsDashboard? dashboard;
  DashboardData? data;
  DateTime? _fetchedAt;
  final Map<String, String> controls;
  int _request = 0;
  bool _disposed = false;

  bool get stale => _fetchedAt != null && _clock().difference(_fetchedAt!) > staleAfter;

  Future<void> load() async {
    final request = ++_request;
    try {
      final definition = dashboard ?? await repository.definition(id);
      final next = await repository.data(id, Map.of(controls));
      // A newer choice made while this was loading wins.
      if (request != _request || _disposed) return;
      dashboard = definition;
      data = next;
      _fetchedAt = _clock();
      notice = null;
      status = definition.widgets.isEmpty ? LoadStatus.empty : LoadStatus.ready;
    } on OfflineException {
      if (request != _request || _disposed) return;
      data == null ? status = LoadStatus.offline : notice = 'You are offline. Showing the last data loaded.';
    } on NdsException catch (e) {
      if (request != _request || _disposed) return;
      status = LoadStatus.error;
      message = e.reason == 'unsupported_version' ? 'This dashboard needs a newer version of Nexus.' : 'This dashboard definition is not valid.';
    } on RepositoryException catch (e) {
      if (request != _request || _disposed) return;
      if (data == null) {
        status = LoadStatus.error;
        message = e.message;
      } else {
        notice = '${e.message} Showing the last data loaded.';
      }
    } catch (_) {
      if (request != _request || _disposed) return;
      if (data == null) {
        status = LoadStatus.error;
        message = 'The dashboard could not be loaded.';
      } else {
        notice = 'Refresh failed. Showing the last data loaded.';
      }
    }
    notifyListeners();
  }

  Future<void> setControl(String controlId, String? value) {
    controls[controlId] = value ?? ''; // empty means "no filter", distinct from the control's default
    return load();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
