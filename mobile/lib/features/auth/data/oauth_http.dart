/// The only file besides the development backend client that opens a network connection. It talks to the sign-in service named in the build
/// and refuses any address that is not https, so tokens can never travel in the clear.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../domain/auth_ports.dart';

class DartIoOAuthHttp implements OAuthHttp {
  const DartIoOAuthHttp();

  static const _maxBytes = 256 * 1024;

  @override
  Future<OAuthResponse> get(Uri uri) => _send('GET', uri, null);

  @override
  Future<OAuthResponse> postForm(Uri uri, Map<String, String> form) => _send('POST', uri, form);

  Future<OAuthResponse> _send(String method, Uri uri, Map<String, String>? form) async {
    if (uri.scheme != 'https') throw const OAuthNetworkError();
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 8);
    try {
      final request = await client.openUrl(method, uri).timeout(const Duration(seconds: 10));
      request.followRedirects = false; // a redirect could carry the request (and a token) somewhere else
      request.headers.set('accept', 'application/json');
      if (form != null) {
        request.headers.set('content-type', 'application/x-www-form-urlencoded');
        request.write(Uri(queryParameters: form).query);
      }
      final response = await request.close().timeout(const Duration(seconds: 15));
      final bytes = <int>[];
      await for (final chunk in response.timeout(const Duration(seconds: 15))) {
        bytes.addAll(chunk);
        if (bytes.length > _maxBytes) return OAuthResponse(response.statusCode, null);
      }
      Map<String, dynamic>? json;
      try {
        final v = jsonDecode(utf8.decode(bytes));
        if (v is Map<String, dynamic>) json = v;
      } catch (_) {}
      return OAuthResponse(response.statusCode, json);
    } on SocketException {
      throw const OAuthNetworkError();
    } on TimeoutException {
      throw const OAuthNetworkError();
    } on HttpException {
      throw const OAuthNetworkError();
    } on HandshakeException {
      throw const OAuthNetworkError();
    } finally {
      client.close(force: true);
    }
  }
}
