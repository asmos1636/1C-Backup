const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const STEPS = ['Подготовка', 'Закрытие входа', 'Предупреждение', 'Отключение сеансов', 'Выгрузка .dt', 'Копирование', 'Очистка старых', 'Снятие блокировки'];
let cfg, running = false, anyErr = false, curTotal = 1;
const sel = new Set();

document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => {
  document.querySelectorAll('nav button,.view').forEach((x) => x.classList.remove('on'));
  b.classList.add('on'); $('#' + b.dataset.v).classList.add('on');
  if (b.dataset.v === 'history') loadHistory();
}));

function renderBases() {
  const g = $('#grid');
  [...sel].forEach((id) => { if (!cfg.bases.some((b) => b.id === id)) sel.delete(id); });
  if (!cfg.bases.length) { g.innerHTML = '<div class="empty">Баз пока нет. Добавьте первую, чтобы настроить копирование.</div>'; return; }
  g.innerHTML = cfg.bases.map((b) => `<div class="card"><div class="ct"><div><h3>${esc(b.name)}</h3>
    <div class="meta"><span class="tag">${b.type === 'server' ? 'Сервер' : 'Файловая'}</span>${esc(b.type === 'server' ? b.server + '\\' + b.ib : b.path)}</div></div><input type="checkbox" class="selbox" data-sel="${b.id}" ${sel.has(b.id) ? 'checked' : ''} title="Выбрать"></div>
    ${schedLine(b)}<div class="row"><button class="btn" data-run="${b.id}">Копировать</button><button class="btn ghost" data-test="${b.id}">Проверить</button><button class="btn ghost" data-edit="${b.id}">Изменить</button></div></div>`).join('');
  g.querySelectorAll('[data-run]').forEach((x) => (x.onclick = () => start(x.dataset.run)));
  g.querySelectorAll('[data-edit]').forEach((x) => (x.onclick = () => editBase(x.dataset.edit)));
  g.querySelectorAll('[data-test]').forEach((x) => (x.onclick = () => testBase(x.dataset.test)));
  g.querySelectorAll('[data-sel]').forEach((x) => (x.onchange = () => { x.checked ? sel.add(x.dataset.sel) : sel.delete(x.dataset.sel); updSel(); }));
  updSel();
}

function editBase(id) {
  const b = cfg.bases.find((x) => x.id === id) || { id: 'b' + Date.now(), type: 'server', name: '', server: '', ib: '', path: '', user: '', pwd: '' };
  const f = $('#bform');
  f.innerHTML = `<h3 style="margin-top:0">${id ? 'Изменить базу' : 'Новая база'}</h3>
  <label class="w">Название<input name="name" value="${esc(b.name)}" required></label>
  <label class="w">Тип<select name="type"><option value="server">Серверная (кластер 1С)</option><option value="file">Файловая</option></select></label>
  <label class="srv">Сервер 1С<input name="server" value="${esc(b.server)}" placeholder="srv1c или srv1c:1541"></label>
  <label class="srv">Имя базы в кластере<input name="ib" value="${esc(b.ib)}"></label>
  <label class="w fl">Путь к файловой базе<div class="pick"><input name="path" value="${esc(b.path)}"><button type="button" class="btn ghost sm" data-pk>Обзор</button></div></label>
  <label>Пользователь базы<input name="user" value="${esc(b.user)}"></label>
  <label>Пароль<input name="pwd" type="password" value="${esc(b.pwd)}"></label>
  <h3>Расписание</h3>
  <label class="w chk"><span><input type="checkbox" name="s_on" ${b.sched && b.sched.on ? 'checked' : ''}> Запускать автоматически (программа работает в трее)</span></label>
  <div class="w"><span class="cap">Дни</span><div class="days">${[[1, 'Пн'], [2, 'Вт'], [3, 'Ср'], [4, 'Чт'], [5, 'Пт'], [6, 'Сб'], [0, 'Вс']].map(([v, n]) => `<label><input type="checkbox" name="s_d" value="${v}" ${(b.sched ? b.sched.days : [1, 2, 3, 4, 5]).includes(v) ? 'checked' : ''}>${n}</label>`).join('')}</div></div>
  <label>Время<input type="time" name="s_time" value="${b.sched ? b.sched.time : '22:00'}"></label>
  <div class="actions">${id ? '<button type="button" class="btn ghost" data-del>Удалить</button>' : ''}<button type="button" class="btn ghost" data-x>Отмена</button><button class="btn" value="ok">Сохранить</button></div>`;
  const t = f.elements.type; t.value = b.type;
  const sync = () => { f.querySelectorAll('.srv').forEach((e) => (e.style.display = t.value === 'server' ? '' : 'none')); f.querySelector('.fl').style.display = t.value === 'file' ? '' : 'none'; };
  t.onchange = sync; sync();
  f.querySelector('[data-pk]').onclick = async () => { const p = await api.pick('dir'); if (p) f.elements.path.value = p; };
  f.querySelector('[data-x]').onclick = () => $('#dlg').close();
  const del = f.querySelector('[data-del]');
  if (del) del.onclick = async () => { cfg.bases = cfg.bases.filter((x) => x.id !== id); await api.save(cfg); renderBases(); $('#dlg').close(); };
  f.onsubmit = async () => {
    Object.assign(b, Object.fromEntries([...new FormData(f)].filter(([k]) => !k.startsWith('s_'))));
    b.sched = { on: f.elements.s_on.checked, time: f.elements.s_time.value || '22:00', days: [...f.querySelectorAll('[name=s_d]:checked')].map((x) => +x.value) };
    if (!cfg.bases.includes(b)) cfg.bases.push(b);
    await api.save(cfg); renderBases();
  };
  $('#dlg').showModal();
}
$('#add').onclick = () => editBase();

