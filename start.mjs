// Starts Choro Relay: the rooms, the server, the tunnel, and the window where the user watches and answers.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { Console } from 'node:console';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Events } from './events.mjs';
import { family, Hub, ROOM_NAME, RoomError } from './hub.mjs';
import { openDoor } from './server.mjs';
import { openScreen } from './screen.mjs';
import { defaultFolder, Store } from './store.mjs';
import { Tunnel } from './tunnel.mjs';
import { ENGLISH, Watch } from './watch.mjs';

const PORT = Number(process.env.CHORO_PORT ?? 47821); // fixed, so sessions on this PC keep the same address
const out = openScreen();
globalThis.console = new Console(out);
async function quit(code) { await out.close(); process.exit(code); }
const screen = readline.createInterface({ input: process.stdin, output: out, terminal: process.stdout.isTTY === true && process.stdin.isTTY === true, prompt: 'lobby> ' });
const folder = path.dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';

function openBrowser(url) {
  if (windows) spawn('rundll32', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore' }).on('error', () => {});
}
function copy(text) {
  return windows && !!text && spawnSync('clip', { input: text }).status === 0;
}

const store = new Store(defaultFolder());
const hub = new Hub(store), events = new Events(hub);
let open = null; // the room that typed text goes to; null = the lobby, outside all rooms
let server;
try {
  server = await openDoor(hub, events, { port: PORT, log: line => {
    try { appendFileSync(path.join(folder, 'log.txt'), line + '\r\n'); } catch { /* the relay works without the log */ }
  } });
} catch (e) {
  console.log(e.code === 'EADDRINUSE' ? 'Choro Relay is already running in another window.' : `Could not start: ${e.message}`);
  await quit(1);
}
hub.onEvent = event;
hub.openRoom = () => open;
const news = (code, d) => note(ENGLISH[code](d));
events.onNote = news;
const watch = new Watch(hub, news);
store.onError = e => { if (!warned) show(`!! Could not save to ${store.folder}: ${e.message}. Sessions may have to join again after a restart.`); warned = true; };
let warned = false;
if (store.damaged) console.log(`The saved state was damaged, so sessions have to join again. The old file is kept as ${path.join(store.folder, 'state.bad.json')}`);
const port = server.address().port;
let baseUrl = '';
let tunnel;
const stop = code => { store.flush(); tunnel?.stop(); quit(code); };
for (const x of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(x, () => stop(0));

// ---- the window ----
const colors = out.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (colors ? `\x1b[${code}m${text}\x1b[0m` : text);
const gray = text => paint('90', text), bold = text => paint('1;97', text);
// One color family per kind of AI, one shade per session.
const SHADES = { claude: [208, 173, 216, 202, 180], gpt: [42, 114, 35, 157, 71], codex: [39, 80, 75, 31, 117], ai: [141, 177, 104, 183, 99] };
function nameColor(name) {
  const m = [...hub.members.values()].find(x => x.name === name), shades = SHADES[m && family(m.name) === 'ai' ? family(m.app) : family(name)];
  const n = /(\d+)$/.exec(name)?.[1] ?? [...name].reduce((sum, c) => sum + c.charCodeAt(0), 0);
  return `1;38;5;${shades[(Number(n) + shades.length - 1) % shades.length]}`;
}
const who = name => (name === 'user' ? bold('you') : paint(nameColor(name), name));
// Things that wait for the user: yellow, or red when they are risky.
const asking = (label, text, risky = false) => `${paint(risky ? '1;97;41' : '1;30;43', ` ${label} `)} ${paint(risky ? '91' : '93', text)}`;

// Control characters that could fake the screen are removed.
const clean = s => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');
const clock = time => new Date(time).toTimeString().slice(0, 5);
const target = to => (to ? gray(' -> ') + to.map(who).join(', ') : '');
const line = ({ room, time, from, to, text }) => `${gray(`[${room}] ${clock(time)}`)}  ${who(from)}${target(to)}  ${clean(text).split('\n').join('\n    ')}`;
const state = name => { const m = hub.find(name); return who(name) + (hub.isThinking(m) ? gray(` (thinking, ${Math.round((Date.now() - m.busy) / 1000)}s)`) : hub.hears(m) ? '' : paint('93', ' (asleep)')); };
const roomList = () => [...hub.rooms.values()].map(r => {
  const flags = [r.review ? 'asks first' : '', r.paused ? 'PAUSED' : '', r.limit ? `limit ${r.limit}` : '', r.save ? 'saved' : ''].filter(Boolean).join(', ');
  return `${r.name === open ? '*' : ' '} ${bold(r.name)}: ${hub.names(r.name).map(state).join(', ') || gray('nobody')}${flags ? gray(`  (${flags})`) : ''}`;
}).join('\n');
let onScreen = null; // the item the user was asked about; y and n apply only to this one

// Prints a line without erasing what the user is typing.
function show(text) {
  readline.clearLine(out, 0);
  readline.cursorTo(out, 0);
  console.log(text);
  screen.prompt(true);
}
const note = text => show(gray(`(${text})`));
// In a room only that room is shown. The lobby shows all rooms.
function event(e) {
  if (e.kind === 'state') return void setImmediate(showThinking); // after the message itself
  if (e.kind === 'left') news('left', e);
  else if (e.kind === 'joined') show(`${who(e.name)} ${gray(`is now in ${e.room}`)}`);
  else if (e.kind === 'limit') news('limit', e);
  else if (e.from !== 'user' && !approving && (open === null || open === e.room)) show(line(e));
}
const QUESTION = {
  join: q => `${asking('JOIN', '')}${who(q.from.name)} ${paint('93', q.returning ? 'wants to COME BACK and replace the old session of that name.' : `wants to join${q.room ? ` room ${q.room}${q.isNew ? ' (new)' : ''}` : ''}.`)}${q.code ? paint('93', ` Code: ${q.code}. Allow only if your AI told you the same code.`) : ''}  ${paint('93', roomFor(q) ? `y = put it in ${roomFor(q)}, n = no` : hub.rooms.size ? 'y ROOM = put it in that room, n = no' : 'Make a room first: /new ROOM')}`,
  login: q => `${asking('SIGN IN', `${q.from.name} (${clean(q.site)}). Code: ${q.code}. Allow only if your browser shows the same code.  y / n`, !q.known)}${q.known ? '' : `\n${paint('91', `!! This relay does not know ${clean(q.site)}. Allow it only if you are connecting that app right now.`)}`}`,
  message: q => `${line({ ...q, from: q.from.name, time: Date.now() })}\n${asking('DELIVER?', 'y / n')}`,
  share: q => `${asking('SECRET FILES?', `${q.from.name} wants to share files that may hold PASSWORDS OR KEYS with ${q.to ? q.to.join(', ') : `everyone in ${q.room}`}.  y / n`, true)}\n${q.files.map(f => paint(f.secret ? '91' : '90', `${f.secret ? ' !! ' : '    '}${clean(f.path)}  (${Math.ceil(f.bytes / 1024)} KB)`)).join('\n')}`,
  ask: q => `${asking('PERMISSION', '')}${who(q.from.name)} ${paint('93', `asks:  ${clean(q.text).split('\n').join('\n    ')}\n    y / n`)}`,
};
// Where a joining session goes on a plain y: the room it asked for, the open room, or the only room there is.
const roomFor = q => q.room ?? open ?? (hub.rooms.size === 1 ? [...hub.rooms.keys()][0] : undefined);
// Asks one thing at a time, so it is always clear what y refers to.
function present() {
  const q = hub.queue[0] ?? null;
  if (q === onScreen) return;
  onScreen = q;
  if (q) show(`${q.kind === 'message' ? '' : '\x07'}${QUESTION[q.kind](q)}${hub.queue.length > 1 ? gray(`  (${hub.queue.length - 1} more waiting)`) : ''}`);
}
setInterval(present, 200);

let approving = false; // an approved message is already on the screen
function decide(yes, where, q = onScreen) {
  if (!q) return note('nothing is waiting for an answer');
  if (where && q.kind !== 'join') return note('a room name works only when a session wants to join; answer y or n');
  if (yes && q.kind === 'join') {
    if (where) where = existing(where).name;
    else if (!(where = roomFor(q))) return note(hub.rooms.size ? 'which room? y ROOM' : 'make a room first: /new ROOM');
  }
  approving = true;
  let ok;
  try { ok = hub.answer(q, yes, where); } finally { approving = false; }
  // If the item is gone, the answer never moves to the next one.
  note(!ok ? 'that request is already gone' : yes && where ? `${q.from.name} is now in ${where}` : `${q.kind} from ${q.from.name}: ${yes ? 'allowed' : 'blocked'}`);
  present();
}

const roomNamed = name => hub.rooms.get(String(name).normalize('NFC').toLowerCase());
const existing = name => roomNamed(name) ?? (() => { throw new RoomError(`there is no room ${name}; /new ${name} makes it`); })();
const here = () => open ?? (() => { throw new RoomError('you are in the lobby; open a room first: /room ROOM'); })();
function go(name) {
  open = name;
  screen.setPrompt(promptText());
}
// The prompt tells who has taken a message and is working on an answer. It is redrawn only when that changes,
// so it does not get in the way of typing.
function promptText() {
  const busy = hub.names(open ?? undefined).filter(n => hub.isThinking(hub.find(n)));
  return `${open ?? 'lobby'}${busy.length ? ` (${busy.slice(0, 3).join(', ')}${busy.length > 3 ? ` +${busy.length - 3}` : ''} thinking...)` : ''}> `;
}
function showThinking() {
  const now = promptText();
  if (now === screen.getPrompt()) return;
  screen.setPrompt(now);
  screen.prompt(true);
}
setInterval(showThinking, 1000);
const COMMANDS = {
  '/rooms': () => {
    const waiting = hub.queue.filter(q => q.kind === 'join').map(q => who(q.from.name));
    show([roomList() || gray('(no rooms yet)'), waiting.length && `${paint('93', 'waiting for a room:')} ${waiting.join(', ')}`, hub.locked && gray('(locked: no new sessions)')].filter(Boolean).join('\n'));
  },
  '/new': name => {
    if (!ROOM_NAME.test(name ?? '')) return note('use /new ROOM; letters, digits, - and _');
    if (roomNamed(name)) return note(`room ${name} is already there`);
    note(`room ${hub.room(name).name} is ready`);
    if (onScreen?.kind === 'join') { onScreen = null; present(); } // the question can now name a room
  },
  '/room': name => {
    if (!name) return COMMANDS['/rooms']();
    const r = existing(name);
    go(r.name);
    const past = r.messages.filter(m => !m.notice).slice(-20);
    show(`${gray('----')} ${bold(r.name)}: ${hub.names(r.name).map(who).join(', ') || gray('nobody here yet')} ${gray('----')}${past.map(m => `\n${line({ ...m, room: r.name })}`).join('')}`);
  },
  '/lobby': () => { go(null); COMMANDS['/rooms'](); },
  '/add': (name, where) => {
    const room = where ? existing(where).name : here();
    const q = hub.queue.find(x => x.kind === 'join' && x.from.name.toLowerCase() === name?.toLowerCase());
    if (q) return decide(true, room, q);
    if (!name || !hub.find(name)) return note('no session with that name; see /rooms');
    note(`${hub.move(name, room).name} is now in ${room}`);
  },
  '/rename': (name, next) => { if (!name || !next) return note('use /rename NAME NEWNAME'); const old = hub.find(name)?.name; note(`${old ?? name} is now called ${hub.rename(name, next).name}`); },
  '/close': name => {
    const r = existing(name ?? here());
    hub.close(r.name);
    if (open === r.name) go(null);
    note(`room ${r.name} closed`);
  },
  '/kick': name => { if (!name || !hub.kick(name)) note('no session with that name'); },
  '/logins': () => show([...hub.accounts.values()].map(a => `  ${a.name} (${a.site}): ${[...hub.members.values()].filter(m => m.approved && m.account === a.id).map(m => who(m.name)).join(', ') || gray('no sessions')}`).join('\n') || gray('(no app is signed in)')),
  '/logout': name => note(name && hub.logout(name) ? 'signed out' : 'no login with that name; see /logins'),
  '/auto': () => { const r = here(); approving = true; try { hub.setReview(r, false); } finally { approving = false; } note(`${r}: messages are now delivered without asking`); },
  '/review': () => { hub.setReview(here(), true); note(`${open}: the window now asks before each message`); },
  '/pause': () => { hub.pause(here(), true); note(`${open} is paused`); },
  '/resume': () => { hub.pause(here(), false); note(`${open}: the discussion can go on`); },
  '/limit': n => {
    const r = here();
    if (!/^\d{1,6}$/.test(n ?? '')) return note('use /limit 50, or /limit 0 for no limit');
    hub.setLimit(r, Number(n));
    note(Number(n) ? `${r}: ${Number(n)} messages per session, counting from now` : `${r}: no message limit`);
  },
  '/save': how => {
    const r = here();
    if (how !== 'on' && how !== 'off') return note(`${r}: messages are ${hub.rooms.get(r).save ? '' : 'not '}saved; use /save on or /save off`);
    hub.setSave(r, how === 'on');
    note(how === 'on' ? `${r}: messages are saved in ${store.folder}` : `${r}: messages are not saved, and the saved copy is deleted`);
  },
  '/end': () => { hub.clear(here()); note(`${open}: all messages and files deleted`); },
  '/lock': () => { hub.locked = true; hub.changed(); note('new sessions and logins are refused'); },
  '/unlock': () => { hub.locked = false; hub.changed(); note('new sessions can ask to join'); },
  '/address': () => show(copy(`${baseUrl}/mcp`) ? gray('(address copied)') : `${baseUrl || `http://127.0.0.1:${port}`}/mcp`),
};

// Replaces the line the user typed with the same line as it looks in the room.
function said(raw, room, to, text) {
  if (out.isTTY) {
    screen.line = raw; screen.cursor = raw.length;
    const { rows } = screen.getCursorPos();
    screen.line = ''; screen.cursor = 0;
    readline.moveCursor(out, 0, -(rows + 1));
    readline.cursorTo(out, 0);
    readline.clearScreenDown(out);
  }
  show(line({ room, time: Date.now(), from: 'user', to, text }));
}
function typed(raw) {
  const text = raw.trim();
  // Also accept the same keys on a Korean keyboard layout.
  const yes = /^(?:y|\u315b)(?:\s+(\S+))?$/i.exec(text);
  if (yes && (!yes[1] || ROOM_NAME.test(yes[1]))) return decide(true, yes[1]);
  if (/^(n|\u315c)$/i.test(text)) return decide(false);
  if (text.startsWith('/')) {
    const [cmd, ...args] = text.split(/\s+/);
    return Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd](...args) : note('unknown command; README.md lists them all');
  }
  if (text.length > 8000) return note('too long; the limit is 8000 characters');
  if (text.startsWith('@')) {
    const m = /^@(\S+)\s+([\s\S]+)$/.exec(text), to = m?.[1].split(',').map(hub.find);
    if (!m || to.includes(undefined)) return note(`use @name text; connected: ${hub.names().join(', ') || 'nobody'}`);
    const rooms = [...new Set(to.map(x => x.room))];
    for (const room of rooms) watch.said(room, m[2], to.filter(x => x.room === room).map(x => x.name));
    return said(raw, rooms.join(', '), to.map(x => x.name), m[2]);
  }
  if (!text) return screen.prompt();
  watch.said(here(), text);
  said(raw, open, null, text);
}
screen.on('line', raw => {
  try { typed(raw); } catch (e) { note(e instanceof RoomError ? e.message : `error: ${e.message}`); }
});
screen.on('SIGINT', () => stop(0));

// Clicking an old Windows console starts selecting text, and nothing new is shown until the user stops. Turn that off
// for this window. It is only a comfort: if it fails, everything else still works.
if (windows && out.isTTY) {
  spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', `
$k = Add-Type -PassThru -Name Console -Namespace Choro -MemberDefinition '
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr CreateFile(string n, uint a, uint s, IntPtr p, uint c, uint f, IntPtr t);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);'
$h = $k::CreateFile('CONIN$', 3221225472, 3, [IntPtr]::Zero, 3, 0, [IntPtr]::Zero)
$m = [uint32]0
if ($k::GetConsoleMode($h, [ref]$m)) { [void]$k::SetConsoleMode($h, ($m -bor 0x80) -band 0xFFFFFFBF) }`], { stdio: 'ignore' }).on('error', () => {});
}

// ---- the tunnel ----
// Opened last: remembered sessions may already be talking while this runs.
// "node start.mjs temp" uses a temporary address that needs no account.
let known = false;
tunnel = new Tunnel({ port, temp: process.argv[2] === 'temp', folder, on(code, d) {
  if (code !== 'address') {
    if (d.url) openBrowser(d.url);
    return show(ENGLISH[code](d) + (code === 'missing' ? `\nhttp://127.0.0.1:${port}/mcp` : ''));
  }
  server.publicAddress = baseUrl = d.url;
  if (hub.address !== baseUrl) copy(`${baseUrl}/mcp`); // new: the user has to paste it into their apps
  hub.address = baseUrl; hub.changed();
  if (!known) show(`${baseUrl}/mcp`); else note('connected again');
  known = true;
} });
tunnel.start();
