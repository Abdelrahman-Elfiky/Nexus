import 'package:nexus_mobile/features/auth/domain/native_auth.dart';

class FakeService implements NativeAuthService {
  NativeStep _step = NativeStep.signedOut;
  String? email;
  final calls = <String>[];
  String? Function() token = () => 'tok-1';
  NativeAuthException? failNext;
  String? passwordSeen;
  void startAs(NativeStep s) => _step = s;

  @override
  NativeStep get step => _step;
  @override
  String? get pendingEmail => email;
  void _maybeFail() {
    final f = failNext;
    failNext = null;
    if (f != null) throw f;
  }

  @override
  Future<void> initialize() async => calls.add('init');
  @override
  Future<void> signIn(String e, String p) async {
    calls.add('signIn');
    passwordSeen = p;
    _maybeFail();
    email = e;
    _step = NativeStep.signedIn;
  }

  @override
  Future<void> signUp(String e, String p) async {
    calls.add('signUp');
    _maybeFail();
    email = e;
    _step = NativeStep.needsCode;
  }

  @override
  Future<void> submitCode(String code) async {
    calls.add('code:$code');
    _maybeFail();
    _step = NativeStep.signedIn;
  }

  @override
  Future<void> resendCode() async => calls.add('resend');
  @override
  Future<void> startPasswordReset(String e) async {
    calls.add('reset');
    email = e;
    _step = NativeStep.resetCode;
  }

  @override
  Future<void> finishPasswordReset(String code, String p) async {
    calls.add('finishReset');
    _step = NativeStep.signedIn;
  }

  @override
  Future<void> cancel() async {
    calls.add('cancel');
    _step = NativeStep.signedOut;
  }

  @override
  Future<String?> accessToken() async => token();
  @override
  Future<void> signOut() async {
    calls.add('signOut');
    _step = NativeStep.signedOut;
  }
}
