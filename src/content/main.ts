import { ChatBox } from './chatBox';
import { Panel, type PanelHost } from './panel';
import { channelFromPath, findControlBar, findControlsGroup, findPlayer, type PlayerParts } from './player';
import { EmoteDirectory, ImageCache } from '../core/emotes';
import { Engine } from '../core/engine';
import type { IrcEvent } from '../core/irc';
import type { ChatClient, CreateClient } from '../core/ircClient';
import { Overlay } from '../core/overlay';
import { Stats } from '../core/stats';
import { t } from '../shared/i18n';
import { hotkeyFromEvent, sanitize, type Settings } from '../shared/settings';
import {
  effectiveSettings,
  loadSettings,
  onSettingsChanged,
  removeChannel,
  exportSettings,
  importSettings,
  saveChannel,
  saveGlobal,
  type StoredSettings,
} from '../shared/storage';

const WATCH_INTERVAL_MS = 1000;
const SAVE_DEBOUNCE_MS = 400;

const ICON_ON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h13v2H3zM8 11h13v2H8zM3 16h11v2H3z"/></svg>';
const ICON_OFF =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h13v2H3zM8 11h13v2H8zM3 16h11v2H3zM4.4 3 3 4.4 19.6 21l1.4-1.4z"/></svg>';
const ICON_SETTINGS =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h9.2a3 3 0 0 1 5.6 0H21v2h-3.2a3 3 0 0 1-5.6 0H3zm12 2a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM3 15h3.2a3 3 0 0 1 5.6 0H21v2h-9.2a3 3 0 0 1-5.6 0H3zm6 2a1 1 0 1 0 0-2 1 1 0 0 0 0 2z"/></svg>';
const ICON_CHAT =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v13h-7l-4 4v-4H4zm2 2v9h5v1.2L12.2 15H18V6z"/></svg>';

const readOwnLogin = (): string | null => /(?:^|; )login=([^;]+)/.exec(document.cookie)?.[1]?.toLowerCase() ?? null;

function isTyping(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return !!element && (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName));
}

function controlButton(label: string, icon: string, onClick: () => void): { wrap: HTMLElement; button: HTMLButtonElement; tip: HTMLElement } {
  const wrap = document.createElement('div');
  wrap.className = 'tpd-control';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'tpd-icon-button';
  button.innerHTML = icon;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick();
  });
  const tip = document.createElement('div');
  tip.className = 'tpd-tip';
  tip.textContent = label;
  wrap.append(button, tip);
  return { wrap, button, tip };
}

/** Everything tied to one channel. Navigating away destroys it and starts a fresh one. */
class ChannelSession {
  readonly stats = new Stats();
  private images = new ImageCache();
  private emotes = new EmoteDirectory();
  readonly overlay: Overlay;
  private engine: Engine;
  private client: ChatClient;
  private player: PlayerParts | null = null;
  private observer: MutationObserver | null = null;
  private idleObserver: MutationObserver | null = null;
  private checkScheduled = false;
  private destroyed = false;
  private cleanupVideo: (() => void) | null = null;
  private panel: Panel;
  private chatBox = new ChatBox();
  private toggle: ReturnType<typeof controlButton>;
  private settingsButton: ReturnType<typeof controlButton>;
  private chatButton: ReturnType<typeof controlButton>;

  constructor(readonly channel: string, private app: App, createClient: CreateClient) {
    const settings = app.settingsFor(channel);
    this.overlay = new Overlay(settings, this.images.size);
    this.engine = new Engine(this.overlay, this.images, settings, this.stats, this.emotes.lookup, readOwnLogin());
    this.panel = new Panel(app.panelHost(this));
    this.toggle = controlButton(t('toggleOn'), ICON_ON, () => this.toggleEnabled());
    this.settingsButton = controlButton(t('panelOpen'), ICON_SETTINGS, () => this.togglePanel());
    this.chatButton = controlButton(t('chatOpen'), ICON_CHAT, () => this.toggleChat());
    this.syncControls(settings);
    this.stats.observeLongTasks();
    this.client = createClient(channel, (event) => this.onIrc(event));
    this.attach();
  }

  private onIrc(event: IrcEvent): void {
    if (event.type === 'room') void this.emotes.setRoom(event.roomId);
    else this.engine.handle(event);
  }

  applySettings(settings: Settings): void {
    this.engine.applySettings(settings);
    this.syncControls(settings);
    this.panel.refresh();
  }

  toggleEnabled(): void {
    this.app.update(this.channel, { enabled: !this.app.settingsFor(this.channel).enabled });
  }

  /**
   * The panel goes when Twitch hides its own UI, since its button goes with it. It stays while the
   * pointer or focus is in it, so reading or typing there never loses it.
   */
  private closePanelWhenIdle(): void {
    const bar = this.player && findControlBar(this.player.root);
    if (!this.panel.isOpen || bar?.getAttribute('data-a-visible') !== 'false') return;
    if (this.panel.el.matches(':hover') || this.panel.el.contains(document.activeElement)) return;
    this.togglePanel();
  }

