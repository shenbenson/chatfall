import type { Stats } from '../core/stats';
import { t } from '../shared/i18n';
import {
  activePreset,
  AREAS,
  DEFAULTS,
  hotkeyFromEvent,
  LIMITS,
  NO_MAX_WIDTH,
  PRESETS,
  type AnimatedMode,
  type Area,
  type PresetName,
  type Settings,
} from '../shared/settings';

export interface PanelHost {
  settings(): Settings;
  /** Whether this channel keeps its own settings. */
  channelOnly(): boolean;
  setChannelOnly(value: boolean): void;
  update(patch: Partial<Settings>): void;
  /** For settings that never vary by channel, like blocklists and the hotkey. */
  updateGlobal(patch: Partial<Settings>): void;
  channels(): string[];
  removeChannel(channel: string): void;
  exportBackup(): string;
  importBackup(text: string): Promise<void>;
  resetDefaults(): Promise<void>;
  stats(): Stats | null;
  onScreen(): number;
}

const CONTACT_EMAIL = 'twitch@yumolab.com';
const SITE_URL = 'https://yumolab.com';

const chevron =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5 13 10l-5.5 5.5L6 14l4-4-4-4z"/></svg>';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const STATS_INTERVAL_MS = 1000;

export class Panel {
  readonly el = el('div', 'tpd-panel');
  private refreshers: (() => void)[] = [];
  private statValues = new Map<string, HTMLElement>();
  private statsTimer = 0;
  private lastReceived = 0;
  private statsList = el('dl', 'tpd-stats');
  private quick = el('div', '');
  private advanced = el('div', '');
  private cancelHotkeyCapture: (() => void) | null = null;

  /** `inPlayer` is false for the toolbar menu, which has no channel and closes when a file dialog opens. */
  constructor(private host: PanelHost, private inPlayer = true) {
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', t('panelOpen'));
    // Keeps Twitch from treating panel clicks and keys as player interactions.
    for (const type of ['click', 'dblclick', 'keydown', 'keypress', 'keyup'] as const) {
      this.el.addEventListener(type, (event) => event.stopPropagation());
    }
    this.quick.append(
      this.toggleRow(t('danmaku'), 'tpd-row--title', () => host.settings().enabled, (enabled) => host.update({ enabled })),
      this.presets(),
      el('div', 'tpd-divider'),
      this.slider('density', t('density'), 1, (v) => t('unitPerSecond', String(v))),
      // Stored as seconds on screen, so a higher speed is a lower value.
      this.slider('duration', t('speed'), 1, (v) => `${(DEFAULTS.duration / v).toFixed(1)}×`, undefined, true),
      this.slider('opacity', t('opacity'), 0.05, (v) => `${Math.round(v * 100)}%`),
      this.slider('fontSize', t('fontSize'), 1, (v) => `${v}px`),
      this.slider('delay', t('delay'), 0.5, (v) => t('unitSeconds', String(v)), t('delayHint')),
      this.segmentField<Area>(
        t('area'),
        AREAS.map((area) => [area, area === '100' ? t('areaFull') : `${area}%`]),
        () => host.settings().area,
        (area) => host.update({ area }),
      ),
      el('div', 'tpd-divider'),
      ...(inPlayer
        ? [
            this.toggleRow(t('thisChannelOnly'), '', () => host.channelOnly(), (value) => host.setChannelOnly(value)),
            this.statsSection(),
          ]
        : []),
      this.advancedButton(),
    );
    this.advanced.hidden = true;
    this.advanced.append(
      this.backButton(),
      el('div', 'tpd-heading', t('optionsGeneral')),
      this.settingToggle('avoidCenter', t('areaAvoidCenter')),
      this.settingToggle('showNames', t('showNames')),
      this.settingToggle('userColors', t('userColors')),
      this.settingToggle('highlights', t('highlights')),
      this.segmentField<AnimatedMode>(
        t('animated'),
        [['all', t('animatedAll')], ['limited', t('animatedLimited')], ['static', t('animatedStatic')]],
        () => host.settings().animated,
        (animated) => host.update({ animated }),
      ),
      el('div', 'tpd-heading', t('optionsFilters')),
      this.settingToggle('hideCommands', t('hideCommands')),
      this.settingToggle('hideBots', t('hideBots')),
      this.settingToggle('hideEmoteOnly', t('hideEmoteOnly')),
      this.slider('minWidth', t('minWidth'), 1, String),
      this.slider('maxWidth', t('maxWidth'), 10, (v) => (v === NO_MAX_WIDTH ? t('noLimit') : String(v)), t('maxWidthHint')),
      this.listField('blockedWords', t('blockedWords')),
      this.listField('blockedUsers', t('blockedUsers')),
      el('div', 'tpd-heading', t('optionsBehavior')),
      this.hotkeyRow(),
      el('div', 'tpd-heading', t('optionsChannels')),
      this.channelList(),
      el('div', 'tpd-heading', t('optionsBackup')),
      this.backupActions(),
      this.credits(),
    );
    this.el.append(this.quick, this.advanced);
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else {
      this.el.hidden = false;
      this.refresh();
    }
  }

