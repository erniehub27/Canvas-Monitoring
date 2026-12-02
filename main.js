// USLS Secure Exam Browser - locks the student into the exam page and reports attempts to leave.
const { app, BrowserWindow, ipcMain, screen, Menu } = require('electron');
const path = require('path'), os = require('os'), fs = require('fs'), crypto = require('crypto');
const { execFile } = require('child_process');

const TEST = process.env.USLS_TEST === '1';          // test mode: allows windowed run on a build server
const VERSION = require('./package.json').version;
const S = {                                          // session state
  hub: null, code: '', name: '', studentId: '', machine: '', token: '', cfg: null,
  count: 0, locked: false, finished: false, allowQuit: false, quietUntil: 0, lastByType: {}, seenApps: new Set(),
  phase: 'login', loginHosts: new Set(), loginTimer: null,   // 'login' = student is signing in (nothing counted); 'exam' = locked in
};
let startWin = null, examWin = null, lockWin = null, hbTimer = null, procTimer = null;

if (!app.requestSingleInstanceLock()) app.exit(0);
// Identity providers (Google, Microsoft) refuse sign-in from browsers that announce themselves as 'Electron'.
app.userAgentFallback = app.userAgentFallback.replace(/\s*Electron\/\S+/i, '').replace(/\s*usls-secure-exam-browser\/\S+/i, '');

