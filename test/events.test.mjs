// Sign-in, waking and webhook safety, with a pretend ChatGPT that checks everything the real one is documented to check.
import assert from 'node:assert/strict'; import { execFile, execFileSync } from 'node:child_process'; import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs'; import https from 'node:https'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { Events, isPublic, safePost } from '../events.mjs'; import { Hub } from '../hub.mjs';  import { Store } from '../store.mjs'; import { ENGLISH } from '../watch.mjs';
process.env.CHORO_CHAT_WAIT = '1000'; process.env.CHORO_LISTEN = '700'; const { openDoor } = await import('../server.mjs');
const zz = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok:', t), dir = mkdtempSync(path.join(tmpdir(), 'choro-events-'));
const until = async f => { for (let i = 0; i < 100; i++) { const x = f(); if (x) return x; await zz(30); } throw Error('never happened: ' + f); };
const PUBLIC = 'https://my-pc.tail1234.ts.net', RETURN = 'https://chatgpt.com/connector_platform_oauth_redirect';

// The pretend ChatGPT: receives webhooks, checks the signature, answers the challenge.
const got = []; let mode = 'good', secrets = [], calls = 0;
const receive = async (url, body, h) => {
  calls++; const m = JSON.parse(body);
  if (mode === 'timeout') throw Object.assign(new Error('x'), { reason: 'timeout' });
  const good = secrets.some(s => h['webhook-signature'].split(' ').includes('v1,' + createHmac('sha256', Buffer.from(s.slice(6), 'base64')).update(`${h['webhook-id']}.${h['webhook-timestamp']}.${body}`).digest('base64')));
  assert.ok(good, 'bad signature'); assert.ok(Math.abs(h['webhook-timestamp'] - Date.now() / 1000) < 5); assert.match(h['x-mcp-subscription-id'], /^sub_/);
  if (m.type === 'verification') return { status: 200, text: JSON.stringify({ challenge: mode === 'liar' ? 'no' : m.challenge }) };
  assert.equal(m.eventId, h['webhook-id']); if (typeof mode === 'number') return { status: mode, text: '' };
  got.push({ url, id: h['x-mcp-subscription-id'], ...m }); return { status: 202, text: '' };
};
let hub, events, door, base, notes = [];
const open = async () => { hub = new Hub(new Store(dir)); events = new Events(hub, { post: receive, delays: [50, 50], grace: 400 }); events.onNote = (c, d) => notes.push(ENGLISH[c](d)); door = await openDoor(hub, events, { waitMs: 300 }); door.publicAddress = PUBLIC; base = `http://127.0.0.1:${door.address().port}`; };
const outside = { 'x-forwarded-host': 'my-pc.tail1234.ts.net', 'x-forwarded-for': '1.2.3.4' };
const web = (p, o = {}) => fetch(base + p, { redirect: 'manual', ...o, headers: { ...outside, ...o.headers } });
const rpc = async (token, method, params) => { const r = await web('/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); return r.status === 200 ? r.json() : { http: r.status }; };
const tool = async (token, name, args) => { const { result: r } = await rpc(token, 'tools/call', { name, arguments: args }); return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
const form = o => web('/oauth/token', { method: 'POST', body: new URLSearchParams(o) }).then(async r => ({ http: r.status, ...(await r.json()) }));
const register = uris => web('/oauth/register', { method: 'POST', body: JSON.stringify({ client_name: 'ChatGPT', redirect_uris: uris }) });
const verifier = randomBytes(32).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url');
const ask = (id, more = {}) => web('/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: id, redirect_uri: RETURN, state: 'st', code_challenge: challenge, code_challenge_method: 'S256', scope: 'relay', resource: PUBLIC + '/mcp', ...more }));
async function signIn(answer = true) {
  const { client_id } = await (await register([RETURN])).json(), at = (await ask(client_id)).headers.get('location');
  const page = await web(at), text = await page.text(); assert.equal(page.headers.get('refresh'), '2'); assert.ok(text.includes(hub.queue[0].code)); assert.equal(hub.queue[0].kind, 'login');
  hub.answer(hub.queue[0], answer);
  const to = new URL((await web(at)).headers.get('location')); assert.equal(to.origin + to.pathname, RETURN); assert.equal(to.searchParams.get('state'), 'st'); assert.equal(to.searchParams.get('iss'), PUBLIC);
  return { client_id, code: to.searchParams.get('code'), error: to.searchParams.get('error') };
}
const swap = (s, more = {}) => form({ grant_type: 'authorization_code', client_id: s.client_id, code: s.code, redirect_uri: RETURN, code_verifier: verifier, ...more });
const enter = async (t, name) => { const j = await tool(t, 'join', { name, app: 'chatgpt' }); hub.answer(hub.queue[0], true, 'main'); return tool(t, 'join', { ticket: j.ticket }); };
const secret = (n = 32) => 'whsec_' + randomBytes(n).toString('base64');
const sub = (member, url = 'https://receiver.example.com/cb1', s = secrets[0], more = {}) => ({ name: 'message.created', arguments: { member }, delivery: { mode: 'webhook', url, secret: s }, cursor: null, ...more });
try {
  await open(); secrets = [secret()];
  let r = await web('/mcp', { method: 'POST', body: '{}' }); assert.equal(r.status, 401); assert.ok(r.headers.get('www-authenticate').includes(`${PUBLIC}/.well-known/oauth-protected-resource/mcp`));
  const res = await (await web('/.well-known/oauth-protected-resource/mcp')).json(), as = await (await web('/.well-known/oauth-authorization-server')).json();
  assert.equal(res.resource, PUBLIC + '/mcp'); assert.deepEqual(res.authorization_servers, [as.issuer]); assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.equal((await (await fetch(base + '/.well-known/oauth-protected-resource/mcp')).json()).resource, base + '/mcp'); ok('an app is told where to sign in, outside and on this PC');

  for (const u of ['http://evil.example/x', 'https://a:b@chatgpt.com/', 'javascript:alert(1)']) assert.equal((await register([u])).status, 400, u);
  const { client_id } = await (await register([RETURN])).json();
  for (const [id, more] of [['fake.sign', {}], [client_id, { redirect_uri: 'https://evil.example/' }], [client_id.slice(0, -2) + 'xx', {}]]) { r = await ask(id, more); assert.equal(r.status, 400); assert.equal(r.headers.get('location'), null); }
  assert.ok((await ask(client_id, { code_challenge_method: 'plain' })).headers.get('location').includes('error=invalid_request')); assert.ok((await ask(client_id, { resource: 'https://other.example/mcp' })).headers.get('location').includes('invalid_target')); assert.equal(hub.queue.length, 0);
  assert.equal((await signIn(false)).error, 'access_denied'); assert.equal(hub.accounts.size, 0); ok('wrong apps, addresses and proofs are refused; n refuses');

  const s1 = await signIn(); assert.equal((await swap(s1, { code_verifier: 'x'.repeat(43) })).error, 'invalid_grant'); assert.equal((await swap(s1)).error, 'invalid_grant');
  hub.logout('ChatGPT'); const s2 = await signIn(), t1 = await swap(s2); assert.equal(t1.http, 200); assert.equal((await swap(s2)).error, 'invalid_grant');
  const renew = t => form({ grant_type: 'refresh_token', client_id: s2.client_id, refresh_token: t }), t2 = await renew(t1.refresh_token), again = await renew(t1.refresh_token); assert.equal(again.http, 200); const t3 = await renew(again.refresh_token); assert.equal(t3.http, 200); assert.equal((await renew(t1.refresh_token)).error, 'invalid_grant'); assert.equal((await form({ grant_type: 'refresh_token', client_id: 'x', refresh_token: t3.refresh_token })).error, 'invalid_grant'); assert.equal(t2.http, 200);
  const T = t3.access_token; assert.equal((await rpc('x'.repeat(43), 'ping')).http, 401); ok('codes work once and only with the right proof; renewing works, old keys stop');

  // A chat only says "start": no name, no code. ChatGPT tells chats apart by openai/session.
  const chat = async (id, args) => { const { result: r } = await rpc(T, 'tools/call', { name: 'join', arguments: args, _meta: { 'openai/session': id } }); return JSON.parse(r.content[0].text); };
  let c1 = await chat('one', {}); assert.deepEqual([c1.status, c1.name, c1.code], ['waiting', 'gpt-1', undefined]); assert.equal((await chat('one', {})).name, 'gpt-1'); assert.equal(hub.queue.length, 1); assert.equal((await chat('two', {})).name, 'gpt-2'); assert.equal(hub.queue.length, 2);
  assert.throws(() => hub.answer(hub.queue[0], true)); hub.answer(hub.queue[0], true, 'main'); c1 = await chat('one', { ticket: c1.ticket }); assert.equal(c1.me, 'gpt-1'); assert.ok(c1.next_step.includes('message.created with member "gpt-1"')); assert.equal((await chat('one', {})).status, 'joined');
  hub.answer(hub.queue[0], false); assert.equal((await chat('two', { ticket: 'gpt-2' })).status, 'denied'); assert.equal((await chat('one', { name: 'other' })).me, 'gpt-1'); assert.equal(hub.queue.length, 0); assert.equal((await chat('three', { name: 'gpt-1' })).me, 'gpt-1'); hub.kick('gpt-1'); ok('"start" is enough: own name per chat, the user picks the room, the next step is told');

  const init = await rpc(T, 'initialize', { protocolVersion: '2025-06-18' }); assert.deepEqual(init.result.capabilities, { tools: {}, events: {} });
  assert.equal((await enter(T, 'chatgpt-1')).me, 'chatgpt-1'); assert.equal((await tool(T, 'join', { name: 'ChatGPT-1' })).status, 'joined'); assert.equal(hub.queue.length, 0); await enter(T, 'chatgpt-2');
  const other = await swap(await signIn()); for (const n of ['list_members', 'leave']) assert.ok((await tool(other.access_token, n, { me: 'chatgpt-1' })).error); ok('an app gets its old name back without y; another login cannot use it');

  let w = await tool(T, 'wait_message', { me: 'chatgpt-1', after: 1e10 }); assert.equal(w.status, 'nothing_yet'); assert.ok(w.next_step.includes('Subscribe to message.created with member "chatgpt-1"')); // not subscribed yet: it must stay awake
  const [ev] = (await rpc(T, 'events/list')).result.events; assert.equal(ev.name, 'message.created'); assert.deepEqual(ev.delivery, ['webhook']);
  for (const [p, code] of [[sub('chatgpt-1', 'http://receiver.example.com/'), -32602], [sub('chatgpt-1', undefined, 'whsec_' + randomBytes(8).toString('base64')), -32602], [sub('chatgpt-1', undefined, 'plain'), -32602], [sub('nobody'), -32024], [{ ...sub('chatgpt-1'), name: 'x' }, -32023], [{ ...sub('chatgpt-1'), arguments: {} }, -32602]]) assert.equal((await rpc(T, 'events/subscribe', p)).error.code, code);
  assert.equal((await rpc(other.access_token, 'events/subscribe', sub('chatgpt-1'))).error.code, -32024); assert.equal(calls, 0);
  mode = 'liar'; let e = (await rpc(T, 'events/subscribe', sub('chatgpt-1'))).error; assert.deepEqual([e.code, e.data.reason], [-32015, 'challenge_failed']); mode = 'timeout'; e = (await rpc(T, 'events/subscribe', sub('chatgpt-1'))).error; assert.equal(e.data.reason, 'timeout'); assert.equal(events.subs.size, 0); mode = 'good'; ok('events/list; bad subscriptions and unproven addresses are refused');

  const one = (await rpc(T, 'events/subscribe', sub('chatgpt-1'))).result, n = calls; assert.equal((await rpc(T, 'events/subscribe', sub('ChatGPT-1'))).result.id, one.id); assert.equal(calls, n); assert.equal(events.subs.size, 1); assert.equal(one.cursor, null); assert.equal(one.truncated, false);
  const short = (await rpc(T, 'events/subscribe', sub('chatgpt-1', undefined, undefined, { ttlMs: 600_000 }))).result; assert.ok(Math.abs(Date.parse(short.refreshBefore) - Date.now() - 600_000) < 5000);
  w = await tool(T, 'wait_message', { me: 'chatgpt-1', after: 1e10 }); assert.equal(w.next_step, undefined);
  const [acct] = [...hub.accounts.values()]; events.subs.get(one.id).until -= 1e9; acct.site = 'claude.ai'; const long = Date.now(); w = await tool(T, 'wait_message', { me: 'chatgpt-1', after: 1e10 }); assert.ok(Date.now() - long > 900); assert.ok(w.next_step); acct.site = 'chatgpt.com'; events.subs.get(one.id).until += 1e9;
  const two = (await rpc(T, 'events/subscribe', sub('chatgpt-2', 'https://receiver.example.com/cb2'))).result; assert.notEqual(two.id, one.id);
  hub.setReview('main', false); hub.say('main', 'only one', ['chatgpt-1']); await until(() => got.length); await zz(300); assert.equal(got.length, 1);
  const [g] = got; assert.equal(g.url, 'https://receiver.example.com/cb1'); assert.deepEqual(Object.keys(g.data).sort(), [...ev.payloadSchema.required].sort()); assert.equal(g.data.text, 'only one'); assert.equal(g.name, ev.name); ok('each chat has its own subscription; repeating it changes nothing');

  got.length = 0; await tool(T, 'send_message', { me: 'chatgpt-1', text: 'hello' }); await until(() => got.length); await zz(500); assert.deepEqual(got.map(x => x.data.member), ['chatgpt-2']); // never woken by its own words
  got.length = 0; hub.pause('main', true); hub.pause('main', false); await until(() => got.length >= 2); await zz(500); assert.equal(got.length, 2); assert.ok(got[0].data.text.includes('resumed'));
  got.length = 0; const reading = tool(T, 'wait_message', { me: 'chatgpt-1', after: g.data.next_after + 3 }); hub.say('main', 'reading', ['chatgpt-1']); assert.equal((await reading).messages[0].text, 'reading'); await zz(700); assert.equal(got.length, 0); ok('no waking by own messages, by /pause, or while the chat is already reading');

  mode = 503; hub.say('main', 'retry', ['chatgpt-1']); await zz(430); mode = 'good'; await until(() => got.length); assert.equal(got.length, 1); got.length = 0;
  mode = 400; calls = 0; hub.say('main', 'x', ['chatgpt-1']); await until(() => notes.some(x => x.includes('could not wake chatgpt-1 (HTTP 400)'))); assert.equal(calls, 1); mode = 'good';
  const fresh = secret(), before = secrets[0]; secrets = [fresh]; await rpc(T, 'events/subscribe', sub('chatgpt-1', undefined, fresh)); hub.say('main', 'new key', ['chatgpt-1']); await until(() => got.length); secrets = [before]; hub.say('main', 'old key too', ['chatgpt-1']); await until(() => got.length === 2); secrets = [fresh, before]; got.length = 0; ok('retries, gives up when useless, and changes keys smoothly');

  hub.store.flush(); door.close(); door.closeAllConnections(); await open(); assert.equal((await tool(T, 'list_members', { me: 'chatgpt-1' })).you, 'chatgpt-1'); hub.say('main', 'after restart', ['chatgpt-1']); await until(() => got.length); assert.equal(got[0].id, one.id); got.length = 0;
  for (const t of [T, t3.refresh_token, again.refresh_token]) assert.ok(!readFileSync(path.join(dir, 'state.json'), 'utf8').includes(t)); ok('after a restart: login and subscriptions still work; no login keys on disk');

  // Claude: waiting goes on as a task, and its answer wakes the session (MCP 2026-07-28)
  const V = 'io.modelcontextprotocol/', C = (await swap(await signIn())).access_token, claude = [...hub.accounts.values()].at(-1); claude.site = 'claude.ai';
  const full = async (t, method, params = {}, { version = '2026-07-28', tasks = true, headers = {} } = {}) => { const r = await web('/mcp', { method: 'POST', headers: { authorization: `Bearer ${t}`, 'mcp-protocol-version': version, 'mcp-method': method, ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { [V + 'protocolVersion']: version, [V + 'clientCapabilities']: tasks ? { extensions: { [V + 'tasks']: {} } } : {} } } }) }); return { http: r.status, ...(await r.json()) }; };
  const use = async (name, args, o) => (await full(C, 'tools/call', { name, arguments: args }, o)).result, poll = async (t, id) => { const r = await full(t, 'tasks/get', { taskId: id }); return r.result ?? r.error; }, said = r => JSON.parse((r.result ?? r).content[0].text);
  let x = await full(C, 'server/discover'); assert.deepEqual(x.result.supportedVersions, ['2026-07-28']); assert.ok(x.result.capabilities.extensions[V + 'tasks'] && x.result.capabilities.events); assert.equal(x.result.resultType, 'complete'); assert.equal((await full(C, 'tools/list')).result.cacheScope, 'private');
  x = await full(C, 'server/discover', {}, { version: '2030-01-01' }); assert.deepEqual([x.http, x.error.code], [400, -32022]); x = await full(C, 'tools/list', {}, { headers: { 'mcp-method': 'other' } }); assert.deepEqual([x.http, x.error.code], [400, -32020]); assert.equal((await full(C, 'nope')).http, 404);
  const j1 = said(await use('join', { app: 'claude' })); assert.ok(j1.next_step.includes('background')); let k = await use('join', { ticket: j1.ticket }); assert.deepEqual([k.resultType, k.status], ['task', 'working']); assert.ok(k.taskId.length <= 128); assert.equal((await poll(C, k.taskId)).status, 'working');
  hub.answer(hub.queue[0], true, 'main'); k = await poll(C, k.taskId); assert.equal(k.status, 'completed'); assert.equal(said(k).me, 'claude-1'); assert.ok(said(k).next_step.includes('wait_message once'));
  x = said(await use('join', { app: 'claude' })); assert.deepEqual([x.status, x.sessions], ['who_are_you', ['claude-1']]); assert.equal(hub.queue.length, 0); assert.equal(said(await use('join', { name: 'claude-1' })).status, 'joined'); assert.equal(hub.names().filter(n => n.startsWith('claude')).length, 1);
  x = said(await use('join', { app: 'claude', new_session: true })); assert.equal(x.name, 'claude-2'); assert.equal(said(await use('join', { name: 'claude-2' })).ticket, 'claude-2'); assert.equal(hub.queue.length, 1); hub.answer(hub.queue[0], false); ok('one session is here only once, by any name');
  k = await use('wait_message', { me: 'claude-1', after: 1e10 }); assert.equal(k.resultType, 'task'); hub.pause('main', true); k = await use('wait_message', { me: 'claude-1', after: 1e10 }); assert.equal(said(k).status, 'already_waiting'); hub.pause('main', false);
  hub.kick('claude-1'); hub.join({ app: 'claude' }, { account: claude.id }); hub.answer(hub.queue[0], true, 'main'); hub.say('main', 'mark', ['claude-1']); const seen = said(await use('wait_message', { me: 'claude-1', after: 0 })).next_after;
  const long1 = await use('wait_message', { me: 'claude-1', after: seen }); assert.equal(long1.resultType, 'task'); hub.pause('main', true); assert.equal((await poll(C, long1.taskId)).status, 'working'); hub.pause('main', false); // a pause wakes nobody; going on does
  k = await poll(C, long1.taskId); assert.equal(k.status, 'completed'); const later = said(k).next_after, id2 = (await use('wait_message', { me: 'claude-1', after: later })).taskId;
  hub.say('main', 'read at once', ['claude-1']); assert.ok(said(await use('wait_message', { me: 'claude-1', after: later })).messages); assert.equal((await poll(C, id2)).status, 'working'); // not told twice
  assert.equal((await poll(T, id2)).result?.isError, true); assert.equal((await poll(C, 'junk')).code, -32602);
  hub.store.flush(); door.close(); door.closeAllConnections(); await open(); assert.equal((await poll(C, id2)).status, 'working'); hub.say('main', 'after another restart', ['claude-1']); assert.equal(said(await poll(C, id2)).messages.at(-1).text, 'after another restart');
  assert.equal(said(await use('wait_message', { me: 'claude-1', after: 1e10 }, { tasks: false })).status, 'nothing_yet'); const id3 = (await use('wait_message', { me: 'claude-1', after: 1e10 })).taskId; await full(C, 'tasks/cancel', { taskId: id3 }); assert.equal((await use('wait_message', { me: 'claude-1', after: 1e10 })).resultType, 'task'); hub.kick('claude-1'); assert.equal((await poll(C, id3)).result.isError, true); got.length = 0;
  ok('Claude waits as a task: woken once, not by a pause, only its own account, also after a restart');

  hub.rename('chatgpt-1', 'boss'); hub.say('main', 'new name', ['boss']); await until(() => got.length); assert.deepEqual([got[0].id, got[0].data.member], [one.id, 'boss']); assert.equal((await tool(T, 'list_members', { me: 'chatgpt-1' })).you, 'boss'); assert.equal((await rpc(T, 'events/subscribe', sub('chatgpt-1', undefined, fresh))).result.id, one.id);
  got.length = 0; const n2 = events.subs.size; await rpc(T, 'events/subscribe', sub('boss', undefined, fresh)); assert.equal(events.subs.size, n2); hub.say('main', 'once', ['boss']); await zz(700); assert.equal(got.length, 1); got.length = 0; await rpc(T, 'events/subscribe', sub('chatgpt-1', undefined, fresh)); hub.rename('boss', 'chatgpt-1'); ok('a renamed session is still woken, and only once');
  // A signed-in app goes straight to the open room, and a chat that comes back is woken as before
  hub.room('open'); hub.openRoom = () => 'open'; c1 = await chat('nine', {}); assert.deepEqual([c1.status, c1.name, c1.room, hub.queue.length], ['joined', 'gpt-1', 'open', 0]); assert.ok(c1.next_step.includes('Subscribe')); const cb9 = 'https://receiver.example.com/cb9';
  const nine = (await rpc(T, 'events/subscribe', sub('gpt-1', cb9, fresh))).result; assert.equal((await tool(T, 'list_members', { me: 'gpt-1' })).you_are_woken, true); hub.say('open', 'one', ['gpt-1']); await until(() => got.length); got.length = 0;
  hub.close('open'); hub.room('open'); assert.equal((await chat('ten', {})).name, 'gpt-2'); hub.say('open', 'for the new one'); await zz(700); assert.equal(got.length, 0); hub.close('open'); hub.room('open');
  c1 = await chat('nine', {}); assert.deepEqual([c1.name, c1.next_step], ['gpt-1', undefined]); hub.say('open', 'back again', ['gpt-1']); await until(() => got.length); assert.deepEqual([got[0].id, got[0].data.text], [nine.id, 'back again']); got.length = 0;
  hub.kick('gpt-1'); hub.store.flush(); c1 = await chat('nine', {}); assert.deepEqual([c1.status, hub.queue.length], ['waiting', 1]); hub.answer(hub.queue[0], true, 'open'); assert.equal((await chat('nine', {})).next_step, undefined); hub.say('open', 'after a kick', ['gpt-1']); await until(() => got.length); got.length = 0;
  c1 = await chat('eleven', { room: 'main' }); assert.equal(c1.status, 'waiting'); hub.answer(hub.queue[0], false); // not into a room the user did not open
  mode = 400; hub.say('open', 'lost', ['gpt-1']); await until(() => notes.some(x => x.includes('could not wake gpt-1'))); assert.ok((await tool(T, 'list_members', { me: 'gpt-1' })).next_step.includes('Subscribe')); mode = 'good'; await rpc(T, 'events/subscribe', sub('gpt-1', cb9, fresh)); assert.equal((await tool(T, 'list_members', { me: 'gpt-1' })).next_step, undefined); hub.close('open'); events.subs.delete(nine.id);
  ok('signed-in apps enter the open room at once; after /close or /kick the same chat gets its subscription back, no other chat does');

  // Claude without tasks: a background shell command waits, and its end wakes the session
  hub.room('open'); door.publicAddress = base; const plain = { tasks: false }; hub.openRoom = () => 'open'; x = said(await use('join', { app: 'claude', new_session: true }, plain)); assert.equal(x.status, 'waiting'); hub.answer(hub.queue[0], true, 'open'); hub.close('open'); hub.room('open'); // it was kicked before, so y once
  x = said(await use('join', { app: 'claude', new_session: true }, plain)); assert.equal(x.status, 'joined'); const cn = x.name; assert.ok(x.next_step.includes('run_in_background'));
  const shell = cmd => { let done = false; const p = new Promise(res => execFile('bash', ['-c', cmd], { env: { PATH: process.env.PATH } }, (e, o) => { done = true; res({ code: e?.code ?? 0, o }); })); return { p, done: () => done }; };
  let sh = shell(x.background_command); await zz(1000); assert.equal(sh.done(), false); assert.ok(said(await use('list_members', { me: cn }, plain)).next_step.includes('still listening')); hub.pause('open', true); await zz(900); assert.equal(sh.done(), false); hub.pause('open', false); let heard = JSON.parse((await sh.p).o); assert.ok(heard.messages.at(-1).text.includes('resumed'));
  sh = shell(heard.background_command); await zz(300); hub.say('open', "it's \u{ae00} $(x)"); heard = JSON.parse((await sh.p).o); assert.deepEqual(heard.messages.map(m => m.text), ["it's \u{ae00} $(x)"]);
  sh = shell(heard.background_command); await zz(200); const port = door.address().port; hub.store.flush(); door.close(); door.closeAllConnections(); hub = new Hub(new Store(dir)); events = new Events(hub, { post: receive, delays: [50, 50], grace: 400 }); await zz(200); door = await openDoor(hub, events, { port, waitMs: 300 }); door.publicAddress = base; hub.say('open', 'after the restart'); heard = JSON.parse((await sh.p).o); assert.equal(heard.messages[0].text, 'after the restart');
  const key = /k=(\w+)/.exec(heard.background_command)[1]; assert.ok(!readFileSync(path.join(dir, 'state.json'), 'utf8').includes(key)); assert.ok((await tool(C, 'list_members', { me: key })).error);
  assert.equal((await (await web('/listen?after=0&k=' + 'f'.repeat(32))).json()).status, 'gone'); sh = shell(heard.background_command); await zz(200); hub.kick(cn); assert.equal(JSON.parse((await sh.p).o).status, 'gone'); assert.notEqual((await shell(heard.background_command.replaceAll(base, 'http://127.0.0.1:1')).p).code, 0); door.publicAddress = PUBLIC; events.onNote = (c, d) => notes.push(ENGLISH[c](d)); hub.close('open'); hub.openRoom = () => null;
  ok('Claude without tasks: a background command is told, wakes once, survives a restart, ends after /kick, can only read');

  assert.deepEqual((await rpc(T, 'events/unsubscribe', sub('chatgpt-1'))).result, {}); assert.deepEqual((await rpc(T, 'events/unsubscribe', sub('chatgpt-1'))).result, {}); hub.say('main', 'x', ['chatgpt-1']); await zz(600); assert.equal(got.length, 0);
  hub.say('main', 'late', ['chatgpt-2']); hub.kick('chatgpt-2'); await zz(600); assert.equal(got.length, 0); assert.equal(events.subs.size, 0); hub.logout('ChatGPT'); assert.equal((await rpc(T, 'ping')).http, 401); assert.equal(hub.find('chatgpt-1'), undefined); ok('unsubscribe, /kick and /logout stop everything at once');

  for (const ip of ['127.0.0.1', '10.1.2.3', '100.100.1.1', '169.254.169.254', '172.20.0.1', '192.168.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '2002:a00:1::', '64:ff9b::a00:1', 'x']) assert.ok(!isPublic(ip), ip);
  for (const ip of ['8.8.8.8', '104.18.32.47', '2606:4700::1111']) assert.ok(isPublic(ip), ip);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-keyout', dir + '/k', '-out', dir + '/c', '-subj', '/CN=hook.test', '-addext', 'subjectAltName=DNS:hook.test'], { stdio: 'ignore' });
  const ca = readFileSync(dir + '/c'); let hits = 0; const srv = https.createServer({ key: readFileSync(dir + '/k'), cert: ca }, (q, s) => { hits++; if (q.url === '/slow') return; if (q.url === '/move') { s.writeHead(302, { location: '/x' }); return s.end(); } q.resume().on('end', () => s.end('hi')); });
  await new Promise(done => srv.listen(0, '127.0.0.1', done)); const at = `https://hook.test:${srv.address().port}`, dns = list => (n, o, done) => done(null, list.map(address => ({ address, family: 4 }))), local = { lookup: dns(['127.0.0.1']), ca, allowed: () => true };
  const why = (u, o) => safePost(u, Buffer.from('{}'), {}, o).then(x => x.status, x => x.reason);
  assert.equal(await why(at, { ...local, allowed: undefined }), 'blocked_address'); assert.equal(await why(at, { ca, lookup: dns(['8.8.8.8', '127.0.0.1']) }), 'blocked_address'); for (const u of ['https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://0x7f.1/', 'http://hook.test/']) assert.equal(await why(u), 'blocked_address', u); assert.equal(hits, 0);
  assert.equal(await why(at, local), 200); assert.equal(await why(at + '/move', local), 302); assert.equal(hits, 2); assert.equal(await why(at + '/slow', { ...local, timeout: 200 }), 'timeout'); assert.equal(await why(at, { ...local, ca: undefined }), 'tls_error'); assert.equal(await why(at.replace('hook', 'wrong'), local), 'tls_error'); srv.close(); srv.closeAllConnections();
  ok('webhooks go only to public https addresses, with a real certificate, and follow no redirects');
  console.log('all passed');
} finally { door.close(); door.closeAllConnections(); hub.store.flush(); }
process.exit(0);
