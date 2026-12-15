const sequelize = require('../config/database');

/** Колонки привязки промокода к тарифу (программа + срок + опц. университет). */
async function ensurePromoCodesSchema() {
  const statements = [
    `ALTER TABLE "PromoCodes" ADD COLUMN IF NOT EXISTS "programType" VARCHAR(20)`,
    `ALTER TABLE "PromoCodes" ADD COLUMN IF NOT EXISTS "months" INTEGER`,
    `ALTER TABLE "PromoCodes" ADD COLUMN IF NOT EXISTS "universityId" INTEGER`
  ];
  for (const sql of statements) {
    try {
      await sequelize.query(sql);
    } catch (e) {
      /* ignore if table/column already ok */
    }
  }
}

module.exports = { ensurePromoCodesSchema };
