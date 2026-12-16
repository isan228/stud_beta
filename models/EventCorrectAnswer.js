const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Уникальный правильный ответ пользователя в ивенте.
 * Один вопрос засчитывается только один раз на участника.
 */
const EventCorrectAnswer = sequelize.define('EventCorrectAnswer', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  eventId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  questionId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  testId: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  firstCorrectAt: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW
  }
}, {
  tableName: 'EventCorrectAnswers',
  updatedAt: false,
  indexes: [
    { unique: true, fields: ['eventId', 'userId', 'questionId'], name: 'event_user_question_unique' },
    { fields: ['eventId', 'userId'] },
    { fields: ['eventId', 'firstCorrectAt'] }
  ]
});

module.exports = EventCorrectAnswer;
