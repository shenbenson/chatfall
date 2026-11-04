import './chromeStub';
import { parseLine } from '../src/core/irc';
import type { CreateClient } from '../src/core/ircClient';
import { App } from '../src/content/main';
import { saveGlobal } from '../src/shared/storage';
import { sanitize } from '../src/shared/settings';
import { synthLog, type LogEntry } from './synth';

const params = new URLSearchParams(location.search);
const speed = Number(params.get('speed') ?? 1);
const logName = params.get('log');
const perSecond = Number(params.get('rate') ?? 30);
/** The logged-in viewer, as Twitch's `login` cookie would name them. */
const VIEWER = 'harnessviewer';

/** Delivers a raw IRC line to the open channel, as Twitch echoes a sent message back. */
let deliver: ((line: string) => void) | null = null;

async function loadLog(): Promise<LogEntry[]> {
  if (!logName) return synthLog(30, perSecond);
  const text = await (await fetch(`/logs/${encodeURIComponent(logName)}.jsonl`)).text();
  return text.trim().split('\n').map((line) => JSON.parse(line) as LogEntry);
}

/** Feeds a log through the real parser on the original timing, scaled by `speed`. */
const replayClient =
  (log: LogEntry[]): CreateClient =>
  (_channel, onEvent) => {
    const start = performance.now();
    let cursor = 0;
    deliver = (line) => {
      const event = parseLine(line);
      if (event) onEvent(event);
    };
    const timer = window.setInterval(() => {
      const elapsed = (performance.now() - start) * speed;
      while (cursor < log.length && log[cursor]!.t <= elapsed) {
        const event = parseLine(log[cursor]!.line);
        if (event && event.type !== 'ping' && event.type !== 'reconnect') onEvent(event);
        cursor++;
      }
    }, 10);
    return { close: () => window.clearInterval(timer) };
  };

/** A real playing video, so the compositor has the same kind of layer to blend as on Twitch. */
function startVideo(): void {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext('2d')!;
  const draw = () => {
    const hue = (performance.now() / 40) % 360;
    context.fillStyle = `hsl(${hue} 30% 22%)`;
    context.fillRect(0, 0, 1280, 720);
    context.fillStyle = `hsl(${(hue + 40) % 360} 35% 32%)`;
    context.fillRect((performance.now() / 8) % 1280, 240, 240, 240);
    requestAnimationFrame(draw);
  };
  draw();
  const video = document.querySelector('video')!;
  video.srcObject = canvas.captureStream(60);
  void video.play();
}

/**
 * Like Twitch's Slate editor, text only counts once the editor has handled it itself. Text the
 * browser writes into the DOM directly is ignored, and the send button sends the editor's value.
 */
function mockTwitchChat(): void {
  const input = document.querySelector<HTMLElement>('[data-a-target="chat-input"]')!;
  let value = '';
  input.addEventListener('paste', (event) => {
    event.preventDefault();
    value = event.clipboardData?.getData('text/plain') ?? '';
    input.textContent = value;
  });
  document.querySelector('[data-a-target="chat-send-button"]')!.addEventListener('click', () => {
    if (!value) return;
    (window as unknown as { sentMessages: string[] }).sentMessages.push(value);
    const id = `sent-${Date.now()}`;
    deliver?.(`@color=#1E90FF;display-name=${VIEWER};emotes=;id=${id} :${VIEWER}!${VIEWER}@${VIEWER}.tmi.twitch.tv PRIVMSG #testchannel :${value}`);
    value = '';
    input.textContent = '';
  });
  (window as unknown as { sentMessages: string[] }).sentMessages = [];
}

/** Like Twitch, the controls hide after a few seconds without the mouse moving over the player. */
function mockIdleControls(): void {
  const root = document.querySelector<HTMLElement>('[data-a-target="video-player"]')!;
  const bar = document.querySelector<HTMLElement>('[data-a-target="player-controls"]')!;
  let timer = 0;
  const wake = () => {
    bar.setAttribute('data-a-visible', 'true');
    window.clearTimeout(timer);
    timer = window.setTimeout(() => bar.setAttribute('data-a-visible', 'false'), 5000);
  };
  root.addEventListener('mousemove', wake);
  wake();
}

/** Frame pacing for the readout. This loop is the harness measuring itself, not part of the overlay. */
function trackFrames() {
  const frames = { count: 0, over20: 0, worst: 0, last: performance.now() };
  const tick = (now: number) => {
    const delta = now - frames.last;
    frames.last = now;
    frames.count++;
    if (delta > 20) frames.over20++;
    if (delta > frames.worst) frames.worst = delta;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return frames;
}

async function main(): Promise<void> {
  const log = await loadLog();
  const overrides = params.get('settings');
  await saveGlobal(sanitize(overrides ? JSON.parse(overrides) : { density: 40, duration: 8, area: '100' }));
  document.cookie = `login=${VIEWER}; path=/`;
  startVideo();
  mockTwitchChat();
  mockIdleControls();
  document.querySelector('[data-a-target="player-fullscreen-button"]')!.addEventListener('click', () => {
    const container = document.querySelector('.video-player')!;
    void (document.fullscreenElement ? document.exitFullscreen() : container.requestFullscreen());
  });
  const app = new App(replayClient(log));
  await app.start();

  const frames = trackFrames();
  const readout = document.getElementById('readout')!;
  const started = performance.now();
  const metrics = () => {
    const debug = app.debug();
    if (!debug) return { error: 'Open a channel path, like /testchannel' };
    const { stats } = debug;
    const seconds = (performance.now() - started) / 1000;
    return {
      seconds: Math.round(seconds),
      speed,
      received: stats.received,
      receivedPerSec: Math.round(stats.received / seconds),
      shown: stats.shown,
      merged: stats.deduped,
      filtered: stats.filtered,
      dropped: stats.dropped,
      moderated: stats.moderated,
      onScreen: debug.onScreen,
      batches: stats.batches,
      batchMsAvg: Number(stats.batchMsAvg.toFixed(3)),
      batchMsMax: Number(stats.batchMsMax.toFixed(2)),
      longTasks: stats.longTasks,
      fps: Math.round(frames.count / seconds),
      framesOver20ms: frames.over20,
      worstFrameMs: Math.round(frames.worst),
    };
  };
  (window as unknown as { harness: unknown }).harness = { metrics };
  setInterval(() => (readout.textContent = JSON.stringify(metrics(), null, 1).replace(/[{}"]/g, '')), 1000);
}

void main();
