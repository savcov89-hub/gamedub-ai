export type LanguageMode = 'en_ru' | 'ru_only';

export type GeminiModelId =
  | 'gemini-3.1-flash-lite'
  | 'gemini-2.5-flash-lite'
  | 'gemini-2.5-flash'
  | 'gemini-3.5-flash-lite';

export type VoiceStyleId = 'dub' | 'warm' | 'action' | 'calm';
export type CloudTtsProvider = 'chirp3' | 'wavenet';

export const DEFAULT_PROXY_URL = 'https://gamedub-ai-api.savcov89.workers.dev';

export interface ServerConfig {
  backendAvailable: boolean;
  serverKeyConfigured: boolean;
  cloudTtsAvailable: boolean;
  streamingTtsAvailable: boolean;
  apiBaseUrl: string;
  isCloudflareProxy: boolean;
}

export interface OcrResult {
  text: string;
  empty: boolean;
  model: string;
  fallbackFrom?: string;
  latencyMs: number;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: 'NO_KEY' | 'AUTH' | 'QUOTA' | 'MODEL' | 'NETWORK' | 'OTHER'
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const MODEL_FALLBACKS: Record<string, string> = {
  'gemini-2.5-flash-lite': 'gemini-3.1-flash-lite',
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'gemini-3.5-flash-lite': 'gemini-3.1-flash-lite'
};

const VOICE_STYLE_PROMPTS: Record<VoiceStyleId, string> = {
  dub: 'warm, natural Russian video game dubbing voice, expressive and conversational, clear diction, smooth natural rhythm',
  warm: 'warm, soft, gentle, pleasant conversational Russian voice, friendly and soothing',
  action: 'energetic, lively, emotional Russian video game action dialogue, clear and expressive',
  calm: 'calm, smooth, velvety Russian narrator voice, relaxed and pleasant'
};

export function normalizeProxyUrl(raw: string): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) return '';
  return trimmed;
}

export function buildOcrPrompt(mode: LanguageMode): string {
  if (mode === 'en_ru') {
    return (
      'Read all readable subtitles or text inside this cropped camera image. ' +
      'If the text is in English or another foreign language, translate it into natural, lively spoken Russian (preserve tone and slang). ' +
      'If the text is already in Russian, transcribe it cleanly as Russian. ' +
      'Ignore isolated single controller button icons (like X, O, L2). ' +
      'Return ONLY the Russian text with no quotes, no markdown, and no explanations. ' +
      'Return literally EMPTY only if there are no readable words at all.'
    );
  }
  return (
    'Read all readable Russian text or subtitles inside this cropped camera image. ' +
    'Transcribe the text cleanly in Russian without translating or adding commentary. ' +
    'Ignore isolated single controller button icons (like X, O, L2). ' +
    'Return ONLY the spoken/readable Russian text with no quotes and no markdown. ' +
    'Return literally EMPTY only if there are no readable words at all.'
  );
}

export function formatGeminiHttpError(status: number, rawDetail = ''): ApiError {
  const cleanDetail = rawDetail.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (status === 402) {
    return new ApiError(
      'На балансе Google AI Studio закончились prepay-кредиты (402). Пополните баланс в aistudio.google.com/projects или переключите проект на Free Tier.',
      402,
      'QUOTA'
    );
  }
  if (status === 429) {
    return new ApiError(
      'Лимит запросов Gemini исчерпан (429). Увеличьте интервал OCR или подождите минуту.',
      429,
      'QUOTA'
    );
  }
  if (status === 401 || status === 403) {
    return new ApiError(
      'Неверный или заблокированный Gemini API Key (401/403). Проверьте ключ в Настройках или секретах Cloudflare.',
      status,
      'AUTH'
    );
  }
  if (status === 404) {
    return new ApiError(
      `Модель недоступна (404). Выберите gemini-3.1-flash-lite в Настройках.${cleanDetail ? ' ' + cleanDetail : ''}`,
      404,
      'MODEL'
    );
  }
  return new ApiError(
    `Ошибка Gemini API (${status})${cleanDetail ? ': ' + cleanDetail : ''}`,
    status,
    'OTHER'
  );
}

