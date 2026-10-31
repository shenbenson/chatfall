import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Engine } from '../src/core/engine';
import { parseLine, type ChatMessage } from '../src/core/irc';
import { LaneAllocator } from '../src/core/lanes';
import type { Renderer } from '../src/core/overlay';
import { Pipeline, type LiveHandle, type Prepared } from '../src/core/pipeline';
import { buildSegments } from '../src/core/segments';
import { Stats } from '../src/core/stats';
import { dedupKey, displayWidth } from '../src/core/text';
import { activePreset, areaBands, DEFAULTS, PRESETS, sanitize, type Settings } from '../src/shared/settings';
import { channelFromPath } from '../src/content/player';

const message = (text: string, overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id: Math.random().toString(),
  login: 'viewer',
  displayName: 'viewer',
  color: '',
  text,
  emotes: [],
  kind: 'normal',
  isAction: false,
  ...overrides,
});

describe('parseLine', () => {
  it('parses a PRIVMSG with tags and code point emote ranges', () => {
    const event = parseLine(
      '@color=#FF0000;display-name=Some\\sOne;emotes=25:2-6;id=abc :someone!someone@x.tmi.twitch.tv PRIVMSG #chan :😀 Kappa',
    );
    expect(event).toMatchObject({
      type: 'message',
      message: { id: 'abc', login: 'someone', displayName: 'Some One', text: '😀 Kappa', emotes: [{ id: '25', start: 2, end: 7 }] },
    });
  });

  it('unwraps /me', () => {
    const event = parseLine(':a!a@a PRIVMSG #c :\x01ACTION waves\x01');
    expect(event).toMatchObject({ message: { text: 'waves', isAction: true } });
  });

  it('parses moderation events', () => {
    expect(parseLine('@target-msg-id=m1 :tmi.twitch.tv CLEARMSG #c :bad')).toEqual({ type: 'deleteMessage', id: 'm1' });
    expect(parseLine('@room-id=1 :tmi.twitch.tv CLEARCHAT #c :BadUser')).toEqual({ type: 'clearUser', login: 'baduser' });
    expect(parseLine('@room-id=1 :tmi.twitch.tv CLEARCHAT #c')).toEqual({ type: 'clearChat' });
  });

  it('handles ROOMSTATE, PING and RECONNECT', () => {
    expect(parseLine('@room-id=42 :tmi.twitch.tv ROOMSTATE #c')).toEqual({ type: 'room', roomId: '42' });
    expect(parseLine('PING :tmi.twitch.tv')).toEqual({ type: 'ping', payload: 'tmi.twitch.tv' });
    expect(parseLine(':tmi.twitch.tv RECONNECT')).toEqual({ type: 'reconnect' });
  });

  it('only shows sub notices that carry a user message', () => {
    expect(parseLine('@msg-id=resub;login=a :tmi.twitch.tv USERNOTICE #c')).toBeNull();
    expect(parseLine('@msg-id=raid;login=a :tmi.twitch.tv USERNOTICE #c :hi')).toBeNull();
    expect(parseLine('@msg-id=resub;login=a :tmi.twitch.tv USERNOTICE #c :hi')).toMatchObject({ message: { kind: 'sub', text: 'hi' } });
  });

  it('flags highlights, bits and first messages', () => {
    expect(parseLine('@msg-id=highlighted-message :a!a@a PRIVMSG #c :x')).toMatchObject({ message: { kind: 'highlighted' } });
    expect(parseLine('@bits=100 :a!a@a PRIVMSG #c :x')).toMatchObject({ message: { kind: 'bits' } });
    expect(parseLine('@first-msg=1 :a!a@a PRIVMSG #c :x')).toMatchObject({ message: { kind: 'first' } });
  });
});

describe('text', () => {
  it('counts CJK as wide so short CJK reactions pass the length filter', () => {
    expect(displayWidth('草')).toBe(2);
    expect(displayWidth('k')).toBe(1);
    expect(displayWidth('a b')).toBe(2);
  });

  it('clusters variants of the same reaction', () => {
    expect(dedupKey('LUL LUL LUL')).toBe(dedupKey('lul'));
    expect(dedupKey('哈哈哈哈')).toBe(dedupKey('哈'));
    expect(dedupKey('hahaha')).toBe(dedupKey('HAHA'));
    expect(dedupKey('LETS GOOOOO')).toBe(dedupKey('lets go'));
    expect(dedupKey('different message')).not.toBe(dedupKey('another message'));
  });
});

