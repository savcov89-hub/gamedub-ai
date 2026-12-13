export interface DemoSubtitleLine {
  en: string;
  ru: string;
}

export const DEMO_LINES: DemoSubtitleLine[] = [
  {
    en: "Hey! Get out of the road, I'm late for the job!",
    ru: "Эй! С дороги, я опаздываю на дело!"
  },
  {
    en: "Easy, Lucia. Police chopper is sweeping the avenue.",
    ru: "Спокойно, Люсия. Полицейский вертолёт прочёсывает проспект."
  },
  {
    en: "Cut into the alley on the left before they box us in!",
    ru: "Сворачивай в переулок налево, пока нас не зажали!"
  },
  {
    en: "Hold on tight, Jason — this turn is gonna be rough.",
    ru: "Держись крепче, Джейсон — поворот будет жёстким."
  },
  {
    en: "We lost 'em! Meet me at the Vice Beach motel in ten.",
    ru: "Оторвались! Встречаемся у мотеля на Вайс-Бич через десять минут."
  },
  {
    en: "Don't trust anyone in this town. Keep your head down.",
    ru: "Никому в этом городе не верь. Не высовывайся."
  }
];

export class DemoTvRenderer {
  private animId: number | null = null;
  private index = 0;
  private lastSwitch = 0;
  private mode: 'en_ru' | 'ru_only' = 'en_ru';
  private active = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly container: HTMLElement
  ) {}

  setMode(mode: 'en_ru' | 'ru_only'): void {
    this.mode = mode;
  }

  getCurrentLine(): DemoSubtitleLine {
    return DEMO_LINES[this.index];
  }

  nextLine(): void {
    this.index = (this.index + 1) % DEMO_LINES.length;
    this.lastSwitch = performance.now();
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.lastSwitch = performance.now();
    this.animId = requestAnimationFrame(this.draw);
  }

  stop(): void {
    this.active = false;
    if (this.animId !== null) {
      cancelAnimationFrame(this.animId);
      this.animId = null;
    }
  }

  private readonly draw = (now: number): void => {
    if (!this.active) return;

    const rect = this.container.getBoundingClientRect();
    const w = Math.max(480, Math.round((rect.width || 360) * 2));
    const h = Math.max(300, Math.round((rect.height || 225) * 2));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;

    if (!this.lastSwitch) this.lastSwitch = now;
    if (now - this.lastSwitch > 5200) {
      this.index = (this.index + 1) % DEMO_LINES.length;
      this.lastSwitch = now;
    }

    // Upper 62%: animated Vice City sunset highway scene
    const sceneBottom = Math.round(h * 0.62);
    const skyGrad = ctx.createLinearGradient(0, 0, 0, sceneBottom);
    skyGrad.addColorStop(0, '#0f0724');
    skyGrad.addColorStop(0.55, '#3b1557');
    skyGrad.addColorStop(0.85, '#9d2d6e');
    skyGrad.addColorStop(1, '#1a152e');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, sceneBottom);

    // Neon sun
    const sunY = sceneBottom * 0.66;
    const sunR = Math.round(w * 0.085);
    const sunGrad = ctx.createLinearGradient(0, sunY - sunR, 0, sunY + sunR);
    sunGrad.addColorStop(0, '#fde047');
    sunGrad.addColorStop(0.6, '#fb7185');
    sunGrad.addColorStop(1, '#c026d3');
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(w * 0.5, sunY, sunR, 0, Math.PI * 2);
    ctx.fill();

    // Horizon line & road
    const horizon = sceneBottom * 0.68;
    ctx.strokeStyle = 'rgba(236, 72, 153, 0.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, horizon);
    ctx.lineTo(w, horizon);
    ctx.stroke();

    ctx.fillStyle = '#151828';
    ctx.beginPath();
    ctx.moveTo(w * 0.42, horizon);
    ctx.lineTo(w * 0.58, horizon);
    ctx.lineTo(w * 0.85, sceneBottom);
    ctx.lineTo(w * 0.15, sceneBottom);
    ctx.closePath();
    ctx.fill();

    // Animated center lane dashes (kept strictly above y=62% so ROI change detector stays quiet!)
    const t = (now * 0.0012) % 1;
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 4;
    for (let i = 0; i < 4; i++) {
      const p1 = (i + t) / 4;
      const p2 = Math.min(1, p1 + 0.12);
      const y1 = horizon + (sceneBottom - horizon) * (p1 * p1);
      const y2 = horizon + (sceneBottom - horizon) * (p2 * p2);
      ctx.beginPath();
      ctx.moveTo(w * 0.5, y1);
      ctx.lineTo(w * 0.5, y2);
      ctx.stroke();
    }

    // Mini-map HUD mock (top-left)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(18, 44, 82, 46);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 2;
    ctx.strokeRect(18, 44, 82, 46);
    ctx.fillStyle = '#22d3ee';
    ctx.beginPath();
    ctx.arc(59, 67, 4, 0, Math.PI * 2);
    ctx.fill();

    // Lower 38%: stable dark letterbox/backing so the 16x8 ROI change detector
    // ONLY fires when the subtitle text actually changes!
    ctx.fillStyle = '#090c14';
    ctx.fillRect(0, sceneBottom, w, h - sceneBottom);

    const line = DEMO_LINES[this.index];
    const subText = this.mode === 'en_ru' ? line.en : line.ru;
    const fontSize = Math.round(w * 0.036);
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const maxTextW = w * 0.72;
    const words = subText.split(' ');
    const wrapped: string[] = [];
    let cur = '';
    for (const word of words) {
      const candidate = cur ? `${cur} ${word}` : word;
      if (ctx.measureText(candidate).width > maxTextW && cur) {
        wrapped.push(cur);
        cur = word;
      } else {
        cur = candidate;
      }
    }
    if (cur) wrapped.push(cur);

    const lineH = Math.round(fontSize * 1.32);
    const boxH = wrapped.length * lineH + 24;
    const boxCenterY = sceneBottom + (h - sceneBottom) * 0.5;
    const boxY = Math.round(boxCenterY - boxH / 2);

    ctx.fillStyle = '#03050a';
    ctx.fillRect(Math.round(w * 0.11), boxY, Math.round(w * 0.78), boxH);

    ctx.fillStyle = '#ffffff';
    wrapped.forEach((ln, idx) => {
      const ly = boxY + 12 + lineH * (idx + 0.5);
      ctx.fillText(ln, w * 0.5, ly);
    });

    this.animId = requestAnimationFrame(this.draw);
  };
}
