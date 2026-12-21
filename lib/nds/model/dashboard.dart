/// Typed NDS 2 models. They are built only from documents the validator has accepted (see ../validation).
/// The phone keeps what it needs to draw: query details stay a server concern.
library;

enum ChartKind { line, bar, area, pie }

enum ValueFormat { number, integer, percent, other }

enum ControlType { dateRange, select, toggle }

enum LayoutClass { compact, medium, wide }

class NdsControl {
  const NdsControl({required this.id, required this.type, required this.label, this.options = const [], this.defaultValue});
  final String id;
  final ControlType type;
  final String label;
  final List<String> options;
  final String? defaultValue;
}

sealed class NdsWidget {
  const NdsWidget({required this.id, this.title, this.description});
  final String id;
  final String? title;
  final String? description;

  /// The NDS `type` string; the registry is keyed by it.
  String get type;
}

/// A widget that draws the rows of one named data binding.
sealed class DataWidget extends NdsWidget {
  const DataWidget({required super.id, required this.data, super.title, super.description, this.setControl});
  final String data;

  /// Cross-filtering: tapping a mark or row sets this control.
  final String? setControl;
}

final class MetricWidget extends DataWidget {
  const MetricWidget({required super.id, required super.data, required this.field, this.format = ValueFormat.number, super.title, super.description});
  final String field;
  final ValueFormat format;
  @override
  String get type => 'metric';
}

final class ChartWidget extends DataWidget {
  const ChartWidget({required super.id, required super.data, required this.kind, required this.x, required this.y, super.title, super.description, super.setControl});
  final ChartKind kind;
  final String x;
  final List<String> y;
  @override
  String get type => 'chart';
}

final class TableWidget extends DataWidget {
  const TableWidget({required super.id, required super.data, required this.columns, super.title, super.description, super.setControl});
  final List<String> columns;
  @override
  String get type => 'table';
}

final class ListDataWidget extends DataWidget {
  const ListDataWidget({required super.id, required super.data, required this.primary, this.secondary, super.title, super.description, super.setControl});
  final String primary;
  final String? secondary;
  @override
  String get type => 'list';
}

final class StatusWidget extends DataWidget {
  const StatusWidget({required super.id, required super.data, required this.field, required this.okValues, super.title, super.description});
  final String field;
  final List<String> okValues;
  @override
  String get type => 'status';
}

final class ProgressWidget extends DataWidget {
  const ProgressWidget({required super.id, required super.data, required this.field, required this.max, super.title, super.description});
  final String field;
  final double max;
  @override
  String get type => 'progress';
}

final class TimelineWidget extends DataWidget {
  const TimelineWidget({required super.id, required super.data, required this.time, required this.label, super.title, super.description});
  final String time;
  final String label;
  @override
  String get type => 'timeline';
}

final class EventFeedWidget extends DataWidget {
  const EventFeedWidget({required super.id, required super.data, required this.time, required this.message, this.severity, super.title, super.description});
  final String time;
  final String message;
  final String? severity;
  @override
  String get type => 'eventFeed';
}

final class TextWidget extends NdsWidget {
  const TextWidget({required super.id, required this.markdown, super.title, super.description});
  final String markdown;
  @override
  String get type => 'text';
}

/// `filter` and `dateRange` widgets both show one control.
final class ControlWidget extends NdsWidget {
  const ControlWidget({required super.id, required this.type, required this.control, super.title, super.description});
  @override
  final String type;
  final String control;
}

final class ActionWidget extends NdsWidget {
  const ActionWidget({required super.id, required this.label, super.title, super.description});
  final String label;
  @override
  String get type => 'action';
}

/// A component from a newer schema. It is shown as unsupported rather than breaking the dashboard.
final class UnsupportedWidget extends NdsWidget {
  const UnsupportedWidget({required super.id, required this.originalType});
  final String originalType;
  @override
  String get type => 'unsupported';
}

class NdsDashboard {
  NdsDashboard({required this.id, required this.revision, required this.title, this.description, required this.controls, required this.widgets, required this.layouts, required this.sources})
      : _byId = {for (final w in widgets) w.id: w};

  final String id;
  final int revision;
  final String title;
  final String? description;
  final List<NdsControl> controls;
  final List<NdsWidget> widgets;
  final Map<LayoutClass, List<List<String>>> layouts;

  /// Names of the data sources the dashboard reads, for display.
  final Set<String> sources;
  final Map<String, NdsWidget> _byId;

  NdsControl? control(String id) => controls.where((c) => c.id == id).firstOrNull;

  /// Rows for a screen size; `medium` is optional in NDS 2 and falls back to `wide`.
  List<List<NdsWidget>> rows(LayoutClass size) {
    final rows = layouts[size] ?? layouts[LayoutClass.wide]!;
    return [
      for (final row in rows) [for (final id in row) _byId[id]!],
    ];
  }
}

class QueryResult {
  const QueryResult({this.rows = const [], this.truncated = false, this.error});
  final List<Map<String, Object?>> rows;
  final bool truncated;
  final String? error;

  factory QueryResult.fromJson(Map<String, dynamic> json) => QueryResult(
        rows: [for (final r in (json['rows'] as List?) ?? const []) Map<String, Object?>.from(r as Map)],
        truncated: json['truncated'] == true,
        error: json['error'] as String?,
      );
}

/// The `/data` answer of the backend: the control values it used and one result per binding.
class DashboardData {
  const DashboardData({required this.controls, required this.results, required this.generatedAt});
  final Map<String, String> controls;
  final Map<String, QueryResult> results;
  final DateTime generatedAt;

  factory DashboardData.fromJson(Map<String, dynamic> json, DateTime generatedAt) => DashboardData(
        controls: {
          for (final e in ((json['controls'] as Map?) ?? const {}).entries)
            if (e.value != null) e.key as String: '${e.value}',
        },
        results: {for (final e in (json['data'] as Map).entries) e.key as String: QueryResult.fromJson(Map<String, dynamic>.from(e.value as Map))},
        generatedAt: generatedAt,
      );
}
