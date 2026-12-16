const { Op } = require('sequelize');

const DEFAULT_EVENT_RULES = `Правила участия

1. Система подсчета правильных ответов

Очки начисляются только во время ивента

* Вопросы, которые вы решали до старта ивента (верно или с ошибкой), всё равно могут дать очко — если во время ивента вы ответите на них правильно
* Во время ивента действует правило уникальности: очко даётся только за первый правильный ответ на вопрос
* Если во время ивента вы уже встречали вопрос (верно или с ошибкой), повторно он очков не даёт
* Повторные правильные ответы на тот же вопрос не увеличивают результат

2. Один аккаунт — одно устройство

Каждый участник должен использовать личный аккаунт только на одном устройстве. Передавать данные для входа другим людям запрещено

3. Призовой фонд

* 1–3 места — денежные призы
* 4–26 места — бонусы на платформе STUD.KG

4. Время проведения

Точные сроки, таймер и оставшееся время до завершения конкурса будут отображаться на сайте

5. Никаких ограничений по факультетам и курсам

Можно решать абсолютно любые тесты, независимо от факультета, курса или дисциплины

Главный принцип: чем больше уникальных правильных ответов вы дадите во время ивента, тем выше ваш результат`

const DEFAULT_EVENT_PRIZES = `Призовой фонд

* 1–3 места — денежные призы
* 4–26 места — бонусы на платформе STUD.KG

Точные суммы и бонусы сообщаются организаторами дополнительно.`;

function extractCorrectQuestionIds(results) {
  if (!results || typeof results !== 'object') return [];
  const ids = [];
  for (const [key, value] of Object.entries(results)) {
    const qid = parseInt(key, 10);
    if (!Number.isFinite(qid) || qid <= 0) continue;
    const ok = value === true
      || value?.correct === true
      || value?.isCorrect === true;
    if (ok) ids.push(qid);
  }
  return [...new Set(ids)];
}

function collectSeenQuestionIdsFromRow(row) {
  const seen = new Set();
  const pushKey = (key) => {
    const qid = parseInt(key, 10);
    if (Number.isFinite(qid) && qid > 0) seen.add(qid);
  };

  const results = row?.results;
  if (results && typeof results === 'object') {
    // Любой исход в results (верно/неверно) = вопрос уже встречался
    for (const key of Object.keys(results)) {
      pushKey(key);
    }
  }

  const answers = row?.answers;
  if (answers && typeof answers === 'object') {
    for (const key of Object.keys(answers)) {
      if (key === '__meta') continue;
      pushKey(key);
    }
  }

  return seen;
}

/**
 * Вопросы, которые пользователь уже встречал в указанном окне времени
 * (правильно или неправильно — неважно).
 * @param {object} [opts]
 * @param {number|null} [opts.excludeResultId]
 * @param {Date|string|null} [opts.since] — учитывать только попытки с этого момента (старт ивента)
 * @param {Date|string|null} [opts.until] — верхняя граница (обычно момент текущей попытки)
 */
async function getPreviouslySeenQuestionIds(userId, {
  excludeResultId = null,
  since = null,
  until = null
} = {}) {
  const { TestResult } = require('../models');
  const where = { userId };
  if (excludeResultId) {
    where.id = { [Op.ne]: excludeResultId };
  }
  if (since || until) {
    where.createdAt = {};
    if (since) where.createdAt[Op.gte] = new Date(since);
    if (until) where.createdAt[Op.lte] = new Date(until);
  }

  const rows = await TestResult.findAll({
    where,
    attributes: ['id', 'answers', 'results'],
    raw: true
  });

  const seen = new Set();
  for (const row of rows) {
    for (const qid of collectSeenQuestionIdsFromRow(row)) {
      seen.add(qid);
    }
  }
  return seen;
}

async function getRunningEvents(now = new Date()) {
  const { Event } = require('../models');
  return Event.findAll({
    where: {
      isPublished: true,
      startsAt: { [Op.lte]: now },
      endsAt: { [Op.gt]: now }
    },
    order: [['startsAt', 'DESC']]
  });
}

/**
 * Текущее место и очки пользователя в ивенте.
 * @returns {{ rank: number|null, score: number, lastCorrectAt: Date|null, firstCorrectAt: Date|null }}
 */
