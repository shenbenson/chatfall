import { LaneAllocator } from './lanes';
import { Priority, type LiveHandle, type Prepared, type Source } from './pipeline';
import { areaBands, type Settings } from '../shared/settings';

export const POOL_SIZE = 150;
const MAX_ANIMATED_ON_SCREEN = 30;
const EMOTE_HEIGHT_EM = 1.3;
const LINE_HEIGHT = 1.5;
const CONTROLS_HEIGHT = 52;

/** What the engine and tests need from the renderer. */
export interface Renderer {
  readonly onScreen: number;
  animatedAllowance(): number;
  spawn(batch: Prepared[], now: number): (LiveHandle | null)[];
  removeSource(match: (source: Source) => boolean): number;
  pause(): void;
  resume(pausedMs: number): void;
  clear(): void;
  applySettings(settings: Settings): void;
}

export interface ImageSize {
  aspect: number;
}

class Bubble implements LiveHandle {
  readonly el = document.createElement('div');
  readonly name = document.createElement('span');
  readonly count = document.createElement('span');
  readonly body = document.createElement('span');
  animation: Animation | null = null;
  sources: Source[] = [];
  animatedEmotes = 0;
  live = false;

  constructor() {
    this.el.className = 'tpd-item';
    this.name.className = 'tpd-name';
    this.count.className = 'tpd-count';
    this.el.append(this.name, this.body, this.count);
  }

  isLive(): boolean {
    return this.live;
  }

  addSource(source: Source): void {
    this.sources.push(source);
    this.renderCount();
  }

  renderCount(): void {
    this.count.textContent = this.sources.length > 1 ? `×${this.sources.length}` : '';
  }
}

/**
 * Pooled DOM renderer. Every moving comment is a compositor-driven WAAPI transform, so nothing
 * here runs per frame: the only main-thread work is filling, measuring and starting at spawn.
 */
export class Overlay implements Renderer {
  readonly root = document.createElement('div');
  private free: Bubble[] = [];
  private bubbles: Bubble[] = [];
  private spans: HTMLSpanElement[] = [];
  private images: HTMLImageElement[] = [];
  private lanes = new LaneAllocator();
  private laneTops: number[] = [];
  private width = 0;
  private height = 0;
  private fontPx = 24;
  private paused = false;
  private live = 0;
  private animatedLive = 0;
  private resizeObserver: ResizeObserver;

