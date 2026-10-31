import { t } from '../shared/i18n';
import { DEFAULTS, hotkeyFromEvent, LIMITS, sanitize, type AnimatedMode, type Area, type Settings } from '../shared/settings';
import {
  exportSettings,
  importSettings,
  loadSettings,
  onSettingsChanged,
  removeChannel,
  saveGlobal,
  type StoredSettings,
} from '../shared/storage';

const SAVE_DEBOUNCE_MS = 400;

let stored: StoredSettings = { global: {}, channels: {} };
let saveTimer = 0;
const app = document.getElementById('app')!;

const current = (): Settings => ({ ...DEFAULTS, ...stored.global });

function update(patch: Partial<Settings>): void {
  Object.assign(stored.global, sanitize(patch));
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveGlobal(stored.global), SAVE_DEBOUNCE_MS);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function row(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const wrapper = el('div', 'row');
  const text = el('div');
  text.append(el('div', '', label));
  if (hint) text.append(el('div', 'hint', hint));
  wrapper.append(text, control);
  return wrapper;
}

function toggle(key: keyof Settings): HTMLElement {
  const wrapper = el('label', 'toggle');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = current()[key] as boolean;
  input.addEventListener('change', () => update({ [key]: input.checked }));
  wrapper.append(input, el('span'));
  return wrapper;
}

function slider(key: keyof typeof LIMITS, step: number, format: (value: number) => string): HTMLElement {
  const [min, max] = LIMITS[key];
  const wrapper = el('div', 'control');
  const input = el('input');
  const value = el('span', 'value');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(current()[key]);
  const paint = () => {
    value.textContent = format(Number(input.value));
    input.style.setProperty('--fill', `${((Number(input.value) - min) / (max - min)) * 100}%`);
  };
  input.addEventListener('input', () => {
    paint();
    update({ [key]: Number(input.value) });
  });
  paint();
  wrapper.append(input, value);
  return wrapper;
}

function segments<T extends string>(options: [T, string][], get: () => T, set: (value: T) => void): HTMLElement {
  const wrapper = el('div', 'segments');
  const buttons = options.map(([value, label]) => {
    const button = el('button', '', label);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(get() === value));
    button.addEventListener('click', () => {
      set(value);
      for (const [other, node] of buttons) node.setAttribute('aria-pressed', String(other === value));
    });
    wrapper.append(button);
    return [value, button] as const;
  });
  return wrapper;
}

function listField(key: 'blockedWords' | 'blockedUsers', label: string): HTMLElement {
  const wrapper = el('div', 'row stacked');
  const id = `field-${key}`;
  const labelNode = el('label', '', `${label} `);
  labelNode.htmlFor = id;
  labelNode.append(el('span', 'hint', t('listHint')));
  const area = el('textarea');
  area.id = id;
  area.spellcheck = false;
  area.value = current()[key].join('\n');
  area.addEventListener('input', () => update({ [key]: area.value.split('\n') }));
  wrapper.append(labelNode, area);
  return wrapper;
}

function hotkeyButton(): HTMLElement {
  const button = el('button', 'button hotkey', current().hotkey);
  button.type = 'button';
  button.addEventListener('click', () => {
    button.textContent = t('hotkeyPrompt');
    const capture = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const hotkey = hotkeyFromEvent(event);
      if (!hotkey) return;
      window.removeEventListener('keydown', capture, true);
      update({ hotkey });
      button.textContent = hotkey;
    };
    window.addEventListener('keydown', capture, true);
  });
  return button;
}

function card(title: string, ...rows: HTMLElement[]): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const body = el('div', 'card');
  body.append(...rows);
  fragment.append(el('h2', '', title), body);
  return fragment;
}

function channelRows(): HTMLElement[] {
  const names = Object.keys(stored.channels).sort();
  if (names.length === 0) return [el('div', 'empty', t('optionsChannelsEmpty'))];
  return names.map((name) => {
    const button = el('button', 'button', t('remove'));
    button.type = 'button';
    button.addEventListener('click', () => void removeChannel(name));
    return row(name, button);
  });
}

