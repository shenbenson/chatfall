import { DEFAULTS, sanitize, type Settings } from './settings';

/** chrome.storage.sync allows 8KB per item, so long blocklists spill into local storage. */
const SYNC_ITEM_LIMIT = 7000;
const CHANNEL_PREFIX = 'ch:';
const GLOBAL_KEY = 'global';

export interface StoredSettings {
  global: Partial<Settings>;
  channels: Record<string, Partial<Settings>>;
}

export function effectiveSettings(stored: StoredSettings, channel: string | null): Settings {
  return { ...DEFAULTS, ...stored.global, ...(channel ? stored.channels[channel] : undefined) };
}

export async function loadSettings(): Promise<StoredSettings> {
  const [synced, local] = await Promise.all([chrome.storage.sync.get(null), chrome.storage.local.get(null)]);
  const merged: Record<string, unknown> = { ...synced, ...local };
  const stored: StoredSettings = { global: sanitize(merged[GLOBAL_KEY]), channels: {} };
  for (const [key, value] of Object.entries(merged)) {
    if (key.startsWith(CHANNEL_PREFIX)) stored.channels[key.slice(CHANNEL_PREFIX.length)] = sanitize(value);
  }
  return stored;
}

async function put(key: string, value: unknown): Promise<void> {
  const size = new TextEncoder().encode(JSON.stringify(value)).length;
  if (size <= SYNC_ITEM_LIMIT) {
    try {
      await chrome.storage.sync.set({ [key]: value });
      await chrome.storage.local.remove(key);
      return;
    } catch {
      // Over the sync quota or write rate: local keeps the setting, it just won't roam.
    }
  }
  await chrome.storage.local.set({ [key]: value });
  await chrome.storage.sync.remove(key).catch(() => undefined);
}

export const saveGlobal = (global: Partial<Settings>): Promise<void> => put(GLOBAL_KEY, global);

export const saveChannel = (channel: string, overrides: Partial<Settings>): Promise<void> =>
  put(CHANNEL_PREFIX + channel, overrides);

export async function removeChannel(channel: string): Promise<void> {
  const key = CHANNEL_PREFIX + channel;
  await Promise.all([chrome.storage.sync.remove(key), chrome.storage.local.remove(key)]);
}

export function onSettingsChanged(listener: () => void): () => void {
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export function exportSettings(stored: StoredSettings): string {
  return JSON.stringify({ app: 'twitch-plus', version: 1, ...stored }, null, 2);
}

/** Throws if the file isn't a settings export. Replaces everything currently stored. */
export async function importSettings(text: string): Promise<void> {
  const data = JSON.parse(text) as { app?: string; global?: unknown; channels?: Record<string, unknown> };
  if (data?.app !== 'twitch-plus') throw new Error('not a settings export');
  await Promise.all([chrome.storage.sync.clear(), chrome.storage.local.clear()]);
  await saveGlobal(sanitize(data.global));
  for (const [channel, overrides] of Object.entries(data.channels ?? {})) {
    await saveChannel(channel.toLowerCase(), sanitize(overrides));
  }
}
