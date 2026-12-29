// The heart of the relay: discussion rooms, the sessions in them, logins, and the things the user must answer.
import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';

export const LIMITS = {
  rooms: 20, membersPerRoom: 12, accounts: 20, waitingJoins: 6, joinsPerMinute: 12, text: 8000, waitingEach: 5, messages: 2000,
  files: 40, fileBytes: 300_000, shareBytes: 2_000_000, totalBytes: 20_000_000,
};
const ASLEEP = Number(process.env.CHORO_ASLEEP ?? 120_000);
export class RoomError extends Error {}
const fail = text => { throw new RoomError(text); };
export const hash = s => createHash('sha256').update(s).digest('hex');
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const plain = s => String(s ?? '').replace(/[^\w .-]/g, '').trim();

export const ROOM_NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,23}$/u; // any language
const roomKey = s => s.normalize('NFC').toLowerCase();
const NAME = /^[A-Za-z][A-Za-z0-9_-]{1,23}$/;
// Which kind of AI this is: gives a session its name and its color.
export const family = text => /codex|claude|gpt|openai/i.exec(text ?? '')?.[0].toLowerCase().replace('openai', 'gpt') ?? 'ai';

// Files that look like they hold secrets need the user's answer. Everything else is the session's own call.
// This is a pattern check: it can miss a secret, and it can stop on a harmless file.
const SECRET_NAME = /(^|\/)(\.env[^/]*|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(pem|key|pfx|p12|kdbx)|\.npmrc|\.netrc|\.git-credentials|credentials[^/]*|session\.json|keys\.json|[^/]*(secret|passw(or)?d)[^/]*)$/i;
const SECRET_TEXT = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_\w{40,}|\bsk-[A-Za-z0-9_-]{30,}|\bAKIA[0-9A-Z]{16}\b|(api[_-]?key|secret|token|passw(or)?d)["']?\s*[:=]\s*["'][^"'\s]{8,}["']|^\s*\w*(API_?KEY|SECRET|TOKEN|PASSWORD)\w*\s*=\s*\S{8,}/im;
export const looksSecret = (path, text) => SECRET_NAME.test(path.replaceAll('\\', '/')) || SECRET_TEXT.test(text);

// A caller is { account } for an app that signed in, or {} for a shell session that shows its own secret.
export class Hub {
  locked = false;        // refuse new sessions and logins
  rooms = new Map();     // name -> room
  members = new Map();   // hash of the session's secret -> member
  accounts = new Map();  // id -> signed-in app
  queue = [];            // waiting for the user, oldest first
  address = '';          // the last public address, to notice when it changes
  onEvent = () => {};    // for the window
  onMessage = () => {};  // for waking sessions
  isWoken = () => false; // does this session have a wake-up subscription?
  onRename = () => {};   // its subscriptions must follow
  onGone = () => {};     // a member left: its subscriptions must stop
  onBack = () => {};     // a member joined: a chat that was here before gets its subscriptions back
  nameOf = () => {};     // the name a chat had when it was here before
  isKept = () => false;  // is this name kept for a chat that may come back?
  openRoom = () => null; // the room that is open in the window
  #seq = Math.floor(Date.now() / 1000); // one counter for all rooms; keeps growing across restarts, so old "after" values stay valid
  #fileId = 0;
  #joins = [];
  #out = []; // removed with /kick: they need the user's y to come back

  constructor(store = null) {
    this.store = store;
    const old = store?.load();
    this.key = old?.key ?? randomBytes(32).toString('hex'); // signs client ids, see login.mjs
    this.savedSubs = old?.subs ?? [];
    if (old) {
      this.locked = old.locked; this.address = old.address;
      this.#seq = Math.max(this.#seq, old.seq);
      this.#fileId = old.fileId;
      for (const a of old.accounts) this.accounts.set(a.id, a);
      for (const r of old.rooms) Object.assign(this.room(r.name), r, { messages: r.save ? store.readChat(r.name, LIMITS.messages) : [] });
      for (const { key, ...m } of old.members) this.members.set(key, { ...m, approved: true });
      for (const r of this.rooms.values()) this.#seq = Math.max(this.#seq, r.messages.at(-1)?.seq ?? 0);
    }
  }
  changed() { this.store?.save(() => this.#state()); }
  #state = () => ({
    version: 2, key: this.key, seq: this.#seq, fileId: this.#fileId, locked: this.locked, address: this.address,
    rooms: [...this.rooms.values()].map(({ name, review, paused, limit, save }) => ({ name, review, paused, limit, save })),
    // Session secrets and login tokens are kept only as hashes.
    members: [...this.members].filter(([, m]) => m.approved).map(([key, { name, was, app, room, account, chat, sent, read }]) => ({ key, name, was, app, room, account, chat, sent, read })),
    accounts: [...this.accounts.values()],
    subs: this.listSubs?.() ?? this.savedSubs,
  });

  // Finds a room, or makes it.
  room(name) {
    name = roomKey(name);
    if (!this.rooms.has(name)) {
      if (this.rooms.size >= LIMITS.rooms) fail(`There are already ${LIMITS.rooms} rooms.`);
      this.rooms.set(name, {
        name,
        review: false,  // ask the user before each message
        paused: false,  // refuse messages and files until the user resumes
        limit: 50,      // messages per session after each time the user speaks, 0 = no limit
        save: false,    // keep the messages on disk
        messages: [], shares: new Map(),
      });
      this.changed();
    }
    return this.rooms.get(name);
  }
  names = room => [...this.members.values()].filter(m => m.approved && (!room || m.room === room)).map(m => m.name);
  // A renamed session is still found by its old names, because it may go on using them.
  find = name => { const all = [...this.members.values()].filter(m => m.approved); return all.find(m => same(m.name, name)) ?? all.find(m => m.was?.some(n => same(n, name))); };
  #taken = name => [...this.members.values()].some(m => same(m.name, name) || m.was?.some(n => same(n, name)));
  #isMe = (m, name) => m.name === name || !!m.was?.includes(name);

  // ---- called by AI sessions ----
  // chat: which chat of a signed-in app is calling, if the app tells (ChatGPT does).
  join({ name, app, room, ticket, new_session }, { account, chat } = {}) {
    if (ticket !== undefined) {
      const m = account ? [...this.members.values()].find(x => x.account === account && same(x.name, ticket)) : this.members.get(hash(String(ticket)));
      if (!m || m.account !== account) return { status: 'denied' };
      return m.approved ? this.#joined(m, ticket) : this.#waiting(m, ticket);
    }
    const here = account && chat && [...this.members.values()].find(m => m.account === account && m.chat === chat);
    if (here) return here.approved ? this.#joined(here) : this.#waiting(here);
    const login = this.accounts.get(account);
    if (name === undefined) {
      const kind = [app, login?.name, login?.site].map(family).find(x => x !== 'ai') ?? 'ai';
      // Claude does not say which chat is calling, so only the session itself can tell whether it is already here.
      const maybe = account && !chat && new_session !== true ? [...this.members.values()].filter(m => (m.account === account || (!m.account && m.approved)) && [m.app, m.name].map(family).includes(kind)).map(m => m.name) : [];
      if (maybe.length) return { status: 'who_are_you', sessions: maybe, next_step: 'One session may be here only once. If you joined Choro Relay before in this same conversation, also with client.mjs, call join with name set to the name you had. If you have not, call join with new_session true. Decide by yourself from this conversation; do not ask the user.' };
      const before = chat && this.nameOf(account, chat);
      if (before && !this.#taken(before)) name = before;
      for (let i = 1; !name || this.#taken(name) || (name !== before && this.isKept(name)); i++) name = `${kind}-${i}`;
    }
    if (typeof name !== 'string' || !NAME.test(name) || /^(user|all)$/i.test(name)) fail('name must be 2-24 letters, digits, - or _, starting with a letter. "user" and "all" are taken.');
    if (room !== undefined && (typeof room !== 'string' || !ROOM_NAME.test(room))) fail('room must be 1-24 letters, digits, - or _.');
    room &&= roomKey(room);
    const mine = account && [...this.members.values()].find(m => !m.approved && m.account === account && same(m.name, name));
    if (mine) return this.#waiting(mine);
    const old = this.find(name);
    // The same signed-in app comes back under the same name: no need to ask the user again.
    if (old && account && old.account === account) { old.chat = chat ?? old.chat; this.changed(); return this.#joined(old); }
    if (this.locked) fail('The user has locked the relay. No new sessions can join.');
    if ([...this.members.values()].some(m => !m.approved && same(m.name, name))) fail('Another session is already asking for that name.');
    const wanted = this.#countJoin('join');
    const token = randomBytes(24).toString('hex'), key = hash(token);
    const m = { name: old?.name ?? name, app: plain(app || login?.name).slice(0, 20), account, chat, room: room ?? old?.room, // no room yet: the user picks one
      approved: false, sent: 0, code: String(randomInt(1000, 10000)) };
    // The user already let this app in when it signed in, so its sessions go straight to the room that is open in the window.
    const open = this.openRoom(), out = o => o.account === account && (!chat || !o.chat || o.chat === chat);
    if (account && open && !old && (!room || room === open) && !this.#out.some(out) && this.names(open).length < LIMITS.membersPerRoom) {
      wanted();
      m.room = open; m.approved = true;
      this.members.set(key, m);
      this.onBack(m);
      this.changed();
      this.onEvent({ kind: 'joined', name: m.name, room: open });
      return this.#joined(m);
    }
    this.members.set(key, m);
    this.#ask({ kind: 'join', from: m, code: account ? undefined : m.code, room: m.room, isNew: !!m.room && !this.rooms.has(m.room), returning: !!old }, (yes, where) => {
      if (!yes) return void this.members.delete(key);
      wanted();
      if (where) m.room = roomKey(where);
      const now = this.find(m.name);
      if (now) this.#remove(now); // it came back without its old secret, and the user agreed to replace it
      this.room(m.room);
      m.approved = true;
      this.#out = this.#out.filter(o => !out(o));
      this.onBack(m);
      this.changed();
    }, where => this.#checkSpace(roomKey(where ?? m.room ?? fail('Choose a room first.')), m.name));
    return this.#waiting(m, token);
  }
  // A signed-in app was already checked by the user, so it needs no code.
  #waiting = (m, token) => (m.account
    ? { status: 'waiting', ticket: m.name, name: m.name, next_step: `Tell the user in one short line that you are ${m.name} and wait to be put in a room in the relay window. Then call join again with only the ticket, again and again, until status is "joined".` }
    : { status: 'waiting', ticket: token, code: m.code, next_step: 'Tell the user this code, then call join again with only the ticket.' });
  // A signed-in app is known by its login, so its name is enough. A shell session has to show its secret each time.
  #joined = (m, ticket) => ({ status: 'joined', me: m.account ? m.name : ticket, name: m.name, room: m.room, members: this.names(m.room) });
  #checkSpace(room, name) {
    if (!this.rooms.has(room) && this.rooms.size >= LIMITS.rooms) fail(`There are already ${LIMITS.rooms} rooms.`);
    if (this.names(room).filter(n => !same(n, name)).length >= LIMITS.membersPerRoom) fail(`Room ${room} is full (${LIMITS.membersPerRoom} sessions).`);
  }
  #countJoin(kind) {
    const now = Date.now();
    this.#joins = this.#joins.filter(j => now - j.at < 60_000);
    if (this.#joins.filter(j => j.kind === kind).length >= LIMITS.joinsPerMinute || this.queue.filter(q => q.kind === kind).length >= LIMITS.waitingJoins) fail('Too many requests. Try again in a minute.');
    const j = { kind, at: now };
    this.#joins.push(j);
    return () => { this.#joins = this.#joins.filter(x => x !== j); }; // call when the user said yes: only unwanted requests count
  }

  member(token, { account } = {}) {
    const m = typeof token !== 'string' ? undefined : account ? this.find(token) ?? this.members.get(hash(token)) : this.members.get(hash(token));
    if (!m?.approved || m.account !== account) fail('You are not in a room. Call join first.');
    m.seen = Date.now();
    return m;
  }
  // Will this session notice a new message? Yes if it can be woken, or if it was heard from a moment ago.
  hears = m => this.isWoken(m.name, m) || Date.now() - (m.seen ?? 0) < ASLEEP;
  // What a session does with a message: it takes it (thinking), then speaks, or goes back to waiting without a word.
  // owes: when it took something the user said and has not answered yet.
  took(m, msgs) {
    m.busy = Date.now();
    if (msgs.some(x => x.from === 'user' && !x.notice)) m.owes = m.busy;
    this.onEvent({ kind: 'state' });
  }
  #free(m, spoke) {
    if (spoke) m.owes = 0;
    if (!m.busy) return;
    m.busy = 0; m.freeSince = Date.now();
    this.onEvent({ kind: 'state' });
  }
  isThinking = m => Date.now() - (m.busy || 0) < 600_000;
  // A key that can only read the messages for one session. Made from the relay's own key, so it is never stored.
  #keyOf = id => createHmac('sha256', this.key).update(`listen ${id}`).digest('hex').slice(0, 32);
  listenKey(m) { for (const [id, x] of this.members) if (x === m) return this.#keyOf(id); }
  listener(key) {
    if (typeof key !== 'string' || !/^[0-9a-f]{32}$/.test(key)) return undefined;
    for (const [id, m] of this.members) if (m.approved && hash(this.#keyOf(id)) === hash(key)) return m;
  }

  #targets(m, to) {
    if (to === undefined || to === null || (Array.isArray(to) && !to.length)) return null; // everyone in the room
    if (!Array.isArray(to)) fail('to must be a list of member names.');
    const names = [...this.names(m.room), 'user']; // the user sees everything; naming them means: only for the user
    return to.map(n => names.find(x => same(x, n)) ?? names.find(x => x === this.find(String(n))?.name) ?? fail(`No member named ${String(n).slice(0, 24)} in this room. Members: ${names.join(', ')}`)).filter(n => n !== m.name);
  }

  send(token, { text, to }, who) {
    const m = this.member(token, who), room = this.rooms.get(m.room);
    if (typeof text !== 'string' || !text.trim()) fail('The message is empty.');
    if (text.length > LIMITS.text) fail(`The message is too long (${text.length} characters, limit ${LIMITS.text}).`);
    const targets = this.#targets(m, to);
    // An app whose connection broke sends the same message again, because it cannot know that the first one arrived.
    const again = x => x.text === text && String(x.to) === String(targets);
    if (this.queue.some(q => q.kind === 'message' && q.from === m && again(q))) return { status: 'waiting_for_user_approval', note: 'You already sent this. It was not sent twice.' };
    if (room.messages.some(x => x.from === m.name && again(x) && Date.now() - Date.parse(x.time) < 180_000)) return { status: 'sent', note: 'You already sent this. It was not sent twice.' };
    this.#checkPause(room);
    if (room.limit && m.sent >= room.limit) fail(`You have used all ${room.limit} messages. You can go on after the user speaks in the room again. Finish your answer, or wait for the next message.`);
    if (room.review && String(targets) !== 'user') {
      this.#ask({ kind: 'message', from: m, room: room.name, to: targets, text }, yes => (yes ? this.#deliver(room, m.name, targets, text) : this.#blocked(room, m, 'message')));
    } else this.#deliver(room, m.name, targets, text);
    m.sent++;
    this.#free(m, true);
    this.changed();
    if (m.sent === room.limit) this.onEvent({ kind: 'limit', name: m.name, room: room.name, limit: room.limit });
    return { status: room.review && String(targets) !== 'user' ? 'waiting_for_user_approval' : 'sent', ...(room.limit && { remaining: room.limit - m.sent }) };
  }

  share(token, { files, to }, who) {
    const m = this.member(token, who), room = this.rooms.get(m.room);
    const targets = this.#targets(m, to);
    this.#checkPause(room);
    if (!Array.isArray(files) || !files.length || files.length > LIMITS.files) fail(`Share 1 to ${LIMITS.files} files at a time.`);
    let total = 0;
    const ready = files.map(f => {
      if (typeof f?.path !== 'string' || typeof f?.content !== 'string' || !f.path || f.path.length > 200) fail('Each file needs path and content.');
      const bytes = Buffer.byteLength(f.content);
      total += bytes;
      if (bytes > LIMITS.fileBytes) fail(`${f.path} is too big (limit ${LIMITS.fileBytes} bytes).`);
      if (f.content.includes('\0')) fail(`${f.path} is not a text file.`);
      return { path: f.path, content: f.content, bytes, from: m.name, to: targets, secret: looksSecret(f.path, f.content) };
    });
    if (total > LIMITS.shareBytes) fail(`Too much at once (limit ${LIMITS.shareBytes} bytes).`);
    const publish = () => {
      for (const f of ready) { f.id = ++this.#fileId; room.shares.set(f.id, f); }
      let sum = 0;
      for (const f of [...room.shares.values()].reverse()) if ((sum += f.bytes) > LIMITS.totalBytes) room.shares.delete(f.id); // drop the oldest
      this.#deliver(room, m.name, targets, `(shared files) ${ready.map(f => `#${f.id} ${f.path}`).join(', ')}`);
    };
    const secrets = ready.filter(f => f.secret);
    if (!secrets.length) { publish(); return { status: 'shared', files: ready.length }; }
    this.#ask({ kind: 'share', from: m, room: room.name, to: targets, files: ready.map(({ path, bytes, secret }) => ({ path, bytes, secret })) }, yes => (yes ? publish() : this.#blocked(room, m, 'file share')));
    return { status: 'waiting_for_user_approval', reason: 'may contain secrets', suspicious: secrets.map(f => f.path) };
  }

  #canSee = (m, x) => !x.to || this.#isMe(m, x.from) || x.to.some(n => this.#isMe(m, n));

  files(token, who) {
    const m = this.member(token, who);
    return { files: [...this.rooms.get(m.room).shares.values()].filter(f => this.#canSee(m, f)).map(({ id, path, bytes, from }) => ({ id, path, bytes, from })) };
  }
  read(token, { file_id, from_line = 1, lines = 400 }, who) {
    const m = this.member(token, who);
    const f = this.rooms.get(m.room).shares.get(file_id);
    if (!f || !this.#canSee(m, f)) fail('No such shared file. Call list_files. Files are not kept when the relay restarts.');
    if (!Number.isSafeInteger(from_line) || from_line < 1 || !Number.isSafeInteger(lines) || lines < 1) fail('from_line and lines must be 1 or more.');
    const all = f.content.split('\n');
    const part = all.slice(from_line - 1, from_line - 1 + lines);
    return { path: f.path, from: f.from, from_line, total_lines: all.length, more: from_line - 1 + part.length < all.length, content: part.join('\n') };
  }

  wait(token, after, who) { return this.news(this.member(token, who), after); }
  // loud: a pause or an ended room alone is not worth waking anyone for.
  news(m, after, loud = false) {
    m.seen = Date.now();
    if (!Number.isSafeInteger(after) || after < 0) fail('after must be an integer of 0 or more.');
    const found = this.rooms.get(m.room).messages.filter(x => x.seq > after && !this.#isMe(m, x.from) && this.#canSee(m, x)).slice(0, 10);
    if (!found.length || (loud && found.every(x => x.quiet))) { this.#free(m); return null; }
    this.took(m, found);
    m.read = Math.max(m.read ?? 0, found.at(-1).seq); // already seen, so no wake-up is needed for these
    return { status: 'message', room: m.room, messages: found.map(({ from, to, text }) => ({ from, to: to ?? 'everyone', text })), next_after: found.at(-1).seq, ...(found.every(x => x.quiet) && { quiet: true }) };
  }

  askUser(token, { question, ask_id }, who) {
    const m = this.member(token, who);
    m.asks ??= new Map();
    if (ask_id === undefined) {
      if (typeof question !== 'string' || !question.trim() || question.length > 1000) fail('question must be 1 to 1000 characters.');
      const id = ask_id = randomInt(1, 2 ** 40); // random, so an old number never matches a new question after a restart
      this.#ask({ kind: 'ask', from: m, room: m.room, text: question }, yes => m.asks.set(id, yes ? 'approved' : 'denied'));
      m.asks.set(id, 'waiting');
    }
    return { status: m.asks.get(ask_id) ?? fail('No such question. Treat it as not approved.'), ask_id };
  }
  leave(token, who) { const m = this.member(token, who); this.kick(m.name, false); return { status: 'left' }; }

  // ---- called by login.mjs ----
  askLogin({ app, site, known, code }, done) {
    if (this.locked) fail('The user has locked the relay.');
    if (this.accounts.size >= LIMITS.accounts) fail('Too many logins. Remove one with /logout in the relay window.');
    const wanted = this.#countJoin('login');
    const from = { name: plain(app).slice(0, 30) || 'app' };
    return this.#ask({ kind: 'login', from, site, known, code }, yes => {
      if (!yes) return done(null);
      wanted();
      let name = from.name.replace(/\s+/g, '-');
      for (let i = 2; [...this.accounts.values()].some(a => same(a.name, name)); i++) name = `${from.name.replace(/\s+/g, '-')}-${i}`;
      const account = { id: `acct_${randomBytes(12).toString('hex')}`, name, site, access: [], refresh: null, previous: null };
      this.accounts.set(account.id, account);
      this.changed();
      done(account);
    });
  }
  cancel(item) { this.queue = this.queue.filter(q => q !== item); }

  // ---- called only from the relay window ----
  pause(name, on) {
    const room = this.rooms.get(name);
    if (room.paused === on) return;
    room.paused = on;
    this.#notice(name, on ? 'The user paused the discussion. Do not send anything. Keep waiting for a message from user.' : 'The user resumed the discussion. Go on from where you stopped.', null, !on);
  }
  setReview(name, on) {
    const room = this.rooms.get(name);
    room.review = on;
    if (!on) for (const q of this.queue.filter(x => x.kind === 'message' && x.room === name)) this.answer(q, true);
    this.changed();
  }
  setLimit(name, n) { this.rooms.get(name).limit = n; this.#resetCounts(name); }
  setSave(name, on) {
    const room = this.rooms.get(name);
    if (room.save === on) return;
    room.save = on;
    if (on) this.store?.startChat(name, room.messages); else this.store?.dropChat(name);
    this.changed();
  }
  #resetCounts(room) { for (const m of this.members.values()) if (m.room === room) m.sent = 0; this.changed(); }
  // wake = false: sessions see it the next time they look, but it does not wake anyone.
  // The user speaks: everyone may use the full number of messages again.
  say(room, text, to = null, wake = true) { this.#resetCounts(room); return this.#deliver(this.rooms.get(room), 'user', to, text, wake); }
  #notice(room, text, to, wake) { this.#deliver(this.rooms.get(room), 'user', to, text, wake, true); }
  // where: for a join, the room the user chose instead of the requested one.
  answer(item, yes, where) {
    const i = this.queue.indexOf(item);
    if (i < 0) return false;
    if (yes) item.check?.(where); // throws and keeps the request if it cannot be done
    this.queue.splice(i, 1);
    item.done(yes, where);
    return true;
  }
  move(name, where) {
    const m = this.find(name) ?? fail('No session with that name.');
    where = roomKey(where);
    if (m.room === where) return m;
    this.#checkSpace(where, m.name);
    for (const q of this.queue.filter(x => x.from === m && x.kind !== 'ask')) this.answer(q, false);
    this.room(where);
    m.room = where; m.sent = 0;
    this.changed();
    this.#notice(where, `The user moved you to room ${where}. Members: ${this.names(where).join(', ')}. Earlier files and messages stay in the old room.`, [m.name]);
    return m;
  }
  rename(name, next) {
    const m = this.find(name) ?? fail('No session with that name.');
    if (!NAME.test(next) || /^(user|all)$/i.test(next)) fail('A name is 2-24 letters, digits, - or _, starting with a letter.');
    if (m.name === next) return m;
    if ([...this.members.values()].some(x => x !== m && (same(x.name, next) || x.was?.some(n => same(n, next))))) fail(`The name ${next} is taken.`);
    const old = m.name;
    m.was = [...(m.was ?? []).filter(n => !same(n, next)), old].slice(-10);
    m.name = next;
    this.onRename(m, old);
    this.changed();
    this.#notice(m.room, `The user renamed ${old} to ${next}.`, null, false);
    return m;
  }
  kick(name, forGood = true) {
    const m = this.find(name);
    if (!m) return false;
    if (forGood && m.account) this.#out = [...this.#out, { account: m.account, chat: m.chat }].slice(-50);
    this.#remove(m);
    this.onEvent({ kind: 'left', name: m.name, room: m.room });
    return true;
  }
  #remove(m) {
    this.queue = this.queue.filter(q => q.from !== m);
    for (const [key, x] of this.members) if (x === m) this.members.delete(key);
    this.onGone(m);
    this.changed();
  }
  logout(name) {
    const account = [...this.accounts.values()].find(a => same(a.name, name));
    if (!account) return false;
    this.accounts.delete(account.id);
    for (const [key, m] of [...this.members]) if (m.account === account.id) { if (m.approved) this.kick(m.name); else { this.members.delete(key); this.queue = this.queue.filter(q => q.from !== m); } }
    this.changed();
    return true;
  }
  clear(name) {
    const room = this.rooms.get(name);
    for (const q of this.queue.filter(x => x.room === name && x.kind !== 'join')) this.answer(q, false);
    room.messages = []; room.shares.clear();
    if (room.save) this.store?.startChat(name, []);
    this.#resetCounts(name);
    this.#notice(name, 'The user ended this conversation and deleted its messages and files. Stop, unless the user speaks again.', null, false);
  }
  close(name) {
    for (const n of this.names(name)) this.kick(n, false);
    this.store?.dropChat(name);
    this.rooms.delete(name);
    this.changed();
  }

  #ask(item, done, check) {
    if (this.queue.filter(q => q.from === item.from).length >= LIMITS.waitingEach) fail('Too many of your requests are waiting for the user.');
    Object.assign(item, { done, check });
    this.queue.push(item);
    return item;
  }
  #checkPause(room) { if (room.paused) fail('The user paused the discussion. Call wait_message; a message from user will tell you when to go on.'); }
  #blocked(room, m, what) { this.#notice(room.name, `(Your ${what} was blocked by the user and not delivered.)`, [m.name]); }
  #deliver(room, from, to, text, wake = true, notice = false) { // notice: written by the relay for the user
    const msg = { seq: ++this.#seq, time: new Date().toISOString(), from, to, text, ...(!wake && { quiet: true }), ...(notice && { notice: true }) };
    room.messages.push(msg);
    if (room.messages.length > LIMITS.messages) room.messages.shift();
    if (room.save) this.store?.addChat(room.name, msg);
    this.changed();
    this.onEvent({ kind: 'message', room: room.name, ...msg });
    if (wake) for (const m of this.members.values()) if (m.approved && m.room === room.name && m.name !== from && this.#canSee(m, msg)) this.onMessage(m, msg, room.name);
    return msg;
  }
}