  constructor(
    private settings: Settings,
    private imageSize: (url: string) => ImageSize | null,
  ) {
    this.root.className = 'tpd-overlay';
    for (let i = 0; i < POOL_SIZE; i++) {
      const bubble = new Bubble();
      this.bubbles.push(bubble);
      this.free.push(bubble);
      this.root.append(bubble.el);
    }
    this.resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[entries.length - 1]?.contentRect;
      if (rect) this.resize(rect.width, rect.height);
    });
    this.resizeObserver.observe(this.root);
    this.applySettings(settings);
  }

  get onScreen(): number {
    return this.live;
  }

  animatedAllowance(): number {
    return MAX_ANIMATED_ON_SCREEN - this.animatedLive;
  }

  applySettings(settings: Settings): void {
    // Laying out resets the lanes, so settings that don't move them mustn't trigger it.
    const moved =
      settings.fontSize !== this.settings.fontSize ||
      settings.area !== this.settings.area ||
      settings.avoidCenter !== this.settings.avoidCenter;
    this.settings = settings;
    this.root.style.opacity = String(settings.opacity);
    if (moved) this.layoutLanes();
  }

  /** ResizeObserver doesn't report on a page that isn't rendering, so mounting measures directly. */
  measure(): void {
    const rect = this.root.getBoundingClientRect();
    this.resize(rect.width, rect.height);
  }

  private resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.layoutLanes();
  }

  private layoutLanes(): void {
    const scale = Math.min(1.4, Math.max(0.7, (this.height || 1080) / 1080));
    this.fontPx = Math.round(this.settings.fontSize * scale);
    this.root.style.fontSize = `${this.fontPx}px`;
    const lineHeight = Math.round(this.fontPx * LINE_HEIGHT);
    const tops: number[] = [];
    for (const [from, to] of areaBands(this.settings)) {
      // The bottom strip belongs to Twitch's controls.
      const end = this.height * to - lineHeight - (to === 1 ? CONTROLS_HEIGHT : 0);
      for (let y = this.height * from + (from === 0 ? 8 : 0); y <= end; y += lineHeight) tops.push(Math.round(y));
    }
    // A narrow area on a small player still gets one lane rather than silently showing nothing.
    if (!tops.length && this.height) tops.push(8);
    this.laneTops = tops;
    this.lanes.configure(tops.length);
    this.lanes.reset();
  }

  /** Fills, then measures, then animates, so one batch costs one layout rather than one per comment. */
  spawn(batch: Prepared[], now: number): (LiveHandle | null)[] {
    const results: (LiveHandle | null)[] = new Array(batch.length).fill(null);
    if (!this.width || !this.laneTops.length) return results;

    const filled: (Bubble | null)[] = batch.map((prepared) => {
      const bubble = this.free.pop();
      if (bubble) this.fill(bubble, prepared);
      return bubble ?? null;
    });
    const widths = filled.map((bubble) => (bubble ? bubble.el.offsetWidth : 0));

    const duration = this.settings.duration * 1000;
    // Room for a ×N badge that sits past the tail, which is why badges never change a comment's width.
    const gap = this.fontPx * 2.5;
    for (let i = 0; i < batch.length; i++) {
      const bubble = filled[i];
      if (!bubble) continue;
      const width = widths[i]!;
      const lane = this.lanes.allocate(now, width, this.width, duration, gap);
      if (lane < 0) {
        this.release(bubble);
        continue;
      }
      bubble.sources = batch[i]!.sources;
      bubble.renderCount();
      bubble.live = true;
      bubble.el.style.top = `${this.laneTops[lane]}px`;
      bubble.el.style.visibility = 'visible';
      this.live++;
      this.animatedLive += bubble.animatedEmotes;
      const animation = bubble.el.animate(
        [
          { transform: `translate3d(${this.width}px,0,0)` },
          { transform: `translate3d(${-width}px,0,0)` },
        ],
        { duration, easing: 'linear' },
      );
      if (this.paused) animation.pause();
      animation.onfinish = () => this.retire(bubble);
      bubble.animation = animation;
      results[i] = bubble;
    }
    return results;
  }

  private fill(bubble: Bubble, prepared: Prepared): void {
    const { message, segments } = prepared;
    const { showNames, userColors, highlights } = this.settings;
    bubble.name.textContent = showNames ? `${message.displayName}: ` : '';
    bubble.name.style.color = showNames && userColors ? message.color : '';
    let className = highlights && message.kind !== 'normal' ? `tpd-item tpd-${message.kind}` : 'tpd-item';
    if (prepared.priority === Priority.Own) className += ' tpd-own';
    bubble.el.className = className;
    bubble.body.style.fontStyle = message.isAction ? 'italic' : '';
    let animated = 0;
    let previousWasEmote = false;
    for (const segment of segments) {
      const size = segment.type === 'emote' ? this.imageSize(segment.url) : null;
      if (segment.type === 'emote' && size) {
        const img = this.images.pop() ?? document.createElement('img');
        const width = size.aspect * EMOTE_HEIGHT_EM;
        img.className = 'tpd-emote';
        img.alt = segment.name;
        img.style.width = `${width}em`;
        img.style.marginLeft = segment.zeroWidth && previousWasEmote ? `${-width}em` : '';
        img.src = segment.url;
        bubble.body.append(img);
        if (segment.animated) animated++;
        previousWasEmote = true;
      } else {
        const span = this.spans.pop() ?? document.createElement('span');
        span.textContent = segment.type === 'text' ? segment.text : segment.name;
        bubble.body.append(span);
        previousWasEmote = false;
      }
    }
    bubble.animatedEmotes = animated;
  }

  /** Removes a comment from the screen and returns its bubble to the pool. */
  private retire(bubble: Bubble): void {
    if (!bubble.live) return;
    bubble.live = false;
    this.live--;
    this.animatedLive -= bubble.animatedEmotes;
    if (bubble.animation) {
      bubble.animation.onfinish = null;
      bubble.animation.cancel();
      bubble.animation = null;
    }
    this.release(bubble);
  }

  private release(bubble: Bubble): void {
    bubble.el.style.visibility = 'hidden';
    bubble.sources = [];
    bubble.count.textContent = '';
    bubble.animatedEmotes = 0;
    const body = bubble.body;
    while (body.lastChild) {
      const child = body.lastChild as HTMLElement;
      body.removeChild(child);
      if (child instanceof HTMLImageElement) {
        child.removeAttribute('src');
        this.images.push(child);
      } else {
        this.spans.push(child as HTMLSpanElement);
      }
    }
    this.free.push(bubble);
  }

  /** Takes matching sources off every comment. Returns how many comments left the screen. */
  removeSource(match: (source: Source) => boolean): number {
    let removed = 0;
    for (const bubble of this.bubbles) {
      if (!bubble.live) continue;
      const kept = bubble.sources.filter((source) => !match(source));
      if (kept.length === bubble.sources.length) continue;
      removed += bubble.sources.length - kept.length;
      bubble.sources = kept;
      if (kept.length === 0) this.retire(bubble);
      else bubble.renderCount();
    }
    return removed;
  }

  pause(): void {
    this.paused = true;
    for (const bubble of this.bubbles) bubble.animation?.pause();
  }

  resume(pausedMs: number): void {
    this.paused = false;
    this.lanes.shift(pausedMs);
    for (const bubble of this.bubbles) bubble.animation?.play();
  }

  clear(): void {
    for (const bubble of this.bubbles) this.retire(bubble);
    this.lanes.reset();
  }

  destroy(): void {
    this.clear();
    this.resizeObserver.disconnect();
    this.root.remove();
  }
}
