// The Choro Relay app: the same relay as start.mjs, with a real window instead of a terminal.
// The window talks to the relay only through the functions in ACTIONS. No web page and no port can reach them.
import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeImage, Notification, session, shell, Tray } from 'electron';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Events } from '../events.mjs';
import { family, Hub, ROOM_NAME, RoomError } from '../hub.mjs';
import { openDoor } from '../server.mjs';
import { defaultFolder, Store } from '../store.mjs';
import { Tunnel } from '../tunnel.mjs';
import { Watch } from '../watch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), PAGE = path.join(here, 'index.html');
const ID = 'io.github.chororelay';
const PORT = Number(process.env.CHORO_PORT ?? 47821); // fixed, so sessions on this PC keep the same address
const folder = defaultFolder();
mkdirSync(folder, { recursive: true, mode: 0o700 });
app.setPath('userData', path.join(folder, 'window'));
app.commandLine.appendSwitch('disable-component-update'); // the window itself never needs the internet
app.setAppUserModelId(ID);
// Started with --quit by the installer: ends the app that is already running, and nothing else.
if (!app.requestSingleInstanceLock() || process.argv.includes('--quit')) app.exit();

const logFile = path.join(folder, 'log.txt');
try { if (statSync(logFile).size > 5_000_000) renameSync(logFile, path.join(folder, 'log.old.txt')); } catch { /* no log yet */ }
const settingsFile = path.join(folder, 'app.json');
let settings = {};
try { settings = JSON.parse(readFileSync(settingsFile, 'utf8')) ?? {}; } catch { /* first start */ }
function remember(more) {
  Object.assign(settings, more);
  try { writeFileSync(settingsFile, JSON.stringify(settings)); } catch { /* only comfort settings */ }
}


// ---- the relay ----
const store = new Store(folder), hub = new Hub(store), events = new Events(hub);
let win, tray, server, tunnel, quitting = false;
let open = null;                                  // the room shown in the window
let link = { code: 'starting', data: {} };        // what the tunnel is doing
let problem = null;                               // a reason why the relay cannot run
const ids = new WeakMap(); let lastId = 0;        // numbers for the questions, so an answer never hits another one
const idOf = q => ids.get(q) ?? (ids.set(q, ++lastId), lastId);

const send = (kind, data) => { if (win && !win.isDestroyed()) win.webContents.send('relay', { kind, data }); };
let planned;
const refresh = () => { planned ??= setTimeout(() => { planned = undefined; send('state', state()); attention(); }, 60); };

const kindOf = m => (family(m.name) === 'ai' ? family(m.app) : family(m.name));
const sessionOf = name => {
  const m = hub.find(name);
  return { name: m.name, kind: kindOf(m), status: hub.isThinking(m) ? 'thinking' : hub.hears(m) ? 'ready' : 'asleep', since: m.busy || 0 };
};
function state() {
  return {
    version: app.getVersion(), open, problem, link, address: server?.publicAddress ? `${server.publicAddress}/mcp` : '', local: server ? `http://127.0.0.1:${server.address().port}/mcp` : '',
    autostart: app.isPackaged && process.platform === 'win32' ? app.getLoginItemSettings().openAtLogin : null, locked: hub.locked, folder,
    rooms: [...hub.rooms.values()].map(r => ({ name: r.name, review: r.review, paused: r.paused, limit: r.limit, save: r.save, sessions: hub.names(r.name).map(sessionOf) })),
    asks: hub.queue.map(q => ({ id: idOf(q), kind: q.kind, name: q.from.name, family: q.kind === 'login' ? family(q.from.name) : kindOf(q.from), room: q.room, code: q.code, site: q.site, known: q.known, returning: q.returning, to: q.to, text: q.text, files: q.files })),
    logins: [...hub.accounts.values()].map(a => ({ name: a.name, site: a.site, sessions: [...hub.members.values()].filter(m => m.approved && m.account === a.id).map(m => m.name) })),
  };
}
const forWindow = ({ seq, time, from, to, text }) => ({ seq, time, from, to, text, kind: from === 'user' ? 'user' : hub.find(from) ? kindOf(hub.find(from)) : family(from) });

