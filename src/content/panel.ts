import type { Stats } from '../core/stats';
import { t } from '../shared/i18n';
import { activePreset, LIMITS, PRESETS, type Area, type PresetName, type Settings } from '../shared/settings';

export interface PanelHost {
  settings(): Settings;
  /** Whether this channel keeps its own settings. */
  channelOnly(): boolean;
  setChannelOnly(value: boolean): void;
  update(patch: Partial<Settings>): void;
  stats(): Stats | null;
  onScreen(): number;
}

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

  constructor(private host: PanelHost) {
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', t('panelOpen'));
    // Keeps Twitch from treating panel clicks and keys as player interactions.
    for (const type of ['click', 'dblclick', 'keydown', 'keyup'] as const) {
      this.el.addEventListener(type, (event) => event.stopPropagation());
    }
    this.el.append(
      this.toggleRow(t('danmaku'), 'tpd-row--title', () => host.settings().enabled, (enabled) => host.update({ enabled })),
      this.presets(),
      el('div', 'tpd-divider'),
      this.slider('density', t('density'), 1, (v) => t('unitPerSecond', String(v))),
      this.slider('duration', t('speed'), 1, (v) => t('unitSeconds', String(v))),
      this.slider('opacity', t('opacity'), 0.05, (v) => `${Math.round(v * 100)}%`),
      this.slider('fontSize', t('fontSize'), 1, (v) => `${v}px`),
      this.slider('delay', t('delay'), 0.5, (v) => t('unitSeconds', String(v)), t('delayHint')),
      this.areaField(),
      el('div', 'tpd-divider'),
      this.toggleRow(t('thisChannelOnly'), '', () => host.channelOnly(), (value) => host.setChannelOnly(value)),
      this.statsSection(),
      this.moreSettings(),
    );
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  toggle(): void {
    this.el.hidden = !this.el.hidden;
    if (this.isOpen) this.refresh();
    else this.stopStats();
  }

  close(): void {
    this.el.hidden = true;
    this.stopStats();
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

  private areaField(): HTMLElement {
    const field = el('div', 'tpd-field-group');
    const head = el('div', 'tpd-row', t('area'));
    const options: [Area, string][] = [
      ['top', t('areaTop')],
      ['avoidCenter', t('areaAvoidCenter')],
      ['full', t('areaFull')],
    ];
    field.append(head, this.segmented(options, () => this.host.settings().area, (area) => this.host.update({ area }), t('area')));
    return field;
  }

  private slider(
    key: keyof typeof LIMITS & keyof Settings,
    label: string,
    step: number,
    format: (value: number) => string,
    title?: string,
  ): HTMLElement {
    const [min, max] = LIMITS[key];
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
      input.style.setProperty('--fill', `${((current - min) / (max - min)) * 100}%`);
    };
    input.addEventListener('input', () => {
      const current = Number(input.value);
      paint(current);
      this.host.update({ [key]: current });
    });
    field.append(el('span', '', label), input, value);
    this.refreshers.push(() => {
      const current = this.host.settings()[key] as number;
      input.value = String(current);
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

  private moreSettings(): HTMLElement {
    const button = el('button', 'tpd-disclosure');
    button.type = 'button';
    button.innerHTML = chevron;
    button.prepend(el('span', '', t('moreSettings')));
    button.addEventListener('click', () => void chrome.runtime.sendMessage({ type: 'open-options' }));
    return button;
  }
}
