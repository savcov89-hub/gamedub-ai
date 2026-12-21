import './styles.css';
import {
  createIcons,
  AlertTriangle,
  AudioLines,
  Camera,
  Play,
  RotateCcw,
  ScanText,
  SlidersHorizontal,
  Smartphone,
  Square,
  Tv,
  VideoOff,
  Volume2,
  VolumeX,
  X,
  ZoomIn
} from 'lucide';
import {
  ApiError,
  DEFAULT_PROXY_URL,
  detectServerConfig,
  normalizeProxyUrl,
  runOcrRequest,
  type GeminiModelId,
  type LanguageMode,
  type ServerConfig,
  type VoiceStyleId
} from './api';
import { DemoTvRenderer } from './demoTv';
import { isDuplicateSubtitle } from './fuzzy';
import { SpeechController, type TtsEngine } from './tts';
import { captureRoiCanvas, hasFrameChanged, type RoiRect } from './vision';

const ICONS = {
  AlertTriangle,
  AudioLines,
  Camera,
  Play,
  RotateCcw,
  ScanText,
  SlidersHorizontal,
  Smartphone,
  Square,
  Tv,
  VideoOff,
  Volume2,
  VolumeX,
  X,
  ZoomIn
};

function renderIcons(): void {
  createIcons({ icons: ICONS });
}

interface HistoryItem {
  id: number;
  text: string;
  time: string;
}

const DEFAULT_ROI: RoiRect = { x: 0.1, y: 0.64, w: 0.8, h: 0.28 };
const PREFS_KEY = 'gamedub_ai_prefs_v5';
const LEGACY_PREFS_KEY = 'gamedub_ai_prefs_v4';
const MAX_HISTORY = 10;

const VALID_CHIRP_VOICES = new Set(['Charon', 'Orus', 'Aoede', 'Puck', 'Fenrir', 'Leda', 'Zephyr', 'Kore']);
const VALID_WAVENET_VOICES = new Set([
  'ru-RU-Wavenet-D',
  'ru-RU-Wavenet-B',
  'ru-RU-Wavenet-C',
  'ru-RU-Wavenet-A',
  'ru-RU-Wavenet-E'
]);
const VOICE_MIGRATION: Record<string, string> = {
  Algieba: 'Charon',
  Umbriel: 'Charon',
  Achird: 'Orus',
  Sulafat: 'Aoede',
  Vindemiatrix: 'Aoede',
  Despina: 'Leda'
};

interface AppState {
  mode: LanguageMode;
  source: 'camera' | 'demo';
  running: boolean;
  muted: boolean;
  zoom: number;
  hardwareZoom: number;
  digitalZoom: number;
  customApiKey: string;
  proxyUrl: string;
  geminiModel: GeminiModelId;
  ttsEngine: TtsEngine;
  iosVoiceName: string;
  wavenetVoice: string;
  neuralVoice: string;
  voiceStyle: VoiceStyleId;
  rate: number;
  intervalMs: number;
  interrupt: boolean;
  showCropPreview: boolean;
  roi: RoiRect;
  lastSpokenText: string;
  lastFrameSig: Uint8Array | null;
  busy: boolean;
  history: HistoryItem[];
  loopTimer: number | null;
  cameraStream: MediaStream | null;
  wakeLock: WakeLockSentinel | null;
  serverConfig: ServerConfig;
  fallbackNotified: boolean;
}

const state: AppState = {
  mode: 'en_ru',
  source: 'demo',
  running: false,
  muted: false,
  zoom: 1.0,
  hardwareZoom: 1.0,
  digitalZoom: 1.0,
  customApiKey: '',
  proxyUrl: DEFAULT_PROXY_URL,
  geminiModel: 'gemini-3.1-flash-lite',
  ttsEngine: 'neural',
  iosVoiceName: '',
  wavenetVoice: 'ru-RU-Wavenet-D',
  neuralVoice: 'Charon',
  voiceStyle: 'dub',
  rate: 1.0,
  intervalMs: 1000,
  interrupt: true,
  showCropPreview: true,
  roi: { ...DEFAULT_ROI },
  lastSpokenText: '',
  lastFrameSig: null,
  busy: false,
  history: [],
  loopTimer: null,
  cameraStream: null,
  wakeLock: null,
  serverConfig: {
    backendAvailable: false,
    serverKeyConfigured: false,
    cloudTtsAvailable: false,
    streamingTtsAvailable: false,
    apiBaseUrl: '',
    isCloudflareProxy: false
  },
  fallbackNotified: false
};

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing DOM element #${id}`);
  return node as T;
}

