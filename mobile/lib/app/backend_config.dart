import '../features/devmcp/data/http_dev_backend.dart';

/// Which backend this build talks to, decided once at start-up from the build define `NEXUS_API_ORIGIN`.
///
/// Debug builds keep the development workflow (an empty origin means the backend on this machine; a given one must be valid).
/// Release builds REQUIRE a valid https origin: with none, or a bad one, the app does not start with demo data. It shows a configuration error instead.
class BackendConfig {
  const BackendConfig._(this.origin, this.error);

  /// The validated origin, or empty for the debug loopback default. Null when [error] is set.
  final String? origin;

  /// A message that is safe to show (never contains a token or a secret).
  final String? error;

  bool get ok => error == null;

  static BackendConfig resolve({required bool debug, required String origin}) {
    final value = origin.trim();
    if (value.isEmpty) {
      if (debug) return const BackendConfig._('', null);
      return const BackendConfig._(null, 'This build has no backend address. It must be built with --dart-define=NEXUS_API_ORIGIN set to the https address of your Nexus backend.');
    }
    try {
      final u = HttpDevBackend.parseOrigin(value);
      if (!debug && u.scheme != 'https') {
        return const BackendConfig._(null, 'NEXUS_API_ORIGIN must be an https address in a release build.');
      }
      return BackendConfig._(value, null);
    } on ArgumentError {
      return const BackendConfig._(null, 'NEXUS_API_ORIGIN is not a valid backend address. Use the https address of your Nexus backend (host and optional port, no path).');
    }
  }
}
