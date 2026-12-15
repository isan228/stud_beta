const { OAuth2Client } = require('google-auth-library');

function getGoogleClientId() {
  return String(process.env.GOOGLE_CLIENT_ID || '').trim();
}

function isGoogleAuthEnabled() {
  return !!getGoogleClientId();
}

/**
 * Проверка Google ID token (GIS credential).
 * @returns {Promise<{ googleId: string, email: string, emailVerified: boolean, name: string|null, picture: string|null }>}
 */
async function verifyGoogleIdToken(idToken) {
  const clientId = getGoogleClientId();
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
  getGoogleClientId,
  isGoogleAuthEnabled,
  verifyGoogleIdToken
};
