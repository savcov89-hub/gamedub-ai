/**
 * Pitch-preserving WSOLA (Waveform Similarity Overlap-Add) time-stretcher for speech PCM.
 * Keeps the exact human voice timbre/pitch when changing playback speed in Web Audio API
 * (without using HTMLAudioElement, which pauses live camera <video> streams on iOS Safari).
 */
export function wsolaTimeStretchChannel(
  input: Float32Array,
  sampleRate: number,
  speed: number
): Float32Array {
  const safeSpeed = Math.min(1.6, Math.max(0.8, speed));
  if (Math.abs(safeSpeed - 1.0) <= 0.02 || input.length < 2048) {
    return input;
  }

  // ~40ms Hann window (even length so 50% overlap sums cleanly to 1.0)
  const rawWin = Math.round(sampleRate * 0.04);
  const winSize = rawWin % 2 === 0 ? rawWin : rawWin + 1;
  const halfWin = winSize >> 1;
  // ±8ms search window covers male & female speech pitch periods (80-300 Hz)
  const searchRadius = Math.round(sampleRate * 0.008);

  const inLen = input.length;
  const outLen = Math.max(winSize, Math.round(inLen / safeSpeed));
  const output = new Float32Array(outLen);

  // Periodic Hann window
  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / winSize));
  }

  // First frame: preserve onset cleanly, fade tail for overlap with next frame
  for (let i = 0; i < halfWin && i < inLen; i++) {
    output[i] = input[i];
  }
  for (let i = halfWin; i < winSize && i < inLen; i++) {
    output[i] = input[i] * hann[i];
  }

  let prevStart = 0;
  const maxCandStart = inLen - winSize;
  const corrStep = sampleRate >= 20000 ? 2 : 1;

  for (let outPos = halfWin; outPos < outLen; outPos += halfWin) {
    const targetPos = Math.round(outPos * safeSpeed);
    const refStart = Math.min(maxCandStart, prevStart + halfWin);

    const minCand = Math.max(0, targetPos - searchRadius);
    const maxCand = Math.min(maxCandStart, targetPos + searchRadius);

    let bestCand = Math.max(0, Math.min(maxCandStart, targetPos));

    if (maxCand > minCand && refStart + halfWin <= inLen) {
      let bestScore = -Infinity;
      for (let cand = minCand; cand <= maxCand; cand++) {
        let dot = 0;
        let energy = 1e-8;
        for (let k = 0; k < halfWin; k += corrStep) {
          const r = input[refStart + k];
          const c = input[cand + k];
          dot += r * c;
          energy += c * c;
        }
        const score = dot / Math.sqrt(energy);
        if (score > bestScore) {
          bestScore = score;
          bestCand = cand;
        }
      }
    }

    const remaining = Math.min(winSize, outLen - outPos);
    for (let i = 0; i < remaining; i++) {
      output[outPos + i] += input[bestCand + i] * hann[i];
    }

    prevStart = bestCand;
  }

  // Soft clamp to prevent any transient sample overflow
  for (let i = 0; i < outLen; i++) {
    const v = output[i];
    if (v > 1) output[i] = 1;
    else if (v < -1) output[i] = -1;
  }

  return output;
}

export function timeStretchAudioBuffer(
  ctx: AudioContext,
  buffer: AudioBuffer,
  speed: number
): AudioBuffer {
  const safeSpeed = Math.min(1.6, Math.max(0.8, speed));
  if (Math.abs(safeSpeed - 1.0) <= 0.02 || buffer.length < 2048) {
    return buffer;
  }

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    channels.push(wsolaTimeStretchChannel(buffer.getChannelData(ch), buffer.sampleRate, safeSpeed));
  }

  const outLength = channels[0].length;
  const outBuf = ctx.createBuffer(buffer.numberOfChannels, outLength, buffer.sampleRate);
  for (let ch = 0; ch < channels.length; ch++) {
    outBuf.copyToChannel(channels[ch] as Float32Array<ArrayBuffer>, ch);
  }
  return outBuf;
}
