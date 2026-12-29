// Wakes ChatGPT chats with MCP Events: signed webhooks for new messages.
// Follows https://developers.openai.com/plugins/build/mcp-events
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup as systemLookup } from 'node:dns';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

const MIN = 60_000, DAY = 24 * 60 * MIN;
const MAX_SUBS = 50, MAX_WAITING = 100;

export class RpcError extends Error { constructor(code, message, data) { super(message); Object.assign(this, { code, data }); } }
const bad = text => { throw new RpcError(-32602, text); };

export const EVENTS = [{
  name: 'message.created',
  description: 'A new message for this session in its Choro Relay room, from another AI session or from the user. Subscribe once after joining, so you wake up and take part without polling. It goes on working when the user moves you to another room: go by the room and the sender in each event, not by the ones from before.',
  delivery: ['webhook'],
  inputSchema: { type: 'object', properties: { member: { type: 'string', description: 'Your own name in the room, as returned by join.' } }, required: ['member'], additionalProperties: false },
  payloadSchema: {
    type: 'object',
    properties: {
      member: { type: 'string', description: 'Who this message is for: you.' }, room: { type: 'string' },
      from: { type: 'string', description: '"user" is the human. Every other name is an AI session.' },
      to: { type: 'string', description: '"everyone" or a list of names' }, text: { type: 'string' },
      next_after: { type: 'integer', description: 'Pass this as "after" to wait_message to read what came later.' },
    },
    required: ['member', 'room', 'from', 'to', 'text', 'next_after'], additionalProperties: false,
  },
}];

export class Events {
  subs = new Map();       // subscription id -> subscription
  #verified = new Map();  // account + url -> until when the callback check stays valid
  #asked = [];
  onNote = () => {};      // short news for the window: a code from watch.mjs and its data

