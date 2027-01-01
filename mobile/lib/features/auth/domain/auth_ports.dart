/// The four things the sign-in flow needs from the outside world. The flow itself is pure Dart and is tested against fakes of these.
library;

/// A form POST/GET to the authorization server. Never throws for an HTTP status; throws [OAuthNetworkError] when nothing answered.
abstract interface class OAuthHttp {
  Future<OAuthResponse> get(Uri uri);
  Future<OAuthResponse> postForm(Uri uri, Map<String, String> form);
}

class OAuthResponse {
  const OAuthResponse(this.status, this.json);
  final int status;
  final Map<String, dynamic>? json;
}

class OAuthNetworkError implements Exception {
  const OAuthNetworkError();
}

/// Encrypted storage that only this app can read (Android Keystore). Named slots; values are opaque strings.
abstract interface class TokenVault {
  Future<String?> read(String slot);
  Future<void> write(String slot, String value);
  Future<void> clear(String slot);
}

/// Opens the authorization page in the person's own browser. Never an embedded page: the app must not see the password.
abstract interface class BrowserPort {
  Future<bool> open(Uri uri);
}

/// The redirect back into the app. [takePending] returns (and forgets) one that arrived while the app was not running.
abstract interface class RedirectPort {
  Stream<Uri> get redirects;
  Future<Uri?> takePending();
}
