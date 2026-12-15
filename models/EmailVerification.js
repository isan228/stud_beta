const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const EmailVerification = sequelize.define('EmailVerification', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  email: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  codeHash: {
    type: DataTypes.STRING(128),
    allowNull: false
  },
  purpose: {
    type: DataTypes.STRING(32),
    allowNull: false,
    defaultValue: 'register'
  },
  attempts: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0
  },
  expiresAt: {
    type: DataTypes.DATE,
    allowNull: false
  },
  consumedAt: {
    type: DataTypes.DATE,
    allowNull: true
  }
}, {
  tableName: 'EmailVerifications',
  indexes: [
    { fields: ['email', 'purpose'] },
    { fields: ['expiresAt'] }
  ]
});

module.exports = EmailVerification;