const el = {
  statusDot: byId<HTMLSpanElement>('statusDot'),
  statusText: byId<HTMLSpanElement>('statusText'),
  ttsBadge: byId<HTMLButtonElement>('ttsBadge'),
  keyAlertDot: byId<HTMLSpanElement>('keyAlertDot'),
  modeEnRuBtn: byId<HTMLButtonElement>('modeEnRuBtn'),
  modeRuOnlyBtn: byId<HTMLButtonElement>('modeRuOnlyBtn'),
  srcCameraBtn: byId<HTMLButtonElement>('srcCameraBtn'),
  srcDemoBtn: byId<HTMLButtonElement>('srcDemoBtn'),
  errorBanner: byId<HTMLElement>('errorBanner'),
  errorBannerText: byId<HTMLSpanElement>('errorBannerText'),
  errorBannerActionBtn: byId<HTMLButtonElement>('errorBannerActionBtn'),
  errorBannerCloseBtn: byId<HTMLButtonElement>('errorBannerCloseBtn'),
  viewportContainer: byId<HTMLElement>('viewportContainer'),
  cameraVideo: byId<HTMLVideoElement>('cameraVideo'),
  demoCanvas: byId<HTMLCanvasElement>('demoCanvas'),
  cameraOverlayMsg: byId<HTMLDivElement>('cameraOverlayMsg'),
  cameraErrorTitle: byId<HTMLParagraphElement>('cameraErrorTitle'),
  cameraErrorDesc: byId<HTMLParagraphElement>('cameraErrorDesc'),
  retryCameraBtn: byId<HTMLButtonElement>('retryCameraBtn'),
  switchToDemoBtn: byId<HTMLButtonElement>('switchToDemoBtn'),
  roiBox: byId<HTMLDivElement>('roiBox'),
  modelBadge: byId<HTMLSpanElement>('modelBadge'),
  latencyBadge: byId<HTMLSpanElement>('latencyBadge'),
  zoomSlider: byId<HTMLInputElement>('zoomSlider'),
  zoomValue: byId<HTMLSpanElement>('zoomValue'),
  resetRoiBtn: byId<HTMLButtonElement>('resetRoiBtn'),
  toggleRunBtn: byId<HTMLButtonElement>('toggleRunBtn'),
  toggleRunIcon: byId<HTMLElement>('toggleRunIcon'),
  toggleRunLabel: byId<HTMLSpanElement>('toggleRunLabel'),
  scanOnceBtn: byId<HTMLButtonElement>('scanOnceBtn'),
  muteBtn: byId<HTMLButtonElement>('muteBtn'),
  muteIcon: byId<HTMLElement>('muteIcon'),
  muteLabel: byId<HTMLSpanElement>('muteLabel'),
  replayBtn: byId<HTMLButtonElement>('replayBtn'),
  ruOutput: byId<HTMLDivElement>('ruOutput'),
  cropPreviewWrap: byId<HTMLDivElement>('cropPreviewWrap'),
  cropMetaText: byId<HTMLSpanElement>('cropMetaText'),
  cropCanvas: byId<HTMLCanvasElement>('cropCanvas'),
  procCanvas: byId<HTMLCanvasElement>('procCanvas'),
  historyList: byId<HTMLDivElement>('historyList'),
  clearHistoryBtn: byId<HTMLButtonElement>('clearHistoryBtn'),
  settingsBtn: byId<HTMLButtonElement>('settingsBtn'),
  settingsModal: byId<HTMLDivElement>('settingsModal'),
  closeSettingsBtn: byId<HTMLButtonElement>('closeSettingsBtn'),
  saveSettingsBtn: byId<HTMLButtonElement>('saveSettingsBtn'),
  serverKeyStatus: byId<HTMLSpanElement>('serverKeyStatus'),
  apiKeyInput: byId<HTMLInputElement>('apiKeyInput'),
  apiKeyHint: byId<HTMLParagraphElement>('apiKeyHint'),
  proxyUrlInput: byId<HTMLInputElement>('proxyUrlInput'),
  geminiModelSelect: byId<HTMLSelectElement>('geminiModelSelect'),
  ttsEngineIosBtn: byId<HTMLButtonElement>('ttsEngineIosBtn'),
  ttsEngineWavenetBtn: byId<HTMLButtonElement>('ttsEngineWavenetBtn'),
  ttsEngineNeuralBtn: byId<HTMLButtonElement>('ttsEngineNeuralBtn'),
  iosVoiceGroup: byId<HTMLDivElement>('iosVoiceGroup'),
  wavenetVoiceGroup: byId<HTMLDivElement>('wavenetVoiceGroup'),
  neuralVoiceGroup: byId<HTMLDivElement>('neuralVoiceGroup'),
  voiceSelect: byId<HTMLSelectElement>('voiceSelect'),
  wavenetVoiceSelect: byId<HTMLSelectElement>('wavenetVoiceSelect'),
  neuralVoiceSelect: byId<HTMLSelectElement>('neuralVoiceSelect'),
  voiceStyleSelect: byId<HTMLSelectElement>('voiceStyleSelect'),
  testVoiceBtn: byId<HTMLButtonElement>('testVoiceBtn'),
  testWavenetVoiceBtn: byId<HTMLButtonElement>('testWavenetVoiceBtn'),
  testNeuralVoiceBtn: byId<HTMLButtonElement>('testNeuralVoiceBtn'),
  rateSlider: byId<HTMLInputElement>('rateSlider'),
  rateVal: byId<HTMLSpanElement>('rateVal'),
  intervalSlider: byId<HTMLInputElement>('intervalSlider'),
  intervalVal: byId<HTMLSpanElement>('intervalVal'),
  interruptToggle: byId<HTMLInputElement>('interruptToggle'),
  previewToggle: byId<HTMLInputElement>('previewToggle'),
  helpBtn: byId<HTMLButtonElement>('helpBtn'),
  helpModal: byId<HTMLDivElement>('helpModal'),
  closeHelpBtn: byId<HTMLButtonElement>('closeHelpBtn'),
  closeHelpBottomBtn: byId<HTMLButtonElement>('closeHelpBottomBtn'),
  toast: byId<HTMLDivElement>('toast')
};

const speech = new SpeechController();
const demoTv = new DemoTvRenderer(el.demoCanvas, el.viewportContainer);
let activeOcrAbort: AbortController | null = null;
let toastTimer: number | null = null;
let serverConfigPromise: Promise<ServerConfig> | null = null;
let lastOcrAttemptAt = 0;
let lastOcrWasEmpty = true;
let rateLimitPauseUntil = 0;
let savedOcrCalls = 0;

async function ensureServerConfig(forceRefresh = false): Promise<ServerConfig> {
  if (!forceRefresh && state.serverConfig.backendAvailable && state.serverConfig.serverKeyConfigured) {
    return state.serverConfig;
  }
  if (!serverConfigPromise || forceRefresh) {
    serverConfigPromise = detectServerConfig(state.proxyUrl)
      .then((cfg) => {
        state.serverConfig = cfg;
        updateKeyIndicators();
        return cfg;
      })
      .finally(() => {
        serverConfigPromise = null;
      });
  }
  return serverConfigPromise;
}

function showToast(msg: string): void {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.toast.classList.add('hidden');
  }, 2600);
}

function setStatus(text: string, colorClass: string, pulse = false): void {
  el.statusText.textContent = text;
  el.statusDot.className = `w-2 h-2 rounded-full inline-block shrink-0 ${colorClass}${pulse ? ' pulse-dot' : ''}`;
}

function showErrorBanner(msg: string, showKeyButton = false): void {
  el.errorBannerText.textContent = msg;
  el.errorBannerActionBtn.classList.toggle('hidden', !showKeyButton);
  el.errorBanner.classList.remove('hidden');
}

function hideErrorBanner(): void {
  el.errorBanner.classList.add('hidden');
}

function hasUsableApiKey(): boolean {
  return Boolean(state.customApiKey.trim() || state.serverConfig.serverKeyConfigured);
}

function updateKeyIndicators(): void {
  const needsKey = !hasUsableApiKey();
  el.keyAlertDot.classList.toggle('hidden', !needsKey);

  if (state.serverConfig.serverKeyConfigured) {
    el.serverKeyStatus.textContent = state.serverConfig.isCloudflareProxy
      ? 'Cloudflare ключ активен'
      : 'Серверный ключ активен';
    el.serverKeyStatus.className =
      'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/25';
    el.apiKeyInput.placeholder = 'Опционально: свой ключ перекроет серверный';
  } else if (state.customApiKey.trim()) {
    el.serverKeyStatus.textContent = state.serverConfig.isCloudflareProxy
      ? 'Через Cloudflare прокси'
      : 'Сохранён в браузере';
    el.serverKeyStatus.className =
      'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-400/25';
  } else if (state.serverConfig.isCloudflareProxy) {
    el.serverKeyStatus.textContent = 'Прокси ОК · нужен ключ';
    el.serverKeyStatus.className =
      'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-400/25';
  } else {
    el.serverKeyStatus.textContent = 'Нужен ключ';
    el.serverKeyStatus.className =
      'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-400/25';
  }
}