hub.openRoom = () => open;
hub.onEvent = e => {
  if (e.kind === 'message' && !e.notice) {
    send('message', { room: e.room, ...forWindow(e) });
    if (e.to?.includes('user') && e.from !== 'user') notify(e.from, e.text, e.room);
  } else if (['left', 'joined', 'limit'].includes(e.kind)) send('note', { code: e.kind, ...e });
  refresh();
};
const news = (code, data) => { send('note', { ...data, code }); refresh(); };
events.onNote = news;
const watch = new Watch(hub, news);
store.onError = e => send('note', { code: 'saveError', text: e.message });
setInterval(refresh, 3000).unref(); // someone may have fallen asleep

// ---- what the window may do ----
const text = (x, max = 200) => { if (typeof x !== 'string' || !x || x.length > max) throw new RoomError('Bad input.'); return x; };
const known = name => hub.rooms.get(text(name).normalize('NFC').toLowerCase()) ?? (() => { throw new RoomError('That room is gone.'); })();
const LINKS = { tailscale: 'https://tailscale.com/download/windows', funnel: 'https://tailscale.com/kb/1223/funnel' };
const ACTIONS = {
  state,
  messages: room => known(room).messages.filter(m => !m.notice).slice(-300).map(forWindow),
  open: room => { open = room === null ? null : known(room).name; },
  newRoom: name => { if (!ROOM_NAME.test(text(name))) throw new RoomError('Use up to 24 letters, digits, - and _.'); return hub.room(name).name; },
  closeRoom: name => { const r = known(name); hub.close(r.name); if (open === r.name) open = null; },
  clear: name => hub.clear(known(name).name),
  set: (name, what, value) => {
    const r = known(name).name;
    if (what === 'review') hub.setReview(r, value === true);
    else if (what === 'paused') hub.pause(r, value === true);
    else if (what === 'save') hub.setSave(r, value === true);
    else if (what === 'limit' && Number.isSafeInteger(value) && value >= 0 && value < 1e6) hub.setLimit(r, value);
    else throw new RoomError('Bad input.');
  },
  say: (room, words, to) => {
    const names = Array.isArray(to) && to.length ? to.map(n => hub.find(text(n))?.name ?? (() => { throw new RoomError('That session is gone.'); })()) : null;
    if (!text(words, 8000).trim()) throw new RoomError('The message is empty.');
    watch.said(known(room).name, words, names);
  },
  answer: (id, yes, room) => {
    const q = hub.queue.find(x => idOf(x) === id);
    if (!q || !hub.answer(q, yes === true, q.kind === 'join' && yes === true ? known(room).name : undefined)) throw new RoomError('That request is already gone.');
  },
  move: (name, room) => { hub.move(text(name), known(room).name); },
  rename: (name, next) => { hub.rename(text(name), text(next)); },
  kick: name => { hub.kick(text(name)); },
  logout: name => { hub.logout(text(name)); },
  lock: on => { hub.locked = on === true; hub.changed(); },
  copyAddress: () => clipboard.writeText(state().address || state().local),
  copy: x => clipboard.writeText(text(x, 8000)),
  autostart: on => { if (state().autostart !== null) app.setLoginItemSettings({ openAtLogin: on === true, args: ['--hidden'] }); },
  reconnect: () => { tunnel?.start(); },
  signIn: () => { if (link.data.url) openLink(link.data.url); },
  link: name => { if (Object.hasOwn(LINKS, name)) shell.openExternal(LINKS[name]); },
  showFolder: () => { shell.openPath(folder); },
  installTailscale: () => {
    if (process.platform !== 'win32') return void shell.openExternal(LINKS.tailscale);
    link = { code: 'installing', data: {} };
    spawn('winget', ['install', '--id', 'Tailscale.Tailscale', '-e', '--accept-source-agreements', '--accept-package-agreements'], { stdio: 'ignore', windowsHide: true })
      .on('error', () => { shell.openExternal(LINKS.tailscale); link = { code: 'missing', data: { program: 'Tailscale' } }; refresh(); })
      .on('exit', () => tunnel.start());
  },
};
ipcMain.handle('relay', (e, action, args) => {
  if (e.senderFrame?.url !== pathToFileURL(PAGE).href || !Object.hasOwn(ACTIONS, action) || !Array.isArray(args)) return { error: 'Refused.' };
  try { return { value: ACTIONS[action](...args) ?? null }; } catch (x) {
    if (!(x instanceof RoomError)) console.error(x);
    return { error: x instanceof RoomError ? x.message : 'Something went wrong.' };
  } finally { if (!['state', 'messages'].includes(action)) refresh(); }
});

