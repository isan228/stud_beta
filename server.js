const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const compression = require('compression');
require('dotenv').config();

const { sequelize } = require('./models');

const app = express();

// Middleware
app.use(cors());
// Gzip/deflate for HTML/CSS/JS/JSON — сильно ускоряет медленный канал
app.use(compression({
  threshold: 1024,
  level: 5,
  filter: (req, res) => {
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  }
}));

// Защита от path traversal и других атак (ПЕРВЫМ, до всего остального)
app.use((req, res, next) => {
  try {
    // Проверяем raw URL path (до декодирования)
    const rawPath = req.path;
    const lowerRawPath = rawPath.toLowerCase();
    
    // Блокируем подозрительные паттерны в raw URL
    const suspiciousPatterns = [
      '..', '%2e%2e', '%2E%2E', '%c0%af', '%e0%80%af',
      '\\', '//', '/proc/', '/etc/', '/sys/',
      'environ', 'passwd', 'shadow', 'bash_history',
      'win.ini', 'access.log', '.bash'
    ];
    
    for (const pattern of suspiciousPatterns) {
      if (lowerRawPath.includes(pattern.toLowerCase())) {
        // Тихий ответ для атак (не логируем, не тратим ресурсы)
        return res.status(403).json({ error: 'Forbidden' });
      }
    }
    
    // Пытаемся декодировать для дополнительной проверки
    try {
      const decodedPath = decodeURIComponent(req.path);
      const lowerDecodedPath = decodedPath.toLowerCase();
      
      // Дополнительные проверки после декодирования
      if (
        decodedPath.includes('..') ||
        decodedPath.includes('\\') ||
        decodedPath.includes('//') ||
        lowerDecodedPath.includes('/proc/') ||
        lowerDecodedPath.includes('/etc/') ||
        lowerDecodedPath.includes('/sys/') ||
        lowerDecodedPath.includes('environ') ||
        lowerDecodedPath.includes('passwd') ||
        lowerDecodedPath.includes('shadow')
      ) {
        return res.status(403).json({ error: 'Forbidden' });
      }
    } catch (decodeError) {
      // Если не удалось декодировать и есть подозрительные символы - блокируем
      if (rawPath.includes('%')) {
        return res.status(400).json({ error: 'Bad Request' });
      }
    }
    
    next();
  } catch (e) {
    // Любая ошибка в проверке - блокируем
    return res.status(400).json({ error: 'Bad Request' });
  }
});

// Важно: Webhook Finik требует raw body для валидации подписи
// Поэтому обрабатываем webhook до общего express.json()
app.use('/api/payments/webhook', express.raw({ type: 'application/json', limit: '10mb' }));

