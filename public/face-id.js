/* Face ID: снятие лица при регистрации и вход по лицу.
   face-api.js — дескриптор лица, MediaPipe FaceLandmarker — сетка лица и улыбка (проверка «живости»). */
(function () {
    const FACEAPI_ESM = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.14/dist/face-api.esm.js';
    const FACEAPI_MODELS = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.14/model/';
    const MEDIAPIPE_ESM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';
    const MEDIAPIPE_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
    const MEDIAPIPE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

    const ENROLL_SAMPLES = 3;
    const LOGIN_SAMPLES = 2;
    const LIVENESS_TIMEOUT_MS = 20000;
    const CAPTURE_MAX_ATTEMPTS = 30;
    /* Живость: сначала нейтральное лицо, затем улыбка — статичное фото этот переход не пройдёт. */
    const SMILE_NEUTRAL = 0.25;
    const SMILE_ON = 0.5;

    let enginesPromise = null;
    /** Прогретый поток камеры: открываем на pointerdown до клика, чтобы «Запуск камеры» был мгновенным. */
    let warmStream = null;
    let warmStreamPromise = null;
    let warmStopTimer = 0;

    /* В Safari (и во всех браузерах на iOS — там тоже WebKit) GPU-делегат MediaPipe
       падает на первом кадре с «GLctx.activeTexture», поэтому там сразу CPU. */
    function isWebKitBrowser() {
        const ua = navigator.userAgent || '';
        const iOS = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
        const desktopSafari = /Safari/.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|OPR|Android/.test(ua);
        return iOS || desktopSafari;
    }

    /**
     * TF.js WebGL + MediaPipe GPU = два WebGL-контекста. На телефонах/слабых GPU
     * один из них теряет контекст (CONTEXT_LOST) → «Failed to compile fragment shader».
     * Дескрипторы нужны редко (2–3 кадра), поэтому face-api всегда на CPU;
     * MediaPipe (живая сетка/улыбка) может остаться на GPU.
     */
    async function initFaceApiCpu(faceapi) {
        const tf = faceapi.tf;
        const tryBackend = async (name) => {
            try {
                const ok = await tf.setBackend(name);
                if (!ok) return false;
                await tf.ready();
                return tf.getBackend() === name;
            } catch (_) {
                return false;
            }
        };
        if (!(await tryBackend('cpu'))) {
            if (!(await tryBackend('wasm'))) {
                await tryBackend('webgl');
            }
        }
        await tf.ready();
    }

    function loadEngines() {
        if (!enginesPromise) {
            enginesPromise = (async () => {
                const [faceapi, vision] = await Promise.all([import(FACEAPI_ESM), import(MEDIAPIPE_ESM)]);

                const filesetPromise = vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);
                const webkit = isWebKitBrowser();
                /* Safari до 17 не умеет WebGL в OffscreenCanvas, который MediaPipe берёт по умолчанию. */
                const createLandmarker = async (delegate, fileset) => vision.FaceLandmarker.createFromOptions(fileset, {
                    baseOptions: { modelAssetPath: MEDIAPIPE_MODEL, delegate },
                    runningMode: 'VIDEO',
                    numFaces: 1,
                    outputFaceBlendshapes: true,
                    ...(webkit ? { canvas: document.createElement('canvas') } : {})
                });

                /* MediaPipe нужен сразу для сетки/улыбки; face-api (3 модели) грузим параллельно и не блокируем старт трекинга. */
                let mpDelegate = webkit ? 'CPU' : 'GPU';
                const mediaPipePromise = (async () => {
                    const fileset = await filesetPromise;
                    try {
                        return await createLandmarker(mpDelegate, fileset);
                    } catch (_) {
                        mpDelegate = 'CPU';
                        return createLandmarker('CPU', fileset);
                    }
                })();

                const faceApiPromise = (async () => {
                    await initFaceApiCpu(faceapi);
                    await Promise.all([
                        faceapi.nets.ssdMobilenetv1.loadFromUri(FACEAPI_MODELS),
                        faceapi.nets.faceLandmark68Net.loadFromUri(FACEAPI_MODELS),
                        faceapi.nets.faceRecognitionNet.loadFromUri(FACEAPI_MODELS)
                    ]);
                })();

                const landmarker = await mediaPipePromise;
                const engines = {
                    faceapi,
                    vision,
                    landmarker,
                    delegate: mpDelegate,
                    tfBackend: null,
                    faceApiReady: faceApiPromise
                };
                faceApiPromise.then(() => {
                    engines.tfBackend = faceapi.tf.getBackend();
                }).catch(() => {});

                /** MediaPipe GPU упал во время работы — пересоздаём на CPU (один раз). */
                engines.fallbackToCpu = async () => {
                    if (engines.delegate === 'CPU') return false;
                    const fileset = await filesetPromise;
                    try { engines.landmarker.close(); } catch (_) { /* ignore */ }
                    engines.landmarker = await createLandmarker('CPU', fileset);
                    engines.delegate = 'CPU';
                    return true;
                };
                /** Если TF всё же оказался на webgl и контекст умер — уходим на CPU и повторяем. */
                engines.ensureTfCpu = async () => {
                    const tf = faceapi.tf;
                    if (tf.getBackend() === 'cpu') return false;
                    await initFaceApiCpu(faceapi);
                    engines.tfBackend = tf.getBackend();
                    return true;
                };
                engines.awaitFaceApi = async () => {
                    await engines.faceApiReady;
                };
                return engines;
            })().catch(() => {
                enginesPromise = null;
                throw new Error('Не удалось загрузить модуль распознавания. Проверьте интернет и обновите страницу.');
            });
        }
        return enginesPromise;
    }

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    function isStreamLive(stream) {
        return !!(stream && stream.getVideoTracks().some((t) => t.readyState === 'live'));
    }

    function stopWarmStream() {
        if (warmStopTimer) {
            clearTimeout(warmStopTimer);
            warmStopTimer = 0;
        }
        if (warmStream) {
            warmStream.getTracks().forEach((t) => t.stop());
            warmStream = null;
        }
        warmStreamPromise = null;
    }

    function scheduleWarmStop() {
        if (warmStopTimer) clearTimeout(warmStopTimer);
        /* Не держим индикатор камеры вечно, если пользователь так и не вошёл. */
        warmStopTimer = setTimeout(() => stopWarmStream(), 45000);
    }

    /* Минимальные constraints без ideal width/height — иначе телефон долго подбирает режим.
       facingMode: ideal (не exact), чтобы не ждать перебора камер. */
    async function openCameraFresh() {
        let lastErr;
        try {
            return await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'user' } },
                audio: false
            });
        } catch (err) {
            lastErr = err;
            if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) throw err;
        }
        try {
            return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } catch (err) {
            throw lastErr || err;
        }
    }

    /** Греем камеру заранее (жест пользователя: hover/pointerdown). */
    function warmCamera() {
        if (!navigator.mediaDevices?.getUserMedia) return Promise.resolve(null);
        if (isStreamLive(warmStream)) {
            scheduleWarmStop();
            return Promise.resolve(warmStream);
        }
        if (warmStreamPromise) return warmStreamPromise;
        warmStreamPromise = openCameraFresh()
            .then((stream) => {
                warmStream = stream;
                scheduleWarmStop();
                return stream;
            })
            .catch((err) => {
                warmStreamPromise = null;
                throw err;
            });
        return warmStreamPromise;
    }

    async function openCamera() {
        if (warmStopTimer) {
            clearTimeout(warmStopTimer);
            warmStopTimer = 0;
        }
        if (isStreamLive(warmStream)) {
            const stream = warmStream;
            warmStream = null;
            warmStreamPromise = null;
            return stream;
        }
        if (warmStreamPromise) {
            try {
                const stream = await warmStreamPromise;
                warmStreamPromise = null;
                if (isStreamLive(stream) && stream === warmStream) {
                    warmStream = null;
                    return stream;
                }
                if (isStreamLive(stream)) return stream;
            } catch (_) { /* откроем заново ниже */ }
            warmStreamPromise = null;
        }
        return openCameraFresh();
    }

    function buildModal(title) {
        const root = document.createElement('div');
        root.className = 'faceid-modal';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.innerHTML = `
            <div class="faceid-card">
                <div class="faceid-video-wrap">
                    <video class="faceid-video" autoplay muted playsinline></video>
                    <canvas class="faceid-overlay"></canvas>
                </div>
                <button type="button" class="faceid-close" aria-label="Закрыть">&times;</button>
                <h3 class="faceid-title"></h3>
                <div class="faceid-welcome hidden"></div>
                <div class="faceid-bottom">
                    <div class="faceid-indicators">
                        <span class="faceid-chip" data-chip="face">Лицо: —</span>
                        <span class="faceid-chip" data-chip="smile">Улыбка: —</span>
                    </div>
                    <div class="faceid-progress"><div class="faceid-progress-bar"></div></div>
                    <p class="faceid-status">Загрузка…</p>
                    <button type="button" class="faceid-report-link">Сообщить об ошибке</button>
                </div>
                <form class="faceid-panel faceid-report hidden" novalidate>
                    <h4 class="faceid-panel-title">Сообщить об ошибке</h4>
                    <textarea class="faceid-report-text" rows="4" maxlength="3000" placeholder="Что пошло не так? Например: камера не включается, лицо не распознаётся…"></textarea>
                    <input type="text" class="faceid-report-contact hidden" maxlength="100" placeholder="Email или никнейм для связи">
                    <p class="faceid-report-msg"></p>
                    <div class="faceid-panel-btns">
                        <button type="button" class="faceid-panel-cancel">Отмена</button>
                        <button type="submit" class="faceid-panel-submit">Отправить</button>
                    </div>
                </form>
            </div>`;
        root.querySelector('.faceid-title').textContent = title;
        document.body.appendChild(root);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const chip = (name) => root.querySelector(`[data-chip="${name}"]`);
        return {
            root,
            restoreScroll: () => { document.body.style.overflow = prevOverflow; },
            video: root.querySelector('.faceid-video'),
            overlay: root.querySelector('.faceid-overlay'),
            bar: root.querySelector('.faceid-progress-bar'),
            status: root.querySelector('.faceid-status'),
            welcome: root.querySelector('.faceid-welcome'),
            close: root.querySelector('.faceid-close'),
            reportLink: root.querySelector('.faceid-report-link'),
            reportForm: root.querySelector('.faceid-report'),
            setChip(name, text, on) {
                const el = chip(name);
                el.textContent = text;
                el.classList.toggle('on', !!on);
            }
        };
    }

    /**
     * Открывает камеру на весь экран, ждёт улыбку (живость), снимает дескрипторы и
     * вызывает submit(descriptors) → { welcome } прямо в открытом окне.
     */
    function runFaceSession({ title, samples, submit }) {
        /* Камеру запрашиваем ДО отрисовки модалки — экономим 100–300мс на UI. */
        const earlyCamera = openCamera();
        earlyCamera.catch(() => {});
        loadEngines().catch(() => {});

        return new Promise((resolve, reject) => {
            const ui = buildModal(title);
            const ctx = ui.overlay.getContext('2d');
            let stream = null;
            let finished = false;
            let rafId = 0;
            const track = { faceVisible: false, smile: 0 };

            function setStatus(text, kind) {
                ui.status.textContent = text;
                ui.status.dataset.kind = kind || '';
            }

            function showWelcome(text, ok) {
                ui.welcome.textContent = text;
                ui.welcome.className = `faceid-welcome ${ok ? 'ok' : 'fail'}`;
            }

            function cleanup() {
                finished = true;
                cancelAnimationFrame(rafId);
                if (stream) stream.getTracks().forEach((t) => t.stop());
                ui.root.remove();
                ui.restoreScroll();
                document.removeEventListener('keydown', onKey);
            }

            function onKey(e) {
                if (e.key === 'Escape') cancel();
            }

            let failedError = null;

            function cancel() {
                if (finished) return;
                cleanup();
                reject(failedError || new Error('cancelled'));
            }

            ui.close.addEventListener('click', cancel);
            document.addEventListener('keydown', onKey);
            bindReportForm(ui, () => [
                title,
                ui.status.textContent,
                failedError ? `Ошибка: ${failedError.message}` : ''
            ].filter(Boolean).join(' · '));

            function startTracking(engines) {
                const { vision } = engines;
                const drawing = new vision.DrawingUtils(ctx);
                const { FaceLandmarker } = vision;
                let lastVideoTime = -1;
                const loop = () => {
                    if (finished) return;
                    if (ui.video.readyState >= 2 && ui.video.currentTime !== lastVideoTime) {
                        lastVideoTime = ui.video.currentTime;
                        let res;
                        try {
                            res = engines.landmarker.detectForVideo(ui.video, performance.now());
                        } catch (err) {
                            console.warn('Face ID: MediaPipe error, switching to CPU', err);
                            engines.fallbackToCpu()
                                .then((switched) => {
                                    if (!switched) throw err;
                                    if (!finished) rafId = requestAnimationFrame(loop);
                                })
                                .catch(() => {
                                    track.error = new Error('Камера не поддерживается этим браузером. Попробуйте Chrome или обновите Safari.');
                                });
                            return;
                        }
                        ctx.clearRect(0, 0, ui.overlay.width, ui.overlay.height);
                        track.faceVisible = res.faceLandmarks.length > 0;
                        ui.setChip('face', track.faceVisible ? 'Лицо: есть' : 'Лицо: нет', track.faceVisible);
                        if (track.faceVisible) {
                            const lm = res.faceLandmarks[0];
                            drawing.drawConnectors(lm, FaceLandmarker.FACE_LANDMARKS_TESSELATION, {
                                color: 'rgba(56,189,248,0.25)',
                                lineWidth: 0.5
                            });
                            drawing.drawConnectors(lm, FaceLandmarker.FACE_LANDMARKS_FACE_OVAL, {
                                color: '#38bdf8',
                                lineWidth: 2
                            });
                            const shapes = Object.fromEntries(
                                (res.faceBlendshapes[0]?.categories || []).map((c) => [c.categoryName, c.score])
                            );
                            track.smile = ((shapes.mouthSmileLeft || 0) + (shapes.mouthSmileRight || 0)) / 2;
                            ui.setChip('smile', `Улыбка: ${Math.round(track.smile * 100)}%`, track.smile > SMILE_ON);
                        } else {
                            track.smile = 0;
                            ui.setChip('smile', 'Улыбка: —', false);
                        }
                    }
                    rafId = requestAnimationFrame(loop);
                };
                loop();
            }

            async function waitForSmile(sawNeutral) {
                const start = Date.now();
                while (!finished) {
                    if (track.error) throw track.error;
                    if (Date.now() - start > LIVENESS_TIMEOUT_MS) {
                        throw new Error('Улыбка не обнаружена. Посмотрите в камеру и улыбнитесь.');
                    }
                    if (!track.faceVisible) {
                        setStatus('Лицо не видно — посмотрите в камеру');
                    } else if (!sawNeutral) {
                        setStatus('Смотрите в камеру с нейтральным лицом…');
                        if (track.smile < SMILE_NEUTRAL) sawNeutral = true;
                    } else if (track.smile > SMILE_ON) {
                        return;
                    } else {
                        setStatus('Теперь улыбнитесь');
                    }
                    await sleep(30);
                }
            }

            function isTfGlError(err) {
                const msg = String(err && err.message || err || '');
                return /fragment shader|CONTEXT_LOST|WebGL|backend.*webgl|Failed to compile/i.test(msg);
            }

            /* На CPU полный HD-кадр тормозит 1–3с; для дескриптора хватает ~400px по длинной стороне. */
            const detectCanvas = document.createElement('canvas');
            const detectCtx = detectCanvas.getContext('2d', { willReadFrequently: true });
            function frameForDetect(video) {
                const w = video.videoWidth || 640;
                const h = video.videoHeight || 480;
                const maxSide = 416;
                const scale = Math.min(1, maxSide / Math.max(w, h));
                const cw = Math.max(1, Math.round(w * scale));
                const ch = Math.max(1, Math.round(h * scale));
                if (detectCanvas.width !== cw || detectCanvas.height !== ch) {
                    detectCanvas.width = cw;
                    detectCanvas.height = ch;
                }
                detectCtx.drawImage(video, 0, 0, cw, ch);
                return detectCanvas;
            }

            /* Считывание — ДО улыбки: после улыбки остаётся только быстрый запрос на сервер. */
            async function captureDescriptors(engines) {
                const { faceapi } = engines;
                const opts = new faceapi.SsdMobilenetv1Options({ minConfidence: 0.45 });
                const descriptors = [];
                let sawNeutral = false;
                let attempts = 0;
                let tfRecovered = false;
                setStatus('Считывание лица…');
                while (descriptors.length < samples && attempts < CAPTURE_MAX_ATTEMPTS) {
                    if (finished) return null;
                    if (track.error) throw track.error;
                    attempts++;
                    if (!track.faceVisible) {
                        setStatus('Лицо не видно — посмотрите в камеру');
                        await sleep(40);
                        continue;
                    }
                    if (track.smile < SMILE_NEUTRAL) sawNeutral = true;
                    let det = null;
                    try {
                        det = await faceapi
                            .detectSingleFace(frameForDetect(ui.video), opts)
                            .withFaceLandmarks()
                            .withFaceDescriptor();
                    } catch (err) {
                        if (!tfRecovered && isTfGlError(err) && engines.ensureTfCpu) {
                            tfRecovered = true;
                            setStatus('Переключение распознавания…');
                            await engines.ensureTfCpu();
                            continue;
                        }
                        throw new Error('Не удалось обработать кадр. Обновите страницу и попробуйте снова.');
                    }
                    if (det?.descriptor) {
                        descriptors.push(Array.from(det.descriptor));
                        ui.bar.style.width = `${(descriptors.length / samples) * 100}%`;
                        setStatus(`Считывание лица… ${descriptors.length}/${samples}`);
                    }
                }
                if (descriptors.length < samples) {
                    throw new Error('Не удалось захватить лицо. Проверьте освещение.');
                }
                return { descriptors, sawNeutral };
            }

            (async () => {
                try {
                    if (!navigator.mediaDevices?.getUserMedia) {
                        throw new Error('Браузер не поддерживает камеру. Откройте сайт в Chrome или Safari по HTTPS.');
                    }
                    const enginesPromise = loadEngines();
                    enginesPromise.catch(() => {});

                    setStatus('Смотрите в камеру…');
                    try {
                        stream = await earlyCamera;
                    } catch (_) {
                        throw new Error('Нет доступа к камере. Разрешите доступ к камере в настройках браузера.');
                    }
                    if (finished) { stream.getTracks().forEach((t) => t.stop()); return; }

                    ui.video.srcObject = stream;
                    ui.video.muted = true;
                    ui.video.playsInline = true;
                    ui.video.setAttribute('playsinline', '');
                    ui.video.play().catch(() => {});
                    ui.overlay.width = ui.video.videoWidth || 640;
                    ui.overlay.height = ui.video.videoHeight || 480;

                    /* Модели грузятся параллельно с первым кадром — не блокируем картинку. */
                    const videoReady = Promise.race([
                        new Promise((r) => {
                            if (ui.video.readyState >= 2) r();
                            else {
                                ui.video.onloadeddata = () => r();
                                ui.video.onplaying = () => r();
                            }
                        }),
                        sleep(250)
                    ]);
                    const [engines] = await Promise.all([enginesPromise, videoReady]);
                    if (finished) return;
                    if (ui.video.videoWidth) {
                        ui.overlay.width = ui.video.videoWidth;
                        ui.overlay.height = ui.video.videoHeight;
                    }
                    startTracking(engines);

                    setStatus('Смотрите в камеру…');
                    if (engines.awaitFaceApi) await engines.awaitFaceApi();
                    if (finished) return;

                    const captured = await captureDescriptors(engines);
                    if (!captured) return;
                    await waitForSmile(captured.sawNeutral);
                    if (finished) return;

                    setStatus('Вход…');
                    const result = await submit(captured.descriptors);
                    if (finished) return;
                    setStatus('Готово', 'ok');
                    showWelcome(result.welcome || 'Готово', true);
                    await sleep(350);
                    cleanup();
                    resolve(result);
                } catch (err) {
                    if (finished) return;
                    /* Окно не закрываем сами — чтобы можно было сообщить об ошибке; закрытие через ✕ вернёт эту ошибку. */
                    failedError = err;
                    cancelAnimationFrame(rafId);
                    if (stream) stream.getTracks().forEach((t) => t.stop());
                    setStatus(err.message || 'Ошибка', 'fail');
                    showWelcome(err.status === 401 ? 'Лицо не распознано' : 'Не получилось', false);
                    ui.reportLink.classList.add('is-prominent');
                }
            })();
        });
    }

    function currentAuthToken() {
        try { return localStorage.getItem('token') || ''; } catch (_) { return ''; }
    }

    function bindReportForm(ui, getContext) {
        const form = ui.reportForm;
        const text = form.querySelector('.faceid-report-text');
        const contact = form.querySelector('.faceid-report-contact');
        const msg = form.querySelector('.faceid-report-msg');
        const submitBtn = form.querySelector('.faceid-panel-submit');

        ui.reportLink.addEventListener('click', () => {
            contact.classList.toggle('hidden', !!currentAuthToken());
            msg.textContent = '';
            msg.dataset.kind = '';
            form.classList.remove('hidden');
            text.focus();
        });
        form.querySelector('.faceid-panel-cancel').addEventListener('click', () => form.classList.add('hidden'));

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const message = text.value.trim();
            if (message.length < 3) {
                msg.textContent = 'Опишите проблему хотя бы в нескольких словах';
                msg.dataset.kind = 'fail';
                return;
            }
            submitBtn.disabled = true;
            try {
                await postJson('/api/auth/face/error-report', {
                    message,
                    contact: contact.value.trim() || undefined,
                    context: getContext().slice(0, 1000)
                }, currentAuthToken());
                text.value = '';
                msg.textContent = 'Спасибо! Сообщение отправлено администратору.';
                msg.dataset.kind = 'ok';
                setTimeout(() => form.classList.add('hidden'), 1500);
            } catch (err) {
                msg.textContent = err.message || 'Не удалось отправить';
                msg.dataset.kind = 'fail';
            } finally {
                submitBtn.disabled = false;
            }
        });
    }

    async function postJson(url, body, token) {
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        const resp = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body)
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            const err = new Error(data.error || 'Ошибка сервера');
            err.code = data.code;
            err.status = resp.status;
            throw err;
        }
        return data;
    }

    /** Регистрация: снимает лицо и сохраняет его на сервере до оплаты. Возвращает enrollToken. */
    async function enrollForRegistration() {
        const result = await runFaceSession({
            title: 'Регистрация лица',
            samples: ENROLL_SAMPLES,
            submit: async (descriptors) => {
                const data = await postJson('/api/auth/face/enroll-pending', { descriptors });
                return { enrollToken: data.enrollToken, welcome: 'Лицо сохранено' };
            }
        });
        return result.enrollToken;
    }

    /** Привязка лица к аккаунту, в который пользователь уже вошёл. */
    async function enrollForAccount(token) {
        const result = await runFaceSession({
            title: 'Регистрация лица',
            samples: ENROLL_SAMPLES,
            submit: async (descriptors) => {
                const data = await postJson('/api/auth/face/enroll', { descriptors }, token);
                return { token: data.token, welcome: 'Лицо сохранено' };
            }
        });
        return result.token;
    }

    /** Вход: возвращает { token, user } от /api/auth/face/login. */
    function login() {
        return runFaceSession({
            title: 'Вход по лицу',
            samples: LOGIN_SAMPLES,
            submit: async (descriptors) => {
                const data = await postJson('/api/auth/face/login', { descriptors });
                return { ...data, welcome: `Привет, ${data.user?.username || ''}!` };
            }
        });
    }

    /** Второй шаг входа по паролю: подтверждение лица владельца аккаунта. Возвращает { token, user }. */
    function verifyLogin(challengeToken) {
        return runFaceSession({
            title: 'Подтвердите, что это вы',
            samples: LOGIN_SAMPLES,
            submit: async (descriptors) => {
                const data = await postJson('/api/auth/face/verify', { challengeToken, descriptors });
                return { ...data, welcome: `Привет, ${data.user?.username || ''}!` };
            }
        });
    }

    window.StudFaceId = {
        isSupported: () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
        preload: () => loadEngines().catch(() => {}),
        /** Модели + камера заранее (вызывать на hover/pointerdown кнопки Face ID). */
        warm() {
            loadEngines().catch(() => {});
            return warmCamera().catch(() => null);
        },
        enrollForRegistration,
        enrollForAccount,
        verifyLogin,
        login
    };
})();
