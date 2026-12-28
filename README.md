# Chatfall for Twitch

A Chrome extension that flies Twitch chat across the video as danmaku (弹幕) comments.

- **Live overlay** that survives theatre mode, fullscreen, player remounts and channel changes
- **Emotes:** Twitch, BTTV, FFZ and 7TV, including animated and zero-width emotes
- **Filters:** commands, bots, emote-only messages, short messages, blocked words and users
- **Merging:** repeated reactions become a single comment with a ×N badge
- **Moderation:** deleted messages and banned users' messages leave the screen
- **Chat delay** to line chat up with your stream delay
- **Controls:** player buttons, a settings popup with quick and advanced views, presets, live stats, a toolbar menu, and a hotkey (Alt+D)
- **Fullscreen chat box** (press Enter) that sends through Twitch's own chat input, so no login token touches the extension
- **Settings:** global and per-channel, with import and export, in English and Chinese

## Install from source

```bash
npm install
```

```bash
npm run build
```

Then open `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, and select `dist/`.

## Development

| Command | What it does |
| --- | --- |
| `npm run watch` | Rebuilds on change |
| `npm test` | Runs unit tests |
| `npm run typecheck` | Runs the TypeScript checker |
| `npm run harness` | Serves the replay harness at `http://localhost:4173/testchannel` |
| `npm run record -- <channel> <minutes>` | Records public chat to `harness/logs/` (gitignored) |
| `npm run package` | Writes a minified `chatfall.zip` |

## Replay harness

The harness runs the real content script against a mock of Twitch's player markup. It has these URL parameters:

- `log=<name>`: replay `harness/logs/<name>.jsonl` instead of synthetic chat
- `speed=1|3|10`: replay speed
- `rate=<n>`: average messages per second for synthetic chat
- `settings=<json>`: settings to start with (defaults to the heaviest density)
- `lang=zh`: show the UI in Chinese

`window.harness.metrics()` returns batch time, frame pacing, long tasks and pipeline counts. Keep the tab visible, because browsers throttle hidden pages.

## How it's built

`IRC → delay queue → per-frame batch → filters and merging → rate limit → image decode → lane allocation → pooled WAAPI animation`

Comments are compositor-driven `transform` animations from a pool of 150 nodes, so no JavaScript runs per frame. Lanes are chosen analytically at spawn, which guarantees that comments in a lane never touch.

Twitch's markup can change. The selectors the extension depends on are all in `src/content/player.ts` and `src/content/chatBox.ts`.

## Contact

Made with ❤️ by [YuMoLab](https://yumolab.com). Contact us at [twitch@yumolab.com](mailto:twitch@yumolab.com).
