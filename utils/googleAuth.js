const { OAuth2Client } = require('google-auth-library');

const SETTING_KEY = 'googleClientId';
let cachedId = null;
let cachedAt = 0;
const CACHE_MS = 30 * 1000;

function getGoogleClientIdFromEnv() {
  return String(process.env.GOOGLE_CLIENT_ID || '').trim();
}

async function getGoogleClientId() {
  const fromEnv = getGoogleClientIdFromEnv();
  if (fromEnv) return fromEnv;
  if (cachedId != null && Date.now() - cachedAt < CACHE_MS) return cachedId;
  try {
    const { Setting } = require('../models');
    const row = await Setting.findOne({ where: { key: SETTING_KEY } });
    cachedId = String(row?.value || '').trim();
    cachedAt = Date.now();
    return cachedId;
  } catch {
    return '';
  }
}

function invalidateGoogleClientIdCache() {
  cachedId = null;
  cachedAt = 0;
}

async function saveGoogleClientId(clientId) {
  const { Setting } = require('../models');
  const value = String(clientId || '').trim();
  const row = await Setting.findOne({ where: { key: SETTING_KEY } });
  if (row) {
    row.value = value;
    await row.save();
  } else {
    await Setting.create({ key: SETTING_KEY, value });
  }
  invalidateGoogleClientIdCache();
  return value;
}

async function isGoogleAuthEnabled() {
  return !!(await getGoogleClientId());
}

/**
 * Проверка Google ID token (GIS credential).
 */
async function verifyGoogleIdToken(idToken) {
  const clientId = await getGoogleClientId();
  if (!clientId) {
    const err = new Error('Вход через Google не настроен');
    err.status = 503;
    throw err;
  }
  if (!idToken || typeof idToken !== 'string') {
    const err = new Error('Нет Google credential');
    err.status = 400;
    throw err;
  }

  const client = new OAuth2Client(clientId);
  let payload;
  try {
    const ticket = await client.verifyIdToken({
      idToken,
      audience: clientId
    });
    payload = ticket.getPayload();
  } catch (e) {
    console.error('Google token verify failed:', e.message);
    const err = new Error('Недействительный Google-токен');
    err.status = 401;
    throw err;
  }

  const email = String(payload.email || '').trim().toLowerCase();
  const googleId = String(payload.sub || '').trim();
  if (!googleId || !email) {
    const err = new Error('В Google-аккаунте нет email');
    err.status = 400;
    throw err;
  }
  if (payload.email_verified === false) {
    const err = new Error('Email Google-аккаунта не подтверждён');
    err.status = 400;
    throw err;
  }

  return {
    googleId,
    email,
    emailVerified: true,
    name: payload.name || payload.given_name || null,
    picture: payload.picture || null
  };
}

/**
 * Канонический вид почты для проверки дублей.
 * Для Gmail/Googlemail: без точек в локальной части и без +тега.
 */
function canonicalizeEmailForUniqueness(rawEmail) {
  const email = String(rawEmail || '').trim().toLowerCase();
  const at = email.lastIndexOf('@');
  if (at <= 0) return email;
  let local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    const plus = local.indexOf('+');
    if (plus >= 0) local = local.slice(0, plus);
    local = local.replace(/\./g, '');
    return `${local}@gmail.com`;
  }
  return email;
}

function emailsConflict(a, b) {
  if (!a || !b) return false;
  const na = String(a).trim().toLowerCase();
  const nb = String(b).trim().toLowerCase();
  if (na === nb) return true;
  return canonicalizeEmailForUniqueness(na) === canonicalizeEmailForUniqueness(nb);
}

/**
 * Google (googleId) и Gmail не должны повторяться у разных пользователей.
 * excludeUserId — текущий пользователь при привязке.
 * Для Gmail учитываются алиасы (точки и +tag).
 */
async function findConflictingGoogleUser({ googleId, email, excludeUserId = null }) {
  const { Op } = require('sequelize');
  const sequelize = require('../config/database');
  const { User } = require('../models');

  if (googleId) {
    const byGoogle = await User.findOne({
      where: {
        googleId: String(googleId),
        ...(excludeUserId != null ? { id: { [Op.ne]: excludeUserId } } : {})
      },
      attributes: ['id', 'email', 'username', 'googleId']
    });
    if (byGoogle) {
      return { user: byGoogle, reason: 'googleId' };
    }
  }

  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return null;

  const canonical = canonicalizeEmailForUniqueness(normalized);
  const gmailLocal = canonical.endsWith('@gmail.com')
    ? canonical.slice(0, -'@gmail.com'.length)
    : null;

  const { QueryTypes } = require('sequelize');
  const rows = await sequelize.query(
    `
    SELECT id, email, username, "googleId"
    FROM "Users"
    WHERE (:excludeId::int IS NULL OR id <> :excludeId)
      AND (
        lower(email) = :email
        OR (
          :gmailLocal::text IS NOT NULL
          AND lower(split_part(email, '@', 2)) IN ('gmail.com', 'googlemail.com')
          AND replace(split_part(split_part(lower(email), '@', 1), '+', 1), '.', '') = :gmailLocal
        )
      )
    LIMIT 1
    `,
    {
      replacements: {
        excludeId: excludeUserId != null ? Number(excludeUserId) : null,
        email: normalized,
        gmailLocal
      },
      type: QueryTypes.SELECT
    }
  );

  if (rows && rows[0]) {
    return { user: rows[0], reason: 'email' };
  }

  return null;
}

function googleConflictError(conflict) {
  if (!conflict) return null;
  if (conflict.reason === 'googleId') {
    const err = new Error('Этот Google-аккаунт уже привязан к другому пользователю stud.kg');
    err.status = 409;
    return err;
  }
  const err = new Error('Эта Gmail/почта Google уже используется другим аккаунтом stud.kg');
  err.status = 409;
  return err;
}

module.exports = {
  SETTING_KEY,
  getGoogleClientIdFromEnv,
  getGoogleClientId,
  saveGoogleClientId,
  invalidateGoogleClientIdCache,
  isGoogleAuthEnabled,
  verifyGoogleIdToken,
  canonicalizeEmailForUniqueness,
  emailsConflict,
  findConflictingGoogleUser,
  googleConflictError
};
