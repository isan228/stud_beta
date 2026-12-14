const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Question = sequelize.define('Question', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  text: {
    type: DataTypes.TEXT,
    allowNull: false
  },
  explanation: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Пояснение к правильному ответу (разбор теста)'
  },
  imageUrl: {
    type: DataTypes.STRING(512),
    allowNull: true,
    comment: 'Путь к изображению вопроса, например /uploads/questions/...'
  },
  explanationImageUrl: {
    type: DataTypes.STRING(512),
    allowNull: true,
    comment: 'Изображение в блоке объяснения'
  },
  testId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'Tests',
      key: 'id'
    }
  },
  saBlockIndex: {
    type: DataTypes.INTEGER,
    allowNull: true,
    comment: 'Self-Assessment: номер блока 1–4 (по 40 вопросов, таймер 60 мин)'
  },
  isFree: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
    comment: 'Бесплатный вопрос для незарегистрированных / без подписки'
  },
  isDraft: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
    comment: 'Черновик после TXT-загрузки; публикуется только по кнопке «Готово» в админке'
  },
  createdAt: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  updatedAt: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  }
});

module.exports = Question;

