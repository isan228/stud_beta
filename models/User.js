const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const User = sequelize.define('User', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  username: {
    type: DataTypes.STRING(50),
    allowNull: false,
    unique: true,
    validate: {
      len: [3, 50]
    }
  },
  email: {
    type: DataTypes.STRING(100),
    allowNull: false,
    unique: true,
    validate: {
      isEmail: true
    }
  },
  password: {
    type: DataTypes.STRING,
    allowNull: true,
    validate: {
      passwordLen(value) {
        if (value == null || value === '') return;
        if (String(value).length < 6 || String(value).length > 100) {
          throw new Error('Пароль должен быть от 6 до 100 символов');
        }
      }
    }
  },
  googleId: {
    type: DataTypes.STRING(64),
    allowNull: true,
    unique: true,
    comment: 'Google subject (sub) для входа через Google'
  },
  emailVerified: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
    comment: 'Email подтверждён кодом или через Google'
  },
  status: {
    type: DataTypes.ENUM('pending', 'approved', 'rejected'),
    defaultValue: 'pending',
    allowNull: false
  },
  isUgc: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
    allowNull: false,
    comment: 'UGC-аккаунт: рефералки + полный доступ к контенту'
  },
  referralCode: {
    type: DataTypes.STRING(20),
    unique: true,
    allowNull: true
  },
  coins: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
    allowNull: false
  },
  referredBy: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: {
      model: 'Users',
      key: 'id'
    }
  },
  universityId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: {
      model: 'Universities',
      key: 'id'
    },
    comment: 'Университет пользователя'
  },
  facultyId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: {
      model: 'Faculties',
      key: 'id'
    },
    comment: 'Выбранный факультет (направление)'
  },
  course: {
    type: DataTypes.INTEGER,
    allowNull: true,
    comment: 'Выбранный курс 1–6'
  },
  groupName: {
    type: DataTypes.STRING(50),
    allowNull: true,
    comment: 'Название учебной группы'
  },
  kgmaGroupId: {
    type: DataTypes.STRING(20),
    allowNull: true,
    comment: 'ID группы на kgma.kg для расписания и напоминаний'
  },
  scheduleRemindersEnabled: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
    comment: 'Напоминание о завтрашних парах (ежедневно ~17:00)'
  },
  telegramOptOut: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
    comment: 'Нажал «У меня нет Telegram» — не показывать окно привязки Telegram'
  },
  subscriptionEndDate: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: 'Дата окончания подписки университета'
  },
  usmleSubscriptionEndDate: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: 'Дата окончания отдельной подписки USMLE'
  },
  createdAt: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  updatedAt: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  }
}, {
  hooks: {
    beforeCreate: async (user) => {
      if (user.password) {
        user.password = await bcrypt.hash(user.password, 10);
      }
      // Генерируем уникальный реферальный код, если его нет
      if (!user.referralCode) {
        let code;
        let exists = true;
        let attempts = 0;
        while (exists && attempts < 10) {
          code = crypto.randomBytes(4).toString('hex').toUpperCase();
          const existing = await User.findOne({ where: { referralCode: code } });
          exists = !!existing;
          attempts++;
        }
        if (!exists) {
          user.referralCode = code;
        } else {
          // Fallback: используем ID + случайные символы
          const timestamp = Date.now().toString(36).toUpperCase();
          user.referralCode = `REF${timestamp.slice(-6)}`;
        }
      }
    },
    beforeUpdate: async (user) => {
      if (user.changed('password')) {
        user.password = await bcrypt.hash(user.password, 10);
      }
      // Генерируем реферальный код для существующих пользователей, если его нет
      if (!user.referralCode) {
        let code;
        let exists = true;
        let attempts = 0;
        while (exists && attempts < 10) {
          code = crypto.randomBytes(4).toString('hex').toUpperCase();
          const existing = await User.findOne({ where: { referralCode: code } });
          exists = !!existing;
          attempts++;
        }
        if (!exists) {
          user.referralCode = code;
        } else {
          // Fallback: используем ID + случайные символы
          const timestamp = Date.now().toString(36).toUpperCase();
          user.referralCode = `REF${timestamp.slice(-6)}`;
        }
      }
    }
  }
});

User.prototype.comparePassword = async function(candidatePassword) {
  if (!this.password) return false;
  return await bcrypt.compare(candidatePassword, this.password);
};

module.exports = User;

