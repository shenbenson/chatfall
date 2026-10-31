import en from '../static/_locales/en/messages.json';
import zh from '../static/_locales/zh_CN/messages.json';

type Messages = Record<string, { message: string }>;

const lang = new URLSearchParams(location.search).get('lang');
const messages = (lang === 'zh' ? zh : en) as Messages;

const area = () => {
  const data: Record<string, unknown> = {};
  return {
    get: async () => ({ ...data }),
    set: async (items: Record<string, unknown>) => void Object.assign(data, items),
    remove: async (key: string) => void delete data[key],
    clear: async () => void Object.keys(data).forEach((key) => delete data[key]),
  };
};

// Enough of the extension APIs to run the real content script on a plain page.
(globalThis as unknown as { chrome: unknown }).chrome = {
  i18n: {
    getMessage: (key: string, subs: string[] = []) =>
      messages[key]?.message.replace(/\$N\$/g, subs[0] ?? '') ?? '',
    getUILanguage: () => lang ?? 'en',
  },
  storage: {
    sync: area(),
    local: area(),
    onChanged: { addListener() {}, removeListener() {} },
  },
  runtime: {
    // Lets a test act as the toolbar icon.
    onMessage: { addListener: (listener: unknown) => Object.assign(globalThis, { sendToContent: listener }) },
  },
};
