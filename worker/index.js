const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const ALLOWED_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite'
];

const MODEL_FALLBACKS = {
  'gemini-2.5-flash-lite': 'gemini-3.1-flash-lite',
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-3.5-flash-lite': 'gemini-3.1-flash-lite'
};

const ALLOWED_VOICES = [
  'Algieba',
  'Sulafat',
  'Achird',
  'Despina',
  'Umbriel',
  'Aoede',
  'Vindemiatrix',
  'Orus',
  'Puck',
  'Fenrir',
  'Kore',
  'Charon',
  'Leda',
  'Zephyr'
];

const VOICE_STYLE_PROMPTS = {
  dub: 'warm, natural Russian video game dubbing voice, expressive and conversational, clear diction, smooth natural rhythm',
  warm: 'warm, soft, gentle, pleasant conversational Russian voice, friendly and soothing',
  action: 'energetic, lively, emotional Russian video game action dialogue, clear and expressive',
  calm: 'calm, smooth, velvety Russian narrator voice, relaxed and pleasant'
};

const TTS_MODELS = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-preview-tts'
];

const CHIRP3_VOICES = new Set([
  'Aoede',
  'Charon',
  'Fenrir',
  'Kore',
  'Leda',
  'Orus',
  'Puck',
  'Zephyr'
]);

const CHIRP3_VOICE_ALIASES = {
  Algieba: 'Charon',
  Umbriel: 'Charon',
  Achird: 'Orus',
  Sulafat: 'Aoede',
  Vindemiatrix: 'Aoede',
  Despina: 'Leda'
};

const WAVENET_VOICES = new Set([
  'ru-RU-Wavenet-A',
  'ru-RU-Wavenet-B',
  'ru-RU-Wavenet-C',
  'ru-RU-Wavenet-D',
  'ru-RU-Wavenet-E'
]);

function resolveWavenetVoice(voice) {
  const clean = typeof voice === 'string' ? voice.trim() : '';
  if (WAVENET_VOICES.has(clean)) return clean;
  if (/^[A-E]$/i.test(clean)) return `ru-RU-Wavenet-${clean.toUpperCase()}`;
  return 'ru-RU-Wavenet-D';
}

function resolveChirp3Voice(voice) {
  const clean = typeof voice === 'string' ? voice.trim() : '';
  if (CHIRP3_VOICES.has(clean)) return clean;
  if (CHIRP3_VOICE_ALIASES[clean]) return CHIRP3_VOICE_ALIASES[clean];
  return 'Charon';
}

async function performCloudTts({ text, fullVoiceName, provider, rate = 1.0, apiKey }) {
  const numericRate = Number(rate);
  const speakingRate = Number.isFinite(numericRate) ? Math.min(1.6, Math.max(0.75, numericRate)) : 1.0;

  const resp = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      input: { text },
      voice: {
        languageCode: 'ru-RU',
        name: fullVoiceName
      },
      audioConfig: {
        audioEncoding: 'MP3',
        speakingRate
      }
    })
  });

  if (!resp.ok) {
    let errMsg = 'Cloud TTS error';
    try {
      const j = await resp.json();
      errMsg = j?.error?.message || errMsg;
    } catch {
      // ignore
    }
    return { ok: false, status: resp.status, error: errMsg };
  }

  const json = await resp.json();
  if (!json?.audioContent) {
    return { ok: false, status: 502, error: 'Empty Cloud TTS audio' };
  }

  return {
    ok: true,
    status: 200,
    bytes: base64ToUint8Array(json.audioContent),
    contentType: 'audio/mpeg',
    model: fullVoiceName,
    provider,
    rateApplied: true
  };
}

async function performCloudChirpTts({ text, voice = 'Charon', rate = 1.0, apiKey }) {
  const chirpName = resolveChirp3Voice(voice);
  return performCloudTts({
    text,
    fullVoiceName: `ru-RU-Chirp3-HD-${chirpName}`,
    provider: 'cloud-chirp3-hd',
    rate,
    apiKey
  });
}

async function performCloudWavenetTts({ text, voice = 'ru-RU-Wavenet-D', rate = 1.0, apiKey }) {
  const fullVoiceName = resolveWavenetVoice(voice);
  return performCloudTts({
    text,
    fullVoiceName,
    provider: 'cloud-wavenet',
    rate,
    apiKey
  });
}

