import { Panel } from '../content/panel';
import { t } from '../shared/i18n';
import { DEFAULTS, sanitize, type Settings } from '../shared/settings';
import {
  exportSettings,
  loadSettings,
  onSettingsChanged,
  removeChannel,
  saveGlobal,
  type StoredSettings,
} from '../shared/storage';

const SAVE_DEBOUNCE_MS = 150;

let stored: StoredSettings = { global: {}, channels: {} };
let saveTimer = 0;
let unsaved = false;

function flush(): void {
  window.clearTimeout(saveTimer);
  if (!unsaved) return;
  unsaved = false;
  void saveGlobal(stored.global);
}

void loadSettings().then((loaded) => {
  stored = loaded;
  document.documentElement.lang = chrome.i18n.getUILanguage();
  document.title = t('extName');

  const update = (patch: Partial<Settings>) => {
    Object.assign(stored.global, sanitize(patch));
    panel.refresh();
    unsaved = true;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flush, SAVE_DEBOUNCE_MS);
  };
  const panel = new Panel(
    {
      settings: () => ({ ...DEFAULTS, ...stored.global }),
      channelOnly: () => false,
      setChannelOnly: () => undefined,
      update,
      updateGlobal: update,
      channels: () => Object.keys(stored.channels).sort(),
      removeChannel: (channel) => {
        delete stored.channels[channel];
        void removeChannel(channel);
        panel.refresh();
      },
      exportBackup: () => exportSettings(stored),
      importBackup: async () => undefined,
      resetDefaults: async () => {
        window.clearTimeout(saveTimer);
        unsaved = false;
        stored.global = {};
        await saveGlobal({});
        panel.refresh();
      },
      stats: () => null,
      onScreen: () => 0,
    },
    false,
  );
  document.body.append(panel.el);
  panel.toggle();

  // The popup closes as soon as it loses focus, which can land inside the save delay.
  window.addEventListener('pagehide', flush);
  onSettingsChanged(() => {
    if (unsaved) return;
    void loadSettings().then((next) => {
      stored = next;
      panel.refresh();
    });
  });
});
