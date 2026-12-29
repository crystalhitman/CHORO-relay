'use strict';
// The window. It holds no rules of its own: it shows what the relay says and passes on what the user does.
// Everything that comes from an AI is put in as plain text, never as HTML.
const $ = id => document.getElementById(id);
function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e[k] = v;
  e.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return e;
}
// Characters that could turn text around and fake what it says are removed.
const clean = s => String(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');
let S, lines = [], unread = new Map(), drafts = new Map(), shownRoom, toastTimer;

async function call(action, ...args) {
  const r = await relay.call(action, ...args);
  if (r.error) { toast(r.error); throw new Error(r.error); }
  return r.value;
}
const act = (...a) => call(...a).catch(() => {});
function toast(text) {
  $('toast').textContent = text; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}
const copy = (action, ...a) => act(action, ...a).then(() => toast(T.copied));

// ---- side ----
function status(s) { return s.status === 'thinking' ? T.thinking : s.status === 'ready' ? T.ready : T.asleep; }
function drawSide() {
  $('add').textContent = `+ ${T.newRoom}`; $('settings').textContent = T.settings;
  $('rooms').replaceChildren(...S.rooms.map(r => el('div', { class: `room${r.name === S.open ? ' open' : ''}` },
    el('button', { onclick: () => act('open', r.name) }, el('span', { textContent: r.name }), unread.get(r.name) ? el('span', { class: 'unread', textContent: unread.get(r.name) }) : null),
    r.sessions.map(s => el('div', { class: 'session', title: status(s) }, el('i', { class: `dot ${s.status}` }), el('span', { class: s.kind, textContent: s.name }))))));
  const good = S.link.code === 'address';
  $('link').firstElementChild.className = `dot${good ? '' : ' wait'}`;
  $('link').lastElementChild.textContent = T.link[S.link.code] ?? S.link.code;
}

async function rename(name, next) { next ??= await askText(T.rename, T.newName, name, T.save); if (next && next !== name) act('rename', name, next); }
async function remove(name) { if (await sure(T.remove, T.removeText(name), T.remove)) act('kick', name); }

// ---- first page ----
function drawStart() {
  const c = S.link.code, address = S.address, fix = { signIn: [T.openPage, 'signIn'], allow: [T.openPage, 'signIn'], notConnected: [T.tryAgain, 'reconnect'], missing: [T.install, 'installTailscale'] }[c];
  const copyable = (text, onclick) => el('div', { class: 'copyable' }, el('code', { textContent: text }), el('button', { type: 'button', textContent: T.copy, onclick }));
  $('start').replaceChildren(
    S.problem ? el('div', { class: 'problem', textContent: S.problem === 'busy' ? T.busy : S.problem }) : '',
    el('h1', { textContent: T.startTitle }),
    el('ol', {},
      el('li', {}, el('h2', { textContent: T.step1 }), el('p', { textContent: address ? T.step1text : `${T.link[c]}. ${T.linkHelp[c] ?? ''}` }), address ? copyable(address, () => copy('copyAddress')) : fix && el('button', { class: 'main', textContent: fix[0], onclick: () => act(fix[1]) }), c === 'missing' && el('button', { class: 'quiet', textContent: T.tryAgain, onclick: () => act('reconnect') })),
      el('li', {}, el('h2', { textContent: T.step2 }), el('p', { textContent: T.step2text }), copyable(T.phrase, () => copy('copy', T.phrase)))));
}
async function newRoom() {
  const name = await askText(T.newRoom, T.roomName, '', T.create);
  if (name) act('newRoom', name).then(made => made && act('open', made));
}

// ---- a room ----
const clock = t => new Date(t).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' });
function drawLine(m) {
  if (m.note) return el('div', { class: 'news', textContent: m.note });
  const mine = m.from === 'user';
  return el('div', { class: `msg${mine ? ' user' : ''}` },
    el('div', {}, el('b', { class: mine ? '' : m.kind, textContent: mine ? T.you : m.from }), m.to && el('small', { textContent: `→ ${m.to.map(n => (n === 'user' ? T.you : n)).join(', ')}` }), el('small', { textContent: clock(m.time) })),
    el('p', { textContent: clean(m.text) }));
}
function addLine(m) {
  const box = $('talk'), low = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  if (!lines.length) box.replaceChildren();
  lines.push(m); box.append(drawLine(m));
  while (lines.length > 1000) { lines.shift(); box.firstChild.remove(); }
  if (low || m.from === 'user') box.scrollTop = box.scrollHeight;
}
async function openRoom(name) {
  if (shownRoom) drafts.set(shownRoom, $('text').value);
  shownRoom = name; unread.delete(name); lines = [];
  $('text').value = drafts.get(name) ?? ''; grow(); offers = []; drawOffers(); $('only').hidden = true;
  $('talk').replaceChildren(el('div', { class: 'empty' }, el('b', { textContent: T.emptyRoom }), T.emptyRoomText));
  if (!name) return;
  early = [];
  const got = await call('messages', name).catch(() => []);
  if (shownRoom !== name) return;
  const last = got.at(-1)?.seq ?? 0;
  for (const m of [...got, ...early.filter(m => m.seq > last || m.note)]) addLine(m);
  early = null;
  $('talk').scrollTop = $('talk').scrollHeight;
  $('text').focus();
}
let early = null; // what arrives while the room is still being read
function drawRoom(r) {
  $('room').querySelector('h1').textContent = r.name;
  $('flags').textContent = [r.paused && T.paused, r.review && T.asksFirst, r.limit && T.limitFlag(r.limit)].filter(Boolean).join(' · ');
  $('text').placeholder = T.write; $('send').textContent = T.send;
  drawThinking();
}
function drawThinking() {
  const r = S?.rooms.find(x => x.name === S.open);
  $('thinking').replaceChildren(...(r?.sessions.filter(s => s.status === 'thinking') ?? []).map(s => el('div', {}, el('i', { class: 'dot thinking' }), `${T.thinkingRow(s.name)} (${T.sec(Math.max(0, Math.round((Date.now() - s.since) / 1000)))})`)));
}
setInterval(drawThinking, 1000);

// ---- questions of the sessions ----
let asked = '';
function drawAsks() {
  const now = JSON.stringify([S.asks, S.rooms.map(r => r.name), S.open]);
  if (now === asked) return; // do not disturb what the user is choosing
  asked = now;
  const chosen = new Map([...document.querySelectorAll('#asks select')].map(s => [s.dataset.id, s.value]));
  $('asks').replaceChildren(...S.asks.map(q => {
    const names = q.to?.join(', '), risky = q.kind === 'share' || (q.kind === 'login' && !q.known), say = (yes, room) => act('answer', q.id, yes, room);
    const title = { login: () => T.askLogin(q.name, clean(q.site)), join: () => (q.returning ? T.askBack : T.askJoin)(q.name), message: () => T.askMessage(q.name, names), share: () => T.askShare(q.name, names), ask: () => T.askPermission(q.name) }[q.kind]();
    let pick = null;
    if (q.kind === 'join') {
      const rooms = [...new Set([q.room, ...S.rooms.map(r => r.name)].filter(Boolean))];
      pick = el('select', {}, rooms.map(r => el('option', { value: r, textContent: r }))); pick.dataset.id = q.id;
      pick.value = chosen.get(String(q.id)) ?? q.room ?? S.open ?? rooms[0] ?? '';
    }
    const allow = el('button', { class: 'main', textContent: q.kind === 'message' ? T.deliver : T.allow, disabled: !!pick && !pick.options.length, onclick: async () => {
      if (pick && !S.rooms.some(r => r.name === pick.value)) await call('newRoom', pick.value);
      say(true, pick?.value);
    } });
    return el('div', { class: `ask${risky ? ' risky' : ''}` },
      el('h3', { textContent: `${title}${q.room && q.kind !== 'join' ? ` · ${q.room}` : ''}` }),
      q.kind === 'login' && !q.known && el('p', { class: 'risk', textContent: T.unknownSite(clean(q.site)) }),
      q.code && el('p', { textContent: q.kind === 'login' ? T.loginText(q.code) : T.codeText(q.code) }),
      q.text && el('pre', { textContent: clean(q.text) }),
      q.files && el('pre', {}, q.files.map(f => el('div', { class: f.secret ? 'bad' : '', textContent: `${f.secret ? '⚠ ' : ''}${clean(f.path)} (${Math.ceil(f.bytes / 1024)} KB)` }))),
      el('div', { class: 'row' }, pick && (pick.options.length ? el('label', {}, `${T.whichRoom} `, pick) : T.makeRoomFirst), allow, el('button', { textContent: q.kind === 'message' ? T.block : T.deny, onclick: () => say(false) })));
  }));
}

// ---- dialogs ----
// Shows a dialog and gives back what the pressed button stands for, or null.
function dialog(...content) {
  const box = $('box'), form = box.firstElementChild;
  form.replaceChildren(...content.filter(Boolean));
  box.returnValue = '';
  box.showModal();
  return new Promise(done => box.addEventListener('close', () => done(box.returnValue || null), { once: true }));
}
const cancel = () => el('button', { type: 'button', textContent: T.cancel, onclick: () => $('box').close('') });
async function askText(title, label, value, ok) {
  const input = el('input', { value, maxLength: 24, required: true, placeholder: label, autofocus: true });
  input.setAttribute('aria-label', label);
  const r = dialog(el('h2', { textContent: title }), input, el('div', { class: 'row' }, cancel(), el('button', { class: 'main', value: 'ok', textContent: ok })));
  input.select();
  return (await r) ? input.value.trim() : null;
}
const sure = (title, text, ok) => dialog(el('h2', { textContent: title }), el('p', { textContent: text }), el('div', { class: 'row' }, cancel(), el('button', { class: 'bad', value: 'ok', textContent: ok })));

function settings() {
  const tick = (label, on, f) => el('label', {}, el('input', { type: 'checkbox', checked: on, onchange: e => f(e.target.checked) }), label);
  dialog(el('h2', { textContent: `${T.settings} · ${S.version}` }),
    S.autostart !== null && tick(T.autostart, S.autostart, on => act('autostart', on)),
    tick(T.lock, S.locked, on => act('lock', on)),
    el('h3', { textContent: T.logins }),
    ...(S.logins.length ? S.logins.map(a => el('div', { class: 'login' }, a.name, el('small', { textContent: [a.site, ...a.sessions].join(' · ') }), el('button', { type: 'button', class: 'bad', textContent: T.signOut, onclick: async () => { $('box').close(''); if (await sure(T.signOut, T.signOutText(a.name), T.signOut)) act('logout', a.name); } }))) : [el('p', { textContent: T.noLogins })]),
    el('h3', { textContent: T.localAddress }), el('div', { class: 'copyable' }, el('code', { textContent: S.local }), el('button', { type: 'button', textContent: T.copy, onclick: () => copy('copy', S.local) })),
    el('div', { class: 'row' }, el('button', { type: 'button', textContent: T.folder, onclick: () => act('showFolder') }), el('div', { class: 'grow' }), el('button', { class: 'main', value: '', textContent: T.close })));
}
const thisRoom = () => S.rooms.find(x => x.name === S.open);
async function limit(n) {
  const r = thisRoom();
  if (n === undefined) {
    const input = el('input', { type: 'number', min: 0, max: 999999, value: r.limit, required: true });
    if (!await dialog(el('h2', { textContent: T.limit }), el('p', { textContent: T.limitText }), input, el('div', { class: 'row' }, cancel(), el('button', { class: 'main', value: 'ok', textContent: T.save })))) return;
    n = input.value;
  }
  act('set', r.name, 'limit', Number(n));
}
async function clearRoom() { const { name } = thisRoom(); if (await sure(T.clear, T.clearText, T.delete)) act('clear', name).then(() => { if (shownRoom === name) openRoom(name); }); }
async function closeRoom() { const { name } = thisRoom(); if (await sure(T.closeRoom, T.closeText, T.closeRoom)) act('closeRoom', name); }
// ---- commands: type / ----
// What one click already does (rooms, address, settings) is not here, and what is here has no button.
// needs: what has to follow the command, for the list that helps while typing. A command without it opens a dialog.
const room = name => S.rooms.find(r => r.name === name?.normalize('NFC').toLowerCase()) ?? void toast(T.noRoom(name));
const someone = name => thisRoom().sessions.find(s => s.name.toLowerCase() === name?.toLowerCase()) ?? void toast(T.noSession(name));
const COMMANDS = {
  move: { needs: ['session', 'room'], run: (name, to) => { const s = someone(name), r = s && room(to); if (r) act('move', s.name, r.name); } },
  rename: { needs: ['session'], run: (name, next) => { const s = someone(name); if (s) rename(s.name, next); } },
  kick: { needs: ['session'], run: name => { const s = someone(name); if (s) remove(s.name); } },
  pause: { run: () => act('set', S.open, 'paused', true) },
  resume: { run: () => act('set', S.open, 'paused', false) },
  limit: { run: n => limit(/^\d{1,6}$/.test(n) ? n : undefined) },
  review: { run: () => act('set', S.open, 'review', true) },
  auto: { run: () => act('set', S.open, 'review', false) },
  save: { run: () => act('set', S.open, 'save', !thisRoom().save) },
  clear: { run: clearRoom },
  close: { run: closeRoom },
};
// "/home/user/file" is an ordinary message; "/word" and "/word ..." are commands.
const asCommand = text => /^\/([a-z]+)(?:\s+(.*))?$/i.exec(text.trim());

// The list above the text field: commands after /, sessions after @, and what a command needs next.
let offers = [], at = 0;
function offer() {
  const t = $('text'), before = t.value.slice(0, t.selectionStart), low = x => x.toLowerCase();
  offers = [];
  const sessions = list => list.map(s => ({ name: s.name, kind: s.kind, about: status(s) }));
  const put = (from, text) => () => { t.setRangeText(text, from, t.selectionStart, 'end'); offer(); grow(); };
  const command = /^\/(\S*)$/.exec(before), inside = /^\/([a-z]+)\s+(.*)$/i.exec(before), mention = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!S?.open) { /* nothing to write to */ }
  else if (command) {
    const word = low(command[1]);
    offers = Object.entries(COMMANDS).filter(([name]) => name.startsWith(word) || T.commands[name].includes(command[1])).map(([name, c]) => ({ name: `/${name}`, about: T.commands[name], pick: c.needs ? put(0, `/${name} `) : () => { t.value = ''; grow(); offer(); c.run(); } }));
  } else if (inside && Object.hasOwn(COMMANDS, low(inside[1]))) {
    const words = inside[2].split(/\s+/), last = words.at(-1), need = COMMANDS[low(inside[1])].needs?.[words.length - 1], more = COMMANDS[low(inside[1])].needs?.length > words.length;
    const list = need === 'room' ? S.rooms.filter(r => r.name !== S.open).map(r => ({ name: r.name, about: r.sessions.map(s => s.name).join(', ') })) : need === 'session' ? sessions(thisRoom().sessions) : [];
    offers = list.filter(x => low(x.name).startsWith(low(last)) && (x.name !== last || more)).map(x => ({ ...x, pick: put(before.length - last.length, x.name + (more ? ' ' : '')) }));
  } else if (mention && !before.startsWith('/')) {
    const from = before.length - mention[1].length;
    offers = sessions(thisRoom().sessions).filter(x => low(x.name).startsWith(low(mention[1]))).map(x => ({ ...x, pick: put(from, `${x.name} `) }));
  }
  at = 0; drawOffers();
  const to = addressed(t.value).to;
  $('only').hidden = !to.length; $('only').textContent = to.length ? T.onlyTo(to.join(', ')) : '';
}
function drawOffers() {
  $('suggest').hidden = !offers.length;
  $('suggest').replaceChildren(...offers.map((o, i) => { const row = el('div', { role: 'option', onmousedown: e => { e.preventDefault(); o.pick(); } }, el('b', { class: o.kind ?? '', textContent: (o.kind && !$('text').value.startsWith('/') ? '@' : '') + o.name }), el('span', { textContent: o.about })); row.setAttribute('aria-selected', i === at); return row; }));
  $('suggest').children[at]?.scrollIntoView({ block: 'nearest' });
}
// Names at the start of a message say who gets it: "@claude-1 @gpt-1 text". Anywhere else a name is only a word.
function addressed(text) {
  const to = [], sessions = thisRoom()?.sessions ?? [];
  let rest = text.trimStart(), m;
  while ((m = /^@([^\s,]+)(?:[\s,]+|$)/.exec(rest))) {
    const s = sessions.find(x => x.name.toLowerCase() === m[1].toLowerCase());
    if (!s) return { to, rest, unknown: m[1] };
    if (!to.includes(s.name)) to.push(s.name);
    rest = rest.slice(m[0].length);
  }
  return { to, rest };
}
// ---- writing ----
function grow() { const t = $('text'); t.style.height = 'auto'; t.style.height = `${Math.min(200, t.scrollHeight + 2)}px`; }
$('text').addEventListener('input', () => { grow(); offer(); });
$('text').addEventListener('click', () => offer());
$('text').addEventListener('blur', () => { offers = []; drawOffers(); });
$('text').addEventListener('keydown', e => {
  // While a Korean, Japanese or Chinese letter is being composed, the keys belong to that letter.
  if (e.isComposing || e.keyCode === 229) return;
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (offers.length && step) { e.preventDefault(); at = (at + step + offers.length) % offers.length; return drawOffers(); }
  if (offers.length && e.key === 'Escape') { offers = []; return drawOffers(); }
  if (offers.length && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) { e.preventDefault(); return offers[at].pick(); }
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('write').requestSubmit(); }
});
$('write').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('text').value;
  if (!text.trim() || !S.open) return;
  const command = asCommand(text);
  if (command) {
    const c = COMMANDS[command[1].toLowerCase()];
    if (!c || !Object.hasOwn(COMMANDS, command[1].toLowerCase())) return toast(T.noCommand(`/${command[1]}`));
    $('text').value = ''; grow(); offer();
    return void c.run(...(command[2]?.trim().split(/\s+/) ?? []));
  }
  const { to, rest, unknown } = addressed(text);
  if (unknown) return toast(T.noSession(unknown)); // better than telling everyone what was meant for one
  if (!rest.trim()) return;
  $('text').value = ''; grow(); offer();
  try { await call('say', S.open, rest, to.length ? to : null); } catch { if (!$('text').value) { $('text').value = text; grow(); offer(); } } // nothing typed gets lost
});

$('add').addEventListener('click', newRoom);
$('home').addEventListener('click', () => act('open', null));
$('link').addEventListener('click', () => (S.address ? copy('copyAddress') : act('open', null)));
$('settings').addEventListener('click', settings);

// ---- news from the relay ----
function draw(state) {
  S = state;
  const r = S.rooms.find(x => x.name === S.open);
  if ((r?.name ?? null) !== (shownRoom ?? null)) openRoom(r?.name ?? null);
  $('room').hidden = $('write').hidden = !r; $('start').hidden = !!r;
  drawSide(); if (r) drawRoom(r); else drawStart();
  drawAsks();
}
const put = m => (early ? early.push(m) : addLine(m));
relay.on((kind, d) => {
  if (kind === 'state') draw(d);
  else if (kind === 'go') act('open', d);
  else if (kind === 'message') {
    if (d.room === shownRoom) put(d);
    else { unread.set(d.room, (unread.get(d.room) ?? 0) + 1); if (S) drawSide(); }
  } else if (kind === 'note') {
    const text = T.note[d.code]?.(d) ?? d.code;
    if (d.room && d.room === shownRoom) put({ note: text }); else if (!d.room) toast(text);
  }
});
call('state').then(draw);
