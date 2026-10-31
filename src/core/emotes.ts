import type { ImageLoader } from './engine';
import type { ImageSize } from './overlay';
import type { ThirdPartyEmote } from './segments';

type EmoteMap = Map<string, ThirdPartyEmote>;

const DECODE_TIMEOUT_MS = 400;
const MAX_CACHED_IMAGES = 600;

async function getJson(url: string): Promise<unknown> {
  try {
    const response = await fetch(url);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

interface BttvEmote {
  id: string;
  code: string;
  animated?: boolean;
  modifier?: boolean;
}

function addBttv(map: EmoteMap, emotes: BttvEmote[] | undefined): void {
  for (const emote of emotes ?? []) {
    const base = `https://cdn.betterttv.net/emote/${emote.id}`;
    map.set(emote.code, {
      url: `${base}/2x.webp`,
      staticUrl: `${base}/static/2x.webp`,
      animated: !!emote.animated,
      zeroWidth: !!emote.modifier,
    });
  }
}

interface FfzSet {
  emoticons?: { name: string; urls: Record<string, string>; hidden?: boolean; modifier?: boolean }[];
}

function addFfz(map: EmoteMap, sets: Record<string, FfzSet> | undefined, only?: number[]): void {
  for (const [id, set] of Object.entries(sets ?? {})) {
    if (only && !only.includes(Number(id))) continue;
    for (const emote of set.emoticons ?? []) {
      const url = emote.urls['2'] ?? emote.urls['1'];
      if (!url || emote.hidden) continue;
      map.set(emote.name, { url, staticUrl: url, animated: false, zeroWidth: !!emote.modifier });
    }
  }
}

interface SevenTvEmote {
  id: string;
  name: string;
  flags?: number;
  data?: { animated?: boolean; flags?: number; host?: { url?: string } };
}

function add7tv(map: EmoteMap, emotes: SevenTvEmote[] | undefined): void {
  for (const emote of emotes ?? []) {
    const host = emote.data?.host?.url ?? `//cdn.7tv.app/emote/${emote.id}`;
    const base = host.startsWith('//') ? `https:${host}` : host;
    map.set(emote.name, {
      url: `${base}/2x.webp`,
      staticUrl: `${base}/2x_static.webp`,
      animated: !!emote.data?.animated,
      // Bit 0 marks zero-width on both the active emote and the emote itself.
      zeroWidth: ((emote.flags ?? 0) & 1) === 1 || ((emote.data?.flags ?? 0) & 256) === 256,
    });
  }
}

let globals: Promise<EmoteMap[]> | null = null;

/** Fetched at most once per page load. Later lists win, so 7TV beats BTTV beats FFZ on a clash. */
function loadGlobals(): Promise<EmoteMap[]> {
  globals ??= (async () => {
    const [bttv, ffz, sevenTv] = await Promise.all([
      getJson('https://api.betterttv.net/3/cached/emotes/global'),
      getJson('https://api.frankerfacez.com/v1/set/global'),
      getJson('https://7tv.io/v3/emote-sets/global'),
    ]);
    const ffzMap: EmoteMap = new Map();
    const ffzData = ffz as { default_sets?: number[]; sets?: Record<string, FfzSet> } | null;
    addFfz(ffzMap, ffzData?.sets, ffzData?.default_sets);
    const bttvMap: EmoteMap = new Map();
    addBttv(bttvMap, (bttv as BttvEmote[] | null) ?? undefined);
    const sevenTvMap: EmoteMap = new Map();
    add7tv(sevenTvMap, (sevenTv as { emotes?: SevenTvEmote[] } | null)?.emotes);
    return [ffzMap, bttvMap, sevenTvMap];
  })();
  return globals;
}

async function loadChannel(roomId: string): Promise<EmoteMap[]> {
  const [bttv, ffz, sevenTv] = await Promise.all([
    getJson(`https://api.betterttv.net/3/cached/users/twitch/${roomId}`),
    getJson(`https://api.frankerfacez.com/v1/room/id/${roomId}`),
    getJson(`https://7tv.io/v3/users/twitch/${roomId}`),
  ]);
  const ffzMap: EmoteMap = new Map();
  addFfz(ffzMap, (ffz as { sets?: Record<string, FfzSet> } | null)?.sets);
  const bttvMap: EmoteMap = new Map();
  const bttvData = bttv as { channelEmotes?: BttvEmote[]; sharedEmotes?: BttvEmote[] } | null;
  addBttv(bttvMap, bttvData?.channelEmotes);
  addBttv(bttvMap, bttvData?.sharedEmotes);
  const sevenTvMap: EmoteMap = new Map();
  add7tv(sevenTvMap, (sevenTv as { emote_set?: { emotes?: SevenTvEmote[] } } | null)?.emote_set?.emotes);
  return [ffzMap, bttvMap, sevenTvMap];
}

/** One lookup table per channel. Empty until the fetches finish; a failed provider just stays empty. */
export class EmoteDirectory {
  private table: EmoteMap = new Map();
  private room: string | null = null;

  readonly lookup = (name: string): ThirdPartyEmote | undefined => this.table.get(name);

  async setRoom(roomId: string): Promise<void> {
    if (roomId === this.room) return;
    this.room = roomId;
    const [global, channel] = await Promise.all([loadGlobals(), loadChannel(roomId)]);
    if (this.room !== roomId) return;
    // Channel emotes override globals.
    this.table = new Map([...global, ...channel].flatMap((map) => [...map]));
  }
}

interface CachedImage {
  img: HTMLImageElement;
  aspect: number;
  state: 'loading' | 'ready' | 'failed';
  promise: Promise<boolean>;
}

/** Decodes each image once before first use, so comments never hitch or change width mid-flight. */
export class ImageCache implements ImageLoader {
  private cache = new Map<string, CachedImage>();

  isReady(url: string): boolean {
    const entry = this.cache.get(url);
    return !!entry && entry.state !== 'loading';
  }

  /** Null means "render the emote's name instead". */
  readonly size = (url: string): ImageSize | null => {
    const entry = this.cache.get(url);
    if (!entry || entry.state !== 'ready') return null;
    // Refresh recency, so eviction removes the least recently shown.
    this.cache.delete(url);
    this.cache.set(url, entry);
    return { aspect: entry.aspect };
  };

  load(url: string): Promise<boolean> {
    const existing = this.cache.get(url);
    if (existing) return existing.promise;

    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    const entry: CachedImage = { img, aspect: 1, state: 'loading', promise: Promise.resolve(false) };
    const decoded = img.decode().then(
      () => {
        entry.aspect = img.naturalWidth / (img.naturalHeight || 1) || 1;
        entry.state = 'ready';
        return true;
      },
      () => {
        entry.state = 'failed';
        return false;
      },
    );
    entry.promise = Promise.race([
      decoded,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), DECODE_TIMEOUT_MS)),
    ]);
    this.cache.set(url, entry);
    if (this.cache.size > MAX_CACHED_IMAGES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    return entry.promise;
  }
}
