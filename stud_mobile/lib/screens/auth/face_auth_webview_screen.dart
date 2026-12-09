import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../config/app_config.dart';

class FaceAuthResult {
  const FaceAuthResult({required this.token, this.userJson});

  final String token;
  final Map<String, dynamic>? userJson;
}

/// Face ID через тот же `face-id.js`, что на сайте (WebView + JS channel).
class FaceAuthWebViewScreen extends StatefulWidget {
  const FaceAuthWebViewScreen({
    super.key,
    required this.mode,
    this.challengeToken,
  });

  /// `verify` (после пароля) или `login` (только лицо).
  final String mode;
  final String? challengeToken;

  @override
  State<FaceAuthWebViewScreen> createState() => _FaceAuthWebViewScreenState();
}

class _FaceAuthWebViewScreenState extends State<FaceAuthWebViewScreen> {
  late final WebViewController _controller;
  var _loading = true;

  @override
  void initState() {
    super.initState();
    final qp = <String, String>{
      'mode': widget.mode,
      if (widget.challengeToken != null && widget.challengeToken!.isNotEmpty)
        'challengeToken': widget.challengeToken!,
    };
    final uri = Uri.parse('${AppConfig.baseUrl}/mobile-face.html').replace(queryParameters: qp);

    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..addJavaScriptChannel(
        'StudMobileFace',
        onMessageReceived: (message) {
          try {
            final data = jsonDecode(message.message) as Map<String, dynamic>;
            if (data['cancelled'] == true) {
              Navigator.of(context).pop();
              return;
            }
            if (data['ok'] == true && data['token'] is String) {
              Navigator.of(context).pop(
                FaceAuthResult(
                  token: data['token'] as String,
                  userJson: data['user'] is Map
                      ? Map<String, dynamic>.from(data['user'] as Map)
                      : null,
                ),
              );
              return;
            }
          } catch (_) {}
        },
      )
      ..setNavigationDelegate(
        NavigationDelegate(
          onPageFinished: (_) {
            if (mounted) setState(() => _loading = false);
          },
        ),
      )
      ..loadRequest(uri);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.mode == 'login' ? 'Вход по лицу' : 'Подтверждение лицом'),
      ),
      body: Stack(
        children: [
          WebViewWidget(controller: _controller),
          if (_loading) const Center(child: CircularProgressIndicator()),
        ],
      ),
    );
  }
}
