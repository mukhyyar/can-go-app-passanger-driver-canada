import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:gt_api/gt_api.dart';
import 'package:gt_ui/gt_ui.dart';
import 'package:provider/provider.dart';
import 'package:sign_in_with_apple/sign_in_with_apple.dart';

import '../state/app_state.dart';
import '../utils/error_utils.dart';

enum _AuthStep {
  methods,
  email,
  register,
  phone,
  otp,
  oauthLocal,
  oauthPhone,
  forgotPassword,
  resetPassword,
}

enum _OtpOrigin { phone, register, oauthPhone, email }

/// Passenger auth — mirrors web-passenger AuthModal (Google / Apple / email / phone).
class AuthScreen extends StatefulWidget {
  const AuthScreen({super.key});

  @override
  State<AuthScreen> createState() => _AuthScreenState();
}

class _AuthScreenState extends State<AuthScreen> {
  static const _otpLength = 6;
  static const _resendSeconds = 30;

  final _email = TextEditingController();
  final _password = TextEditingController();
  final _phone = TextEditingController(text: '+1');
  final _name = TextEditingController();
  final _otp = TextEditingController();
  final _resetOtp = TextEditingController();
  final _newPassword = TextEditingController();
  final _confirmPassword = TextEditingController();
  final _credentials = CredentialStore(namespace: 'passenger');
  final _biometrics = GtBiometricAuth();

  _AuthStep _step = _AuthStep.methods;
  String _oauthProvider = 'google';
  bool _busy = false;
  String? _challengeId;
  String? _linkToken;
  String? _error;
  String? _debugHint;
  String? _resetNotice;
  OAuthConfig? _oauthConfig;

  _OtpOrigin _otpOrigin = _OtpOrigin.phone;
  String _otpPurpose = 'login';
  GtOtpStatus _otpStatus = GtOtpStatus.idle;
  String? _otpMessage;
  String? _resendNotice;
  bool _verifiedFlash = false;
  int _resendLeft = _resendSeconds;
  Timer? _resendTimer;

  bool _rememberMe = true;
  bool _biometricAvailable = false;
  bool _hasSavedCredentials = false;
  String _biometricLabel = 'Sign in with biometrics';
  String? _savedPassword;
  bool _bioAutoPrompted = false;

  late final TapGestureRecognizer _privacyRecognizer;
  late final TapGestureRecognizer _termsRecognizer;

