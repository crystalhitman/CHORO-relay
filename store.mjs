// Keeps the relay's state on this PC, in the user's own profile folder, so sessions stay connected after a restart.
// state.json holds rooms, members, logins and wake-up subscriptions. chat-<room>.jsonl exists only for rooms with /save on.
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const defaultFolder = () => process.env.CHORO_DATA
  ?? (process.platform === 'win32' && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'choro-relay') : path.join(homedir(), '.choro-relay'));

export class Store {
  #timer; #make;
  onError = () => {};
  constructor(folder) {
    this.folder = folder;
    this.file = path.join(folder, 'state.json');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }
  // Returns the saved state, or null. A damaged file is kept as state.bad.json instead of being lost.
  load() {
    if (!existsSync(this.file)) return null;
    try {
      const x = JSON.parse(readFileSync(this.file, 'utf8'));
      if (x?.version !== 2) throw new Error('unknown version');
      return x;
    } catch {
      copyFileSync(this.file, path.join(this.folder, 'state.bad.json'));
      this.damaged = true;
      return null;
    }
  }
  // Saves shortly after a change, so a burst of changes is written once.
  save(make) {
    this.#make = make;
    this.#timer ??= setTimeout(() => this.flush(), 200);
  }
  flush() {
    clearTimeout(this.#timer); this.#timer = undefined;
    if (!this.#make) return;
    try {
      const next = `${this.file}.new`; // written beside the old file and swapped in, so a crash never leaves half a file
      writeFileSync(next, JSON.stringify(this.#make()), { mode: 0o600 });
      renameSync(next, this.file);
      this.#make = undefined;
    } catch (e) { this.onError(e); }
  }

  #chat = room => path.join(this.folder, `chat-${room}.jsonl`);
  addChat(room, msg) {
    try { appendFileSync(this.#chat(room), JSON.stringify(msg) + '\n', { mode: 0o600 }); } catch (e) { this.onError(e); }
  }
  // Starts a saved copy with the messages that are still in memory.
  startChat(room, messages) {
    try { writeFileSync(this.#chat(room), messages.map(m => JSON.stringify(m) + '\n').join(''), { mode: 0o600 }); chmodSync(this.#chat(room), 0o600); } catch (e) { this.onError(e); }
  }
  dropChat(room) { try { rmSync(this.#chat(room), { force: true }); } catch (e) { this.onError(e); } }
  // The newest messages. The file itself keeps all of them.
  readChat(room, count) {
    if (!existsSync(this.#chat(room))) return [];
    const text = readFileSync(this.#chat(room), 'utf8');
    if (text && !text.endsWith('\n')) appendFileSync(this.#chat(room), '\n'); // the last line was cut off by a crash
    return text.split('\n').flatMap(l => { try { const m = JSON.parse(l); return Number.isSafeInteger(m.seq) && typeof m.text === 'string' ? [m] : []; } catch { return []; } }).slice(-count);
  }
}