const SF = [
  ['h', 'Платформа 1С'], ['version', 'Установленная версия платформы', 'ver'], ['racPath', 'Путь к rac.exe', 'file'], ['designerPath', 'Путь к 1cv8.exe', 'file'],
  ['h', 'Кластер серверов'], ['ras', 'Адрес RAS (сервер:порт)'], ['code', 'Код разрешения входа'],
  ['clUser', 'Администратор кластера'], ['clPwd', 'Пароль администратора', 'pwd'],
  ['h', 'Предупреждение пользователей'], ['warnMin', 'Ждать перед отключением, минут', 'num'], ['timeoutMin', 'Лимит времени выгрузки, минут (0 = без лимита)', 'num'], ['message', 'Сообщение пользователям', 'wide'],
  ['h', 'Куда сохранять'], ['destType', 'Диск', 'sel'], ['destPath', 'Папка (или \\\\сервер\\ресурс\\папка)', 'dir'],
  ['netUser', 'Сетевой логин (если нужен)'], ['netPwd', 'Сетевой пароль', 'pwd'], ['keep', 'Хранить копий каждой базы (0 = хранить все)', 'num'],
  ['h', 'Работа программы'], ['autostart', 'Запускать вместе с Windows (сворачивается в трей)', 'chk'],
  ['h', 'Фоновая работа'], ['svc', '', 'svc'], ['h', 'Обновления'], ['upd', '', 'upd'],
];
async function renderSettings() {
  const s = cfg.settings;
  const vers = await api.versions();
  $('#sform').innerHTML = SF.map(([k, l, t]) => {
    if (k === 'h') return `<h3>${l}</h3>`;
    if (t === 'svc') return `<div class="w svc"><div id="svcTxt" class="cap">Проверяю…</div><div class="row3"><input id="svcUser" placeholder="Логин Windows, например admin или DOMAIN\\admin"><input id="svcPwd" type="password" placeholder="Пароль"></div><div class="row3"><button type="button" class="btn ghost sm" id="svcIns">Установить задачу</button><button type="button" class="btn ghost sm" id="svcDel">Удалить задачу</button></div><div class="cap">Задача планировщика запускает программу в фоне при старте компьютера, без входа в систему. Используйте ту учётную запись, под которой настроены базы. Пароль нигде не сохраняется.</div></div>`;
    if (t === 'upd') return `<div class="w upd"><button type="button" class="btn ghost sm" id="updBtn">Проверить обновления</button><button type="button" class="btn sm" id="updInstall" hidden>Обновить и перезапустить</button><span id="updTxt" class="cap"></span></div>`;
    if (t === 'chk') return `<label class="w chk"><span><input data-k="${k}" type="checkbox" ${s[k] ? 'checked' : ''}> ${l}</span></label>`;
    if (t === 'ver') {
      const opts = vers.map((x) => `<option value="${x.v}">${x.v}${x.rac ? '' : ' (нет rac.exe)'}</option>`);
      if (s.version && !vers.some((x) => x.v === s.version)) opts.push(`<option value="${esc(s.version)}">${esc(s.version)} (не найдена)</option>`);
      return `<label class="w">${l}<select data-k="version"><option value="">${vers.length ? 'Выберите версию' : 'Платформа не найдена, укажите пути вручную'}</option>${opts.join('')}</select></label>`;
    }
    if (t === 'sel') return `<label>${l}<select data-k="${k}"><option value="local">Локальный</option><option value="net">Сетевой</option></select></label>`;
    const inp = `<input data-k="${k}" value="${esc(s[k])}" ${t === 'pwd' ? 'type="password"' : t === 'num' ? 'type="number" min="0"' : ''}>`;
    const body = t === 'file' || t === 'dir' ? `<div class="pick">${inp}<button type="button" class="btn ghost sm" data-pk="${t}" data-for="${k}">Обзор</button></div>` : inp;
    return `<label class="${t === 'wide' || t === 'file' ? 'w' : ''}">${l}${body}</label>`;
  }).join('');
  $('#sform').querySelector('[data-k="destType"]').value = s.destType;
  const vs = $('[data-k="version"]'); vs.value = s.version || '';
  vs.onchange = () => {
    const x = vers.find((i) => i.v === vs.value); if (!x) return;
    $('[data-k="designerPath"]').value = x.designer; $('[data-k="racPath"]').value = x.rac;
  };
  $('#sform').querySelectorAll('[data-pk]').forEach((b) => (b.onclick = async () => {
    const p = await api.pick(b.dataset.pk); if (p) $(`[data-k="${b.dataset.for}"]`).value = p;
  }));
  bindSvc(); bindUpd();
}
$('#save').onclick = async () => {
  document.querySelectorAll('[data-k]').forEach((e) => (cfg.settings[e.dataset.k] = e.type === 'checkbox' ? e.checked : e.type === 'number' ? +e.value : e.value));
  await api.save(cfg); $('#save').textContent = 'Сохранено'; setTimeout(() => ($('#save').textContent = 'Сохранить'), 1500);
};

