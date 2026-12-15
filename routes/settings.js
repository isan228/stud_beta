const express = require('express');
const router = express.Router();
const { Setting } = require('../models');
const { getSiteBanner } = require('../utils/siteBanner');

const DOC_KEYS = {
  publicOfferUrl: 'publicOfferUrl',
  privacyPolicyUrl: 'privacyPolicyUrl'
};

/**
 * Получить ссылки на документы (публичный API для футера и страниц)
 * GET /api/settings/docs
 */
router.get('/docs', async (req, res) => {
  try {
    const rows = await Setting.findAll({
      where: { key: Object.values(DOC_KEYS) }
    });
    const map = {};
    rows.forEach(r => { map[r.key] = r.value || ''; });
    res.json({
      publicOfferUrl: map[DOC_KEYS.publicOfferUrl] || '',
      privacyPolicyUrl: map[DOC_KEYS.privacyPolicyUrl] || ''
    });
  } catch (error) {
    console.error('Ошибка получения настроек документов:', error);
    res.json({ publicOfferUrl: '', privacyPolicyUrl: '' });
  }
});

/**
 * Компактный информационный баннер (техработы)
 * GET /api/settings/site-banner
 */
router.get('/site-banner', async (req, res) => {
  try {
    const banner = await getSiteBanner();
    // Публично отдаём только активный баннер; срок окончания — для таймера на клиенте
    res.json({
      enabled: banner.active,
      text: banner.text,
      endsAt: banner.endsAt,
      active: banner.active
    });
  } catch (error) {
    console.error('Ошибка получения баннера сайта:', error);
    res.json({ enabled: false, text: '', endsAt: null, active: false });
  }
});

module.exports = router;
