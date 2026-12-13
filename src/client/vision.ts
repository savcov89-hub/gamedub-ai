export interface RoiRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CapturedFrame {
  canvas: HTMLCanvasElement;
  signature: Uint8Array;
  width: number;
  height: number;
  toJpegBase64: () => string;
}

const MAX_CROP_WIDTH = 640;
const JPEG_QUALITY = 0.78;
const GRID_W = 16;
const GRID_H = 8;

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

  // Resize to max width 640px for fast upload and quota efficiency
  const targetW = Math.min(MAX_CROP_WIDTH, Math.max(160, sw));
  const targetH = Math.max(32, Math.round((sh / sw) * targetW));

  procCanvas.width = targetW;
  procCanvas.height = targetH;
  const ctx = procCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceElement, sx, sy, sw, sh, 0, 0, targetW, targetH);

  // Compute fast 16x8 luminance grid signature (128 cells)
  const imgData = ctx.getImageData(0, 0, targetW, targetH).data;
  const signature = new Uint8Array(GRID_W * GRID_H);
  let cellIdx = 0;

  for (let gy = 0; gy < GRID_H; gy++) {
    const py = Math.min(targetH - 1, Math.floor(((gy + 0.5) * targetH) / GRID_H));
    for (let gx = 0; gx < GRID_W; gx++) {
      const px = Math.min(targetW - 1, Math.floor(((gx + 0.5) * targetW) / GRID_W));
      const p = (py * targetW + px) * 4;
      signature[cellIdx++] = Math.round(
        0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2]
      );
    }
  }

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
 * Returns true when the 16x8 brightness grid changed enough to justify a Gemini Vision request.
 */
export function hasFrameChanged(prev: Uint8Array | null, next: Uint8Array): boolean {
  if (!prev || prev.length !== next.length) return true;
  let totalDiff = 0;
  let changedCells = 0;

  for (let i = 0; i < prev.length; i++) {
    const d = Math.abs(prev[i] - next[i]);
    totalDiff += d;
    if (d >= 18) changedCells++;
  }

  const avgDiff = totalDiff / prev.length;
  return avgDiff > 6.5 || changedCells >= 6;
}