describe('buildSegments', () => {
  const lookup = (name: string) =>
    name === 'catJAM'
      ? { url: 'anim', staticUrl: 'still', animated: true, zeroWidth: false }
      : undefined;

  it('splits on code points when emotes follow an emoji', () => {
    const segments = buildSegments('😀 Kappa hi', [{ id: '25', start: 2, end: 7 }], lookup, 'all');
    expect(segments.map((s) => (s.type === 'text' ? s.text : `[${s.name}]`))).toEqual(['😀 ', '[Kappa]', ' hi']);
  });

  it('resolves third-party emotes and respects static mode', () => {
    const [emote] = buildSegments('catJAM', [], lookup, 'static');
    expect(emote).toMatchObject({ type: 'emote', url: 'still', animated: false });
  });

  it('limits animated emotes per message in limited mode', () => {
    const segments = buildSegments('catJAM catJAM catJAM', [], lookup, 'limited');
    const urls = segments.flatMap((s) => (s.type === 'emote' ? [s.url] : []));
    expect(urls).toEqual(['anim', 'anim', 'still']);
  });

  it('truncates very long text', () => {
    const [segment] = buildSegments('x'.repeat(500), [], lookup, 'all');
    expect(segment!.type === 'text' && Array.from(segment!.text).length).toBe(121);
  });
});

describe('LaneAllocator', () => {
  const W = 1000;
  const D = 10_000;

  it('blocks a lane until the previous tail has entered with a gap', () => {
    const lanes = new LaneAllocator();
    lanes.configure(1);
    expect(lanes.allocate(0, 100, W, D, 20)).toBe(0);
    expect(lanes.allocate(100, 100, W, D, 20)).toBe(-1);
    // Speed is 0.11 px/ms, so 120px of travel takes about 1091ms.
    expect(lanes.allocate(1100, 100, W, D, 20)).toBe(0);
  });

  it('never lets a faster comment catch the one ahead', () => {
    const lanes = new LaneAllocator();
    lanes.configure(1);
    lanes.allocate(0, 50, W, D, 0);
    // A long comment moves faster. At t=2000 it would reach the left edge at 2000 + 1000/0.3
    // = 5333, long before the first comment exits at 10000.
    expect(lanes.allocate(2000, 2000, W, D, 0)).toBe(-1);
    // Same-width comments have equal speed and can follow closely.
    expect(lanes.allocate(2000, 50, W, D, 0)).toBe(0);
  });

  it('matches a brute-force collision check on random traffic', () => {
    const lanes = new LaneAllocator();
    lanes.configure(4);
    const placed: { lane: number; t: number; w: number }[] = [];
    let seed = 7;
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    let t = 0;
    for (let i = 0; i < 2000; i++) {
      t += random() * 400;
      const w = 20 + random() * 900;
      const lane = lanes.allocate(t, w, W, D, 10);
      if (lane >= 0) placed.push({ lane, t, w });
    }
    expect(placed.length).toBeGreaterThan(100);
    const head = (c: { t: number; w: number }, at: number) => W - ((W + c.w) / D) * (at - c.t);
    for (let lane = 0; lane < 4; lane++) {
      const inLane = placed.filter((c) => c.lane === lane);
      for (let i = 1; i < inLane.length; i++) {
        const a = inLane[i - 1]!;
        const b = inLane[i]!;
        for (let at = b.t; at < Math.min(a.t + D, b.t + D); at += 50) {
          // a's tail must stay left of b's head, by the full gap, while both are on screen.
          expect(head(a, at) + a.w + 10).toBeLessThanOrEqual(head(b, at) + 0.001);
        }
      }
    }
  });

  it('keeps timelines correct across a pause', () => {
    const lanes = new LaneAllocator();
    lanes.configure(1);
    lanes.allocate(0, 100, W, D, 0);
    lanes.shift(60_000);
    expect(lanes.allocate(60_100, 100, W, D, 0)).toBe(-1);
  });
});

