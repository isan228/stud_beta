import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/widgets/state_views.dart';
import '../../models/question.dart';
import '../../providers/test_session.dart';
import '../../services/tests_service.dart';

class UsmleBlockExamScreen extends ConsumerStatefulWidget {
  const UsmleBlockExamScreen({
    super.key,
    required this.testId,
    required this.testName,
    required this.kind, // self_assessment | nbme
  });

  final int testId;
  final String testName;
  final String kind;

  @override
  ConsumerState<UsmleBlockExamScreen> createState() => _UsmleBlockExamScreenState();
}

class _UsmleBlockExamScreenState extends ConsumerState<UsmleBlockExamScreen> {
  bool _loading = true;
  String? _error;
  Map<String, dynamic>? _meta;
  List<Map<String, dynamic>> _blocks = [];

  bool get _isNbme => widget.kind == 'nbme';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final data = await ref.read(testsServiceProvider).getBlockExamBlocks(
            testId: widget.testId,
            kind: widget.kind,
          );
      if (!mounted) return;
      setState(() {
        _meta = data;
        _blocks = (data['blocks'] as List? ?? [])
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList();
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  Future<void> _start(Map<String, dynamic> block) async {
    final index = block['blockIndex'] as int?;
    if (index == null) return;
    if (block['ready'] != true) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('В блоке недостаточно вопросов')),
      );
      return;
    }
    try {
      final started = await ref.read(testsServiceProvider).startBlockExam(
            testId: widget.testId,
            blockIndex: index,
            kind: widget.kind,
          );
      final questions = (started['questions'] as List? ?? [])
          .map((e) => Question.fromJson(e as Map<String, dynamic>))
          .toList();
      if (questions.isEmpty) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Сервер не вернул вопросы блока')),
        );
        return;
      }
      final timerMinutes = started['timerMinutes'] as int? ?? 60;
      testSessionHolder.active = TestSessionState(
        testId: widget.testId,
        testName: '${widget.testName} · Block #$index',
        settings: TestSettings(
          questionCount: questions.length,
          randomizeAnswers: true,
          instantFeedbackMode: false,
          timerMinutes: timerMinutes,
        ),
        questions: questions,
        program: 'usmle',
      );
      if (!mounted) return;
      context.push('/test-session');
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(_isNbme ? 'NBME' : 'Self-Assessment'),
      ),
      body: _loading
          ? const LoadingView()
          : _error != null
              ? ErrorView(message: _error!, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(
                    padding: const EdgeInsets.all(16),
                    children: [
                      Text(widget.testName, style: Theme.of(context).textTheme.titleLarge),
                      const SizedBox(height: 8),
                      Text(
                        _meta?['questionsPerBlock'] != null
                            ? '${_meta!['questionsPerBlock']} вопросов · ${_meta!['timerMinutes'] ?? 60} мин на блок'
                            : 'Блоки экзамена',
                        style: Theme.of(context).textTheme.bodyMedium,
                      ),
                      const SizedBox(height: 16),
                      ..._blocks.map((b) {
                        final ready = b['ready'] == true;
                        final complete = b['status'] == 'complete';
                        final score = b['score'];
                        final total = b['totalQuestions'];
                        return Card(
                          child: ListTile(
                            title: Text(b['blockId']?.toString() ?? 'Block'),
                            subtitle: Text(
                              complete
                                  ? 'Завершён${score != null && total != null ? ': $score/$total' : ''}'
                                  : ready
                                      ? 'Готов к запуску'
                                      : 'Мало вопросов в пуле (${b['availableQuestions'] ?? 0})',
                            ),
                            trailing: complete
                                ? const Icon(Icons.check_circle, color: Colors.green)
                                : FilledButton(
                                    onPressed: ready ? () => _start(b) : null,
                                    child: const Text('Старт'),
                                  ),
                          ),
                        );
                      }),
                    ],
                  ),
                ),
    );
  }
}
