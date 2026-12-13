import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const publicDir = path.resolve(process.cwd(), 'public');
fs.mkdirSync(publicDir, { recursive: true });

// CRC32 table for valid PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const barXs = [0.24, 0.37, 0.50, 0.63, 0.76];
  const barHs = [0.24, 0.44, 0.58, 0.40, 0.22];
  const barW = 0.068;

  for (let y = 0; y < size; y++) {
    const ny = y / size;
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      // Rich dark-cyan-indigo gradient background
      const t = (nx * 0.55 + ny * 0.65);
      let r = Math.round(9 + 18 * (1 - t) + 18 * t);
      let g = Math.round(14 + 34 * (1 - t) + 16 * t);
      let b = Math.round(28 + 52 * (1 - t) + 64 * t);

      // Soft radial glow behind waveform
      const dx = nx - 0.5;
      const dy = ny - 0.46;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const glow = Math.max(0, 1 - dist * 2.1);
      r = Math.min(255, Math.round(r + glow * 26));
      g = Math.min(255, Math.round(g + glow * 135));
      b = Math.min(255, Math.round(b + glow * 155));

      // Rounded frame accent
      const pad = 0.09;
      const inOuter = nx > pad && nx < 1 - pad && ny > pad && ny < 1 - pad;
      const inInner = nx > pad + 0.015 && nx < 1 - pad - 0.015 && ny > pad + 0.015 && ny < 1 - pad - 0.015;
      if (inOuter && !inInner) {
        r = Math.min(255, r + 35);
        g = Math.min(255, g + 100);
        b = Math.min(255, b + 120);
      }

      // Draw 5 crisp audio-wave capsule bars (GameDub AI logo)
      let inBar = false;
      for (let i = 0; i < barXs.length; i++) {
        const bx = barXs[i];
        const halfH = barHs[i] / 2;
        const halfW = barW / 2;
        const cy = 0.46;
        const ddx = Math.abs(nx - bx);
        const ddy = Math.abs(ny - cy);
        if (ddx <= halfW && ddy <= halfH) {
          if (ddy <= halfH - halfW) {
            inBar = true;
          } else {
            const capDy = ddy - (halfH - halfW);
            if (ddx * ddx + capDy * capDy <= halfW * halfW) {
              inBar = true;
            }
          }
        }
      }

      // Draw bottom subtitle pill bar
      const subBar = ny >= 0.78 && ny <= 0.835 && nx >= 0.22 && nx <= 0.78;
      if (inBar) {
        const grad = (ny - 0.17) / 0.58;
        r = Math.round(34 + 18 * grad);
        g = Math.round(211 + 12 * (1 - grad));
        b = Math.round(238 - 60 * grad);
      } else if (subBar) {
        r = 236;
        g = 248;
        b = 255;
      }

      const idx = (y * size + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }
  return encodePng(size, size, buf);
}

const specs = [
  { file: 'apple-touch-icon.png', size: 180 },
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 }
];

for (const s of specs) {
  const png = renderIcon(s.size);
  fs.writeFileSync(path.join(publicDir, s.file), png);
  console.log(`Generated public/${s.file} (${png.length} bytes)`);
}
