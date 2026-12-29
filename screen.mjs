// Writes to the window from a separate process.
// A Windows console stops accepting text while the user is selecting something in it, and whoever writes to it is
// stuck until they finish. Only this small process gets stuck; the relay keeps answering.
import { spawn } from 'node:child_process';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
if (process.argv[1] === self) {
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => {}); // the relay decides when to stop
  process.stdout.on('error', () => process.exit());
  process.stdin.pipe(process.stdout, { end: false });
  process.stdin.on('end', () => process.stdout.write('', () => process.exit()));
}

export function openScreen() {
  const writer = spawn(process.execPath, [self], { stdio: ['pipe', 'inherit', 'inherit'] });
  let alive = true;
  const gone = () => { alive = false; };
  writer.on('error', gone); writer.on('exit', gone); writer.stdin.on('error', gone);
  const out = new Writable({
    decodeStrings: false,
    write(chunk, encoding, done) {
      if (!alive) process.stdout.write(chunk);
      else if (writer.stdin.writableLength < 5_000_000) writer.stdin.write(chunk); // a window left stuck for hours must not eat the memory
      done();
    },
  });
  Object.defineProperties(out, { isTTY: { get: () => process.stdout.isTTY }, columns: { get: () => process.stdout.columns }, rows: { get: () => process.stdout.rows } });
  process.stdout.on('resize', () => out.emit('resize'));
  // Finishes writing, but does not wait for a stuck window.
  out.close = () => new Promise(done => { if (!alive) return done(); writer.on('exit', done); writer.stdin.end(); setTimeout(done, 1000); });
  return out;
}
