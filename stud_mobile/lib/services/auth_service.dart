import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../core/api/api_client.dart';
import '../core/api/api_exception.dart';
import '../models/misc.dart';
import '../models/user.dart';
import '../providers/token_holder.dart';

/// Ответ логина, когда сайт требует Face ID (новое устройство / раз в 4 дня).
class FaceLoginRequiredException implements Exception {
  FaceLoginRequiredException({
    required this.message,
    required this.reason,
    this.challengeToken,
  });

  final String message;
  final String reason;
  final String? challengeToken;

  @override
  String toString() => message;
}

class AuthService {
  AuthService(this._api, this._storage);

  final ApiClient _api;
  final FlutterSecureStorage _storage;

  static const _tokenKey = 'auth_token';

  Future<String?> loadToken() => _storage.read(key: _tokenKey);

  Future<void> saveToken(String token) => _storage.write(key: _tokenKey, value: token);

  Future<void> clearToken() => _storage.delete(key: _tokenKey);

  Future<UserModel> login(String identifier, String password) async {
    try {
      final data = await _api.post<Map<String, dynamic>>(
        '/auth/login',
        data: {'identifier': identifier, 'password': password},
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );

      if (data['faceRequired'] == true) {
        throw FaceLoginRequiredException(
          message: (data['message'] as String?)?.trim().isNotEmpty == true
              ? data['message'] as String
              : 'Нужно подтвердить вход лицом на сайте stud.kg',
          reason: data['reason'] as String? ?? 'unknown',
          challengeToken: data['challengeToken'] as String?,
        );
      }

      final token = data['token'] as String?;
      if (token == null || token.isEmpty) {
        throw ApiException('Сервер не вернул токен входа');
      }
      await saveToken(token);
      authTokenHolder.token = token;

      // Полный профиль с подписками — как после /auth/me на сайте
      return await fetchMe();
    } on FaceLoginRequiredException {
      rethrow;
    } on ApiException {
      rethrow;
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<UserModel> fetchMe() async {
    try {
      final data = await _api.get<Map<String, dynamic>>(
        '/auth/me',
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      return UserModel.fromJson(data['user'] as Map<String, dynamic>);
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<void> changePassword(String currentPassword, String newPassword) async {
    try {
      await _api.post('/auth/change-password', data: {
        'currentPassword': currentPassword,
        'newPassword': newPassword,
      });
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<List<AccountAlert>> fetchDeviceAlerts() async {
    try {
      final data = await _api.get<Map<String, dynamic>>(
        '/auth/account-alerts/device',
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      return (data['deviceAlerts'] as List? ?? [])
          .map((e) => AccountAlert.device(e as Map<String, dynamic>))
          .toList();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<List<AccountAlert>> fetchBroadcastAlerts() async {
    try {
      final data = await _api.get<Map<String, dynamic>>(
        '/auth/account-alerts/broadcast',
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      return (data['broadcastAlerts'] as List? ?? [])
          .map((e) => AccountAlert.broadcast(e as Map<String, dynamic>))
          .toList();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<void> dismissDeviceAlert(int id) async {
    await _api.put('/auth/account-alerts/device/$id/dismiss');
  }

  Future<void> dismissBroadcastAlert(int id) async {
    await _api.put('/auth/account-alerts/broadcast/$id/dismiss');
  }

  Future<void> markAllAccountAlertsRead() async {
    await _api.put('/auth/account-alerts/read-all');
  }

  Future<Map<String, dynamic>> getLoginMethods() async {
    try {
      return await _api.get<Map<String, dynamic>>(
        '/auth/login-methods',
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<String> requestTelegramCode(String identifier) async {
    try {
      final data = await _api.post<Map<String, dynamic>>(
        '/auth/telegram/request-code',
        data: {'identifier': identifier},
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      final token = data['loginToken'] as String?;
      if (token == null || token.isEmpty) {
        throw ApiException('Не получен loginToken');
      }
      return token;
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<UserModel> verifyTelegramCode({
    required String loginToken,
    required String code,
  }) async {
    try {
      final data = await _api.post<Map<String, dynamic>>(
        '/auth/telegram/verify-code',
        data: {'loginToken': loginToken, 'code': code},
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      final token = data['token'] as String?;
      if (token == null || token.isEmpty) {
        throw ApiException('Сервер не вернул токен');
      }
      await saveToken(token);
      authTokenHolder.token = token;
      return await fetchMe();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<void> applySessionToken(String token) async {
    await saveToken(token);
    authTokenHolder.token = token;
  }

  Future<Map<String, dynamic>> fetchReferrals() async {
    try {
      return await _api.get<Map<String, dynamic>>(
        '/auth/referrals',
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<UserModel> changeUniversity(int universityId) async {
    try {
      final data = await _api.put<Map<String, dynamic>>(
        '/auth/university',
        data: {'universityId': universityId},
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      if (data['user'] is Map) {
        return UserModel.fromJson(data['user'] as Map<String, dynamic>);
      }
      return await fetchMe();
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<Map<String, dynamic>> telegramStatus() async {
    try {
      return await _api.get<Map<String, dynamic>>(
        '/auth/telegram/status',
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<String?> telegramLinkUrl() async {
    try {
      final data = await _api.post<Map<String, dynamic>>(
        '/auth/telegram/link',
        data: {'returnPath': '/profile'},
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      return data['url'] as String?;
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<void> telegramUnlink() async {
    try {
      await _api.post('/auth/telegram/unlink');
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }

  Future<UserModel> updateDirection({
    required int facultyId,
    required int course,
    String? kgmaGroupId,
    String? groupName,
    bool clearGroup = false,
  }) async {
    try {
      final body = <String, dynamic>{
        'facultyId': facultyId,
        'course': course,
      };
      if (clearGroup) {
        body['kgmaGroupId'] = '';
        body['groupName'] = '';
      } else {
        if (kgmaGroupId != null) body['kgmaGroupId'] = kgmaGroupId;
        if (groupName != null) body['groupName'] = groupName;
      }

      final data = await _api.put<Map<String, dynamic>>(
        '/auth/direction',
        data: body,
        parser: (d) => Map<String, dynamic>.from(d as Map),
      );
      return UserModel.fromJson(data['user'] as Map<String, dynamic>);
    } on DioException catch (e) {
      throw _api.rethrowAsApi(e);
    }
  }
}

final secureStorageProvider = Provider<FlutterSecureStorage>(
  (_) => const FlutterSecureStorage(),
);

final authServiceProvider = Provider<AuthService>((ref) {
  return AuthService(
    ref.watch(apiClientProvider),
    ref.watch(secureStorageProvider),
  );
});
