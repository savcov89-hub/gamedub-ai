export type LanguageMode = 'en_ru' | 'ru_only';

export type GeminiModelId =
  | 'gemini-2.5-flash-lite'
  | 'gemini-2.5-flash'
  | 'gemini-3.1-flash-lite'
  | 'gemini-3.5-flash-lite';

export interface ServerConfig {
  backendAvailable: boolean;
  serverKeyConfigured: boolean;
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
  'gemini-2.5-flash': 'gemini-3.5-flash-lite'
};

export function buildOcrPrompt(mode: LanguageMode): string {
  if (mode === 'en_ru') {
    return (
      'You are reading a cropped photo of a TV screen showing console video game subtitles. ' +
      'Read ONLY the English dialogue subtitle text and translate it into natural, lively spoken Russian ' +
      '(preserve slang, tone, and emotion). ' +
      'Return ONLY the Russian translation text with no quotes, no speaker tags unless spoken, no markdown, and no explanations. ' +
      'Ignore HUD labels, button icons, or background UI. ' +
      'If there is no dialogue subtitle text visible in the image, return literally the single word: EMPTY'
    );
  }
  return (
    'You are reading a cropped photo of a TV screen showing Russian console video game subtitles. ' +
    'Transcribe ONLY the Russian dialogue subtitle text cleanly without translating. ' +
    'Return ONLY the Russian text with no quotes, no markdown, and no explanations. ' +
    'Ignore HUD labels, button icons, or background UI. ' +
    'If there is no Russian dialogue subtitle text visible in the image, return literally the single word: EMPTY'
  );
}

export function formatGeminiHttpError(status: number, rawDetail = ''): ApiError {
  const cleanDetail = rawDetail.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (status === 429) {
    return new ApiError(
      'Лимит запросов Gemini исчерпан (429). Увеличьте интервал OCR или подождите минуту.',
      429,
      'QUOTA'
    );
  }
  if (status === 401 || status === 403) {
    return new ApiError(
      'Неверный или заблокированный Gemini API Key (401/403). Проверьте ключ в Настройках.',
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

/**
 * Checks whether a local/serverless /api/config backend is available.
 * On static GitHub Pages this gracefully resolves to { backendAvailable: false }.
 */
export async function detectServerConfig(): Promise<ServerConfig> {
  try {
    const resp = await fetch('./api/config', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    });
    if (!resp.ok) return { backendAvailable: false, serverKeyConfigured: false };
    const ct = resp.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      return { backendAvailable: false, serverKeyConfigured: false };
    }
    const data = (await resp.json()) as { serverKeyConfigured?: boolean };
    return {
      backendAvailable: true,
      serverKeyConfigured: Boolean(data.serverKeyConfigured)
    };
  } catch {
    return { backendAvailable: false, serverKeyConfigured: false };
  }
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

  // Route 1: Server endpoint POST /api/ocr (when hosted on Node/Vercel/etc.)
  if (serverConfig.backendAvailable) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (customApiKey.trim()) {
      headers['x-gemini-api-key'] = customApiKey.trim();
    }

    let resp: Response;
    try {
      resp = await fetch('./api/ocr', {
        method: 'POST',
        headers,
        body: JSON.stringify({ imageBase64, mimeType: 'image/jpeg', mode, model }),
        signal
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError('Нет связи с сервером /api/ocr.', 0, 'NETWORK');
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
          payload.error || 'Укажите Gemini API Key в Настройках.',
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

  // Route 2: Direct Gemini API call from browser (GitHub Pages static HTTPS)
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

    // Auto-fallback if Google retired gemini-2.5-* for new AQ. keys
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
 * Wraps raw 16-bit signed PCM (24kHz mono) in a standard 44-byte WAV header for iOS Safari playback.
 */
function pcm16ToWavBlob(pcmBytes: Uint8Array, sampleRate = 24000, channels = 1): Blob {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  const dataLen = pcmBytes.byteLength;
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataLen, true);

  const out = new Uint8Array(44 + dataLen);
  out.set(new Uint8Array(header), 0);
  out.set(pcmBytes, 44);
  return new Blob([out], { type: 'audio/wav' });
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Fetches expressive Russian neural voice WAV audio from /api/tts or directly from Gemini TTS.
 */
export async function fetchNeuralTtsWav(params: {
  text: string;
  voice: string;
  customApiKey: string;
  serverConfig: ServerConfig;
  signal?: AbortSignal;
}): Promise<Blob> {
  const { text, voice, customApiKey, serverConfig, signal } = params;

  if (serverConfig.backendAvailable) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (customApiKey.trim()) headers['x-gemini-api-key'] = customApiKey.trim();

    const resp = await fetch('./api/tts', {
      method: 'POST',
      headers,
      body: JSON.stringify({ text, voice }),
      signal
    });
    if (!resp.ok) {
      throw new ApiError(`Ошибка нейроголоса (${resp.status})`, resp.status, 'OTHER');
    }
    return resp.blob();
  }

  const key = customApiKey.trim();
  if (!key) {
    throw new ApiError('Для нейроголоса нужен Gemini API Key.', 401, 'NO_KEY');
  }

  const ttsModels = ['gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview'];
  let lastStatus = 500;

  for (const ttsModel of ttsModels) {
    const resp = await fetch(`${GEMINI_BASE}/${encodeURIComponent(ttsModel)}:generateContent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': key
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text }]
          }
        ],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voice || 'Kore'
              }
            }
          }
        }
      }),
      signal
    });

    lastStatus = resp.status;
    if (!resp.ok) continue;

    const json = (await resp.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
        };
      }>;
    };

    const inline = json?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    if (!inline?.data) continue;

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

  throw formatGeminiHttpError(lastStatus, 'Не удалось синтезировать нейроголос');
}
