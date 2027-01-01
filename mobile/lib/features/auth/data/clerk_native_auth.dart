/// The one place that knows Clerk's Dart SDK (`clerk_auth`, public beta). Clerk receives the password and does everything with it; this file never
/// stores, logs or returns it. The SDK's own client state (which holds Clerk's client token) is persisted only in the Android Keystore vault.
library;

import 'dart:async';
import 'dart:convert';

import 'package:clerk_auth/clerk_auth.dart' as clerk;

import '../domain/auth_ports.dart';
import '../domain/native_auth.dart';

class VaultPersistor implements clerk.Persistor {
  VaultPersistor(this._vault);
  final TokenVault _vault;
  // The vault accepts letters, digits, '.' and '_' only; Clerk's own keys (for example the client state) are mapped, never trusted as-is.
  static String _slot(String key) => 'clerk.${key.replaceAll(RegExp(r'[^A-Za-z0-9._]'), '_')}';

  @override
  Future<void> initialize() async {}

  @override
  void terminate() {}

  @override
  Future<T?> read<T>(String key) async {
    final text = await _vault.read(_slot(key));
    if (text == null) return null;
    try {
      return jsonDecode(text) as T?;
    } catch (_) {
      return null; // unreadable or a different shape: treated as never stored
    }
  }

  @override
  Future<void> write<T>(String key, T value) => _vault.write(_slot(key), jsonEncode(value));

  @override
  Future<void> delete(String key) => _vault.clear(_slot(key));
}

class ClerkNativeAuth implements NativeAuthService {
  ClerkNativeAuth({required String publishableKey, required TokenVault vault, this.template = 'nexus-mobile'})
    : _auth = clerk.Auth(
        config: clerk.AuthConfig(
          publishableKey: publishableKey,
          persistor: VaultPersistor(vault),
          defaultSessionTokenTemplate: template,
          sessionTokenPolling: false,
          telemetryPeriod: Duration.zero, // no usage telemetry to a third party
        ),
      );

  final clerk.Auth _auth;
  final String template;
  NativeStep _step = NativeStep.signedOut;
  String? _email;
  // After a password reset code is accepted the SDK signs the person in; the reset flow's address is kept only for the screen.

  @override
  NativeStep get step => _step;

  @override
  String? get pendingEmail => _email;

  Never _wrap(Object e) {
    if (e is NativeAuthException) throw e;
    if (e is clerk.ClerkError) {
      final m = e.message.replaceAll(RegExp(r'\s+'), ' ').trim();
      throw NativeAuthException(m.isEmpty || m.length > 200 ? 'Clerk could not complete this step.' : m);
    }
    throw const NativeAuthException('Could not reach the sign-in service. Check your connection and try again.');
  }

  void _settle() {
    if (_auth.isSignedIn) {
      _step = NativeStep.signedIn;
      _email = null;
      return;
    }
    final si = _auth.signIn;
    final su = _auth.signUp;
    if (su != null && su.unverifiedFields.isNotEmpty) {
      _step = NativeStep.needsCode;
    } else if (si != null && (si.needsSecondFactor || si.needsClientTrust)) {
      _step = NativeStep.needsCode;
    } else if (si != null && si.needsFirstFactor && _step == NativeStep.resetCode) {
      _step = NativeStep.resetCode;
    } else {
      _step = NativeStep.signedOut;
    }
  }

  @override
  Future<void> initialize() async {
    try {
      await _auth.initialize();
    } catch (e) {
      _wrap(e);
    }
    _settle();
  }

  @override
  Future<void> signIn(String email, String password) async {
    _email = email.trim();
    try {
      await _auth.attemptSignIn(strategy: clerk.Strategy.password, identifier: _email, password: password);
      // A new device may need an emailed code first (client trust). Ask Clerk to send it.
      final si = _auth.signIn;
      if (!_auth.isSignedIn && si != null && (si.needsSecondFactor || si.needsClientTrust)) {
        await _auth.attemptSignIn(strategy: clerk.Strategy.emailCode);
      }
    } catch (e) {
      _wrap(e);
    } finally {
      _settle();
    }
  }

  @override
  Future<void> signUp(String email, String password) async {
    _email = email.trim();
    try {
      await _auth.attemptSignUp(strategy: clerk.Strategy.emailCode, emailAddress: _email, password: password, passwordConfirmation: password, legalAccepted: true);
    } catch (e) {
      _wrap(e);
    } finally {
      _settle();
    }
  }

  @override
  Future<void> submitCode(String code) async {
    try {
      if (_auth.signUp != null && _auth.signUp!.unverifiedFields.isNotEmpty) {
        await _auth.attemptSignUp(strategy: clerk.Strategy.emailCode, code: code.trim());
      } else {
        await _auth.attemptSignIn(strategy: clerk.Strategy.emailCode, code: code.trim());
      }
    } catch (e) {
      _wrap(e);
    } finally {
      _settle();
    }
  }

  @override
  Future<void> resendCode() async {
    try {
      if (_auth.signUp != null && _auth.signUp!.unverifiedFields.isNotEmpty) {
        await _auth.attemptSignUp(strategy: clerk.Strategy.emailCode);
      } else {
        await _auth.attemptSignIn(strategy: clerk.Strategy.emailCode);
      }
    } catch (e) {
      _wrap(e);
    }
  }

  @override
  Future<void> startPasswordReset(String email) async {
    _email = email.trim();
    try {
      await _auth.initiatePasswordReset(identifier: _email!, strategy: clerk.Strategy.resetPasswordEmailCode);
      _step = NativeStep.resetCode;
    } catch (e) {
      _wrap(e);
    }
  }

  @override
  Future<void> finishPasswordReset(String code, String newPassword) async {
    try {
      await _auth.attemptSignIn(strategy: clerk.Strategy.resetPasswordEmailCode, code: code.trim(), password: newPassword);
    } catch (e) {
      _wrap(e);
    } finally {
      _settle();
    }
  }

  @override
  Future<void> cancel() async {
    try {
      await _auth.resetClient();
    } catch (_) {
      // Nothing to abandon, or Clerk is unreachable: the local state is reset either way.
    }
    _step = NativeStep.signedOut;
    _email = null;
  }

  @override
  Future<String?> accessToken() async {
    if (!_auth.isSignedIn) return null;
    try {
      final t = await _auth.sessionToken(templateName: template);
      return t.jwt;
    } catch (e) {
      _wrap(e);
    }
  }

  @override
  Future<void> signOut() async {
    try {
      await _auth.signOut();
    } catch (_) {
      // Clerk unreachable: the vault copy is still cleared below by resetClient on the next start; the caller treats the person as signed out.
    }
    _step = NativeStep.signedOut;
    _email = null;
  }
}
