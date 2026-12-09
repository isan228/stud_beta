import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/widgets/state_views.dart';
import '../../models/flashcard.dart';
import '../../services/flashcards_service.dart';
import 'flashcard_session_screen.dart';

class FlashcardsScreen extends ConsumerStatefulWidget {
  const FlashcardsScreen({super.key, this.program = 'university'});

  final String program;

  @override
  ConsumerState<FlashcardsScreen> createState() => _FlashcardsScreenState();
}

class _FlashcardsScreenState extends ConsumerState<FlashcardsScreen> {
  bool _loading = true;
  String? _error;
  List<FlashcardDeck> _decks = [];
  String _step = 'step1';

  bool get _isUsmle => widget.program == 'usmle';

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
      final svc = ref.read(flashcardsServiceProvider);
      if (_isUsmle) {
        final cards = await svc.getUsmleCards(stepGroup: _step);
        if (!mounted) return;
        setState(() {
          _decks = [
            FlashcardDeck(
              key: _step,
              name: 'USMLE ${_step.toUpperCase()}',
              cards: cards,
            )
          ];
          _loading = false;
        });
      } else {
        final cards = await svc.getUniversityCards();
        if (!mounted) return;
        setState(() {
          _decks = svc.groupUniversityDecks(cards);
          _loading = false;
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  void _openDeck(FlashcardDeck deck) {
    if (deck.cards.isEmpty) return;
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => FlashcardSessionScreen(deckName: deck.name, cards: deck.cards),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(_isUsmle ? 'USMLE карточки' : 'Карточки'),
      ),
      body: Column(
        children: [
          if (_isUsmle)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
              child: SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: 'step1', label: Text('Step 1')),
                  ButtonSegment(value: 'step2', label: Text('Step 2')),
                  ButtonSegment(value: 'step3', label: Text('Step 3')),
                ],
                selected: {_step},
                onSelectionChanged: (s) {
                  setState(() => _step = s.first);
                  _load();
                },
              ),
            ),
          Expanded(
            child: _loading
                ? const LoadingView()
                : _error != null
                    ? ErrorView(message: _error!, onRetry: _load)
                    : _decks.isEmpty || _decks.every((d) => d.cards.isEmpty)
                        ? const EmptyView(message: 'Нет доступных карточек', icon: Icons.style_outlined)
                        : RefreshIndicator(
                            onRefresh: _load,
                            child: ListView.builder(
                              padding: const EdgeInsets.all(16),
                              itemCount: _decks.length,
                              itemBuilder: (context, i) {
                                final deck = _decks[i];
                                if (deck.cards.isEmpty) return const SizedBox.shrink();
                                return Card(
                                  child: ListTile(
                                    title: Text(deck.name),
                                    subtitle: Text('${deck.count} карточек'),
                                    trailing: const Icon(Icons.chevron_right),
                                    onTap: () => _openDeck(deck),
                                  ),
                                );
                              },
                            ),
                          ),
          ),
        ],
      ),
    );
  }
}