  close(): void {
    this.el.hidden = true;
    this.showAdvanced(false);
    this.stopStats();
  }

  private showAdvanced(show: boolean): void {
    this.cancelHotkeyCapture?.();
    this.quick.hidden = show;
    this.advanced.hidden = !show;
    this.el.scrollTop = 0;
  }

  refresh(): void {
    for (const refresher of this.refreshers) refresher();
  }

  destroy(): void {
    this.stopStats();
    this.el.remove();
  }

  private toggleRow(label: string, modifier: string, get: () => boolean, set: (value: boolean) => void): HTMLElement {
    const row = el('label', `tpd-row tpd-row--check ${modifier}`.trim());
    const toggle = el('span', 'tpd-toggle');
    const input = el('input', '');
    input.type = 'checkbox';
    input.addEventListener('change', () => set(input.checked));
    toggle.append(input, el('span', ''));
    row.append(el('span', '', label), toggle);
    this.refreshers.push(() => (input.checked = get()));
    return row;
  }

  private segmented<T extends string>(
    options: [T, string][],
    current: () => T | null,
    choose: (value: T) => void,
    label: string,
  ): HTMLElement {
    const group = el('div', 'tpd-segments tpd-segments--inset');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    const buttons = options.map(([value, text]) => {
      const button = el('button', 'tpd-segment', text);
      button.type = 'button';
      button.addEventListener('click', () => choose(value));
      group.append(button);
      return [value, button] as const;
    });
    this.refreshers.push(() => {
      const active = current();
      for (const [value, button] of buttons) button.setAttribute('aria-pressed', String(value === active));
    });
    return group;
  }

  private presets(): HTMLElement {
    const options: [PresetName, string][] = [
      ['light', t('presetLight')],
      ['balanced', t('presetBalanced')],
      ['full', t('presetFull')],
    ];
    return this.segmented(
      options,
      () => activePreset(this.host.settings()),
      (name) => this.host.update(PRESETS[name]),
      t('danmaku'),
    );
  }

  private segmentField<T extends string>(
    label: string,
    options: [T, string][],
    current: () => T,
    choose: (value: T) => void,
  ): HTMLElement {
    const field = el('div', 'tpd-field-group');
    field.append(el('div', 'tpd-row', label), this.segmented(options, current, choose, label));
    return field;
  }

  private settingToggle(key: keyof Settings, label: string): HTMLElement {
    return this.toggleRow(
      label,
      '',
      () => this.host.settings()[key] as boolean,
      (value) => this.host.update({ [key]: value }),
    );
  }

