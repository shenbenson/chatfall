import type { EmoteRange } from './irc';
import type { AnimatedMode } from '../shared/settings';

export interface ThirdPartyEmote {
  url: string;
  staticUrl: string;
  animated: boolean;
  zeroWidth: boolean;
}

export type Segment =
  | { type: 'text'; text: string }
  | { type: 'emote'; name: string; url: string; staticUrl: string; animated: boolean; zeroWidth: boolean };

const MAX_EMOTES = 10;
const MAX_ANIMATED_PER_MESSAGE = 2;
const MAX_CHARS = 120;

const twitchEmoteUrl = (id: string, animated: boolean): string =>
  `https://static-cdn.jtvnw.net/emoticons/v2/${id}/${animated ? 'default' : 'static'}/dark/2.0`;

export function buildSegments(
  text: string,
  ranges: EmoteRange[],
  lookup: (name: string) => ThirdPartyEmote | undefined,
  animatedMode: AnimatedMode,
): Segment[] {
  const segments: Segment[] = [];
  let emotes = 0;
  let animated = 0;
  let textBuffer = '';

  const flush = () => {
    if (textBuffer) segments.push({ type: 'text', text: textBuffer });
    textBuffer = '';
  };

  const addPlain = (plain: string) => {
    for (const word of plain.split(/(\s+)/)) {
      const emote = word && emotes < MAX_EMOTES ? lookup(word) : undefined;
      if (!emote) {
        textBuffer += word;
        continue;
      }
      flush();
      emotes++;
      const allowAnimated =
        emote.animated &&
        (animatedMode === 'all' || (animatedMode === 'limited' && animated < MAX_ANIMATED_PER_MESSAGE));
      if (allowAnimated) animated++;
      segments.push({
        type: 'emote',
        name: word,
        url: emote.animated && !allowAnimated ? emote.staticUrl : emote.url,
        staticUrl: emote.staticUrl,
        animated: allowAnimated,
        zeroWidth: emote.zeroWidth,
      });
    }
  };

  if (ranges.length === 0) {
    addPlain(text);
  } else {
    // IRC ranges count code points, while JS strings index UTF-16 units.
    const points = Array.from(text);
    let cursor = 0;
    for (const range of ranges) {
      if (range.start < cursor || range.end > points.length) continue;
      addPlain(points.slice(cursor, range.start).join(''));
      if (emotes < MAX_EMOTES) {
        flush();
        emotes++;
        segments.push({
          type: 'emote',
          name: points.slice(range.start, range.end).join(''),
          url: twitchEmoteUrl(range.id, animatedMode !== 'static'),
          staticUrl: twitchEmoteUrl(range.id, false),
          animated: false,
          zeroWidth: false,
        });
      }
      cursor = range.end;
    }
    addPlain(points.slice(cursor).join(''));
  }
  flush();
  return truncate(segments);
}

function truncate(segments: Segment[]): Segment[] {
  let remaining = MAX_CHARS;
  const out: Segment[] = [];
  for (const segment of segments) {
    if (segment.type === 'emote') {
      out.push(segment);
      continue;
    }
    if (remaining <= 0) continue;
    const points = Array.from(segment.text);
    if (points.length > remaining) {
      out.push({ type: 'text', text: `${points.slice(0, remaining).join('')}…` });
      remaining = 0;
    } else {
      out.push(segment);
      remaining -= points.length;
    }
  }
  return out;
}
