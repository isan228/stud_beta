const { Setting } = require('../models');

const SETTING_KEY = 'siteInfoBanner';
const DEFAULT_TEXT =
  'На сайте возможны временные сбои из‑за технических работ. Спасибо за понимание.';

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
  return {
    enabled: data.enabled === true || data.enabled === 'true' || data.enabled === 1,
    text: text || DEFAULT_TEXT
  };
}

async function getSiteBanner() {
  const row = await Setting.findOne({ where: { key: SETTING_KEY } });
  return normalizeBanner(row?.value);
}

async function saveSiteBanner(payload = {}) {
  const next = normalizeBanner({
    enabled: payload.enabled,
    text: payload.text
  });
  const value = JSON.stringify(next);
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
  saveSiteBanner
};