// ---------------------------------------------------------------- hub communication
function machineId() {
  const f = path.join(app.getPath('userData'), 'machine-id');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) {}
  const id = crypto.randomBytes(6).toString('hex'); try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, id); } catch (e) {}
  return id;
}
async function hubPost(route, data, timeout = 6000) {
  const r = await fetch(`http://${S.hub}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ code: S.code, machine: S.machine, token: S.token }, data)), signal: AbortSignal.timeout(timeout) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
  return j;
}
const logFile = () => path.join(app.getPath('userData'), 'exam-log.jsonl');
const queue = [];
async function flush() {
  while (queue.length) {
    try { const r = await hubPost('/v1/event', queue[0]); queue.shift(); applyHubReply(r); } catch (e) { return; }
  }
}
function report(type, detail = '', countable = false) {
  if (S.finished && type !== 'exited') return;
  const t = Date.now();
  if (countable && S.phase === 'login') { countable = false; detail = '[while signing in, not counted] ' + detail; }
  if (countable) {                                    // same kind of event within 3 s counts once
    if (t < S.quietUntil) return;
    if (S.lastByType[type] && t - S.lastByType[type] < 3000) return;
    S.lastByType[type] = t;
    if (!S.locked) S.count++;
  }
  const ev = { type, detail, count: S.count, ts: t };
  try { fs.appendFileSync(logFile(), JSON.stringify(Object.assign({ student: S.name, id: S.studentId, exam: S.code }, ev)) + '\n'); } catch (e) {}
  queue.push(ev); flush();
  if (countable && !S.locked) {
    if (S.count >= S.cfg.max) lock(); else warn(detail);
  }
}
function applyHubReply(r) {
  if (!r) return;
  if (r.unlock && S.locked) unlock('teacher');
  if (r.end && !S.finished) finish('The teacher closed this exam.');
}

// ---------------------------------------------------------------- warnings, lock, finish
const BANNER = msg => `(function(){var d=document.getElementById('__usls_warn');if(!d){d=document.createElement('div');d.id='__usls_warn';d.style.cssText='position:fixed;z-index:2147483647;top:0;left:0;right:0;padding:14px 20px;background:#b00020;color:#fff;font:600 16px Arial;text-align:center;box-shadow:0 3px 12px #0006';(document.body||document.documentElement).appendChild(d)}d.textContent=${JSON.stringify(msg)};d.style.display='block';clearTimeout(window.__uslsT);window.__uslsT=setTimeout(function(){d.style.display='none'},7000)})()`;
function warn(detail) {
  if (!examWin || examWin.isDestroyed()) return;
  const left = S.cfg.max - S.count;
  examWin.webContents.executeJavaScript(BANNER(`Warning ${S.count} of ${S.cfg.max}: ${detail}. ${left} more and your exam will be locked.`)).catch(() => {});
}
function overlay(mode) {
  if (lockWin && !lockWin.isDestroyed()) lockWin.destroy();
  lockWin = new BrowserWindow({ parent: examWin, modal: !TEST, fullscreen: !TEST, kiosk: !TEST, width: 900, height: 600, frame: false, alwaysOnTop: !TEST, show: false, backgroundColor: '#14301f',
    webPreferences: { preload: path.join(__dirname, 'ui', 'preload.js'), contextIsolation: true, sandbox: true, devTools: false } });
  lockWin.removeMenu();
  lockWin.on('close', e => { if (!S.allowQuit) e.preventDefault(); });
  lockWin.loadFile(path.join(__dirname, 'ui', mode + '.html'), { query: { name: S.name, strikes: String(S.count), max: String(S.cfg.max), id: S.machine.slice(0, 6).toUpperCase() } });
  lockWin.once('ready-to-show', () => { lockWin.show(); lockWin.focus(); });
}
function lock() {
  S.locked = true; S.quietUntil = Date.now() + 1e12;
  report('locked', `reached ${S.count} violations`);
  overlay('lock');
}
function unlock(by) {
  S.locked = false; S.count = 0; S.quietUntil = Date.now() + 2500;
  if (lockWin && !lockWin.isDestroyed()) { lockWin.destroy(); lockWin = null; }
  report('unlocked', `by ${by}`);
  if (examWin && !examWin.isDestroyed()) { examWin.focus(); examWin.webContents.focus(); }
}
function finish(msg) {
  if (S.finished) return;
  report('submitted', msg || 'quiz submitted');
  S.finished = true; S.allowQuit = true; clearInterval(procTimer);
  if (lockWin && !lockWin.isDestroyed()) lockWin.destroy();
  overlay('done');
}

// ---------------------------------------------------------------- exam window
const BLOCK_JS = `(function(){function b(e){if(!window.__uslsBlock)return;e.preventDefault();e.stopPropagation();return false}
['contextmenu','dragstart','drop','copy','cut','paste','beforeprint'].forEach(function(t){window.addEventListener(t,b,true)});
document.addEventListener('selectstart',function(e){var t=e.target;if(t&&t.closest&&t.closest('input,textarea,[contenteditable],body.mce-content-body')||/INPUT|TEXTAREA/.test((t&&t.tagName)||''))return;},true)})()`;
const HOSTBLOCK_JS = `(function(){if(window.__uslsHB)return;window.__uslsHB=1;var st=document.createElement('style');st.textContent='img,a{-webkit-user-drag:none}';document.documentElement.appendChild(st)})()`;
function injectAll(wc) {
  if (!S.cfg.blockClipboard) return;
  try { for (const f of wc.mainFrame.framesInSubtree) f.executeJavaScript(BLOCK_JS + ';' + HOSTBLOCK_JS + ';window.__uslsBlock=' + (S.phase === 'exam') + ';').catch(() => {}); } catch (e) {}
}
const hostMatch = (h, list) => list.some(a => h === a || h.endsWith('.' + a));
const hostAllowed = u => { try { const U = new URL(u); if (!/^https?:$/.test(U.protocol)) return false;
  const h = U.hostname.toLowerCase();
  if (hostMatch(h, S.cfg.allowedHosts)) return true;
  return S.phase === 'login' && !S.cfg.strictSignin;               // while signing in, any web page (school single sign-on) is allowed
} catch (e) { return false; } };
const canvasHost = () => { try { return new URL(S.cfg.url).hostname.toLowerCase(); } catch (e) { return ''; } };
const quietPath = u => { try { return /^\/(login|saml|auth|oauth|sso|cas|sessions)(\/|$)/i.test(new URL(u).pathname); } catch (e) { return true; } };
function noteLoginHost(url) {
  try { const h = new URL(url).hostname.toLowerCase(); if (S.phase === 'login' && !S.loginHosts.has(h)) { S.loginHosts.add(h); report('signin_page', h); } } catch (e) {}
}
function endLogin(reason) {
  if (S.phase === 'exam') return;
  S.phase = 'exam'; clearTimeout(S.loginTimer); S.quietUntil = Date.now() + 2500;
  report('signin_done', reason);
  injectAll(examWin.webContents);
  const cur = examWin.webContents.getURL();
  // land the student on the quiz itself (not the Canvas dashboard or another page)
  const q = /\/courses\/\d+\/quizzes\/\d+/.exec(S.cfg.url);
  if (!hostAllowed(cur) || (q && !cur.includes(q[0]))) examWin.loadURL(S.cfg.url);
}
function checkLoginDone(url) {
  if (S.phase !== 'login') return;
  try { const U = new URL(url); if (U.hostname.toLowerCase() === canvasHost() && !quietPath(url)) endLogin('signed in to Canvas'); } catch (e) {}
}

function startExam() {
  const cfg = S.cfg;
  examWin = new BrowserWindow({ fullscreen: !TEST, kiosk: !TEST, alwaysOnTop: !TEST, frame: TEST, width: 1200, height: 800, backgroundColor: '#ffffff', title: 'USLS Secure Exam Browser',
    webPreferences: { devTools: false, contextIsolation: true, sandbox: true, spellcheck: false, partition: 'usls-exam-' + crypto.randomBytes(4).toString('hex') } });   // in-memory: no sign-in is kept on a shared computer
  const wc = examWin.webContents;
  if (!TEST) { examWin.setAlwaysOnTop(true, 'screen-saver'); examWin.setContentProtection(true); examWin.setVisibleOnAllWorkspaces(true); }
  examWin.setMenuBarVisibility(false);
  S.quietUntil = Date.now() + 3000;

  examWin.on('close', e => { if (!S.allowQuit) { e.preventDefault(); report('close_attempt', 'tried to close the exam window', true); } });
  examWin.on('blur', () => { if (S.finished || S.locked) return; { const f = BrowserWindow.getFocusedWindow(); if (f && f !== examWin) return; } report('window_blur', 'You left the exam window', true); setTimeout(() => { if (!S.finished && examWin && !examWin.isDestroyed()) { examWin.show(); examWin.focus(); } }, 150); });
  examWin.on('minimize', () => { report('minimize', 'You minimised the exam window', true); examWin.restore(); });
  examWin.on('leave-full-screen', () => { if (!TEST && !S.finished) { report('leave_fullscreen', 'You left full-screen mode', true); examWin.setFullScreen(true); } });
  screen.on('display-added', () => report('display_change', 'A second screen was connected', true));
  screen.on('display-removed', () => report('display_change', 'Screens changed', true));

  wc.setWindowOpenHandler(({ url }) => {
    if (hostAllowed(url)) { setImmediate(() => { if (!examWin.isDestroyed()) examWin.loadURL(url); }); return { action: 'deny' }; }   // sign-in pop-ups open in this same window
    report('new_window', 'Blocked a new window: ' + String(url).slice(0, 80), true); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (hostAllowed(url)) noteLoginHost(url); else { e.preventDefault(); report('blocked_navigation', 'Blocked: ' + String(url).slice(0, 80), true); } });
  wc.on('will-redirect', (e, url) => { if (hostAllowed(url)) noteLoginHost(url); else { e.preventDefault(); report('blocked_navigation', 'Blocked redirect: ' + String(url).slice(0, 80), true); } });
  wc.on('context-menu', e => e.preventDefault());
  wc.on('did-finish-load', () => injectAll(wc));
  wc.on('did-frame-finish-load', () => injectAll(wc));
  wc.on('did-navigate', (e, url) => { checkLoginDone(url); if (/\/courses\/\d+\/quizzes\/\d+\/(submissions|history)/.test(url) && !/\/take/.test(url)) finish('quiz submitted'); });
  wc.on('did-navigate-in-page', (e, url) => { checkLoginDone(url); if (/\/quizzes\/\d+\/(submissions|history)/.test(url)) finish('quiz submitted'); });
  wc.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    const k = (i.key || '').toLowerCase(), mod = i.control || i.meta;
    const bad = k === 'f12' || k === 'printscreen' || (mod && i.shift && ['i', 'j', 'c', 's'].includes(k)) ||
      (mod && ['p', 's', 'u', 'o', 'n', 't', 'w', 'q', 'l', 'd', 'g', 'e'].includes(k)) || (i.alt && ['f4', 'arrowleft', 'arrowright', 'tab', 'd'].includes(k)) || k === 'f11' || k === 'f5' && 0;
    const clip = S.cfg.blockClipboard && S.phase === 'exam' && (mod && ['c', 'v', 'x'].includes(k) || (i.shift && k === 'insert') || (i.control && k === 'insert') || (i.shift && k === 'delete'));
    const sys = k === 'meta' || k === 'os';
    if (bad || clip) { e.preventDefault(); report('blocked_key', `Blocked shortcut ${i.control ? 'Ctrl+' : ''}${i.meta ? 'Cmd+' : ''}${i.alt ? 'Alt+' : ''}${i.shift ? 'Shift+' : ''}${i.key}`, true); }
    else if (sys) report('system_key', 'Windows/Command key pressed', false);
  });
  wc.session.on('will-download', e => { e.preventDefault(); report('blocked_download', 'Download blocked', true); });
  wc.session.setPermissionRequestHandler((w, p, cb) => cb(false));
  noteLoginHost(cfg.url);
  S.loginTimer = setTimeout(() => endLogin('sign-in time limit reached'), Math.max(1, +cfg.signinMinutes || 10) * 60000);
  examWin.loadURL(cfg.url);
  if (cfg.skipSignin) endLogin('teacher skipped sign-in');
}

// ---------------------------------------------------------------- checks
function listProcesses() {
  return new Promise(res => {
    const done = (err, out) => res(err ? [] : String(out).split(/\r?\n/).map(l => l.trim()).filter(Boolean));
    if (process.platform === 'win32') execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 1 << 24 }, (e, o) => done(e, String(o).split(/\r?\n/).map(l => (l.split('","')[0] || '').replace(/"/g, ''))));
    else execFile('ps', ['-A', '-o', 'comm='], { maxBuffer: 1 << 24 }, done);
  });
}
async function badApps() {
  const names = new Set((S.cfg.blockedProcesses || []).map(s => s.toLowerCase()));
  if (!names.size) return [];
  const found = new Set();
  for (const p of await listProcesses()) {
    const base = path.basename(p.replace(/\\/g, '/')).toLowerCase().replace(/\.exe$/, '').replace(/\.app$/, '');
    if (names.has(base)) { found.add(base); continue; }
    // helper processes and long names (e.g. "Discord Helper", "TeamViewer_Desktop"; Linux cuts names at 15 letters)
    for (const n of names) if (n.length >= 6 && base.startsWith(n)) { found.add(n); break; }
  }
  return [...found];
}
function startChecks() {
  procTimer = setInterval(async () => {
    if (S.finished) return;
    const found = await badApps();
    for (const a of found) if (!S.seenApps.has(a)) { S.seenApps.add(a); report('prohibited_app', `Prohibited program is running: ${a}. Close it now.`, true); }
    if (!found.length) S.seenApps.clear();
  }, 15000);
  hbTimer = setInterval(() => { if (!S.finished) { const q = { type: 'heartbeat', count: S.count }; hubPost('/v1/event', q).then(applyHubReply).catch(() => {}); } }, 4000);
}

// ---------------------------------------------------------------- start window + IPC
function parseCode(input) {
  const m = String(input || '').trim().match(/^([^\/\s]+)\/(\d{4,8})$/);
  if (!m) return null;
  return { hub: m[1].includes(':') ? m[1] : m[1] + ':8766', code: m[2] };
}
ipcMain.handle('join', async (e, f) => {
  const c = parseCode(f.code);
  if (!c) return { error: 'Enter the exam code exactly as your teacher gave it, for example 192.168.1.20/482913' };
  if (!f.name || f.name.trim().length < 3) return { error: 'Enter your full name.' };
  if (!f.agree) return { error: 'Tick the box to accept the exam rules.' };
  if (!TEST && screen.getAllDisplays().length > 1) return { error: 'More than one screen is connected. Disconnect the extra screen and try again.' };
  S.hub = c.hub; S.code = c.code; S.name = f.name.trim(); S.studentId = String(f.studentId || '').trim(); S.machine = machineId();
  let r;
  try { r = await hubPost('/v1/join', { name: S.name, studentId: S.studentId, platform: process.platform, version: VERSION }, 8000); }
  catch (err) { return { error: 'Cannot reach your teacher\'s computer (' + err.message + '). Check the code and that you are on the school network.' }; }
  S.cfg = r; S.token = r.token;
  const bad = await badApps();
  if (bad.length) return { error: 'Close these programs first, then try again: ' + bad.join(', ') };
  startExam(); startChecks();
  report('started', `${S.name} started the exam`);
  setTimeout(() => { if (startWin && !startWin.isDestroyed()) startWin.destroy(); }, 600);
  return { ok: true };
});
ipcMain.handle('pin', async (e, d) => {
  try { const r = await hubPost('/v1/pin', { pin: d.pin, action: d.action }); if (!r.ok) return { ok: false };
    if (d.action === 'unlock') unlock('PIN'); else { S.allowQuit = true; report('exited', 'closed with teacher PIN'); setTimeout(() => app.exit(0), 400); }
    return { ok: true }; } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('exit', () => { S.allowQuit = true; setTimeout(() => app.exit(0), 300); return true; });

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  startWin = new BrowserWindow({ width: 560, height: 700, resizable: false, title: 'USLS Secure Exam Browser', autoHideMenuBar: true, backgroundColor: '#14301f',
    webPreferences: { preload: path.join(__dirname, 'ui', 'preload.js'), contextIsolation: true, sandbox: true, devTools: false } });
  startWin.removeMenu(); startWin.loadFile(path.join(__dirname, 'ui', 'start.html'));
  startWin.on('closed', () => { if (!examWin) app.exit(0); });
});
app.on('window-all-closed', () => { if (S.allowQuit || !examWin) app.quit(); });
app.on('before-quit', e => { if (examWin && !S.allowQuit && !TEST) e.preventDefault(); });
