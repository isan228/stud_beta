/**
 * Дубликаты вопросов в рамках одного теста (нормализованный текст).
 */

function normalizeQuestionText(text) {
  return String(text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

async function loadNormalizedTextMap(QuestionModel, testId) {
  const rows = await QuestionModel.findAll({
    where: { testId: parseInt(testId, 10) },
    attributes: ['id', 'text'],
    raw: true
  });
  const map = new Map();
  for (const row of rows) {
    const key = normalizeQuestionText(row.text);
    if (!key) continue;
    if (!map.has(key)) map.set(key, Number(row.id));
  }
  return map;
}

async function findDuplicateQuestion(QuestionModel, testId, text, { excludeId = null } = {}) {
  const key = normalizeQuestionText(text);
  if (!key) return null;
  const map = await loadNormalizedTextMap(QuestionModel, testId);
  const existingId = map.get(key);
  if (!existingId) return null;
  if (excludeId != null && Number(existingId) === Number(excludeId)) return null;
  return existingId;
}

module.exports = {
  normalizeQuestionText,
  loadNormalizedTextMap,
  findDuplicateQuestion
};
