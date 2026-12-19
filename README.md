# GameDub AI — Озвучка субтитров консольных игр (PWA для iPhone)

Мобильное веб-приложение (PWA) для iOS Safari, которое считывает субтитры с экрана телевизора через заднюю камеру iPhone, переводит их в реальном времени через **Gemini Vision API** (`gemini-3.1-flash-lite`) и сразу озвучивает приятным студийным голосом на русском языке.

## Возможности
- **iOS Safari PWA**: `apple-mobile-web-app-capable`, `black-translucent`, `viewport-fit=cover`, безопасные отступы под Dynamic Island и Home Indicator, иконка `apple-touch-icon.png`, Service Worker, Screen Wake Lock.
- **Режимы языка**: `EN → RU` (живой разговорный перевод с сохранением сленга и эмоций) и `RU → RU` (чтение русских субтитров без перевода).
- **Точная камера и ROI**: задняя камера 1280×720, аппаратный + цифровой зум `1.0×–3.0×`, точный кроп с учётом `object-cover` и зума, перетаскивание и изменение размеров рамки за 4 угла (`PointerEvents`).
- **Экономия квоты**: детектор изменений 16×8, сжатие JPEG `0.78` до `640px`, настраиваемый интервал (`400–2000 мс`), нечёткая дедупликация реплик (Dice + Levenshtein, порог `80%`), LRU-кэш озвученных фраз (повторы бесплатные и мгновенные).
- **Приятный голос озвучки**:
  - По умолчанию включён **Нейроголос Gemini 3.8 Flash-Lite TTS** с тёплыми голосами дубляжа (`Algieba`, `Sulafat`, `Achird`, `Despina`, `Umbriel`, `Aoede`, `Vindemiatrix`, `Orus` и др.) и выбором интонации («Живой кинодубляж», «Тёплый и мягкий», «Динамичный экшен», «Спокойный рассказчик»).
  - Мягкое затухание на границах WAV (без щелчков в Safari), `preservesPitch = true` и естественная скорость `1.00×`.
  - Быстрое переключение `Нейро / iOS` в 1 тап прямо в шапке + авто-переход на улучшенный голос iOS при отсутствии сети/ключа.
- **Демо-ТВ**: встроенный анимированный экран игры с меняющимися субтитрами для проверки без телевизора.

## Бесплатная архитектура ($0 за хостинг)
- **Фронтенд (PWA)**: автоматически собирается и публикуется через GitHub Actions (`.github/workflows/deploy-pages.yml`) на **GitHub Pages** (`https://savcov89-hub.github.io/gamedub-ai/`).
- **Бэкенд-прокси (Cloudflare Workers Free)**: файл [`worker/index.js`](./worker/index.js) работает на `https://gamedub-ai-api.savcov89.workers.dev` (до 100 000 запросов/день бесплатно), хранит секрет `GEMINI_API_KEY` на сервере (на iPhone ключ вводить не нужно) и обходит гео-блокировки Google API.

### Как добавить `GEMINI_API_KEY` в Cloudflare Worker
1. Получите бесплатный ключ в [Google AI Studio](https://aistudio.google.com/apikey).
2. В панели Cloudflare: **Workers & Pages → `gamedub-ai-api` → Settings → Variables and Secrets → Add → Secret** с именем `GEMINI_API_KEY` и вашим ключом.
3. Откройте `https://savcov89-hub.github.io/gamedub-ai/` на iPhone — статус в настройках сразу станет **«Cloudflare ключ активен»**.

## Локальный запуск
```bash
npm install
npm run build
GEMINI_API_KEY="AIza..." npm start
```
