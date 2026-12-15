const express = require('express');
const router = express.Router();
const { body, validationResult } = require('express-validator');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { Op } = require('sequelize');
const { User, UserStats, UserDeviceAlert, UserBroadcastNotification, BroadcastMessage, University, Faculty, FaceProfile, ContactMessage, TelegramLink } = require('../models');
const telegramBot = require('../utils/telegramBot');
const { getLoginMethods } = require('../utils/loginMethods');
const {
  normalizeEnrollDescriptors,
  normalizeProbeDescriptors,
  rankProfiles,
  isConfidentLoginMatch,
  loginRejectReason,
  isDuplicateFace,
  matchesProfile
} = require('../utils/faceMatch');
const {
  applyFaceVerification,
  markFaceVerified,
  getFaceCheckReason,
  signUserSession
} = require('../utils/faceSession');
const { ALLOWED_COURSES, ensureLechfakForUniversity } = require('../utils/ensureFaculties');
const { fetchKgmaMeta, listKgmaGroups } = require('../utils/kgmaSchedule');
const { isSubscriptionActive } = require('../utils/subscriptionPlans');
const { isAdminLinkedUser, isUgcAccount } = require('../utils/adminUserAccess');

const USER_PROFILE_ATTRIBUTES = [
  'id', 'username', 'email', 'createdAt', 'referralCode', 'coins', 'isUgc',
  'subscriptionEndDate', 'usmleSubscriptionEndDate',
  'universityId', 'facultyId', 'course', 'groupName', 'kgmaGroupId', 'scheduleRemindersEnabled',
  'telegramOptOut', 'googleId'
];

function userProfileIncludes() {
  return [{
    model: University,
    as: 'University',
    attributes: ['id', 'name', 'shortName'],
    required: false
  }, {
    model: Faculty,
    as: 'Faculty',
    attributes: ['id', 'name', 'shortName', 'universityId'],
    required: false
  }];
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const first = String(forwarded).split(',')[0].trim();
    if (first) return first;
  }
  return req.headers['x-real-ip'] || req.ip || null;
}

async function getPublicLoginMethods() {
  const methods = await getLoginMethods();
  const { isGoogleAuthEnabled, getGoogleClientId } = require('../utils/googleAuth');
  const googleClientId = await getGoogleClientId();
  const googleOn = !!googleClientId && (await isGoogleAuthEnabled());
  return {
    password: methods.password,
    face: methods.face,
    faceStepUp: methods.faceStepUp,
    telegram: methods.telegram && telegramBot.isEnabled(),
    google: googleOn,
    googleClientId: googleOn ? googleClientId : null
  };
}

const METHOD_DISABLED_MESSAGES = {
  password: 'Вход по паролю отключён. Войдите по лицу или по коду из Telegram.',
  face: 'Face ID отключён администратором.',
  telegram: 'Вход через Telegram отключён.',
  google: 'Вход через Google отключён.'
};

/** Отвечает 403 и возвращает true, если способ входа выключен в админке. */
async function rejectDisabledMethod(res, method) {
  const methods = await getPublicLoginMethods();
  if (methods[method]) return false;
  res.status(403).json({ error: METHOD_DISABLED_MESSAGES[method], code: 'LOGIN_METHOD_DISABLED' });
  return true;
}

router.get('/login-methods', async (req, res) => {
  try {
    res.json(await getPublicLoginMethods());
  } catch (error) {
    console.error('Ошибка получения способов входа:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.get('/google/config', async (req, res) => {
  try {
    const { getGoogleClientId } = require('../utils/googleAuth');
    const clientId = await getGoogleClientId();
    res.json({
      enabled: !!clientId,
      clientId: clientId || null
    });
  } catch (error) {
    res.json({ enabled: false, clientId: null });
  }
});

/** Отправить 4-значный код на email при регистрации */
router.post('/email/send-code', [
  body('email').isEmail().withMessage('Некорректный email')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }
    const { sendRegisterEmailCode } = require('../utils/emailVerification');
    const result = await sendRegisterEmailCode(req.body.email);
    res.json({
      message: 'Код отправлен на почту',
      email: result.email,
      expiresInSec: result.expiresInSec,
      resendInSec: result.resendInSec
    });
  } catch (error) {
    console.error('Ошибка send-code:', error);
    res.status(error.status || 500).json({ error: error.message || 'Ошибка сервера' });
  }
});

/** Проверить код и получить emailProofToken */
router.post('/email/verify-code', [
  body('email').isEmail().withMessage('Некорректный email'),
  body('code').trim().isLength({ min: 4, max: 4 }).withMessage('Введите 4-значный код')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }
    const { verifyRegisterEmailCode } = require('../utils/emailVerification');
    const result = await verifyRegisterEmailCode(req.body.email, req.body.code);
    res.json({
      message: 'Email подтверждён',
      email: result.email,
      emailProofToken: result.emailProofToken
    });
  } catch (error) {
    console.error('Ошибка verify-code:', error);
    res.status(error.status || 500).json({ error: error.message || 'Ошибка сервера' });
  }
});

/**
 * Вход / старт регистрации через Google ID token.
 * Если пользователь есть — логин; иначе — emailProofToken для регистрации.
 */
