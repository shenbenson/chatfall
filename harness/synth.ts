/** Synthetic chat with the rough shape of a busy channel: spam waves, emotes, CJK, commands, bots, moderation. */
const WAVES = ['LUL', 'KEKW', 'POGGERS', 'OMEGALUL', '哈哈哈哈', '草', 'W', 'LETS GOOO', 'no way', '666666'];
const SENTENCES = [
  'that was actually insane how did he even hit that',
  'chat is this real',
  'he has been practicing that for weeks you can tell',
  '这波操作太秀了吧',
  '主播今天状态不错啊',
  'どうやって勝ったの',
  'first time watching this game, what are the rules?',
  'someone clip that right now please',
  'the timing on that was perfect honestly',
  'ok but why is nobody talking about the music',
];
const BOTS = ['nightbot', 'streamelements'];

export interface LogEntry {
  /** Milliseconds from the start of the log. */
  t: number;
  line: string;
}

function privmsg(id: number, login: string, text: string, extraTags = ''): string {
  const emote = text === 'Kappa' ? 'emotes=25:0-4;' : '';
  return `@badge-info=;color=#9ACD32;display-name=${login};${emote}${extraTags}id=msg-${id} :${login}!${login}@${login}.tmi.twitch.tv PRIVMSG #testchannel :${text}`;
}

/** Deterministic, so runs at different speeds and against different builds are comparable. */
export function synthLog(minutes: number, perSecond: number): LogEntry[] {
  let seed = 42;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]!;

  const entries: LogEntry[] = [
    { t: 0, line: '@room-id=12345;slow=0 :tmi.twitch.tv ROOMSTATE #testchannel' },
  ];
  const total = minutes * 60_000;
  let t = 0;
  let id = 0;
  while (t < total) {
    // Rate swells and falls on a 40s cycle, peaking at about 3x the average.
    const swell = 1 + 2 * Math.max(0, Math.sin((t / 40_000) * Math.PI * 2));
    t += -Math.log(1 - random()) * (1000 / (perSecond * swell * 0.6));
    id++;
    const login = `user${Math.floor(random() * 5000)}`;
    const roll = random();
    let line: string;
    if (roll < 0.45) line = privmsg(id, login, pick(WAVES));
    else if (roll < 0.5) line = privmsg(id, login, `${pick(WAVES)} ${pick(WAVES)} ${pick(WAVES)}`);
    else if (roll < 0.55) line = privmsg(id, login, 'Kappa');
    else if (roll < 0.58) line = privmsg(id, login, '!points');
    else if (roll < 0.6) line = privmsg(id, pick(BOTS), 'Follow the channel for more!');
    else if (roll < 0.61) line = privmsg(id, login, 'great stream today, keep it up', 'first-msg=1;');
    else if (roll < 0.62) line = `@target-msg-id=msg-${Math.max(1, id - 3)};login=${login} :tmi.twitch.tv CLEARMSG #testchannel :x`;
    else line = privmsg(id, login, `${pick(SENTENCES)}${random() < 0.5 ? ` #${id % 50}` : ''}`);
    entries.push({ t, line });
  }
  return entries;
}