async function getUserEventStanding(eventId, userId) {
  if (!eventId || !userId) {
    return { rank: null, score: 0, lastCorrectAt: null, firstCorrectAt: null };
  }

  const sequelize = require('../config/database');
  const { QueryTypes } = require('sequelize');
  const mine = await sequelize.query(
    `
    SELECT
      COUNT(*)::int AS score,
      MAX(eca."firstCorrectAt") AS "lastCorrectAt",
      MIN(eca."firstCorrectAt") AS "firstCorrectAt"
    FROM "EventCorrectAnswers" eca
    WHERE eca."eventId" = :eventId AND eca."userId" = :userId
    `,
    {
      replacements: { eventId, userId },
      type: QueryTypes.SELECT
    }
  );

  const score = Number(mine?.[0]?.score) || 0;
  if (score <= 0) {
    return { rank: null, score: 0, lastCorrectAt: null, firstCorrectAt: null };
  }

  const lastAt = mine[0].lastCorrectAt;
  const better = await sequelize.query(
    `
    SELECT COUNT(*)::int AS cnt FROM (
      SELECT eca."userId", COUNT(*)::int AS score, MAX(eca."firstCorrectAt") AS last_at
      FROM "EventCorrectAnswers" eca
      WHERE eca."eventId" = :eventId
      GROUP BY eca."userId"
      HAVING COUNT(*) > :score
         OR (COUNT(*) = :score AND MAX(eca."firstCorrectAt") < :lastAt)
    ) t
    `,
    {
      replacements: { eventId, score, lastAt },
      type: QueryTypes.SELECT
    }
  );

  return {
    rank: (Number(better?.[0]?.cnt) || 0) + 1,
    score,
    lastCorrectAt: lastAt,
    firstCorrectAt: mine[0].firstCorrectAt
  };
}

function emptyEventScorePayload(extra = {}) {
  return {
    added: 0,
    events: 0,
    skippedSeen: 0,
    active: false,
    eventId: null,
    eventTitle: null,
    pointsEarned: 0,
    rank: null,
    previousRank: null,
    placesGained: 0,
    score: 0,
    previousScore: 0,
    ...extra
  };
}

/**
 * Засчитать уникальные правильные ответы во все активные ивенты.
 * История до старта ивента не блокирует очки.
 * Во время ивента: вопрос, уже встречавшийся в другой попытке после старта
 * (верно или с ошибкой), повторно очков не даёт; дубликаты правильных
 * также отсекаются UNIQUE (eventId, userId, questionId).
 * Возвращает сводку по основному (первому) активному ивенту для UI.
 */
async function recordEventCorrectAnswers({
  userId,
  testId,
  results,
  answeredAt = new Date(),
  excludeResultId = null
}) {
  const events = await getRunningEvents(answeredAt);
  if (!userId || !events.length) {
    return emptyEventScorePayload();
  }

  const primary = events[0];
  const previousStanding = await getUserEventStanding(primary.id, userId);

  const correctIds = extractCorrectQuestionIds(results);
  if (!correctIds.length) {
    return emptyEventScorePayload({
      active: true,
      events: events.length,
      eventId: primary.id,
      eventTitle: primary.title,
      rank: previousStanding.rank,
      previousRank: previousStanding.rank,
      score: previousStanding.score,
      previousScore: previousStanding.score
    });
  }

  const sequelize = require('../config/database');
  const { QueryTypes } = require('sequelize');
  let added = 0;
  let primaryAdded = 0;
  let skippedSeen = 0;

  for (const event of events) {
    const seenDuringEvent = await getPreviouslySeenQuestionIds(userId, {
      excludeResultId,
      since: event.startsAt,
      until: answeredAt
    });
    const questionIds = correctIds.filter((qid) => !seenDuringEvent.has(qid));
    skippedSeen += correctIds.length - questionIds.length;
    if (!questionIds.length) continue;

    const values = [];
    const replacements = {
      eventId: event.id,
      userId,
      testId: testId || null,
      answeredAt
    };

    questionIds.forEach((qid, i) => {
      const key = `q${i}`;
      replacements[key] = qid;
      values.push(`(:eventId, :userId, :${key}, :testId, :answeredAt, NOW())`);
    });

    const inserted = await sequelize.query(
      `
      INSERT INTO "EventCorrectAnswers"
        ("eventId", "userId", "questionId", "testId", "firstCorrectAt", "createdAt")
      VALUES ${values.join(', ')}
      ON CONFLICT ("eventId", "userId", "questionId") DO NOTHING
      RETURNING id
      `,
      { replacements, type: QueryTypes.SELECT }
    );
    const n = Array.isArray(inserted) ? inserted.length : 0;
    added += n;
    if (Number(event.id) === Number(primary.id)) primaryAdded = n;
  }

  const newStanding = await getUserEventStanding(primary.id, userId);
  let placesGained = 0;
  if (
    previousStanding.rank != null
    && newStanding.rank != null
    && newStanding.rank < previousStanding.rank
  ) {
    placesGained = previousStanding.rank - newStanding.rank;
  }

  return {
    added,
    events: events.length,
    skippedSeen,
    active: true,
    eventId: primary.id,
    eventTitle: primary.title,
    pointsEarned: primaryAdded,
    rank: newStanding.rank,
    previousRank: previousStanding.rank,
    placesGained,
    score: newStanding.score,
    previousScore: previousStanding.score
  };
}