// Only addresses of Tailscale itself are opened, whatever the tunnel program prints.
function openLink(url) { if (/^https:\/\/login\.tailscale\.com\//.test(url)) shell.openExternal(url); }

// ---- the window ----
function show() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function notify(title, body, room) {
  if (win?.isFocused() || !Notification.isSupported()) return;
  const n = new Notification({ title, body: body.slice(0, 200) });
  n.on('click', () => { show(); if (room && hub.rooms.has(room)) send('go', room); });
  n.show();
}
let told = new Set();
// New questions flash the taskbar and show a notification, because a session is waiting for the answer.
function attention() {
  const now = new Set(hub.queue.map(idOf));
  for (const q of hub.queue) if (!told.has(idOf(q))) {
    const name = q.from.name;
    notify('Choro Relay', q.kind === 'login' ? `${name} wants to sign in` : q.kind === 'join' ? `${name} wants to join`
      : q.kind === 'share' ? `${name} wants to share files that may hold secrets` : q.kind === 'message' ? `${name} wants to send a message` : `${name} asks for permission`, q.room);
  }
  told = now;
  if (win && !win.isDestroyed()) win.flashFrame(now.size > 0 && !win.isFocused());
}
const icon = size => nativeImage.createFromPath(path.join(here, 'icon.png')).resize({ width: size, height: size });
function makeTray() {
  tray ??= new Tray(icon(16)).on('click', show);
  tray.setToolTip('Choro Relay');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open', click: show }, { type: 'separator' }, { label: 'Quit (sessions are disconnected)', click: () => app.quit() }]));
}
function makeWindow() {
  win = new BrowserWindow({
    width: 1080, height: 720, minWidth: 720, minHeight: 480, show: false, title: 'Choro Relay', icon: path.join(here, 'icon.png'), backgroundColor: '#1b1c1f', autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
  win.on('focus', () => win.flashFrame(false));
  // Closing the window keeps the discussion going in the background.
  win.on('close', e => {
    if (quitting) return;
    e.preventDefault(); win.hide();
    if (!settings.toldTray) { remember({ toldTray: true }); notify('Choro Relay', 'Still running here in the background, so the sessions can go on. Right-click the icon to quit.'); }
  });
  win.loadFile(PAGE);
}
app.on('second-instance', (e, argv) => (argv.includes('--quit') ? app.quit() : show()));
app.on('window-all-closed', () => {});
app.on('before-quit', () => { quitting = true; watch.stop(); tunnel?.stop(); store.flush(); });
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => app.quit());

// Not awaited at the top level: Electron gets ready only after this file has been read to its end.
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  session.defaultSession.setSpellCheckerEnabled(false); // it would download dictionaries
  session.defaultSession.setPermissionRequestHandler((w, permission, done) => done(false));
  // Windows shows notifications only for apps whose Start menu entry carries their id. The installer cannot write it.
  if (process.platform === 'win32' && app.isPackaged) shell.writeShortcutLink(path.join(app.getPath('appData'), 'Microsoft/Windows/Start Menu/Programs/Choro Relay.lnk'), { target: process.execPath, appUserModelId: ID, icon: path.join(path.dirname(process.execPath), 'icon.ico'), iconIndex: 0 });
  makeTray();
  try {
    server = await openDoor(hub, events, { port: PORT, log: line => { try { appendFileSync(logFile, line + '\r\n'); } catch { /* works without the log */ } } });
  } catch (e) { problem = e.code === 'EADDRINUSE' ? 'busy' : e.message; }
  makeWindow();
  if (store.damaged) win.webContents.once('did-finish-load', () => send('note', { code: 'damaged' }));
  if (server) {
    tunnel = new Tunnel({ port: server.address().port, folder, on(code, data) {
      link = { code, data };
      if (code === 'address') { server.publicAddress = data.url; hub.address = data.url; hub.changed(); }
      else server.publicAddress = undefined;
      if (data.url && code !== 'address') openLink(data.url);
      refresh();
    } });
    tunnel.start();
  }
});