  private togglePanel(): void {
    this.panel.toggle();
    this.settingsButton.wrap.classList.toggle('tpd-control--panel-open', this.panel.isOpen);
  }

  private syncControls(settings: Settings): void {
    this.toggle.button.innerHTML = settings.enabled ? ICON_ON : ICON_OFF;
    const label = settings.enabled ? t('toggleOn') : t('toggleOff');
    this.toggle.button.setAttribute('aria-label', label);
    this.toggle.tip.textContent = label;
  }

  private isFullscreen(): boolean {
    return !!document.fullscreenElement && !!this.player && document.fullscreenElement.contains(this.player.container);
  }

  toggleChat(): void {
    if (this.chatBox.isOpen) this.chatBox.close();
    else this.chatBox.open();
  }

  openChatIfFullscreen(): boolean {
    if (!this.isFullscreen() || this.chatBox.isOpen) return false;
    this.chatBox.open();
    return true;
  }

  syncFullscreen(): void {
    this.chatButton.wrap.style.display = this.isFullscreen() ? '' : 'none';
    if (!this.isFullscreen()) this.chatBox.close();
  }

  closePanelOnOutsideClick(target: EventTarget | null): void {
    if (!this.panel.isOpen || !(target instanceof Node)) return;
    if (this.panel.el.contains(target) || this.settingsButton.wrap.contains(target)) return;
    this.togglePanel();
  }

  /** Called on the watch tick and on player mutations. Cheap when nothing has changed. */
  attach(): void {
    // An observer callback may already be queued when the session is destroyed.
    if (this.destroyed) return;
    const current = this.player;
    const stillMounted =
      current && current.video.isConnected && this.overlay.root.parentElement === current.overlayParent;
    if (!stillMounted) {
      const found = findPlayer();
      if (found) this.mount(found);
      else if (current) this.unmount();
    }
    if (this.player) this.mountControls(this.player);
  }

  private mount(player: PlayerParts): void {
    this.unmount();
    this.player = player;
    player.overlayParent.insertBefore(this.overlay.root, player.overlayAnchor);
    this.overlay.measure();
    player.container.append(this.panel.el, this.chatBox.el, this.chatBox.toast);
    this.bindVideo(player.video);
    // Scoped to the player, and only ever re-checks attachment.
    this.observer = new MutationObserver(() => {
      if (this.checkScheduled) return;
      this.checkScheduled = true;
      requestAnimationFrame(() => {
        this.checkScheduled = false;
        this.attach();
      });
    });
    this.observer.observe(player.root, { childList: true, subtree: true });
    this.idleObserver = new MutationObserver(() => this.closePanelWhenIdle());
    this.idleObserver.observe(player.root, { attributes: true, attributeFilter: ['data-a-visible'], subtree: true });
    this.syncFullscreen();
  }

  private unmount(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.idleObserver?.disconnect();
    this.idleObserver = null;
    this.cleanupVideo?.();
    this.cleanupVideo = null;
    this.player = null;
    this.engine.clear();
  }

  private mountControls(player: PlayerParts): void {
    if (this.toggle.wrap.isConnected) return;
    const group = findControlsGroup(player.root);
    if (!group) return;
    group.prepend(this.chatButton.wrap, this.toggle.wrap, this.settingsButton.wrap);
  }

  private bindVideo(video: HTMLVideoElement): void {
    const syncPaused = () => this.engine.setPaused(video.paused || document.hidden);
    const onSeek = () => this.engine.clear();
    video.addEventListener('pause', syncPaused);
    video.addEventListener('play', syncPaused);
    video.addEventListener('playing', syncPaused);
    video.addEventListener('seeking', onSeek);
    document.addEventListener('visibilitychange', syncPaused);
    this.cleanupVideo = () => {
      video.removeEventListener('pause', syncPaused);
      video.removeEventListener('play', syncPaused);
      video.removeEventListener('playing', syncPaused);
      video.removeEventListener('seeking', onSeek);
      document.removeEventListener('visibilitychange', syncPaused);
    };
    syncPaused();
  }

  destroy(): void {
    this.destroyed = true;
    this.client.close();
    this.unmount();
    this.engine.destroy();
    this.overlay.destroy();
    this.stats.destroy();
    this.panel.destroy();
    this.chatBox.el.remove();
    this.chatBox.toast.remove();
    this.toggle.wrap.remove();
    this.settingsButton.wrap.remove();
    this.chatButton.wrap.remove();
  }
}

export class App {
  private stored: StoredSettings = { global: {}, channels: {} };
  private session: ChannelSession | null = null;
  private saveTimer = 0;
  private saving: (() => void) | null = null;
  /** What the next save has to write: channel names, or null for the global settings. */
  private unsaved = new Set<string | null>();

  constructor(private createClient: CreateClient) {}

