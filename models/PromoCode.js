const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const PromoCode = sequelize.define('PromoCode', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  code: {
    type: DataTypes.STRING(64),
    allowNull: false,
    unique: true
  },
  discountPercent: {
    type: DataTypes.INTEGER,
    allowNull: false,
    validate: {
      min: 1,
      max: 100
    }
  },
  /** university | usmle | null (старые коды — на все тарифы) */
  programType: {
    type: DataTypes.STRING(20),
    allowNull: true
  },
  /** 1 | 3 | 12 | null (старые коды — на все сроки) */
  months: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  /** Только для university; null = все университеты */
  universityId: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  isActive: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true
  },
  usageLimit: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  usedCount: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0
  },
  expiresAt: {
    type: DataTypes.DATE,
    allowNull: true
  }
});

module.exports = PromoCode;
