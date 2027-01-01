library;

import 'dart:convert';

/// What the token endpoint gave back. Held in memory and in the encrypted vault; never printed, never logged.
class TokenSet {
  const TokenSet({required this.accessToken, required this.refreshToken, required this.expiresAt, required this.scope});

  final String accessToken;

  /// Null when the provider issued none (the app can then not refresh and must sign in again at expiry).
  final String? refreshToken;
  final DateTime expiresAt;
  final String scope;

  bool expiresWithin(Duration d, DateTime now) => !now.add(d).isBefore(expiresAt);

  String toJson() => jsonEncode({'a': accessToken, 'r': refreshToken, 'e': expiresAt.millisecondsSinceEpoch, 's': scope});

  static TokenSet? tryParse(String? text) {
    if (text == null) return null;
    try {
      final v = jsonDecode(text);
      if (v is! Map) return null;
      final a = v['a'], r = v['r'], e = v['e'], s = v['s'];
      if (a is! String || a.isEmpty || e is! int || (r != null && r is! String) || s is! String) return null;
      return TokenSet(accessToken: a, refreshToken: r as String?, expiresAt: DateTime.fromMillisecondsSinceEpoch(e), scope: s);
    } catch (_) {
      return null;
    }
  }

  @override
  String toString() => 'TokenSet(<hidden>)';
}

/// The verified identity the backend reports for the token (never read from the token by the app).
class Identity {
  const Identity({required this.userId, required this.orgId, required this.role});
  final String userId;
  final String orgId;
  final String role;
}
