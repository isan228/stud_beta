// Полностью отключаем app.js на странице админки
if (window.location.pathname.includes('/admin') || document.getElementById('adminLoginForm')) {
    console.log('app.js: Страница админки обнаружена, скрипт отключен');
    // Не выполняем никакой код на странице админки
} else {
    // API базовый URL
    const API_URL = '/api';

    /**
     * Читает тело ответа как JSON. Если пришёл HTML/текст (часто при 502 от nginx или обрыве CDN),
     * не бросает SyntaxError — помечает отдельной ошибкой (иначе пользователь видит «Ошибка соединения»).
     */
    async function parseApiJsonResponse(response) {
        const text = await response.text();
        const trimmed = text.trim();
        if (!trimmed) return {};
        try {
            return JSON.parse(trimmed);
        } catch {
            const err = new Error('NON_JSON_API_RESPONSE');
            err.httpStatus = response.status;
            throw err;
        }
    }

    /** Парсинг даты: YYYY-MM-DD — как локальный календарный день (без UTC-сдвига). */
    function parseCalendarDate(value) {
        if (value == null || value === '') return null;
        if (typeof value === 'string') {
            const trimmed = value.trim();
            const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (dateOnly) {
                const local = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
                return Number.isNaN(local.getTime()) ? null : local;
            }
        }
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? null : d;
    }

    function formatDateRu(value, options = {}) {
        const d = parseCalendarDate(value);
        if (!d) return '—';
        const datePart = d.toLocaleDateString('ru-RU', {
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        });
        if (!options.withTime) return datePart;
        const timePart = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
        return `${datePart} в ${timePart}`;
    }

    /** Целые календарные дни до даты окончания (локальная полуночь). */
    function calendarDaysLeft(endValue) {
        const end = parseCalendarDate(endValue);
        if (!end) return null;
        const now = new Date();
        const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const startEnd = new Date(end.getFullYear(), end.getMonth(), end.getDate());
        return Math.round((startEnd - startToday) / (24 * 60 * 60 * 1000));
    }

    function subscriptionsUrl(programHint) {
        const program = programHint === 'usmle' || getProgramType() === 'usmle' ? 'usmle' : 'university';
        return program === 'usmle' ? '/subscriptions?program=usmle' : '/subscriptions';
    }

    /** Короткая подсказка при сбое fetch (часто iPhone / Safari / DNS / SSL). */
    function clientNetworkFailureMessage() {
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        const probe = origin ? `${origin}/api/platform` : '/api/platform';
        return (
            'Сервер не отвечает. Откройте в Safari отдельной вкладкой: ' + probe +
            ' — должен появиться JSON (числа). Если нет: сеть, DNS, сертификат или блокировка. ' +
            'С ПК по Wi‑Fi: на телефоне нельзя использовать localhost — только IP компьютера или домен. ' +
            'На iPhone: Настройки → Wi‑Fi → (i) у сети → отключите «Ограничить отслеживание IP»; ' +
            'в Apple ID → iCloud → «Частная передача реле» не должна маскировать весь трафик.'
        );
    }

    function escapeHtmlStr(text) {
        return String(text || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    // Состояние приложения
    let currentUser = null;
    let currentToken = null;
    let currentTest = null;
    let currentQuestions = [];
    let currentAnswers = {};
    let currentQuestionIndex = 0;
    let instantFeedbackMode = false;
    let instantFeedbackLockedQuestions = {};
    let testTimer = null;
    let testStartTime = null;
    // Время на каждый вопрос: { [questionId]: секунды }
    let questionTimes = {};
    let _questionViewStart = null;
    let _lastViewedQuestionId = null;
    let _usmleQuestionLiveTimer = null;
    /** Избранные вопросы текущей USMLE-сессии (для флажков в навигаторе). */
    let sessionFavoriteIds = new Set();
    let sessionFavoritesSyncStarted = false;

    const USMLE_SUBJECT_TAG_NAMES = new Set([
        'anatomy', 'behavioral science', 'histology', 'physiology', 'pharmacology',
        'embryology', 'genetics', 'biostatistics', 'immunology', 'microbiology',
        'pathology', 'pathophysiology', 'biochemistry'
    ]);

    function isUsmleTestSession() {
        if (getProgramType() === 'usmle') return true;
        try {
            const raw = sessionStorage.getItem('testData');
            if (!raw) return false;
            const data = JSON.parse(raw);
            return !!(data.isCustomUsmle || data.programType === 'usmle');
        } catch (_) {
            return false;
        }
    }

    /** Панель инструментов + боковая таблица вопросов (как UWorld) — для USMLE и обычных тестов на /test */
    function usesExamChrome() {
        if (typeof document !== 'undefined' && document.body?.classList.contains('test-exam-page')) {
            return true;
        }
        return isUsmleTestSession();
    }

    function getExamUiLang() {
        try {
            const saved = localStorage.getItem('examUiLang');
            if (saved === 'en' || saved === 'ru') return saved;
        } catch (_) { /* ignore */ }
        // Для локальной аудитории интерфейс по умолчанию на русском (контент вопросов не трогаем).
        return 'ru';
    }

    function setExamUiLang(lang) {
        const next = lang === 'en' ? 'en' : 'ru';
        try { localStorage.setItem('examUiLang', next); } catch (_) { /* ignore */ }
        applyExamChromeLocale(true);
        applyReviewChromeLocale(true);
    }

    function applyExamChromeLocale(force = false) {
        const en = getExamUiLang() === 'en';
        const localeKey = en ? 'en' : 'ru';
        if (!force && window.__examChromeLocaleKey === localeKey) return;
        window.__examChromeLocaleKey = localeKey;
        const setText = (sel, full, short) => {
            const el = document.querySelector(sel);
            if (!el) return;
            const fullEl = el.querySelector('.uworld-tb-tool-full, .uworld-sf-tool-full, .uworld-sf-k-full');
            const shortEl = el.querySelector('.uworld-tb-tool-short, .uworld-sf-tool-short, .uworld-sf-k-short');
            if (fullEl || shortEl) {
                if (fullEl) fullEl.textContent = full;
                if (shortEl) shortEl.textContent = short || full;
            } else if (el.tagName === 'SPAN' || el.classList.contains('uworld-tb-mark-text') || el.classList.contains('usmle-qnav-title')) {
                el.textContent = full;
            } else {
                const span = el.querySelector('span:not(.uworld-tb-tool-full):not(.uworld-tb-tool-short):not(.uworld-sf-tool-full):not(.uworld-sf-tool-short)');
                if (span && !span.classList.contains('uworld-tb-mark-icon')) span.textContent = full;
            }
        };

        // Topbar tools
        setText('#usmleTbMark .uworld-tb-mark-text', en ? 'Mark' : 'Отметить');
        const markBtn = document.getElementById('usmleTbMark');
        if (markBtn) markBtn.title = en ? 'Mark' : 'Отметить';

        const toolMap = [
            ['#usmleTbShortcuts', en ? 'Shortcuts' : 'Горячие клавиши', en ? 'Keys' : 'Клавиши'],
            ['#usmleTbFullscreen', en ? 'Full Screen' : 'На весь экран', en ? 'Full' : 'Экран'],
            ['#usmleTbMarker', en ? 'Marker' : 'Маркер', en ? 'Marker' : 'Маркер'],
            ['#usmleTbLab', en ? 'Lab Values' : 'Лаб. значения', en ? 'Labs' : 'Лабы'],
            ['#usmleTbNotes', en ? 'Notes' : 'Заметки', en ? 'Notes' : 'Заметки'],
            ['#usmleTbCalc', en ? 'Calculator' : 'Калькулятор', en ? 'Calc' : 'Кальк.'],
            ['#usmleTbSettings', en ? 'Settings' : 'Настройки', en ? 'More' : 'Ещё']
        ];
        toolMap.forEach(([sel, full, short]) => {
            const btn = document.querySelector(sel);
            if (!btn) return;
            btn.title = full;
            const f = btn.querySelector('.uworld-tb-tool-full');
            const s = btn.querySelector('.uworld-tb-tool-short');
            if (f) f.textContent = full;
            if (s) s.textContent = short;
            else if (!f) {
                const only = btn.querySelector('span:not([class*="svg"])');
                // last text span
                const spans = [...btn.querySelectorAll('span')].filter((x) => !x.querySelector('svg') && !x.classList.contains('uworld-tb-mark-icon'));
                const textSpan = spans[spans.length - 1];
                if (textSpan && !textSpan.classList.contains('uworld-tb-tool-full') && !textSpan.classList.contains('uworld-tb-tool-short')) {
                    textSpan.textContent = full;
                }
            }
        });

        const prev = document.getElementById('usmleTbPrev');
        const next = document.getElementById('usmleTbNext');
        if (prev) {
            prev.title = en ? 'Previous' : 'Назад';
            const ps = prev.querySelector('span');
            if (ps) ps.textContent = en ? 'Previous' : 'Назад';
        }
        if (next) {
            const isLast = currentQuestionIndex >= (currentQuestions?.length || 1) - 1;
            next.title = en ? (isLast ? 'End' : 'Next') : (isLast ? 'Завершить' : 'Далее');
            const ns = next.querySelector('span');
            if (ns) ns.textContent = en ? (isLast ? 'End' : 'Next') : (isLast ? 'Завершить' : 'Далее');
        }

        const qnavTitle = document.querySelector('.usmle-qnav-title');
        if (qnavTitle) qnavTitle.textContent = en ? 'Items' : 'Вопросы';

        // Footer
        const footerKeys = document.querySelectorAll('#usmleSfElapsedLine .uworld-sf-k-full, #usmleSessionFooter .uworld-sf-k');
        const testIdK = document.querySelector('#usmleSessionFooter .uworld-sf-meta:first-child .uworld-sf-k');
        if (testIdK) testIdK.textContent = en ? 'Test ID' : 'ID теста';
        const elapsedFull = document.querySelector('#usmleSfElapsedLine .uworld-sf-k-full');
        const elapsedShort = document.querySelector('#usmleSfElapsedLine .uworld-sf-k-short');
        if (elapsedFull) elapsedFull.textContent = en ? 'Block Time Elapsed' : 'Время блока';
        if (elapsedShort) elapsedShort.textContent = en ? 'Elapsed' : 'Время';

        const sfMap = [
            ['#usmleSfLibrary', en ? 'Medical Library' : 'Библиотека', en ? 'Library' : 'Библ.'],
            ['#usmleSfNotebook', en ? 'Notebook' : 'Блокнот', en ? 'Notebook' : 'Блокнот'],
            ['#usmleSfFlashcards', en ? 'Flashcards' : 'Карточки', en ? 'Cards' : 'Карты'],
            ['#usmleSfFeedback', en ? 'Feedback' : 'Отзыв', en ? 'Feedback' : 'Отзыв'],
            ['#usmleSfEnd', en ? 'End Block' : 'Завершить', en ? 'End' : 'Конец']
        ];
        sfMap.forEach(([sel, full, short]) => {
            const btn = document.querySelector(sel);
            if (!btn) return;
            btn.title = full;
            const f = btn.querySelector('.uworld-sf-tool-full');
            const s = btn.querySelector('.uworld-sf-tool-short');
            if (f) f.textContent = full;
            if (s) s.textContent = short;
            else {
                const spans = [...btn.querySelectorAll('span')].filter((x) => !x.querySelector('svg'));
                const textSpan = spans.find((x) => !x.classList.contains('uworld-sf-tool-full') && !x.classList.contains('uworld-sf-tool-short')) || spans[0];
                if (textSpan && !f) textSpan.textContent = full;
            }
        });

        const menuBtn = document.getElementById('usmleTbMenu');
        if (menuBtn) {
            menuBtn.title = en ? 'Hide question list' : 'Скрыть список вопросов';
            menuBtn.setAttribute('aria-label', menuBtn.title);
        }
        const toolsBar = document.querySelector('.uworld-tb-tools');
        if (toolsBar) toolsBar.setAttribute('aria-label', en ? 'USMLE tools' : 'Инструменты теста');

        const settingsTitle = document.querySelector('#usmleSettingsModal h2');
        if (settingsTitle) settingsTitle.textContent = en ? 'Settings' : 'Настройки';
        const notesTitle = document.querySelector('#usmleNotesModal h2');
        if (notesTitle) notesTitle.textContent = en ? 'Notes' : 'Заметки';
        const notesHint = document.querySelector('#usmleNotesModal .uworld-tool-hint');
        if (notesHint) {
            notesHint.textContent = en
                ? 'Notes are saved locally for this question.'
                : 'Заметки сохраняются локально для этого вопроса.';
        }
        const notesSave = document.getElementById('usmleNotesSaveBtn');
        if (notesSave) notesSave.textContent = en ? 'Save' : 'Сохранить';
        const reportBtnSet = document.getElementById('usmleSettingsReportBtn');
        if (reportBtnSet) reportBtnSet.textContent = en ? 'Report a question error' : 'Сообщить об ошибке в вопросе';
        const fontUp = document.getElementById('usmleSettingsFontUp');
        if (fontUp) fontUp.textContent = en ? 'Increase font' : 'Увеличить шрифт';
        const fontDown = document.getElementById('usmleSettingsFontDown');
        if (fontDown) fontDown.textContent = en ? 'Decrease font' : 'Уменьшить шрифт';
        const finishSet = document.getElementById('usmleSettingsFinishBtn');
        if (finishSet) finishSet.textContent = en ? 'End test' : 'Завершить тест';
        const calcTitle = document.querySelector('#usmleCalcModal h2');
        if (calcTitle) calcTitle.textContent = en ? 'Calculator' : 'Калькулятор';
        const shortcutsTitle = document.getElementById('usmleShortcutsTitle');
        if (shortcutsTitle) shortcutsTitle.textContent = en ? 'Keyboard Shortcuts' : 'Горячие клавиши';

        const langRu = document.getElementById('examLangRu');
        const langEn = document.getElementById('examLangEn');
        if (langRu) langRu.classList.toggle('active', !en);
        if (langEn) langEn.classList.toggle('active', en);
        document.querySelectorAll('.question-explanation-label').forEach((el) => {
            el.textContent = en ? 'Explanation' : 'Объяснение';
        });
    }

    function applyReviewChromeLocale(force = false) {
        if (!document.body?.classList.contains('uworld-review-page') && !document.getElementById('reviewSplit')) return;
        const en = getExamUiLang() === 'en';
        const key = en ? 'review-en' : 'review-ru';
        if (!force && window.__reviewChromeLocaleKey === key) return;
        window.__reviewChromeLocaleKey = key;
        const map = [
            ['#backToResultBtn span', en ? 'Results' : 'Результаты'],
            ['#reviewPrevBtn span', en ? 'Previous' : 'Назад'],
            ['#reviewNextBtn span', en ? 'Next' : 'Далее'],
            ['#endReviewBtn span', en ? 'End' : 'Конец'],
            ['.uworld-review-expl-head span', en ? 'Explanation' : 'Объяснение'],
            ['.usmle-qnav-title', en ? 'Items' : 'Вопросы'],
            ['#reviewSfLibrary .uworld-sf-tool-full', en ? 'Medical Library' : 'Библиотека'],
            ['#reviewSfLibrary .uworld-sf-tool-short', en ? 'Library' : 'Библ.'],
            ['#reviewSfNotebook span', en ? 'Notebook' : 'Блокнот'],
            ['#reviewSfFlashcards .uworld-sf-tool-full', en ? 'Flashcards' : 'Карточки'],
            ['#reviewSfFlashcards .uworld-sf-tool-short', en ? 'Cards' : 'Карты'],
            ['#reviewSfFeedback span', en ? 'Feedback' : 'Отзыв'],
            ['#reviewSfEnd .uworld-sf-tool-full', en ? 'End Review' : 'Завершить разбор'],
            ['#reviewSfEnd .uworld-sf-tool-short', en ? 'End' : 'Конец']
        ];
        map.forEach(([sel, text]) => {
            const el = document.querySelector(sel);
            if (el) el.textContent = text;
        });
        const testIdK = document.querySelector('#reviewSessionFooter .uworld-sf-meta:first-child .uworld-sf-k');
        if (testIdK) testIdK.textContent = en ? 'Test ID' : 'ID теста';
        const elapsedFull = document.querySelector('#reviewSessionFooter .uworld-sf-k-full');
        const elapsedShort = document.querySelector('#reviewSessionFooter .uworld-sf-k-short');
        if (elapsedFull) elapsedFull.textContent = en ? 'REVIEW · Block Time Elapsed' : 'РАЗБОР · Время блока';
        if (elapsedShort) elapsedShort.textContent = en ? 'Review' : 'Разбор';
        document.querySelectorAll('#reviewTbLab span, #reviewTbNotes span, #reviewTbCalc span').forEach((el, idx) => {
            // handled below via titles on buttons
        });
        const lab = document.querySelector('#reviewTbLab span');
        if (lab) lab.textContent = en ? 'Lab Values' : 'Лаб. значения';
        const notes = document.querySelector('#reviewTbNotes span');
        if (notes) notes.textContent = en ? 'Notes' : 'Заметки';
        const calc = document.querySelector('#reviewTbCalc span');
        if (calc) calc.textContent = en ? 'Calculator' : 'Калькулятор';
    }

    function favoriteFlagSvg(filled) {
        // Крупный красный флажок. filled — заливка, иначе жирный контур.
        if (filled) {
            return `<svg class="fav-flag-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M5 2v20h2.4V13.2h1l.55 1.8H21l-2-5.2L21 4.6H8.95V2H5zm3.95 5.1h9.55l-1.35 3.5 1.35 3.5H9.85l-.4-1.3h-.5V7.1z"/></svg>`;
        }
        return `<svg class="fav-flag-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" d="M6.5 21V3.2h11.2L15.8 7.6l1.9 4.4H6.5"/><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d="M6.5 3.2V21"/></svg>`;
    }

    async function syncSessionFavorites() {
        if (!currentUser || !currentToken || !currentQuestions?.length) {
            sessionFavoriteIds = new Set();
            return;
        }
        try {
            const res = await fetch(`${API_URL}/favorites`, {
                headers: { Authorization: `Bearer ${currentToken}` }
            });
            if (!res.ok) return;
            const favs = await res.json();
            const inSession = new Set((currentQuestions || []).map((q) => Number(q.id)));
            sessionFavoriteIds = new Set(
                (Array.isArray(favs) ? favs : [])
                    .map((f) => Number(f.id))
                    .filter((id) => Number.isFinite(id) && inSession.has(id))
            );
        } catch (e) {
            console.error('Ошибка синхронизации избранного сессии:', e);
        }
    }

    function formatQuestionClock(totalSec) {
        const s = Math.max(0, Math.floor(Number(totalSec) || 0));
        const m = Math.floor(s / 60);
        const sec = s % 60;
        return `${m}:${String(sec).padStart(2, '0')}`;
    }

    function splitUsmleQuestionTags(tags) {
        const subjects = [];
        const systems = [];
        for (const t of tags || []) {
            const name = String(t?.name || t || '').trim();
            if (!name) continue;
            if (USMLE_SUBJECT_TAG_NAMES.has(name.toLowerCase())) subjects.push(name);
            else systems.push(name);
        }
        return {
            subjects: [...new Set(subjects)],
            systems: [...new Set(systems)]
        };
    }

    function stopUsmleQuestionLiveTimer() {
        if (_usmleQuestionLiveTimer) {
            clearInterval(_usmleQuestionLiveTimer);
            _usmleQuestionLiveTimer = null;
        }
    }

    function isSelfAssessmentSession() {
        try {
            const raw = sessionStorage.getItem('testData');
            if (!raw) return false;
            const data = JSON.parse(raw);
            return !!data.selfAssessment;
        } catch (_) {
            return false;
        }
    }

    function updateUsmleQuestionMeta(question) {
        const box = document.getElementById('usmleQuestionMeta');
        if (!box) return;

        // Self-Assessment: только вопрос / ответ / объяснение — без Subject/System
        if (!isUsmleTestSession() || !question || isSelfAssessmentSession()) {
            box.hidden = true;
            stopUsmleQuestionLiveTimer();
            return;
        }

        box.hidden = false;
        const { subjects, systems } = splitUsmleQuestionTags(question.Tags || question.tags || []);
        const subEl = document.getElementById('usmleMetaSubject');
        const sysEl = document.getElementById('usmleMetaSystem');
        if (subEl) {
            const val = subEl.querySelector('.usmle-meta-value');
            if (val) val.textContent = subjects.length ? subjects.join(', ') : '—';
        }
        if (sysEl) {
            const val = sysEl.querySelector('.usmle-meta-value');
            if (val) val.textContent = systems.length ? systems.join(', ') : '—';
        }

        const paintTime = () => {
            const base = Number(questionTimes[question.id] || 0);
            const live = _questionViewStart ? Math.floor((Date.now() - _questionViewStart) / 1000) : 0;
            const el = document.getElementById('usmleMetaQuestionTimeValue');
            if (el) el.textContent = formatQuestionClock(base + live);
        };

        stopUsmleQuestionLiveTimer();
        paintTime();
        _usmleQuestionLiveTimer = setInterval(paintTime, 1000);
    }
    let chatPollInterval = null;
    let isChatOpen = false;
    let pendingDeviceAlerts = [];
    let pendingBroadcastAlerts = [];
    let isSubscriptionAlertsOpen = false;
    /** Защита от двойного вызова setupEventListeners (init в app.js + inline DOMContentLoaded на страницах). */
    let appEventListenersAttached = false;

    // Инициализация (вызывается на каждой странице отдельно)

    // Тема
    function initTheme() {
        const theme = localStorage.getItem('theme') || 'light';
        document.documentElement.setAttribute('data-theme', theme);
        updateThemeIcon(theme);
        console.log('Theme initialized:', theme); // Для отладки
    }

    function toggleTheme(e) {
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }

        // Получаем текущую тему из атрибута или localStorage
        let currentTheme = document.documentElement.getAttribute('data-theme');
        if (!currentTheme || currentTheme === 'null' || currentTheme === '') {
            currentTheme = localStorage.getItem('theme') || 'light';
        }

        const newTheme = currentTheme === 'dark' ? 'light' : 'dark';

        // Устанавливаем новую тему
        document.documentElement.setAttribute('data-theme', newTheme);
        localStorage.setItem('theme', newTheme);
        updateThemeIcon(newTheme);

        console.log('Theme toggled to:', newTheme); // Для отладки
    }

    function updateThemeIcon(theme) {
        const themeToggle = document.getElementById('themeToggle');
        if (!themeToggle) return;
        const moon = '<svg class="theme-svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" aria-hidden="true"><path d="M18 13.5A7 7 0 0 1 10.5 6 6.5 6.5 0 1 0 18 13.5Z"/></svg>';
        const sun = '<svg class="theme-svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3.5"/><path d="M12 3v2.2M12 18.8V21M4.2 12H6.4M17.6 12h2.2M6.2 6.2l1.6 1.6M16.2 16.2l1.6 1.6M6.2 17.8l1.6-1.6M16.2 7.8l1.6-1.6"/></svg>';
        const svg = theme === 'dark' ? sun : moon;
        const icon = themeToggle.querySelector('.theme-icon');
        if (icon) {
            icon.innerHTML = svg;
        } else {
            themeToggle.innerHTML = svg;
        }
    }

    function userDisplayName(user) {
        return String(user?.username || user?.name || 'Студент').trim() || 'Студент';
    }

    function userInitials(name) {
        const parts = String(name || 'S').trim().split(/\s+/).filter(Boolean);
        if (!parts.length) return 'S';
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return (parts[0][0] + parts[1][0]).toUpperCase();
    }

    function userSubscriptionChipLabel(user) {
        if (!user) return '';
        if (user.isAdminAccount) return 'Админ';
        const end = user.subscriptionEndDate ? new Date(user.subscriptionEndDate) : null;
        if (end && !Number.isNaN(end.getTime()) && end > new Date()) return 'Подписка активна';
        if (user.usmleSubscriptionActive === true) return 'USMLE активен';
        const usmleEnd = user.usmleSubscriptionEndDate ? new Date(user.usmleSubscriptionEndDate) : null;
        if (usmleEnd && !Number.isNaN(usmleEnd.getTime()) && usmleEnd > new Date()) return 'USMLE активен';
        return 'Нет подписки';
    }

    function updateNavUserChip() {
        const actions = document.querySelector('.nav-actions');
        if (!actions) return;

        let chip = document.getElementById('navUserChip');
        const profileLink = document.getElementById('profileLink');

        if (!currentUser) {
            if (chip) chip.remove();
            if (profileLink) profileLink.classList.remove('nav-link-hidden-desktop');
            return;
        }

        const name = userDisplayName(currentUser);
        const sub = userSubscriptionChipLabel(currentUser);
        const initials = userInitials(name);

        if (!chip) {
            chip = document.createElement('a');
            chip.id = 'navUserChip';
            chip.className = 'nav-user-chip';
            chip.href = '/profile';
            const themeBtn = document.getElementById('themeToggle');
            if (themeBtn && themeBtn.parentElement === actions) {
                actions.insertBefore(chip, themeBtn);
            } else {
                actions.insertBefore(chip, actions.firstChild);
            }
        }

        chip.innerHTML = `
            <span class="nav-user-avatar" aria-hidden="true">${initials.replace(/</g, '')}</span>
            <span class="nav-user-meta">
                <strong class="nav-user-name"></strong>
                <span class="nav-user-sub"></span>
            </span>`;
        const nameEl = chip.querySelector('.nav-user-name');
        const subEl = chip.querySelector('.nav-user-sub');
        if (nameEl) nameEl.textContent = name;
        if (subEl) subEl.textContent = sub;
        chip.classList.toggle('is-active-sub', sub.includes('актив'));
        chip.classList.toggle('is-expired-sub', sub === 'Нет подписки');
        if (profileLink) profileLink.classList.add('nav-link-hidden-desktop');
    }

    // Загрузка пользователя (один запрос /auth/me на страницу; повторные вызовы ждут тот же запрос)
    let loadUserPromise = null;
    let sessionExpired = false;
    function loadUser({ force = false } = {}) {
        if (loadUserPromise && !force) return loadUserPromise;
        loadUserPromise = (async () => {
            const token = localStorage.getItem('token');
            if (token) {
                currentToken = token;
                await fetchUser();
            }
            return currentUser !== null;
        })();
        return loadUserPromise;
    }

    const FACE_PROMPT_SNOOZE_KEY = 'faceEnrollSnoozed';

    function loadFaceIdScript() {
        if (window.StudFaceId) return Promise.resolve(window.StudFaceId);
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = '/face-id.js';
            s.onload = () => (window.StudFaceId ? resolve(window.StudFaceId) : reject(new Error('Face ID недоступен')));
            s.onerror = () => reject(new Error('Не удалось загрузить Face ID'));
            document.head.appendChild(s);
        });
    }

    /** Обязательное окно для пользователей без привязанного лица. Закрыть можно, только если камера недоступна. */
    function maybePromptFaceEnroll() {
        if (!currentUser || currentUser.hasFaceId !== false || currentUser.faceEnabled === false) return;
        if (/^\/(login|register|admin|redact|payment)/.test(window.location.pathname)) return;
        if (document.getElementById('faceEnrollPrompt')) return;
        try {
            if (sessionStorage.getItem(FACE_PROMPT_SNOOZE_KEY) === '1') return;
        } catch (_) { /* ignore */ }

        const cameraSupported = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
        const root = document.createElement('div');
        root.id = 'faceEnrollPrompt';
        root.className = 'faceid-prompt';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.innerHTML = `
            <div class="faceid-prompt-card">
                <div class="faceid-prompt-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M9 9.5v1M15 9.5v1M12 9.5v3.5h-1M9.5 15.5c1.4 1 3.6 1 5 0"/></svg>
                </div>
                <h3 class="faceid-prompt-title">Зарегистрируйте лицо</h3>
                <p class="faceid-prompt-text">Вход на stud.kg теперь по лицу. Отсканируйте лицо — это займёт несколько секунд, и дальше вы будете входить без пароля.</p>
                <button type="button" class="faceid-enroll-btn faceid-prompt-btn" id="faceEnrollPromptBtn">Зарегистрировать лицо</button>
                <p class="faceid-prompt-error" id="faceEnrollPromptError"></p>
                <button type="button" class="faceid-prompt-later" id="faceEnrollPromptLater" style="display:none;">Напомнить позже</button>
            </div>`;
        document.body.appendChild(root);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        const btn = root.querySelector('#faceEnrollPromptBtn');
        const errorEl = root.querySelector('#faceEnrollPromptError');
        const laterBtn = root.querySelector('#faceEnrollPromptLater');

        function close() {
            root.remove();
            document.body.style.overflow = prevOverflow;
            maybePromptTelegramLink();
            maybePromptGoogleLink();
        }

        function allowLater(message) {
            errorEl.textContent = message;
            laterBtn.style.display = '';
        }

        laterBtn.addEventListener('click', () => {
            try { sessionStorage.setItem(FACE_PROMPT_SNOOZE_KEY, '1'); } catch (_) { /* ignore */ }
            close();
        });

        if (!cameraSupported) {
            btn.disabled = true;
            allowLater('Этот браузер не даёт доступ к камере. Откройте сайт в Chrome или Safari, чтобы зарегистрировать лицо.');
            return;
        }

        loadFaceIdScript().then((faceId) => faceId.preload()).catch(() => {});

        btn.addEventListener('click', async () => {
            btn.disabled = true;
            errorEl.textContent = '';
            try {
                const faceId = await loadFaceIdScript();
                const newToken = await faceId.enrollForAccount(currentToken);
                if (newToken) {
                    currentToken = newToken;
                    localStorage.setItem('token', newToken);
                }
                currentUser.hasFaceId = true;
                close();
                showNotification('Лицо зарегистрировано. Теперь можно входить по лицу.', 'success');
            } catch (err) {
                if (err.message === 'cancelled') return;
                allowLater(err.message || 'Не удалось зарегистрировать лицо. Попробуйте ещё раз.');
            } finally {
                btn.disabled = false;
            }
        });
    }

    /**
     * Окно «Привяжите Telegram» для всех, у кого он не привязан.
     * Скрывается навсегда после привязки или кнопки «У меня нет Telegram».
     */
    function maybePromptTelegramLink() {
        if (!currentUser || !currentUser.telegramEnabled) return;
        if (currentUser.telegramLinked || currentUser.telegramOptOut) return;
        if (/^\/(login|register|admin|redact|payment)/.test(window.location.pathname)) return;
        if (document.getElementById('faceEnrollPrompt') || document.getElementById('telegramLinkPrompt')) return;

        const root = document.createElement('div');
        root.id = 'telegramLinkPrompt';
        root.className = 'faceid-prompt';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.innerHTML = `
            <div class="faceid-prompt-card">
                <div class="faceid-prompt-icon tg-prompt-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="40" height="40" fill="currentColor"><path d="M21.94 4.3a1 1 0 0 0-1.37-1.1L2.6 10.3a1 1 0 0 0 .07 1.88l4.38 1.4 1.7 5.35a1 1 0 0 0 1.66.4l2.44-2.36 4.33 3.18a1 1 0 0 0 1.57-.6l3.2-15.25ZM9.9 14.03l-.6 3.04-1.08-3.4 9.5-6.07-7.82 6.43Z"/></svg>
                </div>
                <h3 class="faceid-prompt-title">Привяжите Telegram</h3>
                <p class="faceid-prompt-text">Чтобы входить на stud.kg по 4-значному коду от нашего бота — без пароля и камеры. Это займёт 10 секунд.</p>
                <button type="button" class="faceid-enroll-btn faceid-prompt-btn tg-prompt-btn" id="tgPromptLinkBtn">Привязать Telegram</button>
                <p class="faceid-prompt-error" id="tgPromptStatus"></p>
                <button type="button" class="faceid-prompt-later" id="tgPromptNoBtn">У меня нет Telegram</button>
            </div>`;
        document.body.appendChild(root);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        const linkBtn = root.querySelector('#tgPromptLinkBtn');
        const statusEl = root.querySelector('#tgPromptStatus');
        const noBtn = root.querySelector('#tgPromptNoBtn');
        let pollTimer = null;
        const authHeaders = () => ({ 'Authorization': `Bearer ${currentToken}`, 'Content-Type': 'application/json' });

        function close() {
            clearInterval(pollTimer);
            root.remove();
            document.body.style.overflow = prevOverflow;
            maybePromptGoogleLink();
        }

        function waitForLink() {
            clearInterval(pollTimer);
            const startedAt = Date.now();
            pollTimer = setInterval(async () => {
                if (Date.now() - startedAt > 15 * 60 * 1000) {
                    clearInterval(pollTimer);
                    return;
                }
                try {
                    const resp = await fetch(`${API_URL}/auth/telegram/status`, { headers: authHeaders() });
                    const status = resp.ok ? await resp.json() : null;
                    if (status?.linked) {
                        currentUser.telegramLinked = true;
                        close();
                        showNotification('Telegram привязан. Теперь можно входить по коду из бота.', 'success');
                    }
                } catch (_) { /* повторим */ }
            }, 3000);
        }

        linkBtn.addEventListener('click', async () => {
            // Вкладку открываем сразу по клику — иначе Safari заблокирует её как всплывающее окно
            const tab = window.open('', '_blank');
            linkBtn.disabled = true;
            try {
                const resp = await fetch(`${API_URL}/auth/telegram/link`, {
                    method: 'POST',
                    headers: authHeaders(),
                    body: JSON.stringify({ returnPath: window.location.pathname + window.location.search })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || 'Не удалось получить ссылку на бота');
                if (tab) tab.location.href = data.url;
                else window.location.href = data.url;
                statusEl.style.color = 'var(--text-secondary, #475569)';
                statusEl.textContent = 'Нажмите «Старт» в боте — окно закроется само.';
                linkBtn.textContent = 'Открыть бота ещё раз';
                waitForLink();
            } catch (err) {
                if (tab) tab.close();
                statusEl.style.color = '';
                statusEl.textContent = err.message;
            } finally {
                linkBtn.disabled = false;
            }
        });

        noBtn.addEventListener('click', async () => {
            noBtn.disabled = true;
            try {
                await fetch(`${API_URL}/auth/telegram/opt-out`, { method: 'POST', headers: authHeaders() });
                currentUser.telegramOptOut = true;
            } catch (_) { /* не критично — просто покажется ещё раз */ }
            close();
        });
    }

    const GOOGLE_PROMPT_DISMISS_KEY = 'googleLinkPromptDismissed';

    function loadGoogleGisScript() {
        return new Promise((resolve, reject) => {
            if (window.google?.accounts?.id) return resolve();
            const existing = document.querySelector('script[data-google-gis="1"]');
            if (existing) {
                existing.addEventListener('load', () => resolve());
                existing.addEventListener('error', () => reject(new Error('Google GIS')));
                return;
            }
            const s = document.createElement('script');
            s.src = 'https://accounts.google.com/gsi/client';
            s.async = true;
            s.dataset.googleGis = '1';
            s.onload = () => resolve();
            s.onerror = () => reject(new Error('Не удалось загрузить Google Sign-In'));
            document.head.appendChild(s);
        });
    }

    /**
     * Полноэкранное напоминание «Привяжите Google» для старых аккаунтов (2 дня, каждый вход).
     * Выбираете Google-аккаунт — он сразу привязывается, email в кабинете обновляется.
     */
    function maybePromptGoogleLink() {
        if (!currentUser || !currentUser.googleLinkPrompt || currentUser.googleLinked) return;
        if (!currentUser.googleClientId) return;
        if (/^\/(login|register|admin|redact|payment)/.test(window.location.pathname)) return;
        if (
            document.getElementById('faceEnrollPrompt')
            || document.getElementById('telegramLinkPrompt')
            || document.getElementById('googleLinkPrompt')
        ) return;
        try {
            if (sessionStorage.getItem(GOOGLE_PROMPT_DISMISS_KEY) === '1') return;
        } catch (_) { /* ignore */ }

        const root = document.createElement('div');
        root.id = 'googleLinkPrompt';
        root.className = 'faceid-prompt';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.innerHTML = `
            <div class="faceid-prompt-card">
                <div class="faceid-prompt-icon google-prompt-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="40" height="40">
                        <path fill="#EA4335" d="M12 10.2v3.6h5.1c-.2 1.2-.9 2.3-1.9 3l3.1 2.4c1.8-1.7 2.9-4.1 2.9-7 0-.7-.1-1.3-.2-1.9H12z"/>
                        <path fill="#34A853" d="M5.3 14.3 4.4 15l-2.5 2C3.5 20.5 7.5 23 12 23c2.7 0 5-.9 6.7-2.4l-3.1-2.4c-.9.6-2.1 1-3.6 1-2.8 0-5.1-1.9-6-4.4z"/>
                        <path fill="#4A90E2" d="M3 7.1C2.4 8.3 2 9.6 2 11s.4 2.7 1 3.9l3.3-2.6c-.2-.6-.3-1.2-.3-1.9s.1-1.3.3-1.9L3 7.1z"/>
                        <path fill="#FBBC05" d="M12 4.8c1.5 0 2.8.5 3.8 1.5l2.8-2.8C16.9 1.8 14.7 1 12 1 7.5 1 3.5 3.5 1.9 7.1l3.3 2.6C6.9 7.2 9.2 4.8 12 4.8z"/>
                    </svg>
                </div>
                <h3 class="faceid-prompt-title">Привяжите Google-аккаунт</h3>
                <p class="faceid-prompt-text">Выберите Google-аккаунт — он сразу привяжется, а email в личном кабинете обновится на эту почту.</p>
                <button type="button" class="faceid-enroll-btn faceid-prompt-btn google-prompt-btn" id="googlePromptLinkBtn">Выбрать аккаунт Google</button>
                <div id="googlePromptFallback" hidden style="margin:0.75rem 0;display:flex;justify-content:center;"></div>
                <p class="faceid-prompt-error" id="googlePromptStatus"></p>
                <button type="button" class="faceid-prompt-later" id="googlePromptLaterBtn">Закрыть</button>
            </div>`;
        document.body.appendChild(root);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        const linkBtn = root.querySelector('#googlePromptLinkBtn');
        const statusEl = root.querySelector('#googlePromptStatus');
        const laterBtn = root.querySelector('#googlePromptLaterBtn');
        const fallback = root.querySelector('#googlePromptFallback');
        const authHeaders = () => ({
            'Authorization': `Bearer ${currentToken}`,
            'Content-Type': 'application/json'
        });

        function close() {
            root.remove();
            document.body.style.overflow = prevOverflow;
        }

        laterBtn.addEventListener('click', () => {
            try { sessionStorage.setItem(GOOGLE_PROMPT_DISMISS_KEY, '1'); } catch (_) { /* ignore */ }
            close();
        });

        async function linkWithCredential(credential) {
            statusEl.style.color = '';
            statusEl.textContent = '';
            const resp = await fetch(`${API_URL}/auth/google/link`, {
                method: 'POST',
                headers: authHeaders(),
                body: JSON.stringify({ credential })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data.error || 'Не удалось привязать Google');
            currentUser.googleLinked = true;
            currentUser.googleLinkPrompt = false;
            if (data.email) currentUser.email = data.email;
            close();
            showNotification(
                data.email
                    ? `Google привязан. Email в кабинете: ${data.email}`
                    : 'Google привязан.',
                'success'
            );
        }

        function showOfficialButton() {
            if (!fallback) return;
            if (fallback.dataset.rendered !== '1') {
                fallback.hidden = false;
                fallback.style.display = 'flex';
                window.google.accounts.id.renderButton(fallback, {
                    theme: 'outline',
                    size: 'large',
                    width: Math.min(320, root.querySelector('.faceid-prompt-card')?.clientWidth || 280),
                    text: 'continue_with',
                    locale: 'ru',
                    shape: 'rectangular'
                });
                fallback.dataset.rendered = '1';
            } else {
                fallback.hidden = false;
                fallback.style.display = 'flex';
            }
        }

        linkBtn.addEventListener('click', async () => {
            linkBtn.disabled = true;
            statusEl.textContent = '';
            try {
                await loadGoogleGisScript();
                window.google.accounts.id.initialize({
                    client_id: currentUser.googleClientId,
                    callback: async (response) => {
                        try {
                            await linkWithCredential(response.credential);
                        } catch (err) {
                            statusEl.textContent = err.message || 'Ошибка привязки';
                        }
                    },
                    ux_mode: 'popup',
                    auto_select: false,
                    cancel_on_tap_outside: true
                });
                window.google.accounts.id.prompt((notification) => {
                    if (
                        notification.isNotDisplayed()
                        || notification.isSkippedMoment()
                        || notification.isDismissedMoment()
                    ) {
                        showOfficialButton();
                        statusEl.style.color = 'var(--text-secondary, #475569)';
                        statusEl.textContent = 'Нажмите кнопку Google ниже и выберите аккаунт.';
                    }
                });
            } catch (err) {
                statusEl.textContent = err.message || 'Google Sign-In недоступен';
            } finally {
                linkBtn.disabled = false;
            }
        });
    }

    async function fetchUser() {
        try {
            const response = await fetch(`${API_URL}/auth/me`, {
                headers: {
                    'Authorization': `Bearer ${currentToken}`
                }
            });
            if (response.ok) {
                const data = await response.json();
                currentUser = data.user;
                if (data.token) {
                    currentToken = data.token;
                    localStorage.setItem('token', data.token);
                }
                refreshAccountSecurityAlerts();
                updateUI();
                maybePromptFaceEnroll();
                maybePromptTelegramLink();
                maybePromptGoogleLink();
                console.log('Пользователь загружен:', currentUser);
                return true; // Успешная загрузка
            } else {
                pendingDeviceAlerts = [];
                pendingBroadcastAlerts = [];
                // Токен невалидный
                if (response.status === 401) {
                    sessionExpired = true;
                    currentUser = null;
                    currentToken = null;
                    localStorage.removeItem('token');
                    showNotification('Сессия истекла. Войдите снова — по лицу или по паролю.', 'error');
                }
                updateUI();
                return false;
            }
        } catch (error) {
            console.error('Ошибка загрузки пользователя:', error);
            currentUser = null;
            pendingDeviceAlerts = [];
            pendingBroadcastAlerts = [];
            updateUI();
            return false;
        }
    }

    function updateUI() {
        const loginBtn = document.getElementById('loginBtn');
        const registerBtn = document.getElementById('registerBtn');
        const logoutBtn = document.getElementById('logoutBtn');
        const profileLink = document.getElementById('profileLink');
        const favoritesLink = document.getElementById('favoritesLink');
        const subscriptionsLink = document.getElementById('subscriptionsLink');

        if (currentUser) {
            if (loginBtn) loginBtn.style.display = 'none';
            if (registerBtn) registerBtn.style.display = 'none';
            if (logoutBtn) logoutBtn.style.display = 'block';
            if (profileLink) profileLink.style.display = 'block';
            if (favoritesLink) favoritesLink.style.display = 'block';
            if (subscriptionsLink) subscriptionsLink.style.display = 'block';
        } else {
            if (loginBtn) loginBtn.style.display = 'block';
            if (registerBtn) registerBtn.style.display = 'block';
            if (logoutBtn) logoutBtn.style.display = 'none';
            if (profileLink) profileLink.style.display = 'none';
            if (favoritesLink) favoritesLink.style.display = 'none';
            if (subscriptionsLink) subscriptionsLink.style.display = 'none';
        }

        updateNavUserChip();
        ensureUserChatVisibility();
        ensureSubscriptionAlertVisibility();
        ensureUniversitySetupPrompt();
        ensureDirectionSetupPrompt();
        setupMobileBottomNav();
        renderHomeStudentHub();
    }

    function setupMobileBottomNav() {
        document.getElementById('mobileBottomNav')?.remove();
        document.body.classList.remove('has-bottom-nav');
    }

    function rememberLastStudy(payload) {
        try {
            localStorage.setItem('lastStudy', JSON.stringify({ ...payload, at: Date.now() }));
        } catch (_) { /* ignore */ }
    }

    function readLastStudy() {
        try {
            const raw = localStorage.getItem('lastStudy');
            return raw ? JSON.parse(raw) : null;
        } catch (_) {
            return null;
        }
    }

    function renderHomeStudentHub() {
        const hub = document.getElementById('homeStudentHub');
        if (!hub) return;
        if (!currentUser) {
            hub.hidden = true;
            document.body.classList.remove('home-logged-in');
            return;
        }
        document.body.classList.add('home-logged-in');
        hub.hidden = false;
        const last = readLastStudy();
        const continueCard = document.getElementById('homeHubContinue');
        if (continueCard) {
            if (last?.href && last?.title) {
                continueCard.href = last.href;
                continueCard.querySelector('strong').textContent = 'Продолжить';
                continueCard.querySelector('span').textContent = last.title;
            } else {
                continueCard.href = '/tests';
                continueCard.querySelector('strong').textContent = 'Начать учёбу';
                continueCard.querySelector('span').textContent = 'Откройте тесты своего курса';
            }
        }
        const heroSub = document.querySelector('.hero-subtitle');
        if (heroSub) {
            const name = (currentUser.username || '').trim();
            heroSub.textContent = name ? `С возвращением, ${name}` : 'С возвращением';
        }
    }

    function ensureUserChatVisibility() {
        const dock = document.getElementById('userChatFabDock');
        const chatButton = document.getElementById('userChatToggle');
        const onExamPage = document.body?.classList.contains('test-exam-page')
            || window.location.pathname === '/test'
            || window.location.pathname === '/test-review';

        if (onExamPage) {
            if (dock) dock.style.display = 'none';
            if (chatButton) chatButton.style.display = 'none';
            const chatStack = document.getElementById('userChatStack');
            if (chatStack) chatStack.style.display = 'none';
            stopChatPolling();
            isChatOpen = false;
            return;
        }

        if (dock) dock.style.display = currentUser ? 'flex' : 'none';
        if (chatButton) chatButton.style.display = currentUser ? 'flex' : 'none';

        if (!currentUser) {
            const chatStack = document.getElementById('userChatStack');
            if (chatStack) chatStack.style.display = 'none';
            stopChatPolling();
            isChatOpen = false;
        } else {
            startChatPolling();
            updateChatUnreadBadge();
        }
    }

    function buildSubscriptionAlerts() {
        if (!currentUser) return [];
        const alerts = [];
        const pushSubAlert = (endDateRaw, kind, titlePrefix, link) => {
            if (!endDateRaw) return;
            const endDate = parseCalendarDate(endDateRaw);
            if (!endDate) return;
            const daysLeft = calendarDaysLeft(endDateRaw);
            if (daysLeft == null) return;
            if (daysLeft < 0) {
                alerts.push({
                    level: 'danger',
                    kind,
                    key: `${kind}-expired`,
                    title: `${titlePrefix} закончилась`,
                    text: `Ваша ${titlePrefix.toLowerCase()} уже истекла. Продлите подписку, чтобы сохранить доступ.`,
                    link,
                    linkLabel: 'К подпискам'
                });
            } else if (daysLeft === 0) {
                alerts.push({
                    level: 'warning',
                    kind,
                    key: `${kind}-today`,
                    title: `${titlePrefix} заканчивается сегодня`,
                    text: 'Сегодня последний день действия подписки. Рекомендуем продлить ее заранее.',
                    link,
                    linkLabel: 'Продлить'
                });
            } else if (daysLeft <= 7) {
                alerts.push({
                    level: 'warning',
                    kind,
                    key: `${kind}-soon-${daysLeft}`,
                    title: `${titlePrefix} скоро закончится`,
                    text: `До окончания подписки осталось ${daysLeft} дн. Продлите ее, чтобы не потерять доступ.`,
                    link,
                    linkLabel: 'Продлить'
                });
            }
        };
        pushSubAlert(currentUser.subscriptionEndDate, 'subscription', 'Подписка', '/subscriptions');
        pushSubAlert(currentUser.usmleSubscriptionEndDate, 'usmle', 'Подписка USMLE', '/subscriptions?program=usmle');
        return alerts;
    }

    function buildScheduleSetupAlert() {
        // Группа/направление — через buildDirectionSetupAlert (модалка + колокольчик)
        return [];
    }

    function userNeedsUniversity() {
        if (!currentUser) return false;
        if (currentUser.isAdminAccount === true || currentUser.isUgc === true) return false;
        const uniId = currentUser.universityId || currentUser.University?.id;
        return !(uniId && Number(uniId) > 0);
    }

    function userNeedsDirection() {
        if (!currentUser) return false;
        if (currentUser.isAdminAccount === true || currentUser.isUgc === true) return false;
        if (userNeedsUniversity()) return false;

        const hasFaculty = !!(currentUser.facultyId && Number(currentUser.facultyId) > 0);
        const hasCourse = !!(currentUser.course && Number(currentUser.course) > 0);
        if (!hasFaculty || !hasCourse) return true;

        const shortName = currentUser.University?.shortName || '';
        if (shortName === 'КГМА') {
            return !(currentUser.kgmaGroupId || currentUser.groupName);
        }
        return false;
    }

    function buildUniversitySetupAlert() {
        if (!userNeedsUniversity()) return [];
        return [{
            level: 'danger',
            kind: 'university-setup',
            key: 'university-setup',
            title: 'Выберите университет',
            text: 'Без университета недоступны тесты и тарифы вашего вуза. Укажите университет в профиле.',
            link: '/profile#university',
            linkLabel: 'Выбрать университет'
        }];
    }

    function buildDirectionSetupAlert() {
        if (!userNeedsDirection()) return [];
        const shortName = currentUser.University?.shortName || '';
        const isKgma = shortName === 'КГМА';
        return [{
            level: 'danger',
            kind: 'direction-setup',
            key: 'direction-setup',
            title: 'Выберите направление',
            text: isKgma
                ? 'Укажите факультет, курс и группу в профиле — так откроются предметы и напоминания о парах.'
                : 'Укажите факультет и курс в профиле, чтобы видеть нужные предметы.',
            link: '/profile#direction',
            linkLabel: 'Выбрать направление'
        }];
    }

    function ensureUniversitySetupPrompt() {
        if (!userNeedsUniversity()) return;
        const path = String(window.location.pathname || '');
        if (
            path.includes('/login')
            || path.includes('/register')
            || path.includes('/admin')
            || path.includes('/payment')
        ) {
            return;
        }

        // На профиле только подсвечиваем форму выбора (один раз за сессию)
        if (path.includes('/profile')) {
            let focused = false;
            try {
                focused = sessionStorage.getItem('uniSetupFocused') === '1';
            } catch (_) {}
            if (!focused || String(window.location.hash || '') === '#university') {
                focusUniversitySelector({ scroll: true, notify: !focused });
                try {
                    sessionStorage.setItem('uniSetupFocused', '1');
                } catch (_) {}
            }
            return;
        }

        let already = false;
        try {
            already = sessionStorage.getItem('uniSetupPrompted') === '1';
        } catch (_) {}

        showUniversityRequiredModal({
            autoRedirect: !already
        });
        try {
            sessionStorage.setItem('uniSetupPrompted', '1');
        } catch (_) {}
    }

    function ensureDirectionSetupPrompt() {
        if (!userNeedsDirection()) {
            closeDirectionRequiredModal();
            return;
        }
        const path = String(window.location.pathname || '');
        if (
            path.includes('/login')
            || path.includes('/register')
            || path.includes('/admin')
            || path.includes('/payment')
        ) {
            return;
        }

        if (path.includes('/profile')) {
            let focused = false;
            try {
                focused = sessionStorage.getItem('dirSetupFocused') === '1';
            } catch (_) {}
            if (!focused || String(window.location.hash || '') === '#direction') {
                focusDirectionSelector({ scroll: true, notify: !focused });
                try {
                    sessionStorage.setItem('dirSetupFocused', '1');
                } catch (_) {}
            }
            return;
        }

        let already = false;
        try {
            already = sessionStorage.getItem('dirSetupPrompted') === '1';
        } catch (_) {}

        showDirectionRequiredModal({
            autoRedirect: !already
        });
        try {
            sessionStorage.setItem('dirSetupPrompted', '1');
        } catch (_) {}
    }

    function focusUniversitySelector(options = {}) {
        const form = document.getElementById('changeUniversityForm');
        const select = document.getElementById('profileUniversityId');
        if (!form && !select) return;
        if (options.scroll !== false && form) {
            form.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        if (form) {
            form.classList.add('university-setup-highlight');
            setTimeout(() => form.classList.remove('university-setup-highlight'), 4500);
        }
        if (select) {
            try { select.focus({ preventScroll: true }); } catch (_) { select.focus(); }
        }
        if (options.notify !== false && typeof showNotification === 'function') {
            showNotification('Выберите университет и нажмите «Сохранить университет»', 'warning');
        }
    }

    function focusDirectionSelector(options = {}) {
        const card = document.getElementById('direction');
        const form = document.getElementById('directionForm');
        const facultySelect = document.getElementById('profileFacultyId');
        const groupSelect = document.getElementById('profileGroupId');
        if (!card && !form) return;
        if (options.scroll !== false && (card || form)) {
            (card || form).scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        if (card) {
            card.classList.add('direction-setup-highlight');
            setTimeout(() => card.classList.remove('direction-setup-highlight'), 4500);
        }
        const focusEl = (groupSelect && groupSelect.offsetParent !== null) ? groupSelect : facultySelect;
        if (focusEl) {
            try { focusEl.focus({ preventScroll: true }); } catch (_) { focusEl.focus(); }
        }
        if (options.notify !== false && typeof showNotification === 'function') {
            const shortName = currentUser?.University?.shortName || '';
            showNotification(
                shortName === 'КГМА'
                    ? 'Выберите факультет, курс и группу, затем нажмите «Сохранить направление»'
                    : 'Выберите факультет и курс, затем нажмите «Сохранить направление»',
                'warning'
            );
        }
    }

    function showUniversityRequiredModal(options = {}) {
        let modal = document.getElementById('universityRequiredModal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'universityRequiredModal';
            modal.className = 'modal university-required-modal';
            modal.innerHTML = `
                <div class="modal-content university-required-modal-content" role="dialog" aria-modal="true" aria-labelledby="universityRequiredTitle">
                    <h2 id="universityRequiredTitle">Выберите университет</h2>
                    <p>Чтобы открыть тесты и подписку вашего вуза, сначала укажите университет в профиле.</p>
                    <div class="university-required-actions">
                        <a href="/profile#university" class="btn btn-primary" id="universityRequiredGoBtn">Выбрать университет</a>
                    </div>
                </div>
            `;
            document.body.appendChild(modal);
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    e.stopPropagation();
                }
            });
        }
        modal.style.display = 'flex';
        if (options.autoRedirect) {
            setTimeout(() => {
                if (userNeedsUniversity() && !String(window.location.pathname || '').includes('/profile')) {
                    window.location.href = '/profile#university';
                }
            }, 1400);
        }
    }

    function closeUniversityRequiredModal() {
        const modal = document.getElementById('universityRequiredModal');
        if (modal) modal.style.display = 'none';
    }

    function showDirectionRequiredModal(options = {}) {
        let modal = document.getElementById('directionRequiredModal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'directionRequiredModal';
            modal.className = 'modal university-required-modal direction-required-modal';
            modal.innerHTML = `
                <div class="modal-content university-required-modal-content" role="dialog" aria-modal="true" aria-labelledby="directionRequiredTitle">
                    <h2 id="directionRequiredTitle">Выберите направление</h2>
                    <p>Укажите факультет, курс и группу в профиле — без этого не настроятся предметы и напоминания о парах.</p>
                    <div class="university-required-actions">
                        <a href="/profile#direction" class="btn btn-primary" id="directionRequiredGoBtn">Выбрать направление</a>
                    </div>
                </div>
            `;
            document.body.appendChild(modal);
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    e.stopPropagation();
                }
            });
        }
        const shortName = currentUser?.University?.shortName || '';
        const textEl = modal.querySelector('p');
        if (textEl) {
            textEl.textContent = shortName === 'КГМА'
                ? 'Укажите факультет, курс и группу в профиле — без этого не настроятся предметы и напоминания о парах.'
                : 'Укажите факультет и курс в профиле, чтобы видеть нужные предметы.';
        }
        modal.style.display = 'flex';
        if (options.autoRedirect) {
            setTimeout(() => {
                if (userNeedsDirection() && !String(window.location.pathname || '').includes('/profile')) {
                    window.location.href = '/profile#direction';
                }
            }, 1400);
        }
    }

    function closeDirectionRequiredModal() {
        const modal = document.getElementById('directionRequiredModal');
        if (modal) modal.style.display = 'none';
    }

    function getLocalAlertSeenKey(key) {
        return `alertSeen:${key}`;
    }

    function isLocalAlertSeen(key) {
        try {
            return localStorage.getItem(getLocalAlertSeenKey(key)) === '1';
        } catch {
            return false;
        }
    }

    function markLocalAlertSeen(key) {
        try {
            localStorage.setItem(getLocalAlertSeenKey(key), '1');
        } catch (_) {}
    }

    function shortenUserAgent(ua) {
        const s = String(ua || 'неизвестно').trim();
        if (s.length <= 80) return s;
        return `${s.slice(0, 77)}…`;
    }

    async function refreshAccountSecurityAlerts() {
        if (!currentToken || !currentUser) {
            pendingDeviceAlerts = [];
            pendingBroadcastAlerts = [];
            ensureSubscriptionAlertVisibility();
            return;
        }
        try {
            const [deviceRes, broadcastRes] = await Promise.all([
                fetch(`${API_URL}/auth/account-alerts/device`, {
                    headers: { Authorization: `Bearer ${currentToken}` }
                }),
                fetch(`${API_URL}/auth/account-alerts/broadcast`, {
                    headers: { Authorization: `Bearer ${currentToken}` }
                })
            ]);
            if (deviceRes.ok) {
                const data = await deviceRes.json();
                pendingDeviceAlerts = Array.isArray(data.deviceAlerts) ? data.deviceAlerts : [];
            } else {
                pendingDeviceAlerts = [];
            }
            if (broadcastRes.ok) {
                const data = await broadcastRes.json();
                pendingBroadcastAlerts = Array.isArray(data.broadcastAlerts) ? data.broadcastAlerts : [];
            } else {
                pendingBroadcastAlerts = [];
            }
        } catch {
            pendingDeviceAlerts = [];
            pendingBroadcastAlerts = [];
        }
        ensureSubscriptionAlertVisibility();
    }

    async function markAllAccountAlertsRead() {
        if (!currentToken) return;
        try {
            await fetch(`${API_URL}/auth/account-alerts/read-all`, {
                method: 'PUT',
                headers: { Authorization: `Bearer ${currentToken}` }
            });
            pendingBroadcastAlerts = (pendingBroadcastAlerts || []).map((a) => ({ ...a, isRead: true }));
            pendingDeviceAlerts = (pendingDeviceAlerts || []).map((a) => ({ ...a, isRead: true }));
            [...buildSubscriptionAlerts(), ...buildScheduleSetupAlert(), ...buildUniversitySetupAlert(), ...buildDirectionSetupAlert()].forEach((a) => {
                if (a.key) markLocalAlertSeen(a.key);
            });
        } catch (e) {
            console.error('markAllAccountAlertsRead', e);
        }
    }

    async function dismissBroadcastAlert(alertId) {
        if (!currentToken) return;
        try {
            const response = await fetch(`${API_URL}/auth/account-alerts/broadcast/${encodeURIComponent(alertId)}/dismiss`, {
                method: 'PUT',
                headers: { Authorization: `Bearer ${currentToken}` }
            });
            if (!response.ok) return;
            await refreshAccountSecurityAlerts();
        } catch (e) {
            console.error('dismissBroadcastAlert', e);
        }
    }

    async function dismissDeviceAlert(alertId) {
        if (!currentToken) return;
        try {
            const response = await fetch(`${API_URL}/auth/account-alerts/device/${encodeURIComponent(alertId)}/dismiss`, {
                method: 'PUT',
                headers: { Authorization: `Bearer ${currentToken}` }
            });
            if (!response.ok) return;
            await refreshAccountSecurityAlerts();
        } catch (e) {
            console.error('dismissDeviceAlert', e);
        }
    }

    function closeSubscriptionAlertPanel() {
        const panel = document.getElementById('subscriptionAlertPanel');
        if (panel) {
            panel.style.display = 'none';
            panel.setAttribute('aria-hidden', 'true');
        }
        isSubscriptionAlertsOpen = false;
    }

    function positionSubscriptionAlertPanel() {
        const panel = document.getElementById('subscriptionAlertPanel');
        const dock = document.getElementById('userChatFabDock');
        if (!panel || !dock) return;

        const dockRect = dock.getBoundingClientRect();
        const gap = 12;
        const bottomOffset = Math.max(gap, Math.round(window.innerHeight - dockRect.top + gap));

        panel.style.top = 'auto';
        panel.style.left = 'auto';
        panel.style.right = `${Math.max(12, Math.round(window.innerWidth - dockRect.right))}px`;
        panel.style.bottom = `${bottomOffset}px`;
    }

    async function openSubscriptionAlertPanel() {
        const panel = document.getElementById('subscriptionAlertPanel');
        if (!panel) return;

        if (isChatOpen) {
            isChatOpen = false;
            const chatStack = document.getElementById('userChatStack');
            if (chatStack) chatStack.style.display = 'none';
        }

        positionSubscriptionAlertPanel();
        panel.style.display = 'flex';
        panel.setAttribute('aria-hidden', 'false');
        isSubscriptionAlertsOpen = true;

        await markAllAccountAlertsRead();
        ensureSubscriptionAlertVisibility();
    }

    function countUnreadAlerts(subAlerts, scheduleAlerts, universityAlerts, directionAlerts, deviceAlerts, broadcastAlerts) {
        const localUnread = [
            ...subAlerts,
            ...scheduleAlerts,
            ...(universityAlerts || []),
            ...(directionAlerts || [])
        ].filter((a) => !isLocalAlertSeen(a.key)).length;
        const deviceUnread = (deviceAlerts || []).filter((a) => a.isRead !== true).length;
        const broadcastUnread = (broadcastAlerts || []).filter((a) => a.isRead !== true).length;
        return localUnread + deviceUnread + broadcastUnread;
    }

    function ensureSubscriptionAlertVisibility() {
        let bellButton = document.getElementById('subscriptionAlertToggle');
        let alertPanel = document.getElementById('subscriptionAlertPanel');
        const fabDock = document.getElementById('userChatFabDock');
        const subAlerts = buildSubscriptionAlerts();
        const scheduleAlerts = buildScheduleSetupAlert();
        const universityAlerts = buildUniversitySetupAlert();
        const directionAlerts = buildDirectionSetupAlert();
        const deviceAlerts = pendingDeviceAlerts || [];
        const broadcastAlerts = pendingBroadcastAlerts || [];
        const totalCount = subAlerts.length + scheduleAlerts.length + universityAlerts.length
            + directionAlerts.length + deviceAlerts.length + broadcastAlerts.length;
        const unreadCount = countUnreadAlerts(
            subAlerts,
            scheduleAlerts,
            universityAlerts,
            directionAlerts,
            deviceAlerts,
            broadcastAlerts
        );

        if (!fabDock) return;

        const bellSvg = `<span class="user-chat-toggle-icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg></span>`;

        if (!bellButton) {
            bellButton = document.createElement('button');
            bellButton.id = 'subscriptionAlertToggle';
            bellButton.className = 'user-chat-toggle subscription-alert-toggle';
            bellButton.type = 'button';
            bellButton.setAttribute('aria-label', 'Уведомления');
            bellButton.setAttribute('title', 'Уведомления');
            bellButton.innerHTML = `${bellSvg}<span id="subscriptionAlertBadge" class="user-chat-badge" style="display:none;">0</span>`;
            fabDock.insertBefore(bellButton, fabDock.firstChild);

            alertPanel = document.createElement('div');
            alertPanel.id = 'subscriptionAlertPanel';
            alertPanel.className = 'subscription-alert-panel';
            alertPanel.style.display = 'none';
            alertPanel.setAttribute('role', 'dialog');
            alertPanel.setAttribute('aria-label', 'Уведомления');
            alertPanel.setAttribute('aria-hidden', 'true');
            alertPanel.innerHTML = `
                <div class="subscription-alert-panel-head">
                    <span>Уведомления</span>
                    <button type="button" class="subscription-alert-panel-close" aria-label="Закрыть">✕</button>
                </div>
                <div id="subscriptionAlertList" class="subscription-alert-panel-list"></div>
            `;
            document.body.appendChild(alertPanel);

            const closePanelBtn = alertPanel.querySelector('.subscription-alert-panel-close');
            if (closePanelBtn) {
                closePanelBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    closeSubscriptionAlertPanel();
                });
            }

            bellButton.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();
                await refreshAccountSecurityAlerts();
                if (isSubscriptionAlertsOpen) {
                    closeSubscriptionAlertPanel();
                } else {
                    await openSubscriptionAlertPanel();
                }
            });

            if (!document.subscriptionAlertsOutsideHandler) {
                document.subscriptionAlertsOutsideHandler = (e) => {
                    const panel = document.getElementById('subscriptionAlertPanel');
                    const btn = document.getElementById('subscriptionAlertToggle');
                    const dock = document.getElementById('userChatFabDock');
                    if (!panel || !btn) return;
                    if (panel.contains(e.target) || btn.contains(e.target) || dock?.contains(e.target)) {
                        return;
                    }
                    closeSubscriptionAlertPanel();
                };
                document.addEventListener('click', document.subscriptionAlertsOutsideHandler);
            }

            if (!document.subscriptionAlertsResizeHandler) {
                document.subscriptionAlertsResizeHandler = () => {
                    if (isSubscriptionAlertsOpen) positionSubscriptionAlertPanel();
                };
                window.addEventListener('resize', document.subscriptionAlertsResizeHandler);
            }

            if (!document.subscriptionAlertsEscapeHandler) {
                document.subscriptionAlertsEscapeHandler = (e) => {
                    if (e.key === 'Escape' && isSubscriptionAlertsOpen) {
                        closeSubscriptionAlertPanel();
                    }
                };
                document.addEventListener('keydown', document.subscriptionAlertsEscapeHandler);
            }
        }

        const badge = document.getElementById('subscriptionAlertBadge');
        const list = document.getElementById('subscriptionAlertList');
        alertPanel = document.getElementById('subscriptionAlertPanel');

        if (!currentUser || totalCount === 0) {
            bellButton.style.display = 'none';
            bellButton.classList.remove('has-unread');
            closeSubscriptionAlertPanel();
            return;
        }

        bellButton.style.display = 'flex';
        bellButton.classList.toggle('has-unread', unreadCount > 0);
        if (badge) {
            if (unreadCount > 0) {
                badge.textContent = String(unreadCount);
                badge.style.display = 'flex';
            } else {
                badge.style.display = 'none';
            }
        }
        if (list) {
            const renderLocal = (alerts) => alerts.map((alert) => {
                const unreadClass = isLocalAlertSeen(alert.key) ? ' is-read' : ' is-unread';
                const link = alert.link
                    ? `<a href="${escapeHtmlStr(alert.link)}" class="btn btn-primary btn-sm subscription-alert-link">${escapeHtmlStr(alert.linkLabel || 'Открыть')}</a>`
                    : '';
                return `
                <div class="subscription-alert-item ${alert.level}${unreadClass}">
                    <h4>${escapeHtmlStr(alert.title)}</h4>
                    <p>${escapeHtmlStr(alert.text)}</p>
                    ${link}
                </div>`;
            }).join('');

            const subHtml = renderLocal(subAlerts);
            const scheduleHtml = renderLocal(scheduleAlerts);
            const universityHtml = renderLocal(universityAlerts);
            const directionHtml = renderLocal(directionAlerts);
            const devHtml = deviceAlerts.map((a) => {
                const when = a.createdAt ? new Date(a.createdAt).toLocaleString('ru-RU') : '';
                const ip = a.ipAddress || '—';
                const unreadClass = a.isRead === true ? ' is-read' : ' is-unread';
                return `
                <div class="subscription-alert-item info device-login-alert${unreadClass}" data-device-alert-id="${a.id}">
                    <h4>Вход с нового устройства</h4>
                    <p class="device-login-meta">${when} · IP: ${escapeHtmlStr(ip)}</p>
                    <p class="device-login-ua">${escapeHtmlStr(shortenUserAgent(a.userAgent))}</p>
                    <p class="device-login-hint">Если это были не вы, смените пароль в профиле.</p>
                    <button type="button" class="btn btn-secondary btn-sm device-login-dismiss" data-dismiss-id="${a.id}">Скрыть</button>
                </div>`;
            }).join('');
            const broadcastHtml = broadcastAlerts.map((a) => {
                const when = a.createdAt ? new Date(a.createdAt).toLocaleString('ru-RU') : '';
                const title = escapeHtmlStr(a.title || 'Сообщение от администрации');
                const text = escapeHtmlStr(a.message || '').replace(/\n/g, '<br>');
                const unreadClass = a.isRead === true ? ' is-read' : ' is-unread';
                return `
                <div class="subscription-alert-item info admin-broadcast-alert${unreadClass}" data-broadcast-alert-id="${a.id}">
                    <h4>${title}</h4>
                    ${when ? `<p class="device-login-meta">${when}</p>` : ''}
                    <p class="admin-broadcast-text">${text}</p>
                    <button type="button" class="btn btn-secondary btn-sm broadcast-alert-dismiss" data-dismiss-id="${a.id}">Скрыть</button>
                </div>`;
            }).join('');
            list.innerHTML = universityHtml + directionHtml + scheduleHtml + broadcastHtml + subHtml + devHtml;
            list.querySelectorAll('.broadcast-alert-dismiss').forEach((btn) => {
                btn.addEventListener('click', async (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const id = btn.getAttribute('data-dismiss-id');
                    if (!id) return;
                    await dismissBroadcastAlert(id);
                });
            });
            list.querySelectorAll('.device-login-dismiss').forEach((btn) => {
                btn.addEventListener('click', async (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const id = btn.getAttribute('data-dismiss-id');
                    if (!id) return;
                    await dismissDeviceAlert(id);
                });
            });
        }
    }

    // Навигация
    function showPage(pageId) {
        document.querySelectorAll('.page').forEach(page => {
            page.classList.remove('active');
        });
        const targetPage = document.getElementById(pageId);
        if (targetPage) {
            targetPage.classList.add('active');
        }
    }

    // Показать страницу по ID (для внутреннего использования)
    function showPageById(pageId) {
        showPage(pageId);
    }

    // Клиентский роутинг - для внутренней навигации без перезагрузки
    function navigateTo(path) {
        // Обновляем URL
        window.history.pushState({ path }, '', path);
        // Обрабатываем маршрут для загрузки данных
        handleRoute(path);
    }

    function handleRoute(path) {
        // Убираем начальный слэш и разбиваем путь
        const route = path.replace(/^\//, '').split('?')[0];
        const params = new URLSearchParams(path.split('?')[1] || '');

        // Обрабатываем маршруты для загрузки данных
        switch (route) {
            case '':
            case 'index.html':
                // Главная страница
                break;
            case 'tests':
                // Загружаем предметы, если мы на странице tests.html
                if (document.getElementById('subjectsList') && !window.__testsHubActive) {
                    loadSubjects();
                }
                break;
            case 'subject-tests':
                const subjectId = params.get('id');
                const subjectName = params.get('name');
                const subjectDesc = params.get('desc');
                if (subjectId && document.getElementById('testsList')) {
                    loadSubjectTests(subjectId, subjectName, subjectDesc);
                }
                break;
            case 'test-settings':
                const testId = params.get('id');
                const testName = params.get('name');
                const questionsCount = parseInt(params.get('questions') || '0', 10) || 0;
                if (testId && document.getElementById('testName')) {
                    loadTestSettings(testId, testName, questionsCount);
                }
                break;
            case 'favorites':
                if (document.getElementById('favoritesList')) {
                    loadFavorites();
                }
                break;
            case 'profile':
                if (document.getElementById('userStats')) {
                    loadProfile();
                }
                break;
            case 'subscriptions':
                if (document.getElementById('subsStatus') && typeof loadSubscriptionsPage === 'function') {
                    loadSubscriptionsPage();
                }
                break;
            case 'news':
                if (document.getElementById('newsList')) {
                    loadNews();
                }
                break;
            default:
                // Неизвестный маршрут - ничего не делаем
                break;
        }
    }

    // Обработка навигации браузера (назад/вперед)
    window.addEventListener('popstate', (e) => {
        const path = e.state?.path || window.location.pathname;
        handleRoute(path);
    });

    // Обработка кликов на ссылки убрана - используем стандартную навигацию
    // URL будет меняться автоматически при переходах между страницами

    function setupEventListeners() {
        // Пропускаем инициализацию на странице админки
        if (window.location.pathname.includes('/admin') || document.getElementById('adminLoginForm')) {
            console.log('Пропуск инициализации app.js на странице админки');
            return;
        }

        if (appEventListenersAttached) {
            return;
        }
        appEventListenersAttached = true;

        // Кнопки
        // Для кнопок login/register - если это ссылки, не перехватывать клики
        // Ссылки работают через стандартный href
        const loginBtn = document.getElementById('loginBtn');
        if (loginBtn && loginBtn.tagName === 'BUTTON') {
            loginBtn.addEventListener('click', () => {
                window.location.href = '/login';
            });
        }
        // Если это ссылка (<a>), она работает стандартно через href

        const registerBtn = document.getElementById('registerBtn');
        if (registerBtn && registerBtn.tagName === 'BUTTON') {
            registerBtn.addEventListener('click', () => {
                window.location.href = '/register';
            });
        }
        // Если это ссылка (<a>), она работает стандартно через href

        const logoutBtn = document.getElementById('logoutBtn');
        if (logoutBtn) {
            logoutBtn.addEventListener('click', logout);
        }

        const themeToggle = document.getElementById('themeToggle');
        if (themeToggle) {
            themeToggle.addEventListener('click', toggleTheme);
        }

        // Формы
        // НЕ добавляем обработчик регистрации на странице /register - там используется новый процесс с оплатой
        const registerForm = document.getElementById('registerForm');
        if (registerForm && !window.location.pathname.includes('/register')) {
            registerForm.addEventListener('submit', handleRegister);
        }

        const loginForm = document.getElementById('loginForm');
        // НЕ привязываем обработчик к форме админки
        if (loginForm && !loginForm.id.includes('admin') && loginForm.id !== 'adminLoginForm') {
            loginForm.addEventListener('submit', handleLogin);
        }

        const showLogin = document.getElementById('showLogin');
        if (showLogin) {
            showLogin.addEventListener('click', (e) => {
                e.preventDefault();
                window.location.href = '/login';
            });
        }

        const showRegister = document.getElementById('showRegister');
        if (showRegister) {
            showRegister.addEventListener('click', (e) => {
                e.preventDefault();
                window.location.href = '/register';
            });
        }

        // Тесты
        const backToSubjectsBtn = document.getElementById('backToSubjects');
        if (backToSubjectsBtn) {
            backToSubjectsBtn.addEventListener('click', () => {
                window.location.href = '/tests';
            });
        }

        const backToTestsBtn = document.getElementById('backToTests');
        if (backToTestsBtn) {
            backToTestsBtn.addEventListener('click', () => {
                const urlParams = new URLSearchParams(window.location.search);
                const subjectId = urlParams.get('subjectId');
                if (subjectId) {
                    window.location.href = `/subject-tests?id=${subjectId}`;
                } else {
                    window.location.href = '/tests';
                }
            });
        }
        const startTestBtn = document.getElementById('startTest');
        if (startTestBtn) {
            startTestBtn.addEventListener('click', startTest);
        }

        const nextQuestionBtn = document.getElementById('nextQuestion');
        if (nextQuestionBtn) {
            nextQuestionBtn.addEventListener('click', nextQuestion);
        }

        const prevQuestionBtn = document.getElementById('prevQuestion');
        if (prevQuestionBtn) {
            prevQuestionBtn.addEventListener('click', prevQuestion);
        }

        const finishTestBtn = document.getElementById('finishTest');
        if (finishTestBtn) {
            finishTestBtn.addEventListener('click', finishTest);
        }

        const reportQuestionErrorBtn = document.getElementById('reportQuestionErrorBtn');
        if (reportQuestionErrorBtn) {
            reportQuestionErrorBtn.addEventListener('click', openQuestionErrorModal);
        }
        const questionErrorForm = document.getElementById('questionErrorForm');
        if (questionErrorForm) {
            questionErrorForm.addEventListener('submit', handleQuestionErrorReport);
        }
        const questionErrorModalClose = document.getElementById('questionErrorModalClose');
        if (questionErrorModalClose) {
            questionErrorModalClose.addEventListener('click', closeQuestionErrorModal);
        }
        const cancelQuestionErrorBtn = document.getElementById('cancelQuestionErrorBtn');
        if (cancelQuestionErrorBtn) {
            cancelQuestionErrorBtn.addEventListener('click', closeQuestionErrorModal);
        }

        const backToTestsAfterResultBtn = document.getElementById('backToTestsAfterResult');
        if (backToTestsAfterResultBtn) {
            backToTestsAfterResultBtn.addEventListener('click', () => {
                window.location.href = '/tests';
            });
        }

        const useTimerCheckbox = document.getElementById('useTimer');
        if (useTimerCheckbox) {
            useTimerCheckbox.addEventListener('change', (e) => {
                const timerGroup = document.getElementById('timerGroup');
                if (timerGroup) {
                    timerGroup.style.display = e.target.checked ? 'flex' : 'none';
                }
            });
        }

        const testModeInput = document.getElementById('testMode');
        const modeInstantBtn = document.getElementById('modeInstantBtn');
        const timerToggleBtn = document.getElementById('timerToggleBtn');
        if (testModeInput && modeInstantBtn && useTimerCheckbox && timerToggleBtn) {
            const applyTestModeUI = () => {
                const mode = testModeInput.value === 'instant' ? 'instant' : 'standard';
                const isInstant = mode === 'instant';
                modeInstantBtn.classList.toggle('active', isInstant);
                timerToggleBtn.classList.toggle('active', !isInstant);
                modeInstantBtn.setAttribute('aria-pressed', isInstant ? 'true' : 'false');
                timerToggleBtn.setAttribute('aria-pressed', !isInstant ? 'true' : 'false');
                const timerGroup = document.getElementById('timerGroup');
                if (timerGroup) {
                    timerGroup.style.display = (!isInstant && useTimerCheckbox.checked) ? 'flex' : 'none';
                }
            };

            /** Режим теста: instant — без таймера; standard — таймер по чекбоксу useTimer. */
            const setTestMode = (mode, options = {}) => {
                const next = mode === 'instant' ? 'instant' : 'standard';
                testModeInput.value = next;
                if (next === 'instant') {
                    useTimerCheckbox.checked = false;
                } else if (options.timerOn !== undefined) {
                    useTimerCheckbox.checked = !!options.timerOn;
                } else if (!('preserveTimer' in options) || !options.preserveTimer) {
                    useTimerCheckbox.checked = true;
                }
                applyTestModeUI();
            };

            modeInstantBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                setTestMode('instant');
            });

            timerToggleBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                setTestMode('standard', { timerOn: true });
            });

            setTestMode(testModeInput.value || 'standard', { preserveTimer: true });
        }

        const startFavoriteTestBtn = document.getElementById('startFavoriteTest');
        if (startFavoriteTestBtn) {
            startFavoriteTestBtn.addEventListener('click', startFavoriteTest);
        }

        // Обработчики для кнопок на главной странице
        document.querySelectorAll('[data-page]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                if (btn.hasAttribute('data-page')) {
                    const page = btn.getAttribute('data-page');
                    if (page === 'tests') {
                        window.location.href = '/tests';
                    }
                }
            });
        });

        // Обратная связь
        document.getElementById('contactForm')?.addEventListener('submit', handleContact);

        // Мобильное меню - инициализируем только один раз
        const mobileMenuToggle = document.getElementById('mobileMenuToggle');
        const navMenu = document.getElementById('navMenu');

        if (mobileMenuToggle && navMenu && mobileMenuToggle.dataset.initialized !== 'true') {
            mobileMenuToggle.dataset.initialized = 'true';

            const syncNavOpen = () => {
                const open = navMenu.classList.contains('active');
                document.body.classList.toggle('nav-open', open);
            };

            // Функция для переключения меню
            const toggleMenu = (e) => {
                if (e) {
                    e.preventDefault();
                    e.stopPropagation();
                }
                mobileMenuToggle.classList.toggle('active');
                navMenu.classList.toggle('active');
                syncNavOpen();
            };

            // Добавляем обработчик клика на кнопку меню
            mobileMenuToggle.addEventListener('click', toggleMenu);

            // Закрытие меню при клике на ссылку
            document.querySelectorAll('.nav-link').forEach(link => {
                link.addEventListener('click', () => {
                    mobileMenuToggle.classList.remove('active');
                    navMenu.classList.remove('active');
                    syncNavOpen();
                });
            });

            // Закрытие меню при клике вне его (только один раз на document)
            const closeMenuOnOutsideClick = (e) => {
                if (navMenu && mobileMenuToggle &&
                    !navMenu.contains(e.target) &&
                    !mobileMenuToggle.contains(e.target) &&
                    navMenu.classList.contains('active')) {
                    mobileMenuToggle.classList.remove('active');
                    navMenu.classList.remove('active');
                    syncNavOpen();
                }
            };

            // Добавляем обработчик только если его еще нет
            if (!document.mobileMenuOutsideClickHandler) {
                document.mobileMenuOutsideClickHandler = closeMenuOnOutsideClick;
                document.addEventListener('click', document.mobileMenuOutsideClickHandler);
            }
        }
    }

    function initUserChatWidget() {
        if (document.getElementById('userChatToggle')) return;

        const chatToggle = document.createElement('button');
        chatToggle.id = 'userChatToggle';
        chatToggle.className = 'user-chat-toggle';
        chatToggle.type = 'button';
        chatToggle.setAttribute('aria-label', 'Чат с администратором');
        chatToggle.setAttribute('title', 'Чат');
        chatToggle.innerHTML = `<span class="user-chat-toggle-icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></span><span id="userChatUnreadBadge" class="user-chat-badge" style="display:none;">0</span>`;

        const fabDock = document.createElement('div');
        fabDock.id = 'userChatFabDock';
        fabDock.className = 'user-chat-fab-dock';
        fabDock.style.display = 'none';
        fabDock.appendChild(chatToggle);

        const chatStack = document.createElement('div');
        chatStack.id = 'userChatStack';
        chatStack.className = 'user-chat-stack';
        chatStack.style.display = 'none';

        const chatWindow = document.createElement('div');
        chatWindow.id = 'userChatWindow';
        chatWindow.className = 'user-chat-window';
        chatWindow.innerHTML = `
            <div class="user-chat-header">
                <span class="user-chat-title">Чат с администратором</span>
                <button type="button" id="closeUserChatBtn" class="user-chat-close" aria-label="Закрыть чат">✕</button>
            </div>
            <div class="user-chat-messages-card user-chat-messages-card--solo">
                <div id="userChatMessages" class="user-chat-messages"></div>
            </div>
            <form id="userChatForm" class="user-chat-form">
                <textarea id="userChatInput" rows="2" placeholder="Напишите сообщение..." required></textarea>
                <button type="submit" class="btn btn-primary">Отправить</button>
            </form>
        `;

        chatStack.appendChild(chatWindow);

        document.body.appendChild(fabDock);
        document.body.appendChild(chatStack);

        chatToggle.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (isSubscriptionAlertsOpen) {
                closeSubscriptionAlertPanel();
            }
            isChatOpen = !isChatOpen;
            chatStack.style.display = isChatOpen ? 'flex' : 'none';
            if (isChatOpen) {
                await loadUserChatMessages();
            }
        });

        const closeBtn = document.getElementById('closeUserChatBtn');
        if (closeBtn) {
            closeBtn.addEventListener('click', async () => {
                await markAdminMessagesAsRead();
                await updateChatUnreadBadge();
                isChatOpen = false;
                chatStack.style.display = 'none';
            });
        }

        const chatForm = document.getElementById('userChatForm');
        if (chatForm) {
            chatForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const input = document.getElementById('userChatInput');
                if (!input) return;
                const text = input.value.trim();
                if (!text) return;

                try {
                    const response = await fetch(`${API_URL}/chat/messages`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${currentToken}`
                        },
                        body: JSON.stringify({ text })
                    });
                    if (!response.ok) {
                        const result = await response.json().catch(() => ({}));
                        throw new Error(result.error || 'Ошибка отправки сообщения');
                    }

                    input.value = '';
                    await loadUserChatMessages();
                } catch (error) {
                    console.error('Ошибка отправки сообщения в чат:', error);
                    showNotification(error.message || 'Ошибка отправки сообщения', 'error');
                }
            });
        }
    }

    function escapeChatHtml(text) {
        return escapeHtmlStr(text);
    }

    async function fetchUserChatMessagesList() {
        if (!currentUser || !currentToken) return [];
        const response = await fetch(`${API_URL}/chat/messages`, {
            headers: { 'Authorization': `Bearer ${currentToken}` }
        });
        if (!response.ok) {
            throw new Error('Ошибка загрузки чата');
        }
        const data = await response.json();
        return data.messages || [];
    }

    async function loadUserChatMessages() {
        if (!currentUser || !currentToken) return;
        const messagesEl = document.getElementById('userChatMessages');
        if (!messagesEl) return;

        try {
            const messages = await fetchUserChatMessagesList();
            messagesEl.innerHTML = messages.map(msg => `
                <div class="user-chat-bubble ${msg.isAdmin ? 'admin' : 'user'}">
                    ${msg.text}
                    <div class="user-chat-time">${new Date(msg.createdAt).toLocaleString('ru-RU')}</div>
                </div>
            `).join('');
            messagesEl.scrollTop = messagesEl.scrollHeight;
        } catch (error) {
            console.error('Ошибка загрузки сообщений чата:', error);
        }
    }

    async function updateChatUnreadBadge() {
        const badge = document.getElementById('userChatUnreadBadge');
        if (!badge || !currentUser || !currentToken) return;

        try {
            const response = await fetch(`${API_URL}/chat/unread-count`, {
                headers: { 'Authorization': `Bearer ${currentToken}` }
            });
            if (!response.ok) return;
            const data = await response.json();
            const count = data.unreadCount || 0;
            const show = count > 0 ? 'inline-flex' : 'none';
            badge.textContent = String(count);
            badge.style.display = show;
            const chatBtn = document.getElementById('userChatToggle');
            if (chatBtn) {
                chatBtn.setAttribute('aria-label', count > 0 ? `Чат, непрочитано: ${count}` : 'Чат с администратором');
            }
        } catch (error) {
            console.error('Ошибка получения счетчика непрочитанных сообщений:', error);
        }
    }

    async function markAdminMessagesAsRead() {
        if (!currentUser || !currentToken) return;
        try {
            await fetch(`${API_URL}/chat/read`, {
                method: 'PUT',
                headers: { 'Authorization': `Bearer ${currentToken}` }
            });
        } catch (error) {
            console.error('Ошибка пометки сообщений как прочитанных:', error);
        }
    }

    function startChatPolling() {
        if (chatPollInterval) return;
        const tick = async () => {
            if (!currentUser || !currentToken) return;
            if (document.hidden) return;
            const onExamPage = document.body?.classList.contains('test-exam-page')
                || window.location.pathname === '/test'
                || window.location.pathname === '/test-review';
            try {
                if (onExamPage) {
                    // На тесте — минимум сетевой нагрузки
                    await updateChatUnreadBadge();
                    return;
                }
                await refreshAccountSecurityAlerts();
                await updateChatUnreadBadge();
                if (isChatOpen) await loadUserChatMessages();
            } catch (_) { /* ignore poll errors */ }
        };
        const onExamPage = document.body?.classList.contains('test-exam-page')
            || window.location.pathname === '/test';
        chatPollInterval = setInterval(tick, onExamPage ? 20000 : (isChatOpen ? 4000 : 10000));
    }

    function stopChatPolling() {
        if (!chatPollInterval) return;
        clearInterval(chatPollInterval);
        chatPollInterval = null;
    }

    // Инициализация на всех страницах
    async function init() {
        // Полностью пропускаем инициализацию на странице админки
        if (window.location.pathname.includes('/admin') || document.getElementById('adminLoginForm')) {
            console.log('app.js: Пропуск инициализации на странице админки');
            return;
        }

        initTheme();
        await loadUser();
        setupEventListeners();
        initUserChatWidget();
        ensureUserChatVisibility();
        if (!document.body?.classList.contains('test-exam-page') && window.location.pathname !== '/test') {
            initScrollAnimations();
        }
        initDocLinks();
        initSiteInfoBanner();

        // Обработка текущего маршрута при загрузке для загрузки данных
        handleRoute(window.location.pathname);
    }

    // Подстановка ссылок на документы (оферта, политика) из настроек админки
    async function initDocLinks() {
        try {
            const response = await fetch(`${API_URL}/settings/docs`);
            if (!response.ok) return;
            const data = await response.json();
            document.querySelectorAll('[data-doc="privacy"]').forEach(el => {
                el.href = (data.privacyPolicyUrl && data.privacyPolicyUrl.trim()) ? data.privacyPolicyUrl.trim() : '/downloads/politika_konfidencialnosti.pdf';
            });
            document.querySelectorAll('[data-doc="offer"]').forEach(el => {
                el.href = (data.publicOfferUrl && data.publicOfferUrl.trim()) ? data.publicOfferUrl.trim() : '/downloads/publichnaya_oferta.pdf';
            });
        } catch (e) {
            console.warn('Не удалось загрузить ссылки на документы:', e);
        }
    }

    function shouldHideSiteInfoBanner() {
        const path = window.location.pathname || '';
        const body = document.body;
        if (!body) return true;
        if (body.classList.contains('test-exam-page')
            || body.classList.contains('usmle-exam-page')
            || body.classList.contains('uworld-review-page')) {
            return true;
        }
        return path === '/test'
            || path.startsWith('/test/')
            || path.includes('/admin')
            || path.includes('/redact');
    }

    function syncSiteBannerOffset(bannerEl) {
        if (!document.body) return;
        if (!bannerEl || bannerEl.hidden || shouldHideSiteInfoBanner()) {
            document.body.style.setProperty('--site-banner-h', '0px');
            document.body.classList.remove('has-site-banner');
            return;
        }
        const height = Math.ceil(bannerEl.getBoundingClientRect().height || 0);
        document.body.style.setProperty('--site-banner-h', `${height}px`);
        document.body.classList.add('has-site-banner');
    }

    function dismissSiteInfoBanner(bannerEl, textKey) {
        try {
            sessionStorage.setItem('siteBannerDismissed', textKey);
        } catch (_) { /* ignore */ }
        if (bannerEl) bannerEl.remove();
        document.body?.classList.add('site-banner-hidden');
        syncSiteBannerOffset(null);
    }

    function formatSiteBannerEndsAt(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (!Number.isFinite(d.getTime())) return '';
        return d.toLocaleString('ru-RU', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    }

    function formatSiteBannerRemaining(iso) {
        if (!iso) return '';
        const ms = Date.parse(iso) - Date.now();
        if (!Number.isFinite(ms) || ms <= 0) return '';
        const totalMin = Math.ceil(ms / 60000);
        if (totalMin < 60) return `ещё около ${totalMin} мин.`;
        const hours = Math.floor(totalMin / 60);
        const mins = totalMin % 60;
        if (hours < 48) {
            return mins ? `ещё около ${hours} ч. ${mins} мин.` : `ещё около ${hours} ч.`;
        }
        const days = Math.ceil(hours / 24);
        return `ещё около ${days} дн.`;
    }

    function buildSiteBannerText(baseText, endsAt) {
        const text = String(baseText || '').trim();
        if (!text) return '';
        if (!endsAt) return text;
        const until = formatSiteBannerEndsAt(endsAt);
        const left = formatSiteBannerRemaining(endsAt);
        if (!until) return text;
        return left ? `${text} До ${until} (${left}).` : `${text} До ${until}.`;
    }

    function removeSiteInfoBanner(bannerEl) {
        if (bannerEl) bannerEl.remove();
        else document.getElementById('siteInfoBanner')?.remove();
        document.body?.classList.remove('has-site-banner');
        syncSiteBannerOffset(null);
    }

    async function initSiteInfoBanner() {
        if (shouldHideSiteInfoBanner()) return;
        try {
            const response = await fetch(`${API_URL}/settings/site-banner`);
            if (!response.ok) return;
            const data = await response.json();
            const endsAt = data?.endsAt || null;
            if (endsAt && Date.parse(endsAt) <= Date.now()) return;
            if (!(data?.enabled || data?.active)) return;
            const text = buildSiteBannerText(data.text, endsAt);
            if (!text) return;

            const textKey = `${String(data.text || '').trim().slice(0, 160)}|${endsAt || ''}`;
            try {
                if (sessionStorage.getItem('siteBannerDismissed') === textKey) return;
            } catch (_) { /* ignore */ }

            document.getElementById('siteInfoBanner')?.remove();

            const banner = document.createElement('div');
            banner.id = 'siteInfoBanner';
            banner.className = 'site-info-banner';
            banner.setAttribute('role', 'status');
            banner.innerHTML = `
                <svg class="site-info-banner-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                    <path fill="currentColor" d="M12 3.5 21 19H3L12 3.5Zm0 4.2-5.7 9.8h11.4L12 7.7Zm-.9 3.1h1.8v3.6h-1.8V10.8Zm0 5h1.8V17h-1.8v-1.2Z"/>
                </svg>
                <span class="site-info-banner-text"></span>
                <button type="button" class="site-info-banner-close" aria-label="Скрыть уведомление">&times;</button>
            `;
            const textEl = banner.querySelector('.site-info-banner-text');
            textEl.textContent = text;
            banner.querySelector('.site-info-banner-close')?.addEventListener('click', () => {
                dismissSiteInfoBanner(banner, textKey);
            });

            const nav = document.querySelector('.navbar');
            if (nav?.parentNode) {
                nav.parentNode.insertBefore(banner, nav);
            } else {
                document.body.prepend(banner);
            }

            syncSiteBannerOffset(banner);
            window.addEventListener('resize', () => syncSiteBannerOffset(banner), { passive: true });

            if (endsAt) {
                const msLeft = Date.parse(endsAt) - Date.now();
                if (Number.isFinite(msLeft) && msLeft > 0) {
                    const tick = () => {
                        if (document.getElementById('siteInfoBanner') !== banner) {
                            window.clearInterval(tickId);
                            return;
                        }
                        if (Date.parse(endsAt) <= Date.now()) {
                            window.clearInterval(tickId);
                            removeSiteInfoBanner(banner);
                            return;
                        }
                        if (textEl) {
                            textEl.textContent = buildSiteBannerText(data.text, endsAt);
                            syncSiteBannerOffset(banner);
                        }
                    };
                    const tickId = window.setInterval(tick, 60 * 1000);
                    window.setTimeout(() => {
                        window.clearInterval(tickId);
                        removeSiteInfoBanner(banner);
                    }, Math.min(msLeft + 250, 2147483647));
                } else {
                    removeSiteInfoBanner(banner);
                }
            }
        } catch (e) {
            console.warn('Не удалось загрузить баннер сайта:', e);
        }
    }

    // Не инициализируем app.js на странице админки
    if (window.location.pathname.includes('/admin')) {
        console.log('app.js: Страница админки обнаружена, инициализация отключена');
    } else if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        // Дополнительная проверка перед инициализацией
        if (!document.getElementById('adminLoginForm')) {
            init();
        } else {
            console.log('app.js: Форма админки обнаружена, инициализация отключена');
        }
    }

    // Анимации при прокрутке
    function initScrollAnimations() {
        const observerOptions = {
            threshold: 0.1,
            rootMargin: '0px 0px -50px 0px'
        };

        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    entry.target.classList.add('visible');
                }
            });
        }, observerOptions);

        // Наблюдаем за элементами с классом animate-on-scroll
        document.querySelectorAll('.animate-on-scroll').forEach(el => {
            observer.observe(el);
        });
    }

    // Функция loadPage больше не нужна, используются прямые ссылки

    // Регистрация и вход
    async function handleRegister(e) {
        e.preventDefault();
        const formData = new FormData(e.target);

        // Получаем данные из формы
        const data = {
            username: formData.get('username'),
            email: formData.get('email'),
            password: formData.get('password'),
            confirmPassword: formData.get('confirmPassword'),
            // Явно проверяем состояние чекбоксов
            dataConsent: document.getElementById('dataConsent').checked ? 'true' : 'false',
            publicOffer: document.getElementById('publicOffer').checked ? 'true' : 'false'
        };

        // Проверка чекбоксов на клиенте
        if (!document.getElementById('dataConsent').checked) {
            showNotification('Необходимо согласие на обработку персональных данных', 'error');
            return;
        }

        if (!document.getElementById('publicOffer').checked) {
            showNotification('Необходимо согласие с публичной офертой', 'error');
            return;
        }

        try {
            const response = await fetch(`${API_URL}/auth/register`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(data)
            });

            const result = await parseApiJsonResponse(response);

            if (response.ok) {
                // Показываем сообщение об ожидании одобрения
                showNotification(result.message || 'Заявка на регистрацию отправлена. Ожидайте одобрения администратора.', 'success');
                e.target.reset();

                // Перенаправляем на страницу входа через 2 секунды
                setTimeout(() => {
                    window.location.href = '/login';
                }, 2000);
            } else {
                // Обработка ошибок валидации
                if (result.errors && Array.isArray(result.errors)) {
                    const errorMessages = result.errors.map(err => err.msg || err.message).join(', ');
                    showNotification(errorMessages, 'error');
                } else {
                    showNotification(result.error || 'Ошибка регистрации', 'error');
                }
            }
        } catch (error) {
            console.error('Ошибка регистрации:', error);
            if (error.message === 'NON_JSON_API_RESPONSE') {
                showNotification(
                    `Сервер вернул неожиданный ответ (${error.httpStatus}). Обновите страницу или попробуйте позже.`,
                    'error'
                );
            } else {
                showNotification(clientNetworkFailureMessage(), 'error');
            }
        }
    }

    async function handleLogin(e) {
        e.preventDefault();

        // СТРОГАЯ ПРОВЕРКА: не обрабатываем форму админки
        const form = e.target;
        if (!form || form.id === 'adminLoginForm' || form.id.includes('admin')) {
            console.warn('app.js: Попытка обработать форму админки через handleLogin - игнорируем');
            return;
        }

        const formData = new FormData(form);
        const data = Object.fromEntries(formData);

        // Переименовываем identifier в identifier для backend
        const loginData = {
            identifier: data.identifier,
            password: data.password
        };

        try {
            const response = await fetch(`${API_URL}/auth/login`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(loginData)
            });

            let result = await parseApiJsonResponse(response);

            if (response.ok && result.faceRequired) {
                showNotification(result.message || 'Подтвердите вход лицом', 'success');
                try {
                    const faceId = await loadFaceIdScript();
                    result = await faceId.verifyLogin(result.challengeToken);
                } catch (faceErr) {
                    if (faceErr.message !== 'cancelled') {
                        showNotification(faceErr.message || 'Не удалось подтвердить лицо', 'error');
                    }
                    return;
                }
            }

            if (response.ok) {
                currentToken = result.token;
                currentUser = result.user;
                localStorage.setItem('token', currentToken);
                showNotification('Вход выполнен успешно!', 'success');
                const next = new URLSearchParams(window.location.search).get('next');
                const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
                window.location.href = safeNext;
            } else {
                showNotification(result.error || 'Ошибка входа', 'error');
            }
        } catch (error) {
            console.error('Ошибка входа:', error);
            if (error.message === 'NON_JSON_API_RESPONSE') {
                showNotification(
                    `Сервер вернул неожиданный ответ (${error.httpStatus}). Обновите страницу или попробуйте позже.`,
                    'error'
                );
            } else {
                showNotification(clientNetworkFailureMessage(), 'error');
            }
        }
    }

    function logout() {
        currentUser = null;
        currentToken = null;
        pendingDeviceAlerts = [];
        pendingBroadcastAlerts = [];
        stopChatPolling();
        localStorage.removeItem('token');
        try { sessionStorage.removeItem(GOOGLE_PROMPT_DISMISS_KEY); } catch (_) { /* ignore */ }
        showNotification('Вы вышли из системы', 'success');
        window.location.href = '/';
    }

    // Предметы и тесты
    let allSubjects = []; // Храним все предметы для фильтрации
    let currentProgramType = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('programType') === 'usmle')
        ? 'usmle'
        : 'university';

    function setProgramType(program) {
        currentProgramType = program === 'usmle' ? 'usmle' : 'university';
        try { sessionStorage.setItem('programType', currentProgramType); } catch (_) {}
    }

    function getProgramType() {
        return currentProgramType === 'usmle' ? 'usmle' : 'university';
    }

    async function loadSubjects() {
        // Для неавторизованных пользователей показываем предметы с бесплатными тестами
        try {
            const container = document.getElementById('subjectsList');
            if (!container) return;

            const program = getProgramType();
            const response = await fetch(`${API_URL}/tests/subjects?program=${encodeURIComponent(program)}`, {
                headers: currentToken ? { 'Authorization': `Bearer ${currentToken}` } : {}
            });
            allSubjects = await response.json();

            // Проверяем количество избранных вопросов (только для авторизованных)
            let favoritesCount = 0;
            if (currentUser && program !== 'usmle') {
                try {
                    const favoritesResponse = await fetch(`${API_URL}/favorites`, {
                        headers: {
                            'Authorization': `Bearer ${currentToken}`
                        }
                    });
                    if (favoritesResponse.ok) {
                        const favorites = await favoritesResponse.json();
                        favoritesCount = favorites.length;
                    }
                } catch (error) {
                    console.error('Ошибка загрузки избранного:', error);
                }
            }

            // Отображаем все предметы с карточкой избранного, если есть избранные вопросы
            displaySubjects(allSubjects, favoritesCount);
        } catch (error) {
            console.error('Ошибка загрузки предметов:', error);
            showNotification('Ошибка загрузки предметов', 'error');
            const container = document.getElementById('subjectsList');
            if (container) {
                container.innerHTML = '<p style="text-align: center; color: var(--danger-color); padding: 3rem; grid-column: 1 / -1;">Ошибка загрузки. Попробуйте обновить страницу.</p>';
            }
        }
    }

    // Функция отображения предметов
    function displaySubjects(subjects, favoritesCount = 0) {
        const container = document.getElementById('subjectsList');
        if (!container) return;

        let html = '';

        // Добавляем карточку "Тест из избранного" если есть избранные вопросы
        if (favoritesCount > 0) {
            html += `
            <div class="subject-card card-animate" style="animation-delay: 0s; border: 2px solid var(--primary-color); background: linear-gradient(135deg, var(--primary-color)15, var(--bg-primary));" onclick="if(typeof startFavoriteTest === 'function') { startFavoriteTest(); } else { window.location.href='/favorites'; }">
                <div style="display: flex; align-items: center; gap: 0.75rem; margin-bottom: 0.5rem;">
                    <span style="font-size: 1.5rem;">⭐</span>
                    <h3 style="margin: 0; color: var(--primary-color);">Тест из избранного</h3>
                </div>
                <p style="margin: 0; color: var(--text-secondary);">
                    Пройдите тест из ${favoritesCount} ${favoritesCount === 1 ? 'вопроса' : favoritesCount < 5 ? 'вопросов' : 'вопросов'}, которые вы добавили в избранное
                </p>
            </div>
        `;
        }

        if (subjects.length === 0) {
            if (html === '') {
                html = '<p style="text-align: center; color: var(--text-secondary); padding: 3rem; grid-column: 1 / -1;">Предметы не найдены</p>';
            }
        } else {
            html += subjects.map((subject, index) => {
                const name = encodeURIComponent(subject.name);
                const desc = encodeURIComponent(subject.description || '');
                const delay = favoritesCount > 0 ? (index + 1) * 0.1 : index * 0.1;
                return `
                <div class="subject-card card-animate" style="animation-delay: ${delay}s;" onclick="window.location.href='/subject-tests?id=${subject.id}&name=${name}&desc=${desc}&program=${getProgramType()}'">
                    <h3>${subject.name}</h3>
                    <p>${subject.description || 'Тесты по данному предмету для подготовки к экзаменам'}</p>
                </div>
            `;
            }).join('');
        }

        container.innerHTML = html;
    }

    // Функция поиска по предметам
    async function filterSubjects(searchQuery) {
        if (!searchQuery || searchQuery.trim() === '') {
            // При очистке поиска загружаем избранное заново
            let favoritesCount = 0;
            try {
                const favoritesResponse = await fetch(`${API_URL}/favorites`, {
                    headers: {
                        'Authorization': `Bearer ${currentToken}`
                    }
                });
                if (favoritesResponse.ok) {
                    const favorites = await favoritesResponse.json();
                    favoritesCount = favorites.length;
                }
            } catch (error) {
                console.error('Ошибка загрузки избранного:', error);
            }
            displaySubjects(allSubjects, favoritesCount);
            updateSearchResultsCount(null);
            return;
        }

        const query = searchQuery.toLowerCase().trim();
        const filtered = allSubjects.filter(subject => {
            const name = subject.name.toLowerCase();
            const description = (subject.description || '').toLowerCase();
            return name.includes(query) || description.includes(query);
        });

        // При поиске не показываем карточку избранного
        displaySubjects(filtered, 0);
        updateSearchResultsCount(filtered.length);
    }

    // Обновление счетчика результатов поиска
    function updateSearchResultsCount(count) {
        const countEl = document.getElementById('searchResultsCount');
        const clearBtn = document.getElementById('clearSearch');

        if (count === null) {
            if (countEl) countEl.style.display = 'none';
            if (clearBtn) clearBtn.style.display = 'none';
        } else {
            if (countEl) {
                countEl.style.display = 'block';
                if (count === 0) {
                    countEl.textContent = 'Ничего не найдено';
                    countEl.className = 'search-results-count no-results';
                } else {
                    countEl.textContent = `Найдено: ${count} ${count === 1 ? 'предмет' : count < 5 ? 'предмета' : 'предметов'}`;
                    countEl.className = 'search-results-count';
                }
            }
            if (clearBtn) clearBtn.style.display = 'block';
        }
    }

    let currentSubjectId = null;
    let currentSubjectName = null;
    let currentSubjectDescription = null;
    let subjectTestsCache = [];

    function hasActiveSubscription() {
        if (!currentUser) return false;
        if (currentUser.isUgc === true || currentUser.isAdminAccount === true || currentUser.subscriptionActive === true) return true;
        return !!(currentUser.subscriptionEndDate && new Date(currentUser.subscriptionEndDate) > new Date());
    }

    function hasActiveUsmleSubscription() {
        if (!currentUser) return false;
        if (currentUser.isUgc === true || currentUser.isAdminAccount === true || currentUser.usmleSubscriptionActive === true) return true;
        return !!(currentUser.usmleSubscriptionEndDate && new Date(currentUser.usmleSubscriptionEndDate) > new Date());
    }

    function canAccessTest(test) {
        if (!test) return false;
        // isFree / hasFreeQuestions / freeQuestionsOnly — доступны гостям и без подписки
        if (test.isFree || test.hasFreeQuestions || test.freeQuestionsOnly) return true;
        if ((test.programType || 'university') === 'usmle') {
            return hasActiveUsmleSubscription();
        }
        return hasActiveSubscription();
    }

    function getTestQuestionCount(test) {
        return test?.Questions?.length ?? test?.questionCount ?? 0;
    }

    function renderTestCard(test, index) {
        const isFree = test.isFree || false;
        const qCount = getTestQuestionCount(test);
        const uniTag = test.University?.shortName
            ? `<span class="test-card-badge test-card-badge-uni">${test.University.shortName}</span>`
            : '';
        let freeBadge = '';
        if (isFree) {
            freeBadge = `<span class="test-card-badge test-card-badge-free">БЕСПЛАТНО</span>`;
        } else if (test.hasFreeQuestions) {
            freeBadge = `<span class="test-card-badge test-card-badge-free">ЕСТЬ БЕСПЛАТНЫЕ</span>`;
        } else if (!canAccessTest(test)) {
            freeBadge = `<span class="test-card-badge test-card-badge-locked" title="Нужна подписка">🔒 ПОДПИСКА</span>`;
        }
        const cardClass = 'test-card card-animate';
        const isFav = !!test.isFavorite;
        const starBtn = currentToken
            ? `<button type="button" class="catalog-fav-star ${isFav ? 'is-on' : ''}" data-star-test="${test.id}" onclick="event.stopPropagation(); toggleTestCatalogFavorite(${test.id}, this);" aria-label="Избранное" title="Избранное">★</button>`
            : '';
        return `
            <div class="${cardClass}" style="animation-delay: ${index * 0.1}s; position: relative;" role="button" tabindex="0"
                onclick="handleTestCardClick(${test.id})"
                onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();handleTestCardClick(${test.id});}">
                ${starBtn}
                <h3 class="test-card-title"><span class="test-card-name">${test.name}</span><span class="test-card-badges">${freeBadge}${uniTag}</span></h3>
                <p><strong>Вопросов:</strong> ${qCount}</p>
                ${test.description ? `<p class="test-card-desc">${test.description}</p>` : ''}
            </div>
        `;
    }

    async function toggleTestCatalogFavorite(testId, btn) {
        if (!currentToken) {
            window.location.href = '/login';
            return;
        }
        const isOn = btn.classList.contains('is-on');
        try {
            const res = await fetch(`${API_URL}/catalog-favorites/test/${testId}`, {
                method: isOn ? 'DELETE' : 'POST',
                headers: { Authorization: `Bearer ${currentToken}` }
            });
            if (!res.ok) throw new Error('fail');
            btn.classList.toggle('is-on', !isOn);
            const test = subjectTestsCache.find((t) => t.id === testId);
            if (test) test.isFavorite = !isOn;
            showNotification(isOn ? 'Удалено из избранного' : 'Добавлено в избранное', 'success');
        } catch (e) {
            showNotification('Не удалось обновить избранное', 'error');
        }
    }

    async function toggleSubjectCatalogFavorite(subjectId, btn) {
        if (!currentToken) {
            window.location.href = '/login';
            return;
        }
        const isOn = btn.classList.contains('is-on');
        try {
            const res = await fetch(`${API_URL}/catalog-favorites/subject/${subjectId}`, {
                method: isOn ? 'DELETE' : 'POST',
                headers: { Authorization: `Bearer ${currentToken}` }
            });
            if (!res.ok) throw new Error('fail');
            btn.classList.toggle('is-on', !isOn);
            showNotification(isOn ? 'Удалено из избранного' : 'Добавлено в избранное', 'success');
        } catch (e) {
            showNotification('Не удалось обновить избранное', 'error');
        }
    }

    function handleTestCardClick(testId) {
        const test = subjectTestsCache.find((t) => t.id === testId);
        if (!test) return;
        if (canAccessTest(test)) {
            const testName = encodeURIComponent(test.name);
            const qCount = getTestQuestionCount(test);
            window.location.href = `/test-settings?id=${test.id}&name=${testName}&questions=${qCount}`;
            return;
        }
        showSubscriptionRequiredModal(test.programType || getProgramType());
    }

    let selectedUsmleTagIds = [];

    async function loadSubjectTests(subjectId, subjectName, subjectDescription = '', options = {}) {
        currentSubjectId = subjectId;
        currentSubjectName = subjectName;
        currentSubjectDescription = subjectDescription;

        try {
            let url = `${API_URL}/tests/subjects/${subjectId}/tests`;
            const params = [];
            const tagIds = options.tagIds || selectedUsmleTagIds;
            if (getProgramType() === 'usmle' && tagIds && tagIds.length) {
                params.push(`tagIds=${encodeURIComponent(tagIds.join(','))}`);
            }
            if (getProgramType() === 'usmle') {
                if (!hasActiveUsmleSubscription()) params.push('free=true');
            } else if (currentToken && !hasActiveSubscription()) {
                params.push('free=true');
            }
            if (params.length) url += `?${params.join('&')}`;
            const response = await fetch(url, {
                headers: currentToken ? { 'Authorization': `Bearer ${currentToken}` } : {}
            });
            const tests = await response.json();
            subjectTestsCache = Array.isArray(tests) ? tests : [];

            if (currentToken && subjectTestsCache.length) {
                try {
                    const favRes = await fetch(`${API_URL}/catalog-favorites`, {
                        headers: { Authorization: `Bearer ${currentToken}` }
                    });
                    if (favRes.ok) {
                        const favData = await favRes.json();
                        const favTests = new Set((favData.testIds || []).map(Number));
                        const favSubjects = new Set((favData.subjectIds || []).map(Number));
                        subjectTestsCache.forEach((t) => { t.isFavorite = favTests.has(Number(t.id)); });
                        const subjStar = document.getElementById('subjectFavoriteBtn');
                        if (subjStar) {
                            subjStar.classList.toggle('is-on', favSubjects.has(Number(subjectId)));
                            subjStar.style.display = '';
                            subjStar.onclick = (e) => {
                                e.preventDefault();
                                toggleSubjectCatalogFavorite(subjectId, subjStar);
                            };
                        }
                    }
                } catch (_) { /* ignore */ }
            }

            const subjectNameEl = document.getElementById('subjectName');
            if (subjectNameEl) {
                subjectNameEl.textContent = decodeURIComponent(subjectName || '');
            }

            const descEl = document.getElementById('subjectDescription');
            if (descEl) {
                descEl.textContent = decodeURIComponent(subjectDescription || '') || 'Выберите тест для прохождения. Каждый тест можно настроить под свои потребности.';
            }

            const container = document.getElementById('testsList');
            if (container) {
                if (subjectTestsCache.length === 0) {
                    container.innerHTML = '<p style="text-align: center; color: var(--text-secondary); padding: 3rem;">Тесты по данному предмету пока не добавлены</p>';
                } else {
                    container.innerHTML = subjectTestsCache.map((test, index) => renderTestCard(test, index)).join('');
                }
            }
        } catch (error) {
            console.error('Ошибка загрузки тестов:', error);
            showNotification('Ошибка загрузки тестов', 'error');
        }
    }

    async function loadUsmleTagFilters(containerId) {
        const el = document.getElementById(containerId || 'usmleTagFilters');
        if (!el) return;
        try {
            const response = await fetch(`${API_URL}/tests/usmle/tags`, {
                headers: currentToken ? { Authorization: `Bearer ${currentToken}` } : {}
            });
            const tags = await response.json();
            if (!Array.isArray(tags) || !tags.length) {
                el.innerHTML = '<p style="color: var(--text-muted); font-size: 0.9rem;">Теги пока не добавлены</p>';
                return;
            }
            el.innerHTML = `
                <div class="usmle-tags-label">Фильтр по тегам</div>
                <div class="usmle-tags-list">
                    ${tags.map((t) => `
                        <button type="button" class="usmle-tag-chip${selectedUsmleTagIds.includes(t.id) ? ' active' : ''}"
                            data-tag-id="${t.id}" onclick="toggleUsmleTag(${t.id})">${t.name}</button>
                    `).join('')}
                </div>
                <button type="button" class="btn btn-secondary btn-sm" style="margin-top:0.5rem;" onclick="clearUsmleTags()">Сбросить теги</button>
            `;
        } catch (e) {
            console.error('loadUsmleTagFilters', e);
        }
    }

    function toggleUsmleTag(tagId) {
        const id = Number(tagId);
        if (selectedUsmleTagIds.includes(id)) {
            selectedUsmleTagIds = selectedUsmleTagIds.filter((x) => x !== id);
        } else {
            selectedUsmleTagIds = [...selectedUsmleTagIds, id];
        }
        loadUsmleTagFilters();
        if (currentSubjectId) {
            loadSubjectTests(currentSubjectId, currentSubjectName, currentSubjectDescription, {
                tagIds: selectedUsmleTagIds
            });
        }
    }

    function clearUsmleTags() {
        selectedUsmleTagIds = [];
        loadUsmleTagFilters();
        if (currentSubjectId) {
            loadSubjectTests(currentSubjectId, currentSubjectName, currentSubjectDescription);
        }
    }

    // Загрузка тестов для главной страницы
    async function loadHomepageTests() {
        const container = document.getElementById('latestTestsList');
        const section = document.getElementById('latestTests');
        
        if (!container || !section) return;

        try {
            let url = `${API_URL}/tests/latest`;
        console.log('Fetching homepage tests from', url);
            
            if (!hasActiveSubscription()) {
                url += '?free=true';
            }

            const response = await fetch(url, {
                headers: currentToken ? { 'Authorization': `Bearer ${currentToken}` } : {}
            });
            if (!response.ok) throw new Error('Failed to fetch tests');
            
            const tests = await response.json();
            subjectTestsCache = Array.isArray(tests) ? tests : [];

            if (subjectTestsCache.length > 0) {
            console.log('Displaying', subjectTestsCache.length, 'tests on homepage');
                container.innerHTML = subjectTestsCache.map((test, index) => renderTestCard(test, index)).join('');
                section.style.display = 'block';
            } else {
                section.style.display = 'none';
            }
        } catch (error) {
            console.error('Ошибка загрузки тестов на главной:', error);
            section.style.display = 'none';
        }
    }

    let homeEventPromoTimerId = null;
    let homeEventPromoData = null;

    function formatEventCountdown(ms) {
        if (!Number.isFinite(ms) || ms <= 0) return '00:00:00';
        const total = Math.floor(ms / 1000);
        const d = Math.floor(total / 86400);
        const h = Math.floor((total % 86400) / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        const pad = (n) => String(n).padStart(2, '0');
        if (d > 0) return `${d}д ${pad(h)}:${pad(m)}:${pad(s)}`;
        return `${pad(h)}:${pad(m)}:${pad(s)}`;
    }

    function hideHomepageEventPromo() {
        const section = document.getElementById('homeEventPromo');
        if (section) section.hidden = true;
        document.getElementById('homeHero')?.classList.remove('has-event-promo');
        if (homeEventPromoTimerId) {
            clearInterval(homeEventPromoTimerId);
            homeEventPromoTimerId = null;
        }
        homeEventPromoData = null;
    }

    function setHomepageEventBtnActive(active) {
        const btn = document.getElementById('homeEventBtn');
        const rulesLink = document.getElementById('homeEventRulesLink');
        if (rulesLink) {
            rulesLink.hidden = false;
            rulesLink.setAttribute('href', '/event#rules');
        }
        if (!btn) return;
        if (active) {
            btn.classList.remove('is-disabled');
            btn.removeAttribute('aria-disabled');
            btn.setAttribute('href', '/event#rating');
            btn.textContent = 'Рейтинг и правила';
            btn.tabIndex = 0;
            if (rulesLink) rulesLink.hidden = true;
        } else {
            btn.classList.add('is-disabled');
            btn.setAttribute('aria-disabled', 'true');
            btn.removeAttribute('href');
            btn.textContent = 'Перейти к ивенту';
            btn.tabIndex = -1;
        }
    }

    function tickHomepageEventPromo() {
        const event = homeEventPromoData;
        if (!event) return hideHomepageEventPromo();

        const now = Date.now();
        const start = new Date(event.startsAt).getTime();
        const end = new Date(event.endsAt).getTime();
        const badge = document.getElementById('homeEventBadge');
        const lead = document.getElementById('homeEventLead');
        const timerBox = document.getElementById('homeEventTimer');
        const timerLabel = document.getElementById('homeEventTimerLabel');
        const timerValue = document.getElementById('homeEventTimerValue');
        const DAY_MS = 24 * 60 * 60 * 1000;

        if (now >= end) {
            hideHomepageEventPromo();
            return;
        }

        if (now < start) {
            setHomepageEventBtnActive(false);
            if (badge) {
                badge.textContent = 'Скоро';
                badge.classList.remove('is-live');
            }
            if (lead) {
                lead.textContent = 'На STUD.KG создан ивент — готовьтесь решать уникальные вопросы';
            }
            const msToStart = start - now;
            if (msToStart <= DAY_MS) {
                if (timerBox) timerBox.hidden = false;
                if (timerLabel) timerLabel.textContent = 'До начала';
                if (timerValue) timerValue.textContent = formatEventCountdown(msToStart);
            } else {
                if (timerBox) timerBox.hidden = true;
                if (lead) {
                    const startLabel = new Date(event.startsAt).toLocaleString('ru-RU', {
                        day: 'numeric',
                        month: 'long',
                        hour: '2-digit',
                        minute: '2-digit',
                        timeZone: 'Asia/Bishkek'
                    });
                    lead.textContent = `Ивент создан. Старт: ${startLabel} (Бишкек)`;
                }
            }
            return;
        }

        // Идёт
        setHomepageEventBtnActive(true);
        if (badge) {
            badge.textContent = 'Идёт сейчас';
            badge.classList.add('is-live');
        }
        if (lead) {
            lead.textContent = 'Конкурс уже идёт — очки за уникальные правильные ответы во время ивента';
        }
        if (timerBox) timerBox.hidden = false;
        if (timerLabel) timerLabel.textContent = 'До завершения';
        if (timerValue) timerValue.textContent = formatEventCountdown(end - now);
    }

    async function loadHomepageEventPromo() {
        const section = document.getElementById('homeEventPromo');
        if (!section) return;

        try {
            const response = await fetch(`${API_URL}/events/current`);
            if (!response.ok) {
                hideHomepageEventPromo();
                return;
            }
            const data = await response.json().catch(() => ({}));
            const event = data.event;
            if (!event || event.status === 'ended') {
                hideHomepageEventPromo();
                return;
            }

            homeEventPromoData = event;
            const titleEl = document.getElementById('homeEventTitle');
            if (titleEl) titleEl.textContent = event.title || 'Ивент STUD.KG';
            section.hidden = false;
            document.getElementById('homeHero')?.classList.add('has-event-promo');
            tickHomepageEventPromo();
            if (homeEventPromoTimerId) clearInterval(homeEventPromoTimerId);
            homeEventPromoTimerId = setInterval(tickHomepageEventPromo, 1000);
        } catch (e) {
            console.warn('homepage event promo:', e);
            hideHomepageEventPromo();
        }
    }

    // Динамическая статистика для главной страницы
    async function loadHomepageStats() {
        const statQuestions = document.getElementById('homeStatQuestions');
        const statSubjects = document.getElementById('homeStatSubjects');
        const statTests = document.getElementById('homeStatTests');

        if (!statQuestions || !statSubjects || !statTests) return;

        try {
            const response = await fetch(`${API_URL}/platform`);
            if (!response.ok) {
                throw new Error('Ошибка загрузки статистики платформы');
            }

            const data = await response.json();
            statQuestions.textContent = `${data.questionsCount || 0}+`;
            statSubjects.textContent = `${data.subjectsCount || 0}+`;
            statTests.textContent = `${data.testsCount || 0}+`;
        } catch (error) {
            console.error('Ошибка загрузки статистики главной страницы:', error);
            // Фолбэк при ошибке API
            statQuestions.textContent = '0+';
            statSubjects.textContent = '0+';
            statTests.textContent = '0+';
        }
    }

    let currentTestId = null;
    let currentTestQuestionCount = 0;

    async function loadTestSettings(testId, testName, questionCount = 0) {
        currentTestId = parseInt(testId, 10);
        let total = parseInt(questionCount, 10);
        if (!Number.isFinite(total)) total = 0;

        try {
            const headers = {};
            if (currentToken) headers['Authorization'] = `Bearer ${currentToken}`;
            const cached = subjectTestsCache.find((t) => Number(t.id) === Number(currentTestId));
            let test = cached || null;
            if (!test || test.isFree == null || !test.programType) {
                const testResponse = await fetch(`${API_URL}/tests/tests/${currentTestId}`, { headers });
                if (testResponse.status === 401 || testResponse.status === 403) {
                    let programHint = getProgramType();
                    let reason = '';
                    try {
                        const errBody = await testResponse.json();
                        reason = errBody.error || '';
                        if (errBody.programType === 'usmle' || errBody.code === 'USMLE_SUBSCRIPTION_REQUIRED'
                            || String(errBody.error || '').toLowerCase().includes('usmle')) {
                            programHint = 'usmle';
                        }
                    } catch (_) { /* ignore */ }
                    if (!(await showSubscriptionRequiredModal(programHint, reason))) return;
                    setTimeout(() => {
                        if (document.referrer && document.referrer.includes(window.location.origin)) {
                            history.back();
                        } else {
                            window.location.href = programHint === 'usmle' ? '/usmle' : '/tests';
                        }
                    }, 300);
                    return;
                }
                if (testResponse.ok) {
                    test = await testResponse.json();
                }
            }
            if (test && !canAccessTest(test)) {
                if (!(await showSubscriptionRequiredModal(test.programType || getProgramType()))) return;
                setTimeout(() => {
                    if (document.referrer && document.referrer.includes(window.location.origin)) {
                        history.back();
                    } else {
                        window.location.href = (test.programType || getProgramType()) === 'usmle' ? '/usmle' : '/tests';
                    }
                }, 300);
                return;
            }
        } catch (e) {
            console.error('Ошибка проверки доступа к тесту:', e);
        }

        const testNameEl = document.getElementById('testName');
        if (testNameEl) {
            let displayName = testName || '';
            try {
                displayName = decodeURIComponent(displayName);
            } catch (e) {
                /* уже обычная строка */
            }
            testNameEl.textContent = displayName;
        }

        let unsolved = total;
        let solved = 0;
        let correct = 0;
        let incorrect = 0;
        let favorites = 0;

        try {
            const headers = {};
            if (currentUser && currentToken) {
                headers['Authorization'] = `Bearer ${currentToken}`;
            }
            const progressRes = await fetch(`${API_URL}/tests/tests/${testId}/progress`, { headers });
            if (progressRes.ok) {
                const p = await progressRes.json();
                total = typeof p.totalQuestions === 'number' ? p.totalQuestions : total;
                unsolved = p.unsolved ?? 0;
                solved = p.solved ?? 0;
                correct = p.correct ?? 0;
                incorrect = p.incorrect ?? 0;
                favorites = p.favorites ?? 0;
            }
        } catch (e) {
            console.error('Ошибка загрузки прогресса по тесту:', e);
        }

        currentTestQuestionCount = total;

        const questionCountInput = document.getElementById('questionCount');
        if (questionCountInput && total > 0) {
            questionCountInput.max = total;
            const prev = parseInt(questionCountInput.value, 10);
            const fallback = Math.min(10, total);
            if (!Number.isFinite(prev) || prev < 1) {
                questionCountInput.value = fallback;
            } else {
                questionCountInput.value = Math.min(prev, total);
            }
        }

        const maxBadge = document.getElementById('questionCountMax');
        if (maxBadge) maxBadge.textContent = `макс. ${total}`;
        const totalAvailableCount = document.getElementById('totalAvailableCount');
        if (totalAvailableCount) totalAvailableCount.textContent = `всего доступно: ${total}`;
        const modeAllCount = document.getElementById('modeAllCount');
        if (modeAllCount) modeAllCount.textContent = String(total);
        const modeUnsolvedCount = document.getElementById('modeUnsolvedCount');
        if (modeUnsolvedCount) modeUnsolvedCount.textContent = String(unsolved);
        const modeSolvedCount = document.getElementById('modeSolvedCount');
        if (modeSolvedCount) modeSolvedCount.textContent = String(solved);
        const modeIncorrectCount = document.getElementById('modeIncorrectCount');
        if (modeIncorrectCount) modeIncorrectCount.textContent = String(incorrect);
        const modeCorrectCount = document.getElementById('modeCorrectCount');
        if (modeCorrectCount) modeCorrectCount.textContent = String(correct);
        const modeFavoritesCount = document.getElementById('modeFavoritesCount');
        if (modeFavoritesCount) modeFavoritesCount.textContent = String(favorites);
    }

    /** Урезаем payload в sessionStorage — меньше зависаний при старте теста */
    function leanQuestionsForStorage(questions) {
        return (questions || []).map((q) => ({
            id: q.id,
            text: q.text,
            imageUrl: q.imageUrl || null,
            imageUrls: q.imageUrls || null,
            explanation: q.explanation || null,
            explanationImageUrl: q.explanationImageUrl || null,
            explanationImageUrls: q.explanationImageUrls || null,
            Answers: (q.Answers || []).map((a) => ({
                id: a.id,
                text: a.text,
                isCorrect: a.isCorrect,
                imageUrl: a.imageUrl || null,
                imageUrls: a.imageUrls || null
            })),
            Tags: (q.Tags || []).map((t) => ({
                id: t.id,
                name: t.name
            }))
        }));
    }

    async function startTest() {
        let testMeta = subjectTestsCache.find((t) => Number(t.id) === Number(currentTestId)) || null;
        try {
            if (!testMeta) {
                const headers = {};
                if (currentToken) headers['Authorization'] = `Bearer ${currentToken}`;
                const testResponse = await fetch(`${API_URL}/tests/tests/${currentTestId}`, { headers });
                if (testResponse.status === 401 || testResponse.status === 403) {
                    let programHint = getProgramType();
                    let reason = '';
                    try {
                        const errBody = await testResponse.json();
                        reason = errBody.error || '';
                        if (errBody.programType === 'usmle' || errBody.code === 'USMLE_SUBSCRIPTION_REQUIRED'
                            || String(errBody.error || '').toLowerCase().includes('usmle')) {
                            programHint = 'usmle';
                        }
                    } catch (_) { /* ignore */ }
                    showSubscriptionRequiredModal(programHint, reason);
                    return;
                }
                if (testResponse.ok) {
                    testMeta = await testResponse.json();
                }
            }
        } catch (error) {
            console.error('Ошибка проверки теста:', error);
        }

        if (!testMeta || !canAccessTest(testMeta)) {
            showSubscriptionRequiredModal(testMeta?.programType || getProgramType());
            return;
        }

        const selectedTestMode = document.getElementById('testMode')?.value || 'standard';
        const instantMode = selectedTestMode === 'instant';
        let questionCount = parseInt(document.getElementById('questionCount')?.value || '10', 10);
        if (!Number.isFinite(questionCount) || questionCount < 1) {
            questionCount = 10;
        }
        if (currentTestQuestionCount > 0) {
            questionCount = Math.min(questionCount, currentTestQuestionCount);
        }
        const randomizeAnswers = document.getElementById('randomizeAnswers')?.checked || false;
        const useTimer = instantMode ? false : (document.getElementById('useTimer')?.checked || false);
        const timerMinutes = parseInt(document.getElementById('timerMinutes')?.value || '30') || 30;

        const modeRadio = document.querySelector('input[name="questionMode"]:checked');
        const mode = modeRadio?.value || 'unsolved';
        const questionFilters = {
            all: mode === 'all',
            unsolved: mode === 'unsolved',
            solved: mode === 'solved',
            correct: mode === 'correct',
            incorrect: mode === 'incorrect',
            favorites: mode === 'favorites'
        };

        try {
            const headers = {
                'Content-Type': 'application/json'
            };

            // Добавляем токен только если пользователь авторизован
            if (currentUser && currentToken) {
                headers['Authorization'] = `Bearer ${currentToken}`;
            }

            const response = await fetch(`${API_URL}/tests/tests/${currentTestId}/questions`, {
                method: 'POST',
                headers: headers,
                body: JSON.stringify({
                    questionCount,
                    randomizeAnswers,
                    instantFeedbackMode: instantMode,
                    questionFilters
                })
            });

            if (!response.ok) {
                let errMsg = 'Ошибка загрузки вопросов';
                try {
                    const errBody = await response.json();
                    if (errBody.error) errMsg = errBody.error;
                    if (response.status === 401 || response.status === 403) {
                        showSubscriptionRequiredModal(
                            String(errMsg).toLowerCase().includes('usmle') ? 'usmle' : getProgramType(),
                            errMsg
                        );
                        return;
                    }
                } catch (e) { /* ignore */ }
                throw new Error(errMsg);
            }

            currentQuestions = await response.json();

            // Проверяем, что вопросы получены
            if (!currentQuestions || currentQuestions.length === 0) {
                showNotification('Ошибка: вопросы не найдены для этого теста', 'error');
                return;
            }

            console.log(`Загружено вопросов: ${currentQuestions.length}`);
            _usmleQnavFlagsLen = -1;
            _usmleQnavFlagsCache = null;
            currentAnswers = {};
            currentQuestionIndex = 0;
            instantFeedbackMode = instantMode;
            instantFeedbackLockedQuestions = {};
            testStartTime = Date.now();
            questionTimes = {};
            _questionViewStart = Date.now();

            // Новый запуск — не подтягивать ответы/индекс прошлой сессии (иначе «решённые/правильные»
            // сразу уводят в разбор через stale testSessionProgress).
            try { sessionStorage.removeItem('testSessionProgress'); } catch (_) { /* ignore */ }

            // Сохраняем данные теста в sessionStorage для загрузки на странице теста
            sessionStorage.setItem('testData', JSON.stringify({
                testId: currentTestId,
                questions: leanQuestionsForStorage(currentQuestions),
                answers: currentAnswers,
                questionIndex: currentQuestionIndex,
                startTime: testStartTime,
                timer: useTimer ? timerMinutes * 60 : null,
                instantFeedbackMode: instantMode,
                instantFeedbackLockedQuestions,
                programType: testMeta.programType || getProgramType()
            }));

            rememberLastStudy({
                href: `/test-settings?id=${encodeURIComponent(currentTestId)}`,
                title: testMeta?.name || document.getElementById('testName')?.textContent || 'Последний тест'
            });

            // Переходим на страницу теста
            window.location.href = '/test';
        } catch (error) {
            console.error('Ошибка начала теста:', error);
            showNotification(error.message || 'Ошибка загрузки теста', 'error');
        }
    }

    function startTimer(seconds) {
        const timerDisplayEl = document.getElementById('timerDisplay');
        const usmleTimerDisplayEl = document.getElementById('usmleTbTimerDisplay');
        const timerEl = document.getElementById('testTimer');
        const usmleTimerEl = document.getElementById('usmleTbTimer');
        const showUniTimer = !isUsmleTestSession();

        if (timerEl) {
            if (showUniTimer) {
                timerEl.style.display = 'flex';
                timerEl.hidden = false;
            } else {
                timerEl.style.display = 'none';
                timerEl.hidden = true;
            }
        }
        if (usmleTimerEl) {
            // В USMLE таймер блока в футере; верхний countdown скрыт
            usmleTimerEl.style.display = 'none';
            usmleTimerEl.hidden = true;
        }

        if (!timerDisplayEl && !usmleTimerDisplayEl) {
            console.warn('Элементы таймера не найдены на странице');
            return;
        }

        let timeLeft = seconds;

        const updateTimer = () => {
            const minutes = Math.floor(timeLeft / 60);
            const secs = timeLeft % 60;
            const newText = `${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;

            if (timerDisplayEl && timerDisplayEl.textContent !== newText) {
                timerDisplayEl.textContent = newText;
            }
            if (usmleTimerDisplayEl && usmleTimerDisplayEl.textContent !== newText) {
                usmleTimerDisplayEl.textContent = newText;
            }

            if (timeLeft <= 0) {
                if (testTimer) {
                    clearInterval(testTimer);
                }
                finishTest();
                showNotification('Время вышло!', 'error');
            } else {
                timeLeft--;
            }
        };

        if (testTimer) {
            clearInterval(testTimer);
        }

        updateTimer();
        testTimer = setInterval(updateTimer, 1000);
    }

    const usmleLinked = () => window.UsmleLinkedQuestion || {};

    function parseUsmleLinkedQuestionText(text) {
        const fn = usmleLinked().parseUsmleLinkedQuestionText;
        return fn ? fn(text) : { isLinked: false, vignette: null, questionText: String(text || '').trim() };
    }

    function renderUsmleQuestionBodyHtml(text, options) {
        const fn = usmleLinked().renderUsmleQuestionBodyHtml;
        if (fn) return fn(text, options);
        return `<h3 class="question-text">${escapeHtmlStr(String(text || '')).replace(/\n/g, '<br>')}</h3>`;
    }

    // ── Медицинский глоссарий: авто-ссылки в тексте ──
    let _medicalKeywordsCache = null;
    let _medicalKeywordsLoading = false;

    async function loadMedicalKeywords() {
        if (_medicalKeywordsCache !== null) return _medicalKeywordsCache;
        if (_medicalKeywordsLoading) return [];
        _medicalKeywordsLoading = true;
        try {
            const resp = await fetch('/api/medical-images/keywords');
            if (!resp.ok) return [];
            _medicalKeywordsCache = await resp.json();
        } catch { _medicalKeywordsCache = []; }
        _medicalKeywordsLoading = false;
        return _medicalKeywordsCache;
    }

    function linkifyMedicalTerms(html, keywords) {
        if (!keywords || !keywords.length) return html;
        // Сортируем один раз и кэшируем
        if (!keywords.__sortedByLen) {
            keywords.__sortedByLen = [...keywords].sort((a, b) => b.keyword.length - a.keyword.length);
        }
        const sorted = keywords.__sortedByLen;
        let result = html;
        for (const { keyword, imageUrl, imageUrls, videoUrl, title, id, mediaType } of sorted) {
            if (!keyword) continue;
            const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            // Только целые слова; не трогаем уже созданные <a>
            const re = new RegExp(`(?![^<]*>)(?<!</?a\\b[^>]*>)(?<![\\w])(${escaped})(?![\\w])`, 'gi');
            result = result.replace(re, (match) => {
                const urls = normalizeImageUrls(imageUrls && imageUrls.length ? imageUrls : imageUrl);
                const safeUrl = String(urls[0] || imageUrl || '').replace(/"/g, '&quot;');
                const safeUrls = JSON.stringify(urls).replace(/"/g, '&quot;');
                const safeVideo = String(videoUrl || '').replace(/"/g, '&quot;');
                const safeTitle = String(title || match).replace(/"/g, '&quot;');
                const safeType = String(mediaType || (videoUrl ? 'video' : 'image')).replace(/"/g, '&quot;');
                return `<a href="#" class="medical-term-link" data-medical-id="${id}" data-img-url="${safeUrl}" data-img-urls="${safeUrls}" data-video-url="${safeVideo}" data-media-type="${safeType}" data-img-title="${safeTitle}" onclick="openMedicalImagePopup(event,this)" title="${safeTitle}">${match}</a>`;
            });
        }
        return result;
    }

    function closeImageLightbox() {
        const popup = document.getElementById('imageLightbox');
        if (popup) popup.remove();
        document.removeEventListener('keydown', onImageLightboxKeydown);
    }

    function onImageLightboxKeydown(e) {
        if (e.key === 'Escape') closeImageLightbox();
    }

    function getMedicalVideoEmbedHtml(videoUrl) {
        const url = String(videoUrl || '').trim();
        if (!url) return '';
        // Загруженные с устройства файлы и прямые video URL
        if (url.startsWith('/uploads/') || /\.(mp4|webm|ogg|mov|m4v)(\?|$)/i.test(url)) {
            return `<video class="image-lightbox-video-file" src="${escapeHtmlStr(url)}" controls playsinline preload="metadata"></video>`;
        }
        let yt = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{6,})/i);
        if (yt) {
            const id = yt[1];
            return `<div class="image-lightbox-video-wrap"><iframe class="image-lightbox-video" src="https://www.youtube.com/embed/${id}?rel=0" title="Video" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe></div>`;
        }
        let vimeo = url.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
        if (vimeo) {
            return `<div class="image-lightbox-video-wrap"><iframe class="image-lightbox-video" src="https://player.vimeo.com/video/${vimeo[1]}" title="Video" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe></div>`;
        }
        return `<p class="image-lightbox-video-fallback"><a href="${escapeHtmlStr(url)}" target="_blank" rel="noopener noreferrer">Открыть видео</a></p>`;
    }

    function openImageLightbox(imgUrl, title = '', videoUrl = '', imgUrls = null) {
        const urls = normalizeImageUrls(imgUrls != null ? imgUrls : imgUrl);
        const video = String(videoUrl || '').trim();
        if (!urls.length && !video) return;
        closeImageLightbox();

        const imagesHtml = urls.map((url, index) => {
            const secondary = video || index > 0 ? ' image-lightbox-img--secondary' : '';
            const alt = urls.length > 1
                ? `${title || 'Изображение'} ${index + 1}`
                : (title || 'Изображение');
            return `<img class="image-lightbox-img${secondary}" src="${escapeHtmlStr(url)}" alt="${escapeHtmlStr(alt)}">`;
        }).join('');

        const mediaHtml = video
            ? `${getMedicalVideoEmbedHtml(video)}${imagesHtml}`
            : imagesHtml;

        const popup = document.createElement('div');
        popup.id = 'imageLightbox';
        popup.className = 'image-lightbox';
        popup.setAttribute('role', 'dialog');
        popup.setAttribute('aria-modal', 'true');
        popup.innerHTML = `
            <button type="button" class="image-lightbox-close" aria-label="Закрыть">&times;</button>
            <div class="image-lightbox-inner">
                ${title ? `<h3 class="image-lightbox-title">${escapeHtmlStr(title)}</h3>` : ''}
                ${mediaHtml}
            </div>
        `;
        popup.addEventListener('click', (ev) => {
            if (ev.target === popup || ev.target.classList.contains('image-lightbox-close')) {
                closeImageLightbox();
            }
        });
        document.body.appendChild(popup);
        document.addEventListener('keydown', onImageLightboxKeydown);
    }

    window.openImageLightbox = openImageLightbox;
    window.closeImageLightbox = closeImageLightbox;

    window.openMedicalImagePopup = function(e, el) {
        e.preventDefault();
        e.stopPropagation();
        let urls = null;
        try {
            if (el.dataset.imgUrls) urls = JSON.parse(el.dataset.imgUrls);
        } catch (_) { /* ignore */ }
        if (!urls || !urls.length) urls = el.dataset.imgUrl || '';
        openImageLightbox(el.dataset.imgUrl || '', el.dataset.imgTitle || '', el.dataset.videoUrl || '', urls);
    };

    function isZoomableContentImage(img) {
        if (!img || img.tagName !== 'IMG') return false;
        if (img.closest('.image-lightbox, .nav-brand, header .logo, .admin-sidebar, button, a.btn')) return false;
        if (img.classList.contains('image-lightbox-img')) return false;
        return Boolean(
            img.classList.contains('question-image')
            || img.classList.contains('flashcard-image')
            || img.classList.contains('answer-option-image')
            || img.classList.contains('fc-deck-card-img')
            || img.closest('.question-image-wrap, .flashcard-image-wrap, .answer-option-image-wrap, .question-explanation-image-wrap')
        );
    }

    function initImageLightbox() {
        if (window.__imageLightboxBound) return;
        window.__imageLightboxBound = true;
        document.addEventListener('click', (e) => {
            const img = e.target?.closest?.('img');
            if (!isZoomableContentImage(img)) return;
            e.preventDefault();
            e.stopPropagation();
            openImageLightbox(img.currentSrc || img.src, img.alt || '');
        }, true);
    }

    initImageLightbox();

    // Применяем linkify только в USMLE и только к тексту объяснения (описание)
    async function applyMedicalLinkify(root = document) {
        if (getProgramType() !== 'usmle') return;
        const kws = await loadMedicalKeywords();
        if (!kws.length) return;
        const selectors = [
            '.question-explanation-text',
            '.question-explanation-body',
            '.usmle-explanation-body',
            '.usmle-edu-objective-text',
            '.usmle-choice-block',
            '[data-medical-linkify="explanation"]'
        ];
        for (const sel of selectors) {
            root.querySelectorAll?.(sel)?.forEach((el) => {
                if (el.dataset.medicalLinked) return;
                // Не трогаем картинки и подписи к ним — только текстовый блок описания
                if (el.closest('figure, .question-image-wrap, .question-explanation-image-wrap')) return;
                el.dataset.medicalLinked = '1';
                el.innerHTML = linkifyMedicalTerms(el.innerHTML, kws);
            });
        }
        appendMedicalLibrarySections(root);
    }

    function appendMedicalLibrarySections(root = document) {
        const boxes = root.querySelectorAll?.('.question-explanation-box, .usmle-explanation-box');
        if (!boxes || !boxes.length) return;
        boxes.forEach((box) => {
            if (box.querySelector('.usmle-medical-library')) return;
            const links = [...box.querySelectorAll('a.medical-term-link')];
            if (!links.length) return;
            const seen = new Set();
            const items = [];
            links.forEach((a) => {
                const key = String(a.dataset.medicalId || a.dataset.imgTitle || a.textContent || '').trim().toLowerCase();
                if (!key || seen.has(key)) return;
                seen.add(key);
                let urls = [];
                try {
                    if (a.dataset.imgUrls) urls = JSON.parse(a.dataset.imgUrls);
                } catch (_) { /* ignore */ }
                if (!Array.isArray(urls) || !urls.length) {
                    urls = normalizeImageUrls(a.dataset.imgUrl || '');
                }
                items.push({
                    id: a.dataset.medicalId || '',
                    title: a.dataset.imgTitle || a.textContent || '',
                    url: urls[0] || a.dataset.imgUrl || '',
                    urls,
                    videoUrl: a.dataset.videoUrl || '',
                    mediaType: a.dataset.mediaType || ''
                });
            });
            if (!items.length) return;
            const library = document.createElement('div');
            library.className = 'usmle-medical-library';
            library.innerHTML = `
                <div class="usmle-medical-library-title">Medical Library</div>
                <ul class="usmle-medical-library-list">
                    ${items.map((item) => {
                        const photoNote = item.urls.length > 1 ? ` · ${item.urls.length} фото` : '';
                        return `
                        <li>
                            <a href="#" class="usmle-medical-library-link"
                               data-medical-id="${escapeHtmlStr(item.id)}"
                               data-img-url="${String(item.url || '').replace(/"/g, '&quot;')}"
                               data-img-urls="${JSON.stringify(item.urls || []).replace(/"/g, '&quot;')}"
                               data-video-url="${String(item.videoUrl || '').replace(/"/g, '&quot;')}"
                               data-media-type="${String(item.mediaType || '').replace(/"/g, '&quot;')}"
                               data-img-title="${String(item.title || '').replace(/"/g, '&quot;')}"
                               onclick="openMedicalImagePopup(event,this)">
                                <svg class="usmle-medical-library-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                                    ${item.videoUrl
                                        ? '<path d="M8 5v14l11-7L8 5Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>'
                                        : '<path d="M7 3h8l4 4v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.7"/><path d="M15 3v4h4" stroke="currentColor" stroke-width="1.7"/><path d="M9 12h6M9 16h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>'}
                                </svg>
                                <span>${escapeHtmlStr(item.title)}${item.videoUrl ? ' · видео' : ''}${photoNote}</span>
                            </a>
                        </li>
                    `;
                    }).join('')}
                </ul>
            `;
            box.appendChild(library);
        });
    }

    function normalizeImageUrls(value) {
        if (Array.isArray(value)) {
            return [...new Set(value.map(item => String(item || '').trim()).filter(Boolean))];
        }
        if (typeof value !== 'string') return [];
        const trimmed = value.trim();
        if (!trimmed) return [];
        if (trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (Array.isArray(parsed)) {
                    return [...new Set(parsed.map(item => String(item || '').trim()).filter(Boolean))];
                }
            } catch (_) { /* ignore */ }
        }
        return [trimmed];
    }

    function renderImageGalleryHtml(value, altText, extraClass = '') {
        const urls = normalizeImageUrls(value);
        if (!urls.length) return '';
        return urls.map((url, index) => `
            <figure class="${['question-image-wrap', extraClass].filter(Boolean).join(' ')}">
                <img src="${String(url).replace(/"/g, '')}" alt="${escapeHtmlStr(urls.length > 1 ? `${altText} ${index + 1}` : altText)}" class="question-image" loading="lazy" decoding="async">
            </figure>
        `).join('');
    }

    function formatUsmleExplanationHtml(rawText) {
        let text = String(rawText || '').trim();
        if (!text) return '';

        let objective = '';
        const objMatch = text.match(/(?:^|\n)\s*(Educational\s+objective|Образовательная\s+цель)\s*:\s*([\s\S]*)$/i);
        if (objMatch) {
            objective = String(objMatch[2] || '').trim();
            text = text.slice(0, objMatch.index).trim();
        }

        // Пустая строка перед пунктами, начинающимися с "-"
        const ensureBlankBeforeDashes = (chunk) => String(chunk || '')
            .replace(/\r\n/g, '\n')
            .replace(/([^\n])\n([ \t]*[-–—•]\s+)/g, '$1\n\n$2');

        const formatInline = (chunk) => {
            let html = escapeHtmlStr(ensureBlankBeforeDashes(chunk));
            html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
            html = html.replace(/==([^=]+)==/g, '<mark class="usmle-highlight">$1</mark>');
            return html.replace(/\n/g, '<br>');
        };

        const pieces = text.split(/(?=\((?:Choice|Вариант)\s*[A-ZА-Я]\))/i);
        const introParts = [];
        const choiceParts = [];
        pieces.forEach((piece) => {
            const trimmed = String(piece || '').trim();
            if (!trimmed) return;
            if (/^\((?:Choice|Вариант)\s*[A-ZА-Я]\)/i.test(trimmed)) choiceParts.push(trimmed);
            else introParts.push(trimmed);
        });

        let bodyHtml = '';
        if (introParts.length) {
            bodyHtml += `<div class="question-explanation-text usmle-explanation-body">${formatInline(introParts.join('\n\n'))}</div>`;
        }
        if (choiceParts.length) {
            bodyHtml += `<div class="usmle-choice-explanations">${choiceParts.map((part) => {
                const m = part.match(/^\((Choice|Вариант)\s*([A-ZА-Я])\)\s*([\s\S]*)$/i);
                if (!m) {
                    return `<p class="usmle-choice-block">${formatInline(part)}</p>`;
                }
                const label = `(${m[1]} ${String(m[2] || '').toUpperCase()})`;
                const rest = String(m[3] || '').trim();
                return `<p class="usmle-choice-block"><strong class="usmle-choice-label">${escapeHtmlStr(label)}</strong> ${formatInline(rest)}</p>`;
            }).join('')}</div>`;
        }

        const objectiveHtml = objective
            ? `<div class="usmle-edu-objective"><div class="usmle-edu-objective-label"><strong>Educational objective:</strong></div><div class="usmle-edu-objective-text question-explanation-text">${formatInline(objective)}</div></div>`
            : '';

        return bodyHtml + objectiveHtml;
    }

    function renderQuestionExplanationHtml(explanation, explanationImageUrl) {
        const text = String(explanation || '').trim();
        const imgHtml = renderImageGalleryHtml(explanationImageUrl, 'Иллюстрация к объяснению', 'question-explanation-image-wrap');
        if (!text && !imgHtml) return '';

        const isUsmle = getProgramType() === 'usmle';
        const textHtml = text
            ? (isUsmle
                ? formatUsmleExplanationHtml(text)
                : `<div class="question-explanation-text">${escapeHtmlStr(text).replace(/\n/g, '<br>')}</div>`)
            : '';

        return `
            <div class="question-explanation-box${isUsmle ? ' usmle-explanation-box' : ''}" role="note">
                <div class="question-explanation-label">${(isUsmle && getExamUiLang() === 'en') ? 'Explanation' : 'Объяснение'}</div>
                ${textHtml}
                ${imgHtml}
            </div>
        `;
    }

    function getUsmleNavLinkFlags(questions) {
        const flags = (questions || []).map(() => ({ linked: false, start: false, mid: false, end: false }));
        const getKey = usmleLinked().getLinkedClusterKey;
        if (!getKey) return flags;

        let i = 0;
        while (i < questions.length) {
            const key = getKey(questions[i] && questions[i].text);
            if (!key) {
                i += 1;
                continue;
            }
            let j = i + 1;
            while (j < questions.length && getKey(questions[j] && questions[j].text) === key) j += 1;
            if (j - i >= 2) {
                for (let k = i; k < j; k += 1) {
                    flags[k].linked = true;
                    flags[k].start = k === i;
                    flags[k].end = k === j - 1;
                    flags[k].mid = k > i && k < j - 1;
                }
            }
            i = j;
        }
        return flags;
    }

    let _usmleQnavFlagsCache = null;
    let _usmleQnavFlagsLen = -1;
    let _usmleQnavDelegated = false;

    function getCachedUsmleNavLinkFlags(questions) {
        const len = questions?.length || 0;
        if (_usmleQnavFlagsCache && _usmleQnavFlagsLen === len) return _usmleQnavFlagsCache;
        _usmleQnavFlagsCache = getUsmleNavLinkFlags(questions);
        _usmleQnavFlagsLen = len;
        return _usmleQnavFlagsCache;
    }

    function ensureUsmleQnavDelegation() {
        if (_usmleQnavDelegated) return;
        const list = document.getElementById('usmleQuestionNavList');
        if (!list) return;
        _usmleQnavDelegated = true;
        list.addEventListener('click', (e) => {
            const btn = e.target.closest?.('.usmle-qnav-btn');
            if (!btn || !list.contains(btn)) return;
            const idx = parseInt(btn.getAttribute('data-q-index'), 10);
            if (Number.isFinite(idx)) goToQuestion(idx);
        });
    }

    /** Быстрое обновление классов без пересборки всего списка */
    function patchUsmleQuestionNav() {
        const list = document.getElementById('usmleQuestionNavList');
        if (!list || !currentQuestions?.length) return false;
        if (list.children.length !== currentQuestions.length) return false;

        for (let index = 0; index < currentQuestions.length; index++) {
            const q = currentQuestions[index];
            const li = list.children[index];
            if (!li) return false;
            const answered = currentAnswers[q.id] != null;
            const locked = !!(instantFeedbackMode && instantFeedbackLockedQuestions[q.id]);
            const active = index === currentQuestionIndex;
            const isFav = sessionFavoriteIds.has(Number(q.id));

            li.classList.toggle('is-active', active);
            li.classList.toggle('is-answered', answered);
            li.classList.toggle('is-reviewed', locked);
            li.classList.toggle('is-favorite', isFav);

            const btn = li.querySelector('.usmle-qnav-btn');
            if (!btn) continue;
            btn.setAttribute('aria-current', active ? 'true' : 'false');
            btn.title = `Вопрос ${index + 1}${isFav ? ' · флажок' : ''}`;

            let flag = btn.querySelector('.usmle-qnav-flag');
            if (isFav && !flag) {
                btn.insertAdjacentHTML(
                    'beforeend',
                    `<span class="usmle-qnav-flag" title="Отмечено флажком">${favoriteFlagSvg(true)}</span>`
                );
            } else if (!isFav && flag) {
                flag.remove();
            }
        }
        return true;
    }

    let usmleMarkerOn = false;
    let usmleMarkerColor = 'yellow'; // none|yellow|green|cyan|red
    let usmleToolbarBound = false;
    let usmleCalcExpr = '0';
    let usmleFontScale = 1;
    let usmleShortcutsOs = 'windows';

    const USMLE_MARKER_COLORS = {
        none: null,
        yellow: '#ffe566',
        green: '#86efac',
        cyan: '#67e8f9',
        red: '#fca5a5'
    };

    function renderUsmleShortcutKeys(keys, joiner = '+') {
        const parts = [];
        keys.forEach((k, i) => {
            if (i > 0) {
                parts.push(joiner === '+'
                    ? '<span class="uworld-sc-plus">+</span>'
                    : `<span class="uworld-sc-plus">${joiner}</span>`);
            }
            parts.push(`<kbd>${k}</kbd>`);
        });
        return `<span class="uworld-sc-keys">${parts.join('')}</span>`;
    }

    function renderUsmleShortcutRow(keys, label, joiner = '+') {
        return `<div class="uworld-sc-row">${renderUsmleShortcutKeys(keys, joiner)}<span class="uworld-sc-arrow">→</span><span class="uworld-sc-label">${label}</span></div>`;
    }

    function renderUsmleShortcutsBody() {
        const box = document.getElementById('usmleShortcutsBody');
        if (!box) return;
        const mod = usmleShortcutsOs === 'macos' ? '⌥' : 'Alt';
        const left = [
            renderUsmleShortcutRow([mod, 'M'], 'Mark Question'),
            renderUsmleShortcutRow([mod, 'N'], 'Notes'),
            renderUsmleShortcutRow([mod, 'O'], 'Notebook'),
            renderUsmleShortcutRow([mod, 'L'], 'Library'),
            renderUsmleShortcutRow([mod, 'I'], 'Labs'),
            renderUsmleShortcutRow(['0'], 'Highlight Marker - None'),
            renderUsmleShortcutRow(['1'], 'Highlight Marker - Yellow'),
            renderUsmleShortcutRow(['2'], 'Highlight Marker - Green'),
            renderUsmleShortcutRow(['3'], 'Highlight Marker - Cyan'),
            renderUsmleShortcutRow(['4'], 'Highlight Marker - Red')
        ].join('');
        const right = [
            renderUsmleShortcutRow([mod, 'C'], 'Calculator'),
            renderUsmleShortcutRow([mod, 'F'], 'Flashcards'),
            renderUsmleShortcutRow([mod, 'R'], 'Sidebar'),
            renderUsmleShortcutRow([mod, 'S'], 'Split View / Settings'),
            renderUsmleShortcutRow([mod, 'Enter'], 'Submit Choice'),
            renderUsmleShortcutRow(['←'], 'Previous Question'),
            renderUsmleShortcutRow(['→'], 'Next Question'),
            renderUsmleShortcutRow(['F11'], 'Full Screen'),
            renderUsmleShortcutRow(['A', 'B', 'C', 'D', 'E'], 'Choices', ',')
        ].join('');
        box.innerHTML = `<div class="uworld-sc-col">${left}</div><div class="uworld-sc-col">${right}</div>`;
    }

    function setUsmleMarkerColor(colorKey) {
        const key = USMLE_MARKER_COLORS[colorKey] !== undefined ? colorKey : 'yellow';
        usmleMarkerColor = key;
        usmleMarkerOn = key !== 'none';
        document.body.classList.toggle('usmle-marker-on', usmleMarkerOn && usesExamChrome());
        document.documentElement.style.setProperty(
            '--usmle-marker-color',
            USMLE_MARKER_COLORS[key] || '#ffe566'
        );
        updateUsmleToolbarChrome(currentQuestions?.[currentQuestionIndex]);
        syncUsmleMarkerPalette();
        const names = isUsmleTestSession()
            ? {
                none: 'Marker off',
                yellow: 'Marker: Yellow',
                green: 'Marker: Green',
                cyan: 'Marker: Cyan',
                red: 'Marker: Red'
            }
            : {
                none: 'Маркер выкл.',
                yellow: 'Маркер: жёлтый',
                green: 'Маркер: зелёный',
                cyan: 'Маркер: голубой',
                red: 'Маркер: красный'
            };
        showNotification(names[key] || (isUsmleTestSession() ? 'Marker' : 'Маркер'), 'info');
    }

    function syncUsmleMarkerPalette() {
        const palette = document.getElementById('usmleMarkerPalette');
        if (!palette) return;
        const show = usmleMarkerOn && usesExamChrome();
        palette.hidden = !show;
        palette.querySelectorAll('[data-marker-color]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.getAttribute('data-marker-color') === usmleMarkerColor);
        });
    }

    let usmleBlockElapsedTimer = null;

    function formatBlockElapsed(totalSec) {
        const s = Math.max(0, Math.floor(Number(totalSec) || 0));
        const hh = String(Math.floor(s / 3600)).padStart(2, '0');
        const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
        const ss = String(s % 60).padStart(2, '0');
        return `${hh}:${mm}:${ss}`;
    }

    function getUsmleDisplayTestId() {
        const tid = currentTestId || window.currentTestId || '';
        if (tid) return String(tid);
        try {
            const raw = sessionStorage.getItem('testData');
            if (raw) {
                const data = JSON.parse(raw);
                if (data?.testId) return String(data.testId);
                if (data?.startTime) return String(data.startTime).slice(-10);
            }
        } catch (_) { /* ignore */ }
        return testStartTime ? String(testStartTime).slice(-10) : '—';
    }

    function scrollToUsmleMedicalLibrary() {
        const lib = document.querySelector(
            '#questionExplanationSlot .usmle-medical-library, #testContent .usmle-medical-library, .usmle-medical-library'
        );
        if (lib) {
            lib.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            lib.classList.add('usmle-medical-library-flash');
            setTimeout(() => lib.classList.remove('usmle-medical-library-flash'), 1200);
            return;
        }
        showNotification('Medical Library появится в объяснении к вопросу', 'info');
    }

    function updateUsmleSessionFooter() {
        const footer = document.getElementById('usmleSessionFooter');
        if (!footer) return;
        const chrome = usesExamChrome();
        footer.hidden = !chrome;
        document.body.classList.toggle('has-uworld-footer', chrome);
        if (!chrome) {
            if (usmleBlockElapsedTimer) {
                clearInterval(usmleBlockElapsedTimer);
                usmleBlockElapsedTimer = null;
            }
            return;
        }
        const idEl = document.getElementById('usmleSfTestId');
        if (idEl) idEl.textContent = getUsmleDisplayTestId();
        const elapsedEl = document.getElementById('usmleSfElapsed');
        const paint = () => {
            if (!elapsedEl) return;
            const start = testStartTime || Date.now();
            elapsedEl.textContent = formatBlockElapsed((Date.now() - start) / 1000);
        };
        paint();
        if (!usmleBlockElapsedTimer) {
            usmleBlockElapsedTimer = setInterval(paint, 1000);
        }
    }

    function ensureUsmleFooterBound() {
        if (window.__usmleFooterBound) return;
        window.__usmleFooterBound = true;
        document.getElementById('usmleSfLibrary')?.addEventListener('click', () => scrollToUsmleMedicalLibrary());
        document.getElementById('usmleSfNotebook')?.addEventListener('click', () => {
            document.getElementById('usmleTbNotes')?.click();
        });
        document.getElementById('usmleSfFlashcards')?.addEventListener('click', () => {
            showNotification('Flashcards скоро будут доступны', 'info');
        });
        document.getElementById('usmleSfFeedback')?.addEventListener('click', () => {
            document.getElementById('reportQuestionErrorBtn')?.click();
        });
        document.getElementById('usmleSfEnd')?.addEventListener('click', () => finishTest());
    }

    function syncUsmleSessionChrome(isUsmle) {
        const topbar = document.getElementById('usmleSessionTopbar');
        const uniHeader = document.getElementById('uniTestHeader');
        const uniActions = document.getElementById('uniTestActions');
        const favoriteContainer = document.getElementById('favoriteContainer');
        const reportBtn = document.getElementById('reportQuestionErrorBtn');
        // Панель как в USMLE для всех тестов на /test; isUsmle — только язык/мета
        const chrome = usesExamChrome();
        const usmle = !!isUsmle;
        document.body.classList.toggle('usmle-test-session', chrome);
        document.body.classList.toggle('uni-test-session', !chrome);
        document.body.classList.toggle('exam-chrome-ru', chrome && !usmle);
        if (topbar) topbar.hidden = !chrome;
        if (uniHeader) uniHeader.hidden = chrome;
        if (uniActions) uniActions.classList.toggle('is-usmle-hidden', chrome);
        if (favoriteContainer) {
            favoriteContainer.hidden = true;
            favoriteContainer.setAttribute('aria-hidden', 'true');
            favoriteContainer.innerHTML = '';
        }
        if (reportBtn) {
            // Ошибка — через Settings / Feedback в панели
            reportBtn.hidden = true;
            reportBtn.setAttribute('aria-hidden', 'true');
            reportBtn.tabIndex = -1;
        }
        if (chrome) {
            applyExamChromeLocale();
            ensureUsmleToolbarBound();
            ensureUsmleFooterBound();
            updateUsmleSessionFooter();
            const layout = document.getElementById('testSessionLayout');
            const nav = document.getElementById('usmleQuestionNav');
            if (isUsmleQnavMobile()) {
                syncUsmleQnavMenuButton(!!nav?.classList.contains('is-drawer-open'));
            } else {
                syncUsmleQnavMenuButton(!layout?.classList.contains('qnav-collapsed'));
            }
        } else {
            updateUsmleSessionFooter();
        }
    }

    function updateUsmleToolbarChrome(question) {
        if (!usesExamChrome()) return;
        const en = isUsmleTestSession();
        const itemLabel = document.getElementById('usmleTbItemLabel');
        const qidEl = document.getElementById('usmleTbQuestionId');
        const markBtn = document.getElementById('usmleTbMark');
        const markIcon = document.getElementById('usmleTbMarkIcon');
        const prevBtn = document.getElementById('usmleTbPrev');
        const nextBtn = document.getElementById('usmleTbNext');

        if (itemLabel) {
            itemLabel.textContent = en
                ? `Item ${currentQuestionIndex + 1} of ${currentQuestions.length}`
                : `Вопрос ${currentQuestionIndex + 1} из ${currentQuestions.length}`;
        }
        if (qidEl) {
            qidEl.textContent = en
                ? `Question Id: ${question?.id ?? '—'}`
                : `ID вопроса: ${question?.id ?? '—'}`;
        }

        const isFav = question ? sessionFavoriteIds.has(Number(question.id)) : false;
        if (markIcon) markIcon.innerHTML = favoriteFlagSvg(isFav);
        if (markBtn) {
            markBtn.classList.toggle('is-marked', isFav);
            markBtn.dataset.questionId = question?.id != null ? String(question.id) : '';
        }
        if (prevBtn) prevBtn.disabled = currentQuestionIndex <= 0;
        if (nextBtn) {
            const isLast = currentQuestionIndex >= currentQuestions.length - 1;
            nextBtn.disabled = false;
            nextBtn.classList.toggle('is-finish', isLast);
            const label = nextBtn.querySelector('span');
            if (label) {
                label.textContent = en
                    ? (isLast ? 'End' : 'Next')
                    : (isLast ? 'Завершить' : 'Далее');
            }
            nextBtn.title = label?.textContent || '';
        }

        const markerBtn = document.getElementById('usmleTbMarker');
        if (markerBtn) markerBtn.classList.toggle('is-active', usmleMarkerOn);
        document.body.classList.toggle('usmle-marker-on', usmleMarkerOn && usesExamChrome());
        if (USMLE_MARKER_COLORS[usmleMarkerColor]) {
            document.documentElement.style.setProperty('--usmle-marker-color', USMLE_MARKER_COLORS[usmleMarkerColor]);
        }
        syncUsmleMarkerPalette();
        syncUsmleNotesButton(question);
    }

    function getUsmleNotesKey(questionId) {
        return `usmleNote:${questionId}`;
    }

    function loadUsmleNote(questionId) {
        if (window.UsmleAnnotations?.getNotes) {
            return window.UsmleAnnotations.getNotes(questionId);
        }
        try {
            return localStorage.getItem(getUsmleNotesKey(questionId)) || '';
        } catch (_) {
            return '';
        }
    }

    function saveUsmleNote(questionId, text) {
        if (window.UsmleAnnotations?.setNotes) {
            return window.UsmleAnnotations.setNotes(questionId, text);
        }
        try {
            const value = String(text || '');
            if (!value.trim()) localStorage.removeItem(getUsmleNotesKey(questionId));
            else localStorage.setItem(getUsmleNotesKey(questionId), value);
            return true;
        } catch (_) {
            return false;
        }
    }

    function syncUsmleNotesButton(question) {
        const btn = document.getElementById('usmleTbNotes');
        if (!btn) return;
        const has = question?.id != null && (
            window.UsmleAnnotations?.hasNotes?.(question.id) || !!String(loadUsmleNote(question.id) || '').trim()
        );
        btn.classList.toggle('has-note', !!has);
        btn.title = has
            ? (isUsmleTestSession() ? 'Notes (есть заметка)' : 'Заметки (есть заметка)')
            : (isUsmleTestSession() ? 'Notes' : 'Заметки');
    }

    function persistCurrentUsmleNoteFromModal(force) {
        const modal = document.getElementById('usmleNotesModal');
        const ta = document.getElementById('usmleNotesTextarea');
        const boundId = ta?.dataset.questionId;
        if (!ta || boundId == null || boundId === '') return;
        const modalOpen = modal && modal.style.display !== 'none' && window.getComputedStyle(modal).display !== 'none';
        if (!force && !modalOpen) return;
        saveUsmleNote(boundId, ta.value || '');
        const q = currentQuestions?.[currentQuestionIndex];
        if (q) syncUsmleNotesButton(q);
    }

    function reloadUsmleNotesModalIfOpen(question) {
        const modal = document.getElementById('usmleNotesModal');
        const ta = document.getElementById('usmleNotesTextarea');
        if (!modal || !ta || !question) return;
        const modalOpen = modal.style.display !== 'none' && window.getComputedStyle(modal).display !== 'none';
        if (!modalOpen) return;
        ta.dataset.questionId = String(question.id);
        ta.value = loadUsmleNote(question.id);
    }

    function getUsmleHighlightRoot() {
        return document.querySelector('#testContent .question-item') || document.getElementById('testContent');
    }

    function persistUsmleHighlights() {
        const q = currentQuestions?.[currentQuestionIndex];
        if (!q || !usesExamChrome()) return;
        window.UsmleAnnotations?.saveMarksFromRoot?.(q.id, getUsmleHighlightRoot());
    }

    function restoreUsmleHighlights(questionId) {
        if (questionId == null || !usesExamChrome()) return;
        window.UsmleAnnotations?.restoreMarksToRoot?.(questionId, getUsmleHighlightRoot());
    }

    function openUsmleModal(id) {
        const el = document.getElementById(id);
        if (!el) return;
        el.style.display = 'flex';
        document.body.classList.add('usmle-tool-modal-open');
    }

    function closeUsmleModal(id) {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
        const stillOpen = ['usmleShortcutsModal', 'usmleNotesModal', 'usmleCalcModal', 'usmleSettingsModal']
            .some((mid) => {
                const m = document.getElementById(mid);
                return m && m.style.display === 'flex';
            });
        if (!stillOpen) document.body.classList.remove('usmle-tool-modal-open');
    }

    function setUsmleLabBackdrop(open) {
        const backdrop = document.getElementById('usmleLabBackdrop');
        if (!backdrop) return;
        backdrop.hidden = !open;
    }

    function openUsmleLabPanel() {
        const dock = document.getElementById('usmleLabModal');
        const mount = document.getElementById('usmleLabTables');
        if (!dock || !mount) return;
        if (window.UsmleLabValues?.mountLabPanel) {
            window.UsmleLabValues.mountLabPanel(mount);
        }
        dock.hidden = false;
        document.body.classList.add('usmle-lab-open');
        setUsmleLabBackdrop(true);
        const closeBtn = mount.querySelector('[data-lab-close]');
        if (closeBtn && !closeBtn.dataset.bound) {
            closeBtn.dataset.bound = '1';
            closeBtn.addEventListener('click', closeUsmleLabPanel);
        }
    }

    function closeUsmleLabPanel() {
        const dock = document.getElementById('usmleLabModal');
        if (dock) dock.hidden = true;
        document.body.classList.remove('usmle-lab-open');
        setUsmleLabBackdrop(false);
    }

    function ensureUsmleLabTables() {
        const mount = document.getElementById('usmleLabTables');
        if (!mount) return;
        if (window.UsmleLabValues?.mountLabPanel) {
            window.UsmleLabValues.mountLabPanel(mount);
        }
    }

    function ensureUsmleCalcPad() {
        const pad = document.getElementById('usmleCalcPad');
        if (!pad || pad.dataset.ready === '1') return;
        pad.dataset.ready = '1';
        const keys = ['C', '⌫', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '0', '.', '=', ''];
        pad.innerHTML = keys.filter(Boolean).map((k) =>
            `<button type="button" class="uworld-calc-key" data-key="${k}">${k}</button>`
        ).join('');
        pad.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-key]');
            if (!btn) return;
            handleUsmleCalcKey(btn.getAttribute('data-key'));
        });
    }

    function setUsmleCalcDisplay(v) {
        usmleCalcExpr = String(v);
        const display = document.getElementById('usmleCalcDisplay');
        if (display) display.value = usmleCalcExpr;
    }

    function handleUsmleCalcKey(key) {
        if (key === 'C') {
            setUsmleCalcDisplay('0');
            return;
        }
        if (key === '⌫') {
            setUsmleCalcDisplay(usmleCalcExpr.length > 1 ? usmleCalcExpr.slice(0, -1) : '0');
            return;
        }
        if (key === '=') {
            try {
                const expr = usmleCalcExpr
                    .replace(/×/g, '*')
                    .replace(/÷/g, '/')
                    .replace(/−/g, '-')
                    .replace(/%/g, '/100');
                if (!/^[\d.+\-*/() ]+$/.test(expr)) throw new Error('bad');
                // eslint-disable-next-line no-new-func
                const result = Function(`"use strict"; return (${expr})`)();
                setUsmleCalcDisplay(Number.isFinite(result) ? String(Number(result.toPrecision(12))) : 'Error');
            } catch (_) {
                setUsmleCalcDisplay('Error');
            }
            return;
        }
        if (usmleCalcExpr === '0' || usmleCalcExpr === 'Error') {
            setUsmleCalcDisplay(/[\d.]/.test(key) ? key : `0${key}`);
            return;
        }
        setUsmleCalcDisplay(usmleCalcExpr + key);
    }

    function applyUsmleMarkerSelection() {
        if (!usmleMarkerOn || !usesExamChrome()) return;
        const color = USMLE_MARKER_COLORS[usmleMarkerColor];
        if (!color) return;
        const root = getUsmleHighlightRoot();
        const applied = window.UsmleAnnotations?.applyMarkerSelection
            ? window.UsmleAnnotations.applyMarkerSelection(color, root)
            : false;
        if (applied) persistUsmleHighlights();
    }

    function isUsmleMarkerTapMode() {
        return window.matchMedia('(max-width: 900px), (pointer: coarse)').matches;
    }

    function applyUsmleMarkerAtPoint(clientX, clientY) {
        if (!usmleMarkerOn || !usesExamChrome()) return false;
        const color = USMLE_MARKER_COLORS[usmleMarkerColor];
        if (!color) return false;
        const root = getUsmleHighlightRoot();
        const applied = window.UsmleAnnotations?.applyMarkerAtPoint
            ? window.UsmleAnnotations.applyMarkerAtPoint(color, root, clientX, clientY)
            : false;
        if (applied) persistUsmleHighlights();
        return applied;
    }

    function toggleUsmleFullscreen() {
        const root = document.documentElement;
        const req = root.requestFullscreen || root.webkitRequestFullscreen || root.msRequestFullscreen;
        const exit = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
        const active = document.fullscreenElement || document.webkitFullscreenElement;

        if (typeof req !== 'function') {
            const on = document.body.classList.toggle('usmle-immersive');
            document.getElementById('usmleTbFullscreen')?.classList.toggle('is-active', on);
            showNotification(on ? 'Полноэкранный режим' : 'Обычный вид', 'info');
            return;
        }

        if (!active) {
            Promise.resolve(req.call(root)).then(() => {
                document.getElementById('usmleTbFullscreen')?.classList.add('is-active');
            }).catch(() => {
                const on = document.body.classList.toggle('usmle-immersive');
                document.getElementById('usmleTbFullscreen')?.classList.toggle('is-active', on);
            });
        } else if (typeof exit === 'function') {
            Promise.resolve(exit.call(document)).finally(() => {
                document.body.classList.remove('usmle-immersive');
                document.getElementById('usmleTbFullscreen')?.classList.remove('is-active');
            });
        }
    }

    function isUsmleQnavMobile() {
        return window.matchMedia('(max-width: 900px)').matches;
    }

    function syncUsmleQnavMenuButton(open) {
        const btn = document.getElementById('usmleTbMenu');
        if (!btn) return;
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        btn.title = open ? 'Скрыть список вопросов' : 'Открыть список вопросов';
        btn.setAttribute('aria-label', btn.title);
        btn.classList.toggle('is-active', !!open);
    }

    function toggleUsmleQuestionNav() {
        const nav = document.getElementById('usmleQuestionNav');
        const layout = document.getElementById('testSessionLayout');
        if (!nav || !layout) return;

        if (isUsmleQnavMobile()) {
            layout.classList.remove('qnav-collapsed');
            const open = nav.classList.toggle('is-drawer-open');
            layout.classList.toggle('qnav-drawer-open', open);
            syncUsmleQnavMenuButton(open);
            return;
        }

        nav.classList.remove('is-drawer-open');
        layout.classList.remove('qnav-drawer-open');
        const collapsed = layout.classList.toggle('qnav-collapsed');
        syncUsmleQnavMenuButton(!collapsed);
    }

    function closeUsmleQuestionNavDrawer() {
        const nav = document.getElementById('usmleQuestionNav');
        const layout = document.getElementById('testSessionLayout');
        if (!nav) return;
        if (!isUsmleQnavMobile()) return;
        nav.classList.remove('is-drawer-open');
        layout?.classList.remove('qnav-drawer-open');
        syncUsmleQnavMenuButton(false);
    }

    function ensureUsmleToolbarBound() {
        if (usmleToolbarBound) return;
        const topbar = document.getElementById('usmleSessionTopbar');
        if (!topbar) return;
        usmleToolbarBound = true;

        document.getElementById('usmleTbMenu')?.addEventListener('click', () => {
            toggleUsmleQuestionNav();
        });

        document.getElementById('testSessionLayout')?.addEventListener('click', (e) => {
            if (!isUsmleQnavMobile()) return;
            const layout = document.getElementById('testSessionLayout');
            if (!layout?.classList.contains('qnav-drawer-open')) return;
            if (e.target.closest('.usmle-qnav')) return;
            closeUsmleQuestionNavDrawer();
        });

        const qnavMq = window.matchMedia('(max-width: 900px)');
        const onQnavMq = () => {
            if (!document.body.classList.contains('usmle-test-session')) return;
            const layout = document.getElementById('testSessionLayout');
            const nav = document.getElementById('usmleQuestionNav');
            if (qnavMq.matches) {
                layout?.classList.remove('qnav-collapsed');
                closeUsmleQuestionNavDrawer();
            } else {
                nav?.classList.remove('is-drawer-open');
                layout?.classList.remove('qnav-drawer-open');
                syncUsmleQnavMenuButton(!layout?.classList.contains('qnav-collapsed'));
            }
        };
        if (typeof qnavMq.addEventListener === 'function') qnavMq.addEventListener('change', onQnavMq);
        else if (typeof qnavMq.addListener === 'function') qnavMq.addListener(onQnavMq);

        document.getElementById('usmleTbMark')?.addEventListener('click', () => {
            const q = currentQuestions?.[currentQuestionIndex];
            if (q?.id != null) toggleFavorite(q.id);
        });

        document.getElementById('usmleTbPrev')?.addEventListener('click', () => prevQuestion());
        document.getElementById('usmleTbNext')?.addEventListener('click', () => {
            if (currentQuestionIndex >= currentQuestions.length - 1) {
                finishTest();
                return;
            }
            nextQuestion();
        });

        document.getElementById('usmleTbShortcuts')?.addEventListener('click', () => {
            renderUsmleShortcutsBody();
            openUsmleModal('usmleShortcutsModal');
        });
        document.getElementById('usmleShortcutsOsWin')?.addEventListener('click', () => {
            usmleShortcutsOs = 'windows';
            document.getElementById('usmleShortcutsOsWin')?.classList.add('is-active');
            document.getElementById('usmleShortcutsOsMac')?.classList.remove('is-active');
            renderUsmleShortcutsBody();
        });
        document.getElementById('usmleShortcutsOsMac')?.addEventListener('click', () => {
            usmleShortcutsOs = 'macos';
            document.getElementById('usmleShortcutsOsMac')?.classList.add('is-active');
            document.getElementById('usmleShortcutsOsWin')?.classList.remove('is-active');
            renderUsmleShortcutsBody();
        });
        document.getElementById('usmleTbFullscreen')?.addEventListener('click', toggleUsmleFullscreen);
        document.getElementById('usmleTbMarker')?.addEventListener('click', () => {
            if (!usmleMarkerOn || usmleMarkerColor === 'none') {
                setUsmleMarkerColor('yellow');
            } else {
                setUsmleMarkerColor('none');
            }
        });
        document.getElementById('usmleMarkerPalette')?.addEventListener('click', (e) => {
            const swatch = e.target.closest('[data-marker-color]');
            if (!swatch) return;
            setUsmleMarkerColor(swatch.getAttribute('data-marker-color'));
        });
        document.getElementById('usmleLabBackdrop')?.addEventListener('click', closeUsmleLabPanel);
        document.getElementById('usmleTbLab')?.addEventListener('click', () => {
            const dock = document.getElementById('usmleLabModal');
            if (dock && !dock.hidden) {
                closeUsmleLabPanel();
            } else {
                openUsmleLabPanel();
            }
        });
        document.getElementById('usmleTbNotes')?.addEventListener('click', () => {
            const q = currentQuestions?.[currentQuestionIndex];
            const ta = document.getElementById('usmleNotesTextarea');
            if (ta && q) {
                ta.dataset.questionId = String(q.id);
                ta.value = loadUsmleNote(q.id);
            }
            openUsmleModal('usmleNotesModal');
        });
        document.getElementById('usmleTbCalc')?.addEventListener('click', () => {
            ensureUsmleCalcPad();
            setUsmleCalcDisplay('0');
            openUsmleModal('usmleCalcModal');
        });
        document.getElementById('usmleTbSettings')?.addEventListener('click', () => {
            openUsmleModal('usmleSettingsModal');
        });

        ['usmleShortcutsModal', 'usmleNotesModal', 'usmleCalcModal', 'usmleSettingsModal'].forEach((id) => {
            document.getElementById(id)?.addEventListener('click', (e) => {
                if (e.target !== e.currentTarget) return;
                if (id === 'usmleNotesModal') persistCurrentUsmleNoteFromModal(true);
                closeUsmleModal(id);
            });
        });

        document.getElementById('usmleShortcutsModalClose')?.addEventListener('click', () => closeUsmleModal('usmleShortcutsModal'));
        document.getElementById('usmleNotesModalClose')?.addEventListener('click', () => {
            persistCurrentUsmleNoteFromModal(true);
            closeUsmleModal('usmleNotesModal');
        });
        document.getElementById('usmleCalcModalClose')?.addEventListener('click', () => closeUsmleModal('usmleCalcModal'));
        document.getElementById('usmleSettingsModalClose')?.addEventListener('click', () => closeUsmleModal('usmleSettingsModal'));

        const notesTa = document.getElementById('usmleNotesTextarea');
        if (notesTa && !notesTa.dataset.autoSaveBound) {
            notesTa.dataset.autoSaveBound = '1';
            let notesSaveTimer = null;
            notesTa.addEventListener('input', () => {
                clearTimeout(notesSaveTimer);
                notesSaveTimer = setTimeout(() => persistCurrentUsmleNoteFromModal(true), 300);
            });
            notesTa.addEventListener('blur', () => persistCurrentUsmleNoteFromModal(true));
        }

        document.getElementById('usmleNotesSaveBtn')?.addEventListener('click', () => {
            const ta = document.getElementById('usmleNotesTextarea');
            const qid = ta?.dataset.questionId || currentQuestions?.[currentQuestionIndex]?.id;
            if (qid == null || !ta) return;
            if (saveUsmleNote(qid, ta.value || '')) {
                syncUsmleNotesButton(currentQuestions?.[currentQuestionIndex]);
                showNotification('Заметка сохранена', 'success');
                closeUsmleModal('usmleNotesModal');
            } else {
                showNotification('Не удалось сохранить заметку', 'error');
            }
        });

        document.getElementById('usmleSettingsReportBtn')?.addEventListener('click', () => {
            closeUsmleModal('usmleSettingsModal');
            document.getElementById('reportQuestionErrorBtn')?.click();
        });
        document.getElementById('examLangRu')?.addEventListener('click', () => setExamUiLang('ru'));
        document.getElementById('examLangEn')?.addEventListener('click', () => setExamUiLang('en'));
        document.getElementById('usmleSettingsFinishBtn')?.addEventListener('click', () => {
            closeUsmleModal('usmleSettingsModal');
            finishTest();
        });
        document.getElementById('usmleSettingsFontUp')?.addEventListener('click', () => {
            usmleFontScale = Math.min(1.35, usmleFontScale + 0.08);
            document.documentElement.style.setProperty('--usmle-font-scale', String(usmleFontScale));
        });
        document.getElementById('usmleSettingsFontDown')?.addEventListener('click', () => {
            usmleFontScale = Math.max(0.85, usmleFontScale - 0.08);
            document.documentElement.style.setProperty('--usmle-font-scale', String(usmleFontScale));
        });

        document.addEventListener('mouseup', () => {
            if (!usmleMarkerOn || isUsmleMarkerTapMode()) return;
            applyUsmleMarkerSelection();
        });

        if (!window.__usmleMarkerTapBound) {
            window.__usmleMarkerTapBound = true;
            document.addEventListener('click', (e) => {
                if (!usmleMarkerOn || !usesExamChrome() || !isUsmleMarkerTapMode()) return;
                const root = getUsmleHighlightRoot();
                if (!root || !root.contains(e.target)) return;
                if (e.target.closest?.('a, button, input, textarea, .answer-option-letter')) return;
                const marked = applyUsmleMarkerAtPoint(e.clientX, e.clientY);
                if (marked) {
                    e.preventDefault();
                    e.stopPropagation();
                }
            }, true);
        }

        document.addEventListener('fullscreenchange', () => {
            const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
            document.getElementById('usmleTbFullscreen')?.classList.toggle('is-active', on || document.body.classList.contains('usmle-immersive'));
            if (!on) document.body.classList.remove('usmle-immersive');
        });

        window.addEventListener('pagehide', () => {
            persistCurrentUsmleNoteFromModal(true);
            persistUsmleHighlights();
        });
        window.addEventListener('beforeunload', () => {
            persistCurrentUsmleNoteFromModal(true);
            persistUsmleHighlights();
        });

        if (!window.__usmleShortcutKeysBound) {
            window.__usmleShortcutKeysBound = true;
            document.addEventListener('keydown', (e) => {
                if (!usesExamChrome()) return;
                const tag = String(e.target?.tagName || '').toLowerCase();
                if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;

                const key = e.key;
                const code = e.code;
                const alt = e.altKey;

                if (key === 'Escape') {
                    closeUsmleLabPanel();
                    ['usmleShortcutsModal', 'usmleNotesModal', 'usmleCalcModal', 'usmleSettingsModal']
                        .forEach((id) => closeUsmleModal(id));
                    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
                    return;
                }

                if (key === 'F11') {
                    e.preventDefault();
                    toggleUsmleFullscreen();
                    return;
                }

                if (key === 'ArrowRight') {
                    e.preventDefault();
                    if (currentQuestionIndex >= currentQuestions.length - 1) finishTest();
                    else nextQuestion();
                    return;
                }
                if (key === 'ArrowLeft') {
                    e.preventDefault();
                    prevQuestion();
                    return;
                }

                // Marker colors 0-4
                if (!alt && ['0', '1', '2', '3', '4'].includes(key)) {
                    e.preventDefault();
                    const map = { 0: 'none', 1: 'yellow', 2: 'green', 3: 'cyan', 4: 'red' };
                    setUsmleMarkerColor(map[key]);
                    return;
                }

                // Alt + shortcuts (Windows Alt / macOS Option)
                if (alt) {
                    const k = String(key).toLowerCase();
                    if (k === 'm') {
                        e.preventDefault();
                        const q = currentQuestions?.[currentQuestionIndex];
                        if (q?.id != null) toggleFavorite(q.id);
                        return;
                    }
                    if (k === 'n' || k === 'o') {
                        e.preventDefault();
                        document.getElementById('usmleTbNotes')?.click();
                        return;
                    }
                    if (k === 'i' || k === 'l') {
                        e.preventDefault();
                        document.getElementById('usmleTbLab')?.click();
                        return;
                    }
                    if (k === 'c') {
                        e.preventDefault();
                        document.getElementById('usmleTbCalc')?.click();
                        return;
                    }
                    if (k === 'f') {
                        e.preventDefault();
                        window.open('/usmle-flashcards', '_blank', 'noopener');
                        return;
                    }
                    if (k === 'r') {
                        e.preventDefault();
                        document.getElementById('usmleTbMenu')?.click();
                        return;
                    }
                    if (k === 's') {
                        e.preventDefault();
                        document.getElementById('usmleTbSettings')?.click();
                        return;
                    }
                    if (key === 'Enter') {
                        e.preventDefault();
                        // Submit current choice = go next / finish
                        if (currentQuestionIndex >= currentQuestions.length - 1) finishTest();
                        else nextQuestion();
                        return;
                    }
                }

                // A-E choices (without modifiers)
                if (!alt && !e.ctrlKey && !e.metaKey) {
                    const answerIdx = 'abcde'.indexOf(String(key).toLowerCase());
                    if (answerIdx >= 0) {
                        const answers = currentQuestions?.[currentQuestionIndex]?.Answers || [];
                        if (answers[answerIdx]) {
                            e.preventDefault();
                            selectAnswer(answers[answerIdx].id);
                        }
                    }
                }
            });
        }

        ['usmleShortcutsModal', 'usmleNotesModal', 'usmleCalcModal', 'usmleSettingsModal'].forEach((id) => {
            document.getElementById(id)?.addEventListener('click', (e) => {
                if (e.target?.id === id) closeUsmleModal(id);
            });
        });
    }

    function renderUsmleQuestionNav(forceRebuild = false) {
        const nav = document.getElementById('usmleQuestionNav');
        const list = document.getElementById('usmleQuestionNavList');
        const layout = document.getElementById('testSessionLayout');
        if (!nav || !list) return;

        const isUsmle = isUsmleTestSession();
        const chrome = usesExamChrome();
        document.body.classList.toggle('usmle-test-session', chrome);
        if (layout) layout.classList.toggle('has-usmle-qnav', chrome);

        if (!chrome || !currentQuestions || !currentQuestions.length) {
            nav.hidden = true;
            list.innerHTML = '';
            return;
        }

        nav.hidden = false;
        const qnavTitle = nav.querySelector('.usmle-qnav-title');
        if (qnavTitle) qnavTitle.textContent = isUsmle ? 'Items' : 'Вопросы';

        // Частый случай: только смена ответа / активного пункта
        if (!forceRebuild && patchUsmleQuestionNav()) {
            ensureUsmleQnavDelegation();
            return;
        }

        syncUsmleSessionChrome(isUsmle);

        const flags = getCachedUsmleNavLinkFlags(currentQuestions);
        const parts = new Array(currentQuestions.length);
        for (let index = 0; index < currentQuestions.length; index++) {
            const q = currentQuestions[index];
            const f = flags[index] || {};
            const answered = currentAnswers[q.id] != null;
            const locked = !!(instantFeedbackMode && instantFeedbackLockedQuestions[q.id]);
            const active = index === currentQuestionIndex;
            const isFav = sessionFavoriteIds.has(Number(q.id));
            const classes = [
                'usmle-qnav-item',
                active ? 'is-active' : '',
                answered ? 'is-answered' : '',
                locked ? 'is-reviewed' : '',
                isFav ? 'is-favorite' : '',
                f.linked ? 'is-linked' : '',
                f.start ? 'is-linked-start' : '',
                f.mid ? 'is-linked-mid' : '',
                f.end ? 'is-linked-end' : ''
            ].filter(Boolean).join(' ');

            const flagMark = isFav
                ? `<span class="usmle-qnav-flag" title="Отмечено флажком">${favoriteFlagSvg(true)}</span>`
                : '';

            parts[index] = `
                <li class="${classes}">
                    <button type="button" class="usmle-qnav-btn" data-q-index="${index}" aria-current="${active ? 'true' : 'false'}" title="Вопрос ${index + 1}${isFav ? ' · флажок' : ''}">
                        <span class="usmle-qnav-rail" aria-hidden="true">
                            <span class="usmle-qnav-dot"></span>
                        </span>
                        <span class="usmle-qnav-num">${index + 1}</span>
                        ${flagMark}
                    </button>
                </li>
            `;
        }
        list.innerHTML = parts.join('');
        ensureUsmleQnavDelegation();
    }

    function goToQuestion(index) {
        if (!currentQuestions || !currentQuestions.length) return;
        const next = Math.max(0, Math.min(currentQuestions.length - 1, Number(index)));
        if (next === currentQuestionIndex) return;
        persistCurrentUsmleNoteFromModal();
        persistUsmleHighlights();
        currentQuestionIndex = next;
        closeUsmleQuestionNavDrawer();
        showQuestion();
    }

    function refreshQuestionExplanationSlot(question) {
        const slot = document.getElementById('questionExplanationSlot');
        if (!slot || !question) return;
        const show = instantFeedbackMode
            && instantFeedbackLockedQuestions[question.id]
            && (question.explanation || question.explanationImageUrl);
        if (show) {
            slot.innerHTML = renderQuestionExplanationHtml(question.explanation, question.explanationImageUrl);
            slot.hidden = false;
            applyMedicalLinkify();
        } else {
            slot.innerHTML = '';
            slot.hidden = true;
        }
    }

    function showQuestion() {
        // Проверяем, что есть вопросы
        if (!currentQuestions || currentQuestions.length === 0) {
            console.error('Нет вопросов для отображения');
            showNotification('Ошибка: вопросы не загружены', 'error');
            window.location.href = '/tests';
            return;
        }

        if (currentQuestionIndex >= currentQuestions.length) {
            finishTest();
            return;
        }

        const question = currentQuestions[currentQuestionIndex];

        // Сохраняем время на предыдущий просмотренный вопрос
        if (_questionViewStart !== null && _lastViewedQuestionId != null) {
            questionTimes[_lastViewedQuestionId] = (questionTimes[_lastViewedQuestionId] || 0)
                + Math.floor((Date.now() - _questionViewStart) / 1000);
        }
        _lastViewedQuestionId = question.id;
        _questionViewStart = Date.now();

        const progress = ((currentQuestionIndex + 1) / currentQuestions.length) * 100;

        const progressFillEl = document.getElementById('progressFill');
        const progressTextEl = document.getElementById('progressText');
        const content = document.getElementById('testContent');

        if (!content) {
            console.error('Элементы теста не найдены на странице');
            showNotification('Ошибка: элементы теста не найдены', 'error');
            return;
        }

        const isUsmleSession = isUsmleTestSession();
        const examChrome = usesExamChrome();
        if (progressFillEl) progressFillEl.style.width = `${progress}%`;
        if (progressTextEl) {
            progressTextEl.textContent = isUsmleSession
                ? `Item ${currentQuestionIndex + 1} of ${currentQuestions.length}`
                : `Вопрос ${currentQuestionIndex + 1} из ${currentQuestions.length}`;
        }

        syncUsmleSessionChrome(isUsmleSession);
        updateUsmleQuestionMeta(question);
        updateUsmleToolbarChrome(question);

        // Проверяем наличие ответов
        if (!question.Answers || question.Answers.length === 0) {
            console.error('Вопрос без ответов:', question);
            showNotification('Ошибка: вопрос не содержит ответов', 'error');
            return;
        }

        // Избранное — через Mark в верхней панели
        const favoriteContainer = document.getElementById('favoriteContainer');
        if (favoriteContainer) favoriteContainer.innerHTML = '';

        if (examChrome && currentUser && !sessionFavoritesSyncStarted) {
            sessionFavoritesSyncStarted = true;
            syncSessionFavorites().then(() => {
                renderUsmleQuestionNav();
                updateUsmleToolbarChrome(currentQuestions[currentQuestionIndex]);
            });
        }

        const questionImageHtml = renderImageGalleryHtml(question.imageUrls || question.imageUrl, 'Иллюстрация к вопросу');
        const answerLetters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

        content.innerHTML = `
        <div class="question-item">
            ${renderUsmleQuestionBodyHtml(question.text, {
                isFirstInLinkedGroup: usmleLinked().isFirstLinkedQuestionInList?.(currentQuestions, currentQuestionIndex) || false
            })}
            ${questionImageHtml}
            <div class="answers-list">
                ${question.Answers.map((answer, answerIndex) => `
                    <div class="answer-item" data-answer-id="${answer.id}" onclick="selectAnswer(${answer.id})">
                        ${examChrome ? `<span class="answer-option-letter" aria-hidden="true">${answerLetters[answerIndex] || (answerIndex + 1)}</span>` : ''}
                        <span class="answer-option-text">${answer.text}</span>
                        ${renderImageGalleryHtml(answer.imageUrls || answer.imageUrl, 'Иллюстрация к ответу', 'answer-option-image-wrap')}
                    </div>
                `).join('')}
            </div>
            <div id="questionExplanationSlot" class="question-explanation-slot" hidden></div>
        </div>
    `;

        renderUsmleQuestionNav();

        const errorQuestionIdEl = document.getElementById('errorQuestionId');
        const errorTestIdEl = document.getElementById('errorTestId');
        const errorQuestionNumberEl = document.getElementById('errorQuestionNumber');
        const errorQuestionTextEl = document.getElementById('errorQuestionText');
        const errorQuestionPreviewEl = document.getElementById('errorQuestionPreview');
        if (errorQuestionIdEl) errorQuestionIdEl.value = String(question.id);
        if (errorTestIdEl) errorTestIdEl.value = String(currentTestId || window.currentTestId || question.testId || '');
        if (errorQuestionNumberEl) errorQuestionNumberEl.value = String(currentQuestionIndex + 1);
        if (errorQuestionTextEl) errorQuestionTextEl.value = question.text || '';
        if (errorQuestionPreviewEl) {
            errorQuestionPreviewEl.value = question.text || '';
        }

        // В exam-chrome избранное уже в sessionFavoriteIds — без лишнего запроса на каждый вопрос
        if (currentUser && !examChrome) {
            checkFavoriteStatus(question.id);
        }

        // Выделяем выбранный ответ
        const selectedAnswerId = currentAnswers[question.id];
        if (selectedAnswerId) {
            document.querySelector(`[data-answer-id="${selectedAnswerId}"]`)?.classList.add('selected');
        }

        if (instantFeedbackMode && instantFeedbackLockedQuestions[question.id]) {
            const correctAnswer = (question.Answers || []).find(a => a.isCorrect === true);
            document.querySelectorAll('.answer-item').forEach(item => {
                const answerId = parseInt(item.getAttribute('data-answer-id'), 10);
                if (correctAnswer && answerId === correctAnswer.id) {
                    item.classList.add('correct');
                }
                if (selectedAnswerId && answerId === parseInt(selectedAnswerId, 10) && (!correctAnswer || answerId !== correctAnswer.id)) {
                    item.classList.add('incorrect');
                }
            });
        }

        refreshQuestionExplanationSlot(question);

        // Кнопки навигации (скрыты при exam chrome — навигация в верхней панели)
        const prevBtn = document.getElementById('prevQuestion');
        const nextBtn = document.getElementById('nextQuestion');
        const finishBtn = document.getElementById('finishTest');

        if (prevBtn) {
            prevBtn.style.display = (!examChrome && currentQuestionIndex > 0) ? 'block' : 'none';
        }
        if (nextBtn) {
            nextBtn.style.display = (!examChrome && currentQuestionIndex < currentQuestions.length - 1) ? 'block' : 'none';
        }
        if (finishBtn) {
            finishBtn.style.display = (!examChrome && currentQuestions.length > 0) ? 'block' : 'none';
        }
        if (examChrome) {
            restoreUsmleHighlights(question.id);
            reloadUsmleNotesModalIfOpen(question);
        }
    }

    function selectAnswer(answerId) {
        if (usmleMarkerOn && usesExamChrome() && typeof isUsmleMarkerTapMode === 'function' && isUsmleMarkerTapMode()) {
            return;
        }
        const question = currentQuestions[currentQuestionIndex];
        if (instantFeedbackMode && instantFeedbackLockedQuestions[question.id]) {
            return;
        }
        currentAnswers[question.id] = answerId;

        // Обновляем визуальное выделение
        document.querySelectorAll('.answer-item').forEach(item => {
            item.classList.remove('selected');
        });
        document.querySelector(`[data-answer-id="${answerId}"]`)?.classList.add('selected');

        if (instantFeedbackMode) {
            const correctAnswer = (question.Answers || []).find(a => a.isCorrect === true);
            document.querySelectorAll('.answer-item').forEach(item => {
                const currentAnswerId = parseInt(item.getAttribute('data-answer-id'), 10);
                item.classList.remove('correct', 'incorrect');
                if (correctAnswer && currentAnswerId === correctAnswer.id) {
                    item.classList.add('correct');
                } else if (currentAnswerId === parseInt(answerId, 10) && (!correctAnswer || currentAnswerId !== correctAnswer.id)) {
                    item.classList.add('incorrect');
                }
            });
            instantFeedbackLockedQuestions[question.id] = true;
            refreshQuestionExplanationSlot(question);
        }

        try {
            sessionStorage.setItem('testSessionProgress', JSON.stringify({
                testId: currentTestId || window.currentTestId || null,
                startTime: testStartTime || null,
                answers: currentAnswers,
                instantFeedbackLockedQuestions,
                questionIndex: currentQuestionIndex
            }));
        } catch (e) { /* ignore */ }

        renderUsmleQuestionNav();
    }

    function nextQuestion() {
        persistCurrentUsmleNoteFromModal();
        persistUsmleHighlights();
        if (currentQuestionIndex < currentQuestions.length - 1) {
            currentQuestionIndex++;
            showQuestion();
        }
    }

    function prevQuestion() {
        persistCurrentUsmleNoteFromModal();
        persistUsmleHighlights();
        if (currentQuestionIndex > 0) {
            currentQuestionIndex--;
            showQuestion();
        }
    }

    async function finishTest() {
        persistCurrentUsmleNoteFromModal(true);
        persistUsmleHighlights();
        if (usmleBlockElapsedTimer) {
            clearInterval(usmleBlockElapsedTimer);
            usmleBlockElapsedTimer = null;
        }
        // КРИТИЧЕСКОЕ ЛОГИРОВАНИЕ В НАЧАЛЕ ФУНКЦИИ
        console.error('=== FINISH TEST CALLED ===');
        console.error('currentTestId:', currentTestId);
        console.error('currentTestId type:', typeof currentTestId);
        console.error('window.currentTestId:', window.currentTestId);
        console.error('hasUser:', !!currentUser);
        console.error('currentQuestions.length:', currentQuestions?.length || 0);
        console.error('currentAnswers count:', Object.keys(currentAnswers || {}).length);

        if (testTimer) {
            clearInterval(testTimer);
        }
        stopUsmleQuestionLiveTimer();

        const timeSpent = Math.floor((Date.now() - testStartTime) / 1000);

        // Фиксируем время на текущий (последний просматриваемый) вопрос
        if (_questionViewStart !== null && _lastViewedQuestionId != null) {
            questionTimes[_lastViewedQuestionId] = (questionTimes[_lastViewedQuestionId] || 0)
                + Math.floor((Date.now() - _questionViewStart) / 1000);
            _questionViewStart = null;
        }

        const answeredQuestions = currentQuestions.filter(question => {
            const answerId = currentAnswers[question.id];
            return answerId !== undefined && answerId !== null && answerId !== '';
        });
        const isEarlyFinish = answeredQuestions.length < currentQuestions.length;

        if (answeredQuestions.length === 0) {
            showNotification('Сначала ответьте хотя бы на один вопрос', 'error');
            return;
        }

        if (isEarlyFinish) {
            const confirmed = window.confirm(
                `Вы ответили на ${answeredQuestions.length} из ${currentQuestions.length} вопросов. Завершить тест досрочно?`
            );
            if (!confirmed) {
                return;
            }
        }

        const questionsForResult = isEarlyFinish ? answeredQuestions : currentQuestions;

        try {
            let result;

            // КРИТИЧЕСКОЕ ЛОГИРОВАНИЕ
            console.error('=== FINISH TEST START ===');
            console.error('currentTestId:', currentTestId);
            console.error('currentTestId type:', typeof currentTestId);
            console.error('currentTestId defined:', currentTestId !== null && currentTestId !== undefined);
            console.error('hasUser:', !!currentUser);
            console.error('currentQuestions.length:', currentQuestions.length);
            console.error('questionsForResult.length:', questionsForResult.length);
            console.error('currentAnswers:', Object.keys(currentAnswers).length);

            // Пробуем использовать window.currentTestId если currentTestId не установлен
            if (!currentTestId && window.currentTestId) {
                console.error('⚠️ currentTestId is null, using window.currentTestId:', window.currentTestId);
                currentTestId = window.currentTestId;
            }

            // Если это тест из избранного, проверяем локально
            if (!currentTestId) {
                console.error('⚠️ currentTestId is null/undefined - using local check');
                result = checkFavoriteTestAnswers(questionsForResult);
            } else {
                console.error('✅ currentTestId exists - sending request to server');
                const questionIds = questionsForResult.map(q => q.id);
                console.error('Request URL:', `${API_URL}/tests/tests/${currentTestId}/check`);
                console.error('Request body:', { answers: currentAnswers, questionIds });

                // Проверяем, является ли тест бесплатным
                let isFreeTest = false;
                try {
                    const testResponse = await fetch(`${API_URL}/tests/tests/${currentTestId}`);
                    if (testResponse.ok) {
                        const test = await testResponse.json();
                        isFreeTest = test.isFree || false;
                    }
                } catch (error) {
                    console.error('Ошибка проверки теста:', error);
                }

                const headers = {
                    'Content-Type': 'application/json'
                };

                // Добавляем токен только если пользователь авторизован
                if (currentUser && currentToken) {
                    headers['Authorization'] = `Bearer ${currentToken}`;
                }

                const response = await fetch(`${API_URL}/tests/tests/${currentTestId}/check`, {
                    method: 'POST',
                    headers: headers,
                    body: JSON.stringify({ answers: currentAnswers, questionIds })
                });

                console.error('Response status:', response.status);
                console.error('Response ok:', response.ok);

                if (!response.ok) {
                    const errorText = await response.text();
                    console.error('Response error:', errorText);
                    throw new Error('Ошибка проверки ответов');
                }

                result = await response.json();
                console.error('Response result:', result);
            }

            // Загружаем полные вопросы с правильными ответами для разбора
            let fullQuestions = questionsForResult;
            console.log('🔍 Начало finishTest:', {
                currentTestId,
                hasUser: !!currentUser,
                currentQuestionsCount: currentQuestions.length,
                questionsForResultCount: questionsForResult.length,
                firstQuestionHasAnswers: currentQuestions[0]?.Answers?.length || 0,
                firstQuestionId: currentQuestions[0]?.id
            });

            if (currentTestId) {
                try {
                    console.log('📥 Загрузка полного теста с сервера...', { testId: currentTestId, API_URL });
                    const fullHeaders = {};
                    if (currentUser && currentToken) {
                        fullHeaders.Authorization = `Bearer ${currentToken}`;
                    }
                    const fullTestResponse = await fetch(`${API_URL}/tests/tests/${currentTestId}`, {
                        headers: fullHeaders
                    });

                    console.log('📥 Ответ сервера:', {
                        status: fullTestResponse.status,
                        statusText: fullTestResponse.statusText,
                        ok: fullTestResponse.ok
                    });

                    if (fullTestResponse.ok) {
                        const fullTest = await fullTestResponse.json();
                        console.log('✅ Полный тест загружен:', {
                            testId: fullTest.id,
                            questionsCount: fullTest.Questions?.length || 0
                        });

                        // Проверяем, есть ли isCorrect в первом вопросе
                        if (fullTest.Questions && fullTest.Questions.length > 0) {
                            const firstQ = fullTest.Questions[0];
                            if (firstQ.Answers && firstQ.Answers.length > 0) {
                                const correctCount = firstQ.Answers.filter(a => a.isCorrect === true).length;
                                console.log('🔍 Первый вопрос из полного теста:', {
                                    questionId: firstQ.id,
                                    answersCount: firstQ.Answers.length,
                                    correctAnswersCount: correctCount,
                                    answers: firstQ.Answers.map(a => ({
                                        id: a.id,
                                        isCorrect: a.isCorrect,
                                        isCorrectType: typeof a.isCorrect,
                                        text: a.text?.substring(0, 30)
                                    }))
                                });

                                if (correctCount === 0) {
                                    console.error('❌ КРИТИЧЕСКАЯ ОШИБКА: Первый вопрос в полном тесте не имеет правильных ответов!');
                                }
                            }
                        }

                        // Логируем первые несколько вопросов для отладки
                        if (fullTest.Questions && fullTest.Questions.length > 0) {
                            const firstQ = fullTest.Questions[0];
                            if (firstQ.Answers && firstQ.Answers.length > 0) {
                                console.log('🔍 Загружен полный тест, первый вопрос:', {
                                    questionId: firstQ.id,
                                    answersCount: firstQ.Answers.length,
                                    answers: firstQ.Answers.map(a => ({
                                        id: a.id,
                                        isCorrect: a.isCorrect,
                                        isCorrectType: typeof a.isCorrect,
                                        isCorrectDefined: a.isCorrect !== undefined && a.isCorrect !== null
                                    }))
                                });
                            }
                        }

                        // Создаем маппинг вопросов с правильными ответами
                        const questionsMap = {};
                        fullTest.Questions?.forEach(q => {
                            questionsMap[q.id] = q;
                        });
                        // Обновляем вопросы с правильными ответами
                        fullQuestions = questionsForResult.map(q => {
                            const fullQ = questionsMap[q.id];
                            if (fullQ && fullQ.Answers) {
                                const answersWithCorrect = fullQ.Answers.map(a => {
                                    // Нормализуем isCorrect: приводим к boolean (обрабатываем все форматы)
                                    let isCorrect = false;
                                    if (a.isCorrect === true) {
                                        isCorrect = true;
                                    } else if (a.isCorrect === false || a.isCorrect === null || a.isCorrect === undefined) {
                                        isCorrect = false;
                                    } else if (a.isCorrect === 1 || a.isCorrect === '1') {
                                        isCorrect = true;
                                    } else if (a.isCorrect === 0 || a.isCorrect === '0') {
                                        isCorrect = false;
                                    } else if (typeof a.isCorrect === 'string') {
                                        const str = a.isCorrect.toLowerCase().trim();
                                        isCorrect = str === 'true' || str === 't' || str === '1';
                                    } else {
                                        isCorrect = Boolean(a.isCorrect);
                                    }

                                    return {
                                        id: a.id,
                                        text: a.text,
                                        isCorrect: isCorrect
                                    };
                                });

                                // Логируем для отладки
                                const correctAnswers = answersWithCorrect.filter(a => a.isCorrect);
                                if (correctAnswers.length === 0) {
                                    console.warn(`⚠️ Вопрос ${q.id} не имеет правильного ответа после нормализации!`, {
                                        questionId: q.id,
                                        questionText: q.text?.substring(0, 50),
                                        originalAnswers: fullQ.Answers.map(a => ({
                                            id: a.id,
                                            text: a.text?.substring(0, 50),
                                            isCorrect: a.isCorrect,
                                            isCorrectType: typeof a.isCorrect,
                                            isCorrectValue: JSON.stringify(a.isCorrect),
                                            isCorrectStringified: String(a.isCorrect)
                                        })),
                                        normalizedAnswers: answersWithCorrect.map(a => ({
                                            id: a.id,
                                            isCorrect: a.isCorrect
                                        }))
                                    });
                                } else {
                                    console.log(`✅ Вопрос ${q.id} имеет ${correctAnswers.length} правильный(ых) ответ(ов)`, {
                                        questionId: q.id,
                                        correctAnswerIds: correctAnswers.map(a => a.id),
                                        correctAnswerTexts: correctAnswers.map(a => a.text?.substring(0, 50))
                                    });
                                }

                                return {
                                    ...q,
                                    explanation: fullQ.explanation || q.explanation || null,
                                    explanationImageUrl: fullQ.explanationImageUrl || q.explanationImageUrl || null,
                                    imageUrl: fullQ.imageUrl || q.imageUrl || null,
                                    Tags: (fullQ.Tags && fullQ.Tags.length) ? fullQ.Tags : (q.Tags || q.tags || []),
                                    Answers: answersWithCorrect
                                };
                            }
                            console.warn(`⚠️ Не найден полный вопрос ${q.id} в загруженном тесте`);
                            return q;
                        });

                        // Проверяем, что хотя бы один вопрос имеет правильные ответы
                        const hasCorrectAnswers = fullQuestions.some(q =>
                            q.Answers && q.Answers.some(a => a.isCorrect === true)
                        );

                        if (!hasCorrectAnswers) {
                            console.error('❌ КРИТИЧЕСКАЯ ОШИБКА: Ни один вопрос не имеет правильных ответов после загрузки полного теста!');
                            console.log('Попытка использовать correctAnswerId из результатов проверки...');

                            // Пытаемся использовать correctAnswerId из результатов проверки
                            if (result && result.results) {
                                fullQuestions = fullQuestions.map(q => {
                                    const questionResult = result.results[q.id];
                                    if (questionResult && questionResult.correctAnswerId && q.Answers) {
                                        q.Answers = q.Answers.map(a => ({
                                            ...a,
                                            isCorrect: a.id === questionResult.correctAnswerId
                                        }));
                                    }
                                    return q;
                                });
                            }
                        }
                    } else {
                        console.error('❌ Не удалось загрузить полный тест:', fullTestResponse.status, fullTestResponse.statusText);
                    }
                } catch (error) {
                    console.error('Ошибка загрузки полных вопросов:', error);
                    // Пытаемся использовать correctAnswerId из результатов проверки
                    if (result && result.results) {
                        console.log('Попытка использовать correctAnswerId из результатов проверки...');
                        fullQuestions = fullQuestions.map(q => {
                            const questionResult = result.results[q.id];
                            if (questionResult && questionResult.correctAnswerId && q.Answers) {
                                q.Answers = q.Answers.map(a => ({
                                    ...a,
                                    isCorrect: a.id === questionResult.correctAnswerId
                                }));
                            }
                            return q;
                        });
                    }
                }
            }

            // Сохранение результата (только если есть testId)
            if (currentTestId && currentUser) {
                try {
                    let answersPayload = currentAnswers;
                    try {
                        const td = JSON.parse(sessionStorage.getItem('testData') || '{}');
                        if (td.selfAssessment && td.selfAssessmentBlockIndex) {
                            const metaKind = (td.nbme || td.testKind === 'nbme') ? 'nbme' : 'self_assessment';
                            answersPayload = {
                                ...(currentAnswers && typeof currentAnswers === 'object' ? currentAnswers : {}),
                                __meta: {
                                    kind: metaKind,
                                    blockIndex: Number(td.selfAssessmentBlockIndex)
                                }
                            };
                        }
                    } catch (_) {}

                    const saveRes = await fetch(`${API_URL}/stats/test-result`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${currentToken}`
                        },
                        body: JSON.stringify({
                            testId: currentTestId,
                            score: result.score,
                            totalQuestions: result.total,
                            timeSpent,
                            answers: answersPayload,
                            questions: fullQuestions, // Сохраняем вопросы с правильными ответами
                            results: result.results // Сохраняем результаты проверки
                        })
                    });
                    if (saveRes.ok) {
                        const saveData = await saveRes.json().catch(() => null);
                        if (saveData?.eventScore?.active) {
                            try {
                                sessionStorage.setItem('pendingEventRankPrompt', JSON.stringify({
                                    ...saveData.eventScore,
                                    at: Date.now()
                                }));
                            } catch (_) {}
                        }
                        if (saveData?.result?.id) {
                            window.__lastSavedTestResultId = saveData.result.id;
                        }
                    }
                } catch (error) {
                    console.error('Ошибка сохранения результата:', error);
                    // Продолжаем показ результатов даже если сохранение не удалось
                }
            }

            // Убеждаемся, что fullQuestions содержат нормализованный isCorrect перед сохранением
            const questionsToSave = fullQuestions.map(q => {
                if (q.Answers && Array.isArray(q.Answers)) {
                    return {
                        ...q,
                        Answers: q.Answers.map(a => {
                            // Убеждаемся, что isCorrect нормализован (обрабатываем все форматы)
                            let isCorrect = false;
                            if (a.isCorrect === true) {
                                isCorrect = true;
                            } else if (a.isCorrect === false || a.isCorrect === null || a.isCorrect === undefined) {
                                isCorrect = false;
                            } else if (a.isCorrect === 1 || a.isCorrect === '1') {
                                isCorrect = true;
                            } else if (a.isCorrect === 0 || a.isCorrect === '0') {
                                isCorrect = false;
                            } else if (typeof a.isCorrect === 'string') {
                                const str = a.isCorrect.toLowerCase().trim();
                                isCorrect = str === 'true' || str === 't' || str === '1';
                            } else {
                                isCorrect = Boolean(a.isCorrect);
                            }
                            return {
                                id: a.id,
                                text: a.text,
                                imageUrl: a.imageUrl || null,
                                isCorrect: isCorrect // Всегда сохраняем как boolean
                            };
                        })
                    };
                }
                return q;
            });

            // Логируем перед сохранением в sessionStorage
            if (questionsToSave.length > 0) {
                const firstQ = questionsToSave[0];
                if (firstQ.Answers && firstQ.Answers.length > 0) {
                    const correctCount = firstQ.Answers.filter(a => a.isCorrect === true).length;
                    console.log('💾 Сохранение в sessionStorage, первый вопрос:', {
                        questionId: firstQ.id,
                        answersCount: firstQ.Answers.length,
                        correctAnswersCount: correctCount,
                        answers: firstQ.Answers.map(a => ({
                            id: a.id,
                            isCorrect: a.isCorrect,
                            isCorrectType: typeof a.isCorrect
                        }))
                    });

                    if (correctCount === 0) {
                        console.error('❌ ВНИМАНИЕ: Первый вопрос не имеет правильных ответов перед сохранением!', {
                            questionId: firstQ.id,
                            questionText: firstQ.text?.substring(0, 50),
                            allAnswers: firstQ.Answers.map(a => ({
                                id: a.id,
                                text: a.text?.substring(0, 30),
                                isCorrect: a.isCorrect,
                                isCorrectType: typeof a.isCorrect
                            }))
                        });
                    }
                }
            } else {
                console.error('❌ ВНИМАНИЕ: questionsToSave пуст! fullQuestions.length =', fullQuestions.length);
            }

            // Сохраняем результаты в sessionStorage для отображения на странице результатов
            console.log('💾 Сохранение в sessionStorage:', {
                testId: currentTestId,
                testIdType: typeof currentTestId,
                testIdDefined: currentTestId !== null && currentTestId !== undefined,
                questionsCount: questionsToSave.length,
                resultsCount: Object.keys(result.results || {}).length,
                hasCorrectAnswerIds: Object.values(result.results || {}).some(r => r.correctAnswerId !== null)
            });

            sessionStorage.setItem('testResult', JSON.stringify({
                score: result.score,
                total: result.total,
                percentage: result.percentage || Math.round((result.score / result.total) * 100),
                results: result.results || {},
                questions: questionsToSave,
                answers: currentAnswers,
                timeSpent,
                questionTimes,
                isCustomUsmle: !!(sessionStorage.getItem('testData') && JSON.parse(sessionStorage.getItem('testData') || '{}').isCustomUsmle),
                programType: currentProgramType || (() => {
                    try {
                        const td = JSON.parse(sessionStorage.getItem('testData') || '{}');
                        return td.programType || null;
                    } catch (_) { return null; }
                })(),
                selfAssessment: (() => {
                    try {
                        const td = JSON.parse(sessionStorage.getItem('testData') || '{}');
                        return !!td.selfAssessment;
                    } catch (_) { return false; }
                })(),
                nbme: (() => {
                    try {
                        const td = JSON.parse(sessionStorage.getItem('testData') || '{}');
                        return !!(td.nbme || td.testKind === 'nbme');
                    } catch (_) { return false; }
                })(),
                testKind: (() => {
                    try {
                        const td = JSON.parse(sessionStorage.getItem('testData') || '{}');
                        return td.testKind || null;
                    } catch (_) { return null; }
                })(),
                selfAssessmentBlockIndex: (() => {
                    try {
                        const td = JSON.parse(sessionStorage.getItem('testData') || '{}');
                        return td.selfAssessmentBlockIndex || null;
                    } catch (_) { return null; }
                })(),
                testName: (() => {
                    try {
                        const td = JSON.parse(sessionStorage.getItem('testData') || '{}');
                        return td.testName || null;
                    } catch (_) { return null; }
                })(),
                testId: currentTestId || window.currentTestId || null,
                instantFeedbackMode: !!instantFeedbackMode
            }));

            // Переходим на страницу разбора ошибок
            window.location.href = '/test-review';
        } catch (error) {
            console.error('Ошибка завершения теста:', error);
            showNotification('Ошибка завершения теста', 'error');
        }
    }

    function checkFavoriteTestAnswers(questions = currentQuestions) {
        let correctCount = 0;
        const results = {};

        questions.forEach(question => {
            const userAnswerId = currentAnswers[question.id];
            // Улучшенная нормализация isCorrect
            const correctAnswer = question.Answers.find(a => {
                if (a.isCorrect === true) return true;
                if (a.isCorrect === false || a.isCorrect === null || a.isCorrect === undefined) return false;
                if (a.isCorrect === 1 || a.isCorrect === '1') return true;
                if (a.isCorrect === 0 || a.isCorrect === '0') return false;
                if (typeof a.isCorrect === 'string') {
                    const str = a.isCorrect.toLowerCase().trim();
                    return str === 'true' || str === 't' || str === '1';
                }
                return Boolean(a.isCorrect);
            });

            if (userAnswerId && correctAnswer && parseInt(userAnswerId) === correctAnswer.id) {
                correctCount++;
                results[question.id] = { correct: true, answerId: correctAnswer.id };
            } else {
                results[question.id] = {
                    correct: false,
                    userAnswerId: userAnswerId ? parseInt(userAnswerId) : null,
                    correctAnswerId: correctAnswer ? correctAnswer.id : null
                };
            }
        });

        return {
            score: correctCount,
            total: questions.length,
            percentage: questions.length > 0 ? Math.round((correctCount / questions.length) * 100) : 0,
            results
        };
    }

    function showTestResults(result) {
        const scoreEl = document.getElementById('resultScore');
        const totalEl = document.getElementById('resultTotal');
        const percentageEl = document.getElementById('resultPercentage');
        const detailsEl = document.getElementById('resultDetails');

        if (!scoreEl || !totalEl || !percentageEl) {
            console.error('Элементы результатов не найдены на странице');
            return;
        }

        scoreEl.textContent = result.score;
        totalEl.textContent = result.total;
        percentageEl.textContent = `${result.percentage || Math.round((result.score / result.total) * 100)}%`;

        if (detailsEl && result.questions && result.questions.length > 0) {
            detailsEl.innerHTML = result.questions.map((question, index) => {
                const questionResult = result.results[question.id];
                if (!questionResult) return '';

                const userAnswerId = result.answers[question.id];
                const userAnswer = question.Answers?.find(a => a.id === parseInt(userAnswerId));
                // Ищем правильный ответ: сначала по correctAnswerId из результатов, потом по isCorrect
                let correctAnswer = null;

                // Логируем для отладки
                console.log(`Поиск правильного ответа для вопроса ${question.id}:`, {
                    questionId: question.id,
                    correctAnswerId: questionResult.correctAnswerId,
                    answersCount: question.Answers?.length || 0,
                    answers: question.Answers?.map(a => ({
                        id: a.id,
                        text: a.text?.substring(0, 50),
                        isCorrect: a.isCorrect
                    })) || []
                });

                if (questionResult.correctAnswerId) {
                    correctAnswer = question.Answers?.find(a => a.id === questionResult.correctAnswerId);
                    if (correctAnswer) {
                        console.log(`✅ Найден правильный ответ по correctAnswerId: ${correctAnswer.id}`);
                    } else {
                        console.warn(`⚠️ Не найден ответ с id ${questionResult.correctAnswerId} в вопросах`);
                    }
                }
                if (!correctAnswer) {
                    // Улучшенная нормализация isCorrect для всех возможных форматов
                    correctAnswer = question.Answers?.find(a => {
                        if (a.isCorrect === true) return true;
                        if (a.isCorrect === false || a.isCorrect === null || a.isCorrect === undefined) return false;
                        if (a.isCorrect === 1 || a.isCorrect === '1') return true;
                        if (a.isCorrect === 0 || a.isCorrect === '0') return false;
                        if (typeof a.isCorrect === 'string') {
                            const str = a.isCorrect.toLowerCase().trim();
                            return str === 'true' || str === 't' || str === '1';
                        }
                        return Boolean(a.isCorrect);
                    });
                    if (correctAnswer) {
                        console.log(`✅ Найден правильный ответ по isCorrect: ${correctAnswer.id}`, {
                            answerId: correctAnswer.id,
                            isCorrect: correctAnswer.isCorrect,
                            isCorrectType: typeof correctAnswer.isCorrect
                        });
                    } else {
                        console.warn(`⚠️ Не найден ответ с isCorrect=true. Все ответы:`, question.Answers?.map(a => {
                            // Пробуем нормализовать и проверить
                            let normalized = false;
                            if (a.isCorrect === true) normalized = true;
                            else if (a.isCorrect === 1 || a.isCorrect === '1') normalized = true;
                            else if (typeof a.isCorrect === 'string') {
                                const str = a.isCorrect.toLowerCase().trim();
                                normalized = str === 'true' || str === 't' || str === '1';
                            } else {
                                normalized = Boolean(a.isCorrect);
                            }
                            return {
                                id: a.id,
                                isCorrect: a.isCorrect,
                                isCorrectType: typeof a.isCorrect,
                                isCorrectValue: JSON.stringify(a.isCorrect),
                                normalized: normalized,
                                text: a.text?.substring(0, 30)
                            };
                        }));
                    }
                }

                if (!correctAnswer && question.Answers && question.Answers.length > 0) {
                    console.error(`❌ Правильный ответ не найден для вопроса ${question.id}!`, {
                        questionId: question.id,
                        questionText: question.text?.substring(0, 100),
                        answers: question.Answers.map(a => ({ id: a.id, text: a.text?.substring(0, 50), isCorrect: a.isCorrect }))
                    });
                }

                return `
                <div style="margin: 1rem 0; padding: 1rem; border-radius: 0.5rem; background-color: var(--bg-secondary); border-left: 4px solid ${questionResult.correct ? 'var(--success-color)' : 'var(--danger-color)'};">
                    <p style="font-weight: 600; margin-bottom: 0.5rem;"><strong>Вопрос ${index + 1}:</strong> ${question.text}</p>
                    <p style="color: ${questionResult.correct ? 'var(--success-color)' : 'var(--danger-color)'}; font-weight: 600; margin-bottom: 0.5rem;">
                        ${questionResult.correct ? '✓ Правильно' : '✗ Неправильно'}
                    </p>
                    ${!questionResult.correct ? `
                        <p style="color: var(--text-secondary); margin-bottom: 0.25rem;">Ваш ответ: ${userAnswer?.text || 'Не отвечено'}</p>
                        <p style="color: var(--success-color);">Правильный ответ: ${correctAnswer?.text || (question.Answers && question.Answers.length > 0 ? '⚠️ Правильный ответ не отмечен в тесте. Проверьте настройки теста в админ-панели.' : 'Не найден')}</p>
                    ` : ''}
                </div>
            `;
            }).join('');
        } else if (detailsEl) {
            detailsEl.innerHTML = '<p style="color: var(--text-secondary); text-align: center; padding: 2rem;">Детали результатов недоступны</p>';
        }
    }

    // Избранное
    function setupFavoritesTabs() {
        const tabs = document.querySelectorAll('.fav-tab');
        if (!tabs.length || tabs[0].dataset.bound === '1') return;
        tabs.forEach((tab) => {
            tab.dataset.bound = '1';
            tab.addEventListener('click', () => {
                const name = tab.dataset.favTab;
                tabs.forEach((t) => t.classList.toggle('is-active', t === tab));
                document.querySelectorAll('.fav-panel').forEach((panel) => {
                    panel.hidden = panel.dataset.favPanel !== name;
                });
                if (name === 'catalog') loadCatalogFavoritesPanel();
            });
        });
    }

    async function loadCatalogFavoritesPanel() {
        const container = document.getElementById('catalogFavoritesList');
        if (!container || !currentToken) return;
        container.innerHTML = '<p style="color:var(--text-secondary);padding:1rem 0;">Загрузка…</p>';
        try {
            const res = await fetch(`${API_URL}/catalog-favorites`, {
                headers: { Authorization: `Bearer ${currentToken}` }
            });
            if (!res.ok) throw new Error('fail');
            const data = await res.json();
            const subjects = data.subjects || data.Subjects || [];
            const tests = data.tests || data.Tests || [];
            const items = [
                ...subjects.map((s) => ({
                    href: `/subject-tests?id=${encodeURIComponent(s.id || s.subjectId)}`,
                    title: s.name || s.Subject?.name || 'Предмет',
                    meta: 'Предмет'
                })),
                ...tests.map((t) => ({
                    href: `/test-settings?id=${encodeURIComponent(t.id || t.testId)}`,
                    title: t.name || t.Test?.name || 'Тест',
                    meta: 'Тест'
                }))
            ];
            if (!items.length) {
                container.innerHTML = `
                <div style="text-align:center;padding:3rem 1.25rem;background:var(--bg-secondary);border-radius:var(--radius-lg);border:1px solid var(--border-light);">
                    <h3 style="margin-bottom:0.4rem;">Пока пусто</h3>
                    <p style="color:var(--text-secondary);margin:0 0 1rem;">Отмечайте ★ предметы и тесты в каталоге</p>
                    <a class="btn btn-primary" href="/tests">К тестам</a>
                </div>`;
                return;
            }
            container.innerHTML = `<div class="catalog-fav-list">${items.map((it) => `
                <a class="catalog-fav-item" href="${it.href}">
                    <div>
                        <strong>${it.title}</strong>
                        <span>${it.meta}</span>
                    </div>
                    <span aria-hidden="true">→</span>
                </a>`).join('')}</div>`;
        } catch (error) {
            console.error(error);
            container.innerHTML = '<p style="color:var(--danger-color);">Не удалось загрузить избранное каталога</p>';
        }
    }

    async function loadFavorites() {
        setupFavoritesTabs();
        try {
            const response = await fetch(`${API_URL}/favorites`, {
                headers: {
                    'Authorization': `Bearer ${currentToken}`
                }
            });

            if (!response.ok) {
                throw new Error('Ошибка загрузки избранного');
            }

            const favorites = await response.json();
            const container = document.getElementById('favoritesList');
            const actionsDiv = document.getElementById('favoritesActions');

            // Фильтруем null/undefined вопросы
            const validFavorites = (favorites || []).filter(f => f && f.id);

            if (validFavorites.length === 0) {
                container.innerHTML = `
                <div style="text-align: center; padding: 3rem 1.25rem; background-color: var(--bg-secondary); border-radius: var(--radius-lg); border: 1px solid var(--border-light);">
                    <h3 style="margin-bottom: 0.5rem; color: var(--text-color);">Нет избранных вопросов</h3>
                    <p style="color: var(--text-secondary); margin-bottom: 1rem;">Жмите ★ на вопросе во время теста — вернётесь сюда повторить</p>
                    <a class="btn btn-primary" href="/tests">Выбрать тест</a>
                </div>
            `;
                if (actionsDiv) actionsDiv.style.display = 'none';
            } else {
                container.innerHTML = validFavorites.map((fav, index) => `
                <div class="favorite-item">
                    <div class="favorite-item-header">
                        <div style="flex: 1;">
                            <div style="display: flex; align-items: start; gap: 0.75rem;">
                                <span style="color: var(--primary-color); font-weight: 600; min-width: 2rem;">${index + 1}.</span>
                                <div style="flex: 1;">
                                    <h4 style="margin-bottom: 0.5rem; color: var(--text-color); font-size: 1.05rem; line-height: 1.45;">${fav.text}</h4>
                                    <p style="color: var(--text-secondary); font-size: 0.85rem; margin: 0;">
                                        ${fav.Test?.name || 'Тест'}
                                    </p>
                                </div>
                            </div>
                        </div>
                        <button class="btn-icon" onclick="removeFavorite(${fav.id})" title="Удалить из избранного" style="color: var(--danger-color); min-width:44px;min-height:44px;">
                            ✕
                        </button>
                    </div>
                </div>
            `).join('');
                if (actionsDiv) {
                    actionsDiv.style.display = 'block';
                    document.getElementById('startFavoriteTest').textContent = `Пройти из избранного (${validFavorites.length})`;
                }
            }

        } catch (error) {
            console.error('Ошибка загрузки избранного:', error);
            showNotification('Ошибка загрузки избранного', 'error');
        }
    }

    async function removeFavorite(questionId) {
        try {
            const response = await fetch(`${API_URL}/questions/${questionId}/favorite`, {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${currentToken}`
                }
            });

            if (response.ok) {
                showNotification('Вопрос удален из избранного', 'success');
                loadFavorites();
            }
        } catch (error) {
            console.error('Ошибка удаления из избранного:', error);
        }
    }

    async function startFavoriteTest() {
        try {
            const response = await fetch(`${API_URL}/favorites`, {
                headers: {
                    'Authorization': `Bearer ${currentToken}`
                }
            });

            const favorites = await response.json();

            if (favorites.length === 0) {
                showNotification('Нет избранных вопросов', 'error');
                return;
            }

            // Загружаем полную информацию о вопросах с правильными ответами
            const questionsWithAnswers = await Promise.all(
                favorites.map(async (fav) => {
                    // Загружаем полную информацию о вопросе
                    const questionResponse = await fetch(`${API_URL}/tests/tests/${fav.Test.id}`);
                    const test = await questionResponse.json();
                    const fullQuestion = test.Questions.find(q => q.id === fav.id);
                    return fullQuestion || fav;
                })
            );

            // Создаем тест из избранных вопросов
            currentQuestions = questionsWithAnswers.map(q => ({
                ...q,
                Answers: q.Answers || []
            }));

            // Перемешиваем ответы для каждого вопроса
            currentQuestions = currentQuestions.map(q => {
                const answers = [...(q.Answers || [])].sort(() => Math.random() - 0.5);
                return { ...q, Answers: answers };
            });

            // Удаляем информацию о правильности ответов перед показом
            currentQuestions = currentQuestions.map(q => ({
                ...q,
                Answers: q.Answers.map(a => ({
                    id: a.id,
                    text: a.text,
                    imageUrl: a.imageUrl || null,
                    isCorrect: a.isCorrect // Сохраняем для проверки
                }))
            }));

            currentAnswers = {};
            currentQuestionIndex = 0;
            instantFeedbackMode = false;
            instantFeedbackLockedQuestions = {};
            testStartTime = Date.now();
            questionTimes = {};
            _questionViewStart = Date.now();
            currentTestId = null; // Специальный тест из избранного
            try { sessionStorage.removeItem('testSessionProgress'); } catch (_) { /* ignore */ }

            // Сохраняем данные теста в sessionStorage для загрузки на странице теста
            sessionStorage.setItem('testData', JSON.stringify({
                testId: null, // Специальный тест из избранного
                questions: leanQuestionsForStorage(currentQuestions),
                answers: currentAnswers,
                questionIndex: currentQuestionIndex,
                startTime: testStartTime,
                timer: null,
                instantFeedbackMode: false,
                instantFeedbackLockedQuestions
            }));

            // Переходим на страницу теста
            window.location.href = '/test';
        } catch (error) {
            console.error('Ошибка начала теста из избранного:', error);
            showNotification('Ошибка загрузки теста', 'error');
        }
    }

    // Профиль
    async function loadProfileUniversitiesSelect(selectedId) {
        const select = document.getElementById('profileUniversityId');
        if (!select) return;
        try {
            const res = await fetch(`${API_URL}/universities`);
            const list = res.ok ? await res.json() : [];
            if (!Array.isArray(list) || !list.length) {
                select.innerHTML = '<option value="">Нет университетов</option>';
                return;
            }
            select.innerHTML = list.map((u) => {
                const label = u.shortName ? `${u.shortName} — ${u.name}` : u.name;
                return `<option value="${u.id}">${escapeHtmlStr(label)}</option>`;
            }).join('');
            const sid = selectedId != null ? String(selectedId) : '';
            if (sid && select.querySelector(`option[value="${CSS.escape(sid)}"]`)) {
                select.value = sid;
            }
        } catch (e) {
            select.innerHTML = '<option value="">Ошибка загрузки</option>';
        }
    }

    function bindChangeUniversityForm() {
        const form = document.getElementById('changeUniversityForm');
        if (!form || form.dataset.bound) return;
        form.dataset.bound = '1';
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const select = document.getElementById('profileUniversityId');
            const btn = document.getElementById('saveUniversityBtn');
            const universityId = parseInt(select?.value, 10);
            if (!Number.isFinite(universityId) || universityId <= 0) {
                showNotification('Выберите университет', 'error');
                return;
            }
            const prev = btn ? btn.textContent : '';
            if (btn) {
                btn.disabled = true;
                btn.textContent = 'Сохранение…';
            }
            try {
                const res = await fetch(`${API_URL}/auth/university`, {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${currentToken}`
                    },
                    body: JSON.stringify({ universityId })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error || 'Не удалось сохранить');
                currentUser = data.user;
                const universityEl = document.getElementById('userUniversity');
                const uniLabel = currentUser.University
                    ? `${currentUser.University.shortName} — ${currentUser.University.name}`
                    : 'Не указан';
                if (universityEl) universityEl.textContent = uniLabel;
                const heroLine = document.getElementById('profileHeroLine');
                if (heroLine) {
                    heroLine.textContent = [currentUser.email, uniLabel !== 'Не указан' ? uniLabel : null]
                        .filter(Boolean).join(' · ');
                }
                await loadProfileUniversitiesSelect(currentUser.universityId);
                await fillProfileDirectionForm(currentUser);
                await loadMyScheduleProfile(currentUser);
                try {
                    sessionStorage.removeItem('uniSetupPrompted');
                    sessionStorage.removeItem('uniSetupFocused');
                } catch (_) {}
                closeUniversityRequiredModal();
                ensureSubscriptionAlertVisibility();
                ensureDirectionSetupPrompt();
                showNotification(data.message || 'Университет сохранён', 'success');
            } catch (err) {
                showNotification(err.message || 'Ошибка сохранения', 'error');
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = prev || 'Сохранить университет';
                }
            }
        });
    }

    async function fillProfileGroupSelect(user) {
        const wrap = document.getElementById('profileGroupWrap');
        const groupSelect = document.getElementById('profileGroupId');
        const facultySelect = document.getElementById('profileFacultyId');
        const courseSelect = document.getElementById('profileCourse');
        if (!wrap || !groupSelect) return;

        const facultyId = facultySelect?.value || user?.facultyId || '';
        const course = courseSelect?.value || user?.course || '';

        try {
            const params = new URLSearchParams();
            if (facultyId) params.set('facultyId', facultyId);
            if (course) params.set('course', course);
            const res = await fetch(`${API_URL}/schedule/kgma/profile-groups?${params.toString()}`, {
                headers: currentToken ? { Authorization: `Bearer ${currentToken}` } : {}
            });
            if (!res.ok) {
                wrap.style.display = 'none';
                return;
            }
            const data = await res.json();
            if (!data.isKgma) {
                wrap.style.display = 'none';
                return;
            }

            wrap.style.display = '';
            if (data.needDirection) {
                groupSelect.innerHTML = '<option value="">Сначала выберите факультет и курс</option>';
                return;
            }

            const groups = Array.isArray(data.groups) ? data.groups : [];
            groupSelect.innerHTML = groups.length
                ? '<option value="">Выберите группу</option>'
                  + groups.map((g) => `<option value="${g.id}" data-name="${escapeHtmlStr(g.name)}">${escapeHtmlStr(g.name)}</option>`).join('')
                : `<option value="">${escapeHtmlStr(data.error || 'Группы не найдены для этого курса')}</option>`;

            const selected = user?.kgmaGroupId || data.selectedGroupId;
            if (selected && groupSelect.querySelector(`option[value="${CSS.escape(String(selected))}"]`)) {
                groupSelect.value = String(selected);
            } else {
                groupSelect.value = '';
            }
        } catch (e) {
            wrap.style.display = 'none';
        }
    }

    async function fillProfileDirectionForm(user) {
        const facultySelect = document.getElementById('profileFacultyId');
        const courseSelect = document.getElementById('profileCourse');
        const form = document.getElementById('directionForm');
        if (!facultySelect || !courseSelect) return;

        const uniId = user.universityId || user.University?.id;
        if (!uniId) {
            facultySelect.innerHTML = '<option value="">Сначала укажите университет</option>';
            return;
        }

        try {
            const res = await fetch(`${API_URL}/tests/faculties?universityId=${encodeURIComponent(uniId)}`, {
                headers: currentToken ? { Authorization: `Bearer ${currentToken}` } : {}
            });
            const faculties = res.ok ? await res.json() : [];
            facultySelect.innerHTML = faculties.length
                ? faculties.map((f) => `<option value="${f.id}">${f.name}</option>`).join('')
                : '<option value="">Нет факультетов</option>';

            let facultyId = user.facultyId ? String(user.facultyId) : '';
            if (facultyId && !facultySelect.querySelector(`option[value="${CSS.escape(facultyId)}"]`)) {
                // Старый «Лечфак» скрыт — берём «Лечебное дело №1» или первый в списке
                const lech1 = faculties.find((f) =>
                    f.shortName === 'Леч №1' || f.name === 'Лечебное дело №1'
                );
                facultyId = lech1 ? String(lech1.id) : (faculties[0] ? String(faculties[0].id) : '');
            }
            if (facultyId) facultySelect.value = facultyId;
            if (user.course) courseSelect.value = String(user.course);
            await fillProfileGroupSelect(user);
        } catch (e) {
            facultySelect.innerHTML = '<option value="">Ошибка загрузки</option>';
        }

        if (facultySelect && !facultySelect.dataset.groupBound) {
            facultySelect.dataset.groupBound = '1';
            facultySelect.addEventListener('change', () => fillProfileGroupSelect(currentUser));
        }
        if (courseSelect && !courseSelect.dataset.groupBound) {
            courseSelect.dataset.groupBound = '1';
            courseSelect.addEventListener('change', () => fillProfileGroupSelect(currentUser));
        }

        if (form && !form.dataset.bound) {
            form.dataset.bound = '1';
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                try {
                    const groupSelect = document.getElementById('profileGroupId');
                    const groupOption = groupSelect?.selectedOptions?.[0];
                    const kgmaGroupId = groupSelect?.value || '';
                    const payload = {
                        facultyId: parseInt(facultySelect.value, 10),
                        course: parseInt(courseSelect.value, 10)
                    };
                    if (kgmaGroupId) {
                        payload.kgmaGroupId = kgmaGroupId;
                        payload.groupName = groupOption?.dataset?.name || groupOption?.textContent || '';
                    } else if (groupSelect) {
                        payload.kgmaGroupId = '';
                        payload.groupName = '';
                    }

                    const res = await fetch(`${API_URL}/auth/direction`, {
                        method: 'PUT',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: `Bearer ${currentToken}`
                        },
                        body: JSON.stringify(payload)
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) throw new Error(data.error || 'Ошибка сохранения');
                    currentUser = data.user;
                    await fillProfileGroupSelect(currentUser);
                    await loadMyScheduleProfile(currentUser);
                    try {
                        sessionStorage.removeItem('dirSetupPrompted');
                        sessionStorage.removeItem('dirSetupFocused');
                    } catch (_) {}
                    if (!userNeedsDirection()) {
                        closeDirectionRequiredModal();
                    } else {
                        focusDirectionSelector({ scroll: true, notify: true });
                    }
                    ensureSubscriptionAlertVisibility();
                    showNotification(
                        userNeedsDirection()
                            ? 'Сохранено. Для КГМА ещё выберите группу и сохраните снова.'
                            : 'Направление сохранено',
                        userNeedsDirection() ? 'warning' : 'success'
                    );
                } catch (err) {
                    showNotification(err.message || 'Ошибка сохранения', 'error');
                }
            });
        }
    }

    const MY_SCHEDULE_DAY_NAMES = {
        1: 'Понедельник',
        2: 'Вторник',
        3: 'Среда',
        4: 'Четверг',
        5: 'Пятница',
        6: 'Суббота',
        7: 'Воскресенье'
    };

    function renderMyScheduleWeek(week) {
        const box = document.getElementById('myScheduleContent');
        if (!box) return;

        if (week.empty || !(week.days || []).length) {
            box.innerHTML = `<p class="schedule-empty">${escapeHtmlStr(week.message || 'На эту неделю занятий нет')}</p>`;
            return;
        }

        box.innerHTML = (week.days || []).map((day) => {
            const lessons = (day.lessons || []).map((les) => `
                <li class="schedule-lesson">
                    <div class="schedule-lesson-time">${escapeHtmlStr(les.timeLabel || `${les.timeStart || ''}-${les.timeEnd || ''}`)}</div>
                    <div>
                        <div class="schedule-lesson-subject">${escapeHtmlStr(les.subjectName)}</div>
                        <div class="schedule-lesson-meta">${escapeHtmlStr(les.lessonTypeLabel || '')}${les.room ? ` · ${escapeHtmlStr(les.room)}` : ''}${les.teacher ? ` · ${escapeHtmlStr(les.teacher)}` : ''}</div>
                    </div>
                </li>
            `).join('');

            const title = `${MY_SCHEDULE_DAY_NAMES[day.dayOfWeek] || day.date} · ${day.date}`;
            return `
                <section class="schedule-day-block">
                    <h2 class="schedule-day-title">${escapeHtmlStr(title)}</h2>
                    <ul class="schedule-lesson-list">${lessons}</ul>
                </section>
            `;
        }).join('');
    }

    async function loadMyScheduleProfile(user) {
        const card = document.getElementById('myScheduleCard');
        const box = document.getElementById('myScheduleContent');
        const weekLabel = document.getElementById('myScheduleWeekLabel');
        const groupLabel = document.getElementById('myScheduleGroupLabel');
        if (!card || !box) return;

        const hasGroup = !!(user?.kgmaGroupId || user?.groupName);
        if (!hasGroup) {
            card.style.display = 'none';
            return;
        }

        card.style.display = '';
        box.innerHTML = '<p class="schedule-empty">Загрузка…</p>';
        if (groupLabel) {
            groupLabel.textContent = user.groupName
                ? `Группа: ${user.groupName}`
                : 'Группа указана в профиле';
        }

        try {
            const res = await fetch(`${API_URL}/schedule/my/week`, {
                headers: currentToken ? { Authorization: `Bearer ${currentToken}` } : {}
            });
            const week = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(week.error || 'Ошибка загрузки');

            if (weekLabel && week.weekStart && week.weekEnd) {
                weekLabel.textContent = `Неделя ${week.weekStart} — ${week.weekEnd}`;
            }
            renderMyScheduleWeek(week);
        } catch (error) {
            box.innerHTML = `<p class="schedule-empty">${escapeHtmlStr(error.message || 'Не удалось загрузить расписание')}</p>`;
        }
    }

    async function loadProfile() {
        if (!currentUser || !currentToken) {
            console.error('Пользователь не авторизован');
            return;
        }

        async function loadProfileReferrals(user) {
            const block = document.getElementById('ugcReferralsBlock');
            const countEl = document.getElementById('ugcReferralCount');
            const listEl = document.getElementById('ugcReferralsProfileList');
            const helpEl = document.getElementById('referralHelpText');
            if (!block) return;

            // Показываем блок рефералов для UGC (и если уже есть приглашённые)
            const showBlock = user.isUgc === true || (user.referralCount && user.referralCount > 0);
            if (!showBlock) {
                block.style.display = 'none';
                return;
            }
            block.style.display = 'block';
            if (helpEl && user.isUgc) {
                helpEl.textContent = 'UGC-аккаунт: полный доступ к платформе. Делитесь ссылкой — приглашённые пользователи отображаются ниже.';
            }
            if (countEl) countEl.textContent = user.referralCount != null ? user.referralCount : '…';

            try {
                const res = await fetch(`${API_URL}/auth/referrals`, {
                    headers: { 'Authorization': `Bearer ${currentToken}` }
                });
                if (!res.ok) return;
                const data = await res.json();
                if (countEl) countEl.textContent = data.count || 0;
                if (!listEl) return;
                const rows = data.referrals || [];
                if (!rows.length) {
                    listEl.innerHTML = '<p style="color: var(--text-secondary); margin: 0;">Пока никто не зарегистрировался по вашей ссылке</p>';
                    return;
                }
                listEl.innerHTML = `
                    <table class="admin-table" style="width:100%; font-size: 0.9rem;">
                        <thead>
                            <tr>
                                <th>Никнейм</th>
                                <th>Email</th>
                                <th>Регистрация</th>
                                <th>Подписка</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rows.map((r) => `
                                <tr>
                                    <td>${r.username || '—'}</td>
                                    <td>${r.email || '—'}</td>
                                    <td>${r.createdAt ? new Date(r.createdAt).toLocaleDateString('ru-RU') : '—'}</td>
                                    <td>${r.hasActiveSubscription ? 'Активна' : (r.subscriptionEndDate ? new Date(r.subscriptionEndDate).toLocaleDateString('ru-RU') : 'Нет')}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                `;
            } catch (e) {
                console.warn('Не удалось загрузить рефералов:', e);
            }
        }

        try {
            // Загружаем информацию о пользователе
            const userResponse = await fetch(`${API_URL}/auth/me`, {
                headers: {
                    'Authorization': `Bearer ${currentToken}`
                }
            });

            if (!userResponse.ok) {
                console.error('❌ Failed to load user data:', {
                    status: userResponse.status,
                    statusText: userResponse.statusText
                });
                if (userResponse.status === 401) {
                    logout();
                    window.location.href = '/login';
                    return;
                }
                throw new Error(`Failed to load user: ${userResponse.status}`);
            }

            if (userResponse.ok) {
                const userData = await userResponse.json();
                const user = userData.user;

                console.log('📋 User data loaded:', {
                    id: user?.id,
                    username: user?.username,
                    email: user?.email,
                    subscriptionEndDate: user?.subscriptionEndDate,
                    coins: user?.coins
                });

                const usernameEl = document.getElementById('userUsername');
                const emailEl = document.getElementById('userEmail');
                const createdAtEl = document.getElementById('userCreatedAt');

                if (usernameEl && user.username) usernameEl.textContent = user.username;
                if (emailEl && user.email) emailEl.textContent = user.email;
                const universityEl = document.getElementById('userUniversity');
                const uniLabel = user.University
                    ? `${user.University.shortName} — ${user.University.name}`
                    : 'Не указан';
                if (universityEl) {
                    universityEl.textContent = uniLabel;
                }
                await loadProfileUniversitiesSelect(user.universityId);
                bindChangeUniversityForm();

                const heroName = document.getElementById('profileHeroName');
                const heroAvatar = document.getElementById('profileHeroAvatar');
                const heroLine = document.getElementById('profileHeroLine');
                const heroSubBadge = document.getElementById('profileHeroSubBadge');
                const heroCoinsBadge = document.getElementById('profileHeroCoinsBadge');
                const displayName = user.username || 'Студент';
                if (heroName) heroName.textContent = displayName;
                if (heroAvatar) heroAvatar.textContent = userInitials(displayName);
                if (heroLine) {
                    heroLine.textContent = [user.email, uniLabel !== 'Не указан' ? uniLabel : null].filter(Boolean).join(' · ');
                }
                if (heroCoinsBadge) heroCoinsBadge.textContent = `${user.coins || 0} монет`;
                if (heroSubBadge) {
                    const uniActive = hasActiveSubscription();
                    const usmleActive = hasActiveUsmleSubscription();
                    if (uniActive && usmleActive) heroSubBadge.textContent = 'Университет + USMLE';
                    else if (uniActive) heroSubBadge.textContent = 'Подписка активна';
                    else if (usmleActive) heroSubBadge.textContent = 'USMLE активен';
                    else heroSubBadge.textContent = 'Нет подписки';
                    heroSubBadge.classList.toggle('is-ok', uniActive || usmleActive);
                    heroSubBadge.classList.toggle('is-warn', !(uniActive || usmleActive));
                }

                // Направление: факультет + курс
                await fillProfileDirectionForm(user);
                await loadMyScheduleProfile(user);
                if (createdAtEl && user.createdAt) {
                    createdAtEl.textContent = formatDateRu(user.createdAt);
                }

                // Обновляем баланс монеток
                const coinsEl = document.getElementById('userCoins');
                if (coinsEl) {
                    coinsEl.textContent = user.coins || 0;
                }

                // Обновляем дату окончания подписки (университет + USMLE)
                const subscriptionEndEl = document.getElementById('userSubscriptionEnd');
                const usmleEndEl = document.getElementById('userUsmleSubscriptionEnd');

                const renderSubEnd = (el, endRaw, emptyLabel) => {
                    if (!el) return;
                    if (endRaw == null || endRaw === '') {
                        el.textContent = emptyLabel;
                        el.style.color = 'var(--text-secondary)';
                        return;
                    }
                    const endDate = parseCalendarDate(endRaw);
                    if (!endDate) {
                        el.textContent = 'Ошибка формата даты';
                        el.style.color = 'var(--danger-color)';
                        return;
                    }
                    const isActive = endDate > new Date();
                    const daysLeft = calendarDaysLeft(endRaw);
                    let text = formatDateRu(endRaw, { withTime: true });
                    if (isActive && daysLeft != null && daysLeft <= 7) {
                        const n = daysLeft;
                        text += ` (осталось ${n} ${n === 1 ? 'день' : n < 5 ? 'дня' : 'дней'})`;
                        el.style.color = 'var(--warning-color, #f59e0b)';
                    } else if (isActive) {
                        el.style.color = 'var(--success-color)';
                    } else {
                        text += ' (истекла)';
                        el.style.color = 'var(--danger-color)';
                    }
                    el.textContent = text;
                };

                renderSubEnd(subscriptionEndEl, user.subscriptionEndDate, 'Нет активной подписки');
                renderSubEnd(usmleEndEl, user.usmleSubscriptionEndDate, 'Нет подписки USMLE');

                const renewBtn = document.getElementById('renewSubscriptionBtn');
                if (renewBtn) renewBtn.style.display = 'inline-block';

                // Обновляем реферальную ссылку
                const referralLinkEl = document.getElementById('referralLink');
                if (referralLinkEl) {
                    if (user.referralCode) {
                        // Используем более надежный способ получения базового URL
                        let baseUrl = window.location.origin;
                        // Если origin пустой, используем протокол + хост
                        if (!baseUrl || baseUrl === 'null' || baseUrl === 'undefined') {
                            baseUrl = `${window.location.protocol}//${window.location.host}`;
                        }
                        // Если и это не работает, используем дефолтный домен
                        if (!baseUrl || baseUrl === 'null' || baseUrl === 'undefined') {
                            baseUrl = 'https://stud.kg'; // Замените на ваш реальный домен
                        }
                        const referralUrl = `${baseUrl}/register?ref=${user.referralCode}`;
                        referralLinkEl.value = referralUrl;
                        referralLinkEl.disabled = false;
                        console.log('✅ Реферальная ссылка установлена:', referralUrl);
                    } else {
                        // Если кода нет, показываем сообщение
                        referralLinkEl.value = 'Генерация кода...';
                        referralLinkEl.disabled = true;
                        console.log('⏳ Реферальный код отсутствует, ожидаем генерацию...');
                        // Перезагружаем данные пользователя через секунду
                        setTimeout(async () => {
                            await fetchUser();
                            await loadProfile();
                        }, 1000);
                    }
                }

                // Обработчик кнопки копирования
                const copyBtn = document.getElementById('copyReferralLink');
                if (copyBtn) {
                    copyBtn.addEventListener('click', () => {
                        if (referralLinkEl && referralLinkEl.value) {
                            referralLinkEl.select();
                            referralLinkEl.setSelectionRange(0, 99999); // Для мобильных
                            document.execCommand('copy');
                            showNotification('Реферальная ссылка скопирована!', 'success');
                        }
                    });
                }

                // UGC: список и количество приглашённых
                await loadProfileReferrals(user);
            }

            // Загружаем статистику
            const response = await fetch(`${API_URL}/stats`, {
                headers: {
                    'Authorization': `Bearer ${currentToken}`
                }
            });

            if (!response.ok) {
                if (response.status === 401) {
                    // Токен недействителен
                    logout();
                    window.location.href = '/login';
                    return;
                }
                throw new Error('Ошибка загрузки статистики');
            }

            const data = await response.json();
            const stats = data.stats;

            // Обновляем статистику
            const statTestsEl = document.getElementById('statTests');
            const statQuestionsEl = document.getElementById('statQuestions');
            const statAccuracyEl = document.getElementById('statAccuracy');
            const statStreakEl = document.getElementById('statStreak');
            const statLongestStreakEl = document.getElementById('statLongestStreak');
            const statTimeSpentEl = document.getElementById('statTimeSpent');

            if (statTestsEl) statTestsEl.textContent = stats.totalTestsCompleted || 0;
            if (statQuestionsEl) statQuestionsEl.textContent = stats.totalQuestionsAnswered || 0;
            if (statAccuracyEl) statAccuracyEl.textContent = `${stats.accuracy || 0}%`;
            if (statStreakEl) statStreakEl.textContent = stats.currentStreak || 0;
            if (statLongestStreakEl) statLongestStreakEl.textContent = stats.longestStreak || 0;

            // Вычисляем общее время, проведенное в тестах
            let totalTimeSpent = 0;
            if (data.recentResults && Array.isArray(data.recentResults)) {
                totalTimeSpent = data.recentResults.reduce((sum, result) => {
                    return sum + (result.timeSpent || 0);
                }, 0);
            }

            // Конвертируем секунды в часы и минуты
            const hours = Math.floor(totalTimeSpent / 3600);
            const minutes = Math.floor((totalTimeSpent % 3600) / 60);
            if (statTimeSpentEl) {
                if (hours > 0) {
                    statTimeSpentEl.textContent = `${hours} ч ${minutes} мин`;
                } else {
                    statTimeSpentEl.textContent = `${minutes} мин`;
                }
            }

            const recentList = document.getElementById('recentResultsList');
            console.log('Загружено результатов:', data.recentResults?.length || 0);
            console.log('Данные результатов:', data.recentResults);

            if (data.recentResults && data.recentResults.length > 0) {
                recentList.innerHTML = data.recentResults.map(result => {
                    const percentage = Math.round((result.score / result.totalQuestions) * 100);
                    const date = new Date(result.createdAt);
                    const testName = result.Test?.name || 'Неизвестный тест';
                    const subjectName = result.Test?.Subject?.name || '';
                    const timeSpentMinutes = result.timeSpent ? Math.floor(result.timeSpent / 60) : 0;
                    const timeSpentSeconds = result.timeSpent ? result.timeSpent % 60 : 0;

                    return `
                    <div class="test-history-item" style="padding: 1.5rem; margin: 0.75rem 0; background: linear-gradient(135deg, var(--card-bg) 0%, var(--bg-secondary) 100%); border-radius: var(--radius-lg); border: 1px solid var(--border-light); border-left: 4px solid ${percentage >= 80 ? 'var(--success-color)' : percentage >= 60 ? 'var(--primary-color)' : 'var(--danger-color)'}; box-shadow: var(--shadow); transition: all 0.3s ease;">
                        <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 1rem; flex-wrap: wrap; gap: 1rem;">
                            <div style="flex: 1; min-width: 200px;">
                                <h4 style="font-size: 1.1rem; font-weight: 600; color: var(--text-color); margin-bottom: 0.5rem;">
                                    ${testName}
                                </h4>
                                ${subjectName ? `<p style="color: var(--text-muted); font-size: 0.875rem; margin-bottom: 0.5rem;">${subjectName}</p>` : ''}
                                <div style="display: flex; gap: 1.5rem; flex-wrap: wrap; margin-top: 0.75rem;">
                                    <div>
                                        <p style="font-size: 1.5rem; font-weight: 700; color: var(--primary-color); line-height: 1;">
                                            ${result.score}/${result.totalQuestions}
                                        </p>
                                        <p style="color: var(--text-muted); font-size: 0.875rem; margin-top: 0.25rem;">Правильных ответов</p>
                                    </div>
                                    <div>
                                        <p style="font-size: 1.5rem; font-weight: 700; color: ${percentage >= 80 ? 'var(--success-color)' : percentage >= 60 ? 'var(--primary-color)' : 'var(--danger-color)'}; line-height: 1;">
                                            ${percentage}%
                                        </p>
                                        <p style="color: var(--text-muted); font-size: 0.875rem; margin-top: 0.25rem;">Точность</p>
                                    </div>
                                    ${result.timeSpent ? `
                                        <div>
                                            <p style="font-size: 1.5rem; font-weight: 700; color: var(--text-secondary); line-height: 1;">
                                                ${timeSpentMinutes}:${timeSpentSeconds.toString().padStart(2, '0')}
                                            </p>
                                            <p style="color: var(--text-muted); font-size: 0.875rem; margin-top: 0.25rem;">Время</p>
                                        </div>
                                    ` : ''}
                                </div>
                            </div>
                        </div>
                        <div style="display: flex; justify-content: space-between; align-items: center; padding-top: 0.75rem; border-top: 1px solid var(--border-light); flex-wrap: wrap; gap: 1rem;">
                            <p style="color: var(--text-muted); font-size: 0.875rem; margin: 0;">
                                ${date.toLocaleDateString('ru-RU', {
                        year: 'numeric',
                        month: 'long',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit'
                    })}
                            </p>
                            <div style="display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap;">
                                <span style="padding: 0.25rem 0.75rem; border-radius: 0.25rem; font-size: 0.875rem; font-weight: 600; background-color: ${percentage >= 80 ? 'rgba(16, 185, 129, 0.1)' : percentage >= 60 ? 'rgba(37, 99, 235, 0.1)' : 'rgba(220, 38, 38, 0.1)'}; color: ${percentage >= 80 ? 'var(--success-color)' : percentage >= 60 ? 'var(--primary-color)' : 'var(--danger-color)'};">
                                    ${percentage >= 80 ? 'Отлично' : percentage >= 60 ? 'Хорошо' : 'Нужно улучшить'}
                                </span>
                                <button class="btn btn-secondary" onclick="showTestAnalysis(${result.id})" style="padding: 0.5rem 1rem; font-size: 0.875rem;">
                                    Разбор
                                </button>
                            </div>
                        </div>
                    </div>
                `;
                }).join('');
            } else {
                if (recentList) {
                    recentList.innerHTML = `
                    <div style="text-align: center; padding: 3rem 2rem; background-color: var(--bg-secondary); border-radius: var(--radius-lg); border: 1px solid var(--border-light);">
                        <div style="font-size: 1.1rem; font-weight: 700; margin-bottom: 1rem; color: var(--text-muted);">Нет результатов</div>
                        <h3 style="margin-bottom: 0.5rem; color: var(--text-color);">Нет результатов прохождения тестов</h3>
                        <p style="color: var(--text-secondary); margin-bottom: 1.5rem;">Начните прохождение тестов, чтобы увидеть здесь свою статистику</p>
                        <a href="/tests" class="btn btn-primary">Начать тестирование</a>
                    </div>
                `;
                }
            }

        } catch (error) {
            console.error('Ошибка загрузки профиля:', error);
            if (error.message && (error.message.includes('401') || error.message.includes('Unauthorized'))) {
                logout();
                window.location.href = '/login';
            } else {
                showNotification('Ошибка загрузки профиля', 'error');
            }
        }
    }

    // Изменение пароля
    async function handleChangePassword(e) {
        e.preventDefault();

        if (!currentUser || !currentToken) {
            showNotification('Необходимо войти в систему', 'error');
            return;
        }

        const formData = new FormData(e.target);
        const currentPassword = formData.get('currentPassword');
        const newPassword = formData.get('newPassword');
        const confirmNewPassword = formData.get('confirmNewPassword');

        // Валидация
        if (newPassword.length < 6) {
            showNotification('Новый пароль должен содержать минимум 6 символов', 'error');
            return;
        }

        if (newPassword !== confirmNewPassword) {
            showNotification('Пароли не совпадают', 'error');
            return;
        }

        try {
            const response = await fetch(`${API_URL}/auth/change-password`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${currentToken}`
                },
                body: JSON.stringify({
                    currentPassword,
                    newPassword
                })
            });

            const result = await response.json();

            if (response.ok) {
                showNotification('Пароль успешно изменен', 'success');
                e.target.reset();
            } else {
                showNotification(result.error || 'Ошибка изменения пароля', 'error');
            }
        } catch (error) {
            console.error('Ошибка изменения пароля:', error);
            showNotification('Ошибка соединения', 'error');
        }
    }

    // Уведомления
    function showNotification(message, type = 'success') {
        const notification = document.getElementById('notification');
        if (!notification) return;

        // Убираем предыдущее уведомление, если оно есть
        notification.classList.remove('show');
        notification.style.opacity = '0';
        notification.style.transform = 'translateX(400px) scale(0.9)';

        // Небольшая задержка для плавного перехода
        setTimeout(() => {
            notification.textContent = message;
            notification.className = `notification ${type}`;
            notification.style.opacity = '';
            notification.style.transform = '';

            // Добавляем класс show для анимации появления
            setTimeout(() => {
                notification.classList.add('show');
            }, 10);

            // Убираем уведомление через 3 секунды
            setTimeout(() => {
                notification.classList.remove('show');
                // Дополнительная задержка для завершения анимации скрытия
                setTimeout(() => {
                    notification.textContent = '';
                    notification.className = 'notification';
                }, 400);
            }, 3000);
        }, 50);
    }

    function redirectToLoginAfterSessionExpired() {
        localStorage.removeItem('token');
        showNotification('Сессия истекла. Войдите снова — подписка сохранена.', 'error');
        const next = window.location.pathname + window.location.search;
        setTimeout(() => {
            window.location.href = `/login?next=${encodeURIComponent(next)}`;
        }, 800);
    }

    /**
     * Сервер отказал в доступе к тесту. Окно подписки показываем, только если подписки действительно нет:
     * отказ у подписчика означает истёкшую сессию (токен с лицом живёт до 4 дней) или другую причину.
     * @returns {Promise<boolean>} true — показано окно подписки
     */
    async function showSubscriptionRequiredModal(programHint, reason) {
        const program = programHint === 'usmle' || getProgramType() === 'usmle' ? 'usmle' : 'university';
        if (sessionExpired) {
            redirectToLoginAfterSessionExpired();
            return false;
        }
        if (localStorage.getItem('token')) {
            await loadUser({ force: true });
            if (sessionExpired) {
                redirectToLoginAfterSessionExpired();
                return false;
            }
            const hasAccess = program === 'usmle' ? hasActiveUsmleSubscription() : hasActiveSubscription();
            if (hasAccess) {
                showNotification(reason || 'Не удалось открыть тест. Обновите страницу и попробуйте ещё раз.', 'error');
                return false;
            }
        }
        const modal = document.getElementById('registerModal');
        if (!modal) {
            window.location.href = currentUser ? subscriptionsUrl(program) : '/register';
            return;
        }

        const titleEl = document.getElementById('registerModalTitle');
        const textEl = document.getElementById('registerModalText');
        const primaryBtn = document.getElementById('subscriptionModalPrimaryBtn');
        const secondaryBtn = document.getElementById('subscriptionModalSecondaryBtn');

        if (titleEl) {
            titleEl.textContent = program === 'usmle'
                ? 'Нужна подписка USMLE'
                : 'Подписка требуется';
        }
        if (textEl) {
            if (program === 'usmle') {
                textEl.textContent = currentUser
                    ? 'Сейчас доступны только бесплатные банки USMLE. Оформите подписку — откроется полный доступ ко всем материалам.'
                    : 'Сейчас доступны только бесплатные банки. Зарегистрируйтесь — после оплаты откроется полный доступ к USMLE.';
            } else {
                textEl.textContent = currentUser
                    ? 'Оформите или продлите подписку во вкладке «Подписки», чтобы открыть платные тесты.'
                    : 'Без регистрации доступны только бесплатные тесты. Зарегистрируйтесь — после оплаты откроется полный доступ.';
            }
        }
        if (primaryBtn) {
            primaryBtn.href = currentUser ? subscriptionsUrl(program) : '/register';
            primaryBtn.textContent = currentUser ? 'К подпискам' : 'Регистрация и оплата';
        }
        if (secondaryBtn) {
            if (currentUser) {
                secondaryBtn.style.display = 'none';
            } else {
                secondaryBtn.style.display = 'inline-flex';
                secondaryBtn.href = '/login';
                secondaryBtn.textContent = 'Войти';
            }
        }

        modal.style.display = 'block';

        if (!modal.dataset.boundClose) {
            modal.dataset.boundClose = '1';
            modal.addEventListener('click', (e) => {
                if (e.target === modal) closeRegisterModal();
            });
            const closeBtn = document.getElementById('registerModalClose');
            if (closeBtn) closeBtn.addEventListener('click', closeRegisterModal);
        }
        return true;
    }

    function showRegisterModal() {
        showSubscriptionRequiredModal();
    }

    function closeRegisterModal() {
        const modal = document.getElementById('registerModal');
        if (modal) {
            modal.style.display = 'none';
        }
    }

    async function toggleFavorite(questionId) {
        if (!currentUser) {
            showNotification('Необходимо войти в систему', 'error');
            return;
        }

        try {
            const checkResponse = await fetch(`${API_URL}/questions/${questionId}/favorite`, {
                headers: {
                    'Authorization': `Bearer ${currentToken}`
                }
            });
            const checkData = await checkResponse.json();
            const isFavorite = checkData.isFavorite;

            const method = isFavorite ? 'DELETE' : 'POST';
            const response = await fetch(`${API_URL}/questions/${questionId}/favorite`, {
                method: method,
                headers: {
                    'Authorization': `Bearer ${currentToken}`
                }
            });

            if (response.ok) {
                const nextFav = !isFavorite;
                const message = isUsmleTestSession()
                    ? (nextFav ? 'Вопрос отмечен флажком' : 'Флажок снят')
                    : (isFavorite ? 'Вопрос удален из избранного' : 'Вопрос добавлен в избранное');
                showNotification(message, 'success');
                if (nextFav) sessionFavoriteIds.add(Number(questionId));
                else sessionFavoriteIds.delete(Number(questionId));
                updateFavoriteButton(questionId, nextFav);
                if (usesExamChrome()) renderUsmleQuestionNav();
            }
        } catch (error) {
            console.error('Ошибка изменения избранного:', error);
            showNotification('Ошибка изменения избранного', 'error');
        }
    }

    async function checkFavoriteStatus(questionId) {
        if (usesExamChrome()) {
            updateFavoriteButton(questionId, sessionFavoriteIds.has(Number(questionId)));
            return;
        }
        try {
            const response = await fetch(`${API_URL}/questions/${questionId}/favorite`, {
                headers: {
                    'Authorization': `Bearer ${currentToken}`
                }
            });
            const data = await response.json();
            if (data.isFavorite) sessionFavoriteIds.add(Number(questionId));
            else sessionFavoriteIds.delete(Number(questionId));
            updateFavoriteButton(questionId, data.isFavorite);
        } catch (error) {
            console.error('Ошибка проверки избранного:', error);
        }
    }

    function updateFavoriteButton(questionId, isFavorite) {
        if (isFavorite) {
            sessionFavoriteIds.add(Number(questionId));
        } else {
            sessionFavoriteIds.delete(Number(questionId));
        }

        const btn = document.getElementById(`favoriteBtn${questionId}`);
        const icon = document.getElementById(`favoriteIcon${questionId}`);
        if (btn && icon) {
            const usmleFav = usesExamChrome() || btn.classList.contains('usmle-flag-btn');
            if (usmleFav) {
                btn.classList.add('usmle-flag-btn');
                icon.innerHTML = favoriteFlagSvg(!!isFavorite);
                btn.title = isFavorite ? 'Снять флажок' : 'Отметить флажком';
            } else {
                icon.textContent = isFavorite ? '⭐' : '☆';
                btn.title = isFavorite ? 'Удалить из избранного' : 'Добавить в избранное';
            }
            if (isFavorite) btn.classList.add('favorite-active');
            else btn.classList.remove('favorite-active');
        }

        if (usesExamChrome()) {
            updateUsmleToolbarChrome(currentQuestions?.[currentQuestionIndex]);
            renderUsmleQuestionNav();
        }
    }


    // Новости
    async function loadNews() {
        const newsList = document.getElementById('newsList');
        if (!newsList) return;

        try {
            const response = await fetch(`${API_URL}/news`);
            if (!response.ok) {
                throw new Error('Ошибка загрузки новостей');
            }

            const news = await response.json();
            if (!news || news.length === 0) {
                newsList.innerHTML = '<p style="color: var(--text-muted); text-align: center; padding: 2rem;">Пока нет опубликованных новостей</p>';
                return;
            }

            newsList.innerHTML = news.map((item, index) => {
                const date = new Date(item.publishedAt || item.createdAt);
                return `
                <article class="news-card" style="animation-delay: ${index * 0.15}s;">
                    <div class="news-card-header">
                        <div class="news-icon">${item.icon || '📰'}</div>
                        <div class="news-meta">
                            <span class="news-category">${item.category || 'Обновления'}</span>
                            <span class="news-date">${date.toLocaleDateString('ru-RU', { year: 'numeric', month: 'long', day: 'numeric' })}</span>
                        </div>
                    </div>
                    <h3 class="news-title">${item.title}</h3>
                    <p class="news-content">${item.content}</p>
                </article>
            `;
            }).join('');
        } catch (error) {
            console.error('Ошибка загрузки новостей:', error);
            newsList.innerHTML = '<p style="color: var(--error-color); text-align: center; padding: 2rem;">Не удалось загрузить новости</p>';
        }
    }

    // Обратная связь
    async function handleContact(e) {
        e.preventDefault();
        const formData = new FormData(e.target);
        const data = Object.fromEntries(formData);

        try {
            const response = await fetch(`${API_URL}/contact`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });

            const result = await response.json();

            if (response.ok) {
                showNotification('Спасибо за ваше сообщение! Мы свяжемся с вами в ближайшее время.', 'success');
                e.target.reset();
            } else {
                if (result.errors && Array.isArray(result.errors)) {
                    const errorMessages = result.errors.map(err => err.msg || err.message).join(', ');
                    showNotification(errorMessages, 'error');
                } else {
                    showNotification(result.error || 'Ошибка отправки сообщения', 'error');
                }
            }
        } catch (error) {
            console.error('Ошибка отправки сообщения:', error);
            showNotification('Ошибка соединения. Попробуйте позже.', 'error');
        }
    }

    function openQuestionErrorModal() {
        const modal = document.getElementById('questionErrorModal');
        const reason = document.getElementById('errorReason');
        if (!modal) return;
        modal.style.display = 'block';
        if (reason) reason.focus();
    }

    function closeQuestionErrorModal() {
        const modal = document.getElementById('questionErrorModal');
        const reason = document.getElementById('errorReason');
        if (!modal) return;
        modal.style.display = 'none';
        if (reason) reason.value = '';
    }

    async function handleQuestionErrorReport(e) {
        e.preventDefault();
        const question = currentQuestions[currentQuestionIndex];
        if (!question) {
            showNotification('Не удалось определить текущий вопрос', 'error');
            return;
        }

        const reasonEl = document.getElementById('errorReason');
        const reason = String(reasonEl?.value || '').trim();
        if (reason.length < 5) {
            showNotification('Опишите проблему подробнее (минимум 5 символов)', 'error');
            return;
        }

        const payload = {
            questionId: question.id,
            testId: currentTestId || window.currentTestId || question.testId,
            questionNumber: currentQuestionIndex + 1,
            questionText: question.text || '',
            reason
        };

        if (currentUser?.username) {
            payload.guestName = currentUser.username;
        }
        if (currentUser?.email) {
            payload.guestEmail = currentUser.email;
        }

        try {
            const headers = { 'Content-Type': 'application/json' };
            if (currentToken) {
                headers.Authorization = `Bearer ${currentToken}`;
            }

            const response = await fetch(`${API_URL}/test-error-report`, {
                method: 'POST',
                headers,
                body: JSON.stringify(payload)
            });
            const result = await response.json().catch(() => ({}));

            if (!response.ok) {
                if (result.errors && Array.isArray(result.errors)) {
                    const errorMessages = result.errors.map(err => err.msg || err.message).join(', ');
                    showNotification(errorMessages, 'error');
                } else {
                    showNotification(result.error || 'Ошибка отправки отчета', 'error');
                }
                return;
            }

            showNotification(
                result.message || (currentToken
                    ? 'Отчёт отправлен. После исправления начислим 10 монет. Спасибо!'
                    : 'Отчёт отправлен администратору. Спасибо!'),
                'success'
            );
            closeQuestionErrorModal();
        } catch (error) {
            console.error('Ошибка отправки отчета об ошибке вопроса:', error);
            showNotification('Ошибка соединения. Попробуйте позже.', 'error');
        }
    }

    // Продление подписки — на странице /subscriptions
    function renewSubscription() {
        if (document.getElementById('subsPlans')) {
            document.getElementById('subsPlans')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }
        window.location.href = '/subscriptions';
    }

    let selectedPlan = { months: 1, price: 500, programType: 'university' };

    function formatPlanPriceHtml(price, oldPrice) {
        const p = Math.round(Number(price));
        if (oldPrice != null && Number(oldPrice) > Number(price)) {
            return `<span class="old">${Math.round(Number(oldPrice))}</span>${p} сом`;
        }
        return `${p} сом`;
    }

    function planDesc(months) {
        if (months === 12) return 'Максимальная выгода';
        if (months === 3) return 'Полный доступ на 3 месяца';
        return 'Полный доступ на 1 месяц';
    }

    async function fetchSubscriptionPlans(programType) {
        const token = currentToken || localStorage.getItem('token');
        if (!token) return null;
        const program = programType || selectedPlan.programType || 'university';
        const response = await fetch(`/api/payments/plans?program=${encodeURIComponent(program)}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!response.ok) {
            const err = await response.json().catch(() => ({}));
            throw new Error(err.error || 'Не удалось загрузить тарифы');
        }
        return response.json();
    }

    function renderSubscriptionPlans(plans, { preferMonths, programType, containerId } = {}) {
        const program = programType || selectedPlan.programType || 'university';
        const subsPlans = document.getElementById(containerId || (program === 'usmle' ? 'usmleSubsPlans' : 'subsPlans'));
        const renewalPlans = program === 'university' ? document.getElementById('renewalPlans') : null;
        const list = Array.isArray(plans) ? plans.filter((p) => p.isActive !== false) : [];

        if (!list.length) {
            const empty = '<p style="color: var(--text-muted);">Нет доступных тарифов</p>';
            if (subsPlans) subsPlans.innerHTML = empty;
            if (renewalPlans) renewalPlans.innerHTML = empty;
            return;
        }

        const pickMonths = preferMonths && list.some((p) => Number(p.months) === Number(preferMonths))
            ? Number(preferMonths)
            : Number(list[0].months);

        if (subsPlans) {
            subsPlans.innerHTML = list.map((p) => {
                const selected = Number(p.months) === pickMonths ? ' selected' : '';
                const months = Number(p.months);
                const isBest = months === 12 || (p.oldPrice != null && Number(p.oldPrice) > Number(p.price) * 1.2);
                const badge = months === 12
                    ? '<span class="subs-plan-badge">Выгодно</span>'
                    : (months === 3 ? '<span class="subs-plan-badge">Популярный</span>' : '');
                const bestClass = isBest ? ' subs-plan--best' : '';
                return `
                <div class="subs-plan${selected}${bestClass}" data-months="${p.months}" data-price="${p.price}" data-program="${program}" onclick="selectPlan(this)" role="button" tabindex="0">
                    ${badge}
                    <div class="subs-plan-name">${p.title || planDesc(months)}</div>
                    <div class="subs-plan-price">${formatPlanPriceHtml(p.price, p.oldPrice)}</div>
                    <div class="subs-plan-desc">${planDesc(months)}</div>
                    <span class="subs-plan-check" aria-hidden="true"></span>
                </div>`;
            }).join('');
        }

        if (renewalPlans) {
            renewalPlans.innerHTML = list.map((p) => {
                const selected = Number(p.months) === pickMonths ? ' selected' : '';
                const priceInner = p.oldPrice != null && Number(p.oldPrice) > Number(p.price)
                    ? `<span style="text-decoration: line-through; color: var(--text-muted); margin-right: 0.25rem;">${Math.round(Number(p.oldPrice))}</span>${Math.round(Number(p.price))} сом`
                    : `${Math.round(Number(p.price))} сом`;
                return `
                <div class="plan-card${selected}" data-months="${p.months}" data-price="${p.price}" data-program="${program}" onclick="selectPlan(this)">
                    <div class="plan-header">
                        <span class="plan-name">${p.title || planDesc(p.months)}</span>
                        <span class="plan-price">${priceInner}</span>
                    </div>
                </div>`;
            }).join('');
        }

        const first = list.find((p) => Number(p.months) === pickMonths) || list[0];
        selectedPlan = {
            months: Number(first.months),
            price: Math.round(Number(first.price)),
            programType: program
        };
        updateRenewalTotal();
    }

    async function loadAndRenderSubscriptionPlans(preferMonths, programType) {
        try {
            const program = programType || 'university';
            const data = await fetchSubscriptionPlans(program);
            if (!data) return;
            renderSubscriptionPlans(data.plans || [], {
                preferMonths: preferMonths || selectedPlan.months,
                programType: program
            });
        } catch (error) {
            console.error('loadAndRenderSubscriptionPlans:', error);
            const msg = `<p style="color: var(--text-muted);">${error.message || 'Ошибка загрузки тарифов'}</p>`;
            const el = document.getElementById(programType === 'usmle' ? 'usmleSubsPlans' : 'subsPlans');
            if (el) el.innerHTML = msg;
        }
    }

    function updateRenewalTotal() {
        const program = selectedPlan.programType === 'usmle' ? 'usmle' : 'university';
        const coinsToUseInput = document.getElementById(program === 'usmle' ? 'usmleRenewalCoinsToUse' : 'renewalCoinsToUse')
            || document.getElementById('renewalCoinsToUse');
        const totalEl = document.getElementById(program === 'usmle' ? 'usmleTotalPrice' : 'totalPrice')
            || document.getElementById('totalPrice');
        if (!totalEl) return;
        let price = Number(selectedPlan.price) || 0;
        const discountPercent = Number(document.getElementById(program === 'usmle' ? 'usmleSubsPromoDiscount' : 'subsPromoDiscount')?.value
            || document.getElementById('subsPromoDiscount')?.value || 0);
        const promoHint = document.getElementById(program === 'usmle' ? 'usmleSubsPromoHint' : 'subsPromoHint')
            || document.getElementById('subsPromoHint');
        if (discountPercent > 0 && discountPercent <= 100) {
            price = Math.max(0, parseFloat((price - (price * discountPercent) / 100).toFixed(2)));
        }
        const userCoins = (currentUser && (currentUser.coins !== undefined)) ? currentUser.coins : 0;
        const coinsToUse = Math.min(
            Math.max(0, parseInt(coinsToUseInput?.value, 10) || 0),
            Math.floor(price),
            userCoins
        );
        if (coinsToUseInput) {
            coinsToUseInput.max = Math.min(Math.floor(price), userCoins);
        }
        const toPay = Math.max(0, Math.round((price - coinsToUse) * 100) / 100);
        totalEl.textContent = toPay + ' сом';
        if (promoHint && discountPercent > 0) {
            promoHint.textContent = `Скидка ${discountPercent}% учтена`;
            promoHint.style.display = 'block';
        } else if (promoHint) {
            promoHint.style.display = 'none';
        }
    }

    function selectPlan(card) {
        if (card.classList.contains('disabled')) return;
        document.querySelectorAll('.plan-card, .subs-plan').forEach(c => {
            if (c.dataset.program === (card.dataset.program || 'university') || (!c.dataset.program && !card.dataset.program)) {
                c.classList.remove('selected');
            }
        });
        card.classList.add('selected');

        selectedPlan = {
            months: parseInt(card.dataset.months),
            price: parseInt(card.dataset.price),
            programType: card.dataset.program === 'usmle' ? 'usmle' : 'university'
        };

        const coinsToUseInput = document.getElementById('renewalCoinsToUse');
        const userCoins = (currentUser && (currentUser.coins !== undefined)) ? currentUser.coins : 0;
        if (coinsToUseInput) {
            coinsToUseInput.max = Math.min(selectedPlan.price, userCoins);
            coinsToUseInput.value = Math.min(parseInt(coinsToUseInput.value, 10) || 0, selectedPlan.price, userCoins);
        }
        updateRenewalTotal();
    }

    async function proceedToPayment(programTypeArg) {
        if (programTypeArg === 'usmle' || programTypeArg === 'university') {
            selectedPlan.programType = programTypeArg;
            const containerId = programTypeArg === 'usmle' ? 'usmleSubsPlans' : 'subsPlans';
            const card = document.querySelector(
                `#${containerId} .subs-plan.selected, #${containerId} .plan-card.selected, #${containerId} [data-months].selected`
            );
            if (card?.dataset?.months && card?.dataset?.price) {
                selectedPlan.months = parseInt(card.dataset.months, 10);
                selectedPlan.price = parseInt(card.dataset.price, 10);
            }
        }

        const programType = selectedPlan.programType === 'usmle' ? 'usmle' : 'university';
        const paymentType = programType === 'usmle' ? 'usmle_subscription' : 'subscription';
        const planLabel = selectedPlan.months === 12
            ? '1 год'
            : `${selectedPlan.months} ${getMonthDeclension(selectedPlan.months)}`;
        const description = programType === 'usmle'
            ? `Подписка USMLE: ${planLabel}`
            : `Подписка: ${planLabel}`;
        const subscriptionType = selectedPlan.months.toString();

        const payBtn = document.getElementById(programType === 'usmle' ? 'usmleSubsPayBtn' : 'subsPayBtn')
            || document.querySelector('#renewalModal .btn-primary');
        const originalText = payBtn ? payBtn.textContent : '';
        if (payBtn) {
            payBtn.disabled = true;
            payBtn.textContent = 'Создание платежа...';
        }

        try {
            const token = localStorage.getItem('token');
            const headers = { 'Content-Type': 'application/json' };
            if (token) {
                headers['Authorization'] = `Bearer ${token}`;
            } else if (typeof currentToken !== 'undefined' && currentToken) {
                headers['Authorization'] = `Bearer ${currentToken}`;
            } else {
                showNotification('Ошибка авторизации. Пожалуйста, войдите в систему.', 'error');
                setTimeout(() => window.location.href = '/login?next=/subscriptions', 1500);
                return;
            }

            const coinsInputId = programType === 'usmle' ? 'usmleRenewalCoinsToUse' : 'renewalCoinsToUse';
            const coinsToUseInput = document.getElementById(coinsInputId) || document.getElementById('renewalCoinsToUse');
            const coinsToUse = Math.min(
                parseInt(coinsToUseInput?.value, 10) || 0,
                selectedPlan.price,
                (currentUser && (currentUser.coins !== undefined)) ? currentUser.coins : 0
            );

            const promoCode = (document.getElementById(programType === 'usmle' ? 'usmleSubsPromoCode' : 'subsPromoCode')?.value || '').trim();

            const body = {
                amount: selectedPlan.price,
                description: description,
                paymentType: paymentType,
                programType: programType,
                subscriptionType: subscriptionType,
                coinsToUse: coinsToUse
            };
            if (promoCode) body.promoCode = promoCode;

            const response = await fetch('/api/payments/create', {
                method: 'POST',
                headers: headers,
                body: JSON.stringify(body)
            });

            const data = await response.json();

            if (response.ok && data.success && (data.paymentUrl || data.paidWithCoins)) {
                if (data.paidWithCoins && !data.paymentUrl) {
                    showNotification(
                        data.coinsUsed > 0
                            ? `Подписка оформлена. Списано ${data.coinsUsed} монет.`
                            : (data.message || 'Подписка оформлена'),
                        'success'
                    );
                    window.location.href = '/payment/success';
                    return;
                }
                window.location.href = data.paymentUrl;
            } else {
                console.error('Payment creation failed:', data);
                showNotification(data.error || data.message || 'Ошибка создания платежа', 'error');
                if (payBtn) {
                    payBtn.disabled = false;
                    payBtn.textContent = originalText;
                }
            }
        } catch (error) {
            console.error('Error proceeding to payment:', error);
            showNotification('Ошибка соединения с сервером', 'error');
            if (payBtn) {
                payBtn.disabled = false;
                payBtn.textContent = originalText;
            }
        }
    }

    function getMonthDeclension(months) {
        if (months === 1) return 'месяц';
        if (months >= 2 && months <= 4) return 'месяца';
        return 'месяцев';
    }

    async function loadSubscriptionsPage() {
        const statusBox = document.getElementById('subsStatus');
        const statusText = document.getElementById('subsStatusText');
        const historyEl = document.getElementById('subsHistory');
        if (!statusBox || !historyEl) return;

        const token = currentToken || localStorage.getItem('token');
        if (!token) {
            statusText.textContent = 'Войдите, чтобы видеть подписки';
            return;
        }

        try {
            // Актуализируем пользователя
            if (typeof fetchUser === 'function') {
                await fetchUser();
            } else if (typeof loadUser === 'function') {
                await loadUser();
            }

            const response = await fetch('/api/payments/transactions', {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (!response.ok) throw new Error('Не удалось загрузить историю');
            const data = await response.json();

            const end = data.subscriptionEndDate ? parseCalendarDate(data.subscriptionEndDate) : null;
            const active = !!data.subscriptionActive;
            statusBox.classList.toggle('active', active);
            statusBox.classList.toggle('inactive', !active);

            const statusPill = document.getElementById('subsStatusPill');
            const statusIcon = document.getElementById('subsStatusIcon');
            if (active && end) {
                const daysLeft = Math.max(0, calendarDaysLeft(data.subscriptionEndDate) ?? 0);
                statusText.innerHTML = `Университет: подписка <strong>активна</strong> до <strong>${formatDateRu(data.subscriptionEndDate)}</strong> (осталось ${daysLeft} дн.).`;
                if (statusPill) {
                    statusPill.textContent = 'Активна';
                    statusPill.className = 'subs-pill on';
                }
                if (statusIcon) statusIcon.textContent = '✓';
            } else if (end) {
                statusText.innerHTML = `Университет: подписка <strong>истекла</strong> ${formatDateRu(data.subscriptionEndDate)}.`;
                if (statusPill) {
                    statusPill.textContent = 'Истекла';
                    statusPill.className = 'subs-pill off';
                }
                if (statusIcon) statusIcon.textContent = '!';
            } else {
                statusText.innerHTML = 'Университет: подписки пока нет. Выберите тариф ниже.';
                if (statusPill) {
                    statusPill.textContent = 'Нет доступа';
                    statusPill.className = 'subs-pill off';
                }
                if (statusIcon) statusIcon.textContent = '⏱';
            }

            const usmleBox = document.getElementById('usmleSubsStatus');
            const usmleText = document.getElementById('usmleSubsStatusText');
            const usmlePill = document.getElementById('usmleSubsStatusPill');
            const usmleEnd = data.usmleSubscriptionEndDate ? parseCalendarDate(data.usmleSubscriptionEndDate) : null;
            const usmleActive = !!data.usmleSubscriptionActive;
            if (usmleBox) {
                usmleBox.classList.toggle('active', usmleActive);
                usmleBox.classList.toggle('inactive', !usmleActive);
            }
            if (usmleText) {
                if (usmleActive && usmleEnd) {
                    const daysLeft = Math.max(0, calendarDaysLeft(data.usmleSubscriptionEndDate) ?? 0);
                    usmleText.innerHTML = `USMLE: подписка <strong>активна</strong> до <strong>${formatDateRu(data.usmleSubscriptionEndDate)}</strong> (осталось ${daysLeft} дн.).`;
                } else if (usmleEnd) {
                    usmleText.innerHTML = `USMLE: подписка <strong>истекла</strong> ${formatDateRu(data.usmleSubscriptionEndDate)}.`;
                } else {
                    usmleText.innerHTML = 'USMLE: отдельная подписка. Купите тариф ниже, чтобы открыть программу.';
                }
            }
            if (usmlePill) {
                usmlePill.textContent = usmleActive ? 'Активна' : (usmleEnd ? 'Истекла' : 'Нет доступа');
                usmlePill.className = usmleActive ? 'subs-pill on' : 'subs-pill off';
            }

            await loadAndRenderSubscriptionPlans(selectedPlan.months, 'university');
            await loadAndRenderSubscriptionPlans(1, 'usmle');

            const coinsBalanceEl = document.getElementById('renewalCoinsBalance');
            const coinsToUseInput = document.getElementById('renewalCoinsToUse');
            const userCoins = data.coins ?? currentUser?.coins ?? 0;
            if (currentUser) currentUser.coins = userCoins;
            if (coinsBalanceEl) coinsBalanceEl.textContent = userCoins;
            if (coinsToUseInput) {
                coinsToUseInput.max = Math.min(selectedPlan.price, userCoins);
                if (!coinsToUseInput.dataset.bound) {
                    coinsToUseInput.dataset.bound = '1';
                    coinsToUseInput.addEventListener('input', updateRenewalTotal);
                }
            }
            updateRenewalTotal();

            const txs = (Array.isArray(data.transactions) ? data.transactions : [])
                .filter((t) => t.status !== 'PENDING');
            if (!txs.length) {
                historyEl.innerHTML = '<p style="color: var(--text-muted);">Пока нет оплаченных подписок</p>';
            } else {
                const statusBadge = (s) => {
                    if (s === 'SUCCEEDED') return '<span class="subs-badge ok">Оплачено</span>';
                    return '<span class="subs-badge fail">Ошибка</span>';
                };
                historyEl.innerHTML = `
                    <table class="subs-history-table">
                        <thead>
                            <tr>
                                <th>Дата</th>
                                <th>Тариф</th>
                                <th>Сумма</th>
                                <th>Статус</th>
                                <th></th>
                            </tr>
                        </thead>
                        <tbody>
                            ${txs.map((t) => {
                                const d = new Date(t.createdAt);
                                const dateStr = isNaN(d.getTime()) ? '—' : d.toLocaleString('ru-RU');
                                const renewBtn = t.status === 'SUCCEEDED'
                                    ? `<button type="button" class="btn btn-secondary btn-sm" onclick="renewSubscription()">Продлить</button>`
                                    : '';
                                return `<tr>
                                    <td>${dateStr}</td>
                                    <td>${t.planLabel || 'Подписка'}${t.promoCode ? ' <small>(по промокоду)</small>' : ''}</td>
                                    <td>${t.amount} сом${t.coinsUsed ? ` <small>(−${t.coinsUsed} монет)</small>` : ''}</td>
                                    <td>${statusBadge(t.status)}</td>
                                    <td>${renewBtn}</td>
                                </tr>`;
                            }).join('')}
                        </tbody>
                    </table>
                `;
            }
        } catch (error) {
            console.error('loadSubscriptionsPage:', error);
            statusText.textContent = 'Не удалось загрузить данные подписки';
            historyEl.innerHTML = '<p style="color: var(--danger-color);">Ошибка загрузки истории</p>';
        }
    }

    // Глобальные функции для onclick
    window.selectPlan = selectPlan;
    window.proceedToPayment = proceedToPayment;
    window.loadAndRenderSubscriptionPlans = loadAndRenderSubscriptionPlans;
    // Экспорт функций для использования в HTML
    window.loadUser = loadUser;
    window.fetchUser = fetchUser;
    window.initTheme = initTheme;
    window.setupEventListeners = setupEventListeners;
    window.loadSubjectTests = loadSubjectTests;
    window.handleTestCardClick = handleTestCardClick;
    window.showSubscriptionRequiredModal = showSubscriptionRequiredModal;
    window.showRegisterModal = showRegisterModal;
    window.loadTestSettings = loadTestSettings;
    window.loadSubjects = loadSubjects;
    window.setProgramType = setProgramType;
    window.getProgramType = getProgramType;
    window.applyMedicalLinkify = applyMedicalLinkify;
    window.toggleUsmleTag = toggleUsmleTag;
    window.clearUsmleTags = clearUsmleTags;
    window.loadUsmleTagFilters = loadUsmleTagFilters;
    window.hasActiveUsmleSubscription = hasActiveUsmleSubscription;
    window.loadHomepageTests = loadHomepageTests;
    window.loadHomepageStats = loadHomepageStats;
    window.loadHomepageEventPromo = loadHomepageEventPromo;
    window.startFavoriteTest = startFavoriteTest;
    window.filterSubjects = filterSubjects;
    window.navigateTo = navigateTo;
    window.selectAnswer = selectAnswer;
    window.removeFavorite = removeFavorite;
    window.toggleFavorite = toggleFavorite;
    window.showTestResults = showTestResults;
    window.showQuestion = showQuestion;
    window.startTimer = startTimer;
    window.nextQuestion = nextQuestion;
    window.prevQuestion = prevQuestion;
    window.finishTest = finishTest;
    window.loadProfile = loadProfile;
    window.loadNews = loadNews;
    window.handleChangePassword = handleChangePassword;
    window.showNotification = showNotification;
    window.openQuestionErrorModal = openQuestionErrorModal;
    window.renewSubscription = renewSubscription;
    window.loadSubscriptionsPage = loadSubscriptionsPage;
    window.toggleTestCatalogFavorite = toggleTestCatalogFavorite;
    window.toggleSubjectCatalogFavorite = toggleSubjectCatalogFavorite;
    window.ensureSubscriptionAlertVisibility = ensureSubscriptionAlertVisibility;

    // Экспорт переменных состояния для доступа из inline скриптов
    Object.defineProperty(window, 'currentUser', {
        get: () => currentUser,
        set: (value) => { currentUser = value; },
        configurable: true
    });

    // Разбор теста — отдельная страница
    async function showTestAnalysis(resultId) {
        const id = Number(resultId);
        if (Number.isFinite(id) && id > 0) {
            window.location.href = `/test-review?resultId=${id}`;
            return;
        }
        window.location.href = '/test-review';
    }

    // Экспорт функции для использования в HTML
    window.showTestAnalysis = showTestAnalysis;
    window.renderQuestionExplanationHtml = renderQuestionExplanationHtml;
    window.applyReviewChromeLocale = applyReviewChromeLocale;
    window.getExamUiLang = getExamUiLang;
    window.setExamUiLang = setExamUiLang;
    window.goToQuestion = goToQuestion;

    Object.defineProperty(window, 'currentQuestions', {
        get: () => currentQuestions,
        set: (value) => {
            currentQuestions = value;
            sessionFavoriteIds = new Set();
            sessionFavoritesSyncStarted = false;
        },
        configurable: true
    });

    Object.defineProperty(window, 'currentAnswers', {
        get: () => currentAnswers,
        set: (value) => { currentAnswers = value; },
        configurable: true
    });

    Object.defineProperty(window, 'currentQuestionIndex', {
        get: () => currentQuestionIndex,
        set: (value) => { currentQuestionIndex = value; },
        configurable: true
    });

    Object.defineProperty(window, 'instantFeedbackMode', {
        get: () => instantFeedbackMode,
        set: (value) => { instantFeedbackMode = Boolean(value); },
        configurable: true
    });

    Object.defineProperty(window, 'instantFeedbackLockedQuestions', {
        get: () => instantFeedbackLockedQuestions,
        set: (value) => { instantFeedbackLockedQuestions = value || {}; },
        configurable: true
    });

    Object.defineProperty(window, 'testStartTime', {
        get: () => testStartTime,
        set: (value) => { testStartTime = value; },
        configurable: true
    });

} // Закрываем блок else для страницы админки