function savePrefs(): void {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        mode: state.mode,
        customApiKey: state.customApiKey,
        proxyUrl: state.proxyUrl,
        geminiModel: state.geminiModel,
        ttsEngine: state.ttsEngine,
        iosVoiceName: state.iosVoiceName,
        wavenetVoice: state.wavenetVoice,
        neuralVoice: state.neuralVoice,
        voiceStyle: state.voiceStyle,
        rate: state.rate,
        intervalMs: state.intervalMs,
        interrupt: state.interrupt,
        showCropPreview: state.showCropPreview,
        roi: state.roi
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

function loadPrefs(): void {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<AppState>;
      if (p.mode === 'en_ru' || p.mode === 'ru_only') state.mode = p.mode;
      if (typeof p.customApiKey === 'string') state.customApiKey = p.customApiKey;
      if (typeof p.proxyUrl === 'string') {
        state.proxyUrl = normalizeProxyUrl(p.proxyUrl) || DEFAULT_PROXY_URL;
      }
      if (
        p.geminiModel === 'gemini-3.1-flash-lite' ||
        p.geminiModel === 'gemini-2.5-flash-lite' ||
        p.geminiModel === 'gemini-2.5-flash' ||
        p.geminiModel === 'gemini-3.5-flash-lite'
      ) {
        state.geminiModel = p.geminiModel;
      }
      if (p.ttsEngine === 'ios' || p.ttsEngine === 'wavenet' || p.ttsEngine === 'neural') {
        state.ttsEngine = p.ttsEngine;
      }
      if (typeof p.iosVoiceName === 'string') state.iosVoiceName = p.iosVoiceName;
      if (typeof p.wavenetVoice === 'string' && VALID_WAVENET_VOICES.has(p.wavenetVoice)) {
        state.wavenetVoice = p.wavenetVoice;
      }
      if (typeof p.neuralVoice === 'string' && p.neuralVoice) {
        state.neuralVoice = VALID_CHIRP_VOICES.has(p.neuralVoice)
          ? p.neuralVoice
          : VOICE_MIGRATION[p.neuralVoice] || 'Charon';
      }
      if (
        p.voiceStyle === 'dub' ||
        p.voiceStyle === 'warm' ||
        p.voiceStyle === 'action' ||
        p.voiceStyle === 'calm'
      ) {
        state.voiceStyle = p.voiceStyle;
      }
      if (typeof p.rate === 'number' && p.rate >= 0.8 && p.rate <= 1.6) state.rate = p.rate;
      if (typeof p.intervalMs === 'number' && p.intervalMs >= 400 && p.intervalMs <= 2000) {
        state.intervalMs = p.intervalMs;
      }
      if (typeof p.interrupt === 'boolean') state.interrupt = p.interrupt;
      if (typeof p.showCropPreview === 'boolean') state.showCropPreview = p.showCropPreview;
      if (
        p.roi &&
        typeof p.roi.x === 'number' &&
        typeof p.roi.y === 'number' &&
        typeof p.roi.w === 'number' &&
        typeof p.roi.h === 'number'
      ) {
        state.roi = { ...p.roi };
      }
      return;
    }

    // Migrate v4 prefs: keep ROI, mode, speed, interval — but switch expensive 3.5-flash-lite to cheaper 3.1-flash-lite & Chirp 3 HD voice
    const legacyRaw = localStorage.getItem(LEGACY_PREFS_KEY);
    if (!legacyRaw) return;
    const legacy = JSON.parse(legacyRaw) as Partial<AppState>;
    if (legacy.mode === 'en_ru' || legacy.mode === 'ru_only') state.mode = legacy.mode;
    if (typeof legacy.rate === 'number' && legacy.rate >= 0.8 && legacy.rate <= 1.6) state.rate = legacy.rate;
    if (typeof legacy.intervalMs === 'number' && legacy.intervalMs >= 400 && legacy.intervalMs <= 2000) {
      state.intervalMs = legacy.intervalMs;
    }
    if (typeof legacy.neuralVoice === 'string' && legacy.neuralVoice) {
      state.neuralVoice = VALID_CHIRP_VOICES.has(legacy.neuralVoice)
        ? legacy.neuralVoice
        : VOICE_MIGRATION[legacy.neuralVoice] || 'Charon';
    }
    if (
      legacy.roi &&
      typeof legacy.roi.x === 'number' &&
      typeof legacy.roi.y === 'number' &&
      typeof legacy.roi.w === 'number' &&
      typeof legacy.roi.h === 'number'
    ) {
      state.roi = { ...legacy.roi };
    }
  } catch {
    // ignore corrupt prefs
  }
}

function populateVoices(): void {
  const list = speech.getRussianVoices();
  el.voiceSelect.innerHTML = '<option value="">Автовыбор (лучший русский)</option>';
  let matchedExact = false;
  for (const voice of list) {
    const opt = document.createElement('option');
    const id = speech.getVoiceId(voice);
    opt.value = id;
    opt.textContent = speech.formatIosVoiceLabel(voice);
    if (state.iosVoiceName && id === state.iosVoiceName) {
      opt.selected = true;
      matchedExact = true;
    }
    el.voiceSelect.appendChild(opt);
  }
  // Back-compat: if user previously saved by voice.name, select the highest-ranked matching voice
  if (state.iosVoiceName && !matchedExact) {
    const fallback = list.find((v) => v.name === state.iosVoiceName);
    if (fallback) {
      el.voiceSelect.value = speech.getVoiceId(fallback);
    }
  }
}

function speakText(text: string): void {
  speech.speak(text, {
    engine: state.ttsEngine,
    iosVoiceName: state.iosVoiceName,
    wavenetVoice: state.wavenetVoice,
    neuralVoice: state.neuralVoice,
    voiceStyle: state.voiceStyle,
    rate: state.rate,
    interrupt: state.interrupt,
    muted: state.muted,
    customApiKey: state.customApiKey,
    serverConfig: state.serverConfig,
    onFallbackToast: (msg) => showToast(msg),
    onPlaybackChange: () => {
      // Guard against iOS Safari pausing <video> when audio focus changes
      void ensureCameraPlaying();
    }
  });
}

