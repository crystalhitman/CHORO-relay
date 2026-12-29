// Starts the real app with a fake tailscale and uses its window like a person: mouse, keyboard, real sessions.
// Linux only; needs a display, for example: xvfb-run node test/app.test.mjs
// APP=path tests a packed app instead of the source. SHOTS=folder keeps pictures of the window.
import assert from 'node:assert/strict'; import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net'; import { tmpdir } from 'node:os'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core'; import electron from 'electron'; import { Hub, hash } from '../hub.mjs'; import { Store } from '../store.mjs';
const root = fileURLToPath(new URL('..', import.meta.url)), dir = mkdtempSync(path.join(tmpdir(), 'choro-app-')), data = path.join(dir, 'data');
const port = await new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => ok(p)); }); });
const zz = ms => new Promise(r => setTimeout(r, ms)), ok = t => console.log('ok:', t);
const env = { ...process.env, CHORO_DATA: data, CHORO_PORT: String(port), CHORO_SLEEP_NOTE: '600', CHORO_LATE: '4000', FAKE_ARGS: path.join(dir, 'args'), PATH: path.join(root, 'test', 'bin') + ':' + process.env.PATH, LANG: 'en_US.UTF-8' };
delete env.ELECTRON_RUN_AS_NODE;
writeFileSync(env.FAKE_ARGS + '.login', ''); // already signed in, so no browser opens
// A signed-in app, as if the user had allowed it before.
{ const s = new Store(data), hub = new Hub(s); hub.accounts.set('a1', { id: 'a1', name: 'Claude', site: 'claude.ai', access: [{ key: hash('t'.repeat(43)), until: Date.now() + 1e9 }], refresh: null, previous: null }); hub.changed(); s.flush(); }
const base = `http://127.0.0.1:${port}`;
const post = async (at, name, args, headers = {}) => { const r = (await (await fetch(base + at, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()).result; return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
const cli = (name, args) => post('/cli', name, args), mcp = (name, args) => post('/mcp', name, args, { authorization: `Bearer ${'t'.repeat(43)}` });
let app, page; const errors = [];
const start = async (...more) => {
  app = await _electron.launch({ executablePath: process.env.APP ?? electron, args: [...(process.env.APP ? [] : [root]), '--no-sandbox', '--lang=en-US', ...more], env });
  page = await app.firstWindow(); page.setDefaultTimeout(6000); page.on('pageerror', e => errors.push(String(e))); page.on('console', m => m.type() === 'error' && errors.push(m.text()));
  await page.locator('#link span').waitFor();
};
const shot = async name => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); };
const see = (sel, text) => page.locator(sel, text ? { hasText: text } : undefined).first().waitFor();
const seeNot = async (sel, text) => page.locator(sel, text ? { hasText: text } : undefined).first().waitFor({ state: 'detached' });
const click = (sel, text) => page.locator(sel, text ? { hasText: text } : undefined).first().click();
const say = async text => { await page.locator('#text').fill(text); await page.keyboard.press('Enter'); };
try {
  await start();
  await see('#start code', 'https://my-pc.tail1234.ts.net/mcp'); await see('#link', 'Connected'); await shot('1-start'); ok('the app starts, connects and shows its address');
  assert.deepEqual(await page.evaluate(() => [typeof require, typeof process, Object.keys(window.relay).join()]), ['undefined', 'undefined', 'call,on']);
  assert.equal((await page.evaluate(() => relay.call('constructor'))).error, 'Refused.'); assert.ok((await page.evaluate(() => relay.call('set', 'x', 'review', false))).error);
  for (const p of ['/', '/index.html', '/app/index.html', '/state']) { const r = await fetch(base + p); assert.ok(![200].includes(r.status) || !(await r.text()).includes('ui.js'), p); }
  ok('the window has no other powers, and no web address reaches it');

  await click('#add'); await page.locator('#box input').fill('design'); await page.keyboard.press('Enter'); await see('#room h1', 'design'); await see('.empty', 'This room is open');
  await click('#add'); await page.locator('#box input').fill('설계'); await click('#box .main'); await see('#room h1', '설계'); await click('.room button', 'design'); await see('#room h1', 'design');
  const c1 = await mcp('join', { app: 'claude' }); assert.deepEqual([c1.status, c1.room], ['joined', 'design']); await see('.session', 'claude-1'); await see('.news', 'claude-1 joined'); ok('rooms are made by clicking; a signed-in app enters the open room');

  const j = await cli('join', { app: 'codex' }); await see('.ask', 'codex-1 wants to join'); await see('.ask', j.code); await shot('2-join'); await click('.ask .main'); const codex = (await cli('join', { ticket: j.ticket })).me; await seeNot('.ask'); await see('.session', 'codex-1');
  const heard = cli('wait_message', { me: codex, after: 0 }); await say('Should we merge the permission windows?'); await see('.msg.user', 'Should we merge'); assert.equal((await heard).messages[0].text, 'Should we merge the permission windows?'); await see('#thinking', 'codex-1 is thinking'); await see('.news', 'claude-1 did not take your message'); await shot('3-thinking');
  await cli('send_message', { me: codex, text: 'Yes.\n<img src=x onerror=alert(1)> <b>one</b> place to look.' }); await see('.msg p', '<img src=x onerror=alert(1)>'); assert.equal(await page.locator('.msg img').count(), 0); await seeNot('#thinking div'); ok('talk: my words go out, thinking is shown, AI text is only text');

  await page.locator('#text').focus(); await page.locator('#text').fill('line one'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('line two'); assert.equal(await page.locator('#text').inputValue(), 'line one\nline two');
  await page.evaluate(() => document.getElementById('text').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))); assert.equal(await page.locator('#text').inputValue(), 'line one\nline two');
  await click('.room button', '설계'); await see('#room h1', '설계'); assert.equal(await page.locator('#text').inputValue(), ''); await cli('send_message', { me: codex, text: 'while you are away' }); await see('.unread', '1'); await click('.room button', 'design'); await see('.msg', 'while you are away'); assert.equal(await page.locator('.unread').count(), 0); assert.equal(await page.locator('#text').inputValue(), 'line one\nline two'); await page.locator('#text').fill('');
  await page.locator('#text').fill('@codex-1 only you'); await see('#only', 'Only to codex-1'); await page.keyboard.press('Enter'); await see('.msg small', '→ codex-1'); assert.ok(!(await mcp('wait_message', { me: 'claude-1', after: 0 })).messages.some(m => m.text === 'only you'));
  const typed = async t => { await page.locator('#text').fill(''); await page.locator('#text').focus(); await page.keyboard.type(t); }, field = () => page.locator('#text').inputValue(), offered = () => page.locator('#suggest b').allTextContents();
  await typed('@'); assert.deepEqual(await offered(), ['@claude-1', '@codex-1']); await shot('7-mention'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); assert.equal(await field(), '@codex-1 '); await page.keyboard.type('@cl'); await page.keyboard.press('Tab'); assert.equal(await field(), '@codex-1 @claude-1 '); await see('#only', 'codex-1, claude-1'); await page.keyboard.type('both of you'); await page.keyboard.press('Enter'); await see('.msg small', '→ codex-1, claude-1'); await see('.msg p', /^both of you$/);
  await say('@nobody secret'); await see('#toast', 'no session nobody'); assert.equal(await field(), '@nobody secret'); await say('what does @claude-1 think'); await see('.msg p', 'what does @claude-1 think'); assert.equal(await page.locator('.msg', { hasText: 'what does' }).locator('small', { hasText: '→' }).count(), 0);
  await typed('/'); assert.deepEqual(await offered(), ['/move', '/rename', '/kick', '/pause', '/resume', '/limit', '/review', '/auto', '/save', '/clear', '/close']); await shot('8-commands'); await page.keyboard.type('pau'); assert.deepEqual(await offered(), ['/pause']); await page.keyboard.press('Enter'); await see('#flags', 'Paused'); assert.equal(await field(), ''); await say('/resume'); await page.waitForFunction(() => !document.getElementById('flags').textContent.includes('Paused'));
  await say('/limit 7'); await see('#flags', '7 messages each'); await say('/limit'); await page.locator('#box input').fill('50'); await click('#box .main'); await see('#flags', '50 messages each'); await typed('/mo'); await page.keyboard.press('Enter'); assert.equal(await field(), '/move '); assert.deepEqual(await offered(), ['claude-1', 'codex-1']); await page.keyboard.type('cod'); await page.keyboard.press('Enter'); assert.deepEqual(await offered(), ['설계']); await page.keyboard.press('Enter'); assert.equal(await field(), '/move codex-1 설계'); await page.keyboard.press('Enter'); await page.waitForFunction(() => document.querySelectorAll('.room')[1].textContent.includes('codex-1')); for (const c of ['/move codex-1 design', '/rename codex-1 x', '/kick codex-1']) { await page.evaluate(() => { document.getElementById('toast').hidden = true; }); await say(c); await see('#toast', 'no session codex-1'); }
  assert.equal(await page.locator('button.session').count(), 0); await click('.room button', '설계'); await see('#room h1', '설계'); await say('/move codex-1 design'); await page.waitForFunction(() => document.querySelectorAll('.room')[0].textContent.includes('codex-1'));
  await click('.room button', 'design'); await see('#room h1', 'design'); await say('/nonsense'); await see('#toast', 'no command /nonsense'); await typed('/nope x'); await page.keyboard.press('Escape'); await say('/home/user/file.txt is the one'); await see('.msg p', '/home/user/file.txt is the one'); ok('@ picks who gets it, / lists and runs commands');
  ok('writing: Shift+Enter, Korean letters, drafts per room, unread count, one session');

  const q = cli('ask_user', { me: codex, question: 'May I delete the tests folder?' }); await see('.ask', 'May I delete the tests folder?'); await cli('share_files', { me: codex, files: [{ path: '.env', content: 'x' }, { path: 'main.rs', content: 'x' }] }); await see('.ask.risky', '.env'); await shot('4-questions');
  await click('.ask:not(.risky) button', 'Deny'); assert.equal((await q).status, 'denied'); await click('.ask.risky button', 'Deny'); await seeNot('.ask'); assert.equal((await mcp('list_files', { me: 'claude-1' })).files.length, 0);
  assert.equal((await page.evaluate(() => relay.call('answer', 1, true))).error, 'That request is already gone.'); ok('questions: allow and deny hit the right one');

  await say('/review'); await see('#flags', 'Asks before each message'); assert.equal((await cli('send_message', { me: codex, text: 'please check this' })).status, 'waiting_for_user_approval'); await see('.ask', 'please check this'); await click('.ask .main', 'Send'); await see('.msg', 'please check this'); await say('/auto'); await page.waitForFunction(() => !document.getElementById('flags').textContent.includes('Asks'));
  await say('/limit'); await page.locator('#box input').fill('0'); await click('#box .main'); await page.waitForFunction(() => document.getElementById('flags').textContent === ''); await say('/save');
  await say('/pause'); await see('#flags', 'Paused'); assert.ok((await cli('send_message', { me: codex, text: 'x' })).error); await say('/resume'); await page.waitForFunction(() => document.getElementById('flags').textContent === '');
  await say('/rename codex-1'); await page.locator('#box input').fill('reviewer'); await page.keyboard.press('Enter'); await see('.session', 'reviewer'); await say('/move reviewer 설계'); await page.waitForFunction(() => [...document.querySelectorAll('.room')].some(r => r.textContent.startsWith('설계') && r.textContent.includes('reviewer'))); assert.equal((await cli('list_members', { me: codex })).room, '설계'); ok('room settings, pause, rename and move');

  await click('#settings'); await see('.login', 'claude.ai'); await shot('5-settings'); await click('#box .main'); assert.ok(!/[가-힣]/.test((await page.locator('body').innerText()).replaceAll('설계', ''))); await page.locator('#home').click(); await see('#start h1'); assert.deepEqual(await page.locator('#start button').allTextContents(), ['Copy', 'Copy']); await shot('9-start'); await click('.room button', 'design'); await say('한국어로 씁니다'); await see('.msg.user', '한국어로 씁니다'); await shot('6-korean');
  assert.ok(!(await page.locator('body').innerText()).includes('undefined')); ok('settings, first page without a list of rooms, English only');

  // Closing the window keeps the relay running
  const hidden = () => app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isVisible());
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()); for (let i = 0; !(await hidden()); i++) { assert.ok(i < 40); await zz(50); } assert.equal((await mcp('list_members', { me: 'claude-1' })).room, 'design');
  await app.close(); await assert.rejects(fetch(base + '/')); await start(); await see('#start h1', 'Let your AI sessions'); await click('.room button', 'design'); await see('.msg', '한국어로 씁니다'); await see('.session', 'reviewer'); assert.equal((await cli('list_members', { me: codex })).you, 'reviewer'); ok('closing keeps it running; after quitting and starting everything is back');

  await say('/kick claude-1'); await click('#box .bad'); await page.waitForFunction(() => ![...document.querySelectorAll('.session')].some(s => s.textContent.includes('claude-1'))); assert.ok((await mcp('list_members', { me: 'claude-1' })).error); assert.equal((await mcp('join', { app: 'claude' })).status, 'waiting'); await see('.ask', 'claude-1'); await click('.ask button', 'Deny');
  await say('/close'); await click('#box .bad'); await see('#start h1'); ok('removing a session and closing a room');
  assert.deepEqual(errors, []); assert.ok(existsSync(path.join(data, 'log.txt'))); assert.ok(!readFileSync(path.join(data, 'log.txt'), 'utf8').includes(codex));
  console.log('all passed');
} catch (e) { console.log('window errors:', errors); if (page) await page.screenshot({ path: path.join(process.env.SHOTS ?? dir, 'failed.png') }).catch(() => {}); throw e; } finally { await app?.close().catch(() => {}); }
process.exit(0);
