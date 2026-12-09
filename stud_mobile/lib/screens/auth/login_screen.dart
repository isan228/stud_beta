import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/api_exception.dart';
import '../../providers/auth_provider.dart';
import '../../services/auth_service.dart';
import 'face_auth_webview_screen.dart';

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _identifierController = TextEditingController();
  final _passwordController = TextEditingController();
  final _tgCodeController = TextEditingController();

  bool _obscure = true;
  bool _faceEnabled = true;
  bool _telegramEnabled = false;
  bool _tgMode = false;
  String? _tgLoginToken;

  @override
  void initState() {
    super.initState();
    _loadMethods();
  }

  Future<void> _loadMethods() async {
    try {
      final m = await ref.read(authServiceProvider).getLoginMethods();
      if (!mounted) return;
      setState(() {
        _faceEnabled = m['face'] != false;
        _telegramEnabled = m['telegram'] == true;
      });
    } catch (_) {}
  }

  @override
  void dispose() {
    _identifierController.dispose();
    _passwordController.dispose();
    _tgCodeController.dispose();
    super.dispose();
  }

  void _goAfterLogin() {
    final redirect = GoRouterState.of(context).uri.queryParameters['redirect'];
    context.go(redirect ?? '/');
  }

  Future<void> _completeFace(FaceAuthResult result) async {
    await ref.read(authProvider.notifier).completeWithToken(result.token);
    if (!mounted) return;
    _goAfterLogin();
  }

  Future<void> _openFace({required String mode, String? challengeToken}) async {
    final result = await Navigator.of(context).push<FaceAuthResult>(
      MaterialPageRoute(
        builder: (_) => FaceAuthWebViewScreen(
          mode: mode,
          challengeToken: challengeToken,
        ),
      ),
    );
    if (result == null || !mounted) return;
    try {
      await _completeFace(result);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e is ApiException ? e.message : 'Ошибка входа')),
      );
    }
  }

  Future<void> _submitPassword() async {
    if (!_formKey.currentState!.validate()) return;
    try {
      await ref.read(authProvider.notifier).login(
            _identifierController.text.trim(),
            _passwordController.text,
          );
      if (!mounted) return;
      _goAfterLogin();
    } on FaceLoginRequiredException catch (e) {
      if (!mounted) return;
      await _openFace(mode: 'verify', challengeToken: e.challengeToken);
    } catch (e) {
      if (!mounted) return;
      final msg = e is ApiException ? e.message : 'Ошибка входа';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
    }
  }

  Future<void> _requestTgCode() async {
    final id = _identifierController.text.trim();
    if (id.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Введите email или никнейм')),
      );
      return;
    }
    try {
      final token = await ref.read(authServiceProvider).requestTelegramCode(id);
      if (!mounted) return;
      setState(() {
        _tgLoginToken = token;
        _tgMode = true;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Код отправлен в Telegram')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e is ApiException ? e.message : e.toString())),
      );
    }
  }

  Future<void> _verifyTgCode() async {
    final code = _tgCodeController.text.trim();
    final token = _tgLoginToken;
    if (token == null || code.length != 4) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Введите 4 цифры из Telegram')),
      );
      return;
    }
    try {
      await ref.read(authProvider.notifier).loginWithTelegram(
            identifier: _identifierController.text.trim(),
            code: code,
            loginToken: token,
          );
      if (!mounted) return;
      _goAfterLogin();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e is ApiException ? e.message : e.toString())),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final loading = ref.watch(authProvider).isLoading;

    return Scaffold(
      appBar: AppBar(title: const Text('Вход')),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('Добро пожаловать', style: Theme.of(context).textTheme.headlineSmall),
                const SizedBox(height: 8),
                Text(
                  'Те же способы, что на сайте: пароль, Face ID, Telegram.',
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant,
                      ),
                ),
                const SizedBox(height: 24),
                TextFormField(
                  controller: _identifierController,
                  decoration: const InputDecoration(labelText: 'Email или никнейм'),
                  textInputAction: TextInputAction.next,
                  validator: (v) =>
                      (!_tgMode && (v == null || v.trim().isEmpty)) ? 'Обязательное поле' : null,
                ),
                if (!_tgMode) ...[
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _passwordController,
                    decoration: InputDecoration(
                      labelText: 'Пароль',
                      suffixIcon: IconButton(
                        icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                        onPressed: () => setState(() => _obscure = !_obscure),
                      ),
                    ),
                    obscureText: _obscure,
                    validator: (v) => (v == null || v.length < 6) ? 'Минимум 6 символов' : null,
                    onFieldSubmitted: (_) => _submitPassword(),
                  ),
                  const SizedBox(height: 24),
                  FilledButton(
                    onPressed: loading ? null : _submitPassword,
                    child: loading
                        ? const SizedBox(
                            height: 20,
                            width: 20,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Text('Войти'),
                  ),
                  if (_faceEnabled) ...[
                    const SizedBox(height: 12),
                    OutlinedButton.icon(
                      onPressed: loading ? null : () => _openFace(mode: 'login'),
                      icon: const Icon(Icons.face_retouching_natural),
                      label: const Text('Войти по лицу'),
                    ),
                  ],
                  if (_telegramEnabled) ...[
                    const SizedBox(height: 12),
                    OutlinedButton.icon(
                      onPressed: loading ? null : _requestTgCode,
                      icon: const Icon(Icons.telegram),
                      label: const Text('Код из Telegram'),
                    ),
                  ],
                ] else ...[
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: _tgCodeController,
                    decoration: const InputDecoration(labelText: 'Код из Telegram'),
                    keyboardType: TextInputType.number,
                    maxLength: 4,
                    onChanged: (v) {
                      if (v.trim().length == 4) _verifyTgCode();
                    },
                  ),
                  const SizedBox(height: 12),
                  FilledButton(
                    onPressed: loading ? null : _verifyTgCode,
                    child: const Text('Подтвердить код'),
                  ),
                  TextButton(
                    onPressed: () => setState(() {
                      _tgMode = false;
                      _tgLoginToken = null;
                      _tgCodeController.clear();
                    }),
                    child: const Text('Назад к паролю'),
                  ),
                ],
                const SizedBox(height: 12),
                TextButton(
                  onPressed: () => context.push('/register'),
                  child: const Text('Нет аккаунта? Регистрация на сайте'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
