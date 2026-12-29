// Sign-in for apps (OAuth 2.1 with PKCE). The user is the login: they compare a code in the browser and press y in the window.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { hash, RoomError } from './hub.mjs';

const ACCESS_MS = 3600_000, CODE_MS = 60_000, PENDING_MS = 600_000;
const KNOWN_SITES = ['chatgpt.com', 'claude.ai', 'claude.com'];
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
const secret = () => randomBytes(32).toString('base64url');
const html = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export class Login {
  #waiting = new Map(); // browser page id -> login in progress
  #codes = new Map();   // hash of a one-time code -> login
  constructor(hub) { this.hub = hub; }

  // The app that owns this access token, or undefined.
  account(header) {
    const token = /^Bearer ([\w-]{20,200})$/i.exec(header ?? '')?.[1];
    if (!token) return undefined;
    const key = hash(token), now = Date.now();
    return [...this.hub.accounts.values()].find(a => a.access.some(t => t.key === key && t.until > now));
  }
  challenge = base => `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="relay"`;

  // Returns null when the path is not about signing in.
  async handle(method, url, base, body) {
    const p = url.pathname;
    if (method === 'GET' && (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp')) {
      return json(200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ['relay'], bearer_methods_supported: ['header'], resource_name: 'Choro Relay' });
    }
    if (method === 'GET' && p === '/.well-known/oauth-authorization-server') {
      return json(200, {
        issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['relay'], authorization_response_iss_parameter_supported: true,
      });
    }
    if (method === 'POST' && p === '/oauth/register') return this.#register(await body());
    if (method === 'GET' && p === '/oauth/authorize') return this.#authorize(url.searchParams, base);
    if (method === 'GET' && p === '/oauth/wait') return this.#page(url.searchParams.get('id'));
    if (method === 'POST' && p === '/oauth/token') return this.#token(new URLSearchParams(await body()));
    return null;
  }

  // The client id carries its own data and our signature, so strangers cannot fill the disk with registrations.
  #sign = data => createHmac('sha256', this.hub.key).update(data).digest('base64url');
  #register(text) {
    let r;
    try { r = JSON.parse(text); } catch { return oauthError('invalid_client_metadata'); }
    const uris = r?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every(goodRedirect)) return oauthError('invalid_redirect_uri');
    const name = String(r.client_name ?? 'app').replace(/[^\w .-]/g, '').slice(0, 30) || 'app';
    const data = Buffer.from(JSON.stringify({ n: name, r: uris })).toString('base64url');
    return json(201, {
      client_id: `${data}.${this.#sign(data)}`, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'relay',
    });
  }
  #client(id) {
    const [data, mark] = String(id ?? '').split('.');
    if (!data || !mark || !equal(mark, this.#sign(data))) return null;
    return JSON.parse(Buffer.from(data, 'base64url').toString());
  }

  #authorize(q, base) {
    this.#clean();
    const client = this.#client(q.get('client_id')), redirect = q.get('redirect_uri');
    // Until the return address is proven, errors are shown here and never sent on.
    if (!client || !client.r.some(u => sameRedirect(u, redirect))) return page(400, 'Unknown app', '<p>Remove the connector in your app and add it again.</p>');
    const back = values => redirectTo(redirect, { ...values, state: q.get('state'), iss: base });
    if (q.get('response_type') !== 'code') return back({ error: 'unsupported_response_type' });
    if (q.get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(q.get('code_challenge') ?? '')) return back({ error: 'invalid_request' });
    if (q.has('resource') && q.get('resource').replace(/\/$/, '') !== `${base}/mcp` && q.get('resource').replace(/\/$/, '') !== base) return back({ error: 'invalid_target' });
    const id = secret(), code = String(randomInt(1000, 10000)), host = new URL(redirect).hostname;
    const w = { client: q.get('client_id'), redirect, back, code, challenge: q.get('code_challenge'), until: Date.now() + PENDING_MS, answer: undefined };
    try {
      w.item = this.hub.askLogin({ app: client.n, site: host, known: KNOWN_SITES.includes(host) || LOOPBACK.includes(host), code }, account => { w.answer = account; });
    } catch (e) {
      if (!(e instanceof RoomError)) throw e;
      return page(503, 'Not now', `<p>${html(e.message)}</p>`);
    }
    this.#waiting.set(id, w);
    return { status: 302, headers: { location: `/oauth/wait?id=${id}` } };
  }
  // The page reloads itself until the user answers in the relay window.
  #page(id) {
    this.#clean();
    const w = this.#waiting.get(id);
    if (!w) return page(404, 'This page has expired', '<p>Go back to your app and connect again.</p>');
    if (w.answer === undefined) return page(200, 'Look at the Choro Relay window', `<p>If it shows this code, press <b>y</b> there.</p><p class=code>${w.code}</p><p>This page continues by itself.</p>`, { refresh: '2' });
    this.#waiting.delete(id);
    if (!w.answer) return w.back({ error: 'access_denied' });
    const code = secret();
    this.#codes.set(hash(code), { ...w, account: w.answer.id, until: Date.now() + CODE_MS });
    return w.back({ code });
  }

  #token(q) {
    this.#clean();
    const type = q.get('grant_type');
    if (type === 'authorization_code') {
      const key = hash(q.get('code') ?? ''), c = this.#codes.get(key);
      this.#codes.delete(key); // works once
      const account = this.hub.accounts.get(c?.account);
      const proof = createHash('sha256').update(q.get('code_verifier') ?? '').digest('base64url');
      if (!account || c.client !== q.get('client_id') || c.redirect !== q.get('redirect_uri') || !equal(proof, c.challenge)) return oauthError('invalid_grant');
      account.client = hash(c.client);
      return this.#issue(account);
    }
    if (type === 'refresh_token') {
      const key = hash(q.get('refresh_token') ?? '');
      const account = [...this.hub.accounts.values()].find(a => a.refresh && (a.refresh === key || a.previous === key));
      if (!account || account.client !== hash(q.get('client_id') ?? '')) return oauthError('invalid_grant');
      // The one before stays valid until the new one is used, in case the answer got lost on the way.
      return this.#issue(account, key);
    }
    return oauthError('unsupported_grant_type');
  }
  #issue(account, used = null) {
    const access = secret(), refresh = secret(), now = Date.now();
    account.access = [...account.access.filter(t => t.until > now).slice(-4), { key: hash(access), until: now + ACCESS_MS }];
    account.previous = used; account.refresh = hash(refresh);
    this.hub.changed();
    return json(200, { access_token: access, token_type: 'Bearer', expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: 'relay' });
  }
  #clean() {
    const now = Date.now();
    for (const [id, w] of this.#waiting) if (w.until < now) { this.hub.cancel(w.item); this.#waiting.delete(id); }
    for (const [id, c] of this.#codes) if (c.until < now) this.#codes.delete(id);
  }
}

