const {
  ContactMessage,
  User,
  BroadcastMessage,
  UserBroadcastNotification,
  sequelize
} = require('../models');

const TEST_ERROR_PREFIX = 'Отчет об ошибке в вопросе теста';
const QUESTION_ERROR_REWARD_COINS = 10;

function isTestErrorReport(message) {
  return message
    && message.subject === 'bug'
    && String(message.message || '').startsWith(TEST_ERROR_PREFIX);
}

function parseReporterUserIdFromText(messageText) {
  const match = String(messageText || '').match(/\(ID:\s*(\d+)\)/i);
  if (!match) return null;
  const id = parseInt(match[1], 10);
  return Number.isFinite(id) && id > 0 ? id : null;
}

function resolveReporterUserId(message) {
  if (message?.reporterUserId) {
    const id = parseInt(message.reporterUserId, 10);
    if (Number.isFinite(id) && id > 0) return id;
  }
  return parseReporterUserIdFromText(message?.message);
}

/**
 * Начислить 10 монет и уведомить пользователя, когда отчёт об ошибке помечен как исправленный.
 * Идемпотентно: повторно не начисляет (rewardedAt).
 */
async function maybeRewardQuestionErrorReport(message, { status, actorLabel } = {}) {
  if (!message || !isTestErrorReport(message)) {
    return { rewarded: false, reason: 'not_test_error' };
  }
  if (status !== 'replied') {
    return { rewarded: false, reason: 'status_not_replied' };
  }
  if (message.rewardedAt) {
    return { rewarded: false, reason: 'already_rewarded', coins: QUESTION_ERROR_REWARD_COINS };
  }

  const userId = resolveReporterUserId(message);
  if (!userId) {
    return { rewarded: false, reason: 'no_user' };
  }

  const result = await sequelize.transaction(async (t) => {
    const locked = await ContactMessage.findByPk(message.id, {
      transaction: t,
      lock: t.LOCK.UPDATE
    });
    if (!locked || locked.rewardedAt) {
      return { rewarded: false, reason: 'already_rewarded' };
    }
    if (!isTestErrorReport(locked)) {
      return { rewarded: false, reason: 'not_test_error' };
    }

    const user = await User.findByPk(userId, {
      transaction: t,
      lock: t.LOCK.UPDATE
    });
    if (!user) {
      return { rewarded: false, reason: 'user_not_found' };
    }

    const prevCoins = user.coins || 0;
    user.coins = prevCoins + QUESTION_ERROR_REWARD_COINS;
    await user.save({ transaction: t });

    locked.rewardedAt = new Date();
    if (!locked.reporterUserId) locked.reporterUserId = userId;
    await locked.save({ transaction: t });

    const who = actorLabel ? ` (${actorLabel})` : '';
    const broadcast = await BroadcastMessage.create({
      title: 'Спасибо за найденную ошибку!',
      message: `Мы исправили вопрос по вашему отчёту${who}. Вам начислено ${QUESTION_ERROR_REWARD_COINS} монет. Баланс: ${user.coins}.`,
      adminId: null,
      recipientCount: 1
    }, { transaction: t });

    await UserBroadcastNotification.create({
      broadcastMessageId: broadcast.id,
      userId: user.id,
      dismissedByUser: false,
      isRead: false
    }, { transaction: t });

    return {
      rewarded: true,
      coins: QUESTION_ERROR_REWARD_COINS,
      userId: user.id,
      username: user.username,
      balance: user.coins
    };
  });

  return result;
}

module.exports = {
  TEST_ERROR_PREFIX,
  QUESTION_ERROR_REWARD_COINS,
  isTestErrorReport,
  parseReporterUserIdFromText,
  resolveReporterUserId,
  maybeRewardQuestionErrorReport
};