const STATIC_ALLOWED_ORIGINS = new Set([
  'https://savcov89-hub.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:8787',
  'http://127.0.0.1:8787'
]);

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (STATIC_ALLOWED_ORIGINS.has(origin)) return true;
  return /^https:\/\/[a-z0-9-]+\.savcov89\.workers\.dev$/i.test(origin);
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-gemini-api-key',
    'Access-Control-Expose-Headers': 'X-Audio-Format, X-Sample-Rate, X-TTS-Model, X-TTS-Provider, X-TTS-Rate-Applied',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
  if (isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

const RATE_LIMIT_PER_MIN = 150;
const GLOBAL_RATE_LIMIT_PER_MIN = 200;

function jsonResponse(request, status, data, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(request),
      ...extraHeaders
    }
  });
}

async function checkAccessAndRateLimit(request, env, routeName) {
  const usingServerKey = Boolean((env.GEMINI_API_KEY || '').trim());
  const origin = request.headers.get('Origin') || '';

  // Protect the server-side GEMINI_API_KEY so only the GameDub AI web app can call it
  if (usingServerKey && !isAllowedOrigin(origin)) {
    console.warn(JSON.stringify({ event: 'origin_blocked', route: routeName, origin: origin || '(none)' }));
    return jsonResponse(request, 403, {
      code: 'FORBIDDEN_ORIGIN',
      error: 'Доступ к серверному ключу разрешён только из приложения GameDub AI.'
    });
  }

  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';

  if (env.API_RATE_LIMITER && typeof env.API_RATE_LIMITER.limit === 'function') {
    const perIp = await env.API_RATE_LIMITER.limit({ key: `ip:${clientIp}` });
    if (!perIp.success) {
      console.warn(JSON.stringify({ event: 'rate_limited_ip', route: routeName }));
      return jsonResponse(
        request,
        429,
        {
          code: 'RATE_LIMIT',
          error: `Слишком частые запросы (лимит ${RATE_LIMIT_PER_MIN}/мин). Подождите минуту или увеличьте интервал OCR.`
        },
        { 'Retry-After': '60' }
      );
    }
  }

  if (env.GLOBAL_RATE_LIMITER && typeof env.GLOBAL_RATE_LIMITER.limit === 'function') {
    const globalCheck = await env.GLOBAL_RATE_LIMITER.limit({ key: 'global:gamedub-ai' });
    if (!globalCheck.success) {
      console.warn(JSON.stringify({ event: 'rate_limited_global', route: routeName }));
      return jsonResponse(
        request,
        429,
        {
          code: 'RATE_LIMIT',
          error: 'Превышен общий лимит прокси в минуту. Попробуйте через несколько секунд.'
        },
        { 'Retry-After': '60' }
      );
    }
  }

  return null;
}

function resolveApiKey(request, env) {
  // Always prefer the paid server secret when configured so a stale free-tier key
  // left in browser localStorage cannot silently override the server's high-quota key.
  const serverKey = (env.GEMINI_API_KEY || '').trim();
  if (serverKey) return serverKey;
  return (request.headers.get('x-gemini-api-key') || '').trim();
}

function buildOcrPrompt(mode) {
  if (mode === 'ru_only') {
    return 'Read all visible Russian subtitles/text in this image cleanly. Ignore button icons. Output ONLY the Russian text, or EMPTY if none.';
  }
  return 'Read all visible subtitles/text in this image. Translate English/foreign text into natural lively spoken Russian; keep Russian as Russian. Ignore button icons. Output ONLY the Russian text, or EMPTY if none.';
}

function cleanGeminiText(raw) {
  const trimmed = String(raw || '')
    .replace(/^```[\s\S]*?\n|```$/g, '')
    .replace(/^[«"']+|[»"']+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!trimmed || /^empty\.?$/i.test(trimmed)) return '';
  return trimmed;
}

async function callVisionOnce({ imageBase64, mimeType, mode, model, apiKey, disableThinking = true }) {
  const url = `${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`;
  const generationConfig = {
    temperature: 0.1,
    maxOutputTokens: 120
  };
  if (disableThinking) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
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
            { inline_data: { mime_type: mimeType || 'image/jpeg', data: imageBase64 } }
          ]
        }
      ],
      generationConfig
    })
  });

  if (!resp.ok) {
    let message = '';
    try {
      const errJson = await resp.json();
      message = errJson?.error?.message || '';
    } catch {
      // ignore
    }
    return { ok: false, status: resp.status, error: message };
  }

  const data = await resp.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return { ok: true, status: 200, text: cleanGeminiText(raw) };
}