describe('Pipeline', () => {
  const settings = (patch: Partial<Settings> = {}): Settings => ({ ...DEFAULTS, ...patch });
  const pipeline = (patch: Partial<Settings> = {}, own: string | null = null) =>
    new Pipeline(settings(patch), () => undefined, own);
  const candidate = (p: Pipeline, m: ChatMessage, now = 1000): Prepared => {
    const decision = p.process(m, now);
    if (decision.action !== 'candidate') throw new Error(`expected a candidate, got ${decision.action}`);
    return decision.prepared;
  };
  const liveHandle = (): LiveHandle & { sources: unknown[] } => {
    const sources: unknown[] = [];
    return { sources, isLive: () => true, addSource: (s) => void sources.push(s) };
  };

  it('filters commands, bots, blocked users and blocked words', () => {
    const p = pipeline({ blockedUsers: ['troll'], blockedWords: ['spoiler'] });
    expect(p.process(message('!points'), 0)).toMatchObject({ reason: 'command' });
    expect(p.process(message('hello there', { login: 'nightbot' }), 0)).toMatchObject({ reason: 'bot' });
    expect(p.process(message('hello there', { login: 'troll' }), 0)).toMatchObject({ reason: 'blocked' });
    expect(p.process(message('big SPOILER ahead'), 0)).toMatchObject({ reason: 'blocked' });
  });

  it('keeps emote-only and short CJK messages by default', () => {
    const p = pipeline();
    const emote = message('Kappa', { emotes: [{ id: '25', start: 0, end: 5 }] });
    expect(p.process(emote, 0).action).toBe('candidate');
    expect(p.process(message('草'), 0).action).toBe('candidate');
    expect(p.process(message('k'), 0)).toMatchObject({ reason: 'tooShort' });
  });

  it('can hide emote-only messages', () => {
    const emote = message('Kappa', { emotes: [{ id: '25', start: 0, end: 5 }] });
    expect(pipeline({ hideEmoteOnly: true }).process(emote, 0)).toMatchObject({ reason: 'emoteOnly' });
  });

  it('merges repeats into the live comment within the window', () => {
    const p = pipeline();
    const first = candidate(p, message('LUL LUL'));
    expect(p.admit(first, 1000, 0, 150)).toBe(true);
    const handle = liveHandle();
    p.markSpawned(first, handle);
    expect(p.process(message('lul'), 2000).action).toBe('deduped');
    expect(handle.sources).toHaveLength(1);
    // Past the window it's a fresh comment again.
    expect(p.process(message('lul'), 7000).action).toBe('candidate');
  });

  it('merges repeats that arrive while the first is still decoding images', () => {
    const p = pipeline();
    const first = candidate(p, message('pog'));
    p.admit(first, 1000, 0, 150);
    expect(p.process(message('POG'), 1100).action).toBe('deduped');
    expect(first.sources).toHaveLength(2);
  });

  it('rate limits without queueing, and short messages lose access first', () => {
    const p = pipeline({ density: 4 });
    const admit = (text: string) => p.admit(candidate(p, message(text), 1000), 1000, 0, 150);
    expect(admit('a full sentence one')).toBe(true);
    expect(admit('a full sentence two')).toBe(true);
    expect(admit('a full sentence three')).toBe(true);
    // One token left of four is at the 25% line; spend it, then all are refused.
    expect(admit('a full sentence four')).toBe(true);
    expect(admit('a full sentence five')).toBe(false);
    expect(p.admit(candidate(p, message('ok'), 1125), 1125, 0, 150)).toBe(false);
  });

  it('caps concurrency, but lets highlights use the rest of the pool', () => {
    const p = pipeline({ density: 2, duration: 5 });
    expect(p.admit(candidate(p, message('normal message')), 1000, 10, 150)).toBe(false);
    expect(p.admit(candidate(p, message('sub message', { kind: 'sub' })), 1000, 10, 150)).toBe(true);
  });

  it('marks mentions of the logged-in user', () => {
    const prepared = candidate(pipeline({}, 'me'), message('hey @ME look'));
    expect(prepared.message.kind).toBe('mention');
  });

  it('lets the own message past every filter', () => {
    const p = pipeline(
      { hideEmoteOnly: true, minWidth: 10, maxWidth: 20, blockedUsers: ['me'], blockedWords: ['spoiler'] },
      'me',
    );
    const own = { login: 'me' };
    expect(p.process(message('!points', own), 0).action).toBe('candidate');
    expect(p.process(message('k', own), 0).action).toBe('candidate');
    expect(p.process(message('a spoiler that runs on for much too long', own), 0).action).toBe('candidate');
    expect(p.process(message('Kappa', { ...own, emotes: [{ id: '25', start: 0, end: 5 }] }), 0).action).toBe('candidate');
  });

  it('never merges the own message into another comment', () => {
    const p = pipeline({}, 'me');
    const first = candidate(p, message('pog'));
    p.admit(first, 1000, 0, 150);
    expect(p.process(message('pog', { login: 'me' }), 1100).action).toBe('candidate');
    expect(first.sources).toHaveLength(1);
  });

  it('admits the own message past the rate limit and the pool cap', () => {
    const p = pipeline({ density: 1 }, 'me');
    for (const text of ['a full sentence one', 'a full sentence two', 'a full sentence three']) {
      p.admit(candidate(p, message(text)), 1000, 0, 150);
    }
    expect(p.admit(candidate(p, message('another sentence')), 1000, 0, 150)).toBe(false);
    expect(p.admit(candidate(p, message('mine', { login: 'me' })), 1000, 150, 150)).toBe(true);
  });
});

