/// What a screen that loads something can be showing.
library;

enum LoadStatus { loading, ready, empty, offline, error }

/// Thrown by infrastructure when the backend cannot be reached.
class OfflineException implements Exception {
  const OfflineException();
}

/// A failure with a message that is safe to show. Never carries response bodies or data.
class RepositoryException implements Exception {
  const RepositoryException(this.message);
  final String message;
}
