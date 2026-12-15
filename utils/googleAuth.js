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

module.exports = {
  SETTING_KEY,
  getGoogleClientIdFromEnv,
  getGoogleClientId,
  saveGoogleClientId,
  invalidateGoogleClientIdCache,
  isGoogleAuthEnabled,
  verifyGoogleIdToken
};
