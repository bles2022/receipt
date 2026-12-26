'use strict';
// 출장 영수증 보내기 (폰 웹앱)
// 사진 + 비목 + (선택) 금액·날짜·내용 → 본인 구글 드라이브 "내 드라이브/<folderName>/" 에 사진과 같은 이름 .json 을 함께 저장.
// 하위 폴더를 쓰지 않는다: drive.file 권한으로는 PC가 만든 식대·숙박 폴더가 안 보여 같은 이름 폴더가 둘 생기기 때문. 비목은 json 의 cat.
// PC 정산 프로그램 수신함이 그 폴더를 읽는다(구글 드라이브 데스크톱 동기화).
// · 서버 없음: 이 페이지는 화면 파일뿐이고, 사진은 폰에서 구글 드라이브로 바로 간다.
// · 권한은 drive.file (이 앱이 만든 파일·폴더만) + 계정 이메일 표시용 openid email.
// · 보내기 전에 기기 안(IndexedDB)에 먼저 넣어 두고, 연결이 끊기면 나중에 다시 보낸다.
(function () {
  const CFG = Object.assign({ clientId: '', folderName: '폰영수증' }, window.PHONE_CFG || {});
  const SCOPE = 'https://www.googleapis.com/auth/drive.file openid email';
  const API = 'https://www.googleapis.com';
  const FOLDER_MIME = 'application/vnd.google-apps.folder';
  const CATS = ['식대', '숙박', '교통', '통행료', '주유', '민원', '재료', '기타', '계기판'];
  const ODO = '계기판';
  const MAX_SIDE = 2000, JPEG_Q = 0.85;
  const $ = (id) => document.getElementById(id);
  const LS = { email: 'pw_email', folders: 'pw_folders', sent: 'pw_sent', consented: 'pw_consented', pc: 'pw_pc', pcOk: 'pw_pcok' };
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  // ---------------- 상태 ----------------
  const st = { cat: '', shots: [null, null], token: '', tokenExp: 0, busy: false, who: '' };
  const pad = (n) => String(n).padStart(2, '0');
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const stamp = (d) => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  const rand = () => Math.random().toString(16).slice(2, 6);
  const digits = (v) => String(v || '').replace(/[^\d]/g, '');
  const won = (n) => Number(n).toLocaleString('ko-KR');

  // ---------------- 화면: 사진 ----------------
  function renderShots() {
    const box = $('shots'); box.textContent = '';
    const odo = st.cat === ODO;
    box.classList.toggle('two', odo);
    const n = odo ? 2 : 1;
    for (let i = 0; i < n; i++) box.appendChild(shotCell(i, odo ? (i === 0 ? '출발 전 계기판' : '도착 후 계기판') : '영수증'));
  }
  function shotCell(i, label) {
    const cell = document.createElement('div');
    cell.className = 'shot';
    const s = st.shots[i];
    if (s) {
      cell.classList.add('has');
      const img = document.createElement('img'); img.src = s.url; img.alt = label + ' 사진';
      const x = document.createElement('button'); x.type = 'button'; x.className = 'x'; x.textContent = '✕'; x.setAttribute('aria-label', label + ' 사진 지우기');
      x.onclick = () => { URL.revokeObjectURL(s.url); st.shots[i] = null; renderShots(); refreshSend(); };
      const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = label;
      cell.append(img, tag, x);
      return cell;
    }
    const lbl = document.createElement('div'); lbl.className = 'lbl'; lbl.textContent = label;
    const acts = document.createElement('div'); acts.className = 'acts';
    const mk = (cls, text, capture) => {
      const l = document.createElement('label'); l.className = cls;
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
      if (capture) inp.setAttribute('capture', 'environment');
      inp.onchange = () => { const f = inp.files && inp.files[0]; inp.value = ''; if (f) takePhoto(i, f); };
      l.append(document.createTextNode(text), inp);
      return l;
    };
    acts.append(mk('cam', '찍기', true), mk('alb', '앨범에서 고르기', false));
    cell.append(lbl, acts);
    return cell;
  }
  // 사진 → JPG (긴 변 2000px). 아이폰 HEIC 도 브라우저가 열 수 있으면 JPG 로 바뀐다.
  async function toJpeg(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url;
      await img.decode();
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) throw new Error('size');
      const k = Math.min(1, MAX_SIDE / Math.max(w, h));
      const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', JPEG_Q));
      if (!blob) throw new Error('encode');
      return blob;
    } finally { URL.revokeObjectURL(url); }
  }
  async function takePhoto(i, file) {
    say('busy', '사진을 준비하는 중…');
    try {
      const blob = await toJpeg(file);
      if (st.shots[i]) URL.revokeObjectURL(st.shots[i].url);
      st.shots[i] = { blob, url: URL.createObjectURL(blob), t: Date.now() };
      say('', '');
    } catch (e) {
      say('bad', '이 사진을 열 수 없습니다. 카메라로 다시 찍거나 JPG 사진을 고르세요.');
    }
    renderShots(); refreshSend();
  }

  // ---------------- 화면: 비목·내용 ----------------
  // 비목 아이콘(글자 없는 선 그림). 버튼 글자는 비목 이름 그대로 둔다.
  const ICONS = {
    '식대': 'M4 11h16a8 8 0 0 1-16 0zM8 4v4M12 3v5M16 4v4',
    '숙박': 'M3 19V6M3 14h18v5M21 14a3 3 0 0 0-3-3h-7v3M7 12a1.5 1.5 0 1 0 0-.01',
    '교통': 'M5 16V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10zM5 11h14M8 19v-3M16 19v-3M8.5 13.5h.01M15.5 13.5h.01',
    '통행료': 'M5 20V5M3 5h4M7 9h14l-2 3H7M5 20h4',
    '주유': 'M4 20V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v15M3 20h12M6 8h6M14 9l3 1v7a1.5 1.5 0 0 0 3 0V8l-3-3',
    '민원': 'M9 3h6v3H9zM7 4H5v17h14V4h-2M9 11h6M9 15h4',
    '재료': 'M3 8l9-4 9 4-9 4zM3 8v8l9 4 9-4V8M12 12v8',
    '기타': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12h.01M12 12h.01M16 12h.01',
    '계기판': 'M4 16a8 8 0 1 1 16 0M12 16l4-5M8 20h8'
  };
  function icon(c) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'ic'); svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(NS, 'path'); p.setAttribute('d', ICONS[c] || ICONS['기타']); svg.appendChild(p);
    return svg;
  }
  function renderCats() {
    const box = $('cats'); box.textContent = '';
    CATS.forEach(c => {
      const b = document.createElement('button'); b.type = 'button'; b.dataset.cat = c;
      b.append(icon(c), document.createTextNode(c));
      b.setAttribute('aria-pressed', String(st.cat === c));
      b.onclick = () => setCat(st.cat === c ? '' : c);
      box.appendChild(b);
    });
  }
  function setCat(c) {
    const wasOdo = st.cat === ODO, isOdo = c === ODO;
    st.cat = c;
    if (wasOdo && !isOdo && st.shots[1]) { if (!st.shots[0]) st.shots[0] = st.shots[1]; else URL.revokeObjectURL(st.shots[1].url); st.shots[1] = null; }
    $('f-receipt').hidden = isOdo; $('f-odo').hidden = !isOdo; $('more').hidden = isOdo; $('f-date').hidden = isOdo;
    renderCats(); renderShots(); refreshSend(); renderWhere();
  }
  $('amt').addEventListener('input', (e) => { const d = digits(e.target.value).slice(0, 9); e.target.value = d ? won(d) : ''; refreshMore(); });
  // 접힌 칸에 적은 것이 있으면 제목에 "적음" 표시 (모르고 보내지 않게)
  function refreshMore() { $('more-filled').textContent = ($('amt').value || $('memo').value.trim()) ? '적음' : ''; }
  $('memo').addEventListener('input', refreshMore);
  ['odo-s', 'odo-e'].forEach(id => $(id).addEventListener('input', (e) => { e.target.value = digits(e.target.value).slice(0, 7); }));
  function resetForm() {
    st.shots.forEach(s => s && URL.revokeObjectURL(s.url));
    st.shots = [null, null];
    ['amt', 'memo', 'odo-s', 'odo-e'].forEach(id => { $(id).value = ''; });
    $('date').value = today(); $('odo-date').value = today();
    $('more').open = false; refreshMore();
    setCat('');
  }
  function refreshSend() {
    const hasPhoto = st.shots.some(Boolean);
    let why = '';
    if (!CFG.clientId) why = '관리자 설정 전이라 보낼 수 없습니다.';
    else if (!hasPhoto && !st.cat) why = '사진을 찍고 비목을 고르세요.';
    else if (!hasPhoto) why = '사진을 찍으세요.';
    else if (!st.cat) why = '비목을 고르세요.';
    $('send-steps').querySelector('[data-step=photo]').dataset.done = hasPhoto ? '1' : '';
    $('send-steps').querySelector('[data-step=cat]').dataset.done = st.cat ? '1' : '';
    $('send').disabled = !!why || st.busy;
    $('send-why').textContent = why;
  }
  function renderWhere() {
    const email = lsGet(LS.email, '');
    const pc = lsGet(LS.pc, '');
    $('where').textContent = '저장 위치: ' + (email ? email + ' 의 ' : '') + '구글 드라이브 › 내 드라이브 › ' + CFG.folderName + '. ' +
      (pc ? 'PC 정산 프로그램은 ' + pc + ' 계정입니다. 같은 계정으로 보내야 PC에 들어갑니다.' : 'PC 정산 프로그램도 같은 구글 계정으로 연결해야 수신함에 들어옵니다.');
    const a = $('acct');
    a.textContent = email || '구글 연결';
    a.dataset.on = email && st.token ? '1' : '0';
  }

  let toastTimer = 0;
  function say(kind, msg) {
    const s = $('status');
    clearTimeout(toastTimer);
    if (!msg) { s.hidden = true; return; }
    s.className = kind === 'sent' ? 'ok stamp' : kind; s.textContent = msg; s.hidden = false;
    if (kind === 'ok' || kind === 'sent') toastTimer = setTimeout(() => { s.hidden = true; }, 3500);
  }

  // ---------------- 구글 로그인 (토큰만, 서버 없음) ----------------
  let tokenClient = null, pending = null;
  function loadGis() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = () => res(); s.onerror = () => rej(new Error('구글 로그인 화면을 불러오지 못했습니다. 인터넷 연결을 확인하세요.'));
      document.head.appendChild(s);
    });
  }
  function initClient() {
    if (tokenClient || !CFG.clientId || !(window.google && google.accounts && google.accounts.oauth2)) return;
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CFG.clientId, scope: SCOPE,
      callback: (r) => {
        const p = pending; pending = null;
        if (!r || r.error || !r.access_token) { if (p) p.rej(new Error('구글 연결을 하지 못했습니다' + (r && r.error ? ' (' + r.error + ')' : ''))); return; }
        st.token = r.access_token; st.who = ''; st.tokenExp = Date.now() + (Number(r.expires_in) || 3600) * 1000;
        lsSet(LS.consented, true);
        if (p) p.res(st.token);
      },
      error_callback: (e) => {
        const p = pending; pending = null;
        if (p) p.rej(new Error(e && e.type === 'popup_closed' ? '구글 연결 창을 닫았습니다.' : e && e.type === 'popup_failed_to_open' ? '구글 연결 창이 막혔습니다. 팝업 차단을 풀고 다시 누르세요.' : '구글 연결을 하지 못했습니다.'));
      }
    });
  }
  const tokenOk = () => st.token && Date.now() < st.tokenExp - 60000;
  // 버튼을 누른 그 순간(같은 틱)에 불러야 팝업이 막히지 않는다
  function ensureToken(selectAccount) {
    if (tokenOk() && !selectAccount) return Promise.resolve(st.token);
    initClient();
    if (!tokenClient) return Promise.reject(new Error(CFG.clientId ? '구글 로그인 화면을 아직 불러오는 중입니다. 잠시 뒤 다시 누르세요.' : '관리자 설정 전입니다.'));
    if (pending) return pending.p;
    let res, rej; const p = new Promise((a, b) => { res = a; rej = b; });
    pending = { p, res, rej };
    const opt = { prompt: selectAccount ? 'select_account' : (lsGet(LS.consented, false) ? '' : 'consent') };
    const hint = lsGet(LS.email, '') || lsGet(LS.pc, '');   // 늘 쓰던 계정, 처음이면 PC 계정
    if (hint && !selectAccount) opt.login_hint = hint;   // 늘 쓰던 계정으로
    tokenClient.requestAccessToken(opt);
    return p;
  }
  // 새로 받은 연결이 어느 계정인지 올리기 전에 꼭 확인한다 (확인 못 하면 보내지 않음).
  // 늘 쓰던 계정과 다르고 보낼 영수증이 남아 있으면 먼저 묻는다.
  async function verifyAccount() {
    if (st.who && st.who === lsGet(LS.email, '')) return st.who;
    let e = '';
    try { const j = await call('GET', '/oauth2/v3/userinfo'); e = String((j && j.email) || '').slice(0, 120); }
    catch (er) { if (er.offline || er.status === 401) throw er; }
    if (!e) throw new Error('어느 구글 계정인지 확인하지 못해 보내지 않았습니다. 잠시 뒤 다시 누르세요.');
    // QR 로 연 경우: PC 정산 프로그램 계정과 다르면 먼저 묻는다 (예라고 한 계정은 다시 묻지 않음)
    const pc = lsGet(LS.pc, '');
    if (pc && e !== pc && lsGet(LS.pcOk, '') !== e) {
      if (!window.confirm('PC는 ' + pc + ' 계정입니다.\n지금 연결된 계정: ' + e + '\n\n같은 계정이어야 PC 수신함에 들어갑니다. 그래도 ' + e + ' 의 드라이브로 보낼까요?')) {
        st.token = ''; st.who = '';
        throw new Error('보내기를 멈췄습니다. PC와 같은 계정(' + pc + ')으로 다시 연결하세요. 영수증은 이 폰에 남아 있습니다.');
      }
      lsSet(LS.pcOk, e);
    }
    const old = lsGet(LS.email, '');
    if (old && e !== old) {
      let n = 0; try { n = (await qAll()).length; } catch (er) {}
      if (n && !window.confirm('연결된 계정이 바뀌었습니다.\n이전: ' + old + '\n지금: ' + e + '\n\n남은 영수증 ' + n + '건을 지금 계정(' + e + ')의 드라이브로 보낼까요?')) {
        st.token = ''; st.who = '';
        throw new Error('보내기를 멈췄습니다. 오른쪽 위 계정 단추로 원래 계정에 다시 연결하세요.');
      }
    }
    if (e !== old) { lsSet(LS.email, e); lsSet(LS.folders, {}); }
    st.who = e; renderWhere();
    return e;
  }

  // ---------------- 구글 드라이브 ----------------
  class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
  async function call(method, path, body, headers) {
    let r;
    try { r = await fetch(API + path, { method, body, headers: Object.assign({ Authorization: 'Bearer ' + st.token }, headers || {}) }); }
    catch (e) { const er = new Error('인터넷 연결이 없습니다. 연결되면 다시 보냅니다.'); er.offline = true; throw er; }
    if (r.status === 401) { st.token = ''; throw new HttpError(401, '구글 연결이 끝났습니다. [지금 보내기]를 눌러 다시 연결하세요.'); }
    if (!r.ok) {
      let m = ''; try { m = ((await r.json()).error || {}).message || ''; } catch (e) {}
      throw new HttpError(r.status, '구글 드라이브 오류 ' + r.status + (m ? ': ' + m.slice(0, 80) : ''));
    }
    return r.status === 204 ? null : r.json();
  }
  const q = (s) => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  async function findOrMakeFolder(name, parent) {
    const query = 'name = ' + q(name) + " and mimeType = '" + FOLDER_MIME + "' and " + q(parent) + ' in parents and trashed = false';
    const j = await call('GET', '/drive/v3/files?spaces=drive&pageSize=5&fields=files(id,name)&q=' + encodeURIComponent(query));
    if (j && j.files && j.files.length) return j.files[0].id;
    const made = await call('POST', '/drive/v3/files?fields=id', JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] }), { 'Content-Type': 'application/json; charset=UTF-8' });
    return made.id;
  }
  // 폴더 id 는 계정마다 기억. 지워졌으면(404) 다시 찾는다
  async function rootFolder(fresh) {
    const email = lsGet(LS.email, '') || '_';
    const all = lsGet(LS.folders, {}); const f = all[email] || {};
    if (fresh) delete f.root;
    if (!f.root) f.root = await findOrMakeFolder(CFG.folderName, 'root');
    all[email] = f; lsSet(LS.folders, all);
    return f.root;
  }
  async function upload(name, blob, mime, parent, mtime) {
    const b = 'pw' + rand() + rand() + rand();
    const meta = { name, parents: [parent], modifiedTime: new Date(mtime).toISOString() };
    const body = new Blob(['--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n--' + b + '\r\nContent-Type: ' + mime + '\r\n\r\n', blob, '\r\n--' + b + '--\r\n']);
    return call('POST', '/upload/drive/v3/files?uploadType=multipart&fields=id', body, { 'Content-Type': 'multipart/related; boundary=' + b });
  }

  // ---------------- 보낼 목록 (기기 안 IndexedDB) ----------------
  let dbp = null;
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open('phone-receipts', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('queue', { keyPath: 'id' });
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function qdo(mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const tx = d.transaction('queue', mode), s = tx.objectStore('queue');
      const r = fn(s); tx.oncomplete = () => res(r && r.result); tx.onerror = () => rej(tx.error);
    });
  }
  const qAll = () => qdo('readonly', s => s.getAll());
  const qPut = (item) => qdo('readwrite', s => s.put(item));
  const qDel = (id) => qdo('readwrite', s => s.delete(id));

  // 폼 → 보낼 항목 (파일 이름은 PC 수신함 규칙에 맞게: 영문·숫자·_ 와 날짜)
  function buildItem() {
    const now = new Date(), base = (st.cat === ODO ? 'ODO_' : 'IMG_') + stamp(now) + '_' + rand();
    const files = [];
    const odo = st.cat === ODO;
    const shots = odo ? st.shots.slice(0, 2) : [st.shots[0]];
    const sides = odo ? ['a', 'b'] : [''];
    let side = null;
    if (odo) {
      const s = digits($('odo-s').value), e = digits($('odo-e').value), car = $('car').value.trim().slice(0, 40), date = $('odo-date').value;
      side = { v: 1, src: 'phone', cat: ODO, date };
      if (s) side.odoStart = Number(s);
      if (e) side.odoEnd = Number(e);
      if (car) side.car = car;
    } else {
      const a = digits($('amt').value), memo = $('memo').value.trim().slice(0, 80);
      side = { v: 1, src: 'phone', cat: st.cat, date: $('date').value, amt: a ? Number(a) : 0, desc: memo };
    }
    let first = true;
    shots.forEach((s, i) => {
      if (!s) return;
      const nm = base + (sides[i] ? '_' + sides[i] : '');
      // json 을 먼저 올린다: PC 가 사진을 볼 때 내용(비목)이 이미 있도록
      if (first) { files.push({ name: nm + '.json', blob: new Blob([JSON.stringify(side)], { type: 'application/json' }), mime: 'application/json', mtime: now.getTime() + i * 1000 }); first = false; }
      files.push({ name: nm + '.jpg', blob: s.blob, mime: 'image/jpeg', mtime: now.getTime() + i * 1000 });
    });
    const label = odo ? [side.odoStart != null ? side.odoStart + 'km' : '', side.odoEnd != null ? '→ ' + side.odoEnd + 'km' : '', side.car || ''].filter(Boolean).join(' ') || '사진 ' + files.filter(f => f.mime === 'image/jpeg').length + '장'
      : [side.amt ? won(side.amt) + '원' : '금액은 PC에서', side.desc].filter(Boolean).join(' · ');
    return { id: base, cat: st.cat, files, label, t: now.getTime(), done: 0 };
  }

  function addSent(item, ok) {
    const list = lsGet(LS.sent, []).filter(x => x.id !== item.id);
    list.unshift({ id: item.id, cat: item.cat, label: item.label, t: item.t, ok });
    lsSet(LS.sent, list.slice(0, 20));
    renderSent();
  }
  function renderSent() {
    const ul = $('sent'); ul.textContent = '';
    const list = lsGet(LS.sent, []);
    $('sent-empty').hidden = list.length > 0;
    list.forEach(x => {
      const li = document.createElement('li');
      const d = new Date(x.t);
      const c = document.createElement('span'); c.className = 'c'; c.textContent = x.cat;
      const t = document.createElement('span'); t.className = 'd'; t.textContent = (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + '  ' + (x.label || '');
      const s = document.createElement('span'); s.className = 's ' + (x.ok ? 'ok' : 'wait'); s.textContent = x.ok ? '저장됨' : '보내기 대기';
      li.append(c, t, s); ul.appendChild(li);
    });
  }
  async function refreshQueue() {
    let n = 0; try { n = (await qAll()).length; } catch (e) {}
    $('queue-bn').hidden = !n;
    $('queue-txt').textContent = '아직 드라이브에 못 보낸 영수증 ' + n + '건이 이 폰에 있습니다.';
    return n;
  }

  // 대기 중인 항목을 차례로 보낸다. 파일 단위로 진행을 기억해 중간에 끊겨도 이어서 보낸다.
  let running = false;
  async function flush() {
    if (running) return; running = true;
    try {
      const items = (await qAll()).sort((a, b) => a.t - b.t);
      for (const it of items) {
        say('busy', it.cat + ' 보내는 중…');
        await verifyAccount();
        let parent = await rootFolder(false);
        let refound = false;
        while (it.done < it.files.length) {
          const f = it.files[it.done];
          try { await upload(f.name, f.blob, f.mime, parent, f.mtime); }
          catch (e) {
            if (e.status === 404 && !refound) { refound = true; parent = await rootFolder(true); continue; }   // 폴더를 지웠으면 한 번 다시 만든다
            throw e;
          }
          it.done++; await qPut(it);
        }
        await qDel(it.id);
        addSent(it, true);
        say('sent', '보냄 ✓  ' + it.cat + ' ' + it.label + ' — 드라이브에 저장했습니다.');
      }
    } catch (e) {
      say('bad', e.message || String(e));
    } finally {
      running = false; await refreshQueue(); renderWhere();
    }
  }

  // ---------------- 버튼 ----------------
  $('send').onclick = async () => {
    if ($('send').disabled) return;
    const tok = ensureToken(false);           // 같은 틱에서 연결 창을 연다
    tok.catch(() => {});
    const item = buildItem();
    st.busy = true; refreshSend();
    try {
      await qPut(item);                         // 먼저 폰 안에 저장 (끊겨도 잃지 않음)
      addSent(item, false);
      resetForm();
      await tok;
      await flush();
    } catch (e) {
      say('bad', (e.message || String(e)) + ' 영수증은 이 폰에 남아 있습니다.');
      refreshQueue();
    } finally { st.busy = false; refreshSend(); }
  };
  $('queue-go').onclick = async () => {
    try { const tok = ensureToken(false); tok.catch(() => {}); await tok; await flush(); } catch (e) { say('bad', e.message || String(e)); }
  };
  $('acct').onclick = async () => {
    try { const t = ensureToken(!!lsGet(LS.email, '') && tokenOk()); await t; await verifyAccount(); say('ok', '구글 드라이브에 연결했습니다.'); }
    catch (e) { say('bad', e.message || String(e)); }
  };
  window.addEventListener('online', () => { if (tokenOk()) flush(); else refreshQueue(); });

  // QR 주소의 #pc=이메일: PC 정산 프로그램 계정을 기억하고 주소에서 지운다
  function readPcHint() {
    const m = /(?:^#|&)pc=([^&]+)/.exec(location.hash || '');
    if (!m) return;
    let e = ''; try { e = decodeURIComponent(m[1]).trim().slice(0, 120); } catch (er) {}
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) { if (e !== lsGet(LS.pc, '')) { lsSet(LS.pc, e); lsSet(LS.pcOk, ''); } }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (er) {}
    renderWhere();
  }
  window.addEventListener('hashchange', readPcHint);

  // ---------------- 시작 ----------------
  $('no-cfg').hidden = !!CFG.clientId;
  $('date').value = today(); $('odo-date').value = today();
  readPcHint();
  renderCats(); renderShots(); refreshSend(); renderSent(); renderWhere(); refreshQueue();
  if (CFG.clientId) loadGis().then(initClient).catch((e) => say('bad', e.message));
})();
