const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export const ALLOWED_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite'
];

const MODEL_FALLBACKS = {
  'gemini-2.5-flash-lite': 'gemini-3.1-flash-lite',
  'gemini-2.5-flash': 'gemini-3.5-flash-lite'
};

export function resolveApiKey(req) {
  const headerKey =
    req?.headers?.['x-gemini-api-key'] ||
    (typeof req?.headers?.get === 'function' ? req.headers.get('x-gemini-api-key') : '');
  const trimmedHeader = typeof headerKey === 'string' ? headerKey.trim() : '';
  if (trimmedHeader) return trimmedHeader;
  return (process.env.GEMINI_API_KEY || '').trim();
}

export function buildOcrPrompt(mode) {
  if (mode === 'ru_only') {
    return (
      'You are reading a cropped photo of a TV screen showing Russian console video game subtitles. ' +
      'Transcribe ONLY the Russian dialogue subtitle text cleanly without translating. ' +
      'Return ONLY the Russian text with no quotes, no markdown, and no explanations. ' +
      'Ignore HUD labels, button icons, or background UI. ' +
      'If there is no Russian dialogue subtitle text visible in the image, return literally the single word: EMPTY'
    );
  }
  return (
    'You are reading a cropped photo of a TV screen showing console video game subtitles. ' +
    'Read ONLY the English dialogue subtitle text and translate it into natural, lively spoken Russian ' +
    '(preserve slang, tone, and emotion). ' +
    'Return ONLY the Russian translation text with no quotes, no speaker tags unless spoken, no markdown, and no explanations. ' +
    'Ignore HUD labels, button icons, or background UI. ' +
    'If there is no dialogue subtitle text visible in the image, return literally the single word: EMPTY'
  );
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

async function callVisionOnce({ imageBase64, mimeType, mode, model, apiKey }) {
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
            { inline_data: { mime_type: mimeType || 'image/jpeg', data: imageBase64 } }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 160
      }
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

export async function performGeminiOcr({ imageBase64, mimeType = 'image/jpeg', mode = 'en_ru', model = 'gemini-2.5-flash-lite', apiKey }) {
  const safeModel = ALLOWED_MODELS.includes(model) ? model : 'gemini-2.5-flash-lite';
  const first = await callVisionOnce({ imageBase64, mimeType, mode, model: safeModel, apiKey });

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
  if (first.status === 404 && fallback && /no longer available|not found/i.test(first.error || '')) {
    const second = await callVisionOnce({ imageBase64, mimeType, mode, model: fallback, apiKey });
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

function wrapPcm16AsWav(pcmBuffer, sampleRate = 24000, channels = 1) {
  const header = Buffer.alloc(44);
  const dataLen = pcmBuffer.length;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataLen, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataLen, 40);
  return Buffer.concat([header, pcmBuffer]);
}

export async function performGeminiTts({ text, voice = 'Kore', apiKey }) {
  const ttsModels = ['gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview'];
  let lastStatus = 500;
  let lastError = 'TTS unavailable';

  for (const model of ttsModels) {
    const url = `${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice || 'Kore' }
            }
          }
        }
      })
    });

    lastStatus = resp.status;
    if (!resp.ok) {
      try {
        const j = await resp.json();
        lastError = j?.error?.message || lastError;
      } catch {
        // ignore
      }
      continue;
    }

    const json = await resp.json();
    const inline = json?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    if (!inline?.data) continue;

    const rawBytes = Buffer.from(inline.data, 'base64');
    const mime = (inline.mimeType || '').toLowerCase();
    if (mime.includes('wav')) {
      return { ok: true, status: 200, buffer: rawBytes, contentType: 'audio/wav', model };
    }
    if (mime.includes('l16') || mime.includes('pcm')) {
      const m = /rate=(\d+)/i.exec(mime);
      const rate = m ? parseInt(m[1], 10) : 24000;
      return { ok: true, status: 200, buffer: wrapPcm16AsWav(rawBytes, rate, 1), contentType: 'audio/wav', model };
    }
    return { ok: true, status: 200, buffer: rawBytes, contentType: mime || 'audio/wav', model };
  }

  return { ok: false, status: lastStatus, error: lastError };
}
