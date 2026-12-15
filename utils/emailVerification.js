const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { Op } = require('sequelize');
const { EmailVerification, User } = require('../models');

const CODE_TTL_MS = 15 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const PROOF_TTL = '2h';

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function hashCode(email, code) {
  const secret = process.env.JWT_SECRET || 'stud';
  return crypto
    .createHmac('sha256', secret)
    .update(`${normalizeEmail(email)}:${String(code)}`)
    .digest('hex');
}

function generateCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function signEmailProof({ email, source = 'code', googleId = null }) {
  const payload = {
    purpose: 'email_verified',
    email: normalizeEmail(email),
    source
  };
  if (googleId) payload.googleId = String(googleId).slice(0, 64);
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: PROOF_TTL });
}

function verifyEmailProof(token, expectedEmail) {
  if (!token) return { ok: false, error: 'Подтвердите email' };
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    if (payload.purpose !== 'email_verified') {
      return { ok: false, error: 'Недействительное подтверждение email' };
    }
    const email = normalizeEmail(payload.email);
    if (!email) return { ok: false, error: 'Недействительное подтверждение email' };
    if (expectedEmail && email !== normalizeEmail(expectedEmail)) {
      return { ok: false, error: 'Email не совпадает с подтверждённым' };
    }
    return {
      ok: true,
      email,
      source: payload.source || 'code',
      googleId: payload.googleId || null
    };
  } catch {
    return { ok: false, error: 'Код подтверждения устарел — подтвердите email снова' };
  }
}

async function sendRegisterEmailCode(rawEmail) {
  const email = normalizeEmail(rawEmail);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const err = new Error('Некорректный email');
    err.status = 400;
    throw err;
  }

  const existing = await User.findOne({
    where: { email: { [Op.iLike]: email } },
    attributes: ['id']
  });
  if (existing) {
    const err = new Error('Пользователь с такой почтой уже существует');
    err.status = 400;
    throw err;
  }

  const latest = await EmailVerification.findOne({
    where: { email, purpose: 'register', consumedAt: null },
    order: [['createdAt', 'DESC']]
  });
  if (latest && Date.now() - new Date(latest.createdAt).getTime() < RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil(
      (RESEND_COOLDOWN_MS - (Date.now() - new Date(latest.createdAt).getTime())) / 1000
    );
    const err = new Error(`Подождите ${waitSec} сек. перед повторной отправкой`);
    err.status = 429;
    throw err;
  }

  const code = generateCode();
  const expiresAt = new Date(Date.now() + CODE_TTL_MS);
  await EmailVerification.create({
    email,
    codeHash: hashCode(email, code),
    purpose: 'register',
    attempts: 0,
    expiresAt
  });

  const { sendMail } = require('./mailbox');
  const text =
    `Здравствуйте!\n\n` +
    `Ваш код подтверждения на stud.kg: ${code}\n\n` +
    `Код действует 15 минут.\n` +
    `Если вы не регистрировались на https://stud.kg — просто проигнорируйте это письмо.\n\n` +
    `— команда stud.kg`;

  try {
    // support@ обычно лучше доставляется, чем noreply@
    await sendMail('support', {
      to: email,
      subject: 'Код подтверждения stud.kg',
      text
    });
  } catch (mailErr) {
    console.error('Ошибка отправки кода на email:', mailErr);
    const err = new Error(
      mailErr.message || 'Не удалось отправить письмо. Проверьте почту или попробуйте позже.'
    );
    err.status = 503;
    throw err;
  }

  return {
    email,
    expiresInSec: Math.floor(CODE_TTL_MS / 1000),
    resendInSec: Math.floor(RESEND_COOLDOWN_MS / 1000)
  };
}

async function verifyRegisterEmailCode(rawEmail, rawCode) {
  const email = normalizeEmail(rawEmail);
  const code = String(rawCode || '').trim();
  if (!/^\d{4}$/.test(code)) {
    const err = new Error('Введите 4-значный код');
    err.status = 400;
    throw err;
  }

  const row = await EmailVerification.findOne({
    where: {
      email,
      purpose: 'register',
      consumedAt: null,
      expiresAt: { [Op.gt]: new Date() }
    },
    order: [['createdAt', 'DESC']]
  });

  if (!row) {
    const err = new Error('Код истёк или не найден. Запросите новый');
    err.status = 400;
    throw err;
  }

  if (row.attempts >= MAX_ATTEMPTS) {
    const err = new Error('Слишком много попыток. Запросите новый код');
    err.status = 429;
    throw err;
  }

  row.attempts += 1;
  const ok = row.codeHash === hashCode(email, code);
  if (!ok) {
    await row.save();
    const left = MAX_ATTEMPTS - row.attempts;
    const err = new Error(
      left > 0 ? `Неверный код. Осталось попыток: ${left}` : 'Слишком много попыток. Запросите новый код'
    );
    err.status = 400;
    throw err;
  }

  row.consumedAt = new Date();
  await row.save();

  const emailProofToken = signEmailProof({ email, source: 'code' });
  return { email, emailProofToken };
}

/**
 * Код на любую почту перед привязкой Google.
 * После привязки email аккаунта будет перезаписан на эту (Google) почту.
 */