function start(id) {
  if (running) return;
  api.run(id);
}
$('#cancel').onclick = () => api.cancel();
api.onEvent((e) => {
  const lg = $('#log');
  if (e.type === 'start') {
    running = true; $('#runner').hidden = false; curTotal = e.total; $('#rtitle').textContent = 'Копирование: ' + e.name + (e.total > 1 ? ` (${e.n} из ${e.total})` : '');
    if (e.n === 1) { lg.innerHTML = ''; anyErr = false; } else lg.insertAdjacentHTML('beforeend', '<div class="sepl">────────────</div>');
    $('#steps').innerHTML = STEPS.map((s) => `<li>${s}</li>`).join('');
    document.querySelectorAll('[data-run]').forEach((b) => (b.disabled = true)); updSel();
    $('#runner').scrollIntoView({ behavior: 'smooth' });
  } else if (e.type === 'step') {
    $('#steps').children[e.idx].className = e.state;
  } else if (e.type === 'log') {
    const t = new Date().toLocaleTimeString('ru-RU');
    lg.insertAdjacentHTML('beforeend', `<div class="${e.level}">${t}  ${esc(e.text)}</div>`); lg.scrollTop = lg.scrollHeight;
  } else if (e.type === 'history') { loadHistory();
  } else if (e.type === 'update') { showUpdState(e);
  } else if (e.type === 'done') {
    if (!e.ok) anyErr = true;
    if (e.last) {
      running = false; document.querySelectorAll('[data-run]').forEach((b) => (b.disabled = false)); updSel();
      $('#rtitle').textContent = curTotal > 1 ? (anyErr ? 'Завершено, есть ошибки' : 'Все копии готовы') : $('#rtitle').textContent + (anyErr ? ' — завершено с ошибкой' : ' — готово');
    }
  }
});

