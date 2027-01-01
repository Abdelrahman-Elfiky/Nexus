/// Error codes mirror the TypeScript implementation (`ProtocolErrorCode`).
enum ProtocolErrorCode { encoding, crypto, auth, replay, expired, invalid, tooLarge }

/// Single error type for every protocol failure. Messages never include key material.
class ProtocolException implements Exception {
  final ProtocolErrorCode code;
  final String message;
  const ProtocolException(this.code, this.message);

  @override
  String toString() => 'ProtocolException(${code.name}): $message';
}
