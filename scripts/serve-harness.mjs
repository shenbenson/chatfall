import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const PORT = Number(process.env.PORT ?? 4173);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.map': 'application/json', '.jsonl': 'application/x-ndjson' };

createServer((request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname));
  let file;
  if (/^[\\/]logs[\\/][^\\/]+\.jsonl$/.test(path)) file = join('harness', path);
  else if (extname(path)) file = join('dist-harness', path);
  // Any other path is the "channel page", so the content script's routing runs for real.
  else file = 'dist-harness/index.html';
  if (!existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
}).listen(PORT, '127.0.0.1', () => console.log(`Harness: http://localhost:${PORT}/testchannel?speed=1`));
