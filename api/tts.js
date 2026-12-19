import { performGeminiTts, resolveApiKey } from './lib/gemini.mjs';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const apiKey = resolveApiKey(req);
  if (!apiKey) {
    res.status(401).json({
      code: 'NO_KEY',
      error: 'GEMINI_API_KEY не настроен на сервере.'
    });
    return;
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 400) : '';
  const voice = typeof body.voice === 'string' ? body.voice.trim() : 'Algieba';
  const style = typeof body.style === 'string' ? body.style.trim() : 'dub';

  if (!text) {
    res.status(400).json({ error: 'Пустой текст для озвучки' });
    return;
  }

  const result = await performGeminiTts({ text, voice, style, apiKey });
  if (!result.ok) {
    res.status(result.status || 502).json({ error: result.error || 'TTS failed' });
    return;
  }

  res.setHeader('Content-Type', result.contentType);
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(result.buffer);
}
