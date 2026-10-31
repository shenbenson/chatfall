import type { ChatMessage, IrcEvent } from './irc';
import { POOL_SIZE, type Renderer } from './overlay';
import { Pipeline, Priority, type Prepared } from './pipeline';
import type { ThirdPartyEmote } from './segments';
import type { Stats } from './stats';
import type { Settings } from '../shared/settings';

export interface ImageLoader {
  /** Resolves true once decoded, false on failure or timeout. Never rejects. */
  load(url: string): Promise<boolean>;
  isReady(url: string): boolean;
}

/** How long a comment may wait for a free lane before it's too stale to show. */
const LANE_WAIT_MS = 800;
const RETRY_MS = 120;

interface Delayed {
  due: number;
  message: ChatMessage;
}

/** Ties IRC events to the screen: delay queue, per-frame batches, filters, limits, moderation. */
export class Engine {
  private pipeline: Pipeline;
  private delayed: Delayed[] = [];
  private pending: Prepared[] = [];
  private flushScheduled = false;
  private timer = 0;
  private paused = false;
  private pausedAt = 0;

  constructor(
    private renderer: Renderer,
    private images: ImageLoader,
    private settings: Settings,
    private stats: Stats,
    lookup: (name: string) => ThirdPartyEmote | undefined,
    ownLogin: string | null,
    private now: () => number = () => performance.now(),
  ) {
    this.pipeline = new Pipeline(settings, lookup, ownLogin);
  }

  handle(event: IrcEvent): void {
    switch (event.type) {
      case 'message':
        this.ingest(event.message);
        break;
      case 'deleteMessage':
        this.moderate((source) => source.id === event.id);
        break;
      case 'clearUser':
        this.moderate((source) => source.login === event.login);
        break;
      case 'clearChat':
        this.stats.moderated += this.renderer.onScreen + this.pending.length + this.delayed.length;
        this.clear();
        break;
    }
  }

  applySettings(settings: Settings): void {
    const wasEnabled = this.settings.enabled;
    this.settings = settings;
    this.pipeline.applySettings(settings);
    this.renderer.applySettings(settings);
    if (wasEnabled && !settings.enabled) this.clear();
  }

