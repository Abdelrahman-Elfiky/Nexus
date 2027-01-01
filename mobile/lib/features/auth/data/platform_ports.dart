/// Android side of the sign-in ports: the system browser, the redirect into the app and the Keystore-encrypted vault
/// (see MainActivity.kt). One method channel, no plugin and no dependency.
library;

import 'dart:async';

import 'package:flutter/services.dart';

import '../../datasources/domain/data_source.dart';
import '../domain/auth_ports.dart';

const _channel = MethodChannel('app.nexus.nexus_mobile/auth');

class PlatformTokenVault implements TokenVault {
  const PlatformTokenVault();

  @override
  Future<String?> read(String slot) async {
    try {
      return await _channel.invokeMethod<String>('vaultRead', {'slot': slot});
    } on PlatformException {
      return null; // unreadable (for example a key lost in a restore): treated as signed out, never as an error that exposes anything
    }
  }

  @override
  Future<void> write(String slot, String value) => _channel.invokeMethod<void>('vaultWrite', {'slot': slot, 'value': value});

  @override
  Future<void> clear(String slot) async {
    try {
      await _channel.invokeMethod<void>('vaultClear', {'slot': slot});
    } on PlatformException {
      // nothing to clear
    }
  }
}

class PlatformBrowser implements BrowserPort {
  const PlatformBrowser();

  @override
  Future<bool> open(Uri uri) async {
    if (uri.scheme != 'https') return false;
    try {
      return await _channel.invokeMethod<bool>('open', {'url': uri.toString()}) ?? false;
    } on PlatformException {
      return false;
    }
  }
}

class PlatformRedirects implements RedirectPort {
  PlatformRedirects() {
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'redirect' && call.arguments is String) {
        final u = Uri.tryParse(call.arguments as String);
        if (u != null) _controller.add(u);
      }
    });
  }

  final _controller = StreamController<Uri>.broadcast();

  @override
  Stream<Uri> get redirects => _controller.stream;

  @override
  Future<Uri?> takePending() async {
    try {
      final s = await _channel.invokeMethod<String>('takeRedirect');
      return s == null ? null : Uri.tryParse(s);
    } on PlatformException {
      return null;
    }
  }
}

/// The system file picker (Android's document picker, see MainActivity.kt). The file is read into memory, capped, and handed to the upload; it is
/// never copied anywhere on the phone.
class PlatformCsvPicker implements CsvPicker {
  const PlatformCsvPicker();

  @override
  Future<PickedCsv?> pick() async {
    try {
      final r = await _channel.invokeMapMethod<String, Object?>('pickCsv');
      if (r == null) return null;
      final name = r['name'], bytes = r['bytes'];
      if (name is! String || bytes is! Uint8List) throw const PickFailure('The file could not be read.');
      return PickedCsv(name, bytes);
    } on PlatformException catch (e) {
      throw PickFailure(e.code == 'too_large' ? 'That file is too large. The limit is 2 MB.' : 'The file could not be read.');
    }
  }
}
