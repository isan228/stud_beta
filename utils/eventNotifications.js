const { Op } = require('sequelize');

async function sendBroadcastToAllUsers({ title, message, adminId = null }) {
  const { User, BroadcastMessage, UserBroadcastNotification } = require('../models');
  const users = await User.findAll({ attributes: ['id'], raw: true });
  if (!users.length) return { recipientCount: 0, broadcastId: null };

  const broadcast = await BroadcastMessage.create({
    title: String(title || '').slice(0, 200),
    message: String(message || '').slice(0, 4000),
    adminId,
    recipientCount: users.length
  });

  const deliveries = users.map((u) => ({
    broadcastMessageId: broadcast.id,
    userId: u.id,
    dismissedByUser: false
  }));

  const chunkSize = 500;
  for (let i = 0; i < deliveries.length; i += chunkSize) {
    await UserBroadcastNotification.bulkCreate(deliveries.slice(i, i + chunkSize));
  }

  return { recipientCount: users.length, broadcastId: broadcast.id };
}

function formatEventWindow(event) {
  const opts = {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Bishkek'
  };
  const start = new Date(event.startsAt).toLocaleString('ru-RU', opts);
  const end = new Date(event.endsAt).toLocaleString('ru-RU', opts);
  return { start, end };
}

async function notifyEventStart(event, adminId = null) {
  const { start, end } = formatEventWindow(event);
  const title = `Ивент начался: ${event.title}`.slice(0, 200);
  const message = [
    `Стартовал конкурс «${event.title}».`,
    '',
    `Период: ${start} — ${end} (Бишкек).`,
    '',
    'Очки только во время ивента. Вопросы до старта тоже засчитываются при правильном ответе; во время ивента — только первый правильный уникальный ответ.',
    '',
    'Открыть страницу ивента: /event',
    event.prizes ? `\nПризы:\n${String(event.prizes).slice(0, 1500)}` : ''
  ].join('\n').trim();

  return sendBroadcastToAllUsers({ title, message, adminId });
}

async function notifyEventEnd(event, adminId = null) {
  const { end } = formatEventWindow(event);
  const title = `Ивент завершён: ${event.title}`.slice(0, 200);
  const message = [
    `Конкурс «${event.title}» завершён (${end}, Бишкек).`,
    '',
    'Итоговый рейтинг доступен на странице ивента: /event',
    '',
    'Спасибо за участие!'
  ].join('\n');

  return sendBroadcastToAllUsers({ title, message, adminId });
}

/**
 * Рассылает уведомления о старте/финаше для опубликованных ивентов.
 * Идемпотентно через startNotifiedAt / endNotifiedAt.
 */
async function processEventNotifications({ adminId = null } = {}) {
  const { Event } = require('../models');
  const now = new Date();
  const results = { started: 0, ended: 0 };

  const toStart = await Event.findAll({
    where: {
      isPublished: true,
      startsAt: { [Op.lte]: now },
      startNotifiedAt: null
    }
  });

  for (const event of toStart) {
    try {
      await notifyEventStart(event, adminId || event.createdByAdminId);
      event.startNotifiedAt = now;
      await event.save();
      results.started += 1;
    } catch (e) {
      console.error('event start notify failed:', event.id, e.message);
    }
  }

  const toEnd = await Event.findAll({
    where: {
      isPublished: true,
      endsAt: { [Op.lte]: now },
      endNotifiedAt: null
    }
  });

  for (const event of toEnd) {
    try {
      await notifyEventEnd(event, adminId || event.createdByAdminId);
      event.endNotifiedAt = now;
      await event.save();
      results.ended += 1;
    } catch (e) {
      console.error('event end notify failed:', event.id, e.message);
    }
  }

  return results;
}

function startEventNotificationScheduler(intervalMs = 60_000) {
  const tick = () => {
    processEventNotifications().catch((e) => {
      console.error('processEventNotifications:', e.message);
    });
  };
  tick();
  return setInterval(tick, intervalMs);
}

module.exports = {
  sendBroadcastToAllUsers,
  notifyEventStart,
  notifyEventEnd,
  processEventNotifications,
  startEventNotificationScheduler
};
