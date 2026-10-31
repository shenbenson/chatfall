import { build, context } from 'esbuild';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';

const args = new Set(process.argv.slice(2));
const common = { bundle: true, target: 'chrome116', logLevel: 'info', legalComments: 'none' };

/** Zips a directory with its files at the archive root, which is what the stores require. */
function zipDirectory(dir) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const names = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => `${entry.parentPath}/${entry.name}`.replaceAll('\\', '/').slice(dir.length + 1))
    .sort();
  for (const name of names) {
    const data = readFileSync(`${dir}/${name}`);
    const packed = deflateRawSync(data);
    const path = Buffer.from(name);
    // Version, UTF-8 flag, deflate, then a fixed 1980-01-01 timestamp so builds are reproducible.
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(0x0800, 2);
    shared.writeUInt16LE(8, 4);
    shared.writeUInt16LE(0x0021, 8);
    shared.writeUInt32LE(crc32(data), 10);
    shared.writeUInt32LE(packed.length, 14);
    shared.writeUInt32LE(data.length, 18);
    shared.writeUInt16LE(path.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), shared, path, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    centrals.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), shared, tail, path]));
    locals.push(local);
    offset += local.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

/** Renders the icon (rounded square with three flying lines) to a PNG without any image dependency. */
function iconPng(size) {
  const scale = size / 16;
  const inRect = (x, y, x0, y0, x1, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let py = 0; py < size; py++) {
    const row = py * (size * 4 + 1);
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / scale;
      const y = (py + 0.5) / scale;
      const r = 3.5;
      const cx = Math.min(Math.max(x, r), 16 - r);
      const cy = Math.min(Math.max(y, r), 16 - r);
      const inside = (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
      const line =
        inRect(x, y, 3, 4, 13, 5.6) || inRect(x, y, 6, 7.2, 13, 8.8) || inRect(x, y, 3, 10.4, 10, 12);
      const offset = row + 1 + px * 4;
      if (!inside) continue;
      raw[offset] = line ? 255 : 0x91;
      raw[offset + 1] = line ? 255 : 0x47;
      raw[offset + 2] = 255;
      raw[offset + 3] = 255;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function copyStatic(out) {
  mkdirSync(`${out}/icons`, { recursive: true });
  cpSync('static', out, { recursive: true });
  cpSync('src/content/content.css', `${out}/content.css`);
  for (const size of [16, 32, 48, 128]) writeFileSync(`${out}/icons/${size}.png`, iconPng(size));
}

const extension = {
  ...common,
  entryPoints: {
    content: 'src/content/index.ts',
    popup: 'src/popup/popup.ts',
  },
  outdir: 'dist',
  format: 'iife',
};

if (args.has('--harness')) {
  rmSync('dist-harness', { recursive: true, force: true });
  await build({
    ...common,
    entryPoints: { harness: 'harness/harness.ts', popup: 'harness/popup.ts' },
    outdir: 'dist-harness',
    format: 'iife',
    sourcemap: true,
  });
  cpSync('harness/index.html', 'dist-harness/index.html');
  cpSync('src/content/content.css', 'dist-harness/content.css');
  cpSync('static/popup.html', 'dist-harness/popup.html');
  cpSync('static/popup.css', 'dist-harness/popup.css');
} else {
  rmSync('dist', { recursive: true, force: true });
  copyStatic('dist');
  if (args.has('--watch')) {
    const ctx = await context({ ...extension, sourcemap: true });
    await ctx.watch();
  } else {
    await build({ ...extension, minify: args.has('--zip') });
    if (args.has('--zip')) {
      writeFileSync('chatfall.zip', zipDirectory('dist'));
    }
  }
}