router.post('/google', [
  body('credential').notEmpty().withMessage('Google credential обязателен')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const {
      verifyGoogleIdToken,
      findConflictingGoogleUser,
      googleConflictError
    } = require('../utils/googleAuth');
    const { signEmailProof } = require('../utils/emailVerification');
    const profile = await verifyGoogleIdToken(req.body.credential);

    let user = await User.findOne({ where: { googleId: profile.googleId } });
    if (!user) {
      // Тот же Gmail без googleId — можно привязать при входе, если не занят другим
      const byEmail = await findConflictingGoogleUser({
        googleId: null,
        email: profile.email
      });
      if (byEmail?.user) {
        const existing = await User.findByPk(byEmail.user.id);
        if (existing && !existing.googleId) {
          existing.googleId = profile.googleId;
          existing.email = profile.email;
          existing.emailVerified = true;
          await existing.save();
          user = existing;
        } else if (existing?.googleId && existing.googleId !== profile.googleId) {
          return res.status(409).json({
            error: 'Эта Gmail/почта уже занята другим Google-аккаунтом на stud.kg'
          });
        } else {
          user = existing;
        }
      }
    }

    if (user) {
      return completeLogin(req, res, user, 'google');
    }

    // На регистрации тот же Google/Gmail тоже нельзя продублировать
    const conflict = await findConflictingGoogleUser({
      googleId: profile.googleId,
      email: profile.email
    });
    if (conflict) {
      const err = googleConflictError(conflict);
      return res.status(err.status).json({ error: err.message });
    }

    const suggestedUsername = String(profile.name || profile.email.split('@')[0] || 'user')
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '')
      .slice(0, 40) || 'user';

    res.json({
      needsRegistration: true,
      email: profile.email,
      suggestedUsername,
      emailProofToken: signEmailProof({
        email: profile.email,
        source: 'google',
        googleId: profile.googleId
      }),
      googleId: profile.googleId
    });
  } catch (error) {
    console.error('Ошибка google auth:', error);
    res.status(error.status || 500).json({ error: error.message || 'Ошибка сервера' });
  }
});

/** Отправить 4-значный код на почту перед привязкой Google */
router.post('/google/link/send-code', [
  body('email').isEmail().withMessage('Некорректный email')
], require('../middleware/auth'), async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }
    const { sendGoogleLinkEmailCode } = require('../utils/emailVerification');
    const result = await sendGoogleLinkEmailCode(req.user, req.body.email);
    res.json({
      message: 'Код отправлен на почту',
      email: result.email,
      expiresInSec: result.expiresInSec,
      resendInSec: result.resendInSec
    });
  } catch (error) {
    console.error('Ошибка google/link/send-code:', error);
    res.status(error.status || 500).json({ error: error.message || 'Ошибка сервера' });
  }
});

/** Подтвердить код и получить emailProofToken для привязки Google */
router.post('/google/link/verify-code', [
  body('email').isEmail().withMessage('Некорректный email'),
  body('code').trim().isLength({ min: 4, max: 4 }).withMessage('Введите 4-значный код')
], require('../middleware/auth'), async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }
    const { verifyGoogleLinkEmailCode } = require('../utils/emailVerification');
    const result = await verifyGoogleLinkEmailCode(req.user, req.body.email, req.body.code);
    res.json({
      message: 'Почта подтверждена и привязана к аккаунту',
      email: result.email,
      emailProofToken: result.emailProofToken,
      linked: true,
      googleLinked: !!result.googleLinked
    });
  } catch (error) {
    console.error('Ошибка google/link/verify-code:', error);
    res.status(error.status || 500).json({ error: error.message || 'Ошибка сервера' });
  }
});

/**
 * Привязка Google к уже авторизованному аккаунту.
 * Требует предварительное подтверждение email 4-значным кодом (emailProofToken).
 */
router.post('/google/link', [
  body('credential').notEmpty().withMessage('Google credential обязателен'),
  body('emailProofToken').notEmpty().withMessage('Сначала подтвердите email кодом')
], require('../middleware/auth'), async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const {
      verifyGoogleIdToken,
      getGoogleClientId,
      findConflictingGoogleUser,
      googleConflictError
    } = require('../utils/googleAuth');
    const { verifyEmailProof, normalizeEmail } = require('../utils/emailVerification');
    if (!(await getGoogleClientId())) {
      return res.status(503).json({ error: 'Вход через Google не настроен' });
    }

    const user = await User.findByPk(req.user.id);
    if (!user) {
      return res.status(401).json({ error: 'Пользователь не найден' });
    }

    // Не сверяем с текущим email аккаунта — почта будет перезаписана на Google
    const proof = verifyEmailProof(req.body.emailProofToken);
    if (!proof.ok) {
      return res.status(400).json({ error: proof.error || 'Подтвердите email кодом' });
    }
    if (proof.source !== 'google_link') {
      return res.status(400).json({ error: 'Подтвердите email кодом для привязки Google' });
    }

    const profile = await verifyGoogleIdToken(req.body.credential);

    if (user.googleId && user.googleId !== profile.googleId) {
      return res.status(409).json({
        error: 'К этому аккаунту уже привязан другой Google. Сначала нельзя привязать второй.'
      });
    }

    if (user.googleId && user.googleId === profile.googleId) {
      if (normalizeEmail(user.email) !== profile.email) {
        const emailConflict = await findConflictingGoogleUser({
          googleId: null,
          email: profile.email,
          excludeUserId: user.id
        });
        if (emailConflict) {
          const err = googleConflictError(emailConflict);
          return res.status(err.status).json({ error: err.message });
        }
        user.email = profile.email;
        user.emailVerified = true;
        await user.save();
      }
      return res.json({
        message: 'Google уже привязан',
        googleLinked: true,
        email: user.email
      });
    }

    if (profile.email !== proof.email) {
      return res.status(400).json({
        error: `Войдите в Google с почтой ${proof.email} (той, что подтвердили кодом). Сейчас выбран аккаунт ${profile.email}.`
      });
    }

    const conflict = await findConflictingGoogleUser({
      googleId: profile.googleId,
      email: profile.email,
      excludeUserId: user.id
    });
    if (conflict) {
      const err = googleConflictError(conflict);
      return res.status(err.status).json({ error: err.message });
    }

    user.googleId = profile.googleId;
    user.email = profile.email;
    user.emailVerified = true;
    await user.save();

    res.json({
      message: 'Google привязан',
      googleLinked: true,
      email: user.email
    });
  } catch (error) {
    console.error('Ошибка google/link:', error);
    res.status(error.status || 500).json({ error: error.message || 'Ошибка сервера' });
  }
});

