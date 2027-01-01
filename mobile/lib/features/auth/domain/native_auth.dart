/// The app's own sign-in screens talk to this, never to Clerk directly. Clerk (its beta Dart SDK) sits behind one implementation, so the SDK can be
/// replaced without touching a screen. Passwords are handed to the implementation and to nobody else: not the Nexus backend, not storage, not logs.
library;

enum NativeStep {
  /// No sign-in in progress.
  signedOut,

  /// A six-digit code was emailed: it verifies a new account, or trusts a new device at sign-in.
  needsCode,

  /// A password-reset code was emailed; the next call sets the new password.
  resetCode,

  /// Clerk holds a signed-in session.
  signedIn,
}

/// A message that is safe to show: never contains a password or a token.
class NativeAuthException implements Exception {
  const NativeAuthException(this.message);
  final String message;
  @override
  String toString() => message;
}

abstract interface class NativeAuthService {
  /// Loads what Clerk and the encrypted vault remember, so a restart keeps the person signed in. Throws [NativeAuthException] when Clerk is unreachable.
  Future<void> initialize();

  NativeStep get step;

  /// The address the current code was sent to, for the screen to show.
  String? get pendingEmail;

  Future<void> signIn(String email, String password);
  Future<void> signUp(String email, String password);

  /// Sign-up verification and new-device trust.
  Future<void> submitCode(String code);
  Future<void> resendCode();
  Future<void> startPasswordReset(String email);
  Future<void> finishPasswordReset(String code, String newPassword);

  /// Abandons whatever is half-finished (a code step) and returns to [NativeStep.signedOut].
  Future<void> cancel();

  /// A short-lived token for the Nexus backend, minted by Clerk for this app only (a JWT template with its own audience). Null when signed out.
  Future<String?> accessToken();

  /// Ends the Clerk session.
  Future<void> signOut();
}
