import 'package:flutter/material.dart';

import '../../models/flashcard.dart';

class FlashcardSessionScreen extends StatefulWidget {
  const FlashcardSessionScreen({
    super.key,
    required this.deckName,
    required this.cards,
  });

  final String deckName;
  final List<FlashcardItem> cards;

  @override
  State<FlashcardSessionScreen> createState() => _FlashcardSessionScreenState();
}

class _FlashcardSessionScreenState extends State<FlashcardSessionScreen> {
  var _index = 0;
  var _flipped = false;

  FlashcardItem get _card => widget.cards[_index];

  void _next({required bool again}) {
    setState(() {
      _flipped = false;
      if (again) {
        // «Снова» — остаёмся / чуть дальше по кругу
        _index = (_index + 1) % widget.cards.length;
      } else if (_index < widget.cards.length - 1) {
        _index += 1;
      } else {
        Navigator.of(context).pop();
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.deckName),
        actions: [
          Center(
            child: Padding(
              padding: const EdgeInsets.only(right: 16),
              child: Text('${_index + 1}/${widget.cards.length}'),
            ),
          ),
        ],
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            children: [
              Expanded(
                child: GestureDetector(
                  onTap: () => setState(() => _flipped = !_flipped),
                  child: Card(
                    elevation: 0,
                    color: theme.colorScheme.surfaceContainerHighest,
                    child: Center(
                      child: SingleChildScrollView(
                        padding: const EdgeInsets.all(24),
                        child: Text(
                          _flipped ? _card.backText : _card.frontText,
                          textAlign: TextAlign.center,
                          style: theme.textTheme.titleLarge,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 8),
              Text(
                _flipped ? 'Оцените ответ' : 'Нажмите, чтобы перевернуть',
                style: theme.textTheme.bodyMedium?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 12),
              if (_flipped)
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        onPressed: () => _next(again: true),
                        child: const Text('Снова'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: FilledButton(
                        onPressed: () => _next(again: false),
                        child: const Text('Знаю'),
                      ),
                    ),
                  ],
                )
              else
                FilledButton(
                  onPressed: () => setState(() => _flipped = true),
                  child: const Text('Показать ответ'),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