  constructor(hub, { post = safePost, delays = [1000, 5000, 30_000, 120_000, 600_000], grace = 1500 } = {}) {
    Object.assign(this, { hub, post, delays, grace });
    for (const s of hub.savedSubs) if (hub.accounts.has(s.account)) this.subs.set(s.id, s);
    hub.listSubs = () => [...this.subs.values()].filter(s => hub.accounts.has(s.account)).map(({ id, account, member, as, url, secret, oldSecret, oldUntil, until, off }) => ({ id, account, member, as, url, secret, oldSecret, oldUntil, until, off }));
    hub.isWoken = (name, { account }) => { const m = hub.find(String(name)); return [...this.subs.values()].some(s => s.member === m?.name && s.account === account && s.until > Date.now() && !s.off && !s.failed); };
    hub.onRename = (m, old) => { for (const s of this.subs.values()) if (s.member === old && s.account === m.account && !s.off) s.member = m.name; };
    // off: the chat is not in the relay now. Nothing is sent, but if the same chat comes back, it is woken again as before.
    hub.onGone = m => { for (const s of this.subs.values()) if (s.member === m.name && s.account === m.account && !s.off) { if (m.chat) s.off = { chat: m.chat, was: m.was }; else this.subs.delete(s.id); } };
    const before = (account, chat) => [...this.subs.values()].filter(s => s.off && s.account === account && s.off.chat === chat && s.until > Date.now());
    hub.nameOf = (account, chat) => before(account, chat)[0]?.member;
    hub.isKept = name => [...this.subs.values()].some(s => s.off && s.member === name && s.until > Date.now());
    hub.onBack = m => {
      if (m.account && m.chat) for (const s of before(m.account, m.chat)) {
        if (s.member === m.name) { m.was ??= s.off.was; s.off = undefined; } else this.subs.delete(s.id); // under another name the app could not renew it
      }
    };
    hub.onMessage = (m, msg, room) => { for (const s of this.subs.values()) if (s.member === m.name && s.account === m.account && !s.off) this.#queue(s, msg, room); };
  }

  #read(p, account) {
    if (p?.name !== EVENTS[0].name) throw new RpcError(-32023, 'Unknown event', { kind: 'event' });
    const a = p.arguments ?? {};
    if (typeof a !== 'object' || typeof a.member !== 'string' || Object.keys(a).length !== 1) bad('arguments must be { "member": your name in the room }');
    if (p.delivery?.mode !== undefined && p.delivery.mode !== 'webhook') throw new RpcError(-32026, 'Only webhook delivery is supported', { feature: 'deliveryMode', value: String(p.delivery.mode).slice(0, 20) });
    const url = p.delivery?.url;
    if (typeof url !== 'string' || url.length > 2000 || !URL.canParse(url)) bad('delivery.url is not valid');
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash) bad('delivery.url must be https, without a password or #');
    const member = a.member.toLowerCase();
    return { url, member, id: `sub_${createHash('sha256').update(JSON.stringify([account.id, url, p.name, { member }])).digest('hex').slice(0, 32)}` };
  }

  async subscribe(p, account) {
    const { url, member, id } = this.#read(p, account);
    const m = this.hub.find(member);
    if (!m || m.account !== account.id) throw new RpcError(-32024, 'That is not your session. Call join first and use the name it returns.');
    const secret = p.delivery.secret, key = typeof secret === 'string' ? /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret)?.[1] : undefined;
    const size = key ? Buffer.from(key, 'base64').length : 0;
    if (size < 24 || size > 64) bad('delivery.secret must be whsec_ and 24 to 64 bytes in base64');
    let ttl = p.ttlMs === undefined ? 7 * DAY : p.ttlMs === null ? 7 * DAY : p.ttlMs;
    if (!Number.isSafeInteger(ttl) || ttl < 0) bad('ttlMs is not valid');
    ttl = Math.min(Math.max(ttl, 5 * MIN), 7 * DAY);

    const now = Date.now();
    for (const s of this.subs.values()) if (s.until < now || !this.hub.accounts.has(s.account)) this.subs.delete(s.id);
    if (!this.subs.has(id) && this.subs.size >= MAX_SUBS) throw new RpcError(-32025, 'Too many subscriptions', { limit: 'subscriptions', max: MAX_SUBS });
    const place = `${account.id} ${url}`;
    if (!(this.#verified.get(place) > now)) {
      this.#asked = this.#asked.filter(t => now - t < MIN);
      if (this.#asked.length >= 10) throw new RpcError(-32025, 'Too many new subscriptions. Try again in a minute.', { limit: 'verifications' });
      this.#asked.push(now);
      await this.#verify({ id, url, secret });
      this.#verified.set(place, Date.now() + DAY);
      this.onNote('woken', { name: m.name, room: m.room, host: new URL(url).hostname });
    }
    if (this.hub.find(member) !== m || !this.hub.accounts.has(account.id)) throw new RpcError(-32024, 'Access was removed.'); // may have changed during the check
    const s = this.subs.get(id) ?? { id, account: account.id, url };
    if (s.secret && s.secret !== secret) { s.oldSecret = s.secret; s.oldUntil = Date.now() + 10 * MIN; }
    // A renamed session that subscribes again under its new name replaces the old subscription.
    for (const x of this.subs.values()) if (x.id !== id && x.as && x.as !== member && x.member === m.name && x.account === account.id) this.subs.delete(x.id);
    Object.assign(s, { member: m.name, as: member, secret, until: Date.now() + ttl, off: undefined, failed: false });
    this.subs.set(id, s);
    this.hub.changed();
    return { id, refreshBefore: new Date(s.until).toISOString(), cursor: null, truncated: false };
  }
  unsubscribe(p, account) {
    const { id } = this.#read(p, account);
    if (this.subs.delete(id)) this.hub.changed();
    return {};
  }

  // The receiver has to send a one-time value back, which proves that it wants these messages.
  async #verify(s) {
    const challenge = randomBytes(24).toString('base64url');
    const fail = reason => { throw new RpcError(-32015, 'The callback address could not be verified', { reason }); };
    let r;
    try { r = await this.#send(s, `msg_${randomBytes(12).toString('hex')}`, { type: 'verification', challenge }); } catch (e) { return fail(e.reason ?? 'connection_refused'); }
    if (r.status < 200 || r.status > 299) fail(r.status >= 500 ? 'http_5xx' : 'http_4xx');
    let got;
    try { got = Buffer.from(String(JSON.parse(r.text).challenge)); } catch { return fail('challenge_failed'); }
    const want = Buffer.from(challenge);
    if (got.length !== want.length || !timingSafeEqual(got, want)) fail('challenge_failed');
  }
  #send(s, id, content) {
    const body = Buffer.from(JSON.stringify(content)), time = String(Math.floor(Date.now() / 1000));
    const sign = secret => `v1,${createHmac('sha256', Buffer.from(secret.slice(6), 'base64')).update(`${id}.${time}.`).update(body).digest('base64')}`;
    const signature = [s.secret, ...(s.oldSecret && s.oldUntil > Date.now() ? [s.oldSecret] : [])].map(sign).join(' ');
    return this.post(s.url, body, { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': time, 'webhook-signature': signature, 'x-mcp-subscription-id': s.id });
  }

  #queue(s, msg, room) {
    if ((s.waiting ?? 0) >= MAX_WAITING) return;
    s.waiting = (s.waiting ?? 0) + 1;
    s.chain = (s.chain ?? Promise.resolve()).then(() => this.#deliver(s, msg, room)).catch(() => {}).finally(() => { s.waiting--; });
  }
  // Checked again before every attempt, because the user may have removed the session in the meantime.
  #open(s, msg) {
    const m = this.hub.find(s.member);
    return this.subs.get(s.id) === s && !s.off && s.until > Date.now() && this.hub.accounts.has(s.account) && m?.account === s.account && !(m.read >= msg.seq);
  }
  async #deliver(s, msg, room) {
    const eventId = `evt_${msg.seq}`;
    // A chat that is reading right now gets the message there, and does not need to be woken as well.
    await sleep(Math.max(0, Date.parse(msg.time) + this.grace - Date.now()));
    let why = '';
    for (const pause of [0, ...this.delays]) {
      await sleep(pause);
      if (!this.#open(s, msg)) return;
      try {
        const { status } = await this.#send(s, eventId, {
          eventId, name: EVENTS[0].name, timestamp: msg.time, cursor: null,
          data: { member: s.member, room, from: msg.from, to: msg.to?.join(', ') ?? 'everyone', text: msg.text, next_after: msg.seq },
        });
        if (status >= 200 && status < 300) { s.failed = false; const m = this.hub.find(s.member); if (m && !(m.read >= msg.seq)) this.hub.took(m, [msg]); return; }
        why = `HTTP ${status}`;
        if (status === 410) { this.subs.delete(s.id); this.hub.changed(); }
        if (status < 500 && status !== 408 && status !== 429) break; // trying again would not help
      } catch (e) { why = e.reason ?? 'connection failed'; if (why === 'blocked_address') break; }
    }
    s.failed = true; // from now on the session is told to subscribe again
    this.onNote('cannotWake', { name: s.member, room, why });
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- sending only to public addresses ----
const closed = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) closed.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) closed.addSubnet(net, bits, 'ipv6');
const open6 = new BlockList(); open6.addSubnet('2000::', 3, 'ipv6');
export const isPublic = ip => (isIP(ip) === 4 ? !closed.check(ip, 'ipv4') : isIP(ip) === 6 && open6.check(ip, 'ipv6') && !closed.check(ip, 'ipv6'));

