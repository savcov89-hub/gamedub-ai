import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createAppServer } from '../server.mjs';

// Minimal 5x7 bitmap font for rendering crisp test subtitle images without native dependencies
const FONT = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  ',': ['00000', '00000', '00000', '00000', '00110', '00100', '01000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '00110', '00110'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000']
};

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, c]);
}

function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function makeSubtitlePngBase64(text) {
  const w = 640;
  const h = 140;
  const rgba = Buffer.alloc(w * h * 4);
  // Dark TV subtitle bar background
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 10;
    rgba[i * 4 + 1] = 12;
    rgba[i * 4 + 2] = 20;
    rgba[i * 4 + 3] = 255;
  }

  if (text) {
    const upper = text.toUpperCase();
    const scale = 4;
    const charW = 6 * scale;
    const totalW = upper.length * charW;
    const startX = Math.max(12, Math.floor((w - totalW) / 2));
    const startY = Math.floor((h - 7 * scale) / 2);

    for (let idx = 0; idx < upper.length; idx++) {
      const glyph = FONT[upper[idx]] || FONT[' '];
      const ox = startX + idx * charW;
      for (let gy = 0; gy < 7; gy++) {
        for (let gx = 0; gx < 5; gx++) {
          if (glyph[gy][gx] !== '1') continue;
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              const px = ox + gx * scale + sx;
              const py = startY + gy * scale + sy;
              if (px >= 0 && px < w && py >= 0 && py < h) {
                const p = (py * w + px) * 4;
                rgba[p] = 255;
                rgba[p + 1] = 255;
                rgba[p + 2] = 255;
                rgba[p + 3] = 255;
              }
            }
          }
        }
      }
    }
  }

  return encodePng(w, h, rgba).toString('base64');
}

async function run() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    console.error('Set GEMINI_API_KEY in environment to run live API tests.');
    process.exit(1);
  }

  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Check /api/config
    const cfgRes = await fetch(`${baseUrl}/api/config`);
    assert.equal(cfgRes.status, 200);
    const cfg = await cfgRes.json();
    assert.equal(cfg.serverKeyConfigured, true);
    console.log('1) GET /api/config => OK', cfg);

    // 2. Test /api/ocr with real English subtitle image (testing default model + auto-fallback)
    const subB64 = makeSubtitlePngBase64('GET OUT OF THE ROAD!');
    const ocrRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: subB64,
        mimeType: 'image/png',
        mode: 'en_ru',
        model: 'gemini-2.5-flash-lite'
      })
    });
    const ocrJson = await ocrRes.json();
    console.log('2) POST /api/ocr (subtitle) =>', ocrRes.status, ocrJson);
    assert.equal(ocrRes.status, 200, `Expected 200, got ${ocrRes.status}: ${JSON.stringify(ocrJson)}`);
    assert.equal(ocrJson.empty, false);
    assert.match(ocrJson.text, /[А-Яа-яЁё]/, 'Expected Russian translation');

    // 3. Test /api/ocr with blank dark screen => EMPTY
    const emptyB64 = makeSubtitlePngBase64('');
    const emptyRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: emptyB64,
        mimeType: 'image/png',
        mode: 'en_ru',
        model: ocrJson.model
      })
    });
    const emptyJson = await emptyRes.json();
    console.log('3) POST /api/ocr (blank) =>', emptyRes.status, emptyJson);
    assert.equal(emptyRes.status, 200);
    assert.equal(emptyJson.empty, true);
    assert.equal(emptyJson.text, '');

    // 4. Test /api/tts neural voice => valid WAV
    const ttsRes = await fetch(`${baseUrl}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'С дороги, я опаздываю!', voice: 'Kore' })
    });
    assert.equal(ttsRes.status, 200);
    const wavBuf = Buffer.from(await ttsRes.arrayBuffer());
    assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(wavBuf.subarray(8, 12).toString('ascii'), 'WAVE');
    console.log(`4) POST /api/tts => OK (audio/wav, ${wavBuf.length} bytes)`);

    console.log('\nALL LIVE API TESTS PASSED!');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
