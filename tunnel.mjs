// The public address of the relay: a fixed one from Tailscale Funnel, or a temporary one from Cloudflare.
// Only reports what happens (see the codes in watch.mjs); the terminal and the app show it in their own way.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const windows = process.platform === 'win32';
const WINDOWS_TAILSCALE = 'C:\\Program Files\\Tailscale\\tailscale.exe', WINDOWS_TRAY = 'C:\\Program Files\\Tailscale\\tailscale-ipn.exe';
const LOGIN = /https:\/\/login\.tailscale\.com\/[\w/?=.-]+/;
const find = (...list) => list.find(f => existsSync(f));
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class Tunnel {
  #child; #stopped = false; #timer; #tries = 0;
  // on(code, data): 'startingTailscale', 'connecting', 'signIn' {url}, 'notConnected' {text}, 'allow' {url}, 'address' {url}, 'missing' {program}, 'closed' {text, wait}
  constructor({ port, temp = false, folder, on }) { Object.assign(this, { port, temp, folder, on }); }

  async start() {
    clearTimeout(this.#timer);
    this.#stopped = false;
    if (this.#child || this.starting) return;
    this.starting = true;
    try {
      const program = this.temp ? find(path.join(this.folder, 'cloudflared.exe')) ?? 'cloudflared' : find(WINDOWS_TAILSCALE) ?? 'tailscale';
      if (!this.temp && !(await this.#login(program))) return;
      if (!this.#stopped) this.#open(program);
    } finally { this.starting = false; }
  }
  stop() {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#child?.kill();
  }
  #again(text = '') {
    if (this.#stopped) return;
    const wait = Math.min(60, 5 * 2 ** this.#tries++);
    this.on('closed', { text, wait });
    this.#timer = setTimeout(() => this.start(), wait * 1000);
  }

  // Makes sure Tailscale runs and is signed in. Returns false when it is not there or the user did not sign in.
  async #login(program) {
    const state = () => new Promise(done => execFile(program, ['status', '--json'], { windowsHide: true, timeout: 15_000, maxBuffer: 20_000_000 }, (e, text) => {
      if (e?.code === 'ENOENT') return done('Missing');
      try { done(JSON.parse(text).BackendState); } catch { done(''); }
    }));
    const now = await state();
    if (now === 'Running') return true;
    if (now === 'Missing') { this.on('missing', { program: 'Tailscale' }); return false; }
    // On Windows the tray app must be open, or Tailscale stays disconnected.
    if (windows && existsSync(WINDOWS_TRAY)) {
      this.on('startingTailscale', {});
      spawn(WINDOWS_TRAY, [], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
      for (let i = 0; i < 20 && !this.#stopped; i++) {
        await sleep(1000);
        const s = await state();
        if (s === 'Running') return true;
        if (s === 'NeedsLogin' || (s === 'Stopped' && i >= 5)) break; // needs "tailscale up" below
      }
    }
    if (this.#stopped) return false;
    this.on('connecting', {});
    let text = '';
    await new Promise(done => {
      const up = this.#child = spawn(program, ['up'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let told = false;
      const read = c => {
        text = (text + c).slice(-4000);
        const m = new RegExp(LOGIN.source + '(?=\\s)').exec(text);
        if (m && !told) { told = true; this.on('signIn', { url: m[0] }); }
      };
      up.stdout.on('data', read); up.stderr.on('data', read);
      up.on('error', done); up.on('exit', done);
    });
    this.#child = undefined;
    if (await state() === 'Running') return true;
    if (!this.#stopped) this.on('notConnected', { text: text.trim().slice(-500) });
    return false;
  }

  #open(program) {
    const [args, pattern] = this.temp
      ? [['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${this.port}`], /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/]
      : [['funnel', String(this.port)], /https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net/];
    const child = this.#child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let shown = false, asked = false, over = false, tail = '';
    const read = c => {
      tail = (tail + c).slice(-8000);
      const allow = !this.temp && LOGIN.exec(tail);
      if (allow && !asked) { asked = true; this.on('allow', { url: allow[0] }); }
      const m = pattern.exec(tail);
      if (shown || !m) return;
      shown = true; this.#tries = 0;
      this.on('address', { url: m[0] });
    };
    const end = missing => {
      if (over) return;
      over = true; this.#child = undefined;
      if (missing) this.on('missing', { program: this.temp ? 'cloudflared' : 'Tailscale' });
      else this.#again(shown ? '' : tail.trim().slice(-600));
    };
    child.stdout.on('data', read); child.stderr.on('data', read);
    child.on('error', () => end(true)); child.on('exit', () => end(false));
  }
}
