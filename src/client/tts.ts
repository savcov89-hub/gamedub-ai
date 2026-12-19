import { ApiError, fetchNeuralTtsWav, type ServerConfig, type VoiceStyleId } from './api';
import { timeStretchAudioBuffer } from './timeStretch';

export type TtsEngine = 'ios' | 'neural';

export interface TtsOptions {
  engine: TtsEngine;
  iosVoiceName: string;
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

const MAX_TTS_CACHE = 20;

type WindowWithWebkitAudio = Window & {
  webkitAudioContext?: typeof AudioContext;
};

export class SpeechController {
  private cachedVoices: SpeechSynthesisVoice[] = [];
  private audioCtx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeAbort: AbortController | null = null;
  private neuralQueue: Array<{ text: string; opts: TtsOptions }> = [];
  private neuralPlaying = false;
  private wavCache = new Map<string, ArrayBuffer>();

  getVoices(): SpeechSynthesisVoice[] {
    if (!('speechSynthesis' in window)) return [];
    const list = window.speechSynthesis.getVoices() || [];
    if (list.length) this.cachedVoices = list;
    return this.cachedVoices;
  }

  getRussianVoices(): SpeechSynthesisVoice[] {
    const all = this.getVoices();
    const ru = all.filter((v) => (v.lang || '').toLowerCase().startsWith('ru'));
    // Prefer Siri / Premium / Enhanced voices first on iOS & macOS
    ru.sort((a, b) => {
      const score = (v: SpeechSynthesisVoice) => {
        let s = 0;
        if (/siri/i.test(v.name)) s += 5;
        if (/premium/i.test(v.name)) s += 4;
        if (/enhanced|улучшен/i.test(v.name)) s += 3;
        if (/milena|katya|yuri|милена|катя|юрий/i.test(v.name)) s += 2;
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
  unlockIosAudio(): void {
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

    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const silent = new SpeechSynthesisUtterance(' ');
        silent.lang = 'ru-RU';
        silent.volume = 0;
        silent.rate = 1.0;
        window.speechSynthesis.speak(silent);
      } catch {
        // ignore iOS restrictions
      }
    }
  }

  private stopActiveWebAudio(): void {
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // already stopped
      }
      this.activeSource = null;
    }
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

    if (opts.engine === 'neural') {
      void this.speakNeural(clean, opts);
    } else {
      this.speakIos(clean, opts);
    }
  }

  private getCachedWav(key: string): ArrayBuffer | undefined {
    const hit = this.wavCache.get(key);
    if (!hit) return undefined;
    this.wavCache.delete(key);
    this.wavCache.set(key, hit);
    return hit;
  }

  private putCachedWav(key: string, buf: ArrayBuffer): void {
    if (this.wavCache.has(key)) this.wavCache.delete(key);
    this.wavCache.set(key, buf);
    if (this.wavCache.size > MAX_TTS_CACHE) {
      const oldest = this.wavCache.keys().next().value;
      if (oldest !== undefined) this.wavCache.delete(oldest);
    }
  }

  private speakIos(text: string, opts: TtsOptions): void {
    if (!('speechSynthesis' in window)) return;
    try {
      if (opts.interrupt) {
        window.speechSynthesis.cancel();
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'ru-RU';
      utter.rate = Math.min(1.8, Math.max(0.8, opts.rate));
      utter.pitch = 0.96;

      const voices = this.getVoices();
      let chosen: SpeechSynthesisVoice | undefined;
      if (opts.iosVoiceName) {
        chosen = voices.find((v) => v.name === opts.iosVoiceName);
      }
      if (!chosen) {
        chosen = this.getRussianVoices()[0];
      }
      if (chosen) {
        utter.voice = chosen;
      }
      utter.onstart = () => opts.onPlaybackChange?.(true);
      utter.onend = () => opts.onPlaybackChange?.(false);
      utter.onerror = () => opts.onPlaybackChange?.(false);
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore speech synthesis errors
    }
  }

  private async playWavWithWebAudio(
    wavBytes: ArrayBuffer,
    rate: number,
    signal: AbortSignal,
    onPlaybackChange?: (playing: boolean) => void
  ): Promise<void> {
    const ctx = this.getOrCreateAudioContext();
    if (!ctx) {
      throw new Error('AudioContext unavailable');
    }
    if (ctx.state !== 'running') {
      await ctx.resume();
    }
    if (signal.aborted) return;

    // decodeAudioData detaches the passed ArrayBuffer, so pass a fresh copy
    const decoded = await ctx.decodeAudioData(wavBytes.slice(0));
    if (signal.aborted) return;

    // Stretch duration without changing voice pitch (AudioBufferSourceNode.playbackRate shifts pitch!)
    const stretched = timeStretchAudioBuffer(ctx, decoded, rate);
    if (signal.aborted) return;

    this.stopActiveWebAudio();

    const source = ctx.createBufferSource();
    source.buffer = stretched;
    source.playbackRate.value = 1.0;
    source.connect(ctx.destination);
    this.activeSource = source;

    await new Promise<void>((resolve) => {
      const finish = () => {
        if (this.activeSource === source) {
          this.activeSource = null;
        }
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
      const voice = opts.neuralVoice || 'Algieba';
      const style = opts.voiceStyle || 'dub';
      const cacheKey = `${voice}|${style}|${text}`;

      let wavBytes = this.getCachedWav(cacheKey);
      if (!wavBytes) {
        let wavBlob: Blob;
        try {
          wavBlob = await fetchNeuralTtsWav({
            text,
            voice,
            style,
            customApiKey: opts.customApiKey,
            serverConfig: opts.serverConfig,
            signal: controller.signal
          });
        } catch (firstErr) {
          // One brief automatic retry on transient 429 / 5xx before falling back
          if (
            controller.signal.aborted ||
            (firstErr instanceof ApiError && (firstErr.code === 'NO_KEY' || firstErr.code === 'AUTH'))
          ) {
            throw firstErr;
          }
          await new Promise((r) => setTimeout(r, 700));
          if (controller.signal.aborted) return;
          wavBlob = await fetchNeuralTtsWav({
            text,
            voice,
            style,
            customApiKey: opts.customApiKey,
            serverConfig: opts.serverConfig,
            signal: controller.signal
          });
        }
        wavBytes = await wavBlob.arrayBuffer();
        this.putCachedWav(cacheKey, wavBytes);
      }

      if (controller.signal.aborted || opts.muted) {
        this.neuralPlaying = false;
        return;
      }

      await this.playWavWithWebAudio(wavBytes, opts.rate, controller.signal, opts.onPlaybackChange);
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
