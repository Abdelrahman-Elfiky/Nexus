/// What every integration will have to declare before the app offers it.
library;

enum IntegrationStatus { unavailable, disconnected, connected }

class Integration {
  const Integration({required this.name, required this.summary, this.status = IntegrationStatus.unavailable, this.capabilities = const []});
  final String name;
  final String summary;
  final IntegrationStatus status;
  final List<String> capabilities;
}

/// Categories Nexus intends to support. None is implemented, and the app says so.
const plannedIntegrations = [
  Integration(name: 'Nexus backend', summary: 'Your account, dashboards and permissions.'),
  Integration(name: 'Databases and warehouses', summary: 'Queried on the server; credentials never reach this phone.'),
  Integration(name: 'APIs and business apps', summary: 'Connected and refreshed by the server.'),
  Integration(name: 'Cloud files', summary: 'Read on the server, never downloaded here.'),
  Integration(name: 'MCP servers', summary: 'Tools your dashboards can use, with your consent.'),
  Integration(name: 'Claude', summary: 'The assistant, through the Nexus backend only.'),
];
