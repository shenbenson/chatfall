import { parseLine, type IrcEvent } from './irc';

export interface ChatClient {
  close(): void;
}

export type CreateClient = (channel: string, onEvent: (event: IrcEvent) => void) => ChatClient;

const URL = 'wss://irc-ws.chat.twitch.tv:443';
/** Twitch pings about every 5 minutes, so this long a silence means the socket is dead. */
const WATCHDOG_MS = 6.5 * 60_000;
const MAX_BACKOFF_MS = 30_000;

export const createIrcClient: CreateClient = (channel, onEvent) => {
  let socket: WebSocket | null = null;
  let closed = false;
  let attempts = 0;
  let retryTimer = 0;
  let watchdog = 0;

  const scheduleReconnect = () => {
    if (closed || retryTimer) return;
    const backoff = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempts++);
    retryTimer = window.setTimeout(() => {
      retryTimer = 0;
      connect();
    }, backoff * (0.5 + Math.random() / 2));
  };

  const dropSocket = () => {
    window.clearTimeout(watchdog);
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    socket.close();
    socket = null;
  };

  const feedWatchdog = () => {
    window.clearTimeout(watchdog);
    watchdog = window.setTimeout(() => {
      dropSocket();
      scheduleReconnect();
    }, WATCHDOG_MS);
  };

  const connect = () => {
    dropSocket();
    const ws = new WebSocket(URL);
    socket = ws;
    ws.onopen = () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS SCHMOOPIIE');
      ws.send(`NICK justinfan${10000 + Math.floor(Math.random() * 80000)}`);
      ws.send(`JOIN #${channel}`);
      attempts = 0;
      feedWatchdog();
    };
    ws.onmessage = (frame) => {
      feedWatchdog();
      for (const line of String(frame.data).split('\r\n')) {
        if (!line) continue;
        const event = parseLine(line);
        if (!event) continue;
        if (event.type === 'ping') {
          ws.send(`PONG :${event.payload}`);
        } else if (event.type === 'reconnect') {
          dropSocket();
          scheduleReconnect();
          return;
        } else {
          onEvent(event);
        }
      }
    };
    ws.onclose = () => {
      socket = null;
      window.clearTimeout(watchdog);
      scheduleReconnect();
    };
  };

  connect();
  return {
    close() {
      closed = true;
      window.clearTimeout(retryTimer);
      dropSocket();
    },
  };
};