function cleanGeminiOutput(raw: string): string {
  const trimmed = raw
    .replace(/^```[\s\S]*?\n|```$/g, '')
    .replace(/^[«"']+|[»"']+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!trimmed || /^empty\.?$/i.test(trimmed)) return '';
  return trimmed;
}

async function probeConfigUrl(
  baseUrl: string,
  retries = 1
): Promise<{
  ok: boolean;
  serverKeyConfigured: boolean;
  cloudTtsAvailable: boolean;
  streamingTtsAvailable: boolean;
  isCloudflareProxy: boolean;
}> {
  const endpoint = baseUrl ? `${baseUrl}/api/config` : './api/config';
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const resp = await fetch(endpoint, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      if (!resp.ok) {
        if (resp.status === 404 || attempt === retries) {
          return {
            ok: false,
            serverKeyConfigured: false,
            cloudTtsAvailable: false,
            streamingTtsAvailable: false,
            isCloudflareProxy: false
          };
        }
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      const ct = resp.headers.get('content-type') || '';
      if (!ct.includes('application/json')) {
        return {
          ok: false,
          serverKeyConfigured: false,
          cloudTtsAvailable: false,
          streamingTtsAvailable: false,
          isCloudflareProxy: false
        };
      }
      const data = (await resp.json()) as {
        serverKeyConfigured?: boolean;
        cloudTtsAvailable?: boolean;
        streamingTtsAvailable?: boolean;
        proxy?: string;
      };
      return {
        ok: true,
        serverKeyConfigured: Boolean(data.serverKeyConfigured),
        cloudTtsAvailable: Boolean(data.cloudTtsAvailable),
        streamingTtsAvailable: Boolean(data.streamingTtsAvailable),
        isCloudflareProxy: data.proxy === 'cloudflare-workers' || Boolean(baseUrl)
      };
    } catch {
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      return {
        ok: false,
        serverKeyConfigured: false,
        cloudTtsAvailable: false,
        streamingTtsAvailable: false,
        isCloudflareProxy: false
      };
    }
  }
  return {
    ok: false,
    serverKeyConfigured: false,
    cloudTtsAvailable: false,
    streamingTtsAvailable: false,
    isCloudflareProxy: false
  };
}

/**
 * Checks whether a local/same-origin backend or Cloudflare Worker proxy is available.
 * On static GitHub Pages this goes straight to the free Cloudflare Worker proxy with automatic retries.
 */
export async function detectServerConfig(proxyUrl = DEFAULT_PROXY_URL): Promise<ServerConfig> {
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  const isStaticGitHubPages = host.endsWith('.github.io');

  // 1. Same-origin backend (local npm start / Vercel) — skip on github.io where /api/config is always 404
  if (!isStaticGitHubPages) {
    const local = await probeConfigUrl('', 0);
    if (local.ok) {
      return {
        backendAvailable: true,
        serverKeyConfigured: local.serverKeyConfigured,
        cloudTtsAvailable: local.cloudTtsAvailable,
        streamingTtsAvailable: local.streamingTtsAvailable,
        apiBaseUrl: '',
        isCloudflareProxy: false
      };
    }
  }

  // 2. Cloudflare Worker proxy (free tier for GitHub Pages) with retry for mobile wake-up
  const normalized = normalizeProxyUrl(proxyUrl);
  if (normalized) {
    const remote = await probeConfigUrl(normalized, 2);
    if (remote.ok) {
      return {
        backendAvailable: true,
        serverKeyConfigured: remote.serverKeyConfigured,
        cloudTtsAvailable: remote.cloudTtsAvailable,
        streamingTtsAvailable: remote.streamingTtsAvailable,
        apiBaseUrl: normalized,
        isCloudflareProxy: true
      };
    }
  }

  return {
    backendAvailable: false,
    serverKeyConfigured: false,
    cloudTtsAvailable: false,
    streamingTtsAvailable: false,
    apiBaseUrl: '',
    isCloudflareProxy: false
  };
}

function apiEndpoint(serverConfig: ServerConfig, path: string): string {
  return serverConfig.apiBaseUrl ? `${serverConfig.apiBaseUrl}${path}` : `.${path}`;
}

async function callGeminiDirectOnce(
  imageBase64: string,
  mode: LanguageMode,
  model: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; status: number; text?: string; errorMessage?: string }> {
  const url = `${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: buildOcrPrompt(mode) },
            { inline_data: { mime_type: 'image/jpeg', data: imageBase64 } }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 160
      }
    }),
    signal
  });

  if (!resp.ok) {
    let errorMessage = '';
    try {
      const errJson = (await resp.json()) as { error?: { message?: string } };
      errorMessage = errJson?.error?.message || '';
    } catch {
      // ignore parse errors
    }
    return { ok: false, status: resp.status, errorMessage };
  }

  const data = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return { ok: true, status: 200, text: cleanGeminiOutput(rawText) };
}

export async function runOcrRequest(params: {
  imageBase64: string;
  mode: LanguageMode;
  model: GeminiModelId;
  customApiKey: string;
  serverConfig: ServerConfig;
  signal?: AbortSignal;
}): Promise<OcrResult> {
  const { imageBase64, mode, model, customApiKey, serverConfig, signal } = params;
  const t0 = performance.now();

  // Route 1: Cloudflare Worker proxy or local/serverless POST /api/ocr
  if (serverConfig.backendAvailable) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (!serverConfig.serverKeyConfigured && customApiKey.trim()) {
      headers['x-gemini-api-key'] = customApiKey.trim();
    }

    let resp: Response;
    try {
      resp = await fetch(apiEndpoint(serverConfig, '/api/ocr'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ imageBase64, mimeType: 'image/jpeg', mode, model }),
        signal
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError('Нет связи с прокси-сервером /api/ocr.', 0, 'NETWORK');
    }

    const payload = (await resp.json().catch(() => ({}))) as {
      text?: string;
      empty?: boolean;
      model?: string;
      fallbackFrom?: string;
      error?: string;
      code?: string;
    };

    if (!resp.ok) {
      if (payload.code === 'NO_KEY') {
        throw new ApiError(
          payload.error || 'Укажите Gemini API Key в Настройках или секретах Cloudflare.',
          resp.status,
          'NO_KEY'
        );
      }
      throw formatGeminiHttpError(resp.status, payload.error || '');
    }

    const text = cleanGeminiOutput(payload.text || '');
    return {
      text,
      empty: !text,
      model: payload.model || model,
      fallbackFrom: payload.fallbackFrom,
      latencyMs: Math.max(10, Math.round(performance.now() - t0))
    };
  }

  // Route 2: Direct Gemini API fallback when no proxy/backend is reachable
  const key = customApiKey.trim();
  if (!key) {
    throw new ApiError(
      'Вставьте свой Gemini API Key в Настройках (хранится только локально на iPhone).',
      401,
      'NO_KEY'
    );
  }

  try {
    const first = await callGeminiDirectOnce(imageBase64, mode, model, key, signal);
    if (first.ok) {
      const text = first.text || '';
      return {
        text,
        empty: !text,
        model,
        latencyMs: Math.max(10, Math.round(performance.now() - t0))
      };
    }

    const fallbackModel = MODEL_FALLBACKS[model];
    if (
      first.status === 404 &&
      fallbackModel &&
      /no longer available|not found/i.test(first.errorMessage || '')
    ) {
      const second = await callGeminiDirectOnce(imageBase64, mode, fallbackModel, key, signal);
      if (second.ok) {
        const text = second.text || '';
        return {
          text,
          empty: !text,
          model: fallbackModel,
          fallbackFrom: model,
          latencyMs: Math.max(10, Math.round(performance.now() - t0))
        };
      }
      throw formatGeminiHttpError(second.status, second.errorMessage || '');
    }

    throw formatGeminiHttpError(first.status, first.errorMessage || '');
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('Ошибка сети при обращении к Gemini API.', 0, 'NETWORK');
  }
}

/**
 * Applies a subtle 8ms fade-in/fade-out on PCM16 and wraps in a 44-byte WAV header for click-free iOS Safari playback.
 */
function pcm16ToWavBlob(pcmBytes: Uint8Array, sampleRate = 24000, channels = 1): Blob {
  const faded = new Uint8Array(pcmBytes);
  const sampleCount = Math.floor(faded.byteLength / 2);
  const fadeSamples = Math.min(Math.floor(sampleRate * 0.008), Math.floor(sampleCount / 4));
  if (fadeSamples > 0) {
    const pcmView = new DataView(faded.buffer, faded.byteOffset, faded.byteLength);
    for (let i = 0; i < fadeSamples; i++) {
      const gain = i / fadeSamples;
      pcmView.setInt16(i * 2, Math.round(pcmView.getInt16(i * 2, true) * gain), true);
      const endIdx = sampleCount - 1 - i;
      pcmView.setInt16(endIdx * 2, Math.round(pcmView.getInt16(endIdx * 2, true) * gain), true);
    }
  }

  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  const dataLen = faded.byteLength;
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataLen, true);

  const out = new Uint8Array(44 + dataLen);
  out.set(new Uint8Array(header), 0);
  out.set(faded, 44);
  return new Blob([out], { type: 'audio/wav' });
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Opens a low-latency streaming raw PCM16 (24kHz mono) TTS response from /api/tts-stream.
 */
export async function openNeuralTtsStream(params: {
  text: string;
  voice: string;
  style?: VoiceStyleId;
  customApiKey: string;
  serverConfig: ServerConfig;
  signal?: AbortSignal;
}): Promise<{ reader: ReadableStreamDefaultReader<Uint8Array>; sampleRate: number }> {
  const { text, voice, style = 'dub', customApiKey, serverConfig, signal } = params;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!serverConfig.serverKeyConfigured && customApiKey.trim()) {
    headers['x-gemini-api-key'] = customApiKey.trim();
  }

  const resp = await fetch(apiEndpoint(serverConfig, '/api/tts-stream'), {
    method: 'POST',
    headers,
    body: JSON.stringify({ text, voice, style }),
    signal
  });

  if (!resp.ok) {
    const payload = (await resp.json().catch(() => ({}))) as { code?: string; error?: string };
    if (payload.code === 'NO_KEY') {
      throw new ApiError(payload.error || 'Для нейроголоса нужен Gemini API Key.', 401, 'NO_KEY');
    }
    throw formatGeminiHttpError(resp.status, payload.error || 'Ошибка потокового нейроголоса');
  }

  if (!resp.body) {
    throw new ApiError('Потоковое аудио не поддерживается браузером', 0, 'OTHER');
  }

  const rateHeader = parseInt(resp.headers.get('X-Sample-Rate') || '24000', 10);
  const sampleRate = Number.isFinite(rateHeader) && rateHeader >= 8000 ? rateHeader : 24000;
  return { reader: resp.body.getReader(), sampleRate };
}

export interface NeuralTtsAudioResult {
  buffer: ArrayBuffer;
  rateApplied: boolean;
  provider: string;
}

/**
 * Fetches neural voice audio from Cloudflare Worker /api/tts (Google Cloud Chirp 3 HD MP3, ~0.8s, 1000 RPM)
 * or falls back directly to Gemini TTS WAV.
 */
export async function fetchNeuralTtsAudio(params: {
  text: string;
  voice: string;
  provider?: CloudTtsProvider;
  style?: VoiceStyleId;
  rate?: number;
  customApiKey: string;
  serverConfig: ServerConfig;
  signal?: AbortSignal;
}): Promise<NeuralTtsAudioResult> {
  const { text, voice, provider = 'chirp3', style = 'dub', rate = 1.0, customApiKey, serverConfig, signal } = params;

  if (serverConfig.backendAvailable) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (!serverConfig.serverKeyConfigured && customApiKey.trim()) {
      headers['x-gemini-api-key'] = customApiKey.trim();
    }

    const resp = await fetch(apiEndpoint(serverConfig, '/api/tts'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ text, voice, provider, style, rate }),
      signal
    });
    if (!resp.ok) {
      const payload = (await resp.json().catch(() => ({}))) as { code?: string; error?: string };
      if (payload.code === 'NO_KEY') {
        throw new ApiError(payload.error || 'Для нейроголоса нужен Gemini API Key.', 401, 'NO_KEY');
      }
      throw formatGeminiHttpError(resp.status, payload.error || 'Ошибка нейроголоса');
    }
    const rateApplied = resp.headers.get('X-TTS-Rate-Applied') === '1';
    const resolvedProvider = resp.headers.get('X-TTS-Provider') || 'gemini-tts';
    return { buffer: await resp.arrayBuffer(), rateApplied, provider: resolvedProvider };
  }

  const blob = await fetchNeuralTtsWav({ text, voice, style, customApiKey, serverConfig, signal });
  return { buffer: await blob.arrayBuffer(), rateApplied: false, provider: 'gemini-tts-direct' };
}

/**
 * Fetches expressive Russian neural voice WAV audio from Cloudflare Worker /api/tts or directly from Gemini TTS.
 */
export async function fetchNeuralTtsWav(params: {
  text: string;
  voice: string;
  style?: VoiceStyleId;
  customApiKey: string;
  serverConfig: ServerConfig;
  signal?: AbortSignal;
}): Promise<Blob> {
  const { text, voice, style = 'dub', customApiKey, serverConfig, signal } = params;

  if (serverConfig.backendAvailable) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (!serverConfig.serverKeyConfigured && customApiKey.trim()) {
      headers['x-gemini-api-key'] = customApiKey.trim();
    }

    const resp = await fetch(apiEndpoint(serverConfig, '/api/tts'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ text, voice, style }),
      signal
    });
    if (!resp.ok) {
      const payload = (await resp.json().catch(() => ({}))) as { code?: string; error?: string };
      if (payload.code === 'NO_KEY') {
        throw new ApiError(payload.error || 'Для нейроголоса нужен Gemini API Key.', 401, 'NO_KEY');
      }
      throw formatGeminiHttpError(resp.status, payload.error || 'Ошибка нейроголоса');
    }
    return resp.blob();
  }

  const key = customApiKey.trim();
  if (!key) {
    throw new ApiError('Для нейроголоса нужен Gemini API Key.', 401, 'NO_KEY');
  }

  const ttsModels = [
    'gemini-3.8-flash-lite-tts',
    'gemini-3.8-flash-tts',
    'gemini-3.1-flash-tts-preview',
    'gemini-2.5-flash-preview-tts'
  ];
  const stylePrompt = VOICE_STYLE_PROMPTS[style] || VOICE_STYLE_PROMPTS.dub;
  let lastStatus = 500;

  for (const ttsModel of ttsModels) {
    const supportsMetadata = ttsModel.startsWith('gemini-3.8-');
    const attempts = supportsMetadata ? [true, false] : [false];

    for (const useMeta of attempts) {
      const part = useMeta ? { text, speechMetadata: { style: stylePrompt } } : { text };
      const resp = await fetch(`${GEMINI_BASE}/${encodeURIComponent(ttsModel)}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [part] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: voice || 'Algieba'
                }
              }
            }
          }
        }),
        signal
      });

      lastStatus = resp.status;
      if (!resp.ok) {
        if (resp.status === 400 && useMeta) continue;
        break;
      }

      const json = (await resp.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
          };
        }>;
      };

      const inline = json?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!inline?.data) break;

      const bytes = base64ToUint8Array(inline.data);
      const mime = (inline.mimeType || '').toLowerCase();
      if (mime.includes('wav')) {
        return new Blob([bytes.buffer as ArrayBuffer], { type: 'audio/wav' });
      }
      if (mime.includes('l16') || mime.includes('pcm')) {
        const rateMatch = /rate=(\d+)/i.exec(mime);
        const rate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
        return pcm16ToWavBlob(bytes, rate, 1);
      }
      return new Blob([bytes.buffer as ArrayBuffer], { type: mime || 'audio/wav' });
    }

    if (lastStatus === 401 || lastStatus === 403) break;
  }

  throw formatGeminiHttpError(lastStatus, 'Не удалось синтезировать нейроголос');
}