describe('Engine', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const setup = (lanesFree: () => boolean) => {
    const spawned: string[] = [];
    const renderer: Renderer = {
      onScreen: 0,
      animatedAllowance: () => 30,
      spawn: (batch) =>
        batch.map((prepared) => {
          if (!lanesFree()) return null;
          spawned.push(prepared.message.text);
          return { isLive: () => true, addSource: () => undefined };
        }),
      removeSource: () => 0,
      pause: () => undefined,
      resume: () => undefined,
      clear: () => undefined,
      applySettings: () => undefined,
    };
    const images = { load: async () => true, isReady: () => true };
    const stats = new Stats();
    let now = 1000;
    const engine = new Engine(renderer, images, { ...DEFAULTS, delay: 0 }, stats, () => undefined, 'me', () => now);
    return { engine, spawned, stats, advance: (ms: number) => (now += ms) };
  };

  beforeAll(() => {
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 0));
  });
  afterAll(() => vi.unstubAllGlobals());

  it('keeps retrying the own message when no lane is free, and gives up on others', async () => {
    let free = false;
    const { engine, spawned, stats, advance } = setup(() => free);
    engine.handle({ type: 'message', message: message('someone else') });
    engine.handle({ type: 'message', message: message('mine', { login: 'me' }) });
    await wait(20);
    advance(5000);
    await wait(150);
    expect(spawned).toEqual([]);
    expect(stats.dropped).toBe(1);
    free = true;
    await wait(150);
    expect(spawned).toEqual(['mine']);
    engine.destroy();
  });

  it('shows the own message sent while paused, and ignores the rest', async () => {
    const { engine, spawned } = setup(() => true);
    engine.setPaused(true);
    engine.handle({ type: 'message', message: message('someone else') });
    engine.handle({ type: 'message', message: message('mine', { login: 'me' }) });
    await wait(150);
    expect(spawned).toEqual(['mine']);
    engine.destroy();
  });
});

describe('settings', () => {
  it('sanitizes bad input from storage and imports', () => {
    expect(sanitize({ density: 9999, area: 'nope', enabled: 'yes', blockedWords: [' Foo ', 'foo', 3, ''] })).toEqual({
      density: 40,
      blockedWords: ['foo'],
    });
    expect(sanitize(null)).toEqual({});
  });

  it('filters messages over the max length unless the limit is off', () => {
    const long = 'a'.repeat(150);
    expect(new Pipeline({ ...DEFAULTS, maxWidth: 100 }, () => undefined).process(message(long), 0)).toMatchObject({ reason: 'tooLong' });
    expect(new Pipeline({ ...DEFAULTS, maxWidth: 100 }, () => undefined).process(message('a'.repeat(100)), 0).action).toBe('candidate');
    expect(new Pipeline({ ...DEFAULTS, maxWidth: 200 }, () => undefined).process(message('a'.repeat(450)), 0).action).toBe('candidate');
  });

  it('migrates display areas saved by earlier versions', () => {
    expect(sanitize({ area: 'top' })).toEqual({ area: '50' });
    expect(sanitize({ area: 'full' })).toEqual({ area: '100' });
    expect(sanitize({ area: 'avoidCenter' })).toEqual({ area: '100', avoidCenter: true });
    expect(sanitize({ area: 'constructor' })).toEqual({});
  });

  it('turns the display area into bands of the player', () => {
    expect(areaBands({ area: '25', avoidCenter: false })).toEqual([[0, 0.25]]);
    expect(areaBands({ area: '50', avoidCenter: true })).toEqual([[0, 0.25], [0.75, 1]]);
    // The center stays clear even at full.
    expect(areaBands({ area: '100', avoidCenter: true })).toEqual([[0, 0.28], [0.72, 1]]);
  });

  it('recognizes presets', () => {
    expect(activePreset({ ...DEFAULTS, ...PRESETS.full })).toBe('full');
    expect(activePreset({ ...DEFAULTS, density: 11 })).toBeNull();
  });
});

describe('channelFromPath', () => {
  it('only matches live channel pages', () => {
    expect(channelFromPath('/xQc')).toBe('xqc');
    expect(channelFromPath('/xqc/')).toBe('xqc');
    expect(channelFromPath('/')).toBeNull();
    expect(channelFromPath('/directory')).toBeNull();
    expect(channelFromPath('/videos/123')).toBeNull();
    expect(channelFromPath('/xqc/clip/abc')).toBeNull();
  });
});
