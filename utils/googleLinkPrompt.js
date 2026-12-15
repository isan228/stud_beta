/**
 * Полноэкранное напоминание «привяжите Google» для аккаунтов,
 * созданных до запуска кампании. Окно: 2 суток с первого деплоя фичи.
 */
const START_KEY = 'googleLinkPromptStartedAt';
const END_KEY = 'googleLinkPromptEndsAt';
const WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

let cached = null;
let cachedAt = 0;
const CACHE_MS = 60 * 1000;

async function ensurePromptWindow() {
  if (cached && Date.now() - cachedAt < CACHE_MS) return cached;

  const { Setting } = require('../models');
  let startRow = await Setting.findOne({ where: { key: START_KEY } });
  let endRow = await Setting.findOne({ where: { key: END_KEY } });

  if (!startRow || !endRow) {
    const startedAt = new Date();
    const endsAt = new Date(startedAt.getTime() + WINDOW_MS);
    if (!startRow) {
      startRow = await Setting.create({ key: START_KEY, value: startedAt.toISOString() });
    }
    if (!endRow) {
      endRow = await Setting.create({ key: END_KEY, value: endsAt.toISOString() });
    }
  }

  const startedAt = new Date(startRow.value);
  const endsAt = new Date(endRow.value);
  cached = { startedAt, endsAt };
  cachedAt = Date.now();
  return cached;
}

function isPromptWindowActive(window) {
  const now = Date.now();
  return now >= window.startedAt.getTime() && now < window.endsAt.getTime();
}

/**
 * Нужно ли показывать fullscreen-напоминание этому пользователю.
 */
async function shouldPromptGoogleLink(user) {
  if (!user || user.googleId) return false;
  const { hasConfirmedGoogleLinkEmail } = require('./emailVerification');
  // Уже подтвердили почту 4-значным кодом — она и есть привязанный аккаунт
  if (await hasConfirmedGoogleLinkEmail(user)) return false;
  const window = await ensurePromptWindow();
  if (!isPromptWindowActive(window)) return false;
  const createdAt = user.createdAt ? new Date(user.createdAt).getTime() : 0;
  // Только аккаунты, созданные до старта кампании (до сегодняшнего обновления)
  return createdAt > 0 && createdAt < window.startedAt.getTime();
}

module.exports = {
  START_KEY,
  END_KEY,
  WINDOW_MS,
  ensurePromptWindow,
  shouldPromptGoogleLink
};
