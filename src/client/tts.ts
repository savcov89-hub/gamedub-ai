import { fetchNeuralTtsWav, type ServerConfig } from './api';

export type TtsEngine = 'ios' | 'neural';

export interface TtsOptions {
  engine: TtsEngine;
  iosVoiceName: string;
  neuralVoice: string;
  rate: number;
  interrupt: boolean;
  muted: boolean;
  customApiKey: string;
  serverConfig: ServerConfig;
  onFallbackToast?: (msg: string) => void;
}

// Tiny valid 1-sample silent WAV data URI for unlocking HTMLAudioElement on iOS Safari
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

export class SpeechController {
  private cachedVoices: SpeechSynthesisVoice[] = [];
  private audioEl: HTMLAudioElement | null = null;
  private currentBlobUrl: string | null = null;
  private activeAbort: AbortController | null = null;
  private neuralQueue: Array<{ text: string; opts: TtsOptions }> = [];
  private neuralPlaying = false;

  getVoices(): SpeechSynthesisVoice[] {
    if (!('speechSynthesis' in window)) return [];
    const list = window.speechSynthesis.getVoices() || [];
    if (list.length) this.cachedVoices = list;
    return this.cachedVoices;
  }

  getRussianVoices(): SpeechSynthesisVoice[] {
    const all = this.getVoices();
    const ru = all.filter((v) => (v.lang || '').toLowerCase().startsWith('ru'));
    // Prefer enhanced/premium voices first on iOS
    ru.sort((a, b) => {
      const score = (v: SpeechSynthesisVoice) =>
        (/enhanced|premium|siri|milena|katya/i.test(v.name) ? 2 : 0) + (v.localService ? 1 : 0);
      return score(b) - score(a);
    });
    return ru.length ? ru : all;
  }

  /**
   * Must be called synchronously inside a user tap/click handler on iOS Safari.
   * Unlocks both window.speechSynthesis and a reusable HTMLAudioElement for neural TTS.
   */
  unlockIosAudio(): void {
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

    try {
      if (!this.audioEl) {
        this.audioEl = new Audio();
        this.audioEl.preload = 'auto';
        this.audioEl.setAttribute('playsinline', 'true');
      }
      this.audioEl.src = SILENT_WAV_DATA_URI;
      this.audioEl.volume = 0.01;
      const playPromise = this.audioEl.play();
      if (playPromise) {
        playPromise
          .then(() => {
            if (this.audioEl) {
              this.audioEl.pause();
              this.audioEl.currentTime = 0;
              this.audioEl.volume = 1.0;
            }
          })
          .catch(() => {
            if (this.audioEl) this.audioEl.volume = 1.0;
          });
      }
    } catch {
      // ignore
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
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
      } catch {
        // ignore
      }
    }
    this.neuralPlaying = false;
    this.revokeBlobUrl();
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

  private speakIos(text: string, opts: TtsOptions): void {
    if (!('speechSynthesis' in window)) return;
    try {
      if (opts.interrupt) {
        window.speechSynthesis.cancel();
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'ru-RU';
      utter.rate = Math.min(1.8, Math.max(0.8, opts.rate));
      utter.pitch = 1.0;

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
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore speech synthesis errors
    }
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
      const wavBlob = await fetchNeuralTtsWav({
        text,
        voice: opts.neuralVoice || 'Kore',
        customApiKey: opts.customApiKey,
        serverConfig: opts.serverConfig,
        signal: controller.signal
      });

      if (controller.signal.aborted || opts.muted) {
        this.neuralPlaying = false;
        return;
      }

      if (!this.audioEl) {
        this.audioEl = new Audio();
        this.audioEl.setAttribute('playsinline', 'true');
      }

      this.revokeBlobUrl();
      this.currentBlobUrl = URL.createObjectURL(wavBlob);
      const audio = this.audioEl;
      audio.src = this.currentBlobUrl;
      audio.volume = 1.0;
      audio.playbackRate = Math.min(1.6, Math.max(0.8, opts.rate));

      await new Promise<void>((resolve, reject) => {
        const onEnded = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error('Audio playback failed'));
        };
        const cleanup = () => {
          audio.removeEventListener('ended', onEnded);
          audio.removeEventListener('error', onError);
        };
        audio.addEventListener('ended', onEnded);
        audio.addEventListener('error', onError);

        const p = audio.play();
        if (p) {
          p.catch((e) => {
            cleanup();
            reject(e);
          });
        }
      });
    } catch (err) {
      if (controller.signal.aborted) {
        this.neuralPlaying = false;
        return;
      }
      // Graceful fallback to instant iOS speech if neural voice fails
      opts.onFallbackToast?.('Нейроголос недоступен — озвучено голосом iOS');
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

  private revokeBlobUrl(): void {
    if (this.currentBlobUrl) {
      URL.revokeObjectURL(this.currentBlobUrl);
      this.currentBlobUrl = null;
    }
  }
}