// ---------- Wake Lock ----------
async function requestWakeLock(): Promise<void> {
  try {
    if ('wakeLock' in navigator && !state.wakeLock) {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => {
        state.wakeLock = null;
      });
    }
  } catch {
    // Wake Lock unsupported or denied
  }
}

async function releaseWakeLock(): Promise<void> {
  try {
    if (state.wakeLock) {
      await state.wakeLock.release();
      state.wakeLock = null;
    }
  } catch {
    state.wakeLock = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (state.running) void requestWakeLock();
    if (state.source === 'camera') void ensureCameraPlaying();
  }
});

let cameraResumeInFlight = false;

async function ensureCameraPlaying(): Promise<void> {
  if (state.source !== 'camera' || cameraResumeInFlight) return;
  const stream = state.cameraStream;
  if (!stream) return;

  const track = stream.getVideoTracks()[0];
  if (!track || track.readyState === 'ended') {
    cameraResumeInFlight = true;
    try {
      await startCamera();
    } finally {
      cameraResumeInFlight = false;
    }
    return;
  }

  if (el.cameraVideo.paused || el.cameraVideo.readyState < 2) {
    el.cameraVideo.muted = true;
    el.cameraVideo.defaultMuted = true;
    el.cameraVideo.playsInline = true;
    try {
      await el.cameraVideo.play();
    } catch {
      // ignore transient iOS play interruption
    }
  }
}

el.cameraVideo.addEventListener('pause', () => {
  if (state.source === 'camera' && state.cameraStream) {
    window.setTimeout(() => {
      void ensureCameraPlaying();
    }, 60);
  }
});

// ---------- Camera & Zoom (Hardware + Residual Digital) ----------
function applyZoom(requestedZoom: number): void {
  const z = Math.min(3.0, Math.max(1.0, requestedZoom));
  state.zoom = z;
  el.zoomValue.textContent = `${z.toFixed(1)}×`;

  let hwZoom = 1.0;
  let digitalZoom = z;

  if (state.source === 'camera' && state.cameraStream) {
    const track = state.cameraStream.getVideoTracks()[0];
    if (track && typeof track.getCapabilities === 'function') {
      try {
        const caps = track.getCapabilities() as MediaTrackCapabilities & {
          zoom?: { min: number; max: number; step?: number };
        };
        if (caps.zoom && caps.zoom.max > caps.zoom.min) {
          hwZoom = Math.min(caps.zoom.max, Math.max(caps.zoom.min, z));
          digitalZoom = Math.max(1.0, z / hwZoom);
          track
            .applyConstraints({
              advanced: [{ zoom: hwZoom } as MediaTrackConstraintSet]
            })
            .catch(() => {
              // Fallback to pure digital zoom if constraint rejected
              state.hardwareZoom = 1.0;
              state.digitalZoom = z;
              el.cameraVideo.style.transform = `scale(${z})`;
            });
        }
      } catch {
        hwZoom = 1.0;
        digitalZoom = z;
      }
    }
  }

  state.hardwareZoom = hwZoom;
  state.digitalZoom = digitalZoom;
  el.cameraVideo.style.transform = `scale(${digitalZoom})`;
  el.demoCanvas.style.transform = `scale(${z})`;
}

function stopCamera(): void {
  if (state.cameraStream) {
    state.cameraStream.getTracks().forEach((t) => t.stop());
    state.cameraStream = null;
  }
  el.cameraVideo.srcObject = null;
}

async function startCamera(): Promise<void> {
  demoTv.stop();
  state.source = 'camera';
  state.lastFrameSig = null;
  updateSourceButtons();
  el.demoCanvas.classList.add('hidden');
  el.cameraVideo.classList.remove('hidden');
  el.cameraOverlayMsg.classList.add('hidden');

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    el.cameraErrorTitle.textContent = 'Камера недоступна';
    el.cameraErrorDesc.textContent =
      'На iPhone камера работает только по HTTPS в Safari. Переключитесь на «Демо-ТВ» для проверки.';
    el.cameraOverlayMsg.classList.remove('hidden');
    return;
  }

  try {
    stopCamera();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 }
      }
    });
    state.cameraStream = stream;
    el.cameraVideo.muted = true;
    el.cameraVideo.defaultMuted = true;
    el.cameraVideo.playsInline = true;
    el.cameraVideo.setAttribute('playsinline', 'true');
    el.cameraVideo.setAttribute('webkit-playsinline', 'true');
    el.cameraVideo.srcObject = stream;
    await el.cameraVideo.play();
    applyZoom(state.zoom);
    setStatus('Камера активна', 'bg-cyan-400', false);
  } catch {
    el.cameraErrorTitle.textContent = 'Не удалось открыть камеру';
    el.cameraErrorDesc.textContent =
      'Разрешите доступ к камере в Safari или используйте «Демо-ТВ» для быстрой проверки.';
    el.cameraOverlayMsg.classList.remove('hidden');
    setStatus('Нет доступа к камере', 'bg-amber-400', false);
  }
}

function startDemo(): void {
  stopCamera();
  state.source = 'demo';
  state.lastFrameSig = null;
  updateSourceButtons();
  el.cameraOverlayMsg.classList.add('hidden');
  el.cameraVideo.classList.add('hidden');
  el.demoCanvas.classList.remove('hidden');
  demoTv.setMode(state.mode);
  demoTv.start();
  applyZoom(state.zoom);
  if (!state.running) setStatus('Демо-ТВ готов', 'bg-indigo-400', false);
}

// ---------- Interactive ROI Drag & 4-Corner Resize ----------
function renderRoiBox(): void {
  el.roiBox.style.left = `${state.roi.x * 100}%`;
  el.roiBox.style.top = `${state.roi.y * 100}%`;
  el.roiBox.style.width = `${state.roi.w * 100}%`;
  el.roiBox.style.height = `${state.roi.h * 100}%`;
}

interface DragSession {
  type: 'move' | 'nw' | 'ne' | 'sw' | 'se';
  startX: number;
  startY: number;
  rectW: number;
  rectH: number;
  orig: RoiRect;
}

let dragSession: DragSession | null = null;

function onRoiPointerDown(e: PointerEvent): void {
  const target = e.target as HTMLElement | null;
  const handle = target?.dataset?.handle as DragSession['type'] | undefined;
  const rect = el.viewportContainer.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  dragSession = {
    type: handle || 'move',
    startX: e.clientX,
    startY: e.clientY,
    rectW: rect.width,
    rectH: rect.height,
    orig: { ...state.roi }
  };

  if (target?.setPointerCapture) {
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }
  e.preventDefault();
}

