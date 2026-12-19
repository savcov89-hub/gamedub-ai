const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export const ALLOWED_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite'
];

const MODEL_FALLBACKS = {
  'gemini-2.5-flash-lite': 'gemini-3.1-flash-lite',
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'gemini-3.5-flash-lite': 'gemini-3.1-flash-lite'
};

export const ALLOWED_VOICES = [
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
    '(preserve slang, tone, and emotion so it sounds great when read aloud in a game dub). ' +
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

export async function performGeminiOcr({ imageBase64, mimeType = 'image/jpeg', mode = 'en_ru', model = 'gemini-3.1-flash-lite', apiKey }) {
  const safeModel = ALLOWED_MODELS.includes(model) ? model : 'gemini-3.1-flash-lite';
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
  const faded = Buffer.from(pcmBuffer);
  const sampleCount = Math.floor(faded.length / 2);
  const fadeSamples = Math.min(Math.floor(sampleRate * 0.008), Math.floor(sampleCount / 4));
  for (let i = 0; i < fadeSamples; i++) {
    const gain = i / fadeSamples;
    faded.writeInt16LE(Math.round(faded.readInt16LE(i * 2) * gain), i * 2);
    const endIdx = sampleCount - 1 - i;
    faded.writeInt16LE(Math.round(faded.readInt16LE(endIdx * 2) * gain), endIdx * 2);
  }

  const header = Buffer.alloc(44);
  const dataLen = faded.length;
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
  return Buffer.concat([header, faded]);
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

export async function performGeminiTts({ text, voice = 'Algieba', style = 'dub', apiKey }) {
  const safeVoice = ALLOWED_VOICES.includes(voice) ? voice : 'Algieba';
  const stylePrompt = VOICE_STYLE_PROMPTS[style] || VOICE_STYLE_PROMPTS.dub;
  const ttsModels = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview'];
  let lastStatus = 500;
  let lastError = 'TTS unavailable';

  for (const model of ttsModels) {
    const supportsMetadata = model.startsWith('gemini-3.8-');
    let res = await callTtsOnce({
      model,
      text,
      voice: safeVoice,
      stylePrompt,
      useMetadata: supportsMetadata,
      apiKey
    });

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
    if (res.status === 401 || res.status === 403 || res.status === 429) break;
  }

  return { ok: false, status: lastStatus, error: lastError };
}