  private listField(key: 'blockedWords' | 'blockedUsers', label: string): HTMLElement {
    const field = el('label', 'tpd-list-field');
    const head = el('span', 'tpd-list-label', `${label} `);
    head.append(el('span', 'tpd-value', t('listHint')));
    const area = el('textarea', 'tpd-textarea');
    area.spellcheck = false;
    area.addEventListener('input', () => this.host.updateGlobal({ [key]: area.value.split('\n') }));
    this.refreshers.push(() => {
      // Saved lists are cleaned up, so repainting mid-edit would eat a trailing new line.
      if (document.activeElement !== area) area.value = this.host.settings()[key].join('\n');
    });
    field.append(head, area);
    return field;
  }

  private hotkeyRow(): HTMLElement {
    const row = el('div', 'tpd-row');
    const button = el('button', 'tpd-button');
    button.type = 'button';
    const paint = () => (button.textContent = this.host.settings().hotkey);
    button.addEventListener('click', () => {
      if (this.cancelHotkeyCapture) return;
      button.textContent = t('hotkeyPrompt');
      const capture = (event: KeyboardEvent) => {
        event.preventDefault();
        event.stopPropagation();
        const hotkey = hotkeyFromEvent(event);
        if (!hotkey) return;
        this.cancelHotkeyCapture?.();
        this.host.updateGlobal({ hotkey });
        paint();
      };
      this.cancelHotkeyCapture = () => {
        window.removeEventListener('keydown', capture, true);
        this.cancelHotkeyCapture = null;
        paint();
      };
      window.addEventListener('keydown', capture, true);
    });
    this.refreshers.push(() => {
      if (!this.cancelHotkeyCapture) paint();
    });
    row.append(el('span', '', t('hotkey')), button);
    return row;
  }

  private channelList(): HTMLElement {
    const list = el('div', '');
    this.refreshers.push(() => {
      const names = this.host.channels();
      if (names.length === 0) {
        list.replaceChildren(el('div', 'tpd-empty', t('optionsChannelsEmpty')));
        return;
      }
      list.replaceChildren(
        ...names.map((name) => {
          const row = el('div', 'tpd-row');
          const remove = el('button', 'tpd-button', t('remove'));
          remove.type = 'button';
          remove.addEventListener('click', () => this.host.removeChannel(name));
          row.append(el('span', 'tpd-channel', name), remove);
          return row;
        }),
      );
    });
    return list;
  }

  private backupActions(): HTMLElement {
    const wrapper = el('div', 'tpd-backup');
    const actions = el('div', 'tpd-actions');
    const note = el('div', 'tpd-note');
    note.setAttribute('role', 'status');
    const action = (label: string, run: () => void) => {
      const button = el('button', 'tpd-button', label);
      button.type = 'button';
      button.addEventListener('click', run);
      return button;
    };

    const file = el('input', '');
    file.type = 'file';
    file.accept = 'application/json,.json';
    file.hidden = true;
    file.addEventListener('change', async () => {
      const selected = file.files?.[0];
      file.value = '';
      if (!selected) return;
      try {
        await this.host.importBackup(await selected.text());
        note.textContent = t('importDone');
      } catch {
        note.textContent = t('importFailed');
      }
    });

    actions.append(
      action(t('export'), () => {
        const link = el('a', '');
        link.href = URL.createObjectURL(new Blob([this.host.exportBackup()], { type: 'application/json' }));
        link.download = 'chatfall-settings.json';
        link.click();
        URL.revokeObjectURL(link.href);
      }),
      ...(this.inPlayer ? [action(t('import'), () => file.click())] : []),
      action(t('reset'), () => void this.host.resetDefaults()),
      file,
    );
    wrapper.append(actions, note);
    return wrapper;
  }

  private credits(): HTMLElement {
    const footer = el('div', 'tpd-credits');
    const email = el('a', '', CONTACT_EMAIL);
    email.href = `mailto:${CONTACT_EMAIL}`;
    const contact = el('div', '', `${t('contactUs')} `);
    contact.append(email);
    const madeBy = el('div', '');
    const site = el('a', '', t('madeBy'));
    site.href = SITE_URL;
    site.target = '_blank';
    site.rel = 'noopener';
    madeBy.append(site);
    footer.append(madeBy, contact);
    return footer;
  }

