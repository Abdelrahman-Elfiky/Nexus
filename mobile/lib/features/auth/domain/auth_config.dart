/// What this build needs to sign a person in. Every value is public configuration (an issuer address, an OAuth client id, the audience name):
/// there is no secret in the app. They are supplied at build time with --dart-define, never written in source.
library;

class AuthConfig {
  const AuthConfig({required this.issuer, required this.clientId, required this.audience, this.scopes = defaultScopes, this.redirectUri = defaultRedirect});

  /// From the build: `--dart-define=NEXUS_OAUTH_ISSUER=...` (the Clerk Frontend API address), `NEXUS_OAUTH_CLIENT_ID`, `NEXUS_OAUTH_AUDIENCE`.
  factory AuthConfig.fromEnvironment() =>
      const AuthConfig(issuer: String.fromEnvironment('NEXUS_OAUTH_ISSUER'), clientId: String.fromEnvironment('NEXUS_OAUTH_CLIENT_ID'), audience: String.fromEnvironment('NEXUS_OAUTH_AUDIENCE'));

  static const defaultScopes = ['nexus:dashboards.read', 'offline_access'];

  /// The custom-scheme redirect the Android manifest claims. Clerk accepts only the `scheme://host` form; register exactly this value.
  static const defaultRedirect = 'app.nexus.mobile://oauth2redirect';

  final String issuer;
  final String clientId;
  final String audience;
  final List<String> scopes;
  final String redirectUri;

  bool get configured => issuer.isNotEmpty && clientId.isNotEmpty && audience.isNotEmpty && _issuerUri != null;

  Uri? get _issuerUri {
    final u = Uri.tryParse(issuer);
    if (u == null || !u.hasAuthority || u.host.isEmpty || u.hasQuery || u.hasFragment) return null;
    return u.scheme == 'https' ? u : null;
  }

  Uri get issuerUri => _issuerUri!;

  /// The OpenID discovery document, under the issuer.
  Uri get discoveryUri => issuerUri.replace(path: '${issuerUri.path.replaceFirst(RegExp(r'/+$'), '')}/.well-known/openid-configuration');
}
