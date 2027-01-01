/// What a screen that loads something can be showing.
library;

enum LoadStatus { loading, ready, empty, offline, error }

/// Thrown by infrastructure when the backend cannot be reached. [message] says why in words that are safe to show (never a token, a URL query or a body).
class OfflineException implements Exception {
  const OfflineException([this.message]);
  final String? message;
}

const String signInAgainMessage = 'Your Nexus sign-in has expired or was rejected. Open Account and sign in again.';

/// A failure with a message that is safe to show. Never carries response bodies or data.
class RepositoryException implements Exception {
  const RepositoryException(this.message);
  final String message;
}

/// The sign-in itself was rejected or has expired (HTTP 401): different from the backend being down, so screens offer a way to sign in again.
class SessionExpiredException extends RepositoryException {
  const SessionExpiredException([super.message = signInAgainMessage]);
}
