const sequelize = require('../config/database');

/** Колонки для вознаграждения за отчёты об ошибках в вопросах. */
async function ensureContactMessagesSchema() {
  const statements = [
    `ALTER TABLE "ContactMessages" ADD COLUMN IF NOT EXISTS "reporterUserId" INTEGER`,
    `ALTER TABLE "ContactMessages" ADD COLUMN IF NOT EXISTS "rewardedAt" TIMESTAMP WITH TIME ZONE`
  ];
  for (const sql of statements) {
    try {
      await sequelize.query(sql);
    } catch (e) {
      /* ignore if table/column already ok */
    }
  }
}

module.exports = { ensureContactMessagesSchema };
