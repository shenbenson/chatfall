export interface EmoteRange {
  id: string;
  /** Code point offsets, end exclusive. */
  start: number;
  end: number;
}

export type MessageKind = 'normal' | 'sub' | 'highlighted' | 'first' | 'bits' | 'mention';

export interface ChatMessage {
  id: string;
  login: string;
  displayName: string;
  color: string;
  text: string;
  emotes: EmoteRange[];
  kind: MessageKind;
  isAction: boolean;
}

export type IrcEvent =
  | { type: 'message'; message: ChatMessage }
  | { type: 'room'; roomId: string }
  | { type: 'deleteMessage'; id: string }
  | { type: 'clearUser'; login: string }
  | { type: 'clearChat' }
  | { type: 'ping'; payload: string }
  | { type: 'reconnect' };

const TAG_ESCAPES: Record<string, string> = { ':': ';', s: ' ', '\\': '\\', r: '\r', n: '\n' };

const unescapeTag = (value: string): string =>
  value.includes('\\') ? value.replace(/\\(.?)/g, (_, c: string) => TAG_ESCAPES[c] ?? c) : value;

function parseTags(raw: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) tags.set(part.slice(0, eq), unescapeTag(part.slice(eq + 1)));
  }
  return tags;
}

function parseEmotes(raw: string | undefined): EmoteRange[] {
  if (!raw) return [];
  const ranges: EmoteRange[] = [];
  for (const group of raw.split('/')) {
    const colon = group.indexOf(':');
    if (colon < 0) continue;
    const id = group.slice(0, colon);
    for (const range of group.slice(colon + 1).split(',')) {
      const dash = range.indexOf('-');
      const start = Number(range.slice(0, dash));
      const end = Number(range.slice(dash + 1));
      if (Number.isInteger(start) && Number.isInteger(end)) ranges.push({ id, start, end: end + 1 });
    }
  }
  return ranges.sort((a, b) => a.start - b.start);
}

const ACTION_PREFIX = '\x01ACTION ';

function buildMessage(tags: Map<string, string>, prefix: string, trailing: string, kind: MessageKind): ChatMessage {
  const bang = prefix.indexOf('!');
  const login = tags.get('login') ?? (bang > 0 ? prefix.slice(0, bang) : prefix);
  const isAction = trailing.startsWith(ACTION_PREFIX);
  return {
    id: tags.get('id') ?? '',
    login,
    displayName: tags.get('display-name') || login,
    color: tags.get('color') ?? '',
    text: isAction ? trailing.slice(ACTION_PREFIX.length).replace(/\x01$/, '') : trailing,
    emotes: parseEmotes(tags.get('emotes')),
    kind,
    isAction,
  };
}

export function parseLine(line: string): IrcEvent | null {
  let rest = line;
  let tags = new Map<string, string>();
  if (rest.startsWith('@')) {
    const space = rest.indexOf(' ');
    if (space < 0) return null;
    tags = parseTags(rest.slice(1, space));
    rest = rest.slice(space + 1);
  }
  let prefix = '';
  if (rest.startsWith(':')) {
    const space = rest.indexOf(' ');
    if (space < 0) return null;
    prefix = rest.slice(1, space);
    rest = rest.slice(space + 1);
  }
  const trailingAt = rest.indexOf(' :');
  const trailing = trailingAt >= 0 ? rest.slice(trailingAt + 2) : '';
  const head = trailingAt >= 0 ? rest.slice(0, trailingAt) : rest;
  const space = head.indexOf(' ');
  const command = space >= 0 ? head.slice(0, space) : head;

  switch (command) {
    case 'PRIVMSG': {
      let kind: MessageKind = 'normal';
      if (tags.get('msg-id') === 'highlighted-message') kind = 'highlighted';
      else if (tags.has('bits')) kind = 'bits';
      else if (tags.get('first-msg') === '1') kind = 'first';
      return { type: 'message', message: buildMessage(tags, prefix, trailing, kind) };
    }
    case 'USERNOTICE': {
      // Only subs and gifts with a user-written message appear; system text stays in the chat panel.
      const msgId = tags.get('msg-id') ?? '';
      if (!trailing || !/^(sub|resub|subgift|anonsubgift)$/.test(msgId)) return null;
      return { type: 'message', message: buildMessage(tags, prefix, trailing, 'sub') };
    }
    case 'CLEARMSG': {
      const id = tags.get('target-msg-id');
      return id ? { type: 'deleteMessage', id } : null;
    }
    case 'CLEARCHAT':
      return trailing ? { type: 'clearUser', login: trailing.toLowerCase() } : { type: 'clearChat' };
    case 'ROOMSTATE': {
      const roomId = tags.get('room-id');
      return roomId ? { type: 'room', roomId } : null;
    }
    case 'PING':
      return { type: 'ping', payload: trailing || head.slice(5) };
    case 'RECONNECT':
      return { type: 'reconnect' };
    default:
      return null;
  }
}