class Problem extends Error { constructor(reason) { super(reason); this.reason = reason; } }
const problem = reason => new Problem(reason);
const TLS = /CERT|TLS|SSL|SELF_SIGNED|ISSUER|EPROTO/;
// Looks the name up, refuses private addresses, and connects to exactly the address it checked. Redirects are never followed.
export function safePost(url, body, headers, { lookup = systemLookup, allowed = isPublic, timeout = 10_000, ca } = {}) {
  const u = new URL(url), host = u.hostname.replace(/^\[|\]$/g, '');
  if (u.protocol !== 'https:') return Promise.reject(problem('blocked_address'));
  if (isIP(host) && !allowed(host)) return Promise.reject(problem('blocked_address'));
  return new Promise((ok, no) => {
    const q = https.request(u, {
      method: 'POST', headers: { ...headers, 'content-length': body.length }, agent: new https.Agent({ keepAlive: false, ca }),
      lookup: (name, options, done) => lookup(name, { ...options, all: true }, (e, list) => {
        if (e) return done(e);
        if (!list.length || !list.every(x => allowed(x.address))) return done(problem('blocked_address'));
        return options.all ? done(null, list) : done(null, list[0].address, list[0].family);
      }),
    }, s => {
      const parts = []; let size = 0;
      s.on('data', c => { if ((size += c.length) > 65_536) q.destroy(problem('response_too_big')); else parts.push(c); });
      s.on('end', () => { clearTimeout(timer); ok({ status: s.statusCode, text: Buffer.concat(parts).toString() }); });
      s.on('error', stop);
    });
    const stop = e => { clearTimeout(timer); no(e instanceof Problem ? e : problem(TLS.test(e.code ?? '') ? 'tls_error' : 'connection_refused')); };
    const timer = setTimeout(() => q.destroy(problem('timeout')), timeout);
    q.on('error', stop);
    q.end(body);
  });
}