  private slider(
    key: keyof typeof LIMITS & keyof Settings,
    label: string,
    step: number,
    format: (value: number) => string,
    title?: string,
    reversed = false,
  ): HTMLElement {
    const [min, max] = LIMITS[key];
    // Mirroring is its own inverse, so this converts both ways between value and thumb position.
    const mirror = (n: number) => (reversed ? min + max - n : n);
    const field = el('div', 'tpd-field');
    if (title) field.title = title;
    const value = el('span', 'tpd-value');
    const input = el('input', 'tpd-slider');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.setAttribute('aria-label', label);
    const paint = (current: number) => {
      value.textContent = format(current);
      input.style.setProperty('--fill', `${((mirror(current) - min) / (max - min)) * 100}%`);
    };
    input.addEventListener('input', () => {
      const current = mirror(Number(input.value));
      paint(current);
      this.host.update({ [key]: current });
    });
    field.append(el('span', '', label), input, value);
    this.refreshers.push(() => {
      const current = this.host.settings()[key] as number;
      input.value = String(mirror(current));
      paint(current);
    });
    return field;
  }

  private statsSection(): HTMLElement {
    const wrapper = el('div', '');
    const button = el('button', 'tpd-disclosure');
    button.type = 'button';
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = chevron;
    button.prepend(el('span', '', t('stats')));
    this.statsList.hidden = true;
    for (const [id, label] of [
      ['rate', t('statPerSecond')],
      ['onScreen', t('statOnScreen')],
      ['merged', t('statMerged')],
      ['filtered', t('statFiltered')],
      ['dropped', t('statDropped')],
      ['batch', t('statBatch')],
    ] as const) {
      const value = el('dd', '', '–');
      this.statValues.set(id, value);
      this.statsList.append(el('dt', '', label), value);
    }
    button.addEventListener('click', () => {
      this.statsList.hidden = !this.statsList.hidden;
      button.setAttribute('aria-expanded', String(!this.statsList.hidden));
      if (this.statsList.hidden) this.stopStats();
      else this.startStats();
    });
    wrapper.append(button, this.statsList);
    this.refreshers.push(() => {
      if (!this.statsList.hidden) this.startStats();
    });
    return wrapper;
  }

  private startStats(): void {
    if (this.statsTimer) return;
    this.lastReceived = this.host.stats()?.received ?? 0;
    this.statsTimer = window.setInterval(() => this.paintStats(), STATS_INTERVAL_MS);
    this.paintStats();
  }

  private stopStats(): void {
    window.clearInterval(this.statsTimer);
    this.statsTimer = 0;
  }

  private paintStats(): void {
    const stats = this.host.stats();
    if (!stats) return;
    const set = (id: string, value: string) => {
      const node = this.statValues.get(id);
      if (node) node.textContent = value;
    };
    const format = (n: number) => n.toLocaleString();
    set('rate', format(Math.max(0, stats.received - this.lastReceived)));
    this.lastReceived = stats.received;
    set('onScreen', format(this.host.onScreen()));
    set('merged', format(stats.deduped));
    set('filtered', format(stats.filtered));
    set('dropped', format(stats.dropped));
    set('batch', `${stats.batchMsAvg.toFixed(2)} ms`);
  }

  private advancedButton(): HTMLElement {
    const button = el('button', 'tpd-disclosure');
    button.type = 'button';
    button.innerHTML = chevron;
    button.prepend(el('span', '', t('advancedSettings')));
    button.addEventListener('click', () => this.showAdvanced(true));
    return button;
  }

  private backButton(): HTMLElement {
    const button = el('button', 'tpd-back');
    button.type = 'button';
    button.innerHTML = chevron;
    button.append(el('span', '', t('advancedSettings')));
    button.setAttribute('aria-label', t('back'));
    button.addEventListener('click', () => this.showAdvanced(false));
    return button;
  }
}
