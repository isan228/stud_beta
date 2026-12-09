import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../config/app_config.dart';

/// Платная регистрация (Finik) — тот же поток, что на сайте, внутри приложения.
class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key});

  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  var _showWeb = false;
  late final WebViewController _controller;
  var _loading = true;

  @override
  void initState() {
    super.initState();
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(
        NavigationDelegate(
          onPageStarted: (_) {
            if (mounted) setState(() => _loading = true);
          },
          onPageFinished: (_) {
            if (mounted) setState(() => _loading = false);
          },
        ),
      );
  }

  Future<void> _openInApp() async {
    setState(() {
      _showWeb = true;
      _loading = true;
    });
    await _controller.loadRequest(Uri.parse('${AppConfig.baseUrl}/register'));
  }

  Future<void> _openExternal() async {
    await launchUrl(
      Uri.parse('${AppConfig.baseUrl}/register'),
      mode: LaunchMode.externalApplication,
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    if (_showWeb) {
      return Scaffold(
        appBar: AppBar(
          title: const Text('Регистрация'),
          leading: IconButton(
            icon: const Icon(Icons.close),
            onPressed: () => setState(() => _showWeb = false),
          ),
          actions: [
            IconButton(
              icon: const Icon(Icons.open_in_browser),
              onPressed: _openExternal,
            ),
          ],
        ),
        body: Stack(
          children: [
            WebViewWidget(controller: _controller),
            if (_loading) const LinearProgressIndicator(),
          ],
        ),
      );
    }

    return Scaffold(
      appBar: AppBar(title: const Text('Регистрация')),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Icon(Icons.lock_outline, size: 48, color: theme.colorScheme.primary),
              const SizedBox(height: 16),
              Text('Регистрация', style: theme.textTheme.headlineSmall),
              const SizedBox(height: 12),
              Text(
                'Как на stud.kg: регистрация платная. Оплата через Finik, '
                'после оплаты войдите тем же логином и паролем.',
                style: theme.textTheme.bodyLarge?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                  height: 1.45,
                ),
              ),
              const SizedBox(height: 28),
              FilledButton.icon(
                onPressed: _openInApp,
                icon: const Icon(Icons.payment),
                label: const Text('Оплатить и зарегистрироваться'),
              ),
              const SizedBox(height: 12),
              OutlinedButton(
                onPressed: _openExternal,
                child: const Text('Открыть в браузере'),
              ),
              const SizedBox(height: 12),
              TextButton(
                onPressed: () => context.go('/login'),
                child: const Text('Уже есть аккаунт — войти'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
