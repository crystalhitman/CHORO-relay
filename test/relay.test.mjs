// Runs the real start.mjs with a fake tailscale, types into its window, and connects real sessions.
// Linux and macOS only (the fake tailscale is a shell script).
import { spawn } from 'node:child_process'; import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net'; import { tmpdir } from 'node:os'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url)), dir = mkdtempSync(path.join(tmpdir(), 'choro-relay-'));
for (const f of ['store.mjs', 'hub.mjs', 'login.mjs', 'events.mjs', 'server.mjs', 'screen.mjs', 'tunnel.mjs', 'watch.mjs', 'start.mjs']) cpSync(root + f, path.join(dir, f));
process.env.FAKE_ARGS = path.join(dir, 'args'); process.env.CHORO_DATA = path.join(dir, 'data');
process.env.CHORO_PORT = String(await new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); })); for (const k of ['HTTPS_PROXY', 'https_proxy']) delete process.env[k];
process.env.CHORO_SLEEP_NOTE = '300'; process.env.CHORO_LATE = '2400'; process.env.CHORO_ASLEEP = '1500';
process.env.PATH = path.join(root, 'test', 'bin') + ':' + process.env.PATH;
const zz = ms => new Promise(r => setTimeout(r, ms));
let p, out = '', mark = 0;
const start = () => { p = spawn('node', ['--no-warnings', 'start.mjs'], { cwd: dir }); p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); };
start();
// Waits for text that appears after the previous match.
const until = async t => { for (let i = 0; i < 80; i++) { const k = out.indexOf(t, mark); if (k >= 0) { mark = k + t.length; return; } await zz(50); } throw Error('not shown: ' + t + '\n' + out.slice(mark)); };
const type = s => p.stdin.write(s + '\n'), ok = t => console.log('ok:', t);
const post = (body, headers = {}, at = '/cli') => fetch(base + at, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const call = async (name, args = {}) => { const { result: r } = await (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json(); return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
const soon = x => Promise.race([x, zz(500).then(() => 'none')]);
const enter = async (name, app) => { const j = await call('join', { name, app }); await until(`${name} wants to join. Code: ${j.code}`); type('y'); const r = await call('join', { ticket: j.ticket }); assert.equal(r.status, 'joined'); return r.me; };
let base;
try {
  await until('https://my-pc.tail1234.ts.net/mcp'); await zz(200); assert.ok(out.trim().endsWith('.ts.net/mcp\nlobby>'), out); assert.ok(!/\/rooms|\/auto|README/.test(out)); ok('the window starts with only the address, in the lobby');
  type('hello?'); await until('you are in the lobby'); type('/auto'); await until('you are in the lobby'); type('/room nowhere'); await until('there is no room nowhere'); type('/new main'); await until('main is ready'); type('/room main'); await until('nobody here yet'); await until('main> '); type('/rooms'); await until('main: nobody  (limit 50)'); type('/review'); await until('asks before');
  base = readFileSync(process.env.FAKE_ARGS, 'utf8').trim();
  assert.equal((await post({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } }).then(r => r.json())).result.protocolVersion, '2025-06-18');
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  assert.equal((await fetch(base + '/cli')).status, 405); assert.equal((await post('{x')).status, 400); assert.equal((await post('{}', {}, '/other')).status, 404);
  assert.equal((await post('a'.repeat(300000))).status, 413); ok('handshake, bad requests and size limit');

  for (const t of ['send_message', 'wait_message', 'list_members', 'share_files', 'list_files', 'read_file', 'ask_user', 'leave']) assert.ok((await call(t, { me: 'x', after: 0, text: 'x' })).error, t);
  const j = await call('join', { name: 'stranger', app: 'x' }); await until('stranger');
  assert.ok((await call('send_message', { me: j.ticket, text: 'early' })).error); type('n'); await until('blocked');
  assert.equal((await call('join', { ticket: j.ticket })).status, 'denied'); ok('nobody can do anything before y; n refuses');

  const a = await enter('claude-a', 'claude'), b = await enter('claude-b', 'claude'), c = await enter('codex-1', 'codex');
  assert.ok((await call('join', { name: 'user' })).error);
  assert.deepEqual((await call('list_members', { me: b })).members, ['claude-a', 'claude-b', 'codex-1']); ok('several sessions join by name');

  await call('send_message', { me: a, text: 'only you\n\t\u{d55c}', to: ['codex-1'] }); await until('DELIVER?');
  assert.equal(await soon(call('wait_message', { me: c, after: 0 })), 'none'); type('from me'); await until('you  from me');
  let r = await call('wait_message', { me: c, after: 0 }); assert.equal(r.messages[0].text, 'from me'); type('\u315b'); await until('allowed');
  r = await call('wait_message', { me: c, after: r.next_after }); assert.equal(r.messages[0].text, 'only you\n\t\u{d55c}'); const seen = r.next_after;
  r = await call('wait_message', { me: b, after: 0 }); assert.equal(r.messages.length, 1); ok('approval, a late approval is not skipped, private messages stay private');

  type('@codex-1 hello you'); await until('you -> codex-1  hello you'); assert.equal((await call('wait_message', { me: c, after: seen })).messages[0].text, 'hello you');
  assert.equal(await soon(call('wait_message', { me: b, after: r.next_after })), 'none'); ok('@name reaches one session');

  for (const [i, x] of [{ path: '.env', content: 'x' }, { path: 'a.txt', content: '-----BEGIN PRIVATE KEY-----' }, { path: 'c.py', content: 'password = "hunter2hunter2"' }, { path: 'd.sh', content: 'export X=1\nAPI_KEY=abcdefgh1234' }].entries()) {
    assert.equal((await call('share_files', { me: a, files: [{ path: 'ok.txt', content: 'fine' }, x] })).status, 'waiting_for_user_approval', x.path);
    await until('PASSWORDS OR KEYS'); await until(' !! ' + x.path); assert.equal((await call('list_files', { me: b })).files.length, 0); type(i ? 'n' : 'y'); await until(i ? 'blocked' : 'allowed');
    if (!i) { assert.equal((await call('list_files', { me: b })).files.length, 2); type('/end'); await until('deleted'); }
  }
  assert.equal((await call('share_files', { me: a, to: ['claude-b'], files: [{ path: 'src/x.rs', content: 'let token = next();\ntwo\nthree' }] })).status, 'shared'); await until('src/x.rs'); const [f] = (await call('list_files', { me: b })).files; assert.equal(f.path, 'src/x.rs');
  assert.deepEqual((({ content, more }) => ({ content, more }))(await call('read_file', { me: b, file_id: f.id, from_line: 2, lines: 1 })), { content: 'two', more: true });
  assert.ok((await call('read_file', { me: c, file_id: f.id })).error); ok('files: ordinary ones go at once, secrets need y, only chosen members can read');

  // Two cloud sessions using client.mjs, each in its own folder
  const cloud = n => { const d = path.join(dir, n); mkdirSync(d); cpSync(root + 'client.mjs', d + '/client.mjs'); return (args, text = '') => new Promise(done => { const x = spawn('node', ['client.mjs', ...args], { cwd: d }); let o = ''; x.stdout.on('data', q => o += q); x.stderr.on('data', q => o += q); x.on('close', () => done(o)); x.stdin.end(text); }); };
  const one = cloud('one'), two = cloud('two');
  for (const [s, n] of [[one, 'cloud-one'], [two, 'cloud-two']]) { const code = (await s(['join', base, n])).match(/\d{4}/)[0]; await until(`Code: ${code}`); type('y'); assert.ok((await s(['wait-join'])).includes('joined')); assert.ok((await s(['join', base, 'again'])).includes(`already in room main as ${n}`)); }
  const big = 'fn main() {} // \u{ae00}\n'.repeat(12000); writeFileSync(path.join(dir, 'one', 'big.rs'), big);
  const sharing = await one(['share', '-t', 'cloud-two', 'big.rs']); assert.ok(sharing.includes('"shared"'), sharing); await until('big.rs');
  const id = JSON.parse(await two(['files'])).files[0].id; await two(['get', String(id), 'copy.rs']); assert.equal(readFileSync(path.join(dir, 'two', 'copy.rs'), 'utf8'), big);
  assert.ok((await two(['get', String(id), 'copy.rs'])).includes('Error')); assert.ok((await two(['wait'])).includes('big.rs')); ok('a file goes from one cloud session to another unchanged, never overwriting');

  const q1 = call('ask_user', { me: b, question: 'delete it?' }); await until('PERMISSION  claude-b asks:'); const q2 = call('ask_user', { me: c, question: 'second?' }); await zz(400);
  type('/auto'); await zz(200); assert.equal(await soon(q1), 'none'); type('n'); assert.equal((await q1).status, 'denied'); await until('second?'); type('y'); assert.equal((await q2).status, 'approved'); ok('requests are answered one at a time, never by /auto');

  type('/review'); await until('asks before'); await call('send_message', { me: a, text: 'vanishing' }); await until('vanishing'); const q3 = call('ask_user', { me: c, question: 'third?' }); await zz(300);
  p.stdin.write('/kick claude-a\ny\n'); await until('already gone'); await until('third?'); assert.equal(await soon(q3), 'none'); assert.ok((await call('list_members', { me: a })).error); type('n'); await q3; ok('kick works, and an answer to a vanished item never moves on');

  type('/auto'); await until('without asking');
  const sleeper = two(['listen']); assert.equal(await soon(sleeper), 'none'); await call('send_message', { me: b, text: 'wake up', to: ['cloud-two'] }); assert.ok((await sleeper).includes('wake up')); ok('listen ends when a message arrives');
  type('/limit 0'); await until('no message limit');
  for (let i = 0; i < 300; i++) assert.equal((await call('send_message', { me: b, text: 'long talk ' + i, to: ['codex-1'] })).status, 'sent');
  type('/pause'); await until('main is paused'); assert.ok((await call('send_message', { me: b, text: 'x' })).error); assert.ok((await call('share_files', { me: b, files: [{ path: 'a', content: 'b' }] })).error);
  assert.ok((await two(['wait'])).includes('paused the discussion')); type('/resume'); await until('can go on'); assert.equal((await call('send_message', { me: b, text: 'x' })).status, 'sent');
  type('/limit 2'); await until('2 messages'); for (const [i, s] of ['sent', 'sent', undefined].entries()) assert.equal((await call('send_message', { me: b, text: 'limited ' + i })).status, s); type('/limit 0'); await until('no message limit'); assert.equal((await call('send_message', { me: b, text: 'free' })).status, 'sent');
  const same = { me: b, text: 'sent twice by accident' }; await call('send_message', same); assert.ok((await call('send_message', same)).note); await until('sent twice by accident'); await zz(200); assert.ok(!out.slice(mark).includes('sent twice'));
  type('/limit 1'); await until('1 messages'); assert.equal((await call('send_message', { me: b, text: 'my only one' })).status, 'sent'); await until('claude-b has used its 1 messages'); assert.ok((await call('send_message', { me: b, text: 'no more' })).error); type('go on'); await until('you  go on'); assert.equal((await call('send_message', { me: b, text: 'again' })).status, 'sent'); type('/limit 0'); await until('no message limit');
  await zz(1600); type('@claude-b anyone?'); await until('(claude-b did not take your message'); type('/rooms'); await until('claude-b (asleep)'); ok('the limit starts again when the user speaks; the window tells who is asleep');
  // What becomes of a message: thinking, then an answer, silence, or nothing at all
  let upto = 0; const take = async () => { let r, last; while ((r = await soon(call('wait_message', { me: c, after: upto }))) !== 'none') { last = r; upto = r.next_after; } return last; }; await take(); await zz(700); // a waiting call is still open
  mark = out.length; type('@codex-1 think'); await until('main (codex-1, cloud-two thinking...)> '); type('/rooms'); await until('codex-1 (thinking, 0s)'); await call('send_message', { me: c, text: 'thought' }); await until('codex-1  thought'); await until('main (cloud-two thinking...)> '); mark = out.length; await zz(700); assert.ok(!out.slice(mark).includes('did not answer'));
  await take();
  mark = out.length; type('@codex-1 nothing to add'); await until('main (codex-1, cloud-two thinking...)> '); await take(); await until('codex-1 read it and did not answer');
  mark = out.length; type('@codex-1 hard one'); await until('main (codex-1, cloud-two thinking...)> '); await until('codex-1 took your message'); type('@codex-1 still there?'); await until('codex-1 did not take your message'); await take(); ok('the window shows who is thinking, silent, late or gone');
  type('/review'); await until('asks before'); assert.equal((await call('send_message', { me: b, text: 'for you only', to: ['user'] })).status, 'sent'); await until('claude-b -> you  for you only'); type('/auto'); await until('without asking'); ok('/pause, /resume and /limit');

  // Rooms
  const enterRoom = async (name, room, answer, lands) => { const j = await call('join', { name, app: 'codex', room }); await until(`Code: ${j.code}`); type(answer); const r = await call('join', { ticket: j.ticket }); assert.equal(r.room, lands); return r.me; };
  type('/lobby'); await until('* main'.slice(2) + ': claude-b'); const lost = await call('join', { name: 'codex-d', app: 'codex' }); await until(`Code: ${lost.code}`); type('y typo'); await until('there is no room typo'); type('/new desktop'); await until('desktop is ready'); type('y'); await until('which room?'); type('y desktop'); await until('codex-d is now in desktop'); const got = await call('join', { ticket: lost.ticket }); assert.equal(got.room, 'desktop');
  const e = got.me, d = await enterRoom('codex-k', 'kernel', 'y', 'kernel');
  type('/new \u{c124}\u{acc4}'); await until('\u{c124}\u{acc4} is ready'); const named = await call('join', { app: 'codex' }); await until('codex-2 wants to join'); type('/add codex-2 \u{c124}\u{acc4}'); await until('codex-2 is now in \u{c124}\u{acc4}'); assert.equal((await call('join', { ticket: named.ticket })).name, 'codex-2'); type('/close \u{c124}\u{acc4}'); await until('closed');
  assert.deepEqual(await call('list_members', { me: d }), { you: 'codex-k', room: 'kernel', members: ['codex-k'] });
  type('/room kernel'); await until('kernel: codex-k ----'); type('/auto'); await until('kernel: messages are now'); type('kernel only'); await until('you  kernel only');
  assert.equal((await call('wait_message', { me: d, after: 0 })).messages.at(-1).text, 'kernel only'); assert.equal(await soon(call('wait_message', { me: e, after: 0 })), 'none');
  assert.ok((await call('send_message', { me: d, text: 'x', to: ['codex-d'] })).error); type('@codex-d psst'); await until('you -> codex-d  psst'); assert.equal((await call('wait_message', { me: e, after: 0 })).messages[0].text, 'psst');
  await call('share_files', { me: d, files: [{ path: 'k.rs', content: 'k' }] }); assert.equal((await call('list_files', { me: e })).files.length, 0);
  type('/add codex-d'); await until('codex-d is now in kernel'); assert.deepEqual((await call('list_members', { me: e })).members, ['codex-d', 'codex-k']); assert.equal((await call('list_files', { me: e })).files.length, 1);
  type('/close desktop'); await until('desktop closed'); mark = out.length; await call('send_message', { me: b, text: 'said elsewhere' }); await zz(200); assert.ok(!out.slice(mark).includes('said elsewhere')); type('/lobby'); await until('\nlobby'); await call('send_message', { me: b, text: 'seen in the lobby' }); await until('seen in the lobby'); type('/room main'); await until('said elsewhere'); await until('seen in the lobby'); type('/room kernel'); await until('\nkernel'); ok('rooms: own members, messages and files; /new, /add, y ROOM, /close; a room shows only its own talk');

  // A new name: nothing is lost, the old name still works
  await call('send_message', { me: d, text: 'before the new name', to: ['codex-d'] }); type('/rename codex-d reviewer'); await until('codex-d is now called reviewer'); let nn = await call('wait_message', { me: e, after: 0 }); assert.ok(nn.messages.some(m => m.text === 'before the new name')); assert.ok(nn.messages.every(m => m.from !== 'codex-d'));
  assert.equal((await call('list_members', { me: e })).you, 'reviewer'); type('@reviewer hi'); await until('you -> reviewer  hi'); assert.equal((await call('send_message', { me: d, text: 'to the old name', to: ['codex-d'] })).status, 'sent'); await until('codex-k -> reviewer  to the old name');
  type('/rename codex-k reviewer'); await until('is taken'); type('/rename nobody x1'); await until('No session with that name'); type('/rename reviewer codex-d'); await until('is now called codex-d'); ok('/rename keeps the session connected');

  // Restart: everyone stays connected
  type('/save on'); await until('are saved in'); type('/limit 7'); await until('7 messages'); await call('send_message', { me: d, text: 'keep this' }); await until('keep this');
  await two(['wait']); await two(['wait']); const waiting = two(['listen']); await zz(600);
  assert.equal((await soon(new Promise(done => { p.on('exit', done); p.kill(); }))), 0); start(); await until('.ts.net/mcp'); await until('\nlobby'); type('/rooms'); await until('main: '); await until('kernel: codex-d (asleep), codex-k (asleep)  (limit 7, saved)');
  assert.deepEqual((await call('list_members', { me: d })).members, ['codex-d', 'codex-k']); assert.equal((await call('wait_message', { me: e, after: 0 })).messages.at(-1).text, 'keep this'); assert.equal((await call('send_message', { me: d, text: 'x' })).remaining, 5);
  type('@cloud-two after restart'); await until('you -> cloud-two  after restart'); assert.ok((await waiting).includes('after restart')); ok('after a restart: rooms, sessions, settings and saved messages are back, no y needed');
  const disk = () => readFileSync(path.join(dir, 'data', 'state.json'), 'utf8'); for (const s of [a, b, c, d, e]) assert.ok(!disk().includes(s)); assert.equal(statSync(path.join(dir, 'data', 'state.json')).mode & 0o077, 0);
  assert.deepEqual(readdirSync(path.join(dir, 'data')).sort(), ['chat-kernel.jsonl', 'state.json']); type('/room kernel'); await until('keep this'); type('/save off'); await until('saved copy is deleted'); assert.ok(!existsSync(path.join(dir, 'data', 'chat-kernel.jsonl'))); ok('only /save on writes messages; no session secrets on disk');

  // A session that lost its secret comes back only with y
  const back = await call('join', { name: 'codex-k', app: 'codex' }); await until('COME BACK'); assert.ok((await call('list_members', { me: d })).members); type('y'); assert.equal((await call('join', { ticket: back.ticket })).room, 'kernel'); assert.ok((await call('list_members', { me: d })).error); ok('coming back without the secret needs y');

  // Automatic waking of Claude Code: the hook exits with 2 when a message arrives
  const box = path.join(dir, 'two'), hook = session => new Promise(done => { const x = spawn('node', ['client.mjs', 'hook'], { cwd: box }); let o = ''; x.stderr.on('data', q => o += q); x.on('close', code => done({ code, text: o })); x.stdin.end(JSON.stringify({ session_id: session })); });
  mkdirSync(box + '/.claude'); writeFileSync(box + '/.claude/settings.local.json', JSON.stringify({ model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } }));
  process.env.CLAUDE_CODE_SESSION_ID = 's1'; await two(['auto']); await two(['auto']); let set = JSON.parse(readFileSync(box + '/.claude/settings.local.json')); assert.equal(set.hooks.Stop.length, 2); assert.equal(set.hooks.Stop[1].hooks[0].asyncRewake, true); assert.equal(set.model, 'x');
  assert.deepEqual(await hook('other session'), { code: 0, text: '' });
  const older = hook('s1'); await zz(600); const newer = hook('s1'); await zz(600); type('@cloud-two what do you think?'); const [w1, w2] = await Promise.all([older, newer]);
  assert.deepEqual(w1, { code: 0, text: '' }); assert.equal(w2.code, 2); assert.ok(w2.text.includes('[user -> cloud-two] what do you think?')); assert.ok(!w2.text.includes('after restart'));
  const calm = hook('s1'); await zz(400); type('/room main'); await until('\nmain'); type('/pause'); await until('is paused'); assert.equal(await soon(calm), 'none'); type('/resume'); await until('can go on'); assert.equal((await calm).code, 2);
  await two(['auto', 'off']); set = JSON.parse(readFileSync(box + '/.claude/settings.local.json')); assert.deepEqual(set, { model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] } }); ok('auto: wakes the right session once, keeps other settings, a pause wakes nobody');

  // Codex: the hook is not a background one, and Codex reads it from its own file
  delete process.env.CLAUDE_CODE_SESSION_ID; delete process.env.CLAUDECODE; const codex = cloud('codex-box'), cbox = path.join(dir, 'codex-box');
  const cc = (await codex(['join', base, 'codex-c', 'codex'])).match(/\d{4}/)[0]; await until(`Code: ${cc}`); type('y'); await codex(['wait-join']); const told = await codex(['auto']); assert.ok(told.includes('/hooks')); assert.ok(!existsSync(cbox + '/.claude'));
  const { command, asyncRewake, timeout } = JSON.parse(readFileSync(cbox + '/.codex/hooks.json')).hooks.Stop[0].hooks[0]; assert.equal(asyncRewake, undefined); assert.equal(timeout, 86400);
  await codex(['wait']); const held = new Promise(done => { const x = spawn(command, { cwd: cbox, shell: true }); let o = '', so = ''; x.stdout.on('data', q => so += q); x.stderr.on('data', q => o += q); x.on('close', code => done({ code, o, so })); x.stdin.end(JSON.stringify({ session_id: 'c1', hook_event_name: 'Stop', stop_hook_active: true })); });
  assert.equal(await soon(held), 'none'); type('@codex-c your turn'); const h = await held; assert.equal(h.code, 2); assert.equal(h.so, ''); assert.ok(h.o.includes('your turn')); const more = codex(['wait', '1']); await zz(300); type('@codex-c minutes'); assert.ok((await more).includes('minutes')); ok('auto in Codex: holds the session and goes on with the message; wait takes minutes');

  type('/lock'); await until('refused'); assert.ok((await call('join', { name: 'late' })).error); type('/end'); await until('deleted'); assert.equal((await call('list_files', { me: b })).files.length, 0); ok('/lock and /end');
  const log = readFileSync(dir + '/log.txt', 'utf8'); assert.ok(log.includes('tools/call send_message')); for (const s of [a, b, c, 'vanishing', 'fn main']) assert.ok(!log.includes(s) ); assert.ok(!out.includes(a)); ok('no tokens, messages or files in the log');
  p.kill(); await zz(300); writeFileSync(path.join(dir, 'data', 'state.json'), '{broken'); start(); await until('state was damaged'); await until('.ts.net/mcp'); assert.equal(readFileSync(path.join(dir, 'data', 'state.bad.json'), 'utf8'), '{broken'); ok('a damaged state file is kept and does not stop the relay');
  console.log('all passed');
} finally { p.kill(); }