function onRoiPointerMove(e: PointerEvent): void {
  if (!dragSession) return;
  const dx = (e.clientX - dragSession.startX) / dragSession.rectW;
  const dy = (e.clientY - dragSession.startY) / dragSession.rectH;
  const minW = 0.18;
  const minH = 0.12;
  let { x, y, w, h } = dragSession.orig;

  if (dragSession.type === 'move') {
    x = Math.min(1 - w, Math.max(0, x + dx));
    y = Math.min(1 - h, Math.max(0, y + dy));
  } else {
    if (dragSession.type.includes('e')) {
      w = Math.min(1 - x, Math.max(minW, w + dx));
    }
    if (dragSession.type.includes('s')) {
      h = Math.min(1 - y, Math.max(minH, h + dy));
    }
    if (dragSession.type.includes('w')) {
      const nx = Math.min(x + w - minW, Math.max(0, x + dx));
      w = w + (x - nx);
      x = nx;
    }
    if (dragSession.type.includes('n')) {
      const ny = Math.min(y + h - minH, Math.max(0, y + dy));
      h = h + (y - ny);
      y = ny;
    }
  }

  state.roi = { x, y, w, h };
  renderRoiBox();
}

function onRoiPointerUp(): void {
  if (!dragSession) return;
  dragSession = null;
  state.lastFrameSig = null;
  savePrefs();
}

// ---------- History ----------
function pushHistory(text: string): void {
  const time = new Date().toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
  state.history.unshift({ id: Date.now(), text, time });
  if (state.history.length > MAX_HISTORY) {
    state.history.length = MAX_HISTORY;
  }
  renderHistory();
}

function renderHistory(): void {
  if (!state.history.length) {
    el.historyList.innerHTML =
      '<p class="text-xs text-slate-500 py-1.5">Здесь появятся озвученные реплики. Нажмите на любую для повтора.</p>';
    return;
  }
  el.historyList.innerHTML = '';
  for (const item of state.history) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      'w-full text-left px-2.5 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] active:bg-white/[0.12] border border-white/6 transition flex items-start justify-between gap-2 shrink-0';

    const txt = document.createElement('span');
    txt.className = 'text-xs font-medium text-slate-100 leading-snug';
    txt.textContent = item.text;

    const tm = document.createElement('span');
    tm.className = 'text-[10px] text-slate-500 shrink-0 tabular-nums pt-0.5';
    tm.textContent = item.time;

    btn.appendChild(txt);
    btn.appendChild(tm);
    btn.addEventListener('click', () => {
      speech.unlockIosAudio();
      speakText(item.text);
      showToast('Повтор реплики');
    });
    el.historyList.appendChild(btn);
  }
}

