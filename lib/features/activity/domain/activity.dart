enum ActivityKind { info, warning }

class ActivityEvent {
  const ActivityEvent({required this.kind, required this.title, required this.detail, required this.at});
  final ActivityKind kind;
  final String title;
  final String detail;
  final DateTime at;
}

abstract interface class ActivityRepository {
  Future<List<ActivityEvent>> recent();
}

/// SYNTHETIC events that show what the feed will look like. Nothing generates or delivers them.
class DemoActivityRepository implements ActivityRepository {
  @override
  Future<List<ActivityEvent>> recent() async => [
        ActivityEvent(kind: ActivityKind.warning, title: 'Demo: a service is degraded', detail: 'Service health · example of an alert', at: DateTime.utc(2026, 11, 21)),
        ActivityEvent(kind: ActivityKind.info, title: 'Demo: dashboard data saved', detail: 'Monthly sales · example of an update', at: DateTime.utc(2026, 11, 20)),
      ];
}
