import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/utils/helpers.dart';
import '../../core/widgets/state_views.dart';
import '../../services/tests_service.dart';

class UsmleHistoryScreen extends ConsumerStatefulWidget {
  const UsmleHistoryScreen({super.key});

  @override
  ConsumerState<UsmleHistoryScreen> createState() => _UsmleHistoryScreenState();
}

class _UsmleHistoryScreenState extends ConsumerState<UsmleHistoryScreen> {
  bool _loading = true;
  String? _error;
  List<Map<String, dynamic>> _rows = [];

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
      final raw = await ref.read(testsServiceProvider).getUsmleHistory();
      if (!mounted) return;
      setState(() {
        _rows = raw
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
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

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('История USMLE')),
      body: _loading
          ? const LoadingView()
          : _error != null
              ? ErrorView(message: _error!, onRetry: _load)
              : _rows.isEmpty
                  ? const EmptyView(message: 'Пока нет результатов', icon: Icons.history)
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView.builder(
                        padding: const EdgeInsets.all(16),
                        itemCount: _rows.length,
                        itemBuilder: (context, i) {
                          final r = _rows[i];
                          final id = r['id'] as int?;
                          final name = r['testName']?.toString() ??
                              r['Test']?['name']?.toString() ??
                              'Результат';
                          final score = r['score'];
                          final total = r['totalQuestions'];
                          final created = r['createdAt']?.toString();
                          return Card(
                            child: ListTile(
                              title: Text(name),
                              subtitle: Text(
                                [
                                  if (score != null && total != null) '$score/$total',
                                  if (created != null) formatDate(DateTime.tryParse(created)),
                                ].where((e) => e.toString().isNotEmpty).join(' • '),
                              ),
                              trailing: id != null ? const Icon(Icons.chevron_right) : null,
                              onTap: id == null ? null : () => context.push('/test-review/$id'),
                            ),
                          );
                        },
                      ),
                    ),
    );
  }
}
