const { Setting } = require('../models');

const SETTING_KEY = 'siteInfoBanner';
const DEFAULT_TEXT =
  'На сайте возможны временные сбои из‑за технических работ. Спасибо за понимание.';

function parseEndsAt(raw) {
  if (raw == null || raw === '') return null;
  const value = String(raw).trim();
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function isBannerActive(enabled, endsAt) {
  if (!enabled) return false;
  if (!endsAt) return true;
  const ms = Date.parse(endsAt);
  if (!Number.isFinite(ms)) return true;
  return ms > Date.now();
}

function normalizeBanner(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      data = {};
    }
  }
  if (!data || typeof data !== 'object') data = {};
  const text = String(data.text != null ? data.text : DEFAULT_TEXT).trim().slice(0, 500);
  const enabled = data.enabled === true || data.enabled === 'true' || data.enabled === 1;
  const endsAt = parseEndsAt(data.endsAt);
  return {
    enabled,
    text: text || DEFAULT_TEXT,
    endsAt,
    active: isBannerActive(enabled, endsAt)
  };
}

async function getSiteBanner() {
  const row = await Setting.findOne({ where: { key: SETTING_KEY } });
  return normalizeBanner(row?.value);
}

async function saveSiteBanner(payload = {}) {
  const current = await getSiteBanner();
  const next = normalizeBanner({
    enabled: payload.enabled !== undefined ? payload.enabled : current.enabled,
    text: payload.text !== undefined ? payload.text : current.text,
    endsAt: Object.prototype.hasOwnProperty.call(payload, 'endsAt')
      ? payload.endsAt
      : current.endsAt
  });
  const value = JSON.stringify({
    enabled: next.enabled,
    text: next.text,
    endsAt: next.endsAt
  });
  const row = await Setting.findOne({ where: { key: SETTING_KEY } });
  if (row) {
    row.value = value;
    await row.save();
  } else {
    await Setting.create({ key: SETTING_KEY, value });
  }
  return next;
}

module.exports = {
  SETTING_KEY,
  DEFAULT_TEXT,
  normalizeBanner,
  getSiteBanner,
  saveSiteBanner,
  isBannerActive,
  parseEndsAt
};
