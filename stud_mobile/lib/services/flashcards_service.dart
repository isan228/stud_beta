import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api/api_client.dart';
import '../models/flashcard.dart';

class FlashcardsService {
  FlashcardsService(this._api);

  final ApiClient _api;

  Future<List<FlashcardItem>> getUniversityCards({int? subjectId, int? topicId}) async {
    try {
      final data = await _api.get<List<dynamic>>(
        '/tests/flashcards',
        queryParameters: {
          if (subjectId != null) 'subjectId': subjectId,
          if (topicId != null) 'topicId': topicId,
        },
        parser: (d) => d as List<dynamic>,
      );
      return data.map((e) => FlashcardItem.fromJson(e as Map<String, dynamic>)).toList();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<List<FlashcardItem>> getUsmleCards({String? stepGroup, int? tagId, int? testId}) async {
    try {
      final data = await _api.get<List<dynamic>>(
        '/tests/usmle/flashcards',
        queryParameters: {
          if (stepGroup != null && stepGroup.isNotEmpty) 'stepGroup': stepGroup,
          if (tagId != null) 'tagId': tagId,
          if (testId != null) 'testId': testId,
        },
        parser: (d) => d as List<dynamic>,
      );
      return data.map((e) => FlashcardItem.fromJson(e as Map<String, dynamic>)).toList();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  List<FlashcardDeck> groupUniversityDecks(List<FlashcardItem> cards) {
    final map = <String, List<FlashcardItem>>{};
    for (final c in cards) {
      final name = (c.topicName?.trim().isNotEmpty == true)
          ? c.topicName!.trim()
          : (c.subjectName?.trim().isNotEmpty == true ? c.subjectName!.trim() : 'Без темы');
      map.putIfAbsent(name, () => []).add(c);
    }
    final decks = map.entries
        .map((e) => FlashcardDeck(key: e.key, name: e.key, cards: e.value))
        .toList()
      ..sort((a, b) => a.name.compareTo(b.name));
    return decks;
  }
}

final flashcardsServiceProvider = Provider<FlashcardsService>(
  (ref) => FlashcardsService(ref.watch(apiClientProvider)),
);