const equal = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
function goodRedirect(u) {
  if (typeof u !== 'string' || u.length > 500 || !URL.canParse(u)) return false;
  const x = new URL(u);
  return !x.username && !x.password && !x.hash && (x.protocol === 'https:' || (x.protocol === 'http:' && LOOPBACK.includes(x.hostname)));
}
// Programs on this PC pick a new port each time, so the port is not compared for loopback addresses.
function sameRedirect(known, given) {
  if (known === given) return true;
  if (!goodRedirect(given)) return false;
  const a = new URL(known), b = new URL(given);
  return LOOPBACK.includes(a.hostname) && a.protocol === b.protocol && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}
function redirectTo(redirect, values) {
  const u = new URL(redirect);
  for (const [k, v] of Object.entries(values)) if (v !== null && v !== undefined) u.searchParams.set(k, v);
  return { status: 302, headers: { location: u.href } };
}
const json = (status, body) => ({ status, body });
const oauthError = error => json(400, { error });
const page = (status, title, content, headers = {}) => ({
  status,
  headers: { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'", 'referrer-policy': 'no-referrer' },
  text: `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Choro Relay</title><style>body{font:18px/1.5 system-ui,sans-serif;max-width:28rem;margin:15vh auto;padding:0 1rem;text-align:center;color:#222;background:#fff}.code{font-size:3rem;font-weight:700;letter-spacing:.3rem;margin:1rem}</style><h1>${html(title)}</h1>${content}</html>`,
});
