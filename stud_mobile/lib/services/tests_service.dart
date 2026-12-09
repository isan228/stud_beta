import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api/api_client.dart';
import '../models/question.dart';
import '../models/test.dart';
import '../models/user.dart';
import '../models/usmle.dart';

class TestsService {
  TestsService(this._api);

  final ApiClient _api;

  Future<List<FacultyModel>> getFaculties(int universityId) async {
    try {
      final data = await _api.get<List<dynamic>>(
        '/tests/faculties',
        queryParameters: {'universityId': universityId},
        parser: (d) => d as List<dynamic>,
      );
      return data.map((e) => FacultyModel.fromJson(e as Map<String, dynamic>)).toList();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<List<Subject>> getSubjects({String program = 'university', bool freeOnly = false}) async {
    try {
      final data = await _api.get<List<dynamic>>(
        '/tests/subjects',
        queryParameters: {
          'program': program,
          if (freeOnly) 'free': 'true',
        },
        parser: (d) => d as List<dynamic>,
      );
      return data.map((e) => Subject.fromJson(e as Map<String, dynamic>)).toList();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<List<TestItem>> getLatestTests({String program = 'university', bool freeOnly = false}) async {
    try {
      final data = await _api.get<List<dynamic>>(
        '/tests/latest',
        queryParameters: {
          'program': program,
          if (freeOnly) 'free': 'true',
        },
        parser: (d) => d as List<dynamic>,
      );
      return data.map((e) => TestItem.fromJson(e as Map<String, dynamic>)).toList();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<List<TestItem>> getSubjectTests(int subjectId) async {
    try {
      final data = await _api.get<List<dynamic>>(
        '/tests/subjects/$subjectId/tests',
        parser: (d) => d as List<dynamic>,
      );
      return data.map((e) => TestItem.fromJson(e as Map<String, dynamic>)).toList();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<TestItem> getTest(int testId) async {
    try {
      final data = await _api.get<Map<String, dynamic>>(
        '/tests/tests/$testId',
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      return TestItem.fromJson(data);
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<TestProgress> getTestProgress(int testId) async {
    try {
      final data = await _api.get<Map<String, dynamic>>(
        '/tests/tests/$testId/progress',
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      return TestProgress.fromJson(data);
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<List<Question>> getQuestions(int testId, TestSettings settings) async {
    try {
      final data = await _api.post<List<dynamic>>(
        '/tests/tests/$testId/questions',
        data: settings.toApiBody(),
        parser: (d) => d as List<dynamic>,
      );
      return data.map((e) => Question.fromJson(e as Map<String, dynamic>)).toList();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<CheckResult> checkAnswers(
    int testId,
    Map<int, int> answers,
    List<int> questionIds,
  ) async {
    try {
      final answersMap = answers.map((k, v) => MapEntry(k.toString(), v));
      final data = await _api.post<Map<String, dynamic>>(
        '/tests/tests/$testId/check',
        data: {
          'answers': answersMap,
          'questionIds': questionIds,
        },
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      return CheckResult.fromJson(data);
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<UsmleDashboard> getUsmleDashboard() async {
    try {
      final data = await _api.get<Map<String, dynamic>>(
        '/tests/usmle/dashboard',
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      return UsmleDashboard.fromJson(data);
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<UsmleGroupedTags> getUsmleGroupedTags({int? testId}) async {
    try {
      final data = await _api.get<Map<String, dynamic>>(
        '/tests/usmle/tags/grouped',
        queryParameters: testId != null ? {'testId': testId} : null,
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      return UsmleGroupedTags.fromJson(data);
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<List<Question>> getUsmleCustomQuestions(int testId, TestSettings settings) async {
    try {
      final data = await _api.post<List<dynamic>>(
        '/tests/usmle/custom-test/questions',
        data: settings.toUsmleCustomBody(testId),
        parser: (d) => d as List<dynamic>,
      );
      return data.map((e) => Question.fromJson(e as Map<String, dynamic>)).toList();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<Map<String, dynamic>> getBlockExamBlocks({
    required int testId,
    required String kind,
  }) async {
    final path = kind == 'nbme'
        ? '/tests/usmle/nbme/blocks'
        : '/tests/usmle/self-assessment/blocks';
    try {
      return await _api.get<Map<String, dynamic>>(
        path,
        queryParameters: {'testId': testId},
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<Map<String, dynamic>> startBlockExam({
    required int testId,
    required int blockIndex,
    required String kind,
  }) async {
    final path = kind == 'nbme'
        ? '/tests/usmle/nbme/start'
        : '/tests/usmle/self-assessment/start';
    try {
      return await _api.post<Map<String, dynamic>>(
        path,
        data: {
          'testId': testId,
          'blockIndex': blockIndex,
          'randomizeAnswers': true,
        },
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<List<dynamic>> getUsmleHistory() async {
    try {
      final data = await _api.get<dynamic>(
        '/tests/usmle/history',
        parser: (d) => d,
      );
      if (data is List) return data;
      if (data is Map && data['results'] is List) return data['results'] as List;
      if (data is Map && data['history'] is List) return data['history'] as List;
      return const [];
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }
}

final testsServiceProvider = Provider<TestsService>(
  (ref) => TestsService(ref.watch(apiClientProvider)),
);
