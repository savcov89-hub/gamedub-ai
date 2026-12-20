export interface RoiRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CapturedFrame {
  canvas: HTMLCanvasElement;
  signature: Uint8Array;
  hasText: boolean;
  edgeScore: number;
  width: number;
  height: number;
  toJpegBase64: () => string;
}

// 480px width keeps subtitle letters sharp while minimizing Gemini Vision image tokens (~2.5x cheaper than 800px)
const MAX_CROP_WIDTH = 480;
const JPEG_QUALITY = 0.72;
const GRID_W = 24;
const GRID_H = 10;

/**
 * Computes two fast zero-cost signals directly from the cropped ROI pixels:
 * 1. `hasText`: detects sharp horizontal stroke transitions (letters/subtitles) so blank/empty
 *    gameplay frames are skipped locally for $0 instead of calling Gemini Vision.
 * 2. `signature`: 24x10 high-contrast stroke-energy grid (focuses on bright/sharp letter strokes
 *    rather than smooth background movement behind subtitles).
 */
function analyzeSubtitleRoi(
  imgData: Uint8ClampedArray,
  width: number,
  height: number
): { signature: Uint8Array; hasText: boolean; edgeScore: number } {
  const signature = new Uint8Array(GRID_W * GRID_H);
  const cellEdgeSum = new Float32Array(GRID_W * GRID_H);
  const cellBrightSum = new Float32Array(GRID_W * GRID_H);
  const cellCount = new Uint32Array(GRID_W * GRID_H);

  // Sample every 2nd pixel for speed (~0.5ms on mobile Safari)
  const stepX = width > 320 ? 2 : 1;
  const stepY = height > 90 ? 2 : 1;
  const dx = Math.max(2, stepX * 2);

  let activeTextRows = 0;
  let bestRowEdges = 0;

  for (let y = 0; y < height; y += stepY) {
    const gy = Math.min(GRID_H - 1, Math.floor((y * GRID_H) / height));
    let rowSharpEdges = 0;
    let lastEdgeX = -99;

    for (let x = 0; x < width - dx; x += stepX) {
      const p1 = (y * width + x) * 4;
      const p2 = (y * width + x + dx) * 4;
      const l1 = 0.299 * imgData[p1] + 0.587 * imgData[p1 + 1] + 0.114 * imgData[p1 + 2];
      const l2 = 0.299 * imgData[p2] + 0.587 * imgData[p2 + 1] + 0.114 * imgData[p2 + 2];
      const grad = Math.abs(l2 - l1);

      // Count distinct vertical letter strokes along this scanline
      if (grad >= 32 && x - lastEdgeX >= dx) {
        rowSharpEdges++;
        lastEdgeX = x;
      }

      const gx = Math.min(GRID_W - 1, Math.floor((x * GRID_W) / width));
      const idx = gy * GRID_W + gx;
      cellEdgeSum[idx] += grad;
      // Weight bright foreground strokes (typical white/yellow game subtitles)
      cellBrightSum[idx] += l1 >= 155 ? l1 : l1 * 0.25;
      cellCount[idx]++;
    }

    if (rowSharpEdges >= 7) {
      activeTextRows++;
    }
    if (rowSharpEdges > bestRowEdges) {
      bestRowEdges = rowSharpEdges;
    }
  }

  for (let i = 0; i < GRID_W * GRID_H; i++) {
    const cnt = cellCount[i] || 1;
    const avgEdge = cellEdgeSum[i] / cnt;
    const avgBright = cellBrightSum[i] / cnt;
    // Blend stroke gradient + foreground brightness so moving dark backgrounds barely shift signature
    signature[i] = Math.min(255, Math.round(avgEdge * 1.7 + avgBright * 0.45));
  }

  // Conservative threshold: passes even a short 1-word subtitle ("Wait!" / "Стой!")
  // while skipping dark/blank/smooth gameplay screens for $0.
  const hasText = activeTextRows >= 2 && bestRowEdges >= 8;
  return { signature, hasText, edgeScore: bestRowEdges };
}

/**
 * Crops the exact visible ROI from a <video> or <canvas> taking into account
 * CSS object-cover framing AND current digital zoom (separate from hardware zoom
 * so hardware-zoomed frames are never double-cropped).
 */
