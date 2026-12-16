const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const { Op } = require('sequelize');
const { Event } = require('../models');
const {
  getEventLeaderboard,
  serializeEventPublic,
  eventPublicStatus
} = require('../utils/eventScoring');

function parseOptionalUserId(req) {
  const authHeader = req.header('Authorization');
  const token = authHeader?.startsWith('Bearer ') ? authHeader.replace('Bearer ', '') : null;
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    return decoded?.userId || null;
  } catch (_) {
    return null;
  }
}

/** Список опубликованных ивентов (текущий, ближайший, недавние) */
router.get('/', async (req, res) => {
  try {
    const now = new Date();
    const events = await Event.findAll({
      where: { isPublished: true },
      order: [['startsAt', 'DESC']],
      limit: 20
    });

    const serialized = events.map((e) => serializeEventPublic(e, now));
    const current = serialized.find((e) => e.status === 'running')
      || serialized.find((e) => e.status === 'upcoming')
      || serialized[0]
      || null;

    res.json({ current, events: serialized });
  } catch (error) {
    console.error('events list:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

/**
 * Текущий ивент для баннера/страницы.
 * По умолчанию — только upcoming/running (после окончания null → обычное приветствие).
 * ?includeEnded=1 — последний завершённый (для /event и итогов).
 */
router.get('/current', async (req, res) => {
  try {
    const now = new Date();
    const includeEnded = req.query.includeEnded === '1' || req.query.includeEnded === 'true';

    let event = await Event.findOne({
      where: {
        isPublished: true,
        startsAt: { [Op.lte]: now },
        endsAt: { [Op.gt]: now }
      },
      order: [['startsAt', 'DESC']]
    });

    if (!event) {
      event = await Event.findOne({
        where: {
          isPublished: true,
          startsAt: { [Op.gt]: now }
        },
        order: [['startsAt', 'ASC']]
      });
    }

    if (!event && includeEnded) {
      event = await Event.findOne({
        where: {
          isPublished: true,
          endsAt: { [Op.lte]: now }
        },
        order: [['endsAt', 'DESC']]
      });
    }

    if (!event) {
      return res.json({ event: null });
    }

    res.json({ event: serializeEventPublic(event, now) });
  } catch (error) {
    console.error('events current:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: 'Некорректный id' });
    }
    const event = await Event.findOne({
      where: { id, isPublished: true }
    });
    if (!event) {
      return res.status(404).json({ error: 'Ивент не найден' });
    }
    res.json({ event: serializeEventPublic(event) });
  } catch (error) {
    console.error('events get:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

router.get('/:id/leaderboard', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: 'Некорректный id' });
    }
    const event = await Event.findOne({
      where: { id, isPublished: true }
    });
    if (!event) {
      return res.status(404).json({ error: 'Ивент не найден' });
    }

    const userId = parseOptionalUserId(req);
    const limit = Math.min(parseInt(req.query.limit, 10) || 100, 300);
    const { leaderboard, me } = await getEventLeaderboard(id, { limit, userId });
    const now = new Date();

    res.json({
      event: serializeEventPublic(event, now),
      status: eventPublicStatus(event, now),
      leaderboard,
      me
    });
  } catch (error) {
    console.error('events leaderboard:', error);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

module.exports = router;