  /**
   * Comments arriving while paused are dropped, not replayed as a burst on resume. The viewer's
   * own messages are kept, and start flying on resume.
   */
  setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      this.pausedAt = this.now();
      this.delayed = this.delayed.filter(({ message }) => this.pipeline.isOwn(message));
      this.pending = this.pending.filter((prepared) => {
        if (prepared.priority === Priority.Own) return true;
        this.pipeline.forget(prepared);
        return false;
      });
      this.renderer.pause();
    } else {
      this.renderer.resume(this.now() - this.pausedAt);
    }
  }

  clear(): void {
    this.delayed = [];
    this.dropPending();
    this.pipeline.reset();
    this.renderer.clear();
  }

  destroy(): void {
    window.clearTimeout(this.timer);
    this.delayed = [];
    this.pending = [];
  }

  private dropPending(): void {
    for (const prepared of this.pending) this.pipeline.forget(prepared);
    this.pending = [];
  }

  private ingest(message: ChatMessage): void {
    this.stats.received++;
    if (!this.settings.enabled || (this.paused && !this.pipeline.isOwn(message))) {
      this.stats.ignored++;
      return;
    }
    this.delayed.push({ due: this.now() + this.settings.delay * 1000, message });
    this.schedule();
  }

  private moderate(match: (source: { id: string; login: string }) => boolean): void {
    let removed = this.renderer.removeSource(match);
    const before = this.delayed.length;
    this.delayed = this.delayed.filter(({ message }) => !match(message));
    removed += before - this.delayed.length;
    this.pending = this.pending.filter((prepared) => {
      const kept = prepared.sources.filter((source) => !match(source));
      removed += prepared.sources.length - kept.length;
      prepared.sources.splice(0, prepared.sources.length, ...kept);
      if (kept.length === 0) this.pipeline.forget(prepared);
      return kept.length > 0;
    });
    this.stats.moderated += removed;
  }

  private schedule(): void {
    if (this.flushScheduled) return;
    const head = this.delayed[0];
    const now = this.now();
    let wait = this.pending.length ? RETRY_MS : Infinity;
    if (head) wait = Math.min(wait, head.due - now);
    if (wait === Infinity) return;
    this.flushScheduled = true;
    window.clearTimeout(this.timer);
    const run = () => {
      window.clearTimeout(this.timer);
      if (!this.flushScheduled) return;
      this.flushScheduled = false;
      this.flush();
    };
    if (wait <= 16) {
      // rAF batches to the frame; the timer keeps things moving if frames stop being produced.
      requestAnimationFrame(run);
      this.timer = window.setTimeout(run, 100);
    } else {
      this.timer = window.setTimeout(run, wait);
    }
  }

  private flush(): void {
    const started = performance.now();
    const now = this.now();

    const candidates: Prepared[] = [];
    let due = 0;
    while (due < this.delayed.length && this.delayed[due]!.due <= now) {
      const decision = this.pipeline.process(this.delayed[due]!.message, now);
      if (decision.action === 'filtered') this.stats.filtered++;
      else if (decision.action === 'deduped') this.stats.deduped++;
      else candidates.push(decision.prepared);
      due++;
    }
    if (due > 0) this.delayed.splice(0, due);

    // Under overload the highest priority comments take the remaining budget.
    candidates.sort((a, b) => b.priority - a.priority);
    let inFlight = this.renderer.onScreen + this.pending.length;
    for (const prepared of candidates) {
      if (!this.pipeline.admit(prepared, now, inFlight, POOL_SIZE)) {
        this.stats.dropped++;
        continue;
      }
      inFlight++;
      prepared.expires = now + LANE_WAIT_MS;
      this.prepareImages(prepared);
      this.pending.push(prepared);
    }

    this.spawnReady(now);
    this.stats.recordBatch(performance.now() - started);
    this.schedule();
  }

  private prepareImages(prepared: Prepared): void {
    const urls: string[] = [];
    let allowance = this.renderer.animatedAllowance();
    for (const segment of prepared.segments) {
      if (segment.type !== 'emote') continue;
      if (segment.animated && allowance-- <= 0) {
        segment.animated = false;
        segment.url = segment.staticUrl;
      }
      if (!this.images.isReady(segment.url)) urls.push(segment.url);
    }
    if (urls.length === 0) {
      prepared.ready = true;
      return;
    }
    // The renderer falls back to the emote's name for anything that failed to decode in time.
    void Promise.all(urls.map((url) => this.images.load(url))).then(() => {
      prepared.ready = true;
      prepared.expires = this.now() + LANE_WAIT_MS;
      this.schedule();
    });
  }

  private spawnReady(now: number): void {
    if (this.pending.length === 0) return;
    const ready: Prepared[] = [];
    const waiting: Prepared[] = [];
    for (const prepared of this.pending) (prepared.ready ? ready : waiting).push(prepared);
    this.pending = waiting;
    if (ready.length === 0) return;
    // Lanes and pooled nodes go to the first in line, so a retried comment isn't outrun by newer ones.
    ready.sort((a, b) => b.priority - a.priority);

    const handles = this.renderer.spawn(ready, now);
    for (let i = 0; i < ready.length; i++) {
      const prepared = ready[i]!;
      const handle = handles[i];
      if (handle) {
        this.pipeline.markSpawned(prepared, handle);
        this.stats.shown++;
      } else if (prepared.priority === Priority.Own || now < prepared.expires) {
        this.pending.push(prepared);
      } else {
        this.pipeline.forget(prepared);
        this.stats.dropped++;
      }
    }
  }
}