async function sendGoogleLinkEmailCode(user, rawEmail) {
  const email = normalizeEmail(rawEmail);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const err = new Error('Некорректный email');
    err.status = 400;
    throw err;
  }

  const { findConflictingGoogleUser, googleConflictError } = require('./googleAuth');
  const conflict = await findConflictingGoogleUser({
    googleId: null,
    email,
    excludeUserId: user.id
  });
  if (conflict) {
    throw googleConflictError(conflict);
  }

  const latest = await EmailVerification.findOne({
    where: { email, purpose: 'google_link', consumedAt: null },
    order: [['createdAt', 'DESC']]
  });
  if (latest && Date.now() - new Date(latest.createdAt).getTime() < RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil(
      (RESEND_COOLDOWN_MS - (Date.now() - new Date(latest.createdAt).getTime())) / 1000
    );
    const err = new Error(`Подождите ${waitSec} сек. перед повторной отправкой`);
    err.status = 429;
    throw err;
  }

  const code = generateCode();
  const expiresAt = new Date(Date.now() + CODE_TTL_MS);
  await EmailVerification.create({
    email,
    codeHash: hashCode(email, code),
    purpose: 'google_link',
    attempts: 0,
    expiresAt
  });

  const { sendMail } = require('./mailbox');
  const text =
    `Здравствуйте!\n\n` +
    `Код для привязки почты Google на stud.kg: ${code}\n\n` +
    `После подтверждения эта почта (${email}) станет основной в личном кабинете.\n` +
    `Код действует 15 минут.\n` +
    `Если вы не запрашивали привязку на https://stud.kg — проигнорируйте письмо.\n\n` +
    `— команда stud.kg`;

  try {
    await sendMail('support', {
      to: email,
      subject: 'Привязка Google на stud.kg — код подтверждения',
      text
    });
  } catch (mailErr) {
    console.error('Ошибка отправки кода google_link:', mailErr);
    const err = new Error(
      mailErr.message || 'Не удалось отправить письмо. Проверьте почту или попробуйте позже.'
    );
    err.status = 503;
    throw err;
  }

  return {
    email,
    expiresInSec: Math.floor(CODE_TTL_MS / 1000),
    resendInSec: Math.floor(RESEND_COOLDOWN_MS / 1000)
  };
}

async function verifyGoogleLinkEmailCode(user, rawEmail, rawCode) {
  const email = normalizeEmail(rawEmail);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const err = new Error('Некорректный email');
    err.status = 400;
    throw err;
  }

  const { findConflictingGoogleUser, googleConflictError } = require('./googleAuth');
  const conflict = await findConflictingGoogleUser({
    googleId: null,
    email,
    excludeUserId: user.id
  });
  if (conflict) {
    throw googleConflictError(conflict);
  }

  const code = String(rawCode || '').trim();
  if (!/^\d{4}$/.test(code)) {
    const err = new Error('Введите 4-значный код');
    err.status = 400;
    throw err;
  }

  const row = await EmailVerification.findOne({
    where: {
      email,
      purpose: 'google_link',
      consumedAt: null,
      expiresAt: { [Op.gt]: new Date() }
    },
    order: [['createdAt', 'DESC']]
  });

  if (!row) {
    const err = new Error('Код истёк или не найден. Запросите новый');
    err.status = 400;
    throw err;
  }

  if (row.attempts >= MAX_ATTEMPTS) {
    const err = new Error('Слишком много попыток. Запросите новый код');
    err.status = 429;
    throw err;
  }

  row.attempts += 1;
  const ok = row.codeHash === hashCode(email, code);
  if (!ok) {
    await row.save();
    const left = MAX_ATTEMPTS - row.attempts;
    const err = new Error(
      left > 0 ? `Неверный код. Осталось попыток: ${left}` : 'Слишком много попыток. Запросите новый код'
    );
    err.status = 400;
    throw err;
  }

  row.consumedAt = new Date();
  await row.save();

  // Подтверждённая почта сразу становится основной и «привязанной»
  const dbUser = await User.findByPk(user.id);
  if (!dbUser) {
    const err = new Error('Пользователь не найден');
    err.status = 401;
    throw err;
  }
  dbUser.email = email;
  dbUser.emailVerified = true;
  await dbUser.save();

  const emailProofToken = signEmailProof({ email, source: 'google_link' });
  return {
    email,
    emailProofToken,
    linked: true,
    googleLinked: !!dbUser.googleId
  };
}

/** Пользователь уже подтвердил google_link-код для текущей почты */
async function hasConfirmedGoogleLinkEmail(user) {
  if (!user?.email) return false;
  const email = normalizeEmail(user.email);
  const row = await EmailVerification.findOne({
    where: {
      email,
      purpose: 'google_link',
      consumedAt: { [Op.ne]: null }
    },
    order: [['consumedAt', 'DESC']]
  });
  return !!row;
}

module.exports = {
  normalizeEmail,
  signEmailProof,
  verifyEmailProof,
  sendRegisterEmailCode,
  verifyRegisterEmailCode,
  sendGoogleLinkEmailCode,
  verifyGoogleLinkEmailCode,
  hasConfirmedGoogleLinkEmail
};
