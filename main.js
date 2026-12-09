const { app, BrowserWindow, ipcMain, safeStorage, dialog, Tray, Menu, nativeImage, Notification } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
const { execFile } = require('child_process');
let autoUpdater; try { autoUpdater = require('electron-updater').autoUpdater; } catch {}
const HEADLESS = process.argv.includes('--headless'); // фоновый режим без окна (задача планировщика)

const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const DEF = {
  settings: {
    version: '', autostart: false, timeoutMin: 240, wizardDone: false,
    racPath: 'C:\\Program Files\\1cv8\\8.3.XX.XXXX\\bin\\rac.exe',
    designerPath: 'C:\\Program Files\\1cv8\\8.3.XX.XXXX\\bin\\1cv8.exe',
    ras: 'localhost:1545', clUser: '', clPwd: '',
    destType: 'local', destPath: 'D:\\Backups', netUser: '', netPwd: '',
    warnMin: 5, keep: 7, code: 'BACKUP',
    message: 'Через несколько минут база закроется для резервного копирования. Сохраните работу и завершите сеанс.',
  },
  bases: [],
};
const enc = (s) => (s && safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : s || '');
const dec = (s) => { if (s && s.startsWith('enc:')) { try { return safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')); } catch { return ''; } } return s || ''; };
const PW = { s: ['clPwd', 'netPwd'], b: ['pwd'] };
function readCfg() {
  let c; try { c = JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch { c = {}; }
  c = { settings: { ...DEF.settings, ...(c.settings || {}) }, bases: c.bases || [] };
  PW.s.forEach((k) => (c.settings[k] = dec(c.settings[k])));
  c.bases.forEach((b) => PW.b.forEach((k) => (b[k] = dec(b[k]))));
  return c;
}
function writeCfg(c) {
  const o = JSON.parse(JSON.stringify(c));
  PW.s.forEach((k) => (o.settings[k] = enc(o.settings[k])));
  o.bases.forEach((b) => PW.b.forEach((k) => (b[k] = enc(b[k]))));
  fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
  fs.writeFileSync(cfgFile(), JSON.stringify(o, null, 2));
}

let win, cancelled = false, child = null;
const send = (e) => win && !win.isDestroyed() && win.webContents.send('ev', e);
const log = (text, level = 'info') => send({ type: 'log', text, level });
let curIdx = -1, curState = '';
const step = (idx, state) => { curIdx = idx; curState = state; send({ type: 'step', idx, state }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// вывод консольных утилит Windows бывает в UTF-8 или в кодовой странице DOS (cp866)
function decode(buf, fallback = 'ibm866') {
  if (!buf || !buf.length) return '';
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder(fallback).decode(buf); }
}
function killTree(c) {
  if (!c || !c.pid) return;
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(c.pid), '/t', '/f'], () => {});
  else { try { c.kill('SIGKILL'); } catch {} }
}
function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let timedOut = false, t;
    const c = execFile(cmd, args, { encoding: 'buffer', windowsHide: true, maxBuffer: 1 << 26 }, (err, stdout, stderr) => {
      clearTimeout(t); if (child === c) child = null;
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: decode(stdout) + decode(stderr), timedOut });
    });
    child = c;
    if (timeoutMs) t = setTimeout(() => { timedOut = true; killTree(c); }, timeoutMs);
  });
}
// разбор вывода rac: блоки "ключ : значение", разделённые пустой строкой
function parse(out) {
  return out.split(/\r?\n\s*\r?\n/).map((blk) => {
    const o = {};
    blk.split(/\r?\n/).forEach((l) => { const m = l.match(/^\s*([\w-]+)\s*:\s*(.*)$/); if (m) o[m[1]] = m[2].trim(); });
    return o;
  }).filter((o) => Object.keys(o).length);
}
const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`; };
const safeName = (s) => s.replace(/[\\/:*?"<>|]/g, '_');

const lockFile = () => path.join(app.getPath('userData'), 'locks.json');
const readLocks = () => { try { return JSON.parse(fs.readFileSync(lockFile(), 'utf8')); } catch { return []; } };
const writeLocks = (l) => fs.writeFileSync(lockFile(), JSON.stringify(l));
const addLock = (l) => writeLocks([...readLocks().filter((x) => x.id !== l.id), l]);
const removeLock = (id) => writeLocks(readLocks().filter((x) => x.id !== id));
const sleepC = async (ms) => { for (let t = 0; t < ms && !cancelled; t += 1000) await sleep(1000); };
const notify = (body) => { try { new Notification({ title: '1C Backup', body }).show(); } catch {} };
const clAuthOf = (S) => (S.clUser ? [`--cluster-user=${S.clUser}`, `--cluster-pwd=${S.clPwd}`] : []);

async function backup(base, S) {
  const isServer = base.type === 'server';
  const res = { ok: false, file: '', size: 0, error: '' };
  const rac = (...a) => run(S.racPath, [S.ras, ...a]);
  const clAuth = S.clUser ? [`--cluster-user=${S.clUser}`, `--cluster-pwd=${S.clPwd}`] : [];
  let clusterId = '', ibId = '', locked = false, tmpFile = '';
  const ibAuth = base.user ? [`--infobase-user=${base.user}`, `--infobase-pwd=${base.pwd}`] : [];
  const setLock = (on) => rac('infobase', 'update', `--cluster=${clusterId}`, ...clAuth, `--infobase=${ibId}`, ...ibAuth,
    `--sessions-deny=${on ? 'on' : 'off'}`, `--scheduled-jobs-deny=${on ? 'on' : 'off'}`,
    ...(on ? [`--denied-message=${S.message}`, `--permission-code=${S.code}`] : [`--denied-message=`, `--permission-code=`]));
  try {
    // 0. Подготовка
    step(0, 'run');
    if (!fs.existsSync(S.designerPath)) throw new Error('Не найден 1cv8.exe: ' + S.designerPath);
    const destDir = path.join(S.destPath, safeName(base.name));
    if (S.destType === 'net' && S.netUser) {
      const m = S.destPath.match(/^\\\\[^\\]+\\[^\\]+/);
      if (m) { const r = await run('net', ['use', m[0], `/user:${S.netUser}`, S.netPwd]); if (r.code) log('net use: ' + r.out.trim(), 'warn'); }
    }
    fs.mkdirSync(destDir, { recursive: true });
    fs.accessSync(destDir, fs.constants.W_OK);
    if (isServer) {
      if (!fs.existsSync(S.racPath)) throw new Error('Не найден rac.exe: ' + S.racPath);
      let r = await rac('cluster', 'list');
      if (r.code) throw new Error('RAS недоступен: ' + r.out.trim());
      clusterId = (parse(r.out)[0] || {}).cluster;
      if (!clusterId) throw new Error('Кластер не найден');
      r = await rac('infobase', 'summary', 'list', `--cluster=${clusterId}`, ...clAuth);
      if (r.code) throw new Error('Не удалось получить список баз: ' + r.out.trim());
      const ib = parse(r.out).find((x) => (x.name || '').toLowerCase() === base.ib.toLowerCase());
      if (!ib) throw new Error('База «' + base.ib + '» не найдена в кластере');
      ibId = ib['infobase'];
      log(`Кластер ${clusterId.slice(0, 8)}…, база найдена`);
    }
    step(0, 'ok');

    if (isServer) {
      // 1. Блокировка новых сеансов
      step(1, 'run');
      const r = await setLock(true);
      if (r.code) throw new Error('Не удалось закрыть вход: ' + r.out.trim());
      locked = true; addLock({ id: base.id, name: base.name, cluster: clusterId, ib: ibId }); // запоминаем на диске: если программа упадёт, блокировку снимет следующий запуск
      log('Вход в базу закрыт, регламентные задания остановлены');
      step(1, 'ok');
      // 2. Ожидание
      step(2, 'run');
      for (let m = S.warnMin; m > 0 && !cancelled; m--) { log(`Пользователи предупреждены. До отключения: ${m} мин`); await sleepC(60000); }
      if (cancelled) throw new Error('Отменено');
      step(2, 'ok');
      // 3. Отключение сеансов
      step(3, 'run');
      for (let i = 0; i < 3; i++) {
        const sl = await rac('session', 'list', `--cluster=${clusterId}`, ...clAuth, `--infobase=${ibId}`);
        const ss = parse(sl.out).filter((s) => s.session);
        if (!ss.length) break;
        log(`Отключаю сеансов: ${ss.length}`);
        for (const s of ss) await rac('session', 'terminate', `--cluster=${clusterId}`, ...clAuth, `--session=${s.session}`, '--error-message=Сеанс завершён для резервного копирования');
        await sleep(5000);
      }
      const cl = await rac('connection', 'list', `--cluster=${clusterId}`, ...clAuth, `--infobase=${ibId}`);
      for (const c of parse(cl.out).filter((x) => x.connection && /1CV8|Designer|WebClient|SrvrConsole/i.test(x.application || ''))) {
        await rac('connection', 'disconnect', `--cluster=${clusterId}`, ...clAuth, `--process=${c.process}`, `--connection=${c.connection}`, ...ibAuth);
        log('Разорвано соединение: ' + c.application);
      }
      step(3, 'ok');
    } else { step(1, 'skip'); step(2, 'skip'); step(3, 'skip'); }

    if (cancelled) throw new Error('Отменено пользователем');
    // 4. Выгрузка .dt
    step(4, 'run');
    const n0 = new Date(), p2 = (n) => String(n).padStart(2, '0');
    const dstr = `${p2(n0.getDate())}-${p2(n0.getMonth() + 1)}-${n0.getFullYear()}`; // день-месяц-год
    let fname = `${safeName(base.name)}_${dstr}.dt`;
    if (fs.existsSync(path.join(destDir, fname))) fname = `${safeName(base.name)}_${dstr}_${p2(n0.getHours())}${p2(n0.getMinutes())}.dt`;
    tmpFile = path.join(os.tmpdir(), fname);
    const logFile = path.join(os.tmpdir(), 'onec-dump.log');
    try { fs.unlinkSync(logFile); } catch {}
    const conn = isServer ? ['/S', `${base.server}\\${base.ib}`] : ['/F', base.path];
    const dargs = ['DESIGNER', ...conn, ...(base.user ? ['/N', base.user, '/P', base.pwd] : []),
      ...(isServer ? ['/UC', S.code] : []), '/DumpIB', tmpFile, '/DisableStartupDialogs', '/Out', logFile];
    log('Выгрузка .dt, это может занять время…');
    const d = await run(S.designerPath, dargs, (S.timeoutMin || 0) * 60000);
    let dlog = ''; try { dlog = decode(fs.readFileSync(logFile), 'windows-1251').trim(); } catch {}
    if (cancelled) throw new Error('Отменено пользователем, выгрузка остановлена');
    if (d.timedOut) throw new Error(`Превышен лимит времени выгрузки (${S.timeoutMin} мин), процесс остановлен`);
    if (d.code || !fs.existsSync(tmpFile)) throw new Error('Выгрузка не удалась. ' + (dlog || d.out.trim()));
    log(`Выгрузка готова: ${(fs.statSync(tmpFile).size / 1048576).toFixed(1)} МБ`);
    step(4, 'ok');

    // 5. Копирование
    step(5, 'run');
    const target = path.join(destDir, fname);
    fs.copyFileSync(tmpFile, target);
    res.file = target; res.size = fs.statSync(target).size;
    fs.unlinkSync(tmpFile); tmpFile = '';
    log('Сохранено: ' + target);
    step(5, 'ok');

    // 6. Очистка старых копий
    step(6, 'run');
    const olds = fs.readdirSync(destDir).filter((f) => f.endsWith('.dt')).map((f) => ({ f, t: fs.statSync(path.join(destDir, f)).mtimeMs })).sort((a, b) => b.t - a.t).slice(S.keep > 0 ? S.keep : 1e9); // keep = 0: хранить все копии
    olds.forEach((o) => { fs.unlinkSync(path.join(destDir, o.f)); log('Удалена старая копия: ' + o.f); });
    step(6, 'ok');
    res.ok = true; return res;
  } catch (e) {
    log(e.message, 'err'); res.error = e.message;
    if (curState === 'run') step(curIdx, 'err');
    return res;
  } finally {
    if (tmpFile) try { fs.unlinkSync(tmpFile); } catch {}
    if (locked) { // блокировку снимаем всегда
      step(7, 'run');
      let r, tries = 0; // если сервер БД временно недоступен, пробуем снять блокировку повторно
      for (;;) {
        r = await setLock(false);
        if (!r.code || ++tries >= 10) break;
        log(`Снять блокировку не удалось (${tries}/10), повтор через 30 сек…`, 'warn'); await sleep(30000);
      }
      if (r.code) log('НЕ УДАЛОСЬ снять блокировку базы! Снимите её вручную в консоли кластера. ' + r.out.trim(), 'err');
      else { log('Блокировка снята, база открыта'); removeLock(base.id); }
      step(7, r.code ? 'err' : 'ok');
    } else step(7, 'skip');
  }
}

ipcMain.handle('versions', () => {
  const roots = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)'], process.env['ProgramW6432']].filter(Boolean).map((r) => path.join(r, '1cv8'));
  const seen = new Set(), res = [];
  for (const root of roots) {
    let dirs = []; try { dirs = fs.readdirSync(root); } catch { continue; }
    for (const v of dirs) {
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(v) || seen.has(v)) continue;
      const bin = path.join(root, v, 'bin'), designer = path.join(bin, '1cv8.exe');
      if (!fs.existsSync(designer)) continue;
      const rac = path.join(bin, 'rac.exe');
      seen.add(v); res.push({ v, designer, rac: fs.existsSync(rac) ? rac : '' });
    }
  }
  const key = (v) => v.split('.').map((n) => n.padStart(6, '0')).join('');
  return res.sort((a, b) => key(b.v).localeCompare(key(a.v)));
});
ipcMain.handle('load', () => readCfg());
ipcMain.handle('save', (_, c) => { writeCfg(c); app.setLoginItemSettings({ openAtLogin: !!c.settings.autostart, args: ['--hidden'] }); return true; });
ipcMain.handle('cancel', () => { cancelled = true; queue.length = 0; killTree(child); log('Отмена: останавливаю процессы и снимаю блокировку…', 'warn'); });
ipcMain.handle('pick', async (_, kind) => {
  const r = await dialog.showOpenDialog(win, kind === 'dir' ? { properties: ['openDirectory'] } : { properties: ['openFile'], filters: [{ name: 'exe', extensions: ['exe'] }] });
  return r.canceled ? null : r.filePaths[0];
});
const histFile = () => path.join(app.getPath('userData'), 'history.json');
const readHist = () => { try { return JSON.parse(fs.readFileSync(histFile(), 'utf8')); } catch { return []; } };
const addHist = (r) => fs.writeFileSync(histFile(), JSON.stringify([r, ...readHist()].slice(0, 300)));
ipcMain.handle('history', () => readHist());

const hbFile = () => path.join(app.getPath('userData'), 'service.hb');
const serviceActive = () => { try { return Date.now() - Number(fs.readFileSync(hbFile(), 'utf8')) < 45000; } catch { return false; } };
async function recoverLocks() {
  if (busy) return;
  const L = readLocks(); if (!L.length) return;
  const c = readCfg();
  for (const l of L) {
    if (busy) return;
    const base = c.bases.find((b) => b.id === l.id) || {};
    const ia = base.user ? [`--infobase-user=${base.user}`, `--infobase-pwd=${base.pwd}`] : [];
    const r = await run(c.settings.racPath, [c.settings.ras, 'infobase', 'update', `--cluster=${l.cluster}`, ...clAuthOf(c.settings), `--infobase=${l.ib}`, ...ia,
      '--sessions-deny=off', '--scheduled-jobs-deny=off', '--denied-message=', '--permission-code=']);
    if (!r.code) {
      removeLock(l.id);
      addHist({ ts: Date.now(), base: l.name, src: 'recovery', ok: true, file: 'Забытая блокировка базы снята автоматически', size: 0, sec: 0, error: '' });
      notify(`${l.name}: забытая блокировка снята, база открыта`); send({ type: 'history' });
    }
  }
}
let lastRec = 0;

const queue = []; let busy = false;
async function pump() {
  if (busy) return; busy = true;
  let n = 0, total = queue.length;
  while (queue.length) {
    const { id, src } = queue.shift(), c = readCfg(), base = c.bases.find((b) => b.id === id);
    if (!base) continue;
    cancelled = false; n++; total = Math.max(total, n + queue.length); send({ type: 'start', name: base.name, n, total });
    const t0 = Date.now(), r = await backup(base, c.settings);
    addHist({ ts: Date.now(), base: base.name, src, ok: r.ok, file: r.file, size: r.size, sec: Math.round((Date.now() - t0) / 1000), error: r.error });
    send({ type: 'done', ok: r.ok, last: !queue.length }); send({ type: 'history' });
    if (!r.ok || src === 'schedule') notify(`${base.name}: ${r.ok ? 'копия готова' : 'ошибка. ' + r.error}`);
  }
  busy = false;
}
ipcMain.handle('run', (_, id) => { if (busy) return false; [].concat(id).forEach((x) => queue.push({ id: x, src: 'manual' })); pump(); return true; });

const fired = {};
setInterval(() => {
  if (!HEADLESS && serviceActive()) return; // расписанием занимается фоновая служба
  const n = new Date(), p = (x) => String(x).padStart(2, '0'), hm = `${p(n.getHours())}:${p(n.getMinutes())}`, key = n.toDateString() + hm;
  readCfg().bases.forEach((b) => {
    const sc = b.sched;
    if (sc && sc.on && sc.time === hm && (sc.days || []).includes(n.getDay()) && fired[b.id] !== key) { fired[b.id] = key; queue.push({ id: b.id, src: 'schedule' }); }
  });
  pump();
  if (Date.now() - lastRec > 120000) { lastRec = Date.now(); recoverLocks(); }
}, 20000);

ipcMain.handle('unlock', async (_, id) => {
  const c = readCfg(), S = c.settings, base = c.bases.find((b) => b.id === id);
  if (!base || base.type !== 'server') return 'Только для серверных баз';
  const rac = (...a) => run(S.racPath, [S.ras, ...a]);
  const au = S.clUser ? [`--cluster-user=${S.clUser}`, `--cluster-pwd=${S.clPwd}`] : [];
  let r = await rac('cluster', 'list');
  const cl = (parse(r.out)[0] || {}).cluster;
  if (r.code || !cl) return 'RAS: ' + r.out.trim();
  r = await rac('infobase', 'summary', 'list', `--cluster=${cl}`, ...au);
  const ib = parse(r.out).find((x) => (x.name || '').toLowerCase() === base.ib.toLowerCase());
  if (!ib) return 'База не найдена в кластере';
  const ia = base.user ? [`--infobase-user=${base.user}`, `--infobase-pwd=${base.pwd}`] : [];
  r = await rac('infobase', 'update', `--cluster=${cl}`, ...au, `--infobase=${ib.infobase}`, ...ia, '--sessions-deny=off', '--scheduled-jobs-deny=off', '--denied-message=', '--permission-code=');
  if (!r.code) removeLock(base.id);
  return r.code ? r.out.trim() : 'ok';
});
ipcMain.handle('cluster-bases', async (_, over) => {
  const S = { ...readCfg().settings, ...(over || {}) };
  if (!fs.existsSync(S.racPath)) return { ok: false, error: 'Не найден rac.exe: ' + S.racPath };
  const rac = (...a) => run(S.racPath, [S.ras, ...a]);
  let r = await rac('cluster', 'list');
  if (r.code) return { ok: false, error: 'RAS недоступен: ' + r.out.trim() };
  const cl = parse(r.out)[0];
  if (!cl || !cl.cluster) return { ok: false, error: 'Кластер не найден' };
  r = await rac('infobase', 'summary', 'list', `--cluster=${cl.cluster}`, ...clAuthOf(S));
  if (r.code) return { ok: false, error: r.out.trim() };
  const server = !cl.port || cl.port === '1541' ? cl.host : `${cl.host}:${cl.port}`;
  return { ok: true, server, bases: parse(r.out).filter((x) => x.name).map((x) => x.name).sort((a, b) => a.localeCompare(b)) };
});

const TASK = '1C Backup Service';
ipcMain.handle('service-status', async () => ({ packaged: app.isPackaged, installed: (await run('schtasks', ['/Query', '/TN', TASK])).code === 0, active: serviceActive() }));
ipcMain.handle('service-install', async (_, { user, pwd }) => {
  if (!app.isPackaged) return 'Доступно только в установленной версии (после npm run dist)';
  if (!user || !pwd) return 'Укажите пользователя Windows и пароль';
  const r = await run('schtasks', ['/Create', '/TN', TASK, '/TR', `"${process.execPath}" --headless`, '/SC', 'ONSTART', '/RU', user, '/RP', pwd, '/RL', 'HIGHEST', '/F']);
  if (r.code) return (r.out.trim() || 'Не удалось создать задачу') + ' (запустите программу от имени администратора)';
  await run('schtasks', ['/Run', '/TN', TASK]);
  return 'ok';
});
ipcMain.handle('service-remove', async () => { await run('schtasks', ['/End', '/TN', TASK]); const r = await run('schtasks', ['/Delete', '/TN', TASK, '/F']); return r.code ? r.out.trim() : 'ok'; });

let updState = { state: 'idle' }, notifiedVer = '';
const notesText = (n) => String(Array.isArray(n) ? n.map((x) => x.note || '').join('\n') : n || '').replace(/<[^>]+>/g, '').trim().slice(0, 700);
function checkUpdates() { // адрес GitHub берётся из app-update.yml, который сборка вшивает в программу
  try {
    autoUpdater.checkForUpdates().catch((e) => send({ type: 'update', state: 'error', text: String((e && e.message) || e).split('\n')[0] }));
    return 'ok';
  } catch (e) { return String((e && e.message) || e).split('\n')[0]; }
}
function setupUpdater() {
  if (!autoUpdater || !app.isPackaged) return;
  autoUpdater.autoDownload = false; autoUpdater.autoInstallOnAppQuit = false;
  const push = (u) => { updState = u; send({ type: 'update', ...u }); };
  autoUpdater.on('update-available', (i) => {
    push({ state: 'available', version: i.version, notes: notesText(i.releaseNotes) });
    if (notifiedVer !== i.version) { notifiedVer = i.version; notify(`Доступна новая версия ${i.version}`); if (win) showWin(); }
  });
  autoUpdater.on('update-not-available', () => push({ state: 'none' }));
  autoUpdater.on('download-progress', (p) => send({ type: 'update', state: 'progress', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (i) => push({ state: 'ready', version: i.version }));
  autoUpdater.on('error', (e) => push({ state: 'error', text: String((e && e.message) || e).split('\n')[0] }));
  setTimeout(checkUpdates, 15000); setInterval(checkUpdates, 6 * 3600 * 1000);
}
ipcMain.handle('update-check', () => (!autoUpdater || !app.isPackaged ? 'Доступно только в установленной версии' : checkUpdates()));
ipcMain.handle('update-download', () => { try { autoUpdater.downloadUpdate().catch(() => {}); } catch {} });
ipcMain.handle('update-install', () => { if (busy) return 'Идёт копирование. Обновитесь после его завершения'; quitting = true; autoUpdater.quitAndInstall(false, true); });
ipcMain.handle('update-state', () => updState);
ipcMain.handle('info', () => ({ version: app.getVersion(), packaged: app.isPackaged }));

ipcMain.handle('test', async (_, id) => {
  const c = readCfg(), S = c.settings, base = c.bases.find((b) => b.id === id), out = [];
  const add = (ok, text) => out.push({ ok, text });
  if (!base) return out;
  add(fs.existsSync(S.designerPath), '1cv8.exe: ' + S.designerPath);
  if (S.destType === 'net' && S.netUser) { const m = S.destPath.match(/^\\\\[^\\]+\\[^\\]+/); if (m) await run('net', ['use', m[0], `/user:${S.netUser}`, S.netPwd]); }
  try {
    fs.mkdirSync(S.destPath, { recursive: true }); fs.accessSync(S.destPath, fs.constants.W_OK);
    add(true, 'Папка назначения доступна для записи: ' + S.destPath);
    try { const st = fs.statfsSync(S.destPath); add(true, 'Свободно места: ' + ((st.bavail * st.bsize) / 1073741824).toFixed(1) + ' ГБ'); } catch {}
  } catch (e) { add(false, 'Папка назначения: ' + e.message); }
  if (base.type === 'file') { add(fs.existsSync(base.path), 'Файловая база: ' + base.path); return out; }
  if (!fs.existsSync(S.racPath)) { add(false, 'rac.exe не найден: ' + S.racPath); return out; }
  const rac = (...a) => run(S.racPath, [S.ras, ...a]);
  const au = S.clUser ? [`--cluster-user=${S.clUser}`, `--cluster-pwd=${S.clPwd}`] : [];
  let r = await rac('cluster', 'list');
  if (r.code) { add(false, `RAS ${S.ras}: ${r.out.trim()}`); return out; }
  const cl = (parse(r.out)[0] || {}).cluster; add(!!cl, `RAS ${S.ras} отвечает, кластер найден`);
  r = await rac('infobase', 'summary', 'list', `--cluster=${cl}`, ...au);
  if (r.code) { add(false, 'Список баз: ' + r.out.trim()); return out; }
  const ib = parse(r.out).find((x) => (x.name || '').toLowerCase() === base.ib.toLowerCase());
  add(!!ib, ib ? `База «${base.ib}» найдена в кластере` : `База «${base.ib}» не найдена в кластере`);
  if (ib) {
    const ia = base.user ? [`--infobase-user=${base.user}`, `--infobase-pwd=${base.pwd}`] : [];
    const inf = parse((await rac('infobase', 'info', `--cluster=${cl}`, ...au, `--infobase=${ib.infobase}`, ...ia)).out)[0] || {};
    if (inf['sessions-deny']) add(inf['sessions-deny'] !== 'on', inf['sessions-deny'] === 'on' ? 'ВНИМАНИЕ: вход в базу закрыт блокировкой' : 'Вход в базу открыт');
    r = await rac('session', 'list', `--cluster=${cl}`, ...au, `--infobase=${ib.infobase}`); add(true, 'Сеансов в базе сейчас: ' + parse(r.out).filter((x) => x.session).length); }
  return out;
});

let tray, quitting = false;
const showWin = () => { win.show(); win.focus(); };
if (HEADLESS) app.disableHardwareAcceleration();
if (!HEADLESS && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => win && showWin());
app.on('before-quit', () => (quitting = true));
app.whenReady().then(() => {
  setTimeout(() => { if (HEADLESS || !serviceActive()) recoverLocks(); }, 8000); // снимаем блокировки, забытые после сбоя
  if (HEADLESS) {
    const beat = () => { try { fs.writeFileSync(hbFile(), String(Date.now())); } catch {} };
    beat(); setInterval(beat, 15000);
    return;
  }
  win = new BrowserWindow({ width: 1120, height: 740, minWidth: 900, minHeight: 600, backgroundColor: '#0c1016', title: '1C Backup',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    show: !process.argv.includes('--hidden'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true } });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } }); // закрытие окна сворачивает в трей
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  tray.setToolTip('1C Backup');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Открыть', click: showWin },
    { label: 'Выход', click: () => {
      if (busy && dialog.showMessageBoxSync({ type: 'warning', buttons: ['Остаться', 'Выйти'], defaultId: 0, message: 'Идёт копирование. Выход может оставить базу заблокированной. Выйти?' }) === 0) return;
      app.quit(); } },
  ]));
  tray.on('click', showWin);
  setupUpdater();
});