async function performGeminiOcr({ imageBase64, mimeType = 'image/jpeg', mode = 'en_ru', model = 'gemini-3.1-flash-lite', apiKey }) {
  const safeModel = ALLOWED_MODELS.includes(model) ? model : 'gemini-3.1-flash-lite';
  const supportsBudgetZero = safeModel.startsWith('gemini-2.5-') || safeModel.startsWith('gemini-3.1-');
  let first = await callVisionOnce({ imageBase64, mimeType, mode, model: safeModel, apiKey, disableThinking: supportsBudgetZero });

  if (!first.ok && first.status === 400 && supportsBudgetZero) {
    first = await callVisionOnce({ imageBase64, mimeType, mode, model: safeModel, apiKey, disableThinking: false });
  }

  if (first.ok) {
    return {
      ok: true,
      status: 200,
      text: first.text,
      empty: !first.text,
      model: safeModel
    };
  }

  const fallback = MODEL_FALLBACKS[safeModel];
  if (fallback && (first.status === 404 || first.status === 429 || first.status >= 500)) {
    const fbBudgetZero = fallback.startsWith('gemini-2.5-') || fallback.startsWith('gemini-3.1-');
    let second = await callVisionOnce({ imageBase64, mimeType, mode, model: fallback, apiKey, disableThinking: fbBudgetZero });
    if (!second.ok && second.status === 400 && fbBudgetZero) {
      second = await callVisionOnce({ imageBase64, mimeType, mode, model: fallback, apiKey, disableThinking: false });
    }
    if (second.ok) {
      return {
        ok: true,
        status: 200,
        text: second.text,
        empty: !second.text,
        model: fallback,
        fallbackFrom: safeModel
      };
    }
    return { ok: false, status: second.status, error: second.error };
  }

  return { ok: false, status: first.status, error: first.error };
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/**
 * Applies a subtle 8ms fade-in/fade-out on 16-bit PCM to eliminate playback clicks on iOS Safari,
 * then wraps in a standard 44-byte WAV header.
 */
function wrapPcm16AsWav(pcmBytes, sampleRate = 24000, channels = 1) {
  const faded = new Uint8Array(pcmBytes);
  const sampleCount = Math.floor(faded.byteLength / 2);
  const fadeSamples = Math.min(Math.floor(sampleRate * 0.008), Math.floor(sampleCount / 4));
  if (fadeSamples > 0) {
    const viewPcm = new DataView(faded.buffer, faded.byteOffset, faded.byteLength);
    for (let i = 0; i < fadeSamples; i++) {
      const gain = i / fadeSamples;
      const startSample = viewPcm.getInt16(i * 2, true);
      viewPcm.setInt16(i * 2, Math.round(startSample * gain), true);

      const endIdx = sampleCount - 1 - i;
      const endSample = viewPcm.getInt16(endIdx * 2, true);
      viewPcm.setInt16(endIdx * 2, Math.round(endSample * gain), true);
    }
  }

  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (offset, str) => {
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
  return out;
}

async function callTtsOnce({ model, text, voice, stylePrompt, useMetadata, apiKey }) {
  const url = `${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`;
  const part = useMetadata && stylePrompt
    ? { text, speechMetadata: { style: stylePrompt } }
    : { text };

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [part] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voice }
          }
        }
      }
    })
  });

  if (!resp.ok) {
    let errMsg = 'TTS unavailable';
    try {
      const j = await resp.json();
      errMsg = j?.error?.message || errMsg;
    } catch {
      // ignore
    }
    return { ok: false, status: resp.status, error: errMsg };
  }

  const json = await resp.json();
  const inline = json?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inline?.data) {
    return { ok: false, status: 502, error: 'Empty audio response' };
  }

  const rawBytes = base64ToUint8Array(inline.data);
  const mime = (inline.mimeType || '').toLowerCase();
  if (mime.includes('wav')) {
    return { ok: true, status: 200, bytes: rawBytes, contentType: 'audio/wav', model };
  }
  if (mime.includes('l16') || mime.includes('pcm')) {
    const m = /rate=(\d+)/i.exec(mime);
    const rate = m ? parseInt(m[1], 10) : 24000;
    return { ok: true, status: 200, bytes: wrapPcm16AsWav(rawBytes, rate, 1), contentType: 'audio/wav', model };
  }
  return { ok: true, status: 200, bytes: rawBytes, contentType: mime || 'audio/wav', model };
}

