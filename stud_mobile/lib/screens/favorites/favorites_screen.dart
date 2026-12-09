import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/widgets/state_views.dart';
import '../../models/question.dart';
import '../../models/test.dart';
import '../../providers/test_session.dart';
import '../../services/favorites_service.dart';

class FavoritesScreen extends ConsumerStatefulWidget {
  const FavoritesScreen({super.key});

  @override
  ConsumerState<FavoritesScreen> createState() => _FavoritesScreenState();
}

class _FavoritesScreenState extends ConsumerState<FavoritesScreen>
    with SingleTickerProviderStateMixin {
  late final TabController _tabs;
  List<Question> _questions = [];
  List<Map<String, dynamic>> _subjects = [];
  List<TestItem> _tests = [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _tabs = TabController(length: 2, vsync: this);
    _load();
  }

  @override
  void dispose() {
    _tabs.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final fav = ref.read(favoritesServiceProvider);
      final questions = await fav.getFavorites();
      final catalog = await fav.getCatalogFavorites();
      if (!mounted) return;
      setState(() {
        _questions = questions;
        _subjects = catalog.subjects;
        _tests = catalog.tests;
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

  Future<void> _removeQuestion(int questionId) async {
    try {
      await ref.read(favoritesServiceProvider).removeFavorite(questionId);
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  Future<void> _startFromFavorites() async {
    if (_questions.isEmpty) return;
    // Берём вопросы как готовую сессию (как «Пройти из избранного» на сайте)
    testSessionHolder.active = TestSessionState(
      testId: 0,
      testName: 'Избранное',
      settings: TestSettings(
        questionCount: _questions.length,
        randomizeAnswers: true,
        instantFeedbackMode: false,
      ),
      questions: _questions,
      program: 'university',
    );
    if (!mounted) return;
    context.push('/test-session');
  }

  Future<void> _openCatalogTest(TestItem test) async {
    context.push(
      '/test-settings/${test.id}?name=${Uri.encodeComponent(test.name)}&program=${test.programType ?? 'university'}',
    );
  }

  Future<void> _openCatalogSubject(Map<String, dynamic> subject) async {
    final id = subject['id'] as int?;
    final name = subject['name']?.toString() ?? 'Предмет';
    if (id == null) return;
    context.push('/tests/subject/$id?name=${Uri.encodeComponent(name)}');
  }

  Future<void> _removeCatalog(String type, int id) async {
    try {
      await ref.read(favoritesServiceProvider).removeCatalogFavorite(type, id);
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Избранное'),
        bottom: TabBar(
          controller: _tabs,
          tabs: const [
            Tab(text: 'Вопросы'),
            Tab(text: 'Каталог'),
          ],
        ),
        actions: [
          if (_questions.isNotEmpty)
            TextButton(
              onPressed: _startFromFavorites,
              child: const Text('Пройти'),
            ),
        ],
      ),
      body: _loading
          ? const LoadingView()
          : _error != null
              ? ErrorView(message: _error!, onRetry: _load)
              : TabBarView(
                  controller: _tabs,
                  children: [
                    _questions.isEmpty
                        ? const EmptyView(message: 'Нет избранных вопросов', icon: Icons.bookmark_outline)
                        : RefreshIndicator(
                            onRefresh: _load,
                            child: ListView.builder(
                              padding: const EdgeInsets.all(16),
                              itemCount: _questions.length,
                              itemBuilder: (context, index) {
                                final q = _questions[index];
                                return Card(
                                  child: ListTile(
                                    title: Text(q.text, maxLines: 3, overflow: TextOverflow.ellipsis),
                                    trailing: IconButton(
                                      icon: const Icon(Icons.delete_outline),
                                      onPressed: () => _removeQuestion(q.id),
                                    ),
                                  ),
                                );
                              },
                            ),
                          ),
                    RefreshIndicator(
                      onRefresh: _load,
                      child: ListView(
                        padding: const EdgeInsets.all(16),
                        children: [
                          if (_subjects.isEmpty && _tests.isEmpty)
                            const Padding(
                              padding: EdgeInsets.only(top: 48),
                              child: EmptyView(
                                message: 'Нет избранных предметов и тестов',
                                icon: Icons.folder_outlined,
                              ),
                            ),
                          if (_subjects.isNotEmpty) ...[
                            Text('Предметы', style: Theme.of(context).textTheme.titleMedium),
                            const SizedBox(height: 8),
                            ..._subjects.map((s) {
                              final id = s['id'] as int? ?? 0;
                              return Card(
                                child: ListTile(
                                  title: Text(s['name']?.toString() ?? 'Предмет'),
                                  subtitle: Text(
                                    '${s['testCount'] ?? 0} тестов · ${s['questionCount'] ?? 0} вопросов',
                                  ),
                                  onTap: () => _openCatalogSubject(s),
                                  trailing: IconButton(
                                    icon: const Icon(Icons.delete_outline),
                                    onPressed: () => _removeCatalog('subject', id),
                                  ),
                                ),
                              );
                            }),
                            const SizedBox(height: 16),
                          ],
                          if (_tests.isNotEmpty) ...[
                            Text('Тесты', style: Theme.of(context).textTheme.titleMedium),
                            const SizedBox(height: 8),
                            ..._tests.map((t) {
                              return Card(
                                child: ListTile(
                                  title: Text(t.name),
                                  subtitle: Text(t.programType ?? ''),
                                  onTap: () => _openCatalogTest(t),
                                  trailing: IconButton(
                                    icon: const Icon(Icons.delete_outline),
                                    onPressed: () => _removeCatalog('test', t.id),
                                  ),
                                ),
                              );
                            }),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
    );
  }
}