  /** For the replay harness. */
  debug(): { stats: Stats; onScreen: number } | null {
    return this.session && { stats: this.session.stats, onScreen: this.session.overlay.onScreen };
  }

  async start(): Promise<void> {
    this.stored = await loadSettings();
    onSettingsChanged(() => void this.reload());
    this.route();
    this.session?.attach();
    // A low-frequency tick instead of observing the whole document: catches SPA routes the
    // Navigation API misses and players mounted after this script ran.
    window.setInterval(() => {
      this.route();
      this.session?.attach();
    }, WATCH_INTERVAL_MS);
    (window as Window & { navigation?: EventTarget }).navigation?.addEventListener('navigatesuccess', () => this.route());
    document.addEventListener('fullscreenchange', () => this.session?.syncFullscreen());
    document.addEventListener('click', (event) => this.session?.closePanelOnOutsideClick(event.target), true);
    document.addEventListener('keydown', (event) => this.onKeydown(event), true);
  }

  private async reload(): Promise<void> {
    // Our own pending save is newer than what storage just reported.
    if (this.saving) return;
    this.stored = await loadSettings();
    const session = this.session;
    if (session) session.applySettings(this.settingsFor(session.channel));
  }

  private onKeydown(event: KeyboardEvent): void {
    if (!this.session || isTyping(event.target)) return;
    if (event.key === 'Enter' && !event.isComposing && this.session.openChatIfFullscreen()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const hotkey = this.settingsFor(this.session.channel).hotkey;
    if (hotkey && hotkeyFromEvent(event) === hotkey) {
      event.preventDefault();
      event.stopPropagation();
      this.session.toggleEnabled();
    }
  }

  private route(): void {
    const channel = channelFromPath(location.pathname);
    if (this.session?.channel === channel) return;
    this.session?.destroy();
    this.session = channel ? new ChannelSession(channel, this, this.createClient) : null;
  }

  settingsFor(channel: string): Settings {
    return effectiveSettings(this.stored, channel);
  }

  update(channel: string, patch: Partial<Settings>): void {
    const clean = sanitize(patch);
    const overrides = this.stored.channels[channel];
    if (overrides) Object.assign(overrides, clean);
    else Object.assign(this.stored.global, clean);
    this.applyToSession();
    this.persist(overrides ? channel : null);
  }

  private updateGlobal(patch: Partial<Settings>): void {
    Object.assign(this.stored.global, sanitize(patch));
    this.applyToSession();
    this.persist(null);
  }

  private applyToSession(): void {
    const session = this.session;
    if (session) session.applySettings(this.settingsFor(session.channel));
  }

  /** Slider drags fire constantly, and sync storage only allows 120 writes a minute. */
  private persist(target: string | null): void {
    window.clearTimeout(this.saveTimer);
    this.unsaved.add(target);
    this.saving = () => {
      this.saving = null;
      for (const channel of this.unsaved) {
        const overrides = channel && this.stored.channels[channel];
        if (channel === null) void saveGlobal(this.stored.global);
        else if (overrides) void saveChannel(channel, overrides);
      }
      this.unsaved.clear();
    };
    this.saveTimer = window.setTimeout(() => this.saving?.(), SAVE_DEBOUNCE_MS);
  }

  private dropPendingSave(): void {
    window.clearTimeout(this.saveTimer);
    this.saving = null;
    this.unsaved.clear();
  }

  private async importBackup(text: string): Promise<void> {
    await importSettings(text);
    this.dropPendingSave();
    await this.reload();
  }

  private async resetDefaults(): Promise<void> {
    this.dropPendingSave();
    this.stored.global = {};
    await saveGlobal({});
    this.applyToSession();
  }

  private setChannelOnly(channel: string, value: boolean): void {
    if (value) {
      // Starts from the current effective values, so turning this on changes nothing visible.
      const { blockedWords: _w, blockedUsers: _u, hotkey: _h, ...current } = this.settingsFor(channel);
      this.stored.channels[channel] = current;
      void saveChannel(channel, current);
    } else {
      delete this.stored.channels[channel];
      void removeChannel(channel);
    }
    this.applyToSession();
  }

  panelHost(session: ChannelSession): PanelHost {
    const { channel } = session;
    return {
      settings: () => this.settingsFor(channel),
      channelOnly: () => !!this.stored.channels[channel],
      setChannelOnly: (value) => this.setChannelOnly(channel, value),
      update: (patch) => this.update(channel, patch),
      updateGlobal: (patch) => this.updateGlobal(patch),
      channels: () => Object.keys(this.stored.channels).sort(),
      removeChannel: (name) => this.setChannelOnly(name, false),
      exportBackup: () => exportSettings(this.stored),
      importBackup: (text) => this.importBackup(text),
      resetDefaults: () => this.resetDefaults(),
      stats: () => session.stats,
      onScreen: () => session.overlay.onScreen,
    };
  }
}
