const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Event = sequelize.define('Event', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  title: {
    type: DataTypes.STRING(300),
    allowNull: false
  },
  rules: {
    type: DataTypes.TEXT,
    allowNull: false,
    defaultValue: ''
  },
  prizes: {
    type: DataTypes.TEXT,
    allowNull: false,
    defaultValue: ''
  },
  startsAt: {
    type: DataTypes.DATE,
    allowNull: false
  },
  endsAt: {
    type: DataTypes.DATE,
    allowNull: false
  },
  isPublished: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
    comment: 'Показывать пользователям'
  },
  startNotifiedAt: {
    type: DataTypes.DATE,
    allowNull: true
  },
  endNotifiedAt: {
    type: DataTypes.DATE,
    allowNull: true
  },
  createdByAdminId: {
    type: DataTypes.INTEGER,
    allowNull: true
  }
}, {
  tableName: 'Events',
  indexes: [
    { fields: ['startsAt', 'endsAt'] },
    { fields: ['isPublished'] }
  ]
});

module.exports = Event;
