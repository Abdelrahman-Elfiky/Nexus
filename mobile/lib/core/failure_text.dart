/// One place that decides what a failed load says. Every layer below keeps its own safe message (never a token, a URL query, a body or an exception dump);
/// this only picks it up, and anything unknown stays generic.
library;

import '../features/devmcp/domain/dev_session.dart' show BackendFailure;
import 'load_state.dart';

const String offlineFallback = 'Nexus cannot reach the backend. Check your connection and try again.';

String failureText(Object? error, {String fallback = 'This could not be loaded.'}) => switch (error) {
  BackendFailure(:final message) => message,
  OfflineException(:final message?) => message,
  OfflineException() => offlineFallback,
  RepositoryException(:final message) => message,
  _ => fallback,
};

/// A genuine authentication failure (the sign-in was rejected or has expired), as opposed to the backend being down.
bool failureNeedsSignIn(Object? error) => error is SessionExpiredException;