  @override
  void initState() {
    super.initState();
    _privacyRecognizer = TapGestureRecognizer()
      ..onTap = () => GtPolicyUrls.openPrivacy();
    _termsRecognizer = TapGestureRecognizer()
      ..onTap = () => GtPolicyUrls.openTerms();
    final cached = context.read<AppState>().cachedOAuthConfig;
    if (cached != null) {
      _oauthConfig = cached;
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _loadOAuthConfig();
      _loadCredentialPrefs();
    });
  }

  Future<void> _loadCredentialPrefs() async {
    final remember = await _credentials.readRememberMe();
    final saved = await _credentials.read();
    final bioOk = await _biometrics.isAvailable();
    final label = await _biometrics.signInLabel();
    if (!mounted) return;
    setState(() {
      _rememberMe = remember;
      _hasSavedCredentials = saved != null;
      _savedPassword = saved?.password;
      _biometricAvailable = bioOk;
      _biometricLabel = label;
      if (saved != null && _email.text.isEmpty) {
        _email.text = saved.email;
      }
    });
  }

  Future<void> _openEmailStep() async {
    setState(() {
      _step = _AuthStep.email;
      _error = null;
      _bioAutoPrompted = false;
    });
    await _prepareEmailCredentials(autoPrompt: false);
  }

  Future<void> _prepareEmailCredentials({required bool autoPrompt}) async {
    final saved = await _credentials.read();
    final bioOk = await _biometrics.isAvailable();
    final label = await _biometrics.signInLabel();
    final remember = await _credentials.readRememberMe();
    if (!mounted) return;
    setState(() {
      _rememberMe = remember;
      _hasSavedCredentials = saved != null;
      _savedPassword = saved?.password;
      _biometricAvailable = bioOk;
      _biometricLabel = label;
      if (saved != null) {
        _email.text = saved.email;
        _password.clear();
      }
    });
    if (autoPrompt &&
        saved != null &&
        bioOk &&
        !_bioAutoPrompted &&
        !_busy) {
      _bioAutoPrompted = true;
      await _onBiometricLogin();
    }
  }

  Future<void> _persistCredentialsAfterLogin() async {
    await _credentials.setRememberMe(_rememberMe);
    if (_rememberMe) {
      await _credentials.save(
        email: _email.text.trim(),
        password: _password.text,
      );
      TextInput.finishAutofillContext(shouldSave: true);
    } else {
      await _credentials.clear();
      TextInput.finishAutofillContext(shouldSave: false);
    }
    if (!mounted) return;
    setState(() {
      _hasSavedCredentials = _rememberMe;
      _savedPassword = _rememberMe ? _password.text : null;
    });
  }

  Future<void> _onBiometricLogin() async {
    if (_busy || !_hasSavedCredentials || _savedPassword == null) return;
    final ok = await _biometrics.authenticate();
    if (!ok || !mounted) return;
    setState(() => _password.text = _savedPassword!);
    await _onEmailLogin();
  }

  Future<void> _loadOAuthConfig() async {
    if (!mounted) return;
    try {
      final cfg = await context.read<AppState>().loadOAuthConfig();
      if (!mounted) return;
      setState(() {
        _oauthConfig = cfg;
      });
    } catch (_) {}
  }

  @override
  void dispose() {
    _privacyRecognizer.dispose();
    _termsRecognizer.dispose();
    _resendTimer?.cancel();
    _email.dispose();
    _password.dispose();
    _phone.dispose();
    _name.dispose();
    _otp.dispose();
    _resetOtp.dispose();
    _newPassword.dispose();
    _confirmPassword.dispose();
    super.dispose();
  }

  void _close() {
    if (context.canPop()) {
      context.pop();
    } else {
      context.go('/');
    }
  }

  void _goMethods() {
    _resendTimer?.cancel();
    setState(() {
      _step = _AuthStep.methods;
      _error = null;
      _otp.clear();
      _challengeId = null;
      _debugHint = null;
      _linkToken = null;
      _otpStatus = GtOtpStatus.idle;
      _otpMessage = null;
      _resendNotice = null;
      _verifiedFlash = false;
    });
  }

  void _startResendTimer() {
    _resendTimer?.cancel();
    setState(() => _resendLeft = _resendSeconds);
    _resendTimer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) {
        t.cancel();
        return;
      }
      if (_resendLeft <= 1) {
        t.cancel();
        setState(() => _resendLeft = 0);
      } else {
        setState(() => _resendLeft -= 1);
      }
    });
  }

  void _enterOtp({
    required String challengeId,
    String? debugCode,
    required _OtpOrigin origin,
    required String purpose,
  }) {
    setState(() {
      _challengeId = challengeId;
      _debugHint = debugCode;
      _otpOrigin = origin;
      _otpPurpose = purpose;
      _otp.clear();
      _otpStatus = GtOtpStatus.idle;
      _otpMessage = null;
      _resendNotice = null;
      _verifiedFlash = false;
      _error = null;
      _step = _AuthStep.otp;
    });
    _startResendTimer();
  }

  Future<void> _run(Future<void> Function() fn) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await fn();
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() => _error = cleanErrorMessage(e));
    } on SignInWithAppleAuthorizationException catch (e) {
      if (!mounted) return;
      if (e.code == AuthorizationErrorCode.canceled) return;
      setState(() => _error = e.message);
    } on GoogleSignInException catch (e) {
      if (!mounted) return;
      // User dismissed the picker / reauth prompt — not an error to show.
      if (e.code == GoogleSignInExceptionCode.canceled) return;
      setState(() {
        _error = e.description?.isNotEmpty == true
            ? e.description
            : 'Google sign-in failed. Check that an Android OAuth client is '
                'registered for com.canride.passenger with this app’s SHA-1.';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = cleanErrorMessage(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _finishAuthed() {
    if (!mounted) return;
    context.go('/');
  }

  Future<void> _handleOAuthResult(OAuthResult result) async {
    if (result.requiresPhoneLink) {
      setState(() {
        _linkToken = result.linkToken;
        _step = _AuthStep.oauthPhone;
      });
      return;
    }
    _finishAuthed();
  }

  Future<void> _onGoogle() async {
    final app = context.read<AppState>();
    await _run(() async {
      final config = _oauthConfig ?? await app.loadOAuthConfig();
      if (mounted) {
        setState(() {
          _oauthConfig = config;
        });
      }
      final cfg = config.google;
      if (!cfg.enabled) {
        throw Exception('Google sign-in is not available right now.');
      }

      // Local Nest mock: collect email/name without a real Google ID token.
      if (cfg.localMock) {
        setState(() {
          _oauthProvider = 'google';
          _step = _AuthStep.oauthLocal;
        });
        return;
      }

      final clientId = cfg.clientId?.trim();
      const defaultServerClientId =
          '400688849973-d3h2obnaoghc3ags7gsuo5j4a81drhr1.apps.googleusercontent.com';
      final serverClientId = (clientId != null &&
              clientId.isNotEmpty &&
              !clientId.startsWith('235484342401'))
          ? clientId
          : defaultServerClientId;

      final signIn = GoogleSignIn.instance;
      const iosClientId =
          '400688849973-kmbvas6jpqfvn1o07psss2o9e9cdbqrs.apps.googleusercontent.com';
      await signIn.initialize(
        clientId: defaultTargetPlatform == TargetPlatform.iOS ? iosClientId : null,
        serverClientId: serverClientId,
      );
      if (!signIn.supportsAuthenticate()) {
        throw Exception('Google sign-in is not supported on this device.');
      }

      final account = await signIn.authenticate();
      final idToken = account.authentication.idToken;
      if (idToken == null || idToken.isEmpty) {
        throw Exception(
          'Google did not return an ID token. Register an Android OAuth client '
          'for com.canride.passenger with this app’s SHA-1.',
        );
      }

      final result = await app.oauthGoogle(
        idToken: idToken,
        email: account.email,
        fullName: account.displayName,
      );
      await _handleOAuthResult(result);
    });
  }

  Future<void> _onApple() async {
    final app = context.read<AppState>();
    await _run(() async {
      final isApplePlatform = defaultTargetPlatform == TargetPlatform.iOS ||
          defaultTargetPlatform == TargetPlatform.macOS;

      final config = _oauthConfig ?? await app.loadOAuthConfig();
      if (mounted) {
        setState(() {
          _oauthConfig = config;
        });
      }
      final cfg = config.apple;

      // Local Nest mock: collect email/name without a real Apple ID token.
      if (cfg.localMock == true) {
        setState(() {
          _oauthProvider = 'apple';
          _step = _AuthStep.oauthLocal;
        });
        return;
      }

      if (!isApplePlatform && !cfg.enabled) {
        throw Exception('Apple sign-in is not available right now.');
      }

      if (isApplePlatform) {
        final isAvailable = await SignInWithApple.isAvailable();
        if (!isAvailable) {
          throw Exception('Apple sign-in is not supported on this device.');
        }
      }

      final serviceId = cfg.serviceId?.trim().isNotEmpty == true
          ? cfg.serviceId!.trim()
          : 'com.canride.auth';

      final credential = await SignInWithApple.getAppleIDCredential(
        scopes: [
          AppleIDAuthorizationScopes.email,
          AppleIDAuthorizationScopes.fullName,
        ],
        webAuthenticationOptions: isApplePlatform
            ? null
            : WebAuthenticationOptions(
                clientId: serviceId,
                redirectUri: app.api.auth.appleAndroidRedirectUri('passenger'),
              ),
      );

      final idToken = credential.identityToken;
      if (idToken == null || idToken.isEmpty) {
        throw Exception('Apple did not return an identity token.');
      }

      final fullNameParts = [
        credential.givenName,
        credential.familyName,
      ].where((s) => s != null && s.trim().isNotEmpty).join(' ');

      final result = await app.oauthApple(
        idToken: idToken,
        email: credential.email,
        fullName: fullNameParts.isNotEmpty ? fullNameParts : null,
      );
      await _handleOAuthResult(result);
    });
  }

  Future<void> _onOAuthLocal() async {
    await _run(() async {
      final app = context.read<AppState>();
      final result = _oauthProvider == 'google'
          ? await app.oauthGoogle(
              email: _email.text.trim(),
              fullName: _name.text.trim().isEmpty ? null : _name.text.trim(),
            )
          : await app.oauthApple(
              email: _email.text.trim(),
              fullName: _name.text.trim().isEmpty ? null : _name.text.trim(),
            );
      await _handleOAuthResult(result);
    });
  }

  Future<void> _onEmailLogin() async {
    await _run(() async {
      final app = context.read<AppState>();
      try {
        await app.login(
          email: _email.text.trim(),
          password: _password.text,
        );
        await _persistCredentialsAfterLogin();
        _finishAuthed();
      } on ApiException catch (err) {
        if (err.code == 'PHONE_NOT_VERIFIED') {
          final body = err.flatBody;
          final cid = body['challengeId'];
          if (cid is String && cid.isNotEmpty) {
            final phone = body['phoneE164']?.toString().trim();
            if (phone != null && phone.isNotEmpty) {
              _phone.text = phone;
            }
            await _persistCredentialsAfterLogin();
            _enterOtp(
              challengeId: cid,
              debugCode: body['debugCode']?.toString(),
              origin: _OtpOrigin.email,
              purpose: 'verify_phone',
            );
            return;
          }
        }
        rethrow;
      }
    });
  }

  Future<void> _onRegister() async {
    await _run(() async {
      final app = context.read<AppState>();
      final res = await app.register(
        email: _email.text.trim(),
        password: _password.text,
        phoneE164: _phone.text.trim(),
        fullName: _name.text.trim().isEmpty ? null : _name.text.trim(),
      );
      final cid = res['challengeId'] as String?;
      if (cid == null || cid.isEmpty) {
        throw Exception('Could not start phone verification.');
      }
      _enterOtp(
        challengeId: cid,
        debugCode: res['debugCode']?.toString(),
        origin: _OtpOrigin.register,
        purpose: 'verify_phone',
      );
    });
  }

  Future<void> _onPhone() async {
    await _run(() async {
      final app = context.read<AppState>();
      final res = await app.sendPhoneOtp(_phone.text.trim());
      final cid = res['challengeId'] as String?;
      if (cid == null || cid.isEmpty) {
        throw Exception(
          'Could not send a code. Check the number and try again.',
        );
      }
      _enterOtp(
        challengeId: cid,
        debugCode: res['debugCode']?.toString(),
        origin: _OtpOrigin.phone,
        purpose: 'login',
      );
    });
  }

  Future<void> _onOAuthPhone() async {
    final token = _linkToken;
    if (token == null) return;
    await _run(() async {
      final app = context.read<AppState>();
      final res = await app.linkOAuthPhone(
        linkToken: token,
        phoneE164: _phone.text.trim(),
      );
      final cid = res['challengeId'] as String?;
      if (cid == null || cid.isEmpty) {
        throw Exception('Could not send a code. Check the number and try again.');
      }
      _enterOtp(
        challengeId: cid,
        debugCode: res['debugCode']?.toString(),
        origin: _OtpOrigin.oauthPhone,
        purpose: 'verify_phone',
      );
    });
  }

  Future<void> _onVerify([String? code]) async {
    final cid = _challengeId;
    final next = (code ?? _otp.text).replaceAll(RegExp(r'\D'), '');
    if (cid == null || next.length != _otpLength || _busy || _verifiedFlash) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _otpMessage = null;
      _otpStatus = GtOtpStatus.idle;
    });
    try {
      await context.read<AppState>().verifyOtp(
            challengeId: cid,
            code: next,
          );
      if (!mounted) return;
      setState(() {
        _otpStatus = GtOtpStatus.success;
        _verifiedFlash = true;
        _otpMessage = 'Phone verified successfully';
        _busy = false;
      });
      _finishAuthed();
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _otpStatus = GtOtpStatus.error;
        _otpMessage = friendlyOtpError(e);
        _busy = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _otpStatus = GtOtpStatus.error;
        _otpMessage = friendlyOtpError(e);
        _busy = false;
      });
    }
  }

  Future<void> _onResend() async {
    if (_busy || _resendLeft > 0) return;
    setState(() {
      _busy = true;
      _resendNotice = null;
      _otpMessage = null;
      _otpStatus = GtOtpStatus.idle;
    });
    try {
      final app = context.read<AppState>();
      late Map<String, dynamic> res;
      if (_otpOrigin == _OtpOrigin.oauthPhone) {
        final token = _linkToken;
        if (token == null) throw Exception('Session expired. Go back and try again.');
        res = await app.linkOAuthPhone(
          linkToken: token,
          phoneE164: _phone.text.trim(),
        );
      } else {
        res = await app.sendPhoneOtp(
          _phone.text.trim(),
          purpose: _otpPurpose,
        );
      }
      final cid = res['challengeId'] as String?;
      if (cid == null || cid.isEmpty) {
        throw Exception('Could not send a new code.');
      }
      if (!mounted) return;
      setState(() {
        _challengeId = cid;
        _debugHint = res['debugCode']?.toString();
        _otp.clear();
        _resendNotice = 'A new verification code has been sent.';
        _busy = false;
      });
      _startResendTimer();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _otpStatus = GtOtpStatus.error;
        _otpMessage = friendlyOtpError(e);
        _busy = false;
      });
    }
  }

  void _onChangeNumber() {
    _resendTimer?.cancel();
    setState(() {
      _otp.clear();
      _challengeId = null;
      _debugHint = null;
      _otpStatus = GtOtpStatus.idle;
      _otpMessage = null;
      _resendNotice = null;
      _verifiedFlash = false;
      _error = null;
      switch (_otpOrigin) {
        case _OtpOrigin.register:
          _step = _AuthStep.register;
        case _OtpOrigin.oauthPhone:
          _step = _AuthStep.oauthPhone;
        case _OtpOrigin.email:
          _step = _AuthStep.email;
        case _OtpOrigin.phone:
          _step = _AuthStep.phone;
      }
    });
  }

  String get _title {
    switch (_step) {
      case _AuthStep.methods:
        return 'Log in or sign up';
      case _AuthStep.email:
        return 'Continue with email';
      case _AuthStep.register:
        return 'Create account';
      case _AuthStep.phone:
        return 'Continue with phone';
      case _AuthStep.oauthLocal:
        return _oauthProvider == 'google'
            ? 'Continue with Google'
            : 'Continue with Apple';
      case _AuthStep.oauthPhone:
        return 'Add your phone';
      case _AuthStep.otp:
        return 'Verify your phone';
      case _AuthStep.forgotPassword:
        return 'Reset password';
      case _AuthStep.resetPassword:
        return 'Set new password';
    }
  }

  String? get _subtitle {
    switch (_step) {
      case _AuthStep.methods:
        return 'Choose how you’d like to continue';
      case _AuthStep.email:
        return 'Sign in with your email and password';
      case _AuthStep.register:
        return 'We’ll verify your phone to secure your account';
      case _AuthStep.phone:
        return 'We’ll text a code to sign in or create your account';
      case _AuthStep.oauthLocal:
        final label = _oauthProvider == 'google' ? 'Google' : 'Apple';
        return 'Local/dev $label sign-in. Configure OAuth client IDs for production.';
      case _AuthStep.oauthPhone:
        return 'Passengers need a verified phone number to book rides.';
      case _AuthStep.otp:
        return 'Enter the 6-digit code sent to';
      case _AuthStep.forgotPassword:
        return 'Enter your registered email address to receive a verification code.';
      case _AuthStep.resetPassword:
        return 'Enter the 6-digit code sent to your phone and choose a new password.';
    }
  }

  VoidCallback? get _onBack {
    if (_busy) return null;
    switch (_step) {
      case _AuthStep.methods:
        return _close;
      case _AuthStep.email:
      case _AuthStep.phone:
      case _AuthStep.oauthLocal:
      case _AuthStep.oauthPhone:
        return _goMethods;
      case _AuthStep.register:
      case _AuthStep.forgotPassword:
        return () => setState(() {
              _step = _AuthStep.email;
              _error = null;
              _resetNotice = null;
            });
      case _AuthStep.resetPassword:
        return () => setState(() {
              _step = _AuthStep.forgotPassword;
              _error = null;
              _resetNotice = null;
            });
      case _AuthStep.otp:
        return _onChangeNumber;
    }
  }

  String _formatCountdown(int s) {
    final m = (s ~/ 60).toString().padLeft(2, '0');
    final sec = (s % 60).toString().padLeft(2, '0');
    return '$m:$sec';
  }

  @override
  Widget build(BuildContext context) {
    return GtAuthShell(
      title: _title,
      subtitle: _subtitle,
      onBack: _onBack,
      footer: (_step == _AuthStep.methods || _step == _AuthStep.register)
          ? Text.rich(
              TextSpan(
                text: 'By continuing, you agree to the ',
                style: const TextStyle(
                  fontSize: 12,
                  height: 1.45,
                  color: GtColors.textMuted,
                ),
                children: [
                  TextSpan(
                    text: 'CAN-RIDE Privacy Policy',
                    style: const TextStyle(
                      color: GtColors.brand,
                      fontWeight: FontWeight.w600,
                      decoration: TextDecoration.underline,
                    ),
                    recognizer: _privacyRecognizer,
                  ),
                  const TextSpan(text: ', as well as the '),
                  TextSpan(
                    text: 'CAN-RIDE Service Agreement',
                    style: const TextStyle(
                      color: GtColors.brand,
                      fontWeight: FontWeight.w600,
                      decoration: TextDecoration.underline,
                    ),
                    recognizer: _termsRecognizer,
                  ),
                  const TextSpan(text: '.'),
                ],
              ),
              textAlign: TextAlign.center,
            )
          : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_error != null && _step != _AuthStep.otp)
            GtAuthErrorBanner(message: _error!),
          if (_step == _AuthStep.methods) _methods(),
          if (_step == _AuthStep.email) _emailForm(),
          if (_step == _AuthStep.register) _registerForm(),
          if (_step == _AuthStep.phone) _phoneForm(),
          if (_step == _AuthStep.oauthLocal) _oauthLocalForm(),
          if (_step == _AuthStep.oauthPhone) _oauthPhoneForm(),
          if (_step == _AuthStep.otp) _otpForm(),
          if (_step == _AuthStep.forgotPassword) _forgotPasswordForm(),
          if (_step == _AuthStep.resetPassword) _resetPasswordForm(),
        ],
      ),
    );
  }

  Widget _methods() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        GtAuthMethodButton(
          leading: const _GoogleMark(),
          label: 'Continue with Google',
          emphasized: true,
          onPressed: _busy ? null : _onGoogle,
        ),
        const SizedBox(height: 10),
        GtAuthMethodButton(
          leading: const Icon(Icons.apple, size: 22, color: GtColors.text),
          label: 'Continue with Apple',
          onPressed: _busy ? null : _onApple,
        ),
        const SizedBox(height: 18),
        GtAuthMethodButton(
          leading: const Text(
            '@',
            style: TextStyle(
              fontSize: 20,
              fontWeight: FontWeight.w700,
              color: GtColors.text,
            ),
          ),
          label: 'Continue with email',
          onPressed: _busy ? null : _openEmailStep,
        ),
        const SizedBox(height: 10),
        GtAuthMethodButton(
          leading: const Icon(Icons.smartphone_outlined, color: GtColors.text),
          label: 'Continue with phone',
          onPressed: _busy
              ? null
              : () => setState(() {
                    _step = _AuthStep.phone;
                    _error = null;
                  }),
        ),
      ],
    );
  }

  Widget _emailForm() {
    return AutofillGroup(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextField(
            controller: _email,
            keyboardType: TextInputType.emailAddress,
            autofillHints: const [AutofillHints.email, AutofillHints.username],
            decoration: GtAuthFieldDecoration.of('Email'),
          ),
          const SizedBox(height: 12),
          GtAuthPasswordField(
            controller: _password,
            onSubmitted: (_) => _onEmailLogin(),
          ),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: GtAuthRememberMe(
                  value: _rememberMe,
                  onChanged: (v) => setState(() => _rememberMe = v ?? false),
                ),
              ),
              TextButton(
                onPressed: _busy ? null : _openForgotPassword,
                style: TextButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
                  visualDensity: VisualDensity.compact,
                ),
                child: const Text(
                  'Forgot password?',
                  style: TextStyle(
                    color: GtColors.brand,
                    fontWeight: FontWeight.w600,
                    fontSize: 13,
                  ),
                ),
              ),
            ],
          ),
          if (_hasSavedCredentials && _biometricAvailable) ...[
            const SizedBox(height: 12),
            GtAuthMethodButton(
              leading: const Icon(
                Icons.fingerprint,
                color: GtColors.text,
              ),
              label: _biometricLabel,
              emphasized: true,
              onPressed: _busy ? null : _onBiometricLogin,
            ),
          ],
          const SizedBox(height: 16),
          GtAuthPrimaryButton(
            label: 'Sign in',
            busy: _busy,
            onPressed: _onEmailLogin,
          ),
          TextButton(
            onPressed: _busy
                ? null
                : () => setState(() {
                      _step = _AuthStep.register;
                      _error = null;
                    }),
            child: const Text('Need an account? Register'),
          ),
        ],
      ),
    );
  }

  Widget _registerForm() {
    return AutofillGroup(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextField(
            controller: _name,
            autofillHints: const [AutofillHints.name],
            decoration: GtAuthFieldDecoration.of('Full name'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _email,
            keyboardType: TextInputType.emailAddress,
            autofillHints: const [AutofillHints.email, AutofillHints.username],
            decoration: GtAuthFieldDecoration.of('Email'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _phone,
            keyboardType: TextInputType.phone,
            autofillHints: const [AutofillHints.telephoneNumber],
            decoration: GtAuthFieldDecoration.of(
              'Phone (E.164)',
              hint: '+14165551234',
            ),
          ),
          const SizedBox(height: 12),
          GtAuthPasswordField(
            controller: _password,
            hint: '8+ characters',
            autofillHints: const [AutofillHints.newPassword],
          ),
          const SizedBox(height: 20),
          GtAuthPrimaryButton(
            label: 'Create account',
            busy: _busy,
            onPressed: _onRegister,
          ),
        ],
      ),
    );
  }

  Widget _phoneForm() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          controller: _phone,
          keyboardType: TextInputType.phone,
          autofillHints: const [AutofillHints.telephoneNumber],
          decoration: GtAuthFieldDecoration.of(
            'Phone (E.164)',
            hint: '+14165551234',
          ),
        ),
        const SizedBox(height: 20),
        GtAuthPrimaryButton(
          label: 'Send code',
          busy: _busy,
          onPressed: _onPhone,
        ),
      ],
    );
  }

  Widget _oauthLocalForm() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          controller: _name,
          autofillHints: const [AutofillHints.name],
          decoration: GtAuthFieldDecoration.of('Full name'),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _email,
          keyboardType: TextInputType.emailAddress,
          autofillHints: const [AutofillHints.email],
          decoration: GtAuthFieldDecoration.of('Email'),
        ),
        const SizedBox(height: 20),
        GtAuthPrimaryButton(
          label: 'Continue',
          busy: _busy,
          onPressed: _onOAuthLocal,
        ),
      ],
    );
  }

  Widget _oauthPhoneForm() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          controller: _phone,
          keyboardType: TextInputType.phone,
          autofillHints: const [AutofillHints.telephoneNumber],
          decoration: GtAuthFieldDecoration.of(
            'Phone (E.164)',
            hint: '+14165551234',
          ),
        ),
        const SizedBox(height: 20),
        GtAuthPrimaryButton(
          label: 'Send code',
          busy: _busy,
          onPressed: _onOAuthPhone,
        ),
      ],
    );
  }

  Widget _otpForm() {
    final complete =
        _otp.text.replaceAll(RegExp(r'\D'), '').length == _otpLength;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Text(
              maskPhoneE164(_phone.text),
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w700,
                color: GtColors.text,
              ),
            ),
            TextButton(
              onPressed: _busy ? null : _onChangeNumber,
              child: const Text(
                'Change',
                style: TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
          ],
        ),
        if (_debugHint != null) ...[
          const SizedBox(height: 8),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: const Color(0xFFFFFBEB),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: const Color(0xFFC9B07A)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'DEVELOPMENT MODE',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 0.4,
                    color: Color(0xFF8A6D2B),
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  'Test OTP: $_debugHint',
                  style: const TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: Color(0xFF5C4A1F),
                  ),
                ),
              ],
            ),
          ),
        ],
        const SizedBox(height: 20),
        GtOtpInput(
          controller: _otp,
          length: _otpLength,
          enabled: !_busy && !_verifiedFlash,
          status: _otpStatus,
          onChanged: (_) {
            if (_otpStatus == GtOtpStatus.error) {
              setState(() {
                _otpStatus = GtOtpStatus.idle;
                _otpMessage = null;
              });
            } else {
              setState(() {});
            }
          },
          onCompleted: (code) => _onVerify(code),
        ),
        if (_otpMessage != null) ...[
          const SizedBox(height: 12),
          Text(
            _otpStatus == GtOtpStatus.success
                ? '✓ $_otpMessage'
                : _otpMessage!,
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 13.5,
              height: 1.4,
              fontWeight: _otpStatus == GtOtpStatus.success
                  ? FontWeight.w600
                  : FontWeight.w400,
              color: _otpStatus == GtOtpStatus.error
                  ? GtColors.brandDark
                  : _otpStatus == GtOtpStatus.success
                      ? GtColors.green
                      : GtColors.textSecondary,
            ),
          ),
        ],
        if (_resendNotice != null && _otpMessage == null) ...[
          const SizedBox(height: 12),
          Text(
            '✓ $_resendNotice',
            textAlign: TextAlign.center,
            style: const TextStyle(
              fontSize: 13.5,
              fontWeight: FontWeight.w600,
              color: GtColors.green,
            ),
          ),
        ],
        const SizedBox(height: 18),
        const Text(
          "Didn't receive a code?",
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 13.5, color: GtColors.textSecondary),
        ),
        const SizedBox(height: 4),
        if (_resendLeft > 0)
          Text(
            'Resend code in ${_formatCountdown(_resendLeft)}',
            textAlign: TextAlign.center,
            style: const TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.w600,
              color: GtColors.text,
            ),
          )
        else
          TextButton(
            onPressed: _busy ? null : _onResend,
            child: Text(
              _busy ? 'Sending…' : 'Resend code',
              style: const TextStyle(fontWeight: FontWeight.w700),
            ),
          ),
        const SizedBox(height: 20),
        GtAuthPrimaryButton(
          label: _verifiedFlash ? '✓ Phone verified' : 'Verify & Continue',
          busy: _busy,
          onPressed: (!_busy && complete && !_verifiedFlash) ? _onVerify : null,
        ),
        const SizedBox(height: 16),
        const Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(Icons.lock_outline, size: 14, color: GtColors.textMuted),
            SizedBox(width: 6),
            Flexible(
              child: Text(
                'Secure verification · Your information is protected',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12, color: GtColors.textMuted),
              ),
            ),
          ],
        ),
      ],
    );
  }

  void _openForgotPassword() {
    setState(() {
      _step = _AuthStep.forgotPassword;
      _error = null;
      _resetNotice = null;
      _resetOtp.clear();
      _newPassword.clear();
      _confirmPassword.clear();
    });
  }

  Future<void> _onRequestPasswordReset({bool isResend = false}) async {
    final email = _email.text.trim();
    if (email.isEmpty || !email.contains('@')) {
      setState(() => _error = 'Please enter a valid email address.');
      return;
    }
    await _run(() async {
      final app = context.read<AppState>();
      final res = await app.requestPasswordReset(email: email);
      final cid = res['challengeId'] as String?;
      final debugCode = res['debugCode']?.toString();
      if (cid == null || cid.isEmpty) {
        setState(() {
          _resetNotice = res['message']?.toString() ??
              'If an account exists with this email, a verification code has been sent.';
        });
        return;
      }
      setState(() {
        _challengeId = cid;
        _debugHint = debugCode;
        _step = _AuthStep.resetPassword;
        _error = null;
        _resetNotice =
            isResend ? 'Verification code resent successfully.' : null;
        _resendLeft = _resendSeconds;
      });
      _startResendTimer();
    });
  }

  Future<void> _onConfirmPasswordReset() async {
    final cid = _challengeId;
    final code = _resetOtp.text.replaceAll(RegExp(r'\D'), '');
    final newPass = _newPassword.text;
    final confirmPass = _confirmPassword.text;

    if (cid == null || cid.isEmpty) {
      setState(() => _error = 'Session expired. Please request a new code.');
      return;
    }
    if (code.length != _otpLength) {
      setState(() => _error = 'Please enter the 6-digit verification code.');
      return;
    }
    if (newPass.length < 8) {
      setState(
          () => _error = 'New password must be at least 8 characters long.');
      return;
    }
    if (newPass != confirmPass) {
      setState(() => _error = 'Passwords do not match. Please re-enter.');
      return;
    }

    await _run(() async {
      final app = context.read<AppState>();
      await app.confirmPasswordReset(
        challengeId: cid,
        code: code,
        newPassword: newPass,
      );

      _resetOtp.clear();
      _newPassword.clear();
      _confirmPassword.clear();

      if (!mounted) return;
      setState(() {
        _step = _AuthStep.email;
        _password.clear();
        _error = null;
        _debugHint = null;
      });

      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Password reset successfully. Please sign in with your new password.',
          ),
          backgroundColor: GtColors.green,
          duration: Duration(seconds: 4),
        ),
      );
    });
  }

  Widget _forgotPasswordForm() {
    return AutofillGroup(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextField(
            controller: _email,
            keyboardType: TextInputType.emailAddress,
            autofillHints: const [AutofillHints.email, AutofillHints.username],
            decoration: GtAuthFieldDecoration.of(
              'Registered email',
              hint: 'name@example.com',
            ),
            onSubmitted: (_) => _onRequestPasswordReset(),
          ),
          if (_resetNotice != null) ...[
            const SizedBox(height: 12),
            Text(
              _resetNotice!,
              style: const TextStyle(
                color: GtColors.green,
                fontSize: 13,
                fontWeight: FontWeight.w600,
              ),
              textAlign: TextAlign.center,
            ),
          ],
          const SizedBox(height: 16),
          GtAuthPrimaryButton(
            label: 'Send verification code',
            busy: _busy,
            onPressed: () => _onRequestPasswordReset(),
          ),
          const SizedBox(height: 8),
          TextButton(
            onPressed: _busy
                ? null
                : () => setState(() {
                      _step = _AuthStep.email;
                      _error = null;
                      _resetNotice = null;
                    }),
            child: const Text('Back to sign in'),
          ),
        ],
      ),
    );
  }

  Widget _resetPasswordForm() {
    return AutofillGroup(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_debugHint != null) ...[
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              margin: const EdgeInsets.only(bottom: 16),
              decoration: BoxDecoration(
                color: const Color(0xFFFFFBEB),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: const Color(0xFFC9B07A)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'DEVELOPMENT MODE',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.4,
                      color: Color(0xFF8A6D2B),
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    'Test Reset Code: $_debugHint',
                    style: const TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: Color(0xFF5C4A1F),
                    ),
                  ),
                ],
              ),
            ),
          ],
          TextField(
            controller: _resetOtp,
            keyboardType: TextInputType.number,
            maxLength: _otpLength,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            decoration: GtAuthFieldDecoration.of(
              '6-digit verification code',
              hint: 'Enter 6-digit code',
            ),
          ),
          const SizedBox(height: 12),
          GtAuthPasswordField(
            controller: _newPassword,
            label: 'New password',
            hint: 'Minimum 8 characters',
            autofillHints: const [AutofillHints.newPassword],
          ),
          const SizedBox(height: 12),
          GtAuthPasswordField(
            controller: _confirmPassword,
            label: 'Confirm new password',
            hint: 'Re-enter your new password',
            autofillHints: const [AutofillHints.newPassword],
            onSubmitted: (_) => _onConfirmPasswordReset(),
          ),
          if (_resetNotice != null) ...[
            const SizedBox(height: 12),
            Text(
              _resetNotice!,
              style: const TextStyle(
                color: GtColors.green,
                fontSize: 13,
                fontWeight: FontWeight.w600,
              ),
              textAlign: TextAlign.center,
            ),
          ],
          const SizedBox(height: 16),
          GtAuthPrimaryButton(
            label: 'Reset password',
            busy: _busy,
            onPressed: _onConfirmPasswordReset,
          ),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Text(
                "Didn't receive a code?",
                style: TextStyle(fontSize: 13, color: GtColors.textSecondary),
              ),
              TextButton(
                onPressed: (_busy || _resendLeft > 0)
                    ? null
                    : () => _onRequestPasswordReset(isResend: true),
                child: Text(
                  _resendLeft > 0
                      ? 'Resend (${_formatCountdown(_resendLeft)})'
                      : 'Resend',
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
          TextButton(
            onPressed: _busy
                ? null
                : () => setState(() {
                      _step = _AuthStep.email;
                      _error = null;
                      _resetNotice = null;
                    }),
            child: const Text('Cancel and back to sign in'),
          ),
        ],
      ),
    );
  }
}

class _GoogleMark extends StatelessWidget {
  const _GoogleMark();

  @override
  Widget build(BuildContext context) {
    return const Text(
      'G',
      style: TextStyle(
        fontSize: 20,
        fontWeight: FontWeight.w800,
        color: Color(0xFFEA4335),
      ),
    );
  }
}
