/** Wide (CJK, kana, hangul, fullwidth) characters take two columns and carry more meaning per glyph. */
export function isWide(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0)!;
    if (codePoint > 0x20) width += isWide(codePoint) ? 2 : 1;
  }
  return width;
}

const MAX_KEY_LENGTH = 64;

/**
 * Reduces a message to a dedup key, so `LUL LUL LUL`, `lul`, `LUUUL`-style and `哈哈哈哈` variants
 * of the same reaction cluster together. Runs in the hot path, so it avoids backtracking regexes.
 */
export function dedupKey(text: string): string {
  const lowered = text.normalize('NFKC').toLowerCase().trim();
  const words = lowered.split(/\s+/);
  const unique: string[] = [];
  for (const word of words) {
    const collapsed = collapseRuns(word);
    if (unique[unique.length - 1] !== collapsed) unique.push(collapsed);
  }
  return smallestPeriod(unique.join(' ').slice(0, MAX_KEY_LENGTH));
}

function collapseRuns(word: string): string {
  let out = '';
  let previous = '';
  for (const char of word) {
    if (char !== previous) out += char;
    previous = char;
  }
  return out;
}

/** `hahaha` -> `ha`. Only whole-string repeats, which keeps this linear for each candidate period. */
function smallestPeriod(value: string): string {
  const length = value.length;
  for (let period = 1; period <= length >> 1; period++) {
    if (length % period !== 0) continue;
    let repeats = true;
    for (let i = period; i < length; i++) {
      if (value.charCodeAt(i) !== value.charCodeAt(i - period)) {
        repeats = false;
        break;
      }
    }
    if (repeats) return value.slice(0, period);
  }
  return value;
}
