import type { ChatMessage } from './irc';
import { buildSegments, type Segment, type ThirdPartyEmote } from './segments';
import { dedupKey, displayWidth } from './text';
import { NO_MAX_WIDTH, type Settings } from '../shared/settings';

export const KNOWN_BOTS = [
  'nightbot', 'streamelements', 'streamlabs', 'moobot', 'fossabot', 'wizebot', 'soundalerts',
  'sery_bot', 'pretzelrocks', 'kofistreambot', 'botrixoficial', 'blerp', 'commanderroot',
  'creatisbot', 'tangiabot', 'own3d', 'streamstickers', 'playwithviewersbot',
];

/** Higher survives longer under overload. */
export const enum Priority {
  Short = 0,
  Normal = 1,
  Highlight = 2,
  Own = 3,
}

const SHORT_WIDTH = 6;
const DEDUP_WINDOW_MS = 4000;
const SWEEP_INTERVAL_MS = 1000;

export interface Source {
  id: string;
  login: string;
}

/** A comment on its way to the screen. `sources` can still grow while its images decode. */
export interface Prepared {
  key: string;
  segments: Segment[];
  message: ChatMessage;
  priority: Priority;
  sources: Source[];
  expires: number;
  ready: boolean;
}

/** A comment on screen, as far as the pipeline needs to know. */
export interface LiveHandle {
  isLive(): boolean;
  addSource(source: Source): void;
}

interface DedupEntry {
  expires: number;
  pending: Prepared | null;
  live: LiveHandle | null;
}

export type DropReason = 'command' | 'bot' | 'blocked' | 'emoteOnly' | 'tooShort' | 'tooLong';

export type Decision =
  | { action: 'filtered'; reason: DropReason }
  | { action: 'deduped' }
  | { action: 'candidate'; prepared: Prepared };

export class Pipeline {
  private dedup = new Map<string, DedupEntry>();
  private lastSweep = 0;
  private blockedUsers = new Set<string>();
  private bots = new Set(KNOWN_BOTS);
  private blockedWords: string[] = [];
  private tokens = 0;
  private lastRefill = 0;

  constructor(
    private settings: Settings,
    private lookup: (name: string) => ThirdPartyEmote | undefined,
    private ownLogin: string | null = null,
  ) {
    this.applySettings(settings);
  }

  applySettings(settings: Settings): void {
    this.settings = settings;
    this.blockedUsers = new Set(settings.blockedUsers);
    this.blockedWords = settings.blockedWords;
    this.tokens = Math.min(this.tokens, this.capacity());
  }

  isOwn(message: ChatMessage): boolean {
    return message.login === this.ownLogin;
  }

  /** The viewer's own messages skip filters, merging and the rate limit: they always get a comment. */
  process(message: ChatMessage, now: number): Decision {
    const { settings } = this;
    const own = this.isOwn(message);
    const lowerText = message.text.toLowerCase();
    if (!own) {
      if (settings.hideCommands && message.text.startsWith('!')) return { action: 'filtered', reason: 'command' };
      if (this.blockedUsers.has(message.login)) return { action: 'filtered', reason: 'blocked' };
      if (settings.hideBots && this.bots.has(message.login)) return { action: 'filtered', reason: 'bot' };
      for (const word of this.blockedWords) {
        if (lowerText.includes(word)) return { action: 'filtered', reason: 'blocked' };
      }
    }

    const key = dedupKey(message.text);
    const source: Source = { id: message.id, login: message.login };
    this.sweep(now);
    const entry = this.dedup.get(key);
    if (!own && entry && entry.expires > now) {
      if (entry.pending) {
        entry.pending.sources.push(source);
        entry.expires = now + DEDUP_WINDOW_MS;
        return { action: 'deduped' };
      }
      if (entry.live?.isLive()) {
        entry.live.addSource(source);
        entry.expires = now + DEDUP_WINDOW_MS;
        return { action: 'deduped' };
      }
    }

    const segments = buildSegments(message.text, message.emotes, this.lookup, settings.animated);
    let width = 0;
    let hasText = false;
    for (const segment of segments) {
      if (segment.type === 'emote') {
        width += 2;
      } else {
        const textWidth = displayWidth(segment.text);
        width += textWidth;
        hasText ||= textWidth > 0;
      }
    }
    if (!own) {
      if (settings.hideEmoteOnly && !hasText) return { action: 'filtered', reason: 'emoteOnly' };
      if (width < settings.minWidth) return { action: 'filtered', reason: 'tooShort' };
      if (width > settings.maxWidth && settings.maxWidth < NO_MAX_WIDTH) return { action: 'filtered', reason: 'tooLong' };
    }

    const mentioned = this.ownLogin !== null && lowerText.includes(`@${this.ownLogin}`);
    if (mentioned && message.kind === 'normal') message.kind = 'mention';
    const prepared: Prepared = {
      key,
      segments,
      message,
      priority: own
        ? Priority.Own
        : message.kind !== 'normal'
          ? Priority.Highlight
          : width < SHORT_WIDTH
            ? Priority.Short
            : Priority.Normal,
      sources: [source],
      expires: 0,
      ready: false,
    };
    return { action: 'candidate', prepared };
  }

  /**
   * Token bucket. Comments never queue for tokens: a stale comment is worse than a missing one.
   * Short messages lose access first, so the last of the budget goes to real sentences.
   */
  admit(prepared: Prepared, now: number, onScreen: number, hardCap: number): boolean {
    if (prepared.priority === Priority.Own) return true;
    const capacity = this.capacity();
    this.tokens = Math.min(capacity, this.tokens + ((now - this.lastRefill) / 1000) * this.settings.density);
    this.lastRefill = now;
    const concurrentCap = Math.min(hardCap, Math.ceil(this.settings.density * this.settings.duration));
    const isHighlight = prepared.priority === Priority.Highlight;
    if (onScreen >= (isHighlight ? hardCap : concurrentCap)) return false;
    if (this.tokens < 1) return false;
    if (prepared.priority === Priority.Short && this.tokens < capacity * 0.25) return false;
    this.tokens -= 1;
    this.dedup.set(prepared.key, { expires: now + DEDUP_WINDOW_MS, pending: prepared, live: null });
    return true;
  }

  markSpawned(prepared: Prepared, handle: LiveHandle): void {
    const entry = this.dedup.get(prepared.key);
    if (entry?.pending === prepared) {
      entry.pending = null;
      entry.live = handle;
    }
  }

  forget(prepared: Prepared): void {
    if (this.dedup.get(prepared.key)?.pending === prepared) this.dedup.delete(prepared.key);
  }

  reset(): void {
    this.dedup.clear();
  }

  private capacity(): number {
    return Math.max(3, this.settings.density);
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < SWEEP_INTERVAL_MS) return;
    this.lastSweep = now;
    for (const [key, entry] of this.dedup) {
      if (entry.expires <= now) this.dedup.delete(key);
    }
  }
}