// ---------- Main Recognition Frame Pipeline ----------
async function processFrame(force: boolean): Promise<void> {
  if (state.busy) return;

  if (state.source === 'camera') {
    await ensureCameraPlaying();
  }

  const captured = captureRoiCanvas({
    sourceElement: state.source === 'camera' ? el.cameraVideo : el.demoCanvas,
    isVideo: state.source === 'camera',
    viewportEl: el.viewportContainer,
    roi: state.roi,
    digitalZoom: state.source === 'camera' ? state.digitalZoom : state.zoom,
    procCanvas: el.procCanvas,
    previewCanvas: el.cropCanvas,
    showPreview: state.showCropPreview
  });

  if (!captured) return;

  el.cropMetaText.textContent = `Кадр (${captured.width}×${captured.height}):`;

  if (!force && Date.now() < rateLimitPauseUntil) {
    return;
  }

  // Economy filter #1 ($0 local check): skip sending empty gameplay/dark frames with no text-like strokes
  if (!force && !captured.hasText) {
    savedOcrCalls++;
    state.lastFrameSig = null;
    lastOcrWasEmpty = true;
    el.cropMetaText.textContent = `${captured.width}×${captured.height} · нет текста (эконом: ${savedOcrCalls})`;
    if (state.running) setStatus('Жду субтитры...', 'bg-emerald-400', true);
    return;
  }

  // Economy filter #2: only call Gemini when high-contrast letter strokes actually changed
  // (gentle periodic check: 3.5s if empty/focusing, 6s if subtitle already read)
  const refreshInterval = lastOcrWasEmpty ? 3500 : 6000;
  const shouldRefresh = Date.now() - lastOcrAttemptAt >= refreshInterval;
  if (!force && !shouldRefresh && !hasFrameChanged(state.lastFrameSig, captured.signature)) {
    savedOcrCalls++;
    el.cropMetaText.textContent = `${captured.width}×${captured.height} · без изменений (эконом: ${savedOcrCalls})`;
    return;
  }
  state.lastFrameSig = captured.signature;
  lastOcrAttemptAt = Date.now();
  el.cropMetaText.textContent = `${captured.width}×${captured.height} · сэкономлено: ${savedOcrCalls}`;

  if (!hasUsableApiKey()) {
    await ensureServerConfig(false);
  }

  if (!hasUsableApiKey()) {
    // Allow instant Demo-TV preview even before key is entered, while reminding user to add key for live TV
    if (state.source === 'demo') {
      const demoLine = demoTv.getCurrentLine();
      const text = demoLine.ru;
      if (force || !isDuplicateSubtitle(text, state.lastSpokenText, 0.8)) {
        state.lastSpokenText = text;
        el.ruOutput.textContent = text;
        el.latencyBadge.textContent = 'Демо (без ключа)';
        pushHistory(text);
        speakText(text);
      }
      showErrorBanner(
        state.proxyUrl
          ? 'Не удалось связаться с прокси Cloudflare (если вы без VPN — проверьте сеть или введите свой ключ в Настройках).'
          : 'Работает офлайн Демо-ТВ. Для живой камеры и Gemini Vision добавьте API-ключ в Настройках.',
        true
      );
      return;
    }

    showErrorBanner(
      state.proxyUrl
        ? 'Нет связи с прокси Cloudflare. Проверьте интернет/VPN или укажите Gemini API Key в Настройках.'
        : 'Укажите Gemini API Key в Настройках, чтобы распознавать субтитры с камеры.',
      true
    );
    setStatus('Нет связи с прокси', 'bg-amber-400', false);
    if (state.running) stopLoop();
    return;
  }

  state.busy = true;
  activeOcrAbort = new AbortController();
  const ocrTimeoutId = window.setTimeout(() => {
    activeOcrAbort?.abort();
  }, 15000);
  setStatus('Читаю субтитры...', 'bg-cyan-400', true);

  try {
    const base64 = captured.toJpegBase64();
    const res = await runOcrRequest({
      imageBase64: base64,
      mode: state.mode,
      model: state.geminiModel,
      customApiKey: state.customApiKey,
      serverConfig: state.serverConfig,
      signal: activeOcrAbort.signal
    });

    hideErrorBanner();
    el.latencyBadge.textContent = `${res.latencyMs} мс`;

    // If model auto-fell back (e.g., gemini-2.5-flash-lite -> gemini-3.1-flash-lite for new AQ. keys),
    // switch silently so subsequent frames don't waste a 404 round-trip.
    if (res.fallbackFrom && res.model !== state.geminiModel) {
      state.geminiModel = res.model as GeminiModelId;
      el.modelBadge.textContent = res.model;
      savePrefs();
      if (!state.fallbackNotified) {
        state.fallbackNotified = true;
        showToast(`Автопереход на ${res.model} (для ключа AQ.)`);
      }
    }

    if (res.empty || res.text.length < 2) {
      lastOcrWasEmpty = true;
      if (state.running) {
        setStatus('Жду субтитры...', 'bg-emerald-400', true);
      } else {
        setStatus('Текст в рамке не найден', 'bg-slate-400', false);
        showToast('В голубой рамке текст не распознан — наведите рамку прямо на строки');
      }
      return;
    }

    lastOcrWasEmpty = false;

    // Fuzzy deduplication: strict enough not to drop short new lines ("Иди сюда" vs "Иди туда")
    const dupThreshold = res.text.length < 18 ? 0.9 : 0.84;
    const recentSpoken = state.history.slice(0, 2).map((h) => h.text);
    const isDup =
      !force &&
      (isDuplicateSubtitle(res.text, state.lastSpokenText, dupThreshold) ||
        recentSpoken.some((prev) => isDuplicateSubtitle(res.text, prev, Math.min(0.92, dupThreshold + 0.04))));
    if (isDup) {
      if (state.running) setStatus('Слушаю экран...', 'bg-emerald-400', true);
      return;
    }

    state.lastSpokenText = res.text;
    el.ruOutput.textContent = res.text;
    pushHistory(res.text);
    speakText(res.text);

    if (state.running) {
      setStatus('Озвучиваю субтитры', 'bg-emerald-400', true);
    } else {
      setStatus('Кадр распознан', 'bg-cyan-400', false);
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    const isApiErr = err instanceof ApiError;
    const msg = err instanceof Error ? err.message : 'Ошибка распознавания';
    const needsKeyAction = isApiErr && (err.code === 'NO_KEY' || err.code === 'AUTH');
    showErrorBanner(msg, needsKeyAction);
    setStatus(
      isApiErr && err.code === 'QUOTA' ? 'Квота Gemini (429)' : 'Ошибка API',
      'bg-rose-400',
      false
    );
    if (isApiErr && err.code === 'QUOTA') {
      rateLimitPauseUntil = Date.now() + 4000;
    }
    if (needsKeyAction && state.running) {
      stopLoop();
    }
  } finally {
    window.clearTimeout(ocrTimeoutId);
    state.busy = false;
    activeOcrAbort = null;
  }
}

// ---------- Start / Stop Loop ----------
function startLoop(): void {
  speech.unlockIosAudio();
  void requestWakeLock();
  state.running = true;
  state.lastFrameSig = null;

  el.roiBox.classList.add('active-scan');
  el.toggleRunBtn.className =
    'col-span-3 py-3 px-4 rounded-2xl bg-gradient-to-r from-rose-500 to-orange-500 text-white font-bold text-sm shadow-lg shadow-rose-500/20 active:scale-[0.98] transition flex items-center justify-center gap-2';
  el.toggleRunLabel.textContent = 'Остановить';
  el.toggleRunIcon.setAttribute('data-lucide', 'square');
  renderIcons();
  setStatus('Слушаю экран...', 'bg-emerald-400', true);

  if (state.loopTimer !== null) window.clearInterval(state.loopTimer);
  void processFrame(true);
  state.loopTimer = window.setInterval(() => {
    if (state.running) void processFrame(false);
  }, state.intervalMs);
}

function stopLoop(): void {
  state.running = false;
  if (state.loopTimer !== null) {
    window.clearInterval(state.loopTimer);
    state.loopTimer = null;
  }
  if (activeOcrAbort) {
    activeOcrAbort.abort();
    activeOcrAbort = null;
  }
  void releaseWakeLock();
  speech.stopAll();

  el.roiBox.classList.remove('active-scan');
  el.toggleRunBtn.className =
    'col-span-3 py-3 px-4 rounded-2xl bg-gradient-to-r from-cyan-400 to-emerald-400 text-slate-950 font-bold text-sm shadow-lg shadow-cyan-500/20 active:scale-[0.98] transition flex items-center justify-center gap-2';
  el.toggleRunLabel.textContent = 'Запустить озвучку';
  el.toggleRunIcon.setAttribute('data-lucide', 'play');
  renderIcons();
  setStatus('Остановлено', 'bg-slate-500', false);
}

// ---------- UI Sync ----------
function updateModeButtons(): void {
  if (state.mode === 'en_ru') {
    el.modeEnRuBtn.className =
      'flex-1 py-2 px-2 rounded-xl text-xs font-bold transition bg-cyan-400 text-slate-950 shadow-sm';
    el.modeRuOnlyBtn.className =
      'flex-1 py-2 px-2 rounded-xl text-xs font-bold transition text-slate-400 hover:text-slate-200';
  } else {
    el.modeRuOnlyBtn.className =
      'flex-1 py-2 px-2 rounded-xl text-xs font-bold transition bg-cyan-400 text-slate-950 shadow-sm';
    el.modeEnRuBtn.className =
      'flex-1 py-2 px-2 rounded-xl text-xs font-bold transition text-slate-400 hover:text-slate-200';
  }
  demoTv.setMode(state.mode);
  state.lastSpokenText = '';
  state.lastFrameSig = null;
}

function updateSourceButtons(): void {
  if (state.source === 'camera') {
    el.srcCameraBtn.className =
      'flex-1 py-2 px-2 rounded-xl text-xs font-semibold transition bg-indigo-500 text-white shadow-sm flex items-center justify-center gap-1';
    el.srcDemoBtn.className =
      'flex-1 py-2 px-2 rounded-xl text-xs font-semibold transition text-slate-400 hover:text-slate-200 flex items-center justify-center gap-1';
  } else {
    el.srcDemoBtn.className =
      'flex-1 py-2 px-2 rounded-xl text-xs font-semibold transition bg-indigo-500 text-white shadow-sm flex items-center justify-center gap-1';
    el.srcCameraBtn.className =
      'flex-1 py-2 px-2 rounded-xl text-xs font-semibold transition text-slate-400 hover:text-slate-200 flex items-center justify-center gap-1';
  }
}

function syncTtsEngineButtons(engine: TtsEngine): void {
  const activeCls =
    'py-2 px-1.5 rounded-lg text-[11px] font-semibold transition bg-cyan-400 text-slate-950';
  const inactiveCls =
    'py-2 px-1.5 rounded-lg text-[11px] font-semibold transition text-slate-400 hover:text-white';

  el.ttsEngineWavenetBtn.className = engine === 'wavenet' ? activeCls : inactiveCls;
  el.ttsEngineNeuralBtn.className = engine === 'neural' ? activeCls : inactiveCls;
  el.ttsEngineIosBtn.className = engine === 'ios' ? activeCls : inactiveCls;

  el.wavenetVoiceGroup.classList.toggle('hidden', engine !== 'wavenet');
  el.neuralVoiceGroup.classList.toggle('hidden', engine !== 'neural');
  el.iosVoiceGroup.classList.toggle('hidden', engine !== 'ios');
}

function syncSettingsUI(): void {
  el.apiKeyInput.value = state.customApiKey;
  el.proxyUrlInput.value = state.proxyUrl;
  el.geminiModelSelect.value = state.geminiModel;
  el.wavenetVoiceSelect.value = state.wavenetVoice;
  el.neuralVoiceSelect.value = state.neuralVoice;
  el.voiceStyleSelect.value = state.voiceStyle;
  el.rateSlider.value = String(state.rate);
  el.rateVal.textContent = `${state.rate.toFixed(2)}×`;
  el.intervalSlider.value = String(state.intervalMs);
  el.intervalVal.textContent = `${state.intervalMs} мс`;
  el.interruptToggle.checked = state.interrupt;
  el.previewToggle.checked = state.showCropPreview;
  el.cropPreviewWrap.classList.toggle('hidden', !state.showCropPreview);
  el.modelBadge.textContent = state.geminiModel;
  if (state.ttsEngine === 'wavenet') {
    el.ttsBadge.textContent = 'Быстрый';
    el.ttsBadge.className =
      'px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-400/15 text-emerald-300 border border-emerald-400/30 active:scale-95 transition';
  } else if (state.ttsEngine === 'neural') {
    el.ttsBadge.textContent = 'Кино';
    el.ttsBadge.className =
      'px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-cyan-400/15 text-cyan-300 border border-cyan-400/30 active:scale-95 transition';
  } else {
    el.ttsBadge.textContent = 'iOS';
    el.ttsBadge.className =
      'px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-white/8 text-slate-300 border border-white/15 active:scale-95 transition';
  }
  syncTtsEngineButtons(state.ttsEngine);
  updateKeyIndicators();
}

function openSettings(focusKey = false): void {
  populateVoices();
  syncSettingsUI();
  el.settingsModal.classList.remove('hidden');
  if (!state.serverConfig.serverKeyConfigured) {
    void ensureServerConfig(true);
  }
  if (focusKey) {
    window.setTimeout(() => el.apiKeyInput.focus(), 80);
  }
}

// ---------- Wire Up Events ----------
el.modeEnRuBtn.addEventListener('click', () => {
  state.mode = 'en_ru';
  updateModeButtons();
  savePrefs();
  showToast('Режим EN → RU (перевод сленга и озвучка)');
});

el.modeRuOnlyBtn.addEventListener('click', () => {
  state.mode = 'ru_only';
  updateModeButtons();
  savePrefs();
  showToast('Режим RU → RU (озвучка без перевода)');
});

el.srcCameraBtn.addEventListener('click', () => void startCamera());
el.srcDemoBtn.addEventListener('click', () => startDemo());
el.retryCameraBtn.addEventListener('click', () => void startCamera());
el.switchToDemoBtn.addEventListener('click', () => startDemo());

el.zoomSlider.addEventListener('input', (e) => {
  const val = parseFloat((e.target as HTMLInputElement).value);
  applyZoom(val);
});

el.resetRoiBtn.addEventListener('click', () => {
  state.roi = { ...DEFAULT_ROI };
  state.lastFrameSig = null;
  renderRoiBox();
  savePrefs();
  showToast('Рамка сброшена');
});

el.roiBox.addEventListener('pointerdown', onRoiPointerDown);
window.addEventListener('pointermove', onRoiPointerMove);
window.addEventListener('pointerup', onRoiPointerUp);
window.addEventListener('pointercancel', onRoiPointerUp);

el.toggleRunBtn.addEventListener('click', () => {
  if (state.running) stopLoop();
  else startLoop();
});

el.scanOnceBtn.addEventListener('click', () => {
  speech.unlockIosAudio();
  void processFrame(true);
});

el.muteBtn.addEventListener('click', () => {
  state.muted = !state.muted;
  if (state.muted) speech.stopAll();
  el.muteLabel.textContent = state.muted ? 'Без звука' : 'Звук';
  el.muteIcon.setAttribute('data-lucide', state.muted ? 'volume-x' : 'volume-2');
  el.muteIcon.className = state.muted ? 'w-3.5 h-3.5 text-rose-400' : 'w-3.5 h-3.5 text-emerald-400';
  renderIcons();
});

el.replayBtn.addEventListener('click', () => {
  speech.unlockIosAudio();
  if (state.lastSpokenText) {
    speakText(state.lastSpokenText);
  } else {
    showToast('Пока нет реплики для повтора');
  }
});

el.clearHistoryBtn.addEventListener('click', () => {
  state.history = [];
  renderHistory();
});

el.errorBannerCloseBtn.addEventListener('click', hideErrorBanner);
el.errorBannerActionBtn.addEventListener('click', () => openSettings(true));

// Settings modal
let pendingTtsEngine: TtsEngine = state.ttsEngine;

el.settingsBtn.addEventListener('click', () => {
  pendingTtsEngine = state.ttsEngine;
  openSettings(false);
});
el.closeSettingsBtn.addEventListener('click', () => el.settingsModal.classList.add('hidden'));
el.settingsModal.addEventListener('click', (e) => {
  if (e.target === el.settingsModal) el.settingsModal.classList.add('hidden');
});

el.ttsEngineIosBtn.addEventListener('click', () => {
  pendingTtsEngine = 'ios';
  syncTtsEngineButtons('ios');
});
el.ttsEngineWavenetBtn.addEventListener('click', () => {
  pendingTtsEngine = 'wavenet';
  syncTtsEngineButtons('wavenet');
});
el.ttsEngineNeuralBtn.addEventListener('click', () => {
  pendingTtsEngine = 'neural';
  syncTtsEngineButtons('neural');
});

el.rateSlider.addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  el.rateVal.textContent = `${v.toFixed(2)}×`;
});
el.intervalSlider.addEventListener('input', (e) => {
  el.intervalVal.textContent = `${(e.target as HTMLInputElement).value} мс`;
});