async function getEventLeaderboard(eventId, { limit = 100, userId = null } = {}) {
  const sequelize = require('../config/database');
  const { QueryTypes } = require('sequelize');
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);

  const rows = await sequelize.query(
    `
    SELECT
      u.id AS "userId",
      u.username,
      u.course,
      f.id AS "facultyId",
      COALESCE(f."shortName", f.name) AS "facultyName",
      uni.id AS "universityId",
      COALESCE(uni."shortName", uni.name) AS "universityName",
      COUNT(*)::int AS score,
      MAX(eca."firstCorrectAt") AS "lastCorrectAt",
      MIN(eca."firstCorrectAt") AS "firstCorrectAt"
    FROM "EventCorrectAnswers" eca
    JOIN "Users" u ON u.id = eca."userId"
    LEFT JOIN "Faculties" f ON f.id = u."facultyId"
    LEFT JOIN "Universities" uni ON uni.id = u."universityId"
    WHERE eca."eventId" = :eventId
    GROUP BY u.id, u.username, u.course, f.id, f."shortName", f.name, uni.id, uni."shortName", uni.name
    ORDER BY score DESC, "lastCorrectAt" ASC, u.username ASC
    LIMIT :limit
    `,
    {
      replacements: { eventId, limit: safeLimit },
      type: QueryTypes.SELECT
    }
  );

  const leaderboard = rows.map((row, index) => ({
    rank: index + 1,
    userId: row.userId,
    username: row.username,
    course: row.course,
    facultyId: row.facultyId,
    facultyName: row.facultyName,
    universityId: row.universityId,
    universityName: row.universityName,
    score: row.score,
    lastCorrectAt: row.lastCorrectAt,
    firstCorrectAt: row.firstCorrectAt
  }));

  let me = null;
  if (userId) {
    me = leaderboard.find((r) => Number(r.userId) === Number(userId)) || null;
    if (!me) {
      const standing = await getUserEventStanding(eventId, userId);
      me = {
        rank: standing.rank,
        userId: Number(userId),
        score: standing.score,
        lastCorrectAt: standing.lastCorrectAt,
        firstCorrectAt: standing.firstCorrectAt
      };
    }
  }

  return { leaderboard, me, totalParticipants: null };
}

function eventPublicStatus(event, now = new Date()) {
  const start = new Date(event.startsAt).getTime();
  const end = new Date(event.endsAt).getTime();
  const t = now.getTime();
  if (t < start) return 'upcoming';
  if (t >= end) return 'ended';
  return 'running';
}

function serializeEventPublic(event, now = new Date()) {
  const status = eventPublicStatus(event, now);
  return {
    id: event.id,
    title: event.title,
    rules: event.rules,
    prizes: event.prizes,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    status,
    msToStart: status === 'upcoming' ? Math.max(0, new Date(event.startsAt) - now) : 0,
    msToEnd: status === 'running' ? Math.max(0, new Date(event.endsAt) - now) : 0
  };
}

module.exports = {
  DEFAULT_EVENT_RULES,
  DEFAULT_EVENT_PRIZES,
  extractCorrectQuestionIds,
  getPreviouslySeenQuestionIds,
  getRunningEvents,
  getUserEventStanding,
  recordEventCorrectAnswers,
  getEventLeaderboard,
  eventPublicStatus,
  serializeEventPublic
};
