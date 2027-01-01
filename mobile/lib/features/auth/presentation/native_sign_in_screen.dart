/// Nexus' own sign-in screens (email + password, create account, email code, forgot/reset password). Everything typed here goes to Clerk through the
/// controller; the password lives only in these text fields while the form is open.
library;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../../design/brand.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../application/native_auth_controller.dart';
import '../domain/native_auth.dart';

enum _Mode { signIn, signUp, forgot }

final _emailPattern = RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]{2,}$');

class NativeSignInScreen extends StatefulWidget {
  const NativeSignInScreen({super.key, required this.controller, this.onBrowserSignIn});
  final NativeAuthController controller;

  /// The existing browser (OAuth + PKCE) sign-in, kept as a fallback.
  final VoidCallback? onBrowserSignIn;

  @override
  State<NativeSignInScreen> createState() => _NativeSignInScreenState();
}

class _NativeSignInScreenState extends State<NativeSignInScreen> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();
  final _formKey = GlobalKey<FormState>();
  _Mode _mode = _Mode.signIn;
  bool _hide = true;

  NativeAuthController get c => widget.controller;

  @override
  void initState() {
    super.initState();
    c.addListener(_maybeClose);
  }

  @override
  void dispose() {
    c.removeListener(_maybeClose);
    _email.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  void _maybeClose() {
    if (c.signedIn && mounted && Navigator.of(context).canPop()) Navigator.of(context).pop();
  }

  String? _emailError(String? v) => (v == null || !_emailPattern.hasMatch(v.trim())) ? 'Enter a valid email address.' : null;
  String? _passwordError(String? v) => (v == null || v.length < 8) ? 'Use at least 8 characters.' : null;
  String? _codeError(String? v) => (v == null || !RegExp(r'^\d{6}$').hasMatch(v.trim())) ? 'Enter the 6-digit code.' : null;

  Future<void> _submit(NativeStep step) async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    switch ((step, _mode)) {
      case (NativeStep.needsCode, _):
        await c.submitCode(_code.text);
      case (NativeStep.resetCode, _):
        await c.finishPasswordReset(_code.text, _password.text);
      case (_, _Mode.signUp):
        await c.signUp(_email.text, _password.text);
      case (_, _Mode.forgot):
        await c.startPasswordReset(_email.text);
      default:
        await c.signIn(_email.text, _password.text);
    }
    if (c.error == null) {
      _password.clear();
      _code.clear();
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: c,
    builder: (context, _) {
      final step = c.step;
      final theme = Theme.of(context);
      final inCode = step == NativeStep.needsCode;
      final inReset = step == NativeStep.resetCode;
      final title = inCode
          ? 'Check your email'
          : inReset
          ? 'Set a new password'
          : switch (_mode) {
              _Mode.signIn => 'Welcome back',
              _Mode.signUp => 'Create your account',
              _Mode.forgot => 'Reset your password',
            };
      final subtitle = inCode
          ? 'We sent a 6-digit code to ${c.pendingEmail ?? 'your email'}.'
          : inReset
          ? 'Enter the code we emailed to ${c.pendingEmail ?? 'you'} and choose a new password.'
          : switch (_mode) {
              _Mode.signIn => 'Sign in to your Nexus account.',
              _Mode.signUp => 'Use your work email. You will confirm it with a code.',
              _Mode.forgot => 'We will email you a code to choose a new password.',
            };
      return Scaffold(
        appBar: AppBar(title: const Text('Sign in')),
        body: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(Space.l),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 420),
                child: Form(
                  key: _formKey,
                  child: AutofillGroup(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const Align(alignment: Alignment.centerLeft, child: NexusLogo(height: 34)),
                        const SizedBox(height: Space.l),
                        Text(title, key: const Key('native-title'), style: theme.textTheme.headlineSmall),
                        const SizedBox(height: Space.xs),
                        Text(subtitle, style: theme.textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted)),
                        const SizedBox(height: Space.xl),
                        // Google sign-in runs on Clerk's own page in the system browser (the same PKCE sign-in as before); the app never sees a Google password.
                        if (widget.onBrowserSignIn != null && _mode != _Mode.forgot && !inCode && !inReset) ...[
                          OutlinedButton.icon(
                            key: const Key('native-google'),
                            onPressed: c.busy ? null : widget.onBrowserSignIn,
                            icon: const Icon(Icons.g_mobiledata, size: 28),
                            label: const Text('Continue with Google'),
                          ),
                          const SizedBox(height: Space.m),
                          Text('or continue with email', textAlign: TextAlign.center, style: theme.textTheme.bodySmall),
                          const SizedBox(height: Space.m),
                        ],
                        if (!inCode && !inReset)
                          TextFormField(
                            key: const Key('native-email'),
                            controller: _email,
                            keyboardType: TextInputType.emailAddress,
                            autofillHints: const [AutofillHints.email],
                            textInputAction: TextInputAction.next,
                            enabled: !c.busy,
                            decoration: const InputDecoration(labelText: 'Email'),
                            validator: _emailError,
                          ),
                        if (inCode || inReset) ...[
                          TextFormField(
                            key: const Key('native-code'),
                            controller: _code,
                            keyboardType: TextInputType.number,
                            inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
                            autofillHints: const [AutofillHints.oneTimeCode],
                            enabled: !c.busy,
                            decoration: const InputDecoration(labelText: '6-digit code'),
                            validator: _codeError,
                          ),
                        ],
                        if (_mode != _Mode.forgot || inReset) ...[
                          if (!inCode) const SizedBox(height: Space.m),
                          if (!inCode)
                            TextFormField(
                              key: const Key('native-password'),
                              controller: _password,
                              obscureText: _hide,
                              enableSuggestions: false,
                              autocorrect: false,
                              autofillHints: [_mode == _Mode.signUp || inReset ? AutofillHints.newPassword : AutofillHints.password],
                              enabled: !c.busy,
                              decoration: InputDecoration(
                                labelText: inReset ? 'New password' : 'Password',
                                suffixIcon: IconButton(
                                  key: const Key('native-toggle-password'),
                                  tooltip: _hide ? 'Show password' : 'Hide password',
                                  icon: Icon(_hide ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                                  onPressed: () => setState(() => _hide = !_hide),
                                ),
                              ),
                              validator: _mode == _Mode.signIn && !inReset ? (v) => (v == null || v.isEmpty) ? 'Enter your password.' : null : _passwordError,
                            ),
                        ],
                        if (c.error != null) ...[const SizedBox(height: Space.m), NoticeBar(key: const Key('native-error'), icon: Icons.error_outline, tone: Tone.bad, text: c.error!)],
                        const SizedBox(height: Space.l),
                        FilledButton(
                          key: const Key('native-submit'),
                          onPressed: c.busy ? null : () => _submit(step),
                          child: c.busy
                              ? const InlineSpinner()
                              : Text(
                                  inCode
                                      ? 'Verify'
                                      : inReset
                                      ? 'Set password'
                                      : switch (_mode) {
                                          _Mode.signIn => 'Sign in',
                                          _Mode.signUp => 'Create account',
                                          _Mode.forgot => 'Send code',
                                        },
                                ),
                        ),
                        const SizedBox(height: Space.s),
                        if (inCode || inReset) ...[
                          TextButton(
                            key: const Key('native-resend'),
                            onPressed: c.busy ? null : (inReset ? () => c.startPasswordReset(c.pendingEmail ?? _email.text) : c.resendCode),
                            child: const Text('Send a new code'),
                          ),
                          TextButton(key: const Key('native-cancel'), onPressed: c.busy ? null : c.cancel, child: const Text('Cancel')),
                        ] else ...[
                          if (_mode == _Mode.signIn)
                            TextButton(
                              key: const Key('native-forgot'),
                              onPressed: c.busy
                                  ? null
                                  : () => setState(() {
                                      _mode = _Mode.forgot;
                                      c.error = null;
                                    }),
                              child: const Text('Forgot password?'),
                            ),
                          TextButton(
                            key: const Key('native-switch'),
                            onPressed: c.busy
                                ? null
                                : () => setState(() {
                                    _mode = _mode == _Mode.signIn ? _Mode.signUp : _Mode.signIn;
                                    _formKey.currentState?.reset(); // a message from the other form must not carry over
                                    c.error = null;
                                  }),
                            child: Text(_mode == _Mode.signIn ? 'Create an account' : 'I already have an account'),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    },
  );
}