// Общие middleware для остальных роутов
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// API роуты (должны быть первыми)
app.use('/api/auth', require('./routes/auth'));
app.use('/api/universities', require('./routes/universities'));
app.use('/api/tests', require('./routes/tests'));
app.use('/api', require('./routes/favorites'));
app.use('/api', require('./routes/stats'));
app.use('/api/events', require('./routes/events'));
app.use('/api', require('./routes/contact'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/admin/mail', require('./routes/adminMail'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/redact', require('./routes/redact'));
const createQuestionImageRouter = require('./routes/questionImageUpload');
const adminAuth = require('./middleware/adminAuth');
const editorAuth = require('./middleware/editorAuth');
app.use('/api/admin', createQuestionImageRouter(adminAuth));
app.use('/api/redact', createQuestionImageRouter(editorAuth));
app.use('/api/news', require('./routes/news'));
app.use('/api/schedule', require('./routes/schedule'));
app.use('/api/payments', require('./routes/payments'));
app.use('/api/chat', require('./routes/chat'));

// Загрузка PDF - опционально (может не работать на некоторых версиях Node.js)
try {
  app.use('/api/admin', require('./routes/pdfUpload'));
} catch (error) {
  console.warn('⚠️  Роут загрузки PDF не загружен:', error.message);
  console.warn('   Загрузка PDF будет недоступна. Используйте ручной ввод вопросов.');
}
app.use('/api/admin', require('./routes/documentsUpload'));

// Медицинские изображения (глоссарий USMLE)
const medicalImagesRouter = require('./routes/medicalImages');
app.use('/api/medical-images', medicalImagesRouter);
app.use('/api/admin/medical-images', adminAuth, medicalImagesRouter);

// Иконка сайта (вкладка браузера, Google Search, /favicon.ico)
app.get('/favicon.ico', (req, res) => {
  res.type('image/png');
  res.sendFile(path.join(__dirname, 'public', 'img', 'icon-48.png'));
});

app.get('/favicon.png', (req, res) => {
  res.type('image/png');
  res.sendFile(path.join(__dirname, 'public', 'favicon.png'));
});

app.get('/favicon.svg', (req, res) => {
  res.type('image/svg+xml');
  res.sendFile(path.join(__dirname, 'public', 'img', 'icon.svg'));
});

// Маршруты для страниц (ДО статических файлов!)
const pages = {
  '/': 'index.html',
  '/tests': 'tests.html',
  '/usmle': 'usmle.html',
  '/usmle-home': 'usmle-home.html',
  '/usmle-create': 'usmle-create.html',
  '/usmle-history': 'usmle-history.html',
  '/subject-tests': 'subject-tests.html',
  '/test-settings': 'test-settings.html',
  '/test': 'test.html',
  '/test-result': 'test-result.html',
  '/test-review': 'test-review.html',
  '/about': 'about.html',
  '/favorites': 'favorites.html',
  '/profile': 'profile.html',
  '/rating': 'rating.html',
  '/event': 'event.html',
  '/contact': 'contact.html',
  '/login': 'login.html',
  '/register': 'register.html',
  '/admin': 'admin.html',
  '/redact/login': 'redact-login.html',
  '/redact': 'redact.html',
  '/payment': 'payment.html',
  '/payment/success': 'payment-success.html',
  '/subscriptions': 'subscriptions.html',
  '/usmle-test-builder': 'usmle-test-builder.html',
  '/usmle-flashcards': 'usmle-flashcards.html',
  '/usmle-self-assessment': 'usmle-self-assessment.html',
  '/usmle-nbme': 'usmle-nbme.html',
  '/flashcards': 'flashcards.html',
  '/schedule': 'schedule.html',
  '/mobile': 'mobile.html'
};

// Старый URL новостей → программа USMLE
app.get('/news', (req, res) => res.redirect(301, '/usmle'));
app.get('/download', (req, res) => res.redirect(301, '/mobile'));

// Обработка маршрутов страниц
Object.keys(pages).forEach(route => {
  app.get(route, (req, res) => {
    const filePath = path.join(__dirname, 'public', pages[route]);
    
    // Проверяем существование файла перед отправкой
    fs.access(filePath, fs.constants.F_OK, (err) => {
      if (err) {
        console.error(`Файл не найден: ${filePath}`, err);
        return res.status(404).send('Страница не найдена');
      }
      
      // Отключаем кеширование для admin.html, чтобы всегда получать свежую версию
      if (route === '/admin' || route === '/redact' || route === '/redact/login') {
        res.set({
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0'
        });
      }
      
      res.sendFile(filePath, (sendErr) => {
        if (sendErr) {
          console.error(`Ошибка отправки файла ${pages[route]}:`, sendErr);
          res.status(500).send('Ошибка сервера');
        }
      });
    });
  });
});

// Статические файлы (CSS, JS, изображения и т.д.) - только для файлов с расширениями
app.use(express.static(path.join(__dirname, 'public'), {
  index: false,
  dotfiles: 'deny', // Запрещаем доступ к скрытым файлам
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath) => {
    // Безопасные заголовки для статических файлов
    res.set('X-Content-Type-Options', 'nosniff');

    const normalized = String(filePath || '').replace(/\\/g, '/').toLowerCase();
    const base = path.basename(normalized);

    // Uploads: filenames are unique (timestamp); allow long browser/CDN cache
    if (normalized.includes('/uploads/')) {
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
      return;
    }

    // Admin/redact tooling — без долгого кэша
    if (
      base === 'admin.js' ||
      base === 'admin.html' ||
      base === 'redact.js' ||
      base === 'question-image-form.js' ||
      base === 'redact-login.css' ||
      base === 'admin-styles.css' ||
      base === 'admin-mail.js' ||
      base === 'admin-mail.css'
    ) {
      res.set({
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0'
      });
      return;
    }

    // Images/fonts/icons — долгий кэш (имена версионируются при замене)
    if (/\.(png|jpe?g|webp|gif|svg|ico|woff2?|ttf|otf|mp4|webm)$/.test(base)) {
      res.set('Cache-Control', 'public, max-age=2592000, immutable');
      return;
    }

    // CSS/JS ученика — кэш на неделю + revalidate (bust через ?v= в HTML)
    if (/\.(css|js)$/.test(base)) {
      res.set('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
      return;
    }

    // HTML и прочее
    res.set('Cache-Control', 'public, max-age=300');
  }
}));

// Обработка ошибок для статических файлов (тихие ошибки для атак)
app.use((err, req, res, next) => {
  // Игнорируем ошибки path traversal (это атаки)
  if (err.message && (
    err.message.includes('Failed to decode param') ||
    err.message.includes('ENOENT') ||
    err.message.includes('path traversal')
  )) {
    // Тихий ответ 404 для атак, не логируем
    return res.status(404).json({ error: 'Not found' });
  }
  // Для реальных ошибок логируем
  console.error('Static file error:', err.message);
  res.status(500).json({ error: 'Internal server error' });
});

// Для всех остальных маршрутов (кроме API и статических файлов)
app.get('*', (req, res) => {
  // Пропускаем API и файлы с расширениями
  if (req.path.startsWith('/api') || req.path.includes('.')) {
    return res.status(404).json({ error: 'Not found' });
  }
  // Редирект на главную для неизвестных маршрутов
  res.redirect('/');
});

// Подключение к БД и запуск сервера
const PORT = process.env.PORT || 3000;
// Для доступа с телефона по Wi‑Fi к dev-серверу на ПК: LISTEN_HOST=0.0.0.0 (иначе часто только localhost)
const LISTEN_HOST = process.env.LISTEN_HOST || undefined;

sequelize.authenticate()
  .then(async () => {
    console.log('Подключение к базе данных установлено');
    const { prepareSubscriptionPlansSchema } = require('./utils/prepareSubscriptionPlansSchema');
    await prepareSubscriptionPlansSchema();
    // alter: true adds a duplicate UNIQUE index for every `unique: true` column on each start
    if (process.env.DB_SYNC_ALTER !== 'true') {
      return sequelize.sync();
    }
    return sequelize.sync({ alter: true }).catch(async (syncErr) => {
      console.error('⚠️  sequelize.sync({ alter: true }) не удался:', syncErr.message);
      console.warn('   Пробуем sync без alter…');
      try {
        await prepareSubscriptionPlansSchema();
      } catch (e) {
        console.warn('prepareSubscriptionPlansSchema (retry):', e.message);
      }
      return sequelize.sync();
    });
  })
  .then(async () => {
    console.log('Модели синхронизированы');
    // После sync снова снимаем NOT NULL — alter иногда оставляет старое ограничение
    try {
      const sequelize = require('./config/database');
      await sequelize.query(`
        ALTER TABLE "SubscriptionPlans"
        ALTER COLUMN "universityId" DROP NOT NULL
      `);
    } catch (e) {
      console.warn('universityId DROP NOT NULL (after sync):', e.message);
    }
    try {
      const { ensureFlashcardsSchema } = require('./utils/ensureFlashcardsSchema');
      await ensureFlashcardsSchema();
    } catch (e) {
      console.warn('ensureFlashcardsSchema:', e.message);
    }
    try {
      const { ensureQuestionsSchema } = require('./utils/ensureQuestionsSchema');
      await ensureQuestionsSchema();
    } catch (e) {
      console.warn('ensureQuestionsSchema:', e.message);
    }
    try {
      const { ensureFaceProfilesSchema } = require('./utils/ensureFaceProfilesSchema');
      await ensureFaceProfilesSchema();
    } catch (e) {
      console.warn('ensureFaceProfilesSchema:', e.message);
    }
    try {
      const { ensurePromoCodesSchema } = require('./utils/ensurePromoCodesSchema');
      await ensurePromoCodesSchema();
    } catch (e) {
      console.warn('ensurePromoCodesSchema:', e.message);
    }
    try {
      const { ensureContactMessagesSchema } = require('./utils/ensureContactMessagesSchema');
      await ensureContactMessagesSchema();
    } catch (e) {
      console.warn('ensureContactMessagesSchema:', e.message);
    }
    try {
      const { ensureUsersAuthSchema } = require('./utils/ensureUsersAuthSchema');
      await ensureUsersAuthSchema();
    } catch (e) {
      console.warn('ensureUsersAuthSchema:', e.message);
    }
    try {
      const { ensureEventsSchema } = require('./utils/ensureEventsSchema');
      await ensureEventsSchema();
    } catch (e) {
      console.warn('ensureEventsSchema:', e.message);
    }
    const { ensureUniversities } = require('./utils/ensureUniversities');
    await ensureUniversities();
    try {
      const { ensureFaculties } = require('./utils/ensureFaculties');
      await ensureFaculties();
    } catch (e) {
      console.warn('ensureFaculties:', e.message);
    }
    try {
      const { ensureUsmleTagsSeeded } = require('./utils/ensureUsmleTagsSeeded');
      await ensureUsmleTagsSeeded();
    } catch (e) {
      console.warn('ensureUsmleTagsSeeded:', e.message);
    }
    try {
      const { ensureUsmleSelfAssessment } = require('./utils/ensureUsmleSelfAssessment');
      await ensureUsmleSelfAssessment();
    } catch (e) {
      console.warn('ensureUsmleSelfAssessment:', e.message);
    }
    try {
      const { ensureUsmleNbme } = require('./utils/ensureUsmleNbme');
      await ensureUsmleNbme();
    } catch (e) {
      console.warn('ensureUsmleNbme:', e.message);
    }
    // После sync (если таблица только создана) — индекс тарифов
    try {
      const { prepareSubscriptionPlansSchema } = require('./utils/prepareSubscriptionPlansSchema');
      await prepareSubscriptionPlansSchema();
    } catch (e) {
      console.warn('prepareSubscriptionPlansSchema (after sync):', e.message);
    }
    try {
      const { startKgmaWeeklyScheduler } = require('./utils/kgmaScheduleSync');
      startKgmaWeeklyScheduler();
    } catch (e) {
      console.warn('startKgmaWeeklyScheduler:', e.message);
    }
    try {
      const { startScheduleReminderScheduler } = require('./utils/scheduleReminders');
      startScheduleReminderScheduler();
    } catch (e) {
      console.warn('startScheduleReminderScheduler:', e.message);
    }
    try {
      const { startEventNotificationScheduler } = require('./utils/eventNotifications');
      startEventNotificationScheduler();
    } catch (e) {
      console.warn('startEventNotificationScheduler:', e.message);
    }
    const onListen = () => {
      console.log(`Сервер запущен на порту ${PORT}` + (LISTEN_HOST ? ` (bind: ${LISTEN_HOST})` : ''));
      if (!LISTEN_HOST) {
        console.log('Подсказка: с телефона в той же Wi‑Fi сети задайте LISTEN_HOST=0.0.0.0 и открывайте http://IP_ПК:' + PORT);
      }
    };
    if (LISTEN_HOST) {
      app.listen(PORT, LISTEN_HOST, onListen);
    } else {
      app.listen(PORT, onListen);
    }
    require('./utils/telegramBot').startPolling();
  })
  .catch(err => {
    console.error('Ошибка подключения к базе данных:', err);
  });

