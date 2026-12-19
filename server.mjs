import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ALLOWED_MODELS, performGeminiOcr, performGeminiTts, resolveApiKey } from './api/lib/gemini.mjs';

const PORT = Number(process.env.PORT || 8787);
const DIST_DIR = path.resolve(process.cwd(), 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 2_500_000) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export function createAppServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (url.pathname === '/api/config' && req.method === 'GET') {
      sendJson(res, 200, {
        serverKeyConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
        models: ALLOWED_MODELS,
        neuralTtsAvailable: true
      });
      return;
    }

    if (url.pathname === '/api/ocr' && req.method === 'POST') {
      try {
        const apiKey = resolveApiKey(req);
        if (!apiKey) {
          sendJson(res, 401, {
            code: 'NO_KEY',
            error: 'GEMINI_API_KEY не задан на сервере. Укажите свой ключ в Настройках.'
          });
          return;
        }
        const body = await readJsonBody(req);
        if (!body.imageBase64 || typeof body.imageBase64 !== 'string') {
          sendJson(res, 400, { error: 'Отсутствует imageBase64' });
          return;
        }
        const result = await performGeminiOcr({
          imageBase64: body.imageBase64,
          mimeType: typeof body.mimeType === 'string' ? body.mimeType : 'image/jpeg',
          mode: body.mode === 'ru_only' ? 'ru_only' : 'en_ru',
          model: typeof body.model === 'string' ? body.model : 'gemini-2.5-flash-lite',
          apiKey
        });
        if (!result.ok) {
          sendJson(res, result.status || 502, { error: result.error || 'Gemini API error' });
          return;
        }
        sendJson(res, 200, {
          text: result.text,
          empty: result.empty,
          model: result.model,
          fallbackFrom: result.fallbackFrom
        });
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
      }
      return;
    }

    if (url.pathname === '/api/tts' && req.method === 'POST') {
      try {
        const apiKey = resolveApiKey(req);
        if (!apiKey) {
          sendJson(res, 401, { code: 'NO_KEY', error: 'GEMINI_API_KEY не задан на сервере.' });
          return;
        }
        const body = await readJsonBody(req);
        const text = typeof body.text === 'string' ? body.text.trim().slice(0, 400) : '';
        if (!text) {
          sendJson(res, 400, { error: 'Пустой текст для озвучки' });
          return;
        }
        const result = await performGeminiTts({
          text,
          voice: typeof body.voice === 'string' ? body.voice : 'Algieba',
          style: typeof body.style === 'string' ? body.style : 'dub',
          apiKey
        });
        if (!result.ok) {
          sendJson(res, result.status || 502, { error: result.error || 'TTS failed' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': result.contentType,
          'Cache-Control': 'no-store'
        });
        res.end(result.buffer);
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : 'TTS server error' });
      }
      return;
    }

    // Serve static build from dist/
    const safePath = path.normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.[/\\])+/, '');
    let filePath = path.join(DIST_DIR, safePath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_DIR, 'index.html');
    }
    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Run "npm run build" first.');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('server.mjs')) {
  const server = createAppServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`GameDub AI listening on http://localhost:${PORT}`);
  });
}