const DN = { 1: 'Пн', 2: 'Вт', 3: 'Ср', 4: 'Чт', 5: 'Пт', 6: 'Сб', 0: 'Вс' };
function schedLine(b) {
  const sc = b.sched;
  if (!sc || !sc.on) return '<div class="meta">Без расписания</div>';
  return `<div class="meta">Расписание: ${[1, 2, 3, 4, 5, 6, 0].filter((d) => sc.days.includes(d)).map((d) => DN[d]).join(' ')} в ${sc.time}</div>`;
}
async function loadHistory() {
  const h = await api.history();
  $('#hbody').innerHTML = h.length ? h.map((r) => `<tr class="${r.ok ? '' : 'bad'}"><td>${new Date(r.ts).toLocaleString('ru-RU')}</td><td>${esc(r.base)}</td><td>${r.ok ? 'Успешно' : 'Ошибка'}</td><td>${r.size ? (r.size / 1048576).toFixed(0) + ' МБ' : '—'}</td><td>${r.sec} с</td><td>${r.src === 'schedule' ? 'Расписание' : 'Вручную'}</td><td class="f">${esc(r.ok ? r.file : r.error)}</td></tr>`).join('') : '<tr><td colspan="7" class="empty2">Копий ещё не было</td></tr>';
}
function updSel() {
  const n = sel.size, r = $('#runSel');
  r.textContent = n ? `Копировать выбранные (${n})` : 'Копировать выбранные';
  r.disabled = !n || running; $('#selAll').checked = cfg.bases.length > 0 && n === cfg.bases.length;
}
$('#selAll').onchange = (e) => { sel.clear(); if (e.target.checked) cfg.bases.forEach((b) => sel.add(b.id)); renderBases(); };
$('#runSel').onclick = () => { if (running || !sel.size) return; api.run(cfg.bases.filter((b) => sel.has(b.id)).map((b) => b.id)); };


// список баз кластера с галочками (для импорта и мастера)
function renderPicker(box, res) {
  const have = new Set(cfg.bases.map((b) => (b.ib || '').toLowerCase()));
  box.innerHTML = `<div class="pick-list">${res.bases.map((n) => { const h = have.has(n.toLowerCase()); return `<label class="pi"><input type="checkbox" value="${esc(n)}" ${h ? 'disabled' : 'checked'}> ${esc(n)}${h ? ' <span class="cap">(уже добавлена)</span>' : ''}</label>`; }).join('')}</div>
    <div class="form2"><label>Пользователь 1С для всех баз<input class="iu"></label><label>Пароль<input class="ip" type="password"></label></div>
    <div class="cap" style="margin-top:6px">Логин и пароль можно потом изменить у каждой базы.</div>`;
  return () => {
    const u = box.querySelector('.iu').value, p = box.querySelector('.ip').value;
    return [...box.querySelectorAll('.pick-list input:checked')].map((i) => ({ id: 'b' + Date.now() + Math.random().toString(36).slice(2, 6), name: i.value, type: 'server', server: res.server, ib: i.value, path: '', user: u, pwd: p, sched: { on: false, time: '22:00', days: [1, 2, 3, 4, 5] } }));
  };
}
let collectImport;
$('#import').onclick = async () => {
  const box = $('#ibody'); box.textContent = 'Загружаю список баз…'; $('#iAdd').disabled = true; $('#idlg').showModal();
  const r = await api.clusterBases();
  if (!r.ok) { box.innerHTML = `<div class="tl bad">✗ ${esc(r.error)}</div><div class="cap">Проверьте адрес RAS и пути к платформе в настройках.</div>`; return; }
  collectImport = renderPicker(box, r); $('#iAdd').disabled = false;
};
$('#iClose').onclick = () => $('#idlg').close();
$('#iAdd').onclick = async () => { cfg.bases.push(...collectImport()); await api.save(cfg); renderBases(); $('#idlg').close(); };