async function performGeminiTts({ text, voice = 'Algieba', style = 'dub', apiKey }) {
  const safeVoice = ALLOWED_VOICES.includes(voice) ? voice : 'Algieba';
  const stylePrompt = VOICE_STYLE_PROMPTS[style] || VOICE_STYLE_PROMPTS.dub;
  let lastStatus = 500;
  let lastError = 'TTS unavailable';

  for (const model of TTS_MODELS) {
    const supportsMetadata = model.startsWith('gemini-3.8-');
    let res = await callTtsOnce({
      model,
      text,
      voice: safeVoice,
      stylePrompt,
      useMetadata: supportsMetadata,
      apiKey
    });

    // If a model rejects speechMetadata (HTTP 400), retry cleanly with plain text
    if (!res.ok && res.status === 400 && supportsMetadata) {
      res = await callTtsOnce({
        model,
        text,
        voice: safeVoice,
        stylePrompt: '',
        useMetadata: false,
        apiKey
      });
    }

    if (res.ok) return res;
    lastStatus = res.status;
    lastError = res.error || lastError;

    // Only stop early on auth errors; on 429/5xx/404 fall through to the next TTS model's separate quota bucket
    if (res.status === 401 || res.status === 403) {
      break;
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
}

async function openGeminiTtsStream({ text, voice = 'Algieba', style = 'dub', apiKey }) {
  const safeVoice = ALLOWED_VOICES.includes(voice) ? voice : 'Algieba';
  const stylePrompt = VOICE_STYLE_PROMPTS[style] || VOICE_STYLE_PROMPTS.dub;
  let lastStatus = 500;
  let lastError = 'TTS stream unavailable';

  for (const model of TTS_MODELS) {
    const supportsMetadata = model.startsWith('gemini-3.8-');
    const attempts = supportsMetadata ? [true, false] : [false];

    for (const useMeta of attempts) {
      const url = `${GEMINI_BASE}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
      const part = useMeta && stylePrompt
        ? { text, speechMetadata: { style: stylePrompt } }
        : { text };

      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [part] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: safeVoice }
              }
            }
          }
        })
      });

      if (!resp.ok || !resp.body) {
        lastStatus = resp.status || 502;
        try {
          const j = await resp.json();
          lastError = j?.error?.message || lastError;
        } catch {
          // ignore
        }
        if (resp.status === 400 && useMeta) continue;
        break;
      }

      const upstreamReader = resp.body.getReader();
      let firstChunkSeen = false;

      const pcmStream = new ReadableStream({
        async start(controller) {
          const decoder = new TextDecoder('utf-8');
          let lineBuf = '';
          try {
            while (true) {
              const { value, done } = await upstreamReader.read();
              if (done) break;
              lineBuf += decoder.decode(value, { stream: true });

              let nlIdx;
              while ((nlIdx = lineBuf.indexOf('\n')) !== -1) {
                const line = lineBuf.slice(0, nlIdx).trim();
                lineBuf = lineBuf.slice(nlIdx + 1);
                if (!line.startsWith('data:')) continue;
                const jsonStr = line.slice(5).trim();
                if (!jsonStr || jsonStr === '[DONE]') continue;

                try {
                  const parsed = JSON.parse(jsonStr);
                  const parts = parsed?.candidates?.[0]?.content?.parts || [];
                  for (const p of parts) {
                    const b64 = p?.inlineData?.data;
                    if (!b64) continue;
                    let bytes = base64ToUint8Array(b64);
                    // Strip RIFF/WAV header if upstream ever sends container header on first chunk
                    if (
                      !firstChunkSeen &&
                      bytes.length > 44 &&
                      bytes[0] === 0x52 &&
                      bytes[1] === 0x49 &&
                      bytes[2] === 0x46 &&
                      bytes[3] === 0x46
                    ) {
                      bytes = bytes.subarray(44);
                    }
                    firstChunkSeen = true;
                    if (bytes.byteLength > 0) {
                      controller.enqueue(bytes);
                    }
                  }
                } catch {
                  // ignore partial or non-JSON SSE comments
                }
              }
            }
            controller.close();
          } catch (err) {
            controller.error(err);
          } finally {
            try {
              upstreamReader.releaseLock();
            } catch {
              // ignore
            }
          }
        },
        cancel() {
          try {
            void upstreamReader.cancel();
          } catch {
            // ignore
          }
        }
      });

      return { ok: true, status: 200, stream: pcmStream, model, sampleRate: 24000 };
    }

    if (lastStatus === 401 || lastStatus === 403) break;
  }

  return { ok: false, status: lastStatus, error: lastError };
}

async function readJsonLimited(request, maxBytes) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    throw new Error('PAYLOAD_TOO_LARGE');
  }
  const raw = await request.text();
  if (raw.length > maxBytes) {
    throw new Error('PAYLOAD_TOO_LARGE');
  }
  return raw ? JSON.parse(raw) : {};
}

export default {
  async fetch(request, env) {
    const t0 = Date.now();
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const serverKeyConfigured = Boolean((env.GEMINI_API_KEY || '').trim());
    const cloudTtsAvailable = Boolean((env.GOOGLE_TTS_API_KEY || '').trim());

    if (url.pathname === '/' && request.method === 'GET') {
      return jsonResponse(request, 200, {
        service: 'gamedub-ai-api',
        status: 'ok',
        serverKeyConfigured,
        cloudTtsAvailable,
        appUrl: 'https://savcov89-hub.github.io/gamedub-ai/'
      });
    }

    if (url.pathname === '/api/config' && request.method === 'GET') {
      return jsonResponse(request, 200, {
        serverKeyConfigured,
        models: ALLOWED_MODELS,
        defaultModel: 'gemini-3.1-flash-lite',
        neuralTtsAvailable: true,
        cloudTtsAvailable,
        streamingTtsAvailable: true,
        defaultVoice: 'Charon',
        proxy: 'cloudflare-workers',
        rateLimit: {
          perMinute: RATE_LIMIT_PER_MIN,
          globalPerMinute: GLOBAL_RATE_LIMIT_PER_MIN
        }
      });
    }

    if (url.pathname === '/api/ocr' && request.method === 'POST') {
      const blocked = await checkAccessAndRateLimit(request, env, 'ocr');
      if (blocked) return blocked;

      const apiKey = resolveApiKey(request, env);
      if (!apiKey) {
        return jsonResponse(request, 401, {
          code: 'NO_KEY',
          error: 'GEMINI_API_KEY не настроен на сервере. Добавьте его в секреты Cloudflare Worker или укажите свой ключ в Настройках.'
        });
      }

      try {
        const body = await readJsonLimited(request, 1_500_000);
        if (!body.imageBase64 || typeof body.imageBase64 !== 'string') {
          return jsonResponse(request, 400, { error: 'Отсутствует imageBase64' });
        }

        const result = await performGeminiOcr({
          imageBase64: body.imageBase64,
          mimeType: typeof body.mimeType === 'string' ? body.mimeType : 'image/jpeg',
          mode: body.mode === 'ru_only' ? 'ru_only' : 'en_ru',
          model: typeof body.model === 'string' ? body.model : 'gemini-3.1-flash-lite',
          apiKey
        });

        console.log(
          JSON.stringify({
            event: 'ocr',
            ok: result.ok,
            status: result.status,
            model: result.model || body.model,
            latencyMs: Date.now() - t0
          })
        );

        if (!result.ok) {
          return jsonResponse(request, result.status || 502, {
            error: result.error || 'Gemini API error'
          });
        }

        return jsonResponse(request, 200, {
          text: result.text,
          empty: result.empty,
          model: result.model,
          fallbackFrom: result.fallbackFrom
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'OCR proxy error';
        const status = msg === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        console.error(JSON.stringify({ event: 'ocr_error', status, error: msg }));
        return jsonResponse(request, status, {
          error: status === 413 ? 'Кадр слишком большой' : 'Некорректный запрос OCR'
        });
      }
    }

    if (url.pathname === '/api/tts-stream' && request.method === 'POST') {
      const blocked = await checkAccessAndRateLimit(request, env, 'tts_stream');
      if (blocked) return blocked;

      const apiKey = resolveApiKey(request, env);
      if (!apiKey) {
        return jsonResponse(request, 401, {
          code: 'NO_KEY',
          error: 'GEMINI_API_KEY не настроен на сервере.'
        });
      }

      try {
        const body = await readJsonLimited(request, 8_192);
        const text = typeof body.text === 'string' ? body.text.trim().slice(0, 400) : '';
        if (!text) {
          return jsonResponse(request, 400, { error: 'Пустой текст для озвучки' });
        }

        const result = await openGeminiTtsStream({
          text,
          voice: typeof body.voice === 'string' ? body.voice.trim() : 'Algieba',
          style: typeof body.style === 'string' ? body.style.trim() : 'dub',
          apiKey
        });

        console.log(
          JSON.stringify({
            event: 'tts_stream',
            ok: result.ok,
            status: result.status,
            model: result.model,
            error: result.ok ? undefined : result.error,
            openMs: Date.now() - t0
          })
        );

        if (!result.ok) {
          return jsonResponse(request, result.status || 502, {
            error: result.error || 'TTS stream failed'
          });
        }

        return new Response(result.stream, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Cache-Control': 'no-store',
            'X-Audio-Format': 'pcm_s16le',
            'X-Sample-Rate': String(result.sampleRate || 24000),
            'X-TTS-Model': result.model || '',
            ...corsHeaders(request)
          }
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'TTS stream proxy error';
        const status = msg === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        console.error(JSON.stringify({ event: 'tts_stream_error', status, error: msg }));
        return jsonResponse(request, status, { error: 'Ошибка потоковой озвучки' });
      }
    }

    if (url.pathname === '/api/tts' && request.method === 'POST') {
      const blocked = await checkAccessAndRateLimit(request, env, 'tts');
      if (blocked) return blocked;

      const cloudTtsKey = (env.GOOGLE_TTS_API_KEY || '').trim();
      const apiKey = resolveApiKey(request, env);
      if (!cloudTtsKey && !apiKey) {
        return jsonResponse(request, 401, {
          code: 'NO_KEY',
          error: 'GEMINI_API_KEY не настроен на сервере.'
        });
      }

      try {
        const body = await readJsonLimited(request, 8_192);
        const text = typeof body.text === 'string' ? body.text.trim().slice(0, 400) : '';
        if (!text) {
          return jsonResponse(request, 400, { error: 'Пустой текст для озвучки' });
        }

        const requestedVoice = typeof body.voice === 'string' ? body.voice.trim() : 'Charon';
        const requestedStyle = typeof body.style === 'string' ? body.style.trim() : 'dub';
        const requestedRate = typeof body.rate === 'number' ? body.rate : 1.0;
        const requestedProvider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : 'chirp3';

        let result = null;
        // 1. Primary: Google Cloud TTS (Wavenet ~0.25-0.35s or Chirp 3: HD ~0.8-1.5s, 1000 RPM, 1M free chars/mo)
        if (cloudTtsKey) {
          const cloudRes =
            requestedProvider === 'wavenet'
              ? await performCloudWavenetTts({
                  text,
                  voice: requestedVoice,
                  rate: requestedRate,
                  apiKey: cloudTtsKey
                })
              : await performCloudChirpTts({
                  text,
                  voice: requestedVoice,
                  rate: requestedRate,
                  apiKey: cloudTtsKey
                });
          if (cloudRes.ok) {
            result = cloudRes;
          } else {
            console.warn(
              JSON.stringify({
                event: 'cloud_tts_fallback',
                provider: requestedProvider,
                status: cloudRes.status,
                error: cloudRes.error
              })
            );
          }
        }

        // 2. Fallback: Gemini TTS
        if (!result && apiKey) {
          result = await performGeminiTts({
            text,
            voice: requestedVoice,
            style: requestedStyle,
            apiKey
          });
        }

        if (!result) {
          return jsonResponse(request, 502, { error: 'TTS unavailable' });
        }

        console.log(
          JSON.stringify({
            event: 'tts',
            ok: result.ok,
            status: result.status,
            provider: result.provider || 'gemini-tts',
            model: result.model,
            error: result.ok ? undefined : result.error,
            latencyMs: Date.now() - t0
          })
        );

        if (!result.ok) {
          return jsonResponse(request, result.status || 502, {
            error: result.error || 'TTS failed'
          });
        }

        return new Response(result.bytes, {
          status: 200,
          headers: {
            'Content-Type': result.contentType,
            'Cache-Control': 'no-store',
            'X-TTS-Model': result.model || '',
            'X-TTS-Provider': result.provider || 'gemini-tts',
            'X-TTS-Rate-Applied': result.rateApplied ? '1' : '0',
            ...corsHeaders(request)
          }
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'TTS proxy error';
        const status = msg === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        console.error(JSON.stringify({ event: 'tts_error', status, error: msg }));
        return jsonResponse(request, status, { error: 'Ошибка запроса озвучки' });
      }
    }

    return jsonResponse(request, 404, { error: 'Not Found' });
  }
};
