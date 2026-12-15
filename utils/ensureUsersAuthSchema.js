const sequelize = require('../config/database');

/** Колонки Google / подтверждения email + nullable password. */
async function ensureUsersAuthSchema() {
  const statements = [
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "googleId" VARCHAR(64)`,
    `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "emailVerified" BOOLEAN NOT NULL DEFAULT true`,
    `ALTER TABLE "Users" ALTER COLUMN "password" DROP NOT NULL`
  ];
  for (const sql of statements) {
    try {
      await sequelize.query(sql);
    } catch (e) {
      /* ignore */
    }
  }
  try {
    await sequelize.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "users_google_id_unique"
      ON "Users" ("googleId")
      WHERE "googleId" IS NOT NULL
    `);
  } catch (e) {
    /* ignore */
  }
}

module.exports = { ensureUsersAuthSchema };