// Регистрация
router.post('/register', [
  body('username').trim().isLength({ min: 3, max: 50 }).withMessage('Никнейм должен быть от 3 до 50 символов'),
  body('email').isEmail().withMessage('Некорректный email'),
  body('password').isLength({ min: 6 }).withMessage('Пароль должен быть минимум 6 символов'),
  body('confirmPassword').custom((value, { req }) => {
    if (value !== req.body.password) {
      throw new Error('Пароли не совпадают');
    }
    return true;
  }),
  body('dataConsent').equals('true').withMessage('Необходимо согласие на обработку данных'),
  body('publicOffer').equals('true').withMessage('Необходимо согласие с публичной офертой'),
  body('universityId').isInt({ min: 1 }).withMessage('Выберите университет')
], async (req, res) => {
  // Бесплатная регистрация отключена: аккаунт создаётся только после оплаты подписки
  return res.status(403).json({
    error: 'Регистрация платная. Оформите подписку при регистрации — после оплаты аккаунт откроется автоматически.',
    code: 'PAID_REGISTRATION_REQUIRED',
    registerUrl: '/register'
  });
});

// Вход
router.post('/login', [
  body('identifier').notEmpty().withMessage('Email или никнейм обязателен'),
  body('password').notEmpty().withMessage('Пароль обязателен')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }
    if (await rejectDisabledMethod(res, 'password')) return;

    const { identifier, password } = req.body;

    // Определяем, является ли введенное значение email или никнеймом
    const isEmail = identifier.includes('@');
    
    // Ищем пользователя по email или username
    const user = await User.findOne({
      where: isEmail 
        ? { email: identifier }
        : { username: identifier }
    });

    if (!user) {
      console.log('[auth/login] user_not_found', { isEmail, identifier: String(identifier).trim() });
      return res.status(401).json({ error: 'Неверный email/никнейм или пароль' });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      console.log('[auth/login] wrong_password', { userId: user.id, email: user.email });
      return res.status(401).json({ error: 'Неверный email/никнейм или пароль' });
    }

    if (user.status !== 'rejected') {
      const faceReason = await getFaceCheckReason(user.id, req);
      if (faceReason) {
        console.log('[auth/login] face_required', { userId: user.id, reason: faceReason });
        const challengeToken = jwt.sign({ faceChallenge: user.id }, process.env.JWT_SECRET, { expiresIn: '5m' });
        return res.json({
          faceRequired: true,
          reason: faceReason,
          challengeToken,
          message: faceReason === 'expired'
            ? 'Раз в 4 дня нужно подтверждать вход лицом'
            : 'Вход с нового устройства или сети — подтвердите лицо'
        });
      }
    }

    return completeLogin(req, res, user, 'password');
  } catch (error) {
    console.error('Ошибка входа:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

async function completeLogin(req, res, user, method) {
    // Проверка статуса пользователя (только для отклоненных)
    if (user.status === 'rejected') {
      console.log('[auth/login] rejected', { userId: user.id, email: user.email, status: user.status });
      return res.status(403).json({ 
        error: 'Ваша регистрация была отклонена. Обратитесь к администратору.' 
      });
    }
    
    // Пользователи со статусом 'pending' или 'approved' могут входить
    // (для обратной совместимости со старыми пользователями)

    // Уведомление для админа: вход пользователя с нового устройства
    // Админов не затрагивает, так как они логинятся через отдельный /api/admin/login
    const userAgent = req.headers['user-agent'] || 'unknown';
    const deviceSignature = crypto
      .createHash('sha256')
      .update(userAgent.toLowerCase())
      .digest('hex');
    const ipAddress = getClientIp(req);

    const knownDeviceCount = await UserDeviceAlert.count({ where: { userId: user.id } });
    const existingDeviceAlert = await UserDeviceAlert.findOne({
      where: {
        userId: user.id,
        deviceSignature
      }
    });

    // Не создаем уведомление для самого первого устройства пользователя.
    // Создаем только если найден новый deviceSignature.
    if (!existingDeviceAlert && knownDeviceCount > 0) {
      await UserDeviceAlert.create({
        userId: user.id,
        username: user.username,
        email: user.email,
        ipAddress,
        userAgent,
        deviceSignature,
        isRead: false,
        dismissedByUser: false
      });
    } else if (!existingDeviceAlert && knownDeviceCount === 0) {
      // Регистрируем первое устройство без тревоги для админа и без колокольчика у пользователя.
      await UserDeviceAlert.create({
        userId: user.id,
        username: user.username,
        email: user.email,
        ipAddress,
        userAgent,
        deviceSignature,
        isRead: true,
        dismissedByUser: true
      });
    } else if (existingDeviceAlert && ipAddress && existingDeviceAlert.ipAddress !== ipAddress) {
      existingDeviceAlert.ipAddress = ipAddress;
      await existingDeviceAlert.save();
    }

    if (method === 'face') await markFaceVerified(user.id, req);
    const token = await signUserSession(user.id, { fresh: method === 'telegram' });

    console.log('[auth/login] ok', { userId: user.id, email: user.email, status: user.status, method });

    return res.json({
      message: 'Вход выполнен успешно',
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        isUgc: !!user.isUgc
      }
    });
}

// ───────────── Face ID ─────────────

const faceRateBuckets = new Map();

function faceRateLimited(req, key, limit, windowMs) {
  const bucketKey = `${key}:${getClientIp(req) || 'unknown'}`;
  const now = Date.now();
  const hits = (faceRateBuckets.get(bucketKey) || []).filter((t) => now - t < windowMs);
  hits.push(now);
  faceRateBuckets.set(bucketKey, hits);
  if (faceRateBuckets.size > 5000) {
    for (const [k, v] of faceRateBuckets) {
      if (!v.some((t) => now - t < windowMs)) faceRateBuckets.delete(k);
    }
  }
  return hits.length > limit;
}

const FACE_PENDING_TTL_MS = 24 * 60 * 60 * 1000;

async function loadLinkedFaceProfiles() {
  const rows = await FaceProfile.findAll({
    where: { userId: { [Op.ne]: null } },
    attributes: ['id', 'userId', 'descriptors']
  });
  return rows.map((r) => ({ id: r.id, userId: r.userId, descriptors: r.descriptors }));
}

// Лицо снимается на шаге регистрации до оплаты; к аккаунту привязывается в webhook оплаты по enrollToken
router.post('/face/enroll-pending', async (req, res) => {
  try {
    if (await rejectDisabledMethod(res, 'face')) return;
    if (faceRateLimited(req, 'face-enroll', 10, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Слишком много попыток. Подождите несколько минут.' });
    }
    const descriptors = normalizeEnrollDescriptors(req.body?.descriptors);
    if (!descriptors) {
      return res.status(400).json({ error: 'Не удалось считать лицо. Попробуйте ещё раз.' });
    }

    if (isDuplicateFace(descriptors, await loadLinkedFaceProfiles())) {
      return res.status(409).json({
        error: 'Это лицо уже привязано к другому аккаунту. Войдите по лицу на странице входа.',
        code: 'FACE_ALREADY_REGISTERED'
      });
    }

    await FaceProfile.destroy({
      where: { userId: null, createdAt: { [Op.lt]: new Date(Date.now() - FACE_PENDING_TTL_MS) } }
    });

    const enrollToken = crypto.randomBytes(24).toString('hex');
    const profile = FaceProfile.build({ userId: null, enrollToken, descriptors });
    applyFaceVerification(profile, req);
    await profile.save();
    res.json({ enrollToken });
  } catch (error) {
    console.error('Ошибка face/enroll-pending:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Привязка лица к уже существующему аккаунту (пользователи, зарегистрированные до Face ID)
router.post('/face/enroll', require('../middleware/auth'), async (req, res) => {
  try {
    if (await rejectDisabledMethod(res, 'face')) return;
    if (faceRateLimited(req, 'face-enroll-user', 10, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Слишком много попыток. Подождите несколько минут.' });
    }
    const descriptors = normalizeEnrollDescriptors(req.body?.descriptors);
    if (!descriptors) {
      return res.status(400).json({ error: 'Не удалось считать лицо. Попробуйте ещё раз.' });
    }

    const others = (await loadLinkedFaceProfiles()).filter((p) => p.userId !== req.user.id);
    if (isDuplicateFace(descriptors, others)) {
      return res.status(409).json({
        error: 'Это лицо уже привязано к другому аккаунту.',
        code: 'FACE_ALREADY_REGISTERED'
      });
    }

    const profile = (await FaceProfile.findOne({ where: { userId: req.user.id } }))
      || FaceProfile.build({ userId: req.user.id, enrollToken: null });
    profile.descriptors = descriptors;
    applyFaceVerification(profile, req);
    await profile.save();
    res.json({ ok: true, token: await signUserSession(req.user.id) });
  } catch (error) {
    console.error('Ошибка face/enroll:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.post('/face/login', async (req, res) => {
  try {
    if (await rejectDisabledMethod(res, 'face')) return;
    if (faceRateLimited(req, 'face-login', 10, 60 * 1000)) {
      return res.status(429).json({ error: 'Слишком много попыток. Подождите минуту.' });
    }
    const probes = normalizeProbeDescriptors(req.body);
    if (!probes.length) {
      return res.status(400).json({ error: 'Не удалось считать лицо. Попробуйте ещё раз.' });
    }

    const ranking = rankProfiles(probes, await loadLinkedFaceProfiles());
    if (!isConfidentLoginMatch(ranking)) {
      const best = Number.isFinite(ranking.bestDistance) ? ranking.bestDistance : null;
      const second = Number.isFinite(ranking.secondDistance) ? ranking.secondDistance : null;
      console.log('[auth/face-login] no_match', {
        reason: loginRejectReason(ranking),
        bestDistance: best != null ? best.toFixed(3) : null,
        secondDistance: second != null && second !== Infinity ? second.toFixed(3) : null
      });
      return res.status(401).json({ error: 'Лицо не распознано. Попробуйте при хорошем освещении или войдите по паролю.' });
    }

    const user = await User.findByPk(ranking.best.userId);
    if (!user) {
      return res.status(401).json({ error: 'Лицо не распознано' });
    }
    return completeLogin(req, res, user, 'face');
  } catch (error) {
    console.error('Ошибка face/login:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Второй шаг входа по паролю: подтверждение лица этого же аккаунта (новое устройство/IP или прошло 4 дня)
router.post('/face/verify', async (req, res) => {
  try {
    if (await rejectDisabledMethod(res, 'face')) return;
    if (faceRateLimited(req, 'face-verify', 10, 60 * 1000)) {
      return res.status(429).json({ error: 'Слишком много попыток. Подождите минуту.' });
    }
    let payload;
    try {
      payload = jwt.verify(String(req.body?.challengeToken || ''), process.env.JWT_SECRET);
    } catch (_) {
      return res.status(401).json({ error: 'Время подтверждения истекло. Войдите по паролю ещё раз.', code: 'FACE_CHALLENGE_EXPIRED' });
    }
    const userId = Number(payload.faceChallenge);
    if (!userId) {
      return res.status(401).json({ error: 'Некорректный запрос подтверждения', code: 'FACE_CHALLENGE_EXPIRED' });
    }

    const probes = normalizeProbeDescriptors(req.body);
    if (!probes.length) {
      return res.status(400).json({ error: 'Не удалось считать лицо. Попробуйте ещё раз.' });
    }
    const profile = await FaceProfile.findOne({ where: { userId }, attributes: ['id', 'descriptors'] });
    if (!profile || !matchesProfile(probes, profile.descriptors)) {
      console.log('[auth/face-verify] mismatch', { userId });
      return res.status(401).json({ error: 'Лицо не совпадает с владельцем аккаунта.' });
    }

    const user = await User.findByPk(userId);
    if (!user) return res.status(401).json({ error: 'Аккаунт не найден' });
    return completeLogin(req, res, user, 'face');
  } catch (error) {
    console.error('Ошибка face/verify:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// ───────────── Вход по коду из Telegram ─────────────

router.get('/telegram/enabled', async (req, res) => {
  try {
    res.json({ enabled: (await getPublicLoginMethods()).telegram });
  } catch (error) {
    res.json({ enabled: false });
  }
});

router.get('/telegram/status', require('../middleware/auth'), async (req, res) => {
  try {
    const enabled = (await getPublicLoginMethods()).telegram;
    const link = enabled ? await telegramBot.getLink(req.user.id) : null;
    res.json({
      enabled,
      linked: !!link,
      tgUsername: link?.tgUsername || null
    });
  } catch (error) {
    console.error('Ошибка telegram/status:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.post('/telegram/link', require('../middleware/auth'), async (req, res) => {
  if (!telegramBot.isEnabled()) {
    return res.status(503).json({ error: 'Вход через Telegram пока не настроен' });
  }
  if (await rejectDisabledMethod(res, 'telegram')) return;
  const returnPath = typeof req.body?.returnPath === 'string' ? req.body.returnPath.slice(0, 300) : '/';
  const url = telegramBot.createLinkUrl(req.user.id, returnPath);
  if (!url) {
    return res.status(503).json({ error: 'Бот ещё запускается. Попробуйте через минуту.' });
  }
  res.json({ url });
});

router.post('/telegram/opt-out', require('../middleware/auth'), async (req, res) => {
  try {
    req.user.telegramOptOut = true;
    await req.user.save();
    res.json({ ok: true });
  } catch (error) {
    console.error('Ошибка telegram/opt-out:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.post('/telegram/unlink', require('../middleware/auth'), async (req, res) => {
  try {
    await TelegramLink.destroy({ where: { userId: req.user.id } });
    req.user.telegramOptOut = true;
    await req.user.save();
    res.json({ ok: true });
  } catch (error) {
    console.error('Ошибка telegram/unlink:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.post('/telegram/request-code', [
  body('identifier').trim().notEmpty().withMessage('Введите email или никнейм')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    if (!telegramBot.isEnabled()) {
      return res.status(503).json({ error: 'Вход через Telegram пока не настроен' });
    }
    if (await rejectDisabledMethod(res, 'telegram')) return;
    if (faceRateLimited(req, 'tg-code', 5, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Слишком много запросов кода. Подождите несколько минут.' });
    }

    const identifier = String(req.body.identifier).trim();
    const user = await User.findOne({
      where: identifier.includes('@') ? { email: identifier } : { username: identifier },
      attributes: ['id', 'status']
    });
    if (!user || user.status === 'rejected') {
      return res.status(404).json({ error: 'Аккаунт не найден' });
    }

    const result = await telegramBot.sendLoginCode(user.id);
    if (!result.ok) {
      if (result.reason === 'not_linked') {
        return res.status(400).json({
          error: 'К этому аккаунту не привязан Telegram. Войдите по лицу или паролю и привяжите Telegram в профиле.',
          code: 'TELEGRAM_NOT_LINKED'
        });
      }
      if (result.reason === 'cooldown') {
        return res.status(429).json({ error: `Код уже отправлен. Повторно можно через ${result.retryAfter} с.`, retryAfter: result.retryAfter });
      }
      return res.status(502).json({ error: 'Не удалось отправить код. Проверьте, что вы не заблокировали бота.' });
    }

    const loginToken = jwt.sign({ tgLogin: user.id }, process.env.JWT_SECRET, { expiresIn: '5m' });
    res.json({ ok: true, loginToken });
  } catch (error) {
    console.error('Ошибка telegram/request-code:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.post('/telegram/verify-code', [
  body('code').trim().matches(/^\d{4}$/).withMessage('Введите 4 цифры из Telegram')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    if (await rejectDisabledMethod(res, 'telegram')) return;
    let payload;
    try {
      payload = jwt.verify(String(req.body.loginToken || ''), process.env.JWT_SECRET);
    } catch (_) {
      return res.status(401).json({ error: 'Код устарел. Запросите новый.', code: 'TELEGRAM_CODE_EXPIRED' });
    }
    const userId = Number(payload.tgLogin);
    if (!userId) {
      return res.status(401).json({ error: 'Код устарел. Запросите новый.', code: 'TELEGRAM_CODE_EXPIRED' });
    }

    const result = telegramBot.verifyLoginCode(userId, req.body.code);
    if (result === 'expired') {
      return res.status(401).json({ error: 'Код устарел. Запросите новый.', code: 'TELEGRAM_CODE_EXPIRED' });
    }
    if (result === 'too_many') {
      return res.status(429).json({ error: 'Слишком много неверных попыток. Запросите новый код.', code: 'TELEGRAM_CODE_EXPIRED' });
    }
    if (result !== 'ok') {
      return res.status(401).json({ error: 'Неверный код' });
    }

    const user = await User.findByPk(userId);
    if (!user) return res.status(401).json({ error: 'Аккаунт не найден' });
    return completeLogin(req, res, user, 'telegram');
  } catch (error) {
    console.error('Ошибка telegram/verify-code:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.post('/face/error-report', [
  body('message').trim().isLength({ min: 3, max: 3000 }).withMessage('Опишите проблему (от 3 до 3000 символов)'),
  body('contact').optional().isString().isLength({ max: 100 }),
  body('context').optional().isString().isLength({ max: 1000 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    if (faceRateLimited(req, 'face-report', 5, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Слишком много сообщений. Попробуйте позже.' });
    }

    let user = null;
    const token = req.header('Authorization')?.replace('Bearer ', '');
    if (token) {
      try {
        user = await User.findByPk(jwt.verify(token, process.env.JWT_SECRET).userId);
      } catch (_) { /* гость */ }
    }

    const contact = String(req.body.contact || '').trim();
    const senderName = user?.username || contact || 'Гость';
    const senderEmail = user?.email || (/^\S+@\S+\.\S+$/.test(contact) ? contact : 'guest@stud.kg');
    const lines = [
      'Ошибка Face ID',
      '',
      `Пользователь: ${senderName}${user ? ` (ID: ${user.id})` : ''}`,
      `Email: ${senderEmail}`,
      contact && !user ? `Контакт: ${contact}` : null,
      `Устройство: ${req.headers['user-agent'] || 'неизвестно'}`,
      req.body.context ? `Что происходило: ${String(req.body.context).trim()}` : null,
      '',
      'Описание проблемы:',
      String(req.body.message).trim()
    ].filter((l) => l !== null);

    await ContactMessage.create({
      name: senderName.slice(0, 100),
      email: senderEmail.slice(0, 100),
      subject: 'bug',
      message: lines.join('\n'),
      status: 'new'
    });
    res.status(201).json({ message: 'Спасибо! Сообщение отправлено администратору.' });
  } catch (error) {
    console.error('Ошибка face/error-report:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Уведомления аккаунта: вход с нового устройства (для колокольчика в шапке, не путать с чатом)
router.get('/account-alerts/device', require('../middleware/auth'), async (req, res) => {
  try {
    const rows = await UserDeviceAlert.findAll({
      where: {
        userId: req.user.id,
        [Op.or]: [
          { dismissedByUser: false },
          { dismissedByUser: null }
        ]
      },
      attributes: ['id', 'ipAddress', 'userAgent', 'createdAt', 'isRead'],
      order: [['createdAt', 'DESC']],
      limit: 30
    });
    res.json({ deviceAlerts: rows.map((r) => r.toJSON()) });
  } catch (error) {
    console.error('Ошибка account-alerts/device:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.put('/account-alerts/device/:id/dismiss', require('../middleware/auth'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: 'Некорректный идентификатор' });
    }
    const alert = await UserDeviceAlert.findOne({
      where: { id, userId: req.user.id }
    });
    if (!alert) {
      return res.status(404).json({ error: 'Уведомление не найдено' });
    }
    alert.dismissedByUser = true;
    alert.isRead = true;
    await alert.save();
    res.json({ ok: true });
  } catch (error) {
    console.error('Ошибка dismiss device alert:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Уведомления от администрации / расписания (колокольчик)
router.get('/account-alerts/broadcast', require('../middleware/auth'), async (req, res) => {
  try {
    const rows = await UserBroadcastNotification.findAll({
      where: {
        userId: req.user.id,
        dismissedByUser: false
      },
      include: [{
        model: BroadcastMessage,
        as: 'BroadcastMessage',
        attributes: ['title', 'message', 'createdAt']
      }],
      order: [['createdAt', 'DESC']],
      limit: 30
    });

    const broadcastAlerts = rows.map((row) => {
      const json = row.toJSON();
      const msg = json.BroadcastMessage || {};
      return {
        id: json.id,
        title: msg.title || 'Сообщение',
        message: msg.message || '',
        createdAt: msg.createdAt || json.createdAt,
        isRead: json.isRead === true
      };
    });

    res.json({ broadcastAlerts });
  } catch (error) {
    console.error('Ошибка account-alerts/broadcast:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.put('/account-alerts/broadcast/:id/dismiss', require('../middleware/auth'), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: 'Некорректный идентификатор' });
    }
    const alert = await UserBroadcastNotification.findOne({
      where: { id, userId: req.user.id }
    });
    if (!alert) {
      return res.status(404).json({ error: 'Уведомление не найдено' });
    }
    alert.dismissedByUser = true;
    alert.isRead = true;
    alert.readAt = alert.readAt || new Date();
    await alert.save();
    res.json({ ok: true });
  } catch (error) {
    console.error('Ошибка dismiss broadcast alert:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

/** Пометить все уведомления колокольчика прочитанными (бейдж гаснет) */
router.put('/account-alerts/read-all', require('../middleware/auth'), async (req, res) => {
  try {
    const now = new Date();
    const [broadcastUpdated] = await UserBroadcastNotification.update(
      { isRead: true, readAt: now },
      {
        where: {
          userId: req.user.id,
          dismissedByUser: false
        }
      }
    );
    const [deviceUpdated] = await UserDeviceAlert.update(
      { isRead: true },
      {
        where: {
          userId: req.user.id,
          [Op.or]: [
            { dismissedByUser: false },
            { dismissedByUser: null }
          ]
        }
      }
    );
    res.json({ ok: true, broadcastUpdated, deviceUpdated });
  } catch (error) {
    console.error('Ошибка account-alerts/read-all:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Получение текущего пользователя
router.get('/me', require('../middleware/auth'), async (req, res) => {
  try {
    const user = await User.findByPk(req.user.id, {
      attributes: USER_PROFILE_ATTRIBUTES,
      include: userProfileIncludes()
    });
    
    // Если у пользователя нет реферального кода, генерируем его
    if (!user.referralCode) {
      const crypto = require('crypto');
      let code;
      let exists = true;
      let attempts = 0;
      while (exists && attempts < 10) {
        code = crypto.randomBytes(4).toString('hex').toUpperCase();
        const existing = await User.findOne({ where: { referralCode: code } });
        exists = !!existing;
        attempts++;
      }
      if (!exists) {
        user.referralCode = code;
      } else {
        // Fallback: используем ID + случайные символы
        const timestamp = Date.now().toString(36).toUpperCase();
        user.referralCode = `REF${timestamp.slice(-6)}`;
      }
      await user.save();
      console.log(`✅ Generated referral code for user ${user.id}: ${user.referralCode}`);
    }

    // Направление по умолчанию
    if (user.universityId && (!user.facultyId || !user.course)) {
      const lechfak = await ensureLechfakForUniversity(user.universityId);
      if (!user.facultyId) user.facultyId = lechfak.id;
      if (!user.course) user.course = 1;
      await user.save();
      await user.reload({
        include: userProfileIncludes()
      });
    }
    
    // Логируем для отладки (только в development)
    if (process.env.NODE_ENV === 'development') {
      console.log('📋 User data for /me:', {
        id: user.id,
        username: user.username,
        email: user.email,
        subscriptionEndDate: user.subscriptionEndDate,
        subscriptionEndDateType: typeof user.subscriptionEndDate,
        hasSubscription: !!user.subscriptionEndDate
      });
    }
    
    const payload = user.toJSON();
    const [adminLinked, referralCount, loginMethods, faceCount, telegramCount] = await Promise.all([
      isAdminLinkedUser(user),
      User.count({ where: { referredBy: user.id } }),
      getPublicLoginMethods(),
      FaceProfile.count({ where: { userId: user.id } }),
      TelegramLink.count({ where: { userId: user.id } })
    ]);
    const ugc = isUgcAccount(user);
    payload.isAdminAccount = adminLinked;
    payload.isUgc = ugc;
    payload.subscriptionActive = ugc || adminLinked || isSubscriptionActive(user.subscriptionEndDate);
    payload.usmleSubscriptionActive = ugc || adminLinked || isSubscriptionActive(user.usmleSubscriptionEndDate);

    // Для UGC (и любого пользователя с рефералами) — количество приглашённых
    payload.referralCount = referralCount;
    payload.faceEnabled = loginMethods.face;
    payload.hasFaceId = faceCount > 0;
    payload.telegramEnabled = loginMethods.telegram;
    payload.telegramLinked = payload.telegramEnabled ? telegramCount > 0 : false;

    const { shouldPromptGoogleLink } = require('../utils/googleLinkPrompt');
    const { hasConfirmedGoogleLinkEmail } = require('../utils/emailVerification');
    const emailLinked = await hasConfirmedGoogleLinkEmail(user);
    // Привязка: googleId или уже подтверждённая кодом почта Google
    payload.googleLinked = !!user.googleId || emailLinked;
    payload.googleIdLinked = !!user.googleId;
    payload.googleEnabled = !!loginMethods.google;
    payload.googleClientId = loginMethods.googleClientId || null;
    payload.googleLinkPrompt = await shouldPromptGoogleLink(user);
    delete payload.googleId;

    const body = { user: payload };
    const decoded = jwt.decode(req.header('Authorization')?.replace('Bearer ', '') || '');
    if (decoded?.exp && decoded.exp * 1000 - Date.now() < 25 * 24 * 60 * 60 * 1000) {
      body.token = await signUserSession(user.id);
    }
    res.json(body);
  } catch (error) {
    console.error('Ошибка получения пользователя:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Список приглашённых по рефералке текущего пользователя (для UGC и обычных)
router.get('/referrals', require('../middleware/auth'), async (req, res) => {
  try {
    const referrals = await User.findAll({
      where: { referredBy: req.user.id },
      attributes: ['id', 'username', 'email', 'createdAt', 'subscriptionEndDate', 'status'],
      order: [['createdAt', 'DESC']]
    });
    res.json({
      count: referrals.length,
      referrals: referrals.map((u) => ({
        id: u.id,
        username: u.username,
        email: u.email,
        createdAt: u.createdAt,
        subscriptionEndDate: u.subscriptionEndDate,
        status: u.status,
        hasActiveSubscription: isSubscriptionActive(u.subscriptionEndDate)
      }))
    });
  } catch (error) {
    console.error('Ошибка получения рефералов:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Изменить факультет и курс (направление)
router.put('/direction', require('../middleware/auth'), async (req, res) => {
  try {
    const user = await User.findByPk(req.user.id);
    if (!user) return res.status(404).json({ error: 'Пользователь не найден' });
    if (!user.universityId) {
      return res.status(400).json({ error: 'Сначала должен быть выбран университет' });
    }

    const facultyId = parseInt(req.body.facultyId, 10);
    const course = parseInt(req.body.course, 10);
    const kgmaGroupId = req.body.kgmaGroupId != null ? String(req.body.kgmaGroupId).trim() : null;
    const groupName = req.body.groupName != null ? String(req.body.groupName).trim() : null;
    if (!Number.isFinite(facultyId) || facultyId <= 0) {
      return res.status(400).json({ error: 'Выберите факультет' });
    }
    if (!ALLOWED_COURSES.includes(course)) {
      return res.status(400).json({ error: 'Курс должен быть от 1 до 6' });
    }

    const faculty = await Faculty.findOne({
      where: { id: facultyId, universityId: user.universityId, isActive: true }
    });
    if (!faculty) {
      return res.status(400).json({ error: 'Факультет не найден в вашем университете' });
    }

    user.facultyId = faculty.id;
    user.course = course;

    if (kgmaGroupId) {
      user.kgmaGroupId = kgmaGroupId;
      user.groupName = groupName || user.groupName || null;
    } else if (groupName) {
      user.groupName = groupName;
      user.kgmaGroupId = null;
    } else if (req.body.kgmaGroupId === '' || req.body.groupName === '') {
      user.kgmaGroupId = null;
      user.groupName = null;
    }

    await user.save();

    const full = await User.findByPk(user.id, {
      attributes: USER_PROFILE_ATTRIBUTES,
      include: userProfileIncludes()
    });

    res.json({ user: full, message: 'Направление сохранено' });
  } catch (error) {
    console.error('Ошибка сохранения направления:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Изменить университет (сбрасывает факультет/курс/группу старого вуза)
router.put('/university', require('../middleware/auth'), [
  body('universityId').isInt({ min: 1 }).withMessage('Выберите университет')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0]?.msg || 'Некорректные данные' });
    }

    const user = await User.findByPk(req.user.id);
    if (!user) return res.status(404).json({ error: 'Пользователь не найден' });

    const universityId = parseInt(req.body.universityId, 10);
    const university = await University.findOne({
      where: { id: universityId, isActive: true }
    });
    if (!university) {
      return res.status(400).json({ error: 'Университет не найден или неактивен' });
    }

    const sameUni = Number(user.universityId) === Number(university.id);
    user.universityId = university.id;

    if (!sameUni) {
      // Направление и группа привязаны к вузу — сбрасываем и ставим дефолт
      const lechfak = await ensureLechfakForUniversity(university.id);
      user.facultyId = lechfak.id;
      user.course = user.course && ALLOWED_COURSES.includes(Number(user.course))
        ? Number(user.course)
        : 1;
      user.kgmaGroupId = null;
      user.groupName = null;
    }

    await user.save();

    const full = await User.findByPk(user.id, {
      attributes: USER_PROFILE_ATTRIBUTES,
      include: userProfileIncludes()
    });
    const payload = full.toJSON();
    const adminLinked = await isAdminLinkedUser(full);
    payload.isAdminAccount = adminLinked;
    payload.subscriptionActive = adminLinked || isSubscriptionActive(full.subscriptionEndDate);
    payload.usmleSubscriptionActive = adminLinked || isSubscriptionActive(full.usmleSubscriptionEndDate);

    res.json({
      user: payload,
      message: sameUni ? 'Университет без изменений' : 'Университет обновлён'
    });
  } catch (error) {
    console.error('Ошибка смены университета:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Изменение пароля
router.post('/change-password', require('../middleware/auth'), [
  body('currentPassword').notEmpty().withMessage('Текущий пароль обязателен'),
  body('newPassword').isLength({ min: 6 }).withMessage('Новый пароль должен быть минимум 6 символов')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { currentPassword, newPassword } = req.body;
    const user = await User.findByPk(req.user.id);

    if (!user) {
      return res.status(404).json({ error: 'Пользователь не найден' });
    }

    // Проверяем текущий пароль
    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
      return res.status(401).json({ error: 'Неверный текущий пароль' });
    }

    // Обновляем пароль
    user.password = newPassword;
    await user.save();

    res.json({ message: 'Пароль успешно изменен' });
  } catch (error) {
    console.error('Ошибка изменения пароля:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

module.exports = router;

