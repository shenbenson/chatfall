// Usage: npm run record -- <channel> <minutes>
// Records public chat anonymously to harness/logs/<channel>.jsonl for replay. Logs contain real
// usernames, so that folder is gitignored.
import { createWriteStream, mkdirSync } from 'node:fs';

const [channel, minutes = '30'] = process.argv.slice(2);
if (!channel) {
  console.error('Usage: npm run record -- <channel> <minutes>');
  process.exit(1);
}
mkdirSync('harness/logs', { recursive: true });
const out = createWriteStream(`harness/logs/${channel.toLowerCase()}.jsonl`);
const socket = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
let start = 0;
let count = 0;

socket.onopen = () => {
  socket.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
  socket.send('PASS SCHMOOPIIE');
  socket.send(`NICK justinfan${10000 + Math.floor(Math.random() * 80000)}`);
  socket.send(`JOIN #${channel.toLowerCase()}`);
  start = Date.now();
  setTimeout(() => {
    socket.close();
    out.end(() => {
      console.log(`Recorded ${count} lines`);
      process.exit(0);
    });
  }, Number(minutes) * 60_000);
};
socket.onmessage = ({ data }) => {
  for (const line of String(data).split('\r\n')) {
    if (!line) continue;
    if (line.startsWith('PING')) socket.send('PONG :tmi.twitch.tv');
    else if (/ (PRIVMSG|USERNOTICE|CLEARMSG|CLEARCHAT|ROOMSTATE) /.test(line)) {
      out.write(`${JSON.stringify({ t: Date.now() - start, line })}\n`);
      count++;
    }
  }
};
