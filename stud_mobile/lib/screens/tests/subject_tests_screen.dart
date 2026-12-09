import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/widgets/cards.dart';
import '../../core/widgets/state_views.dart';
import '../../models/test.dart';
import '../../providers/auth_provider.dart';
import '../../services/favorites_service.dart';
import '../../services/tests_service.dart';

class SubjectTestsScreen extends ConsumerStatefulWidget {
  const SubjectTestsScreen({
    super.key,
    required this.subjectId,
    required this.subjectName,
  });

  final int subjectId;
  final String subjectName;

  @override
  ConsumerState<SubjectTestsScreen> createState() => _SubjectTestsScreenState();
}

class _SubjectTestsScreenState extends ConsumerState<SubjectTestsScreen> {
  List<TestItem> _tests = [];
  final Set<int> _favoriteTestIds = {};
  bool _loading = true;
  String? _error;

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
      final tests = await ref.read(testsServiceProvider).getSubjectTests(widget.subjectId);
      final auth = ref.read(authProvider);
      final favIds = <int>{};
      if (auth.isAuthenticated) {
        try {
          final catalog = await ref.read(favoritesServiceProvider).getCatalogFavorites();
          for (final t in catalog.tests) {
            favIds.add(t.id);
          }
        } catch (_) {}
      }
      if (!mounted) return;
      setState(() {
        _tests = tests;
        _favoriteTestIds
          ..clear()
          ..addAll(favIds);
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

  Future<void> _toggleFavorite(TestItem test) async {
    if (!ref.read(authProvider).isAuthenticated) {
      context.push('/login');
      return;
    }
    final isFav = _favoriteTestIds.contains(test.id);
    try {
      final svc = ref.read(favoritesServiceProvider);
      if (isFav) {
        await svc.removeCatalogFavorite('test', test.id);
        setState(() => _favoriteTestIds.remove(test.id));
      } else {
        await svc.addCatalogFavorite('test', test.id);
        setState(() => _favoriteTestIds.add(test.id));
      }
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(widget.subjectName)),
      body: _loading
          ? const LoadingView()
          : _error != null
              ? ErrorView(message: _error!, onRetry: _load)
              : RefreshIndicator(
                  onRefresh: _load,
                  child: _tests.isEmpty
                      ? ListView(
                          children: const [
                            SizedBox(height: 120),
                            EmptyView(message: 'Тесты не найдены'),
                          ],
                        )
                      : ListView.builder(
                          padding: const EdgeInsets.all(16),
                          itemCount: _tests.length,
                          itemBuilder: (context, index) {
                            final test = _tests[index];
                            return Padding(
                              padding: const EdgeInsets.only(bottom: 8),
                              child: TestCard(
                                title: test.name,
                                subtitle: test.description,
                                questionCount: test.totalQuestions,
                                isFree: test.isFree,
                                isFavorite: _favoriteTestIds.contains(test.id),
                                onFavorite: () => _toggleFavorite(test),
                                onTap: () => context.push(
                                  '/test-settings/${test.id}?name=${Uri.encodeComponent(test.name)}',
                                ),
                              ),
                            );
                          },
                        ),
                ),
    );
  }
}
