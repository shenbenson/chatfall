/** Percent of the player's height, from the top, that comments may use. */
export type Area = '10' | '25' | '50' | '75' | '100';
export type AnimatedMode = 'all' | 'limited' | 'static';

export interface Settings {
  enabled: boolean;
  /** Maximum new comments per second. Also sets the on-screen cap. */
  density: number;
  /** Seconds a comment takes to cross the player. */
  duration: number;
  opacity: number;
  /** Font size in px at a 1080p-tall player; scales with the player. */
  fontSize: number;
  area: Area;
  /** Splits the area between the top and bottom of the player, leaving the middle clear. */
  avoidCenter: boolean;
  /** Holds chat back so it lines up with the video, in seconds. */
  delay: number;
  showNames: boolean;
  userColors: boolean;
  highlights: boolean;
  animated: AnimatedMode;
  hideCommands: boolean;
  hideBots: boolean;
  hideEmoteOnly: boolean;
  /** Minimum display width. CJK characters and emotes count as 2, so `草` still passes at 2. */
  minWidth: number;
  /** Maximum display width, counted the same way. `NO_MAX_WIDTH` turns the limit off. */
  maxWidth: number;
  blockedWords: string[];
  blockedUsers: string[];
  hotkey: string;
}

export const DEFAULTS: Settings = {
  enabled: true,
  density: 10,
  duration: 10,
  opacity: 0.9,
  fontSize: 24,
  area: '50',
  avoidCenter: false,
  delay: 0,
  showNames: false,
  userColors: false,
  highlights: true,
  animated: 'limited',
  hideCommands: true,
  hideBots: true,
  hideEmoteOnly: false,
  minWidth: 2,
  maxWidth: 100,
  blockedWords: [],
  blockedUsers: [],
  hotkey: 'Alt+D',
};

export const LIMITS = {
  density: [1, 40],
  duration: [4, 20],
  opacity: [0.2, 1],
  fontSize: [12, 48],
  delay: [0, 30],
  minWidth: [0, 20],
  maxWidth: [20, 200],
} as const;

export const NO_MAX_WIDTH = LIMITS.maxWidth[1];

export type PresetName = 'light' | 'balanced' | 'full';

export const PRESETS: Record<PresetName, Pick<Settings, 'density' | 'duration' | 'area'>> = {
  light: { density: 4, duration: 12, area: '25' },
  balanced: { density: 10, duration: 10, area: '50' },
  full: { density: 30, duration: 8, area: '100' },
};

const MAX_AVOID_CENTER_BAND = 0.28;

/** Fraction bands of the player height comments may use. */
export function areaBands({ area, avoidCenter }: Pick<Settings, 'area' | 'avoidCenter'>): [number, number][] {
  const share = Number(area) / 100;
  if (!avoidCenter) return [[0, share]];
  const band = Math.min(share / 2, MAX_AVOID_CENTER_BAND);
  return [[0, band], [1 - band, 1]];
}

export function activePreset(settings: Settings): PresetName | null {
  for (const name of Object.keys(PRESETS) as PresetName[]) {
    const preset = PRESETS[name];
    if (
      preset.density === settings.density &&
      preset.duration === settings.duration &&
      preset.area === settings.area
    ) {
      return name;
    }
  }
  return null;
}

export const AREAS: readonly Area[] = ['10', '25', '50', '75', '100'];
/** Values saved by earlier versions. */
const LEGACY_AREAS: Record<string, Area> = { top: '50', full: '100', avoidCenter: '100' };
const ANIMATED: readonly AnimatedMode[] = ['all', 'limited', 'static'];
const MAX_LIST_ITEMS = 2000;

const cleanList = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((v) => typeof v === 'string').map((v) => v.trim().toLowerCase()))]
        .filter(Boolean)
        .slice(0, MAX_LIST_ITEMS)
    : [];

/** Keeps only valid, in-range fields. Used on everything read from storage or an imported file. */
export function sanitize(input: unknown): Partial<Settings> {
  if (!input || typeof input !== 'object') return {};
  const source = input as Record<string, unknown>;
  const out: Partial<Settings> = {};
  for (const key of ['enabled', 'avoidCenter', 'showNames', 'userColors', 'highlights', 'hideCommands', 'hideBots', 'hideEmoteOnly'] as const) {
    if (typeof source[key] === 'boolean') out[key] = source[key] as boolean;
  }
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = Math.min(LIMITS[key][1], Math.max(LIMITS[key][0], value));
    }
  }
  if (AREAS.includes(source.area as Area)) out.area = source.area as Area;
  else if (typeof source.area === 'string' && Object.hasOwn(LEGACY_AREAS, source.area)) {
    out.area = LEGACY_AREAS[source.area];
    if (source.area === 'avoidCenter') out.avoidCenter = true;
  }
  if (ANIMATED.includes(source.animated as AnimatedMode)) out.animated = source.animated as AnimatedMode;
  if ('blockedWords' in source) out.blockedWords = cleanList(source.blockedWords);
  if ('blockedUsers' in source) out.blockedUsers = cleanList(source.blockedUsers);
  if (typeof source.hotkey === 'string' && source.hotkey.length <= 32) out.hotkey = source.hotkey;
  return out;
}

export function hotkeyFromEvent(event: KeyboardEvent): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Meta');
  // `code` stays stable when Alt or an IME changes the character a key produces.
  parts.push(event.code.replace(/^Key/, '').replace(/^Digit/, ''));
  return parts.join('+');
}