// Quick 1-tap Wavenet -> Chirp 3 -> iOS cycle right in the header
el.ttsBadge.addEventListener('click', () => {
  speech.unlockIosAudio(true);
  const nextOrder: Record<TtsEngine, TtsEngine> = {
    wavenet: 'neural',
    neural: 'ios',
    ios: 'wavenet'
  };
  state.ttsEngine = nextOrder[state.ttsEngine];
  pendingTtsEngine = state.ttsEngine;
  syncSettingsUI();
  savePrefs();
  if (state.ttsEngine === 'wavenet') {
    showToast(`Быстрый нейроголос (${state.wavenetVoice.replace('ru-RU-', '')})`);
  } else if (state.ttsEngine === 'neural') {
    showToast(`Кинодубляж Chirp 3 (${state.neuralVoice})`);
  } else {
    showToast('Включён мгновенный голос iOS (0 мс)');
  }
});

el.testVoiceBtn.addEventListener('click', () => {
  speech.unlockIosAudio(true);
  speech.speak('Проверка озвучки GameDub. Эй, с дороги, я опаздываю на дело!', {
    engine: 'ios',
    iosVoiceName: el.voiceSelect.value,
    wavenetVoice: el.wavenetVoiceSelect.value,
    neuralVoice: el.neuralVoiceSelect.value,
    voiceStyle: el.voiceStyleSelect.value as VoiceStyleId,
    rate: parseFloat(el.rateSlider.value),
    interrupt: true,
    muted: false,
    customApiKey: el.apiKeyInput.value.trim() || state.customApiKey,
    serverConfig: state.serverConfig
  });
});

