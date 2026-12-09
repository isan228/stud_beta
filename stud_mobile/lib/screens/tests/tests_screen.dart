import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/widgets/cards.dart';
import '../../core/widgets/state_views.dart';
import '../../models/test.dart';
import '../../providers/auth_provider.dart';
import '../../services/favorites_service.dart';
import '../../services/tests_service.dart';

class TestsScreen extends ConsumerStatefulWidget {
  const TestsScreen({super.key});

  @override
  ConsumerState<TestsScreen> createState() => _TestsScreenState();
}

class _TestsScreenState extends ConsumerState<TestsScreen> {
  List<Subject> _subjects = [];
  final Set<int> _favoriteSubjectIds = {};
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
      final subjects = await ref.read(testsServiceProvider).getSubjects();
      final auth = ref.read(authProvider);
      final favIds = <int>{};
      if (auth.isAuthenticated) {
        try {
          final catalog = await ref.read(favoritesServiceProvider).getCatalogFavorites();
          for (final s in catalog.subjects) {
            final id = s['id'];
            if (id is int) favIds.add(id);
          }
        } catch (_) {}
      }
      if (!mounted) return;
      setState(() {
        _subjects = subjects;
        _favoriteSubjectIds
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

  Future<void> _toggleFavorite(Subject subject) async {
    if (!ref.read(authProvider).isAuthenticated) {
      context.push('/login');
      return;
    }
    final isFav = _favoriteSubjectIds.contains(subject.id);
    try {
      final svc = ref.read(favoritesServiceProvider);
      if (isFav) {
        await svc.removeCatalogFavorite('subject', subject.id);
        setState(() => _favoriteSubjectIds.remove(subject.id));
      } else {
        await svc.addCatalogFavorite('subject', subject.id);
        setState(() => _favoriteSubjectIds.add(subject.id));
      }
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const LoadingView();
    if (_error != null) return ErrorView(message: _error!, onRetry: _load);

    return RefreshIndicator(
      onRefresh: _load,
      child: _subjects.isEmpty
          ? ListView(
              children: const [
                SizedBox(height: 120),
                EmptyView(message: 'Предметы не найдены'),
              ],
            )
          : ListView.builder(
              padding: const EdgeInsets.all(16),
              itemCount: _subjects.length + 1,
              itemBuilder: (context, index) {
                if (index == 0) {
                  return Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: OutlinedButton.icon(
                      onPressed: () => context.push('/flashcards'),
                      icon: const Icon(Icons.style_outlined),
                      label: const Text('Карточки'),
                    ),
                  );
                }
                final subject = _subjects[index - 1];
                return Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: SubjectTile(
                    name: subject.name,
                    isFavorite: _favoriteSubjectIds.contains(subject.id),
                    onFavorite: () => _toggleFavorite(subject),
                    onTap: () => context.push(
                      '/tests/subject/${subject.id}?name=${Uri.encodeComponent(subject.name)}',
                    ),
                  ),
                );
              },
            ),
    );
  }
}