// мастер первого запуска
let wz = { step: 0, res: null };
function openWizard() { wz = { step: 0, res: null }; $('#wdlg').showModal(); wizStep(); }
async function wizStep() {
  const b = $('#wbody'), s = cfg.settings, st = wz.step;
  const dots = `<div class="dots">${[0, 1, 2, 3].map((i) => `<i class="${i <= st ? 'on' : ''}"></i>`).join('')}</div>`;
  const nav = (label, dis) => `<div class="actions" style="display:flex;justify-content:flex-end;gap:10px;margin-top:18px">${st ? '<button type="button" class="btn ghost" id="wBack">Назад</button>' : '<button type="button" class="btn ghost" id="wSkip">Пропустить</button>'}<button type="button" class="btn" id="wNext" ${dis ? 'disabled' : ''}>${label}</button></div>`;
  const next = (fn) => { $('#wNext').onclick = async () => { await fn(); wz.step++; wizStep(); }; };
  if (st === 0) {
    const vers = await api.versions();
    b.innerHTML = `${dots}<h3>Добро пожаловать в 1C Backup</h3><p class="cap">Шаг 1 из 4. Платформа 1С. ${vers.length ? 'Выберите версию, которая совпадает с версией сервера 1С.' : 'Установленная платформа не найдена, укажите пути вручную.'}</p>
      <label>Версия<select id="wv">${vers.map((x) => `<option value="${x.v}">${x.v}</option>`).join('')}</select></label>
      <label>Путь к 1cv8.exe<input id="wd" value="${esc(s.designerPath)}"></label><label>Путь к rac.exe<input id="wr" value="${esc(s.racPath)}"></label>${nav('Далее')}`;
    const wv = $('#wv');
    if (vers.length) { const f = () => { const x = vers.find((i) => i.v === wv.value); if (x) { $('#wd').value = x.designer; $('#wr').value = x.rac; } }; wv.onchange = f; wv.value = s.version || vers[0].v; if (!s.version) f(); }
    next(async () => { s.version = wv.value; s.designerPath = $('#wd').value.trim(); s.racPath = $('#wr').value.trim(); await api.save(cfg); });
  } else if (st === 1) {
    b.innerHTML = `${dots}<h3>Сервер 1С</h3><p class="cap">Шаг 2 из 4. Адрес службы RAS и данные администратора кластера (если он задан).</p>
      <label>Адрес RAS<input id="wras" value="${esc(s.ras)}"></label>
      <div class="form2"><label>Администратор кластера<input id="wcu" value="${esc(s.clUser)}"></label><label>Пароль<input id="wcp" type="password" value="${esc(s.clPwd)}"></label></div>
      <div class="upd" style="margin-top:12px"><button type="button" class="btn ghost sm" id="wTest">Проверить</button><span id="wRes" class="cap"></span></div>${nav('Далее', true)}`;
    $('#wBack').onclick = () => { wz.step--; wizStep(); };
    $('#wTest').onclick = async () => {
      $('#wRes').textContent = 'Проверяю…';
      const r = await api.clusterBases({ racPath: s.racPath, ras: $('#wras').value.trim(), clUser: $('#wcu').value.trim(), clPwd: $('#wcp').value });
      wz.res = r.ok ? r : null; $('#wRes').textContent = r.ok ? `✓ Подключено, найдено баз: ${r.bases.length}` : '✗ ' + r.error; $('#wNext').disabled = !r.ok;
    };
    next(async () => { s.ras = $('#wras').value.trim(); s.clUser = $('#wcu').value.trim(); s.clPwd = $('#wcp').value; await api.save(cfg); });
  } else if (st === 2) {
    b.innerHTML = `${dots}<h3>Базы для копирования</h3><p class="cap">Шаг 3 из 4. Отметьте базы, которые нужно копировать.</p><div id="wpick"></div>${nav('Добавить и далее')}`;
    $('#wBack').onclick = () => { wz.step--; wizStep(); };
    const collect = renderPicker($('#wpick'), wz.res);
    next(async () => { cfg.bases.push(...collect()); await api.save(cfg); renderBases(); });
  } else {
    b.innerHTML = `${dots}<h3>Куда сохранять</h3><p class="cap">Шаг 4 из 4. Копии лягут так: папка / имя базы / имя_дата.dt</p>
      <label>Диск<select id="wt"><option value="local">Локальный</option><option value="net">Сетевой</option></select></label>
      <label>Папка<div class="pick"><input id="wp" value="${esc(s.destPath)}"><button type="button" class="btn ghost sm" id="wpk">Обзор</button></div></label>
      <div class="form2"><label>Сетевой логин (если нужен)<input id="wnu" value="${esc(s.netUser)}"></label><label>Сетевой пароль<input id="wnp" type="password" value="${esc(s.netPwd)}"></label></div>${nav('Готово')}`;
    $('#wt').value = s.destType; $('#wBack').onclick = () => { wz.step--; wizStep(); };
    $('#wpk').onclick = async () => { const p = await api.pick('dir'); if (p) $('#wp').value = p; };
    $('#wNext').onclick = async () => { Object.assign(s, { destType: $('#wt').value, destPath: $('#wp').value.trim(), netUser: $('#wnu').value.trim(), netPwd: $('#wnp').value, wizardDone: true }); await api.save(cfg); renderSettings(); $('#wdlg').close(); };
  }
  const sk = $('#wSkip'); if (sk) sk.onclick = async () => { s.wizardDone = true; await api.save(cfg); $('#wdlg').close(); };
}