el.testWavenetVoiceBtn.addEventListener('click', () => {
  speech.unlockIosAudio();
  const key = el.apiKeyInput.value.trim() || state.customApiKey;
  if (!key && !state.serverConfig.serverKeyConfigured) {
    showToast('Сначала добавьте Gemini API Key в Настройки или секреты Cloudflare');
    return;
  }
  showToast('Тестирую быстрый голос Wavenet...');
  speech.speak('Эй! С дороги, я опаздываю на дело!', {
    engine: 'wavenet',
    iosVoiceName: el.voiceSelect.value,
    wavenetVoice: el.wavenetVoiceSelect.value,
    neuralVoice: el.neuralVoiceSelect.value,
    voiceStyle: el.voiceStyleSelect.value as VoiceStyleId,
    rate: parseFloat(el.rateSlider.value),
    interrupt: true,
    muted: false,
    customApiKey: key,
    serverConfig: state.serverConfig,
    onFallbackToast: (msg) => showToast(msg)
  });
});

el.testNeuralVoiceBtn.addEventListener('click', () => {
  speech.unlockIosAudio();
  const key = el.apiKeyInput.value.trim() || state.customApiKey;
  if (!key && !state.serverConfig.serverKeyConfigured) {
    showToast('Сначала добавьте Gemini API Key в Настройки или секреты Cloudflare');
    return;
  }
  showToast('Генерирую нейроголос Chirp 3...');
  speech.speak('Эй! С дороги, я опаздываю на дело!', {
    engine: 'neural',
    iosVoiceName: el.voiceSelect.value,
    wavenetVoice: el.wavenetVoiceSelect.value,
    neuralVoice: el.neuralVoiceSelect.value,
    voiceStyle: el.voiceStyleSelect.value as VoiceStyleId,
    rate: parseFloat(el.rateSlider.value),
    interrupt: true,
    muted: false,
    customApiKey: key,
    serverConfig: state.serverConfig,
    onFallbackToast: (msg) => showToast(msg)
  });
});

el.saveSettingsBtn.addEventListener('click', async () => {
  state.customApiKey = el.apiKeyInput.value.trim();
  const nextProxy = normalizeProxyUrl(el.proxyUrlInput.value) || DEFAULT_PROXY_URL;
  const proxyChanged = nextProxy !== state.proxyUrl;
  state.proxyUrl = nextProxy;
  state.geminiModel = el.geminiModelSelect.value as GeminiModelId;
  state.ttsEngine = pendingTtsEngine;
  state.iosVoiceName = el.voiceSelect.value;
  state.wavenetVoice = el.wavenetVoiceSelect.value;
  state.neuralVoice = el.neuralVoiceSelect.value;
  state.voiceStyle = el.voiceStyleSelect.value as VoiceStyleId;
  state.rate = parseFloat(el.rateSlider.value);
  state.intervalMs = parseInt(el.intervalSlider.value, 10);
  state.interrupt = el.interruptToggle.checked;
  state.showCropPreview = el.previewToggle.checked;
  state.fallbackNotified = false;

  if (proxyChanged) {
    state.serverConfig = await detectServerConfig(state.proxyUrl);
  }

  syncSettingsUI();
  savePrefs();
  hideErrorBanner();

  if (state.running) {
    if (state.loopTimer !== null) window.clearInterval(state.loopTimer);
    state.loopTimer = window.setInterval(() => {
      if (state.running) void processFrame(false);
    }, state.intervalMs);
  }

  el.settingsModal.classList.add('hidden');
  showToast('Настройки сохранены');
});

// Help modal
el.helpBtn.addEventListener('click', () => el.helpModal.classList.remove('hidden'));
el.closeHelpBtn.addEventListener('click', () => el.helpModal.classList.add('hidden'));
el.closeHelpBottomBtn.addEventListener('click', () => el.helpModal.classList.add('hidden'));
el.helpModal.addEventListener('click', (e) => {
  if (e.target === el.helpModal) el.helpModal.classList.add('hidden');
});

// ---------- Boot ----------
async function init(): Promise<void> {
  loadPrefs();
  pendingTtsEngine = state.ttsEngine;
  renderRoiBox();
  updateModeButtons();
  syncSettingsUI();
  renderHistory();
  renderIcons();

  populateVoices();
  if ('speechSynthesis' in window) {
    window.speechSynthesis.onvoiceschanged = populateVoices;
  }

  startDemo();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  await ensureServerConfig(true);
}

void init();