function backupRow(): HTMLElement {
  const wrapper = el('div', 'row stacked');
  const actions = el('div', 'actions');
  const note = el('div', 'note');
  note.setAttribute('role', 'status');

  const exportButton = el('button', 'button', t('export'));
  exportButton.type = 'button';
  exportButton.addEventListener('click', () => {
    const link = el('a');
    link.href = URL.createObjectURL(new Blob([exportSettings(stored)], { type: 'application/json' }));
    link.download = 'twitch-plus-settings.json';
    link.click();
    URL.revokeObjectURL(link.href);
  });

  const file = el('input');
  file.type = 'file';
  file.accept = 'application/json,.json';
  file.hidden = true;
  file.addEventListener('change', async () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected) return;
    try {
      await importSettings(await selected.text());
      sessionStorage.setItem('tpd-note', t('importDone'));
      location.reload();
    } catch {
      note.textContent = t('importFailed');
    }
  });
  const importButton = el('button', 'button', t('import'));
  importButton.type = 'button';
  importButton.addEventListener('click', () => file.click());

  const resetButton = el('button', 'button', t('reset'));
  resetButton.type = 'button';
  resetButton.addEventListener('click', () => {
    window.clearTimeout(saveTimer);
    void saveGlobal({}).then(() => location.reload());
  });

  actions.append(exportButton, importButton, resetButton, file);
  note.textContent = sessionStorage.getItem('tpd-note') ?? '';
  sessionStorage.removeItem('tpd-note');
  wrapper.append(actions, note);
  return wrapper;
}

function render(): void {
  document.documentElement.lang = chrome.i18n.getUILanguage();
  document.title = t('extName');
  const heading = el('h1');
  const icon = el('img');
  icon.src = 'icons/48.png';
  icon.alt = '';
  heading.append(icon, t('extName'));

  const seconds = (v: number) => t('unitSeconds', String(v));
  app.replaceChildren(
    heading,
    card(
      t('optionsGeneral'),
      row(t('density'), slider('density', 1, (v) => t('unitPerSecond', String(v)))),
      row(t('speed'), slider('duration', 1, seconds)),
      row(t('opacity'), slider('opacity', 0.05, (v) => `${Math.round(v * 100)}%`)),
      row(t('fontSize'), slider('fontSize', 1, (v) => `${v}px`)),
      row(
        t('area'),
        segments<Area>(
          [['top', t('areaTop')], ['avoidCenter', t('areaAvoidCenter')], ['full', t('areaFull')]],
          () => current().area,
          (area) => update({ area }),
        ),
      ),
      row(t('showNames'), toggle('showNames')),
      row(t('userColors'), toggle('userColors')),
      row(t('highlights'), toggle('highlights')),
      row(
        t('animated'),
        segments<AnimatedMode>(
          [['all', t('animatedAll')], ['limited', t('animatedLimited')], ['static', t('animatedStatic')]],
          () => current().animated,
          (animated) => update({ animated }),
        ),
      ),
    ),
    card(
      t('optionsFilters'),
      row(t('hideCommands'), toggle('hideCommands')),
      row(t('hideBots'), toggle('hideBots')),
      row(t('hideEmoteOnly'), toggle('hideEmoteOnly')),
      row(t('minWidth'), slider('minWidth', 1, String)),
      listField('blockedWords', t('blockedWords')),
      listField('blockedUsers', t('blockedUsers')),
    ),
    card(
      t('optionsBehavior'),
      row(t('delay'), slider('delay', 0.5, seconds), t('delayHint')),
      row(t('hotkey'), hotkeyButton()),
    ),
    card(t('optionsChannels'), ...channelRows()),
    card(t('optionsBackup'), backupRow()),
  );
}

void loadSettings().then((loaded) => {
  stored = loaded;
  render();
  // Only the channel list changes from elsewhere often enough to matter; re-rendering the
  // whole page would drop focus from whatever is being edited here.
  onSettingsChanged(() => {
    void loadSettings().then((next) => {
      const channelsChanged =
        Object.keys(next.channels).sort().join() !== Object.keys(stored.channels).sort().join();
      stored = { global: stored.global, channels: next.channels };
      if (channelsChanged) render();
    });
  });
});