async function bindSvc() {
  const tx = $('#svcTxt'); if (!tx) return;
  const refresh = async () => { const v = await api.serviceStatus(); tx.textContent = !v.packaged ? 'Доступно в установленной версии (после npm run dist)' : v.active ? 'Фоновая служба работает: расписание выполняет она' : v.installed ? 'Задача установлена, но сейчас не запущена' : 'Не установлена'; };
  refresh();
  $('#svcIns').onclick = async () => { tx.textContent = 'Устанавливаю…'; const r = await api.serviceInstall({ user: $('#svcUser').value.trim(), pwd: $('#svcPwd').value }); $('#svcPwd').value = ''; if (r !== 'ok') { tx.textContent = r; return; } setTimeout(refresh, 4000); };
  $('#svcDel').onclick = async () => { const r = await api.serviceRemove(); if (r !== 'ok') tx.textContent = r; else refresh(); };
}
let updGo = false;
function showUpdState(e) {
  const t = $('#updTxt'), ib = $('#updInstall'), d = $('#udlg');
  const m = { available: `Доступна версия ${e.version}`, none: 'Установлена последняя версия', error: 'Ошибка обновления: ' + (e.text || ''), ready: `Версия ${e.version} скачана, можно обновляться`, progress: `Скачивание: ${e.percent}%` }[e.state];
  if (t && m) t.textContent = m;
  if (ib) ib.hidden = e.state !== 'ready';
  if (e.state === 'available') {
    updGo = false; $('#uver').textContent = `Версия ${e.version}`; $('#unotes').textContent = e.notes || ''; $('#umsg').textContent = '';
    $('#uprog').hidden = true; $('#uGo').disabled = false; $('#uGo').textContent = 'Скачать и установить';
    if (!d.open) d.showModal();
  } else if (e.state === 'progress') { $('#uprog').hidden = false; $('#ubar').style.width = e.percent + '%'; }
  else if (e.state === 'ready' && updGo) installUpdate();
  else if (e.state === 'error' && d.open) { $('#umsg').textContent = 'Ошибка: ' + (e.text || ''); $('#uGo').disabled = false; updGo = false; }
}
async function installUpdate() {
  const r = await api.updateInstall();
  if (r) { $('#umsg').textContent = r; $('#uGo').disabled = false; updGo = false; if (!$('#udlg').open) $('#udlg').showModal(); }
}
$('#uLater').onclick = () => $('#udlg').close();
$('#uGo').onclick = () => { updGo = true; $('#uGo').disabled = true; $('#umsg').textContent = 'Скачиваю обновление…'; api.updateDownload(); };
function bindUpd() {
  const b = $('#updBtn'); if (!b) return;
  b.onclick = async () => {
    $('#updTxt').textContent = 'Проверяю…';
    const r = await api.updateCheck(); if (r !== 'ok') $('#updTxt').textContent = r;
  };
  $('#updInstall').onclick = installUpdate;
  api.updateState().then((st) => { if (st && st.state === 'ready') showUpdState(st); });
}

let lastTest;
async function testBase(id) {
  lastTest = id;
  const d = $('#tdlg'), box = d.querySelector('div');
  box.textContent = 'Проверяю…'; d.showModal();
  const r = await api.test(id);
  box.innerHTML = r.map((x) => `<div class="tl ${x.ok ? 'ok' : 'bad'}">${x.ok ? '✓' : '✗'} ${esc(x.text)}</div>`).join('');
}
$('#aboutBtn').onclick = () => $('#adlg').showModal();
$('#unlockBtn').onclick = async () => {
  const box = $('#tdlg').querySelector('div'); box.textContent = 'Снимаю блокировку…';
  const r = await api.unlock(lastTest);
  box.innerHTML = r === 'ok' ? '<div class="tl ok">✓ Блокировка снята, вход в базу открыт</div>' : `<div class="tl bad">✗ ${esc(r)}</div>`;
};
(async () => {
  cfg = await api.load(); renderBases(); renderSettings();
  api.info().then((i) => ($('#aver').textContent = 'Версия ' + i.version));
  api.updateState().then((st) => { if (st && st.state === 'available') showUpdState(st); });
  if (!cfg.settings.wizardDone && !cfg.bases.length) openWizard();
})();