export function captureRoiCanvas(params: {
  sourceElement: HTMLVideoElement | HTMLCanvasElement;
  isVideo: boolean;
  viewportEl: HTMLElement;
  roi: RoiRect;
  digitalZoom: number;
  procCanvas: HTMLCanvasElement;
  previewCanvas?: HTMLCanvasElement | null;
  showPreview: boolean;
}): CapturedFrame | null {
  const {
    sourceElement,
    isVideo,
    viewportEl,
    roi,
    digitalZoom,
    procCanvas,
    previewCanvas,
    showPreview
  } = params;

  const srcW = isVideo
    ? (sourceElement as HTMLVideoElement).videoWidth
    : (sourceElement as HTMLCanvasElement).width;
  const srcH = isVideo
    ? (sourceElement as HTMLVideoElement).videoHeight
    : (sourceElement as HTMLCanvasElement).height;

  if (!srcW || !srcH) return null;

  const vRect = viewportEl.getBoundingClientRect();
  const elemAspect = (vRect.width || 16) / (vRect.height || 10);
  const srcAspect = srcW / srcH;

  // Compute exact object-cover rectangle in source coordinates
  let coverW = srcW;
  let coverH = srcH;
  let coverX = 0;
  let coverY = 0;

  if (srcAspect > elemAspect) {
    coverW = srcH * elemAspect;
    coverX = (srcW - coverW) / 2;
  } else {
    coverH = srcW / elemAspect;
    coverY = (srcH - coverH) / 2;
  }

  // Account for CSS transform: scale(digitalZoom) anchored at center (50% 50%)
  const z = Math.max(1, digitalZoom);
  const visW = coverW / z;
  const visH = coverH / z;
  const offX = coverX + (coverW - visW) / 2;
  const offY = coverY + (coverH - visH) / 2;

  const sx = Math.max(0, Math.min(srcW - 2, Math.round(offX + roi.x * visW)));
  const sy = Math.max(0, Math.min(srcH - 2, Math.round(offY + roi.y * visH)));
  const sw = Math.max(16, Math.min(srcW - sx, Math.round(roi.w * visW)));
  const sh = Math.max(16, Math.min(srcH - sy, Math.round(roi.h * visH)));

  // Resize to max width 480px for crisp subtitle legibility and minimum Gemini Vision token cost
  const targetW = Math.min(MAX_CROP_WIDTH, Math.max(220, sw));
  const targetH = Math.max(44, Math.round((sh / sw) * targetW));

  procCanvas.width = targetW;
  procCanvas.height = targetH;
  const ctx = procCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceElement, sx, sy, sw, sh, 0, 0, targetW, targetH);

  const imgData = ctx.getImageData(0, 0, targetW, targetH).data;
  const { signature, hasText, edgeScore } = analyzeSubtitleRoi(imgData, targetW, targetH);

  if (showPreview && previewCanvas) {
    previewCanvas.width = targetW;
    previewCanvas.height = targetH;
    const pCtx = previewCanvas.getContext('2d');
    if (pCtx) {
      pCtx.drawImage(procCanvas, 0, 0);
    }
  }

  return {
    canvas: procCanvas,
    signature,
    hasText,
    edgeScore,
    width: targetW,
    height: targetH,
    toJpegBase64: () => {
      const dataUrl = procCanvas.toDataURL('image/jpeg', JPEG_QUALITY);
      const comma = dataUrl.indexOf(',');
      return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
    }
  };
}

/**
 * Returns true when the 24x10 text-stroke signature changed enough to justify a Gemini Vision request.
 * Ignores minor smooth background movement while reacting rapidly when subtitle letters change.
 */
export function hasFrameChanged(prev: Uint8Array | null, next: Uint8Array): boolean {
  if (!prev || prev.length !== next.length) return true;
  let totalDiff = 0;
  let changedCells = 0;

  for (let i = 0; i < prev.length; i++) {
    const d = Math.abs(prev[i] - next[i]);
    totalDiff += d;
    if (d >= 16) changedCells++;
  }

  const avgDiff = totalDiff / prev.length;
  return avgDiff > 4.5 || changedCells >= 5;
}
