import { performGeminiOcr, resolveApiKey } from './lib/gemini.mjs';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const apiKey = resolveApiKey(req);
  if (!apiKey) {
    res.status(401).json({
      code: 'NO_KEY',
      error: 'GEMINI_API_KEY не настроен на сервере. Укажите свой ключ в Настройках.'
    });
    return;
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const { imageBase64, mimeType, mode, model } = body;

  if (!imageBase64 || typeof imageBase64 !== 'string') {
    res.status(400).json({ error: 'Отсутствует imageBase64' });
    return;
  }

  const result = await performGeminiOcr({
    imageBase64,
    mimeType: typeof mimeType === 'string' ? mimeType : 'image/jpeg',
    mode: mode === 'ru_only' ? 'ru_only' : 'en_ru',
    model: typeof model === 'string' ? model : 'gemini-2.5-flash-lite',
    apiKey
  });

  if (!result.ok) {
    res.status(result.status || 502).json({ error: result.error || 'Gemini API error' });
    return;
  }

  res.status(200).json({
    text: result.text,
    empty: result.empty,
    model: result.model,
    fallbackFrom: result.fallbackFrom
  });
}
