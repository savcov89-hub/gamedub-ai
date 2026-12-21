import {
  ApiError,
  fetchNeuralTtsAudio,
  openNeuralTtsStream,
  type ServerConfig,
  type VoiceStyleId
} from './api';
import { timeStretchAudioBuffer, wsolaTimeStretchChannel } from './timeStretch';

export type TtsEngine = 'ios' | 'wavenet' | 'neural';

export interface TtsOptions {
  engine: TtsEngine;
  iosVoiceName: string;
  wavenetVoice: string;
  neuralVoice: string;
  voiceStyle: VoiceStyleId;
  rate: number;
  interrupt: boolean;
  muted: boolean;
  customApiKey: string;
  serverConfig: ServerConfig;
  onFallbackToast?: (msg: string) => void;
  onPlaybackChange?: (playing: boolean) => void;
}

interface CachedAudioEntry {
  samples: Float32Array;
  sampleRate: number;
}

const MAX_TTS_CACHE = 20;

type WindowWithWebkitAudio = Window & {
  webkitAudioContext?: typeof AudioContext;
};

function pcm16LeBytesToFloat32(bytes: Uint8Array): Float32Array {
  const sampleCount = bytes.byteLength >> 1;
  const out = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

function applyEdgeFade(samples: Float32Array, fadeIn: boolean, fadeOut: boolean, sampleRate: number): void {
  const fadeLen = Math.min(Math.floor(sampleRate * 0.005), Math.floor(samples.length / 4));
  if (fadeLen <= 0) return;
  if (fadeIn) {
    for (let i = 0; i < fadeLen; i++) {
      samples[i] *= i / fadeLen;
    }
  }
  if (fadeOut) {
    for (let i = 0; i < fadeLen; i++) {
      samples[samples.length - 1 - i] *= i / fadeLen;
    }
  }
}

function concatUint8(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

function concatFloat32(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

export class SpeechController {
  private cachedVoices: SpeechSynthesisVoice[] = [];
  private audioCtx: AudioContext | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private activeAbort: AbortController | null = null;
  private neuralQueue: Array<{ text: string; opts: TtsOptions }> = [];
  private neuralPlaying = false;
  private pcmCache = new Map<string, CachedAudioEntry>();

  getVoices(): SpeechSynthesisVoice[] {
    if (!('speechSynthesis' in window)) return [];
    const list = window.speechSynthesis.getVoices() || [];
    if (list.length) this.cachedVoices = list;
    return this.cachedVoices;
  }

  getVoiceId(v: SpeechSynthesisVoice): string {
    return v.voiceURI || `${v.name}|${v.lang}`;
  }

  formatIosVoiceLabel(v: SpeechSynthesisVoice): string {
    const uri = (v.voiceURI || '').toLowerCase();
    const name = v.name || 'Голос';
    const hasQualityInName = /премиум|premium|улучшен|enhanced|compact|стандарт|siri/i.test(name);
    let badge = '';
    if (!hasQualityInName) {
      if (uri.includes('premium')) badge = 'Премиум';
      else if (uri.includes('enhanced')) badge = 'Улучшенный';
      else if (uri.includes('siri')) badge = 'Siri';
      else if (uri.includes('compact')) badge = 'Стандартный';
    }
    return badge ? `${name} — ${badge} (${v.lang})` : `${name} (${v.lang})`;
  }

  getRussianVoices(): SpeechSynthesisVoice[] {
    const all = this.getVoices();
    const ru = all.filter((v) => (v.lang || '').toLowerCase().startsWith('ru'));
    // Prefer Siri / Premium / Enhanced voices first on iOS & macOS (check both name and voiceURI)
    ru.sort((a, b) => {
      const score = (v: SpeechSynthesisVoice) => {
        const meta = `${v.name} ${v.voiceURI || ''}`;
        let s = 0;
        if (/siri/i.test(meta)) s += 6;
        if (/premium/i.test(meta)) s += 5;
        if (/enhanced|улучшен/i.test(meta)) s += 4;
        if (/compact/i.test(meta)) s -= 2;
        if (/milena|katya|yuri|милена|катя|юрий/i.test(meta)) s += 2;
        if (v.localService) s += 1;
        return s;
      };
      return score(b) - score(a);
    });
    return ru.length ? ru : all;
  }

  private getOrCreateAudioContext(): AudioContext | null {
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      return this.audioCtx;
    }
    const Ctx = window.AudioContext || (window as WindowWithWebkitAudio).webkitAudioContext;
    if (!Ctx) return null;
    try {
      this.audioCtx = new Ctx();
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  /**
   * Must be called synchronously inside a user tap/click handler on iOS Safari.
   * Uses Web Audio API (AudioContext) instead of <audio> so iOS Safari NEVER pauses
   * the live getUserMedia <video> camera stream during TTS playback.
   */
  unlockIosAudio(skipSpeechSynthesis = false): void {
    try {
      const ctx = this.getOrCreateAudioContext();
      if (ctx) {
        if (ctx.state !== 'running') {
          void ctx.resume();
        }
        // Play a 1-sample silent buffer inside the gesture to unlock iOS Web Audio
        const silentBuf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(ctx.destination);
        src.start(0);
      }
    } catch {
      // ignore Web Audio unlock errors
    }

    if (!skipSpeechSynthesis && 'speechSynthesis' in window) {
      try {
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
        if (!window.speechSynthesis.speaking) {
          const silent = new SpeechSynthesisUtterance('');
          silent.lang = 'ru-RU';
          silent.volume = 0;
          window.speechSynthesis.speak(silent);
        }
      } catch {
        // ignore iOS restrictions
      }
    }
  }

  private stopActiveWebAudio(): void {
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeSources.clear();
  }

  stopAll(): void {
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    this.neuralQueue = [];
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    this.stopActiveWebAudio();
    this.neuralPlaying = false;
  }

  speak(text: string, opts: TtsOptions): void {
    const clean = text.trim();
    if (!clean || opts.muted) return;

    if (opts.engine === 'neural' || opts.engine === 'wavenet') {
      void this.speakNeural(clean, opts);
    } else {
      this.speakIos(clean, opts);
    }
  }

  private getCachedAudio(key: string): CachedAudioEntry | undefined {
    const hit = this.pcmCache.get(key);
    if (!hit) return undefined;
    this.pcmCache.delete(key);
    this.pcmCache.set(key, hit);
    return hit;
  }

  private putCachedAudio(key: string, entry: CachedAudioEntry): void {
    if (this.pcmCache.has(key)) this.pcmCache.delete(key);
    this.pcmCache.set(key, entry);
    if (this.pcmCache.size > MAX_TTS_CACHE) {
      const oldest = this.pcmCache.keys().next().value;
      if (oldest !== undefined) this.pcmCache.delete(oldest);
    }
  }

  private speakIos(text: string, opts: TtsOptions, forceDefaultVoice = false): void {
    if (!('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      if (opts.interrupt && (synth.speaking || synth.pending)) {
        synth.cancel();
      }
      if (synth.paused) {
        synth.resume();
      }

      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'ru-RU';
      utter.rate = Math.min(1.8, Math.max(0.8, opts.rate));
      utter.pitch = 0.96;

      let chosen: SpeechSynthesisVoice | undefined;
      if (!forceDefaultVoice) {
        const ruVoices = this.getRussianVoices();
        const allVoices = this.getVoices();
        if (opts.iosVoiceName) {
          // Match exact voiceURI first so Enhanced vs Compact with identical .name work properly
          chosen =
            ruVoices.find((v) => this.getVoiceId(v) === opts.iosVoiceName) ||
            allVoices.find((v) => this.getVoiceId(v) === opts.iosVoiceName) ||
            ruVoices.find((v) => v.name === opts.iosVoiceName) ||
            allVoices.find((v) => v.name === opts.iosVoiceName);
        }
        if (!chosen) {
          chosen = ruVoices[0];
        }
        if (chosen) {
          utter.voice = chosen;
        }
      }

      let started = false;
      let retried = false;
      const retryWithDefault = () => {
        if (retried || forceDefaultVoice || !chosen) return;
        retried = true;
        try {
          synth.cancel();
        } catch {
          // ignore
        }
        this.speakIos(text, { ...opts, interrupt: false }, true);
      };

      // iOS WebKit bug: enhanced voiceURI can silently stall without firing onstart/onerror
      const watchdog =
        !forceDefaultVoice && chosen
          ? window.setTimeout(() => {
              if (!started && !synth.speaking) {
                retryWithDefault();
              }
            }, 650)
          : null;

      const clearWatchdog = () => {
        if (watchdog !== null) window.clearTimeout(watchdog);
      };

      utter.onstart = () => {
        started = true;
        clearWatchdog();
        opts.onPlaybackChange?.(true);
      };
      utter.onend = () => {
        clearWatchdog();
        opts.onPlaybackChange?.(false);
      };
      utter.onerror = () => {
        clearWatchdog();
        opts.onPlaybackChange?.(false);
        if (!started) {
          retryWithDefault();
        }
      };

      synth.speak(utter);
      if (synth.paused) {
        synth.resume();
      }
    } catch {
      // ignore speech synthesis errors
    }
  }

  private async ensureRunningAudioContext(): Promise<AudioContext> {
    const ctx = this.getOrCreateAudioContext();
    if (!ctx) throw new Error('AudioContext unavailable');
    if (ctx.state !== 'running') {
      await ctx.resume();
    }
    return ctx;
  }

  private async playCachedFloat32(
    entry: CachedAudioEntry,
    rate: number,
    signal: AbortSignal,
    onPlaybackChange?: (playing: boolean) => void
  ): Promise<void> {
    const ctx = await this.ensureRunningAudioContext();
    if (signal.aborted) return;

    const processed =
      Math.abs(rate - 1.0) <= 0.02
        ? entry.samples
        : wsolaTimeStretchChannel(entry.samples, entry.sampleRate, rate);
    if (signal.aborted) return;

    const audioBuf = ctx.createBuffer(1, processed.length, entry.sampleRate);
    audioBuf.copyToChannel(processed as Float32Array<ArrayBuffer>, 0);

    this.stopActiveWebAudio();
    const source = ctx.createBufferSource();
    source.buffer = audioBuf;
    source.playbackRate.value = 1.0;
    source.connect(ctx.destination);
    this.activeSources.add(source);

    await new Promise<void>((resolve) => {
      const finish = () => {
        this.activeSources.delete(source);
        try {
          source.disconnect();
        } catch {
          // ignore
        }
        onPlaybackChange?.(false);
        resolve();
      };
      const onAbort = () => {
        try {
          source.stop();
        } catch {
          // ignore
        }
        finish();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      source.onended = () => {
        signal.removeEventListener('abort', onAbort);
        finish();
      };
      onPlaybackChange?.(true);
      source.start(0);
    });
  }

  /**
   * Streams raw PCM16 chunks directly from /api/tts-stream into Web Audio API
   * so the first syllable starts playing in ~1.2s instead of waiting 8-12s for the full file.
   */
  private async playStreamingPcm(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    sampleRate: number,
    rate: number,
    signal: AbortSignal,
    onPlaybackChange?: (playing: boolean) => void
  ): Promise<Float32Array | null> {
    const ctx = await this.ensureRunningAudioContext();
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
      return null;
    }

    this.stopActiveWebAudio();

    const needsStretch = Math.abs(rate - 1.0) > 0.02;
    // 100ms chunks at 1.0x for ultra-low TTFA; 360ms chunks when time-stretching for smooth WSOLA pitch preservation
    const minFlushBytes = needsStretch ? Math.round(sampleRate * 2 * 0.36) : Math.round(sampleRate * 2 * 0.1);

    let pendingChunks: Uint8Array[] = [];
    let pendingBytes = 0;
    let leftoverByte: number | null = null;
    const allRawFloatChunks: Float32Array[] = [];

    let nextPlayTime = 0;
    let firstScheduled = false;
    let lastSource: AudioBufferSourceNode | null = null;

    const scheduleChunk = (rawBytes: Uint8Array, isFinal: boolean) => {
      if (rawBytes.byteLength < 2 || signal.aborted) return;
      const rawFloat = pcm16LeBytesToFloat32(rawBytes);
      allRawFloatChunks.push(rawFloat);

      const playFloat = needsStretch
        ? wsolaTimeStretchChannel(rawFloat, sampleRate, rate)
        : rawFloat;

      // Soft 5ms fade on first/last chunk (and WSOLA seams) eliminates any click
      applyEdgeFade(playFloat, !firstScheduled || needsStretch, isFinal || needsStretch, sampleRate);

      const audioBuf = ctx.createBuffer(1, playFloat.length, sampleRate);
      audioBuf.copyToChannel(playFloat as Float32Array<ArrayBuffer>, 0);

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.playbackRate.value = 1.0;
      src.connect(ctx.destination);
      this.activeSources.add(src);
      src.onended = () => {
        this.activeSources.delete(src);
        try {
          src.disconnect();
        } catch {
          // ignore
        }
      };

      const now = ctx.currentTime;
      const startAt = nextPlayTime > now + 0.004 ? nextPlayTime : now + 0.02;
      if (!firstScheduled) {
        firstScheduled = true;
        onPlaybackChange?.(true);
      }
      src.start(startAt);
      nextPlayTime = startAt + audioBuf.duration;
      lastSource = src;
    };

    const flushPending = (isFinal: boolean) => {
      if (pendingBytes < 2) return;
      const merged = concatUint8(pendingChunks, pendingBytes);
      pendingChunks = [];
      pendingBytes = 0;

      // Keep 2-byte Int16 sample alignment across arbitrary network chunk boundaries
      if (merged.byteLength % 2 === 1) {
        leftoverByte = merged[merged.byteLength - 1];
        scheduleChunk(merged.subarray(0, merged.byteLength - 1), isFinal);
      } else {
        scheduleChunk(merged, isFinal);
      }
    };

    const onAbort = () => {
      this.stopActiveWebAudio();
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        let chunk = value;
        if (leftoverByte !== null) {
          const combined = new Uint8Array(1 + value.byteLength);
          combined[0] = leftoverByte;
          combined.set(value, 1);
          leftoverByte = null;
          chunk = combined;
        }

        pendingChunks.push(chunk);
        pendingBytes += chunk.byteLength;

        if (pendingBytes >= minFlushBytes) {
          flushPending(false);
        }
      }

      if (!signal.aborted) {
        flushPending(true);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }

    if (signal.aborted) {
      signal.removeEventListener('abort', onAbort);
      onPlaybackChange?.(false);
      return null;
    }

    if (!firstScheduled) {
      signal.removeEventListener('abort', onAbort);
      throw new Error('Empty TTS audio stream');
    }

    // Wait for the final scheduled chunk to finish playing (or abort)
    const remainingSec = Math.max(0, nextPlayTime - ctx.currentTime);
    const finalNode = lastSource as AudioBufferSourceNode | null;
    if (finalNode && remainingSec > 0.01) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(finish, Math.ceil((remainingSec + 0.15) * 1000));
        function finish() {
          window.clearTimeout(timer);
          signal.removeEventListener('abort', onWaitAbort);
          resolve();
        }
        function onWaitAbort() {
          finish();
        }
        signal.addEventListener('abort', onWaitAbort, { once: true });
        const prevEnd = finalNode.onended;
        finalNode.onended = (ev) => {
          if (typeof prevEnd === 'function') prevEnd.call(finalNode, ev);
          finish();
        };
      });
    }

    signal.removeEventListener('abort', onAbort);
    onPlaybackChange?.(false);
    return concatFloat32(allRawFloatChunks);
  }

  private async playDecodedAudio(
    encodedBytes: ArrayBuffer,
    rate: number,
    rateAlreadyApplied: boolean,
    signal: AbortSignal,
    onPlaybackChange?: (playing: boolean) => void
  ): Promise<CachedAudioEntry | null> {
    const ctx = await this.ensureRunningAudioContext();
    if (signal.aborted) return null;

    const decoded = await ctx.decodeAudioData(encodedBytes.slice(0));
    if (signal.aborted) return null;

    const rawCopy = new Float32Array(decoded.getChannelData(0));
    const bufferToPlay = rateAlreadyApplied
      ? decoded
      : timeStretchAudioBuffer(ctx, decoded, rate);
    if (signal.aborted) return null;

    this.stopActiveWebAudio();
    const source = ctx.createBufferSource();
    source.buffer = bufferToPlay;
    source.playbackRate.value = 1.0;
    source.connect(ctx.destination);
    this.activeSources.add(source);

    await new Promise<void>((resolve) => {
      const finish = () => {
        this.activeSources.delete(source);
        try {
          source.disconnect();
        } catch {
          // ignore
        }
        onPlaybackChange?.(false);
        resolve();
      };
      const onAbort = () => {
        try {
          source.stop();
        } catch {
          // ignore
        }
        finish();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      source.onended = () => {
        signal.removeEventListener('abort', onAbort);
        finish();
      };
      onPlaybackChange?.(true);
      source.start(0);
    });

    return { samples: rawCopy, sampleRate: decoded.sampleRate };
  }

  private async speakNeural(text: string, opts: TtsOptions): Promise<void> {
    if (opts.interrupt) {
      this.stopAll();
    } else if (this.neuralPlaying) {
      this.neuralQueue.push({ text, opts });
      if (this.neuralQueue.length > 3) this.neuralQueue.shift();
      return;
    }

    const controller = new AbortController();
    this.activeAbort = controller;
    this.neuralPlaying = true;

    try {
      const isWavenet = opts.engine === 'wavenet';
      const voice = isWavenet
        ? opts.wavenetVoice || 'ru-RU-Wavenet-D'
        : opts.neuralVoice || 'Charon';
      const style = opts.voiceStyle || 'dub';
      const useCloudTts = opts.serverConfig.backendAvailable && opts.serverConfig.cloudTtsAvailable;
      const cloudProvider = isWavenet ? 'wavenet' : 'chirp3';
      const cacheKey = useCloudTts
        ? `${cloudProvider}|${voice}|${opts.rate.toFixed(2)}|${text}`
        : `${voice}|${style}|${text}`;

      // 1. Instant 0ms replay from cache
      const cached = this.getCachedAudio(cacheKey);
      if (cached) {
        await this.playCachedFloat32(
          cached,
          useCloudTts ? 1.0 : opts.rate,
          controller.signal,
          opts.onPlaybackChange
        );
        return;
      }

      // 2. Primary: Google Cloud TTS MP3 (Wavenet ~0.25-0.35s or Chirp 3: HD ~0.8-1.5s, 1000 RPM)
      if (useCloudTts) {
        const res = await fetchNeuralTtsAudio({
          text,
          voice,
          provider: cloudProvider,
          style,
          rate: opts.rate,
          customApiKey: opts.customApiKey,
          serverConfig: opts.serverConfig,
          signal: controller.signal
        });
        if (controller.signal.aborted || opts.muted) return;
        const entry = await this.playDecodedAudio(
          res.buffer,
          opts.rate,
          res.rateApplied,
          controller.signal,
          opts.onPlaybackChange
        );
        if (entry && !controller.signal.aborted) {
          this.putCachedAudio(cacheKey, entry);
        }
        return;
      }

      // 3. Secondary: Real-time PCM streaming via Gemini TTS (/api/tts-stream)
      if (opts.serverConfig.backendAvailable && opts.serverConfig.streamingTtsAvailable) {
        const { reader, sampleRate } = await openNeuralTtsStream({
          text,
          voice,
          style,
          customApiKey: opts.customApiKey,
          serverConfig: opts.serverConfig,
          signal: controller.signal
        });
        const fullSamples = await this.playStreamingPcm(
          reader,
          sampleRate,
          opts.rate,
          controller.signal,
          opts.onPlaybackChange
        );
        if (fullSamples && fullSamples.length > 0 && !controller.signal.aborted) {
          this.putCachedAudio(cacheKey, { samples: fullSamples, sampleRate });
        }
        return;
      }

      // 4. Fallback: non-streaming audio
      const res = await fetchNeuralTtsAudio({
        text,
        voice,
        style,
        rate: opts.rate,
        customApiKey: opts.customApiKey,
        serverConfig: opts.serverConfig,
        signal: controller.signal
      });
      if (controller.signal.aborted || opts.muted) return;

      const entry = await this.playDecodedAudio(
        res.buffer,
        opts.rate,
        res.rateApplied,
        controller.signal,
        opts.onPlaybackChange
      );
      if (entry && !controller.signal.aborted) {
        this.putCachedAudio(cacheKey, entry);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        this.neuralPlaying = false;
        return;
      }
      if (err instanceof ApiError && err.code === 'NO_KEY') {
        opts.onFallbackToast?.('Для живого нейроголоса добавьте ключ Gemini — пока озвучено голосом iOS');
      } else if (err instanceof ApiError && err.status === 429) {
        opts.onFallbackToast?.('Лимит нейроголоса в минуту (429) — временно голос iOS');
      } else {
        opts.onFallbackToast?.('Нейроголос временно недоступен — голос iOS');
      }
      this.speakIos(text, opts);
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
      this.neuralPlaying = false;
      const next = this.neuralQueue.shift();
      if (next && !next.opts.muted) {
        void this.speakNeural(next.text, next.opts);
      }
    }
  }
}
