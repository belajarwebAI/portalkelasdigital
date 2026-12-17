'use strict';
/* ==========================================================================
   PortalKelasDigital Academy — klien SPA
   Prinsip gas-instant-ux:
   1) Seluruh view dirender di klien dari state → navigasi 0 ms (tanpa RTT).
   2) Optimistic UI + localStorage: aksi langsung tampak, sinkron di latar (outbox).
   3) Stale-while-revalidate: data cache lokal tampil seketika, bootstrap menyegarkan.
   4) Server hanya API batch (apiBootstrap 1x, apiSinkron batch).
   Metode GAS-PRO-API: frontend statis (GitHub Pages) + backend GAS REST JSON murni.
   Komunikasi = fetch() POST text/plain (tanpa preflight CORS); tanpa HtmlService.
   Skala (gas-scale-turbo): dedupe request in-flight, epoch tulis, retry baca, etag
   bootstrap, polling adaptif, ping pemanasan, telemetri ms/v dari server.
   ========================================================================== */

const ACT = {};                    // registri aksi (delegasi event data-act)
// ---------- Utilitas dasar ----------
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = (v) => String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (n, cls) => `<svg class="i ${cls || ''}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const rp = (n) => 'Rp' + Number(n || 0).toLocaleString('id-ID');
const num = (v, d) => { const n = Number(v); return isFinite(n) ? n : (d === undefined ? 0 : d); };
const ini = (nm) => String(nm || '?').trim().split(/\s+/).slice(0, 2).map((s) => s[0]).join('').toUpperCase() || '?';
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const todayStr = (d) => { d = d || new Date(); const p = (n) => ('0' + n).slice(-2); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); };
const fmtJam = (m) => { const j = m / 60; if (j === 0) return '0j'; return (Math.round(j * 10) / 10).toString().replace('.', ',') + 'j'; };
const fmtDur = (m) => { m = Math.round(m); const j = Math.floor(m / 60), s = m % 60; return j ? (s ? j + 'j ' + s + 'm' : j + 'j') : s + 'm'; };
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const fmtTgl = (iso) => { if (!iso) return '—'; const d = new Date(iso); if (isNaN(d)) return '—'; return d.getDate() + ' ' + BULAN[d.getMonth()] + ' ' + d.getFullYear(); };
const ago = (iso) => {
  if (!iso) return 'belum pernah';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (isNaN(s)) return '—';
  if (s < 60) return 'baru saja';
  if (s < 3600) return Math.floor(s / 60) + ' menit lalu';
  if (s < 86400) return Math.floor(s / 3600) + ' jam lalu';
  if (s < 172800) return 'Kemarin';
  if (s < 2592000) return Math.floor(s / 86400) + ' hari lalu';
  return fmtTgl(iso);
};
const hash = (s) => { let h = 0; s = String(s || ''); for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; };
const gcls = (k) => 'g' + (1 + (hash(k) % 6));
const tagList = (t) => String(t || '').split(',').map((s) => s.trim()).filter(Boolean);
const IS_TOUCH = 'ontouchstart' in window;

// ---------- Penyimpanan lokal (aman bila diblokir) ----------
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* abaikan */ } }
};

// ---------- State global (hanya di memori + cache lokal) ----------
const S = {
  token: null, role: null, nama: '', mode: 'auto', d: null, view: null, params: {}, stack: [],
  ui: { q: '', filter: { kat: '', harga: '', rating: 0 }, kelasTab: 'saya', rentang: 'mingguan', statTab: 'jam', crm: { q: '', status: '', tag: '', prog: '', page: 1, sort: 'aktif', dir: 'desc', sel: {} }, detail: {}, tplSel: null, setTab: 'umum', notifTab: 'tpl', pt: {} },
  outbox: [], flushing: false, timer: null, online: navigator.onLine !== false, pwaPrompt: null, booted: false
};

// ---------- Lapisan API: fetch() ke GAS REST murni ----------
const GAS_OK = typeof GAS_URL === 'string' && /^https:\/\/script\.google\.com\/macros\/s\/[^/\s]+\/exec$/.test(GAS_URL) && GAS_URL.indexOf('GANTI') < 0;
const _inflight = {};
let _writeEpoch = 0;
const API_BACA = /^(apiBootstrap|apiConfigPublik|apiDetailMember)$/;
const tunda = (ms) => new Promise((r) => setTimeout(r, ms));

/** Baca → dedupe in-flight (permintaan kembar menumpang promise yang sama). Tulis → naikkan epoch. */
function api(fn, ...args) {
  if (!API_BACA.test(fn)) { _writeEpoch++; return apiRun(fn, args, false); }
  const k = _writeEpoch + '|' + fn + '|' + JSON.stringify(args);
  if (_inflight[k]) return _inflight[k];
  const p = apiRun(fn, args, true);
  _inflight[k] = p;
  const bersih = () => { delete _inflight[k]; };
  p.then(bersih, bersih);
  return p;
}
async function apiRun(fn, args, bolehUlang) {
  if (!GAS_OK) throw Object.assign(new Error('Alamat backend belum diatur. Isi GAS_URL di js/config.js.'), { code: 'CONFIG' });
  let gagal;
  for (let i = 0; i < (bolehUlang ? 2 : 1); i++) {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 45000); const t0 = Date.now();
    try {
      // WAJIB text/plain agar tidak memicu preflight CORS yang ditolak GAS
      const r = await fetch(GAS_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: fn, data: args }), signal: ctl.signal });
      clearTimeout(to);
      const res = await r.json();
      S.lastMs = res.ms; S.lastV = res.v; S.lastRtt = Date.now() - t0;
      if (res && res.success) return res.data;
      const e = Object.assign(new Error((res && res.message) || 'Terjadi kesalahan.'), { code: (res && res.code) || 'ERR' });
      if (e.code === 'AUTH' && S.token) handleAuthFail(e.message);
      throw e;
    } catch (err) {
      clearTimeout(to);
      if (err && err.code) throw err;
      gagal = Object.assign(new Error(err && err.name === 'AbortError' ? 'Server terlalu lama merespons. Coba lagi.' : 'Koneksi ke server gagal.'), { code: 'NET' });
      if (i === 0 && bolehUlang) await tunda(700);
    }
  }
  throw gagal;
}

// ---------- Toast ----------
function toast(msg, type) {
  const host = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + (type || 'info');
  el.setAttribute('role', type === 'err' ? 'alert' : 'status');
  el.innerHTML = ic(type === 'err' ? 'alert' : type === 'ok' ? 'checkc' : 'info') + '<span>' + esc(msg) + '</span>';
  host.appendChild(el);
  while (host.children.length > 3) host.firstChild.remove();
  setTimeout(() => { el.style.transition = 'opacity 200ms'; el.style.opacity = '0'; setTimeout(() => el.remove(), 220); }, type === 'err' ? 5000 : 2800);
}
const errMsg = (e) => (e && e.message) || 'Terjadi kesalahan.';

// ---------- Modal / dialog (tanpa alert/confirm/prompt bawaan) ----------
let _lastFocus = null;
function openModal(html, opt) {
  opt = opt || {};
  closeModal(true);
  _lastFocus = document.activeElement;
  const host = $('#overlayHost');
  host.innerHTML = `<div class="overlay" data-act="overlayClick"><div class="modal ${opt.wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(opt.label || 'Dialog')}">${html}</div></div>`;
  const first = $('.modal input:not([type=hidden]):not([type=file]), .modal textarea, .modal select, .modal .btn', host);
  setTimeout(() => { if (first && !IS_TOUCH) first.focus(); }, 30);
}
function closeModal(silent) {
  const host = $('#overlayHost');
  if (!host.firstChild) return;
  if (S.blobUrl) { try { URL.revokeObjectURL(S.blobUrl); } catch (e) { /* abaikan */ } S.blobUrl = null; }
  host.innerHTML = '';
  if (!silent && _lastFocus && _lastFocus.focus) { try { _lastFocus.focus(); } catch (e) { /* abaikan */ } }
}
function confirmBox(o) {
  return new Promise((resolve) => {
    openModal(`<div class="modal-head"><h2>${esc(o.title || 'Konfirmasi')}</h2></div>
      <p class="muted">${esc(o.text || '')}</p>
      <div class="modal-foot"><button class="btn ghost" data-act="dlgNo">${esc(o.cancel || 'Batal')}</button><button class="btn ${o.danger ? 'danger' : ''}" data-act="dlgYes">${esc(o.ok || 'Ya, lanjutkan')}</button></div>`, { label: o.title });
    S.dlg = (v) => { S.dlg = null; closeModal(); resolve(v); };
  });
}
function formData(root) {
  const o = {};
  $$('[name]', root).forEach((el) => {
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; }
    else o[el.name] = el.value;
  });
  return o;
}
function setBusy(btn, on) {
  if (!btn) return;
  if (on) { btn.dataset.html = btn.innerHTML; btn.classList.add('loading'); btn.innerHTML = '<span class="spin"></span> Memproses…'; }
  else { btn.classList.remove('loading'); if (btn.dataset.html !== undefined) btn.innerHTML = btn.dataset.html; }
}
function skeletonView(n) {
  let h = '<div class="stack">';
  for (let i = 0; i < (n || 3); i++) h += '<div class="skeleton" style="height:' + (i ? 120 : 150) + 'px"></div>';
  return h + '</div>';
}

// ---------- Tema (light/dark) ----------
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  const m = $('meta[name=theme-color]'); if (m) m.content = t === 'dark' ? '#0F0B1E' : '#7C4DFF';
  LS.set('pkd_theme', t);
}
function toggleTheme() { applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'); renderChrome(); }

// ==========================================================================
//  OUTBOX — Optimistic UI: aksi member langsung tampil, sinkron di latar
// ==========================================================================
function loadOutbox() { S.outbox = LS.get('pkd_ob', []); }
function saveOutbox() { LS.set('pkd_ob', S.outbox); }
function queueOp(op) {
  op.ts = Date.now();
  S.outbox.push(op); saveOutbox();
  scheduleFlush(op.t === 'selesai' ? 150 : 900);
}
function scheduleFlush(ms) { clearTimeout(S.flushT); S.flushT = setTimeout(flushOutbox, ms || 500); }
async function flushOutbox() {
  if (S.flushing || !S.outbox.length || !S.token || !S.online) return;
  S.flushing = true;
  const batch = S.outbox.slice(0, 60);
  try {
    const r = await api('apiSinkron', S.token, batch.map(({ t, m, mn, c, on, ids, tgl }) => ({ t, m, mn, c, on, ids, tgl })));
    S.outbox = S.outbox.slice(batch.length); saveOutbox(); S.retry = 0;
    if (r) {
      if (r.me && S.d && S.d.me) { S.d.me.skor = r.me.skor; S.d.me.streak = r.me.streak; }
      if (r.buka && S.d) {
        let ubah = false;
        S.d.materi.forEach((m) => { if (r.buka[m.id] && m.src !== r.buka[m.id]) { m.src = r.buka[m.id]; ubah = true; } });
        if (ubah && S.view === 'player') render(true);
      }
      if (r.ditolak && r.ditolak.length) {
        r.ditolak.forEach((id) => { if (S.d.selesai) delete S.d.selesai[id]; });
        toast('Sebagian modul ditolak server (terkunci / tanpa akses).', 'err'); render(true);
      }
      cacheBoot();
    }
    if (S.outbox.length) scheduleFlush(300);
  } catch (e) {
    S.retry = (S.retry || 0) + 1;
    if (e.code === 'FORBIDDEN' || e.code === 'NOMEMBER') { S.outbox = S.outbox.slice(batch.length); saveOutbox(); }
    else scheduleFlush(Math.min(60000, 4000 * Math.pow(2, S.retry)));
  } finally { S.flushing = false; }
}
function flushStudy() {
  const t = S.timer;
  if (!t) return;
  S.timer = null;
  const mn = Math.round((Date.now() - t.t0) / 60000);
  if (mn >= 1) {
    const ms = Math.min(mn, 180);
    queueOp({ t: 'belajar', m: t.mid, mn: ms, tgl: todayStr() });
    if (S.d && S.d.hari) { const k = todayStr(); S.d.hari[k] = (S.d.hari[k] || 0) + ms; S.d.menit = (S.d.menit || 0) + ms; }
  }
}

// ==========================================================================
//  CACHE BOOTSTRAP (stale-while-revalidate)
// ==========================================================================
const bootKey = () => 'pkd_boot_' + (S.mode === 'member' ? 'm' : 'a');
function cacheBoot() { if (S.d) { if (!LS.set(bootKey(), { at: Date.now(), d: S.d })) LS.del(bootKey()); } }
function applyPending(d) {
  if (!d || d.peran !== 'member') return d;
  S.outbox.forEach((op) => {
    if (op.t === 'selesai') { d.selesai[op.m] = d.selesai[op.m] || new Date(op.ts).toISOString(); }
    if (op.t === 'bookmark') { const i = d.bookmark.indexOf(op.c); if (op.on && i < 0) d.bookmark.push(op.c); if (!op.on && i >= 0) d.bookmark.splice(i, 1); }
    if (op.t === 'baca') d.notif.forEach((n) => { if (op.ids.indexOf('ALL') >= 0 || op.ids.indexOf(n.id) >= 0) n.b = true; });
  });
  return d;
}
async function loadBoot(opt) {
  opt = opt || {};
  const modeArg = S.mode === 'member' ? 'member' : '';
  const et = opt.pakaiEtag && S.d && S.d.etag ? S.d.etag : '';
  const d = await api('apiBootstrap', S.token, modeArg, et);
  if (d && d.unchanged) { S.d.etag = d.etag; return null; }       // belum berubah: tanpa render ulang
  S.d = applyPending(d);
  S.role = d.peran;
  cacheBoot();
  return d;
}

// ==========================================================================
//  ROUTER SPA (tanpa reload / tanpa ubah URL — aman di iframe)
// ==========================================================================
const VIEWS = {};                    // diisi modul member & admin
const TITLES = {};
function isAdminUI() { return S.d && S.d.peran !== 'member'; }
function defaultView() { return isAdminUI() ? 'a_dash' : 'home'; }

function go(view, params, opt) {
  opt = opt || {};
  if (S.view === 'player' && view !== 'player') flushStudy();
  closeMenus();
  if (!VIEWS[view]) view = defaultView();
  if (S.view && !opt.replace && !opt.noStack) S.stack.push({ view: S.view, params: S.params, top: $('#view').scrollTop });
  if (S.stack.length > 40) S.stack.shift();
  S.view = view; S.params = params || {};
  try { if (!opt.noPush) history.pushState({ pkd: 1 }, ''); } catch (e) { /* abaikan */ }
  render(false);
  updateActiveNav();
}
function back() {
  if (S.view === 'player') flushStudy();
  const p = S.stack.pop();
  if (!p) { S.view = defaultView(); S.params = {}; render(false); updateActiveNav(); return; }
  S.view = p.view; S.params = p.params;
  render(false); $('#view').scrollTop = p.top || 0; updateActiveNav();
}
window.addEventListener('popstate', () => { if (S.booted && S.stack.length) back(); });

function render(keepScroll) {
  if (!S.d) return;
  const v = $('#view');
  const top = v.scrollTop;
  const fn = VIEWS[S.view];
  let html;
  try { html = fn(S.params); } catch (e) { console.error(e); html = '<div class="empty"><h3>Terjadi kesalahan tampilan</h3><p>' + esc(e.message) + '</p></div>'; }
  v.innerHTML = html;
  if (!keepScroll) { v.scrollTop = 0; v.classList.remove('view-enter'); void v.offsetWidth; v.classList.add('view-enter'); }
  else v.scrollTop = top;
  requestAnimationFrame(animateRings);
  if (AFTER[S.view]) { try { AFTER[S.view](S.params); } catch (e) { console.error(e); } }
}
const AFTER = {};
function animateRings() {
  $$('.ring .bar[data-off]').forEach((b) => { b.style.strokeDashoffset = b.dataset.off; });
}
function setTitle(t) { const el = $('#pageTitle'); if (el) el.textContent = t || ''; }

// ---------- Navigasi (sidebar & bottom nav) ----------
function navDef() {
  if (isAdminUI()) {
    const adm = S.d.peran === 'admin';
    const n = [['a_dash', 'grid', 'Dashboard'], ['a_kursus', 'book', 'Kursus', adm], ['a_crm', 'users', 'CRM Member'], ['a_notif', 'bell', 'Notifikasi'], ['a_setelan', 'settings', 'Pengaturan', adm]];
    return n.filter((x) => x[3] === undefined || x[3]);
  }
  return [['home', 'home', 'Beranda'], ['kelas', 'book', 'Kelas'], ['alur', 'route', 'Learning Path'], ['notif', 'bell', 'Notifikasi'], ['profil', 'user', 'Profil'], ['pesan', 'msg', 'Pesan'], ['setelan', 'settings', 'Pengaturan']];
}
const unreadCount = () => (S.d && S.d.notif ? S.d.notif.filter((n) => !n.b).length : 0);
function navOwner(v) {
  const m = { kursus: 'kelas', player: 'kelas', a_kursus_edit: 'a_kursus', a_crm_profil: 'a_crm' };
  return m[v] || v;
}
function renderChrome() {
  if (!S.d) return;
  const admin = isAdminUI();
  const app = $('#app');
  app.classList.toggle('admin', admin);
  if (S.d.cfg && S.d.cfg.APP_NAME) document.title = S.d.cfg.APP_NAME;
  const nav = navDef();
  const badge = (key) => (key === 'notif' && unreadCount() ? `<span class="badge-dot" id="navBadge">${unreadCount() > 9 ? '9+' : unreadCount()}</span>` : '');
  const staffMem = admin && S.d.saya && S.d.saya.punyaMember;
  const brandName = esc((S.d.cfg && S.d.cfg.INSTITUSI) || 'PortalKelasDigital');

  $('#sidebar').innerHTML = `
    <div class="brand"><div class="logo-mark sm" aria-hidden="true">PK</div><div class="bt"><b>${brandName}</b><span>${admin ? 'Admin Akademi' : 'Academy'}</span></div></div>
    <nav class="nav" aria-label="Menu">
      ${nav.map((n) => `<button class="nav-item" data-act="nav" data-v="${n[0]}" data-nav="${n[0]}" aria-label="${n[2]}">${ic(n[1], 'lg')}<span>${n[2]}</span>${badge(n[0])}</button>`).join('')}
      ${staffMem ? `<button class="nav-item" data-act="modeMember" aria-label="Lihat sebagai member">${ic('eye', 'lg')}<span>Mode Member</span></button>` : ''}
      <div class="nav-spacer"></div>
      <button class="nav-item out" data-act="logout" aria-label="Keluar">${ic('logout', 'lg')}<span>Keluar</span></button>
    </nav>`;

  const bn = admin ? nav.slice(0, 5) : [nav[0], nav[1], nav[2], nav[3], nav[4]];
  $('#bottomnav').innerHTML = bn.map((n) => `<button class="bn-item" data-act="nav" data-v="${n[0]}" data-nav="${n[0]}" aria-label="${n[2]}">${ic(n[1])}<span>${n[2].replace('CRM Member', 'CRM').replace('Learning Path', 'Alur')}</span>${badge(n[0])}</button>`).join('');

  const me = admin ? { nama: S.d.saya.nama, foto: '' } : S.d.me;
  const peranLbl = admin ? (S.d.peran === 'admin' ? 'Admin' : 'Marketing') : (S.d.me.staf ? 'Mode Member' : 'Member');
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const menu = `<div class="menu hide" id="avMenu" role="menu">
      <div class="menu-item" style="min-height:0"><div class="grow"><div class="bold ellipsis">${esc(me.nama)}</div><div class="xs muted">${peranLbl}</div></div></div><hr>
      ${admin ? '' : `<button role="menuitem" data-act="nav" data-v="profil">${ic('user', 'sm')} Profil</button>`}
      ${admin && S.d.peran === 'admin' ? `<button role="menuitem" data-act="nav" data-v="a_setelan">${ic('settings', 'sm')} Pengaturan</button>` : ''}
      ${admin ? '' : `<button role="menuitem" data-act="nav" data-v="setelan">${ic('settings', 'sm')} Pengaturan</button>`}
      ${staffMem ? `<button role="menuitem" data-act="modeMember">${ic('eye', 'sm')} Lihat sebagai Member</button>` : ''}
      ${!admin && S.d.me.staf ? `<button role="menuitem" data-act="modeStaf">${ic('shield', 'sm')} Kembali ke Panel Staf</button>` : ''}
      <button role="menuitem" data-act="tema">${ic(dark ? 'sun' : 'moon', 'sm')} ${dark ? 'Mode Terang' : 'Mode Gelap'}</button><hr>
      <button role="menuitem" class="danger" data-act="logout">${ic('logout', 'sm')} Keluar</button></div>`;
  const avatar = `<div class="menu-wrap"><button class="avatar-btn" data-act="menuAvatar" aria-haspopup="menu" aria-expanded="false" aria-label="Menu akun">
      <span class="avatar" ${me.foto ? `style="background-image:url('${esc(me.foto)}')"` : ''}>${me.foto ? '' : esc(ini(me.nama))}</span>${ic('down', 'sm')}</button>${menu}</div>`;

  $('#topbar').innerHTML = `
    <div class="mobile-brand"><div class="logo-mark sm" aria-hidden="true">PK</div></div>
    <div class="page-title"><h1 id="pageTitle" style="font-size:20px;line-height:28px"></h1></div>
    <div class="search">${ic('search')}<input id="q" type="search" placeholder="${admin ? 'Cari member, kursus, atau transaksi…' : 'Cari kelas, topik, atau instruktur'}" aria-label="Pencarian" value="${esc(S.ui.q)}" data-input="cari" autocomplete="off"></div>
    ${admin ? '' : `<button class="icon-btn hide-sm" data-act="filter" aria-label="Filter kelas">${ic('sliders')}</button>`}
    ${admin ? '' : `<button class="icon-btn" data-act="nav" data-v="notif" aria-label="Notifikasi${unreadCount() ? ', ' + unreadCount() + ' belum dibaca' : ''}">${ic('bell')}${unreadCount() ? `<span class="badge-dot" id="topBadge">${unreadCount() > 9 ? '9+' : unreadCount()}</span>` : ''}</button>`}
    ${avatar}`;
  updateActiveNav();
}
function updateActiveNav() {
  const o = navOwner(S.view);
  $$('[data-nav]').forEach((b) => { const on = b.dataset.nav === o; b.classList.toggle('active', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  setTitle(TITLES[S.view] || '');
}
function updateBadges() {
  const n = unreadCount();
  $$('#navBadge, #topBadge').forEach((b) => { if (n) b.textContent = n > 9 ? '9+' : n; else b.remove(); });
  if (n && !$('#navBadge')) renderChrome();
}
function closeMenus() { const m = $('#avMenu'); if (m) { m.classList.add('hide'); const b = $('[data-act=menuAvatar]'); if (b) b.setAttribute('aria-expanded', 'false'); } }

// ==========================================================================
//  AUTENTIKASI / LOGIN
// ==========================================================================
function showScreen(which) {
  $('#splash').classList.add('out');
  $('#login').classList.toggle('hide', which !== 'login');
  $('#app').classList.toggle('hide', which !== 'app');
}
function handleAuthFail(msg) {
  S.token = null; LS.del('pkd_tok'); S.d = null; S.booted = false;
  showScreen('login');
  if (msg) toast(msg, 'err');
}
function doLogout() {
  flushStudy();
  const pending = S.outbox.length;
  if (pending) { try { flushOutbox(); } catch (e) { /* abaikan */ } }
  S.token = null; S.d = null; S.booted = false; S.stack = []; S.view = null; S.mode = 'auto';
  ['pkd_tok', 'pkd_mode', 'pkd_boot_m', 'pkd_boot_a'].forEach(LS.del);
  if (!pending) LS.del('pkd_ob');
  resetLogin();
  showScreen('login');
}
function resetLogin() {
  $('#stepEmail').classList.remove('hide'); $('#stepOtp').classList.add('hide');
  $$('#otpBoxes input').forEach((i) => { i.value = ''; });
  $('#loginSub').textContent = 'Masukkan email Anda untuk menerima kode sekali pakai';
  ['emailErr', 'otpErr'].forEach((id) => $('#' + id).classList.add('hide'));
}
function inlineErr(id, msg) { const el = $('#' + id); el.innerHTML = msg ? ic('alert', 'sm') + esc(msg) : ''; el.classList.toggle('hide', !msg); }

function startResend(sec) {
  clearInterval(S.rsT);
  const btn = $('#btnResend'), info = $('#resendInfo');
  let s = sec;
  btn.disabled = true;
  const tick = () => {
    if (s <= 0) { clearInterval(S.rsT); info.textContent = ''; btn.disabled = false; return; }
    info.textContent = 'Kirim ulang dalam 00:' + ('0' + s).slice(-2); s--;
  };
  tick(); S.rsT = setInterval(tick, 1000);
}
async function kirimKode(isResend) {
  const email = $('#loginEmail').value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { inlineErr('emailErr', 'Masukkan alamat email yang valid.'); $('#loginEmail').classList.add('invalid'); return; }
  $('#loginEmail').classList.remove('invalid'); inlineErr('emailErr', '');
  const btn = isResend ? $('#btnResend') : $('#btnKirimKode');
  setBusy(btn, true);
  try {
    const r = await api('apiMintaOtp', email);
    S.loginEmail = email;
    $('#stepEmail').classList.add('hide'); $('#stepOtp').classList.remove('hide');
    $('#loginSub').textContent = 'Verifikasi sekali pakai';
    $('#otpInfo').textContent = 'Jika ' + email + ' terdaftar, kode 6 digit telah dikirim. Periksa juga folder spam. Kode berlaku 10 menit.';
    $$('#otpBoxes input').forEach((i) => { i.value = ''; }); $('#otpBoxes input').focus();
    inlineErr('otpErr', ''); startResend((r && r.jedaDetik) || 60);
  } catch (e) { setBusy(btn, false); inlineErr(isResend ? 'otpErr' : 'emailErr', errMsg(e)); return; }
  setBusy(btn, false); if (isResend) $('#btnResend').disabled = true;
}
async function verifikasiKode() {
  const kode = $$('#otpBoxes input').map((i) => i.value).join('');
  if (kode.length !== 6) { inlineErr('otpErr', 'Lengkapi 6 digit kode.'); return; }
  const btn = $('#btnMasuk'); setBusy(btn, true);
  try {
    const r = await api('apiVerifikasiOtp', S.loginEmail, kode);
    await sesiMasuk(r);
  } catch (e) { inlineErr('otpErr', errMsg(e)); $$('#otpBoxes input').forEach((i) => { i.value = ''; }); $('#otpBoxes input').focus(); }
  setBusy(btn, false);
}
async function sesiMasuk(r) {
  S.token = r.token; S.nama = r.nama; S.mode = 'auto';
  LS.set('pkd_tok', r.token); LS.del('pkd_mode'); LS.del('pkd_boot_m'); LS.del('pkd_boot_a');
  $('#splash').classList.remove('out');
  try { await loadBoot(); } catch (e) { handleAuthFail(errMsg(e)); return; }
  startApp(true);
}
function wireOtpBoxes() {
  const boxes = $$('#otpBoxes input');
  boxes.forEach((b, i) => {
    b.addEventListener('input', () => {
      b.value = b.value.replace(/\D/g, '').slice(-1);
      if (b.value && i < 5) boxes[i + 1].focus();
      if (boxes.every((x) => x.value)) verifikasiKode();
    });
    b.addEventListener('keydown', (e) => { if (e.key === 'Backspace' && !b.value && i > 0) boxes[i - 1].focus(); if (e.key === 'Enter') verifikasiKode(); });
    b.addEventListener('paste', (e) => {
      const t = ((e.clipboardData || window.clipboardData).getData('text') || '').replace(/\D/g, '').slice(0, 6);
      if (!t) return; e.preventDefault();
      t.split('').forEach((c, k) => { boxes[k].value = c; }); boxes[Math.min(t.length, 5)].focus();
      if (t.length === 6) verifikasiKode();
    });
  });
}
// Google Identity Services (opsional, staf) — token diverifikasi di server
async function loginGoogle() {
  let cid = S.googleId;
  if (cid === undefined) { try { const c = await api('apiConfigPublik'); cid = S.googleId = c.googleClientId || ''; } catch (e) { cid = ''; } }
  if (!cid) { toast('Login Google belum dikonfigurasi. Staf dapat masuk dengan kode OTP ke email yang terdaftar.', 'info'); return; }
  if (!window.google || !google.accounts) {
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.onload = res; s.onerror = rej; document.head.appendChild(s); }).catch(() => null);
  }
  if (!window.google || !google.accounts) { toast('Layanan Google tidak dapat dimuat. Gunakan kode OTP.', 'err'); return; }
  google.accounts.id.initialize({ client_id: cid, callback: async (resp) => { try { await sesiMasuk(await api('apiLoginGoogle', resp.credential)); } catch (e) { toast(errMsg(e), 'err'); } } });
  const host = $('#gBtnHost'); host.classList.remove('hide'); host.innerHTML = '';
  google.accounts.id.renderButton(host, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill' });
}

// ==========================================================================
//  START APLIKASI
// ==========================================================================
function startApp(fresh) {
  S.booted = true; S.stack = []; S.view = null;
  showScreen('app');
  renderChrome();
  const v = fresh || !LS.get('pkd_view') ? defaultView() : defaultView();
  go(v, {}, { noStack: true, replace: true, noPush: false });
  flushOutbox();
}
async function refreshBoot(quiet) {
  if (!S.token || !S.online) return;
  try {
    const baru = await loadBoot({ pakaiEtag: true });
    S.lastRefresh = Date.now();
    if (baru === null) { if (!quiet) toast('Data sudah yang terbaru', 'ok'); return; }
    renderChrome();
    const ae = document.activeElement;
    const typing = ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName) && ae.id !== 'q';
    if (!typing && !$('#overlayHost').firstChild) render(true);
    if (!quiet) toast('Data diperbarui', 'ok');
  } catch (e) { if (!quiet) toast(errMsg(e), 'err'); }
}
async function ganti(mode) {
  flushStudy(); await flushOutbox();
  S.mode = mode; LS.set('pkd_mode', mode);
  const c = LS.get(bootKey());
  $('#splash').classList.remove('out');
  try {
    await loadBoot();
    S.stack = []; S.view = null;
    showScreen('app'); renderChrome(); go(defaultView(), {}, { noStack: true });
  } catch (e) { toast(errMsg(e), 'err'); showScreen('app'); }
}

// ---------- Akses darurat staf (sandi dari setupAksesDarurat) ----------
ACT.daruratBuka = () => { const f = $('#stepDarurat'); f.classList.toggle('hide'); if (!f.classList.contains('hide')) $('#dEmail').focus(); };
ACT.daruratMasuk = async (d, el) => {
  const email = $('#dEmail').value.trim().toLowerCase(), sandi = $('#dSandi').value;
  if (!email || !sandi) { inlineErr('dErr', 'Isi email dan sandi darurat.'); return; }
  inlineErr('dErr', ''); setBusy(el, true);
  try { await sesiMasuk(await api('apiLoginDarurat', email, sandi)); $('#dSandi').value = ''; }
  catch (e) { inlineErr('dErr', errMsg(e)); }
  setBusy(el, false);
};

// ---------- Polling adaptif (scale-turbo): hemat kuota eksekusi ----------
let _lastAct = Date.now();
function startPoll() {
  ['click', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, () => { _lastAct = Date.now(); }, { passive: true }));
  clearInterval(S.pollT);
  S.pollT = setInterval(() => {
    if (document.visibilityState !== 'visible' || !S.token || !S.online || S.outbox.length || S.flushing || !S.booted) return;
    if (isAdminUI()) return;                                         // panel staf: segarkan manual / saat kembali ke tab
    const idle = Date.now() - _lastAct; if (idle > 600000) return;   // diam >10 menit: berhenti
    const jeda = idle < 120000 ? 60000 : 180000;                     // aktif 60 dtk, agak diam 180 dtk
    if (Date.now() - (S.lastRefresh || 0) < jeda) return;
    refreshBoot(true);
  }, 15000);
}

async function init() {
  applyTheme(LS.get('pkd_theme', 'light'));
  if (!GAS_OK) { const w = $('#cfgWarn'); if (w) w.classList.remove('hide'); }
  else { try { fetch(GAS_URL + '?action=ping', { mode: 'no-cors', keepalive: true }).catch(() => {}); } catch (e) { /* abaikan */ } }   // pemanasan GAS saat layar login tampil
  if ('serviceWorker' in navigator) { window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW gagal', e)); }); }
  startPoll();

  loadOutbox();
  wireOtpBoxes();
  window.addEventListener('online', () => { S.online = true; $('#offlineBar').classList.add('hide'); flushOutbox(); refreshBoot(true); });
  window.addEventListener('offline', () => { S.online = false; $('#offlineBar').classList.remove('hide'); });
  window.addEventListener('pagehide', () => { flushStudy(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { flushStudy(); return; }
    if (S.view === 'player' && !S.timer && S.params.mid) S.timer = { mid: S.params.mid, t0: Date.now() };
    if (S.booted && Date.now() - (S.lastRefresh || 0) > (isAdminUI() ? 300000 : 60000)) refreshBoot(true);   // kembali ke tab: segarkan (murah berkat etag)
  });
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.pwaPrompt = e; const h = $('#installHint'); if (h) h.textContent = 'Tip: pasang aplikasi ini di layar utama HP Anda dari menu Pengaturan.'; });
  if (!S.online) $('#offlineBar').classList.remove('hide');

  S.token = LS.get('pkd_tok', null);
  S.mode = LS.get('pkd_mode', 'auto');
  if (!S.token) { showScreen('login'); return; }

  const c = LS.get(bootKey());
  if (c && c.d) {                                   // tampil seketika dari cache lokal
    S.d = applyPending(c.d); S.role = S.d.peran;
    startApp(false);
    refreshBoot(true);
  } else {
    try { await loadBoot(); startApp(true); }
    catch (e) { if (e.code === 'AUTH') { handleAuthFail(); } else { showScreen('login'); toast(errMsg(e), 'err'); } }
  }
}

/* ==========================================================================
   MODUL MEMBER — view & aksi
   ========================================================================== */
const TIPE_LBL = { video: 'Video', dokumen: 'Dokumen', zip: 'Arsip ZIP', link: 'Tautan' };
const TIPE_IC = { video: 'play', dokumen: 'file', zip: 'zip', link: 'link' };

// ---------- Selektor data ----------
const kursusBy = (id) => S.d.kursus.find((c) => c.id === id);
const materiOf = (cid) => S.d.materi.filter((m) => m.c === cid).sort((a, b) => a.u - b.u);
const isDone = (mid) => !!(S.d.selesai && S.d.selesai[mid]);
function lockedMap(cid) {
  const out = {}; let prev = true;
  materiOf(cid).forEach((m) => { out[m.id] = m.w && !prev; prev = isDone(m.id); });
  return out;
}
function progres(cid) {
  const ms = materiOf(cid); const done = ms.filter((m) => isDone(m.id)).length;
  return { done, total: ms.length, pct: ms.length ? Math.round(done * 100 / ms.length) : 0 };
}
function lastMateri(cid) {
  const ms = materiOf(cid); if (!ms.length) return null;
  const lk = lockedMap(cid); const last = LS.get('pkd_last', {})[cid];
  const l = ms.find((m) => m.id === last && !lk[m.id]);
  if (l) return l;
  return ms.find((m) => !isDone(m.id) && !lk[m.id]) || ms[0];
}
function stats() {
  const own = S.d.kursus.filter((c) => c.milik); let sel = 0, prog = 0;
  own.forEach((c) => { const p = progres(c.id); if (p.total && p.done === p.total) sel++; else prog++; });
  const jam = Math.round((S.d.menit || 0) / 60 * 10) / 10;
  return { total: own.length, sel, prog, jam, streak: S.d.me.streak || 0 };
}
function setLast(cid, mid) { const o = LS.get('pkd_last', {}); o[cid] = mid; LS.set('pkd_last', o); }

// ---------- Komponen visual ----------
function ring(pct) {
  pct = Math.max(0, Math.min(100, Math.round(pct)));
  const c = 2 * Math.PI * 22;
  return `<div class="ring" role="img" aria-label="${pct}%"><svg viewBox="0 0 52 52"><circle class="trk" cx="26" cy="26" r="22"/><circle class="bar" cx="26" cy="26" r="22" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${c.toFixed(2)}" data-off="${(c * (1 - pct / 100)).toFixed(2)}"/></svg><div class="pct">${pct}%</div></div>`;
}
function progBar(pct, cls) { return `<div class="bar ${cls || ''}" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="transform:scaleX(${Math.max(0, Math.min(100, pct)) / 100})"></i></div>`; }
function thumbHtml(c, bm) {
  const bg = c.thumb ? `style="background-image:url('${esc(c.thumb)}')"` : '';
  const on = S.d.bookmark.indexOf(c.id) >= 0;
  return `<div class="thumb ${c.thumb ? '' : gcls(c.kat)}" ${bg} role="button" tabindex="0" data-act="bukaKursus" data-id="${esc(c.id)}" aria-label="Buka ${esc(c.judul)}">
    ${c.thumb ? '' : `<span class="glyph" aria-hidden="true">${esc(ini(c.kat))}</span>`}
    ${bm ? `<button class="bm ${on ? 'on' : ''}" data-act="bookmark" data-id="${esc(c.id)}" aria-pressed="${on}" aria-label="${on ? 'Hapus dari tersimpan' : 'Simpan kelas'}">${ic('bookmark', 'sm')}</button>` : ''}
    ${c.milik && !bm ? '<span class="tag-owned">Dimiliki</span>' : ''}</div>`;
}
function avatarIns(c) { return `<span class="avatar sm" ${c.foto ? `style="background-image:url('${esc(c.foto)}')"` : ''}>${c.foto ? '' : esc(ini(c.ins))}</span>`; }
function cardKelas(c, jenis) {
  const rating = `<span class="rating" aria-label="Rating ${c.rating}">${ic('star', 'sm')}${c.rating.toFixed(1)}</span>`;
  let foot;
  if (jenis === 'saya') {
    const p = progres(c.id);
    foot = `${progBar(p.pct)}<div class="ins-row">${avatarIns(c)}<div class="grow"><div class="nm ellipsis">${esc(c.ins)}</div><div class="rl ellipsis">${esc(c.peran)}</div></div>
      <button class="play-btn" data-act="lanjut" data-id="${esc(c.id)}" aria-label="Lanjutkan belajar ${esc(c.judul)}">${ic('play', 'sm fill')}</button></div>`;
  } else {
    foot = `<div class="ins-row">${avatarIns(c)}<div class="nm ellipsis">${esc(c.ins)}</div></div>
      <div class="price-row"><span class="price">${c.harga ? rp(c.harga) : 'Gratis'}</span>${c.milik ? `<button class="btn sm soft" data-act="lanjut" data-id="${esc(c.id)}">Lanjutkan</button>` : `<button class="btn sm" data-act="beli" data-id="${esc(c.id)}">Beli Kelas</button>`}</div>`;
  }
  return `<article class="course-card">${thumbHtml(c, true)}<div class="meta-row"><span class="cat">${esc(c.kat)}</span>${rating}</div>
    <h3 class="clamp2" data-act="bukaKursus" data-id="${esc(c.id)}">${esc(c.judul)}</h3>${foot}</article>`;
}
function emptyArt() {
  return `<svg class="art" viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="14" y="22" width="68" height="52" rx="8"/><path d="M14 36h68"/><circle cx="48" cy="56" r="9"/><path d="M45 56l2.5 2.5L52 53"/></svg>`;
}
function emptyState(judul, teks, btn) {
  return `<div class="empty">${emptyArt()}<h3>${esc(judul)}</h3><p>${esc(teks)}</p>${btn || ''}</div>`;
}
function carousel(id, items) {
  return `<div class="carousel" id="${id}" tabindex="0" aria-label="Daftar kelas, geser untuk melihat lainnya">${items.join('')}</div>`;
}
function sectionHead(judul, carId) {
  return `<div class="section-head"><h2>${esc(judul)}</h2><div class="arrows"><button class="icon-btn plain sm" data-act="scroll" data-t="${carId}" data-dir="-1" aria-label="Geser ke kiri">${ic('left', 'sm')}</button><button class="icon-btn plain sm" data-act="scroll" data-t="${carId}" data-dir="1" aria-label="Geser ke kanan">${ic('right', 'sm')}</button></div></div>`;
}

// ---------- Grafik garis halus (SVG inline, tanpa pustaka) ----------
function lineChart(labels, vals, o) {
  o = o || {};
  const W = 360, H = o.h || 220, pl = 30, pr = 16, pt = 30, pb = 28;
  const n = labels.length;
  let max = o.max || Math.max(1, ...vals);
  if (!o.max) { const step = max <= 5 ? 1 : max <= 10 ? 2 : max <= 50 ? 10 : Math.pow(10, Math.floor(Math.log10(max))); max = Math.ceil(max * 1.1 / step) * step; }
  const ticks = o.ticks || (max <= 6 ? max : 5);
  const xs = (i) => pl + (n === 1 ? (W - pl - pr) / 2 : (W - pl - pr) * i / (n - 1));
  const ys = (v) => pt + (H - pt - pb) * (1 - Math.min(v, max) / max);
  const P = vals.map((v, i) => [xs(i), ys(v)]);
  let d = 'M' + P[0][0] + ',' + P[0][1];
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[i - 1] || P[i], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2] || p2;
    const lo = Math.min(p1[1], p2[1]), hi = Math.max(p1[1], p2[1]);
    const c1y = Math.max(lo, Math.min(hi, p1[1] + (p2[1] - p0[1]) / 6)), c2y = Math.max(lo, Math.min(hi, p2[1] - (p3[1] - p1[1]) / 6));
    d += ` C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)},${c1y.toFixed(1)} ${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(1)},${c2y.toFixed(1)} ${p2[0]},${p2[1]}`;
  }
  let g = '';
  for (let t = 0; t <= ticks; t++) {
    const v = max * t / ticks, y = ys(v);
    g += `<line class="grid" x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}"/><text x="${pl - 6}" y="${y + 3}" text-anchor="end">${(o.fmtY || ((x) => Math.round(x * 10) / 10 + (o.unit || '')))(v)}</text>`;
  }
  const xl = labels.map((l, i) => `<text x="${xs(i)}" y="${H - 8}" text-anchor="middle">${esc(l)}</text>`).join('');
  const area = o.area ? `<path class="area" d="${d} L${P[n - 1][0]},${H - pb} L${P[0][0]},${H - pb} Z"/>` : '';
  const pts = P.map((p, i) => {
    const t = (o.fmt || ((x) => fmtJam(x * 60)))(vals[i]);
    const bw = Math.max(26, t.length * 6.4 + 10);
    const bx = Math.max(2, Math.min(W - bw - 2, p[0] - bw / 2));
    return `<circle class="dot" cx="${p[0]}" cy="${p[1]}" r="4.5"/>` + (o.bubbles === false ? '' : `<g class="bub"><rect x="${bx}" y="${p[1] - 28}" width="${bw}" height="17" rx="7"/><text x="${bx + bw / 2}" y="${p[1] - 16}" text-anchor="middle">${esc(t)}</text></g>`);
  }).join('');
  const rows = labels.map((l, i) => `<tr><th scope="row">${esc(l)}</th><td>${(o.fmt || ((x) => fmtJam(x * 60)))(vals[i])}</td></tr>`).join('');
  const gid = 'gradArea' + (o.gid || '');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.aria || 'Grafik')}" preserveAspectRatio="xMidYMid meet">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7C4DFF" stop-opacity="0.28"/><stop offset="1" stop-color="#7C4DFF" stop-opacity="0"/></linearGradient></defs>
    ${g}${xl}${o.area ? area.replace('url(#gradArea)', 'url(#' + gid + ')') : ''}<path class="line draw" pathLength="1" style="--len:1" d="${d}"/>${pts}</svg>
    <table class="sr-only"><caption>${esc(o.aria || 'Data grafik')}</caption><tbody>${rows}</tbody></table>`;
}
function seriesJam(r, hh) {
  const h = hh || S.d.hari || {}; const now = new Date();
  if (r === 'tahunan') {
    const y = now.getFullYear(); const v = BULAN.map((_, i) => { const p = y + '-' + ('0' + (i + 1)).slice(-2); return Object.keys(h).filter((k) => k.indexOf(p) === 0).reduce((a, k) => a + h[k], 0) / 60; });
    return { labels: BULAN, vals: v };
  }
  if (r === 'bulanan') {
    const y = now.getFullYear(), m = now.getMonth(); const last = new Date(y, m + 1, 0).getDate(); const nw = Math.ceil(last / 7); const labels = [], vals = [];
    for (let w = 0; w < nw; w++) { let s = 0; for (let d = w * 7 + 1; d <= Math.min(last, w * 7 + 7); d++) s += h[todayStr(new Date(y, m, d))] || 0; labels.push('Mg' + (w + 1)); vals.push(s / 60); }
    return { labels, vals };
  }
  const dow = (now.getDay() + 6) % 7; const labels = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min']; const vals = [];
  for (let i = 0; i < 7; i++) { const d = new Date(now); d.setDate(now.getDate() - dow + i); vals.push((h[todayStr(d)] || 0) / 60); }
  return { labels, vals };
}

// ---------- Filter & pencarian kelas ----------
function filterKursus(list) {
  const q = S.ui.q.toLowerCase(), f = S.ui.filter;
  return list.filter((c) => {
    if (q && (c.judul + ' ' + c.kat + ' ' + c.ins + ' ' + c.desk).toLowerCase().indexOf(q) < 0) return false;
    if (f.kat && c.kat !== f.kat) return false;
    if (f.harga === 'gratis' && c.harga > 0) return false;
    if (f.harga === 'murah' && !(c.harga > 0 && c.harga < 200000)) return false;
    if (f.harga === 'premium' && c.harga < 200000) return false;
    if (f.rating && c.rating < f.rating) return false;
    return true;
  });
}

// ==========================================================================
//  VIEW: BERANDA
// ==========================================================================
TITLES.home = 'Beranda';
function heroArt() {
  return `<svg class="art" viewBox="0 0 200 220" fill="none" aria-hidden="true"><circle cx="110" cy="70" r="26" fill="#EDE7FF"/><path d="M60 215c0-42 22-74 50-74s50 32 50 74z" fill="#B39DFF"/><rect x="70" y="128" width="80" height="54" rx="8" fill="#fff" transform="rotate(-6 110 155)"/><path d="M110 134v46" stroke="#7C4DFF" stroke-width="3" transform="rotate(-6 110 155)"/><path d="M80 142h24M80 154h24M118 142h24M118 154h24" stroke="#C9B8FF" stroke-width="3" stroke-linecap="round" transform="rotate(-6 110 155)"/><circle cx="44" cy="60" r="8" fill="#FFB400"/><circle cx="170" cy="40" r="5" fill="#fff" opacity=".8"/></svg>`;
}
VIEWS.home = function () {
  const c = S.d.cfg, st = stats();
  const own = filterKursus(S.d.kursus.filter((k) => k.milik));
  const pop = filterKursus(S.d.kursus.filter((k) => k.populer || !k.milik).sort((a, b) => (b.populer - a.populer) || (a.urut - b.urut)).filter((k) => !k.milik || k.populer)).slice(0, 12);
  const sr = seriesJam(S.ui.rentang);
  const hero = c.HERO_AKTIF === 'YA' ? `<section class="hero o1" aria-label="Banner">${heroArt()}<span class="kicker">${esc(c.HERO_LABEL)}</span><h2>${esc(c.HERO_JUDUL)}</h2>
      <button class="btn" data-act="nav" data-v="kelas" data-tab="semua">${esc(c.HERO_TOMBOL)}<span class="arrow">${ic('arrowr', 'sm')}</span></button></section>` : '';
  const stat = (pct, big, lbl) => `<div class="stat">${ring(pct)}<div><b>${big}</b><span>${lbl}</span></div></div>`;
  const tot = Math.max(1, st.total);
  const promo = c.PROMO_AKTIF === 'YA' && !S.d.me.premium ? `<aside class="promo o6"><h3>${esc(c.PROMO_JUDUL)}</h3><p>${esc(c.PROMO_TEKS)}</p>
      <div class="pr">${rp(c.PROMO_HARGA)} <small>/bulan</small></div><button class="btn sm" data-act="promo">${esc(c.PROMO_TOMBOL)}</button>
      <svg class="art" viewBox="0 0 96 96" fill="none" aria-hidden="true"><path d="M18 40v16a4 4 0 0 0 4 4h10l26 18V18L32 36H22a4 4 0 0 0-4 4z" fill="#7C4DFF"/><path d="M68 38c6 6 6 14 0 20" stroke="#B39DFF" stroke-width="5" stroke-linecap="round"/><path d="M76 28c12 12 12 28 0 40" stroke="#C9B8FF" stroke-width="5" stroke-linecap="round"/></svg></aside>` : '';
  const tabJam = S.ui.statTab === 'jam';
  const panelBody = tabJam
    ? lineChart(sr.labels, sr.vals, { max: S.ui.rentang === 'mingguan' ? 5 : undefined, unit: 'j', aria: 'Grafik jam belajar ' + S.ui.rentang })
    : (S.d.kursus.filter((k) => k.milik).map((k) => { const p = progres(k.id); return `<div class="mb16"><div class="row between small mb8"><span class="ellipsis">${esc(k.judul)}</span><b>${p.pct}%</b></div>${progBar(p.pct)}</div>`; }).join('') || '<p class="muted">Belum ada kelas.</p>');

  return `<div class="grid-main">
    <div class="main-col">${hero}
      <div class="o3">${sectionHead('Kelas Saya', 'carSaya')}${own.length ? carousel('carSaya', own.map((k) => cardKelas(k, 'saya'))) : emptyState(S.ui.q ? 'Tidak ada hasil' : 'Belum ada kelas', S.ui.q ? 'Coba kata kunci lain.' : 'Kelas yang Anda beli akan muncul di sini.', '<button class="btn" data-act="nav" data-v="kelas" data-tab="semua">Jelajahi Kelas</button>')}</div>
      <div class="o4">${sectionHead('Kelas Populer', 'carPop')}${pop.length ? carousel('carPop', pop.map((k) => cardKelas(k, 'populer'))) : emptyState('Tidak ada kelas', 'Belum ada kelas yang cocok dengan pencarian.')}</div>
    </div>
    <aside class="side-col">
      <div class="stats o2" aria-label="Ringkasan belajar">
        ${stat(st.sel / tot * 100, st.sel + '/' + st.total, 'Kelas selesai')}
        ${stat(st.prog / tot * 100, st.prog + '/' + st.total, 'Kelas dalam progres')}
        ${stat(st.jam / 60 * 100, st.jam.toString().replace('.', ',') + ' jam', 'Total waktu belajar')}
        ${stat(st.streak / 7 * 100, st.streak + ' Hari', 'Streak belajar harian')}
      </div>
      <section class="panel o5" aria-label="Statistik Anda">
        <div class="panel-title"><h2>Statistik Anda</h2>
          <select class="select pill" data-change="rentang" aria-label="Rentang waktu"><option value="mingguan" ${S.ui.rentang === 'mingguan' ? 'selected' : ''}>Mingguan</option><option value="bulanan" ${S.ui.rentang === 'bulanan' ? 'selected' : ''}>Bulanan</option><option value="tahunan" ${S.ui.rentang === 'tahunan' ? 'selected' : ''}>Tahunan</option></select></div>
        <div class="tabs" role="tablist"><button class="tab ${tabJam ? 'active' : ''}" role="tab" aria-selected="${tabJam}" data-act="statTab" data-t="jam">Jam Belajar</button><button class="tab ${tabJam ? '' : 'active'}" role="tab" aria-selected="${!tabJam}" data-act="statTab" data-t="kelas">Kelas Saya</button></div>
        ${panelBody}
      </section>${promo}
    </aside></div>`;
};

// ==========================================================================
//  VIEW: KELAS (katalog)
// ==========================================================================
TITLES.kelas = 'Kelas';
VIEWS.kelas = function () {
  const tab = S.ui.kelasTab;
  let list = S.d.kursus;
  if (tab === 'saya') list = list.filter((k) => k.milik);
  if (tab === 'simpan') list = list.filter((k) => S.d.bookmark.indexOf(k.id) >= 0);
  list = filterKursus(list);
  const f = S.ui.filter; const aktif = [f.kat, f.harga, f.rating].filter(Boolean).length;
  const T = (k, l) => `<button class="tab ${tab === k ? 'active' : ''}" role="tab" aria-selected="${tab === k}" data-act="kelasTab" data-t="${k}">${l}</button>`;
  return `<div class="page-head"><div><h1>Kelas</h1><p class="sub">Temukan dan lanjutkan kelas pilihan Anda.</p></div>
      <div class="actions"><button class="btn soft sm" data-act="filter">${ic('sliders', 'sm')} Filter${aktif ? ' (' + aktif + ')' : ''}</button>${aktif ? '<button class="btn ghost sm" data-act="resetFilter">Reset</button>' : ''}</div></div>
    <div class="tabs" role="tablist">${T('saya', 'Kelas Saya')}${T('semua', 'Semua Kelas')}${T('simpan', 'Tersimpan')}</div>
    <div id="kelasGrid">${kelasGrid(list, tab)}</div>`;
};
function kelasGrid(list, tab) {
  if (!list.length) return emptyState(tab === 'saya' ? 'Belum ada kelas' : tab === 'simpan' ? 'Belum ada kelas tersimpan' : 'Tidak ada hasil', tab === 'saya' ? 'Kelas yang Anda beli akan muncul di sini.' : tab === 'simpan' ? 'Ketuk ikon bookmark pada kartu kelas untuk menyimpannya.' : 'Ubah kata kunci atau filter Anda.', tab === 'saya' ? '<button class="btn" data-act="kelasTab" data-t="semua">Jelajahi Kelas</button>' : '');
  return `<div class="cards-grid">${list.map((k) => cardKelas(k, k.milik && tab === 'saya' ? 'saya' : 'populer')).join('')}</div>`;
}
ACT.kelasTab = (d) => { S.ui.kelasTab = d.t; if (S.view !== 'kelas') go('kelas'); else render(true); };
ACT.resetFilter = () => { S.ui.filter = { kat: '', harga: '', rating: 0 }; render(true); };
ACT.filter = () => {
  const kats = Array.from(new Set(S.d.kursus.map((k) => k.kat))).sort(); const f = S.ui.filter;
  openModal(`<div class="modal-head"><h2>Filter kelas</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <div id="fForm"><div class="field"><label for="fKat">Kategori</label><select id="fKat" name="kat" class="select"><option value="">Semua kategori</option>${kats.map((k) => `<option ${f.kat === k ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></div>
    <div class="field"><label for="fHarga">Harga</label><select id="fHarga" name="harga" class="select"><option value="">Semua harga</option><option value="gratis" ${f.harga === 'gratis' ? 'selected' : ''}>Gratis</option><option value="murah" ${f.harga === 'murah' ? 'selected' : ''}>Di bawah Rp200.000</option><option value="premium" ${f.harga === 'premium' ? 'selected' : ''}>Rp200.000 ke atas</option></select></div>
    <div class="field"><label for="fRat">Rating minimal</label><select id="fRat" name="rating" class="select"><option value="0">Semua rating</option>${[4, 4.5, 4.8].map((r) => `<option value="${r}" ${f.rating === r ? 'selected' : ''}>${r}+</option>`).join('')}</select></div></div>
    <div class="modal-foot"><button class="btn ghost" data-act="resetFilter2">Reset</button><button class="btn" data-act="terapkanFilter">Terapkan</button></div>`, { label: 'Filter kelas' });
};
ACT.resetFilter2 = () => { S.ui.filter = { kat: '', harga: '', rating: 0 }; closeModal(); if (S.view !== 'kelas') { S.ui.kelasTab = 'semua'; go('kelas'); } else render(true); };
ACT.terapkanFilter = () => { const f = formData($('#fForm')); S.ui.filter = { kat: f.kat, harga: f.harga, rating: Number(f.rating) || 0 }; closeModal(); if (S.view !== 'kelas' && S.view !== 'home') { S.ui.kelasTab = 'semua'; go('kelas'); } else if (S.view === 'home') { S.ui.kelasTab = 'semua'; go('kelas'); } else render(true); };

// ==========================================================================
//  VIEW: DETAIL KURSUS & LEARNING PATH
// ==========================================================================
TITLES.kursus = 'Detail Kelas';
function modRow(m, i, lk, cur) {
  const done = isDone(m.id), locked = lk[m.id], now = cur && cur.id === m.id && !done;
  const cls = done ? 'done' : now ? 'cur' : locked ? 'locked' : '';
  return `<button class="tl-item ${cls}" ${locked ? 'aria-disabled="true"' : ''} data-act="bukaModul" data-id="${esc(m.id)}">
    <span class="node" aria-hidden="true">${done ? ic('check', 'sm') : i + 1}</span><span class="tl-ic">${ic(TIPE_IC[m.t] || 'file')}</span>
    <span class="grow"><b class="clamp2">${esc(i + 1 + '. ' + m.j)}</b>${now ? '<span class="chip-now">Sedang Berjalan</span>' : ''}<div class="small muted">${TIPE_LBL[m.t] || m.t} • ${m.d} menit${locked ? ' • Selesaikan modul sebelumnya terlebih dahulu' : ''}</div></span>
    ${done ? `<span style="color:var(--success)">${ic('checkc')}</span>` : locked ? `<span class="muted">${ic('lock')}</span>` : now ? '<span class="btn sm">Lanjutkan</span>' : ''}</button>`;
}
VIEWS.kursus = function (p) {
  const c = kursusBy(p.id); if (!c) return emptyState('Kelas tidak ditemukan', 'Kelas ini mungkin sudah tidak tersedia.', '<button class="btn" data-act="nav" data-v="kelas">Ke Daftar Kelas</button>');
  const crumb = `<div class="crumbs"><button data-act="back">${ic('arrowl', 'sm')} Kembali</button> <span>/</span> <b>${esc(c.judul)}</b></div>`;
  const head = `<div class="row wrap mb8"><span class="badge">${esc(c.kat)}</span><span class="badge gray">${esc(c.level || 'Pemula')}</span></div>
    <h1 style="font-size:26px;line-height:34px;margin-bottom:12px">${esc(c.judul)}</h1><p class="muted mb16">${esc(c.desk)}</p>
    <div class="row between wrap mb16"><div class="row">${avatarIns(c).replace('sm', 'lg').replace('avatar lg', 'avatar')}<div><div class="bold">${esc(c.ins)}</div><div class="small muted">${esc(c.peran)}</div></div></div>
    <span class="badge">${ic('star', 'sm fill')} ${c.rating.toFixed(1)} <span class="muted">(${c.ulasan} ulasan)</span></span></div>`;
  if (!c.milik) {
    return `${crumb}<div class="grid-main"><div class="main-col">${head}${thumbHtml(c, false)}
      <div class="panel mt16"><h2 class="mb8">Yang akan Anda pelajari</h2><p class="muted">${esc(c.desk)} Kelas ini terdiri dari ${c.modul} modul dengan total durasi ${fmtDur(c.durasi)}.</p></div></div>
      <aside class="side-col"><div class="panel"><div class="price mb8" style="font-size:24px">${c.harga ? rp(c.harga) : 'Gratis'}</div>
      <div class="set-row"><span class="muted">Modul</span><b>${c.modul} Modul</b></div><div class="set-row"><span class="muted">Total Durasi</span><b>${fmtDur(c.durasi)}</b></div><div class="set-row"><span class="muted">Format</span><b>${esc((c.format || []).map((f) => TIPE_LBL[f] || f).join(', ') || '—')}</b></div>
      <button class="btn block mt16" data-act="beli" data-id="${esc(c.id)}">Beli Kelas</button></div></aside></div>`;
  }
  const ms = materiOf(c.id), p2 = progres(c.id), lk = lockedMap(c.id), cur = lastMateri(c.id);
  const totDur = ms.reduce((a, m) => a + m.d, 0);
  const fmts = Array.from(new Set(ms.map((m) => TIPE_LBL[m.t] || m.t))).join(', ');
  return `${crumb}<div class="grid-main"><div class="main-col">${head}
    <section class="panel soft mb16" aria-label="Progres kelas"><div class="row between mb8"><b>Progres Kelas</b><b style="color:var(--primary-text)">${p2.pct}% Selesai</b></div>${progBar(p2.pct, 'lg')}
      <button class="btn mt16" data-act="lanjut" data-id="${esc(c.id)}">${p2.done === p2.total && p2.total ? 'Ulangi dari Awal' : p2.done ? 'Lanjutkan Belajar' : 'Mulai Belajar'} ${ic('play', 'sm fill')}</button></section>
    <div class="row between mb8"><h2>Alur Belajar</h2><span class="small muted">${p2.done} dari ${p2.total} Modul Selesai</span></div>
    <div class="timeline" role="list">${ms.map((m, i) => modRow(m, i, lk, cur)).join('') || '<p class="muted">Belum ada modul.</p>'}</div></div>
    <aside class="side-col"><section class="panel"><div class="row between mb8"><h2>Ringkasan Kelas</h2><span class="badge green"><span class="dot-s"></span> Terdaftar</span></div>
      <div class="set-row"><span class="muted">${ic('grid', 'sm')} Modul</span><b>${ms.length} Modul</b></div><div class="set-row"><span class="muted">${ic('clock', 'sm')} Total Durasi</span><b>${fmtDur(totDur)}</b></div><div class="set-row"><span class="muted">${ic('file', 'sm')} Format</span><b class="center" style="max-width:55%">${esc(fmts || '—')}</b></div>
      <button class="btn outline block mt16" data-act="unduhSemua" data-id="${esc(c.id)}">${ic('download', 'sm')} Unduh Materi</button></section></aside></div>`;
};
ACT.bukaKursus = (d) => go('kursus', { id: d.id });
ACT.lanjut = (d) => { const m = lastMateri(d.id); if (!m) { toast('Kelas ini belum memiliki modul.', 'info'); return; } bukaModulId(m.id); };
ACT.bukaModul = (d) => bukaModulId(d.id);
function bukaModulId(mid) {
  const m = S.d.materi.find((x) => x.id === mid); if (!m) return;
  if (lockedMap(m.c)[mid]) { toast('Selesaikan modul sebelumnya terlebih dahulu.', 'info'); return; }
  setLast(m.c, mid); go('player', { mid });
}
ACT.unduhSemua = (d) => {
  const ms = materiOf(d.id); const rows = [];
  ms.forEach((m) => {
    if (m.t === 'dokumen' || m.t === 'zip') rows.push({ mid: m.id, idx: -1, n: m.j, t: m.t, z: '', has: m.has });
    (m.lamp || []).forEach((l, i) => { if (l.t !== 'link') rows.push({ mid: m.id, idx: i, n: l.n, t: l.t, z: l.z, has: l.has }); });
  });
  openModal(`<div class="modal-head"><h2>Materi yang dapat diunduh</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    ${rows.length ? rows.map((r) => fileRow(r)).join('') : '<p class="muted">Belum ada berkas pada kelas ini.</p>'}`, { label: 'Unduh materi' });
};

// ---------- Learning Path (daftar kelas saya) ----------
TITLES.alur = 'Learning Path';
VIEWS.alur = function () {
  const own = S.d.kursus.filter((k) => k.milik);
  return `<div class="page-head"><div><h1>Learning Path</h1><p class="sub">Alur belajar terstruktur untuk setiap kelas Anda.</p></div></div>
    ${own.length ? `<div class="cards-grid">${own.map((k) => {
      const p = progres(k.id), nx = lastMateri(k.id);
      return `<article class="panel"><div class="row between mb8"><span class="badge">${esc(k.kat)}</span><span class="pill-pct">${p.pct}%</span></div>
        <h3 class="clamp2 mb8" style="min-height:44px">${esc(k.judul)}</h3>${progBar(p.pct)}<p class="small muted mt8">${p.done} dari ${p.total} modul selesai</p>
        ${nx ? `<p class="small mt8"><span class="muted">Berikutnya:</span> <b>${esc(nx.j)}</b></p>` : ''}
        <div class="row mt16"><button class="btn sm grow" data-act="lanjut" data-id="${esc(k.id)}">${p.done ? 'Lanjutkan' : 'Mulai'}</button><button class="btn sm ghost" data-act="bukaKursus" data-id="${esc(k.id)}">Lihat Alur</button></div></article>`;
    }).join('')}</div>` : emptyState('Belum ada learning path', 'Beli kelas untuk memulai jalur belajar Anda.', '<button class="btn" data-act="nav" data-v="kelas" data-tab="semua">Jelajahi Kelas</button>')}`;
};

// ==========================================================================
//  VIEW: PEMUTAR MATERI
// ==========================================================================
TITLES.player = 'Pemutar Materi';
function fileRow(r) {
  return `<div class="file-row"><span class="file-ic">${ic(TIPE_IC[r.t] || 'file')}</span><div class="grow"><div class="bold ellipsis">${esc(r.n)}</div><div class="small muted">${TIPE_LBL[r.t] || r.t}${r.z ? ' • ' + esc(r.z) : ''}${r.has ? '' : ' • belum diunggah'}</div></div>
    <button class="btn sm soft" ${r.has ? '' : 'disabled'} data-act="unduh" data-mid="${esc(r.mid)}" data-idx="${r.idx}">${ic('download', 'sm')} Unduh</button></div>`;
}
VIEWS.player = function (p) {
  const m = S.d.materi.find((x) => x.id === p.mid); if (!m) return emptyState('Modul tidak ditemukan', '', '<button class="btn" data-act="back">Kembali</button>');
  const c = kursusBy(m.c), ms = materiOf(m.c), lk = lockedMap(m.c), done = isDone(m.id), idx = ms.findIndex((x) => x.id === m.id);
  const nx = ms[idx + 1], pr = progres(m.c);
  const tab = S.ui.pt[m.id] || 'ringkasan';
  let media;
  if (m.t === 'video') {
    media = m.src ? `<div class="video-wrap"><iframe src="https://www.youtube-nocookie.com/embed/${esc(m.src)}?rel=0&modestbranding=1&playsinline=1" title="${esc(m.j)}" allow="accelerometer; encrypted-media; picture-in-picture; fullscreen" allowfullscreen loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`
      : `<div class="video-wrap"><div class="ph"><div class="skeleton" style="width:64px;height:64px;border-radius:50%"></div><span>Menyiapkan video…</span></div></div>`;
  } else if (m.t === 'link') {
    media = `<div class="file-hero">${ic('link', 'lg')}<h2>${esc(m.j)}</h2><p class="muted">Materi ini berupa tautan eksternal.</p>${m.src ? `<a class="btn" href="${esc(m.src)}" target="_blank" rel="noopener noreferrer">Buka Tautan ${ic('arrowr', 'sm')}</a>` : '<span class="skeleton" style="width:140px;height:44px;border-radius:999px"></span>'}</div>`;
  } else {
    media = `<div class="file-hero">${ic(TIPE_IC[m.t], 'lg')}<h2>${esc(m.j)}</h2><p class="muted">${TIPE_LBL[m.t]} — unduh untuk mempelajarinya.</p>${m.has ? `<div class="row wrap" style="justify-content:center"><button class="btn" data-act="unduh" data-mid="${esc(m.id)}" data-idx="-1">${ic('download', 'sm')} Unduh</button><button class="btn ghost" data-act="pratinjau" data-mid="${esc(m.id)}" data-idx="-1">${ic('eye', 'sm')} Pratinjau</button></div>` : '<span class="badge yellow">Berkas belum diunggah admin</span>'}</div>`;
  }
  const files = [];
  if (m.t === 'dokumen' || m.t === 'zip') files.push({ mid: m.id, idx: -1, n: m.j, t: m.t, z: '', has: m.has });
  (m.lamp || []).forEach((l, i) => files.push({ mid: m.id, idx: i, n: l.n, t: l.t, z: l.z, has: l.has, u: l.u }));
  const filesHtml = files.map((f) => (f.t === 'link'
    ? `<div class="file-row"><span class="file-ic">${ic('link')}</span><div class="grow"><div class="bold ellipsis">${esc(f.n)}</div><div class="small muted">Tautan</div></div>${f.u ? `<a class="btn sm soft" href="${esc(f.u)}" target="_blank" rel="noopener noreferrer">${ic('arrowr', 'sm')} Buka</a>` : ''}</div>`
    : fileRow(f))).join('') || '<p class="muted">Tidak ada materi pendukung pada modul ini.</p>';
  const note = LS.get('pkd_note_' + m.id, '');
  const body = tab === 'ringkasan' ? `<p>${esc(m.r || 'Belum ada ringkasan untuk modul ini.')}</p>`
    : tab === 'materi' ? filesHtml
      : `<div class="field"><label for="noteTxt">Catatan pribadi</label><textarea id="noteTxt" class="textarea" data-input="catatanMember" data-mid="${esc(m.id)}" placeholder="Tulis catatan belajar Anda…">${esc(note)}</textarea><span class="hint">Disimpan di perangkat ini.</span></div>`;
  const TB = (k, l) => `<button class="tab ${tab === k ? 'active' : ''}" role="tab" aria-selected="${tab === k}" data-act="ptab" data-t="${k}" data-mid="${esc(m.id)}">${l}</button>`;
  const list = ms.map((x, i) => {
    const dn = isDone(x.id), l = lk[x.id], a = x.id === m.id;
    return `<button class="mod-item ${a ? 'active' : ''} ${l ? 'locked' : ''}" ${l ? 'aria-disabled="true"' : ''} data-act="bukaModul" data-id="${esc(x.id)}" ${a ? 'aria-current="true"' : ''}>
      <span class="st ${dn ? 'done' : l ? 'lock' : 'cur'}">${dn ? ic('check', 'sm') : l ? ic('lock', 'sm') : ic('play', 'sm')}</span>
      <span class="grow"><span class="nm clamp2" style="display:-webkit-box">${i + 1}. ${esc(x.j)}</span><span class="du">${x.d} menit${a ? ' • Sedang diputar' : ''}</span></span></button>`;
  }).join('');
  return `<div class="crumbs"><button data-act="bukaKursus" data-id="${esc(c.id)}">${ic('arrowl', 'sm')} ${esc(c.judul)}</button> <span>/</span> <b>Modul ${idx + 1}</b></div>
    <div class="player-grid"><div>${media}
      <div class="mod-title"><div class="row between wrap" style="gap:12px"><h1 class="grow" style="font-size:22px;line-height:30px">${idx + 1}. ${esc(m.j)}</h1>
        ${done ? `<span class="badge green">${ic('checkc', 'sm')} Selesai</span>${nx && !lk[nx.id] ? `<button class="btn" data-act="bukaModul" data-id="${esc(nx.id)}">Modul Berikutnya ${ic('arrowr', 'sm')}</button>` : ''}`
      : `<button class="btn" data-act="selesai" data-id="${esc(m.id)}">${ic('checkc', 'sm')} Tandai Selesai</button>`}</div>
        <div class="small muted">Instruktur: ${esc(c.ins)} • ${m.d} menit</div></div>
      <div class="tabs mt16" role="tablist">${TB('ringkasan', 'Ringkasan')}${TB('materi', 'Materi Pendukung')}${TB('catatan', 'Catatan')}</div><div id="ptBody">${body}</div></div>
      <aside class="panel" aria-label="Modul kelas"><div class="row between mb8"><h3>Modul Kelas</h3><span class="pill-pct">${pr.pct}%</span></div><div class="small muted mb8">${pr.done} dari ${pr.total} modul selesai</div>${progBar(pr.pct)}<hr style="border:0;border-top:1px solid var(--border);margin:14px 0"><div class="modlist">${list}</div></aside></div>`;
};
AFTER.player = (p) => {
  if (!S.timer || S.timer.mid !== p.mid) { flushStudy(); S.timer = { mid: p.mid, t0: Date.now() }; }
};
ACT.ptab = (d) => { S.ui.pt[d.mid] = d.t; render(true); };
ACT.selesai = (d) => {
  const m = S.d.materi.find((x) => x.id === d.id); if (!m || isDone(m.id)) return;
  const dur = m.d;
  const mnUkur = S.timer && S.timer.mid === m.id ? Math.round((Date.now() - S.timer.t0) / 60000) : 0;
  const mn = Math.max(dur, mnUkur);
  S.timer = { mid: m.id, t0: Date.now() };                          // reset agar menit tidak dihitung ganda
  S.d.selesai[m.id] = new Date().toISOString();
  const k = todayStr(); S.d.hari[k] = (S.d.hari[k] || 0) + mn; S.d.menit = (S.d.menit || 0) + mn;
  const pr = progres(m.c); const c = kursusBy(m.c);
  const own = S.d.kursus.filter((x) => x.milik); let tt = 0, dd = 0; own.forEach((x) => { const q = progres(x.id); tt += q.total; dd += q.done; });
  S.d.me.skor = tt ? Math.round(dd * 100 / tt) : 0;
  const ms = materiOf(m.c); const nx = ms[ms.findIndex((x) => x.id === m.id) + 1];
  if (nx) setLast(m.c, nx.id);
  queueOp({ t: 'selesai', m: m.id, mn });
  render(true); cacheBoot();
  if (pr.total && pr.done === pr.total) {
    openModal(`<div class="center" style="padding:12px 0">${emptyArt()}<h2 class="mt8">Kelas selesai! 🎓</h2><p class="muted mt8">Selamat, Anda menyelesaikan <b>${esc(c.judul)}</b>.</p>
      <div class="modal-foot" style="justify-content:center"><button class="btn ghost" data-act="closeModal">Tutup</button><button class="btn" data-act="gokelasSemua">Jelajahi Kelas Lain</button></div></div>`, { label: 'Kelas selesai' });
  } else toast('Modul ditandai selesai ✅', 'ok');
};
ACT.gokelasSemua = () => { closeModal(); S.ui.kelasTab = 'semua'; go('kelas'); };
ACT.catatanMember = debounce((d, el) => { LS.set('pkd_note_' + el.dataset.mid, el.value); }, 400);

// ---------- Unduh berpotongan (cek akses di server) ----------
function b64ToBytes(b64) { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
async function ambilBerkas(mid, idx, btn) {
  const meta = await api('apiUnduhMeta', S.token, mid, Number(idx));
  const parts = [];
  for (let i = 0; i < meta.potong; i++) {
    if (btn) btn.innerHTML = ic('download', 'sm') + ' ' + Math.round(i * 100 / meta.potong) + '%';
    const r = await api('apiUnduhChunk', S.token, mid, Number(idx), i);
    parts.push(b64ToBytes(r.b64));
  }
  return { meta, blob: new Blob(parts, { type: meta.mime || 'application/octet-stream' }) };
}
function simpanBlob(blob, nama) {
  const url = URL.createObjectURL(blob); const a = document.createElement('a');
  a.href = url; a.download = nama; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}
ACT.unduh = async (d, el) => {
  if (el.disabled) return; el.disabled = true; const html = el.innerHTML;
  try {
    const { meta, blob } = await ambilBerkas(d.mid, d.idx, el);
    const ext = (meta.namaBerkas.match(/\.[A-Za-z0-9]+$/) || [''])[0];
    simpanBlob(blob, /\.[A-Za-z0-9]+$/.test(meta.nama) ? meta.nama : meta.nama + ext);
    toast('Unduhan dimulai', 'ok');
  } catch (e) { toast(errMsg(e), 'err'); }
  el.disabled = false; el.innerHTML = html;
};
ACT.pratinjau = async (d, el) => {
  el.disabled = true; const html = el.innerHTML;
  try {
    const { meta, blob } = await ambilBerkas(d.mid, d.idx, el);
    if (meta.ukuran > 15 * 1048576) throw new Error('Berkas terlalu besar untuk pratinjau. Gunakan Unduh.');
    if (!/pdf|image|text/.test(meta.mime)) throw new Error('Format ini tidak dapat dipratinjau. Gunakan Unduh.');
    S.blobUrl = URL.createObjectURL(blob);
    openModal(`<div class="modal-head"><h2 class="ellipsis">${esc(meta.nama)}</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
      ${/image/.test(meta.mime) ? `<img src="${S.blobUrl}" alt="${esc(meta.nama)}" style="max-width:100%;border-radius:12px">` : `<iframe src="${S.blobUrl}" title="${esc(meta.nama)}" style="width:100%;height:60vh;border:0;border-radius:12px"></iframe>`}
      <p class="small muted mt8">Jika pratinjau kosong, gunakan tombol Unduh.</p><div class="modal-foot"><button class="btn" data-act="unduhBlob">${ic('download', 'sm')} Unduh</button></div>`, { wide: true, label: 'Pratinjau' });
    S.blobName = meta.nama; S.blobObj = blob;
  } catch (e) { toast(errMsg(e), 'err'); }
  el.disabled = false; el.innerHTML = html;
};
ACT.unduhBlob = () => { if (S.blobObj) simpanBlob(S.blobObj, S.blobName || 'berkas'); };

// ==========================================================================
//  PEMBELIAN
// ==========================================================================
function urlCheckout(c) {
  const t = S.d.cfg.URL_CHECKOUT; if (!t) return '';
  return t.replace(/\{course_id\}/g, encodeURIComponent(c.id)).replace(/\{email\}/g, encodeURIComponent(S.d.me.email));
}
ACT.beli = (d) => {
  const c = kursusBy(d.id); if (!c) return;
  if (c.milik) { ACT.lanjut(d); return; }
  const u = urlCheckout(c), wa = S.d.cfg.WA_ADMIN;
  openModal(`<div class="modal-head"><h2>Beli Kelas</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <div class="row mb16">${`<div class="thumb ${c.thumb ? '' : gcls(c.kat)}" style="width:96px;flex:none;border-radius:12px;${c.thumb ? `background-image:url('${esc(c.thumb)}')` : ''}"><span class="glyph" style="font-size:20px">${c.thumb ? '' : esc(ini(c.kat))}</span></div>`}<div><b>${esc(c.judul)}</b><div class="small muted">${esc(c.ins)} • ${c.modul} modul</div><div class="price mt8">${c.harga ? rp(c.harga) : 'Gratis'}</div></div></div>
    <p class="muted small">Setelah pembayaran berhasil, akses kelas akan aktif otomatis dan Anda menerima notifikasi. Gunakan email <b>${esc(S.d.me.email)}</b> saat checkout.</p>
    <div class="modal-foot"><button class="btn ghost" data-act="closeModal">Batal</button>
    ${u ? `<a class="btn" href="${esc(u)}" target="_blank" rel="noopener noreferrer">Lanjut ke Pembayaran ${ic('arrowr', 'sm')}</a>` : wa ? `<a class="btn" href="https://wa.me/${esc(wa)}?text=${encodeURIComponent('Halo, saya ingin membeli kelas: ' + c.judul + ' (email: ' + S.d.me.email + ')')}" target="_blank" rel="noopener noreferrer">Hubungi Admin via WhatsApp</a>` : '<span class="badge yellow">Halaman pembayaran belum diatur admin</span>'}</div>`, { label: 'Beli kelas' });
};
ACT.promo = () => {
  const u = S.d.cfg.URL_CHECKOUT ? S.d.cfg.URL_CHECKOUT.replace(/\{course_id\}/g, 'PREMIUM').replace(/\{email\}/g, encodeURIComponent(S.d.me.email)) : '', wa = S.d.cfg.WA_ADMIN;
  openModal(`<div class="modal-head"><h2>${esc(S.d.cfg.PROMO_JUDUL)}</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <p class="muted">${esc(S.d.cfg.PROMO_TEKS)}</p><div class="price mt16" style="font-size:24px">${rp(S.d.cfg.PROMO_HARGA)} <span class="small muted">/bulan</span></div>
    <div class="modal-foot"><button class="btn ghost" data-act="closeModal">Nanti</button>${u ? `<a class="btn" href="${esc(u)}" target="_blank" rel="noopener noreferrer">Upgrade Sekarang</a>` : wa ? `<a class="btn" href="https://wa.me/${esc(wa)}?text=${encodeURIComponent('Halo, saya ingin upgrade Premium.')}" target="_blank" rel="noopener noreferrer">Hubungi Admin</a>` : ''}</div>`);
};

// ---------- Bookmark (optimistic) ----------
ACT.bookmark = (d, el, e) => {
  e.stopPropagation();
  const i = S.d.bookmark.indexOf(d.id); const on = i < 0;
  if (on) S.d.bookmark.push(d.id); else S.d.bookmark.splice(i, 1);
  $$(`[data-act=bookmark][data-id="${d.id}"]`).forEach((b) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); b.setAttribute('aria-label', on ? 'Hapus dari tersimpan' : 'Simpan kelas'); });
  queueOp({ t: 'bookmark', c: d.id, on }); cacheBoot();
  toast(on ? 'Kelas disimpan' : 'Dihapus dari tersimpan', 'ok');
  if (S.view === 'kelas' && S.ui.kelasTab === 'simpan') render(true);
};

// ==========================================================================
//  NOTIFIKASI, PROFIL, PESAN, PENGATURAN MEMBER
// ==========================================================================
TITLES.notif = 'Notifikasi';
const NOTIF_IC = { akses: 'graduation', selesai: 'cap', kelas: 'book', info: 'bell' };
VIEWS.notif = function () {
  const ns = S.d.notif, un = ns.filter((n) => !n.b).length;
  return `<div class="page-head"><div><h1>Notifikasi</h1><p class="sub">${un ? un + ' belum dibaca' : 'Semua sudah dibaca'}</p></div><div class="actions">${un ? `<button class="btn soft sm" data-act="bacaSemua">${ic('check', 'sm')} Tandai semua dibaca</button>` : ''}</div></div>
    ${ns.length ? ns.map((n) => `<button class="notif ${n.b ? '' : 'unread'}" data-act="bacaNotif" data-id="${esc(n.id)}"><span class="ni">${ic(n.tp === 'selesai' ? 'cap' : n.tp === 'akses' ? 'checkc' : n.tp === 'kelas' ? 'book' : 'bell')}</span><span class="grow"><b>${esc(n.j)}</b><div class="small muted">${esc(n.i)}</div><div class="xs muted mt8">${ago(n.w)}</div></span>${n.b ? '' : '<span class="badge-dot" style="position:static;border:0" aria-label="Belum dibaca">•</span>'}</button>`).join('') : emptyState('Belum ada notifikasi', 'Pengumuman dan pengingat akan muncul di sini.')}`;
};
ACT.bacaNotif = (d) => { const n = S.d.notif.find((x) => x.id === d.id); if (n && !n.b) { n.b = true; queueOp({ t: 'baca', ids: [n.id] }); updateBadges(); render(true); cacheBoot(); } };
ACT.bacaSemua = () => { S.d.notif.forEach((n) => { n.b = true; }); queueOp({ t: 'baca', ids: ['ALL'] }); renderChrome(); render(true); cacheBoot(); };

TITLES.profil = 'Profil';
VIEWS.profil = function () {
  const me = S.d.me, st = stats();
  const done = S.d.kursus.filter((k) => k.milik && progres(k.id).total && progres(k.id).pct === 100);
  return `<div class="page-head"><div><h1>Profil</h1><p class="sub">Ringkasan akun dan pencapaian belajar Anda.</p></div><div class="actions"><button class="btn soft sm" data-act="nav" data-v="setelan">${ic('edit', 'sm')} Ubah Profil</button></div></div>
    <section class="panel mb16"><div class="row" style="gap:16px"><span class="avatar lg" ${me.foto ? `style="background-image:url('${esc(me.foto)}')"` : ''}>${me.foto ? '' : esc(ini(me.nama))}</span>
      <div class="grow"><h2>${esc(me.nama)}</h2><div class="muted small">${esc(me.email)}${me.wa ? ' • ' + esc(me.wa) : ''}</div><div class="row wrap mt8">${tagList(me.tags).map((t) => `<span class="badge">${esc(t)}</span>`).join('') || '<span class="small muted">Belum ada tag</span>'}</div></div></div></section>
    <div class="stats four mb16">${[[st.sel / Math.max(1, st.total) * 100, st.sel + '/' + st.total, 'Kelas selesai'], [st.prog / Math.max(1, st.total) * 100, st.prog + '/' + st.total, 'Dalam progres'], [st.jam / 60 * 100, String(st.jam).replace('.', ',') + ' jam', 'Total belajar'], [st.streak / 7 * 100, st.streak + ' Hari', 'Streak harian']].map((x) => `<div class="stat">${ring(x[0])}<div><b>${x[1]}</b><span>${x[2]}</span></div></div>`).join('')}</div>
    <section class="panel"><h2 class="mb8">Kelas Selesai</h2>${done.length ? done.map((k) => `<div class="set-row"><span>${esc(k.judul)}</span><span class="badge green">${ic('check', 'sm')} Selesai</span></div>`).join('') : '<p class="muted">Belum ada kelas yang selesai. Terus semangat!</p>'}</section>
    <p class="xs muted mt16">Bergabung sejak ${fmtTgl(me.daftar)} • Skor progres keseluruhan ${me.skor}%</p>`;
};

TITLES.pesan = 'Pesan';
VIEWS.pesan = function () {
  const wa = S.d.cfg.WA_ADMIN, em = S.d.cfg.EMAIL_ADMIN;
  const faq = [['Bagaimana cara masuk?', 'Masukkan email Anda, lalu kode 6 digit yang kami kirim. Kode berlaku 10 menit.'], ['Modul terkunci, apa yang harus dilakukan?', 'Selesaikan modul sebelumnya dan tandai selesai. Modul berikutnya terbuka otomatis.'], ['Berkas gagal diunduh?', 'Pastikan koneksi stabil lalu coba lagi. Jika masih gagal, hubungi admin.']];
  return `<div class="page-head"><div><h1>Pesan & Bantuan</h1><p class="sub">Ada kendala? Hubungi tim kami.</p></div></div>
    <div class="set-grid"><section class="panel"><h2 class="mb8">Hubungi Kami</h2>
      ${wa ? `<a class="file-row" style="text-decoration:none;color:inherit" href="https://wa.me/${esc(wa)}?text=${encodeURIComponent('Halo, saya ' + S.d.me.nama + ' (' + S.d.me.email + ').')}" target="_blank" rel="noopener noreferrer"><span class="file-ic">${ic('wa')}</span><div class="grow"><b>WhatsApp Admin</b><div class="small muted">Respons cepat pada jam kerja</div></div>${ic('arrowr', 'sm')}</a>` : ''}
      ${em ? `<a class="file-row" style="text-decoration:none;color:inherit" href="mailto:${esc(em)}"><span class="file-ic">${ic('mail')}</span><div class="grow"><b>Email</b><div class="small muted">${esc(em)}</div></div>${ic('arrowr', 'sm')}</a>` : ''}
      ${!wa && !em ? '<p class="muted">Kontak admin belum diatur.</p>' : ''}</section>
      <section class="panel"><h2 class="mb8">Pertanyaan Umum</h2>${faq.map((f) => `<details class="set-row" style="display:block"><summary style="cursor:pointer;font-weight:600;min-height:32px">${esc(f[0])}</summary><p class="muted small mt8">${esc(f[1])}</p></details>`).join('')}</section></div>`;
};

TITLES.setelan = 'Pengaturan';
VIEWS.setelan = function () {
  const me = S.d.me, dark = document.documentElement.getAttribute('data-theme') === 'dark';
  return `<div class="page-head"><div><h1>Pengaturan</h1><p class="sub">Kelola profil dan preferensi Anda.</p></div></div>
    <div class="set-grid"><section class="panel"><h2 class="mb16">Profil</h2><div id="profForm">
      <div class="field"><label for="pNama">Nama lengkap</label><input id="pNama" name="nama" class="input" value="${esc(me.nama)}" maxlength="80"></div>
      <div class="field"><label for="pEmail">Email</label><input id="pEmail" class="input" value="${esc(me.email)}" disabled><span class="hint">Email tidak dapat diubah. Hubungi admin bila perlu.</span></div>
      <div class="field"><label for="pWa">Nomor WhatsApp</label><input id="pWa" name="no_wa" class="input" inputmode="tel" value="${esc(me.wa)}" placeholder="08xxxxxxxxxx"><span class="hint">Dipakai untuk notifikasi WhatsApp. Format 08… akan otomatis disimpan sebagai 62…</span></div>
      <div class="set-row"><div><b>Berhenti menerima notifikasi promo</b><div class="small muted">Anda tetap menerima OTP & info akses penting.</div></div><label class="switch"><input type="checkbox" name="opt_out" ${me.optOut ? 'checked' : ''} aria-label="Berhenti menerima notifikasi"><span class="track"></span></label></div>
      <button class="btn mt16" data-act="simpanProfil">Simpan Perubahan</button></div></section>
    <section class="panel"><h2 class="mb8">Tampilan & Aplikasi</h2>
      <div class="set-row"><div><b>Mode gelap</b><div class="small muted">Nyaman untuk belajar malam hari.</div></div><label class="switch"><input type="checkbox" ${dark ? 'checked' : ''} data-change="tema" aria-label="Mode gelap"><span class="track"></span></label></div>
      <div class="set-row"><div><b>Pasang di layar utama</b><div class="small muted">Buka seperti aplikasi, lebih cepat.</div></div><button class="btn sm soft" data-act="pasangPwa">${ic('phone', 'sm')} Pasang</button></div>
      <div class="set-row"><div><b>Segarkan data</b><div class="small muted">Ambil data terbaru dari server.</div></div><button class="btn sm ghost" data-act="segarkan">${ic('refresh', 'sm')} Segarkan</button></div>
      <div class="set-row"><div><b>Keluar</b><div class="small muted">Akhiri sesi di perangkat ini.</div></div><button class="btn sm danger" data-act="logout">Keluar</button></div></section></div>`;
};
ACT.simpanProfil = async (d, el) => {
  const f = formData($('#profForm'));
  if (String(f.nama).trim().length < 2) { toast('Nama minimal 2 karakter.', 'err'); return; }
  if (f.no_wa && !/^(\+?62|0)8\d{8,12}$/.test(String(f.no_wa).replace(/[\s-]/g, ''))) { toast('Nomor WhatsApp tidak valid.', 'err'); return; }
  setBusy(el, true);
  try {
    const r = await api('apiSimpanProfil', S.token, { nama: f.nama, no_wa: f.no_wa, opt_out: f.opt_out });
    S.d.me.nama = r.nama; S.d.me.wa = r.wa; S.d.me.optOut = r.optOut; cacheBoot(); renderChrome(); toast('Profil diperbarui', 'ok');
  } catch (e) { toast(errMsg(e), 'err'); }
  setBusy(el, false);
};
ACT.pasangPwa = async () => {
  if (S.pwaPrompt) { S.pwaPrompt.prompt(); try { await S.pwaPrompt.userChoice; } catch (e) { /* abaikan */ } S.pwaPrompt = null; return; }
  openModal(`<div class="modal-head"><h2>Pasang di layar utama</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <p class="muted">Buka aplikasi ini di Chrome/Safari, lalu:</p><ul class="muted"><li><b>Android (Chrome)</b>: menu ⋮ → <i>Instal aplikasi</i> / <i>Tambahkan ke layar utama</i>.</li><li><b>iPhone (Safari)</b>: tombol Bagikan → <i>Tambahkan ke Layar Utama</i>.</li></ul>`);
};
ACT.segarkan = () => refreshBoot(false);

/* ==========================================================================
   MODUL ADMIN & MARKETING
   ========================================================================== */
const isAdmin = () => S.d && S.d.peran === 'admin';
const courseById = (id) => S.d.kursus.find((c) => (c.course_id || c.id) === id);
const memberById = (id) => S.d.members.find((m) => m.id === id);
const WA_RE = /^(62|0)8\d{8,12}$/;
const rpS = (n) => n >= 1e9 ? (n / 1e9).toFixed(1).replace('.', ',') + 'M' : n >= 1e6 ? (n / 1e6).toFixed(1).replace('.', ',').replace(',0', '') + 'jt' : n >= 1e3 ? Math.round(n / 1e3) + 'rb' : String(Math.round(n));

async function aksi(btn, fn, okMsg, reload) {
  setBusy(btn, true);
  try { const r = await fn(); if (reload !== false) await refreshBoot(true); if (okMsg) toast(okMsg, 'ok'); setBusy(btn, false); return r || true; }
  catch (e) { setBusy(btn, false); toast(errMsg(e), 'err'); return false; }
}
function loadScript(src) {
  return new Promise((res, rej) => { if ($('script[src="' + src + '"]')) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Gagal memuat pustaka')); document.head.appendChild(s); });
}
function tagBadge(t) {
  const map = { 'Active Member': ['t-aktif', 'Member Aktif'], 'Needs Nudge': ['t-nudge', 'Perlu Nudge'], 'Siap Upsell': ['t-upsell', 'Siap Upsell'], 'Tidak Aktif': ['t-pasif', 'Tidak Aktif'] };
  const m = map[t] || ['', t];
  return `<span class="badge ${m[0]}">${esc(m[1])}</span>`;
}
function statusBadge(s) {
  const k = s === 'Aktif' ? 'green' : s === 'Diblokir' ? 'red' : 'gray';
  return `<span class="badge ${k}"><span class="dot-s"></span>${esc(s)}</span>`;
}
function memAvatar(m, cls) { return `<span class="avatar ${cls || ''}" ${m.foto ? `style="background-image:url('${esc(m.foto)}')"` : ''}>${m.foto ? '' : esc(ini(m.nama))}</span>`; }
const emptyRow = (cols, txt) => `<tr><td colspan="${cols}"><div class="empty">${emptyArt()}<p>${esc(txt)}</p></div></td></tr>`;

// ==========================================================================
//  DASHBOARD
// ==========================================================================
TITLES.a_dash = 'Dashboard';
function donut(parts) {
  const R = 40, C = 2 * Math.PI * R, tot = parts.reduce((a, p) => a + p.v, 0) || 1; let off = 0;
  const segs = parts.map((p) => { const len = C * p.v / tot; const s = `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${p.c}" stroke-width="16" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 60 60)"/>`; off += len; return s; }).join('');
  return `<svg viewBox="0 0 120 120" width="150" height="150" role="img" aria-label="Distribusi status member"><circle cx="60" cy="60" r="${R}" fill="none" stroke="var(--primary-soft)" stroke-width="16"/>${segs}<text x="60" y="60" text-anchor="middle" font-size="17" font-weight="800" fill="var(--text)" font-family="inherit">${tot.toLocaleString('id-ID')}</text><text x="60" y="76" text-anchor="middle" font-size="9" fill="var(--text-muted)" font-family="inherit">Total</text></svg>`;
}
function dashData() {
  const d = S.d, now = new Date(), key = (dt) => dt.getFullYear() * 12 + dt.getMonth(), cur = key(now);
  const harga = {}; d.kursus.forEach((c) => { harga[c.course_id] = Number(c.harga) || 0; });
  const rev = {}, reg = {};
  d.akses.forEach((a) => { if (!a.beli) return; const k = key(new Date(a.beli)); rev[k] = (rev[k] || 0) + (harga[a.c] || 0); });
  d.members.forEach((m) => { if (!m.daftar) return; const k = key(new Date(m.daftar)); reg[k] = (reg[k] || 0) + 1; });
  const labels = [], vals = [];
  for (let i = 5; i >= 0; i--) { const dt = new Date(now.getFullYear(), now.getMonth() - i, 1); labels.push(BULAN[dt.getMonth()]); vals.push(rev[key(dt)] || 0); }
  const trend = (a, b) => (b ? Math.round((a - b) / b * 100) : (a ? 100 : 0));
  const dengan = d.members.filter((m) => m.kelas > 0);
  const nudge = d.members.filter((m) => tagList(m.tags).indexOf('Needs Nudge') >= 0).length;
  const pasif = d.members.filter((m) => m.status === 'Pasif' || tagList(m.tags).indexOf('Tidak Aktif') >= 0).length;
  return {
    aktif: d.members.filter((m) => m.status === 'Aktif').length, revBulan: rev[cur] || 0, selesai: dengan.length ? Math.round(dengan.reduce((a, m) => a + m.skor, 0) / dengan.length) : 0, nudge,
    tRev: trend(rev[cur] || 0, rev[cur - 1] || 0), tReg: trend(reg[cur] || 0, reg[cur - 1] || 0), labels, vals, pasif,
    ok: Math.max(0, d.members.length - pasif - nudge), total: d.members.length
  };
}
VIEWS.a_dash = function () {
  const D = dashData(), d = S.d;
  const kpi = (icon, v, l, t) => `<div class="kpi"><div class="top"><span class="kpi-ic">${ic(icon)}</span>${t === undefined ? '' : `<span class="trend ${t >= 0 ? 'up' : 'down'}">${ic(t >= 0 ? 'trend' : 'down', 'sm')} ${t >= 0 ? '+' : ''}${t}%</span>`}</div><div class="val">${v}</div><div class="lbl">${l}</div></div>`;
  const pct = (x) => (D.total ? Math.round(x * 100 / D.total) : 0);
  return `<div class="page-head"><div><h1>Ringkasan Admin</h1><p class="sub">Pantau pertumbuhan member, pendapatan akademi, dan keterlibatan kursus.</p></div>
      <div class="actions"><button class="btn soft" data-act="exportMember" data-f="xlsx">${ic('download', 'sm')} Ekspor Laporan</button>${isAdmin() ? `<button class="btn" data-act="kursusBaru">${ic('plus', 'sm')} Kursus Baru</button>` : ''}</div></div>
    <div class="kpis">${kpi('users', D.aktif.toLocaleString('id-ID'), 'Member Aktif', D.tReg)}${kpi('wallet', 'Rp' + rpS(D.revBulan), 'Pendapatan Bulan Ini', D.tRev)}${kpi('checkc', D.selesai + '%', 'Tingkat Penyelesaian')}${kpi('alert', D.nudge, 'Member Perlu Follow-up')}</div>
    <div class="admin-cols"><section class="panel"><div class="panel-title"><div><h2>Pendapatan & Pendaftaran</h2><p class="small muted">Pendapatan 6 bulan terakhir (berdasarkan pembelian akses)</p></div></div>
        ${lineChart(D.labels, D.vals, { area: true, gid: 'A', fmt: (x) => rpS(x), fmtY: (x) => rpS(x), aria: 'Grafik pendapatan 6 bulan terakhir', h: 240 })}</section>
      <section class="panel"><h2>Status Member</h2><p class="small muted mb16">Distribusi dari ${D.total.toLocaleString('id-ID')} peserta terdaftar</p>
        <div class="row" style="gap:18px;flex-wrap:wrap;justify-content:center">${donut([{ v: D.ok, c: '#7C4DFF' }, { v: D.pasif, c: '#B39DFF' }, { v: D.nudge, c: '#DCCFFF' }])}
        <div class="donut-legend"><div class="lg"><i style="background:#7C4DFF"></i>Aktif <b>${pct(D.ok)}%</b></div><div class="lg"><i style="background:#B39DFF"></i>Tidak Aktif <b>${pct(D.pasif)}%</b></div><div class="lg"><i style="background:#DCCFFF"></i>Perlu Diingatkan <b>${pct(D.nudge)}%</b></div></div></div></section></div>
    <section class="panel"><div class="panel-title"><div><h2>Aktivitas Terbaru</h2><p class="small muted">Aktivitas belajar member terbaru</p></div><button class="btn sm soft" data-act="nav" data-v="a_crm">Lihat Semua</button></div>
      <div class="tbl-wrap" style="box-shadow:none"><table class="tbl" style="min-width:560px"><thead><tr><th>Member</th><th>Aksi</th><th>Kursus</th><th>Waktu</th></tr></thead><tbody>
      ${d.aktivitas.length ? d.aktivitas.map((a) => `<tr><td><b>${esc(a.m)}</b></td><td><span class="badge green">${esc(a.a)}</span></td><td>${esc(a.k)}</td><td class="muted">${ago(a.w)}</td></tr>`).join('') : emptyRow(4, 'Belum ada aktivitas belajar.')}</tbody></table></div></section>`;
};

// ==========================================================================
//  UNGGAH FILE & EKSPOR
// ==========================================================================
ACT.unggah = (d, el) => {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = d.accept || '';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    if (f.size > 10 * 1048576) { toast('Unggah langsung maksimal 10 MB. Untuk berkas lebih besar, unggah manual ke folder Drive lalu tempel ID/URL-nya.', 'err'); return; }
    const html = el.innerHTML; el.disabled = true; el.innerHTML = '<span class="spin"></span> Mengunggah…';
    try {
      const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Gagal membaca berkas')); r.readAsDataURL(f); });
      const r = await api('apiUnggahFile', S.token, b64, f.name, d.tujuan || 'dokumen');
      const t = $(d.target); if (t) t.value = d.tujuan === 'thumbnail' ? r.thumb : r.fileId;
      const z = $(d.ukuran); if (z && !z.value) z.value = (r.ukuran / 1048576).toFixed(1).replace('.', ',') + ' MB';
      toast('Berkas diunggah: ' + r.nama, 'ok');
    } catch (e) { toast(errMsg(e), 'err'); }
    el.disabled = false; el.innerHTML = html;
  };
  inp.click();
};

ACT.exportMember = async (d) => {
  const rows = (S.view === 'a_crm' ? crmFiltered() : S.d.members).map((m) => ({ ID: m.id, Nama: m.nama, Email: m.email, 'No WA': m.wa, Status: m.status, Tag: m.tags, 'Kelas Aktif': m.kelas, 'Progres (%)': m.skor, 'Streak (hari)': m.streak, 'Terakhir Aktif': m.aktif ? fmtTgl(m.aktif) : '', 'Tgl Daftar': fmtTgl(m.daftar) }));
  if (d.f === 'pdf') {
    document.title = 'Laporan Member'; window.print(); return;
  }
  try {
    await loadScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Member');
    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    simpanBlob(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'laporan-member-' + todayStr() + '.xlsx');
    toast('Laporan Excel diunduh', 'ok');
  } catch (e) {                                        // cadangan: CSV
    const cols = Object.keys(rows[0] || { Nama: '' });
    const csv = [cols.join(',')].concat(rows.map((r) => cols.map((c) => '"' + String(r[c] === undefined ? '' : r[c]).replace(/"/g, '""') + '"').join(','))).join('\n');
    simpanBlob(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), 'laporan-member-' + todayStr() + '.csv');
    toast('Pustaka Excel tidak termuat — diunduh sebagai CSV', 'info');
  }
};

// ==========================================================================
//  KURSUS & MATERI (hanya admin)
// ==========================================================================
TITLES.a_kursus = 'Kursus';
VIEWS.a_kursus = function () {
  if (!isAdmin()) return emptyState('Akses dibatasi', 'Hanya admin yang dapat mengelola kursus.');
  const d = S.d; const q = S.ui.q.toLowerCase();
  const list = d.kursus.filter((c) => !q || (c.judul + c.kategori + c.instruktur).toLowerCase().indexOf(q) >= 0);
  const modul = {}; d.materi.forEach((m) => { modul[m.course_id] = (modul[m.course_id] || 0) + 1; });
  const mem = {}; d.akses.forEach((a) => { if (a.aktif) mem[a.c] = (mem[a.c] || 0) + 1; });
  return `<div class="page-head"><div><h1>Kursus</h1><p class="sub">Kelola kursus, modul, dan materi multi-format.</p></div><div class="actions"><button class="btn" data-act="kursusBaru">${ic('plus', 'sm')} Kursus Baru</button></div></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Kursus</th><th>Kategori</th><th>Modul</th><th>Member</th><th>Harga</th><th>Status</th><th class="no-print-col">Aksi</th></tr></thead><tbody>
    ${list.length ? list.map((c) => `<tr class="clickable" data-act="editKursus" data-id="${esc(c.course_id)}"><td><div class="who"><div class="thumb ${c.thumb ? '' : gcls(c.kategori)}" style="width:64px;flex:none;border-radius:10px;${c.thumb ? `background-image:url('${esc(c.thumb)}')` : ''}"><span class="glyph" style="font-size:14px">${c.thumb ? '' : esc(ini(c.kategori))}</span></div><div><div class="nm clamp2">${esc(c.judul)}</div><div class="em">${esc(c.instruktur)}</div></div></div></td>
      <td><span class="cat">${esc(c.kategori)}</span></td><td>${modul[c.course_id] || 0}</td><td>${mem[c.course_id] || 0}</td><td>${Number(c.harga) ? rp(c.harga) : 'Gratis'}</td>
      <td>${c.status_terbit === 'TERBIT' ? '<span class="badge green">Terbit</span>' : '<span class="badge gray">Draft</span>'}${yaTidakJs(c.populer) ? ' <span class="badge">Populer</span>' : ''}</td>
      <td data-stop class="no-print-col"><div class="row"><button class="icon-btn plain sm" data-act="editKursus" data-id="${esc(c.course_id)}" aria-label="Kelola ${esc(c.judul)}">${ic('edit', 'sm')}</button><button class="icon-btn plain sm" data-act="hapusKursus" data-id="${esc(c.course_id)}" aria-label="Hapus ${esc(c.judul)}">${ic('trash', 'sm')}</button></div></td></tr>`).join('') : emptyRow(7, 'Belum ada kursus. Klik "Kursus Baru".')}</tbody></table></div>`;
};
const yaTidakJs = (v) => String(v).toUpperCase() === 'YA' || v === true;
ACT.editKursus = (d) => go('a_kursus_edit', { id: d.id });
ACT.kursusBaru = () => formKursus(null);
ACT.hapusKursus = async (d) => {
  const c = courseById(d.id);
  if (!(await confirmBox({ title: 'Hapus kursus?', text: `"${c.judul}" beserta seluruh modulnya akan dihapus permanen.`, ok: 'Hapus', danger: true }))) return;
  const ok = await aksi(null, () => api('apiHapusKursus', S.token, d.id), 'Kursus dihapus');
  if (ok && S.view === 'a_kursus_edit') back();
};
function formKursus(id) {
  const c = id ? courseById(id) : { course_id: '', judul: '', deskripsi_singkat: '', kategori: '', level: 'Pemula', instruktur: '', peran_instruktur: '', foto_instruktur: '', rating: 4.5, jumlah_ulasan: 0, harga: 0, thumbnail_url: '', populer: 'TIDAK', urutan_populer: 0, status_terbit: 'DRAFT' };
  const kats = Array.from(new Set(S.d.kursus.map((k) => k.kategori)));
  openModal(`<div class="modal-head"><h2>${id ? 'Ubah Kursus' : 'Kursus Baru'}</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <div id="kForm"><input type="hidden" name="course_id" value="${esc(c.course_id)}"><div class="form-grid">
    <div class="field full"><label for="kJ">Judul kelas</label><input id="kJ" name="judul" class="input" value="${esc(c.judul)}" maxlength="140"></div>
    <div class="field full"><label for="kD">Deskripsi singkat</label><textarea id="kD" name="deskripsi_singkat" class="textarea" style="min-height:80px" maxlength="400">${esc(c.deskripsi_singkat)}</textarea></div>
    <div class="field"><label for="kK">Kategori</label><input id="kK" name="kategori" class="input" list="katList" value="${esc(c.kategori)}"><datalist id="katList">${kats.map((k) => `<option value="${esc(k)}">`).join('')}</datalist></div>
    <div class="field"><label for="kL">Level</label><select id="kL" name="level" class="select">${['Pemula', 'Menengah', 'Lanjut'].map((l) => `<option ${c.level === l ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field"><label for="kI">Instruktur</label><input id="kI" name="instruktur" class="input" value="${esc(c.instruktur)}"></div>
    <div class="field"><label for="kP">Peran instruktur</label><input id="kP" name="peran_instruktur" class="input" value="${esc(c.peran_instruktur)}"></div>
    <div class="field"><label for="kH">Harga (Rp)</label><input id="kH" name="harga" class="input" type="number" min="0" inputmode="numeric" value="${esc(c.harga)}"></div>
    <div class="field"><label for="kR">Rating (0–5)</label><input id="kR" name="rating" class="input" type="number" min="0" max="5" step="0.1" value="${esc(c.rating)}"></div>
    <div class="field full"><label for="kT">Thumbnail (URL https / link Drive)</label><div class="row"><input id="kT" name="thumbnail_url" class="input grow" value="${esc(c.thumbnail_url)}" placeholder="https://…"><button class="btn sm soft" data-act="unggah" data-accept="image/*" data-target="#kT" data-tujuan="thumbnail">${ic('upload', 'sm')} Unggah</button></div></div>
    <div class="field full"><label for="kF">Foto instruktur (URL)</label><input id="kF" name="foto_instruktur" class="input" value="${esc(c.foto_instruktur)}" placeholder="https://…"></div>
    <div class="field"><label for="kS">Status</label><select id="kS" name="status_terbit" class="select"><option value="DRAFT" ${c.status_terbit !== 'TERBIT' ? 'selected' : ''}>Draft</option><option value="TERBIT" ${c.status_terbit === 'TERBIT' ? 'selected' : ''}>Terbit</option></select></div>
    <div class="field"><label for="kU">Urutan di Kelas Populer</label><input id="kU" name="urutan_populer" class="input" type="number" min="0" value="${esc(c.urutan_populer)}"></div>
    <div class="field full"><label class="check"><input type="checkbox" name="populer" ${yaTidakJs(c.populer) ? 'checked' : ''}> Tampilkan di "Kelas Populer"</label></div></div></div>
    <div class="modal-foot"><button class="btn ghost" data-act="closeModal">Batal</button><button class="btn" data-act="simpanKursus">Simpan</button></div>`, { wide: true, label: 'Form kursus' });
}
ACT.simpanKursus = async (d, el) => {
  const f = formData($('#kForm'));
  if (String(f.judul).trim().length < 3) { toast('Judul kelas minimal 3 karakter.', 'err'); return; }
  if (Number(f.harga) < 0 || isNaN(Number(f.harga))) { toast('Harga harus angka positif.', 'err'); return; }
  const ok = await aksi(el, () => api('apiSimpanKursus', S.token, f), 'Kursus disimpan');
  if (ok) closeModal();
};

TITLES.a_kursus_edit = 'Kelola Kursus';
const mAdm = (cid) => S.d.materi.filter((m) => m.course_id === cid).sort((a, b) => Number(a.urutan) - Number(b.urutan));
VIEWS.a_kursus_edit = function (p) {
  const c = courseById(p.id); if (!c) return emptyState('Kursus tidak ditemukan', '', '<button class="btn" data-act="back">Kembali</button>');
  const ms = mAdm(c.course_id);
  return `<div class="crumbs"><button data-act="back">${ic('arrowl', 'sm')} Kursus</button><span>/</span><b>${esc(c.judul)}</b></div>
    <div class="page-head"><div><h1 style="font-size:24px">${esc(c.judul)}</h1><p class="sub">${esc(c.kategori)} • ${esc(c.instruktur)} • ${Number(c.harga) ? rp(c.harga) : 'Gratis'} • ${c.status_terbit === 'TERBIT' ? 'Terbit' : 'Draft'}</p></div>
      <div class="actions"><button class="btn soft" data-act="ubahKursus" data-id="${esc(c.course_id)}">${ic('edit', 'sm')} Ubah Info</button><button class="btn" data-act="materiBaru" data-id="${esc(c.course_id)}">${ic('plus', 'sm')} Tambah Materi</button></div></div>
    <section class="panel"><div class="panel-title"><h2>Kurikulum & Learning Path</h2><span class="small muted">${ms.length} modul • atur urutan dengan tombol panah</span></div>
    ${ms.length ? ms.map((m, i) => `<div class="file-row"><span class="file-ic">${ic(TIPE_IC[m.tipe === 'embed' ? 'video' : m.tipe] || 'file')}</span>
      <div class="grow"><div class="bold clamp2">${i + 1}. ${esc(m.judul)}</div><div class="small muted">${TIPE_LBL[m.tipe === 'embed' ? 'video' : m.tipe] || m.tipe} • ${m.durasi_menit} menit${String(m.wajib_urut) === 'YA' ? ' • Wajib berurutan' : ''}${m.sumber ? '' : ' • <span style="color:var(--warning-text)">sumber belum diisi</span>'}</div></div>
      <div class="row" style="gap:4px"><button class="icon-btn plain sm" ${i === 0 ? 'disabled' : ''} data-act="geserMateri" data-id="${esc(m.materi_id)}" data-dir="-1" aria-label="Naikkan">${ic('up', 'sm')}</button><button class="icon-btn plain sm" ${i === ms.length - 1 ? 'disabled' : ''} data-act="geserMateri" data-id="${esc(m.materi_id)}" data-dir="1" aria-label="Turunkan">${ic('down', 'sm')}</button>
      <button class="icon-btn plain sm" data-act="ubahMateri" data-id="${esc(m.materi_id)}" aria-label="Ubah materi">${ic('edit', 'sm')}</button><button class="icon-btn plain sm" data-act="hapusMateri" data-id="${esc(m.materi_id)}" aria-label="Hapus materi">${ic('trash', 'sm')}</button></div></div>`).join('') : emptyState('Belum ada materi', 'Tambahkan modul pertama untuk kursus ini.', `<button class="btn" data-act="materiBaru" data-id="${esc(c.course_id)}">Tambah Materi</button>`)}</section>`;
};
ACT.ubahKursus = (d) => formKursus(d.id);
ACT.geserMateri = async (d) => {
  const m = S.d.materi.find((x) => x.materi_id === d.id); const ms = mAdm(m.course_id); const i = ms.findIndex((x) => x.materi_id === d.id); const j = i + Number(d.dir);
  if (j < 0 || j >= ms.length) return;
  [ms[i], ms[j]] = [ms[j], ms[i]]; ms.forEach((x, k) => { x.urutan = k + 1; });
  render(true);
  try { await api('apiUrutMateri', S.token, m.course_id, ms.map((x) => x.materi_id)); } catch (e) { toast(errMsg(e), 'err'); refreshBoot(true); }
};
ACT.hapusMateri = async (d) => {
  const m = S.d.materi.find((x) => x.materi_id === d.id);
  if (!(await confirmBox({ title: 'Hapus materi?', text: `"${m.judul}" akan dihapus permanen.`, ok: 'Hapus', danger: true }))) return;
  aksi(null, () => api('apiHapusMateri', S.token, d.id), 'Materi dihapus');
};
ACT.materiBaru = (d) => formMateri(d.id, null);
ACT.ubahMateri = (d) => { const m = S.d.materi.find((x) => x.materi_id === d.id); formMateri(m.course_id, m); };
const SRC_HINT = { video: ['URL YouTube (unlisted)', 'https://youtu.be/… atau ID 11 karakter. Hanya youtube.com / youtu.be.'], embed: ['URL YouTube (unlisted)', 'Hanya youtube.com / youtu.be.'], link: ['URL tautan', 'Harus diawali https://'], dokumen: ['ID / URL berkas Google Drive', 'Unggah ≤10 MB lewat tombol, atau tempel ID/URL file di folder Materi_Dokumen.'], zip: ['ID / URL berkas .zip di Drive', 'Maksimal 50 MB. Berkas besar: unggah manual ke Drive lalu tempel ID-nya.'] };
function lampRow(l) {
  l = l || { nama: '', tipe: 'dokumen', sumber: '', ukuran: '' };
  return `<div class="lamp-row file-row" style="flex-wrap:wrap"><input class="input grow" data-k="nama" placeholder="Nama lampiran" value="${esc(l.nama)}" aria-label="Nama lampiran" style="min-width:140px">
    <select class="select" data-k="tipe" aria-label="Tipe lampiran" style="width:120px"><option value="dokumen" ${l.tipe === 'dokumen' ? 'selected' : ''}>Dokumen</option><option value="zip" ${l.tipe === 'zip' ? 'selected' : ''}>ZIP</option><option value="link" ${l.tipe === 'link' ? 'selected' : ''}>Link</option></select>
    <input class="input grow" data-k="sumber" placeholder="ID/URL Drive atau https://…" value="${esc(l.sumber)}" aria-label="Sumber lampiran" style="min-width:160px"><input class="input" data-k="ukuran" placeholder="Ukuran" value="${esc(l.ukuran)}" aria-label="Ukuran" style="width:90px">
    <button class="icon-btn plain sm" data-act="hapusLamp" aria-label="Hapus lampiran">${ic('trash', 'sm')}</button></div>`;
}
function formMateri(cid, m) {
  m = m || { materi_id: '', judul: '', tipe: 'video', sumber: '', durasi_menit: 10, wajib_urut: 'YA', ringkasan: '', lampiran: '' };
  let lamp = []; try { lamp = m.lampiran ? JSON.parse(m.lampiran) : []; } catch (e) { lamp = []; }
  const tipe = m.tipe === 'embed' ? 'video' : m.tipe;
  openModal(`<div class="modal-head"><h2>${m.materi_id ? 'Ubah Materi' : 'Tambah Materi'}</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <div id="mForm"><input type="hidden" name="materi_id" value="${esc(m.materi_id)}"><input type="hidden" name="course_id" value="${esc(cid)}">
    <div class="form-grid"><div class="field full"><label for="mJ">Judul materi</label><input id="mJ" name="judul" class="input" value="${esc(m.judul)}" maxlength="140"></div>
    <div class="field"><label for="mT">Tipe</label><select id="mT" name="tipe" class="select" data-change="tipeMateri"><option value="video" ${tipe === 'video' ? 'selected' : ''}>Video (YouTube)</option><option value="dokumen" ${tipe === 'dokumen' ? 'selected' : ''}>Dokumen</option><option value="link" ${tipe === 'link' ? 'selected' : ''}>Link</option><option value="zip" ${tipe === 'zip' ? 'selected' : ''}>ZIP</option></select></div>
    <div class="field"><label for="mD">Durasi (menit)</label><input id="mD" name="durasi_menit" class="input" type="number" min="0" max="600" value="${esc(m.durasi_menit)}"></div>
    <div class="field full"><label for="mS" id="mSL">${SRC_HINT[tipe][0]}</label><div class="row"><input id="mS" name="sumber" class="input grow" value="${esc(m.sumber)}"><button class="btn sm soft ${tipe === 'dokumen' || tipe === 'zip' ? '' : 'hide'}" id="mUp" data-act="unggah" data-accept="${tipe === 'zip' ? '.zip' : '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt'}" data-target="#mS" data-tujuan="dokumen">${ic('upload', 'sm')} Unggah</button></div><span class="hint" id="mSH">${SRC_HINT[tipe][1]}</span></div>
    <div class="field full"><label for="mR">Ringkasan</label><textarea id="mR" name="ringkasan" class="textarea" style="min-height:80px" maxlength="1500">${esc(m.ringkasan)}</textarea></div>
    <div class="field full"><label class="check"><input type="checkbox" name="wajib_urut" ${String(m.wajib_urut) === 'YA' ? 'checked' : ''}> Wajib berurutan (terkunci sampai modul sebelumnya selesai)</label></div>
    <div class="field full"><div class="row between"><label class="label">Materi pendukung (dokumen, link, .zip)</label><button class="btn sm soft" data-act="addLamp">${ic('plus', 'sm')} Tambah</button></div><div id="lampList" class="mt8">${lamp.map(lampRow).join('')}</div></div></div></div>
    <div class="modal-foot"><button class="btn ghost" data-act="closeModal">Batal</button><button class="btn" data-act="simpanMateri">Simpan</button></div>`, { wide: true, label: 'Form materi' });
}
ACT.addLamp = () => { $('#lampList').insertAdjacentHTML('beforeend', lampRow()); };
ACT.hapusLamp = (d, el) => { el.closest('.lamp-row').remove(); };
ACT.simpanMateri = async (d, el) => {
  const f = formData($('#mForm'));
  f.wajib_urut = f.wajib_urut ? 'YA' : 'TIDAK';
  f.lampiran = $$('#lampList .lamp-row').map((r) => ({ nama: $('[data-k=nama]', r).value, tipe: $('[data-k=tipe]', r).value, sumber: $('[data-k=sumber]', r).value, ukuran: $('[data-k=ukuran]', r).value })).filter((l) => l.nama.trim());
  if (String(f.judul).trim().length < 2) { toast('Judul materi wajib diisi.', 'err'); return; }
  const ok = await aksi(el, () => api('apiSimpanMateri', S.token, f), 'Materi disimpan');
  if (ok) closeModal();
};

// ==========================================================================
//  CRM MEMBER
// ==========================================================================
TITLES.a_crm = 'CRM Member';
function crmFiltered() {
  const f = S.ui.crm; const q = (f.q || S.ui.q || '').toLowerCase();
  let list = S.d.members.filter((m) => {
    if (q && (m.nama + ' ' + m.email).toLowerCase().indexOf(q) < 0) return false;
    if (f.status && m.status !== f.status) return false;
    if (f.tag && tagList(m.tags).indexOf(f.tag) < 0) return false;
    if (f.prog === 'rendah' && m.skor > 33) return false;
    if (f.prog === 'sedang' && (m.skor < 34 || m.skor > 66)) return false;
    if (f.prog === 'tinggi' && m.skor < 67) return false;
    return true;
  });
  const k = f.sort, dir = f.dir === 'asc' ? 1 : -1;
  list.sort((a, b) => {
    let x = a[k], y = b[k];
    if (k === 'aktif' || k === 'daftar') { x = x ? new Date(x).getTime() : 0; y = y ? new Date(y).getTime() : 0; }
    else if (typeof x === 'string') { x = x.toLowerCase(); y = String(y).toLowerCase(); }
    return (x > y ? 1 : x < y ? -1 : 0) * dir;
  });
  return list;
}
const PER = 10;
function crmTable() {
  const f = S.ui.crm; const list = crmFiltered(); const pages = Math.max(1, Math.ceil(list.length / PER)); if (f.page > pages) f.page = pages;
  const rows = list.slice((f.page - 1) * PER, f.page * PER);
  const th = (k, l) => `<th><button data-act="crmSort" data-k="${k}" aria-label="Urutkan berdasarkan ${l}">${l}${f.sort === k ? ic(f.dir === 'asc' ? 'up' : 'down', 'sm') : ''}</button></th>`;
  const allSel = rows.length && rows.every((m) => f.sel[m.id]);
  const pg = []; for (let i = 1; i <= pages; i++) { if (i === 1 || i === pages || Math.abs(i - f.page) <= 1) pg.push(i); else if (pg[pg.length - 1] !== '…') pg.push('…'); }
  return `<div class="tbl-wrap" id="printArea"><table class="tbl"><thead><tr><th style="width:40px" class="no-print-col" data-stop><input type="checkbox" ${allSel ? 'checked' : ''} data-change="crmSelAll" aria-label="Pilih semua di halaman ini" style="width:18px;height:18px;accent-color:var(--primary)"></th>${th('nama', 'Member')}${th('kelas', 'Kursus')}${th('skor', 'Progres')}<th>Tag</th>${th('aktif', 'Terakhir Aktif')}${th('status', 'Status')}<th class="no-print-col">Aksi</th></tr></thead><tbody>
    ${rows.length ? rows.map((m) => `<tr class="clickable" data-act="crmBuka" data-id="${esc(m.id)}"><td data-stop class="no-print-col"><input type="checkbox" ${f.sel[m.id] ? 'checked' : ''} data-change="crmSel" data-id="${esc(m.id)}" aria-label="Pilih ${esc(m.nama)}" style="width:18px;height:18px;accent-color:var(--primary)"></td>
      <td><div class="who">${memAvatar(m)}<div style="min-width:0"><div class="nm ellipsis">${esc(m.nama)}</div><div class="em ellipsis">${esc(m.email)}</div></div></div></td><td>${m.kelas} Terdaftar</td>
      <td><div class="mini-bar">${progBar(m.skor)}<b class="small">${m.skor}%</b></div></td><td><div class="row wrap" style="gap:4px">${tagList(m.tags).filter((t) => t.indexOf('Minat:') !== 0).slice(0, 2).map(tagBadge).join('') || '<span class="muted small">—</span>'}</div></td>
      <td class="muted small">${ago(m.aktif)}</td><td>${statusBadge(m.status)}</td>
      <td data-stop class="no-print-col"><div class="row" style="gap:4px"><button class="icon-btn plain sm" data-act="kirimKe" data-id="${esc(m.id)}" aria-label="Kirim pesan ke ${esc(m.nama)}">${ic('msg', 'sm')}</button></div></td></tr>`).join('') : emptyRow(8, 'Tidak ada member yang cocok dengan filter.')}</tbody></table>
    <div class="pager no-print"><span class="small muted">Menampilkan <b>${list.length ? (f.page - 1) * PER + 1 : 0}–${Math.min(list.length, f.page * PER)}</b> dari <b>${list.length.toLocaleString('id-ID')}</b> member</span>
    <div class="pages"><button class="btn sm ghost" ${f.page <= 1 ? 'disabled' : ''} data-act="crmPage" data-p="${f.page - 1}">Sebelumnya</button>${pg.map((p) => p === '…' ? '<span class="muted">…</span>' : `<button class="pg ${p === f.page ? 'active' : ''}" data-act="crmPage" data-p="${p}" aria-label="Halaman ${p}" ${p === f.page ? 'aria-current="page"' : ''}>${p}</button>`).join('')}<button class="btn sm ghost" ${f.page >= pages ? 'disabled' : ''} data-act="crmPage" data-p="${f.page + 1}">Berikutnya</button></div></div></div>`;
}
VIEWS.a_crm = function () {
  const f = S.ui.crm; const tags = Array.from(new Set(S.d.members.flatMap((m) => tagList(m.tags)).filter((t) => t.indexOf('Minat:') !== 0))).sort();
  const nsel = Object.keys(f.sel).filter((k) => f.sel[k]).length;
  return `<div class="page-head no-print"><div><h1>CRM Member</h1><p class="sub">Kelola peserta, pantau progres kursus, dan kirim pengingat yang tepat sasaran.</p></div>
    <div class="actions"><button class="btn ghost sm" data-act="exportMember" data-f="xlsx">${ic('sheet', 'sm')} Ekspor Excel</button><button class="btn ghost sm" data-act="exportMember" data-f="pdf">${ic('file', 'sm')} Ekspor PDF</button><button class="btn soft sm" data-act="memberBaru">${ic('plus', 'sm')} Tambah Member</button><button class="btn sm" data-act="kirimPilihan">${ic('send', 'sm')} Kirim Pesan${nsel ? ' (' + nsel + ')' : ''}</button></div></div>
    <div class="filters mb16 no-print"><div class="search" style="max-width:320px"><svg class="i"><use href="#i-search"/></svg><input class="input" style="padding-left:40px" id="crmQ" placeholder="Cari nama atau email member…" value="${esc(f.q)}" data-input="crmCari" aria-label="Cari member"></div>
      <select class="select pill" data-change="crmFilter" data-k="status" aria-label="Filter status"><option value="">Status</option>${['Aktif', 'Pasif', 'Diblokir'].map((s) => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <select class="select pill" data-change="crmFilter" data-k="tag" aria-label="Filter tag"><option value="">Tag</option>${tags.map((s) => `<option ${f.tag === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
      <select class="select pill" data-change="crmFilter" data-k="prog" aria-label="Filter progres"><option value="">Progres</option><option value="rendah" ${f.prog === 'rendah' ? 'selected' : ''}>0–33%</option><option value="sedang" ${f.prog === 'sedang' ? 'selected' : ''}>34–66%</option><option value="tinggi" ${f.prog === 'tinggi' ? 'selected' : ''}>67–100%</option></select></div>
    <div id="crmTbl">${crmTable()}</div>`;
};
function crmRefresh() { const t = $('#crmTbl'); if (t) t.innerHTML = crmTable(); }
ACT.crmBuka = (d) => go('a_crm_profil', { id: d.id });
ACT.crmSort = (d) => { const f = S.ui.crm; if (f.sort === d.k) f.dir = f.dir === 'asc' ? 'desc' : 'asc'; else { f.sort = d.k; f.dir = 'asc'; } crmRefresh(); };
ACT.crmPage = (d) => { S.ui.crm.page = Number(d.p); crmRefresh(); };
ACT.kirimKe = (d) => komposisi([d.id]);
ACT.kirimPilihan = () => komposisi(Object.keys(S.ui.crm.sel).filter((k) => S.ui.crm.sel[k]));
ACT.memberBaru = () => {
  openModal(`<div class="modal-head"><h2>Tambah Member</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <div id="nmForm"><div class="field"><label for="nmN">Nama</label><input id="nmN" name="nama" class="input" maxlength="80"></div><div class="field"><label for="nmE">Email</label><input id="nmE" name="email" type="email" class="input"></div>
    <div class="field"><label for="nmW">Nomor WhatsApp (opsional)</label><input id="nmW" name="no_wa" class="input" inputmode="tel" placeholder="08xxxxxxxxxx"></div></div>
    <div class="modal-foot"><button class="btn ghost" data-act="closeModal">Batal</button><button class="btn" data-act="simpanMemberBaru">Simpan</button></div>`);
};
ACT.simpanMemberBaru = async (d, el) => {
  const f = formData($('#nmForm'));
  if (f.nama.trim().length < 2) { toast('Nama minimal 2 karakter.', 'err'); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email.trim())) { toast('Format email tidak valid.', 'err'); return; }
  if (f.no_wa && !WA_RE.test(f.no_wa.replace(/[\s-]/g, ''))) { toast('Nomor WhatsApp tidak valid.', 'err'); return; }
  if (S.d.members.some((m) => m.email.toLowerCase() === f.email.trim().toLowerCase())) { toast('Email sudah terdaftar.', 'err'); return; }
  const ok = await aksi(el, () => api('apiTambahMember', S.token, f), 'Member ditambahkan'); if (ok) closeModal();
};

// ---------- Profil CRM ----------
TITLES.a_crm_profil = 'Profil Member';
async function muatDetail(id) {
  try { S.ui.detail[id] = await api('apiDetailMember', S.token, id); }
  catch (e) { S.ui.detail[id] = { error: errMsg(e) }; }
  if (S.view === 'a_crm_profil' && S.params.id === id) render(true);
}
VIEWS.a_crm_profil = function (p) {
  const m = memberById(p.id); if (!m) return emptyState('Member tidak ditemukan', '', '<button class="btn" data-act="back">Kembali</button>');
  const dt = S.ui.detail[p.id]; if (!dt) muatDetail(p.id);
  const tab = S.ui.pt['crm_' + p.id] || 'ringkasan';
  const TB = (k, l) => `<button class="tab ${tab === k ? 'active' : ''}" role="tab" aria-selected="${tab === k}" data-act="crmTab" data-t="${k}" data-id="${esc(p.id)}">${l}</button>`;
  let body;
  if (!dt) body = skeletonView(2);
  else if (dt.error) body = `<div class="empty"><p>${esc(dt.error)}</p><button class="btn sm" data-act="crmMuat" data-id="${esc(p.id)}">Coba lagi</button></div>`;
  else if (tab === 'ringkasan') {
    const sr = seriesJam('mingguan', dt.hari);
    body = `<div class="stats four mb16">${[[m.kelas * 25, m.kelas, 'Kelas aktif'], [m.skor, m.skor + '%', 'Skor progres'], [m.streak / 7 * 100, m.streak + ' hari', 'Streak'], [0, ago(m.aktif), 'Terakhir aktif']].map((x, i) => `<div class="stat">${i < 3 ? ring(x[0]) : `<span class="kpi-ic">${ic('clock')}</span>`}<div><b>${x[1]}</b><span>${x[2]}</span></div></div>`).join('')}</div>
      <section class="panel"><h2 class="mb8">Jam Belajar Minggu Ini</h2>${lineChart(sr.labels, sr.vals, { max: 5, unit: 'j', aria: 'Jam belajar mingguan ' + m.nama, gid: 'P' })}</section>`;
  } else if (tab === 'kelas') {
    body = `<div class="row between mb8"><h2>Kelas</h2><button class="btn sm soft" data-act="beriAkses" data-id="${esc(p.id)}">${ic('plus', 'sm')} Beri Akses</button></div><div class="tbl-wrap"><table class="tbl" style="min-width:640px"><thead><tr><th>Kelas</th><th>Progres</th><th>Tgl Beli</th><th>Berakhir</th><th>Status</th><th>Aksi</th></tr></thead><tbody>
      ${dt.kelas.length ? dt.kelas.map((k) => `<tr><td><b>${esc(k.judul)}</b><div class="small muted">${esc(k.order || '')}${k.alasan ? ' • ' + esc(k.alasan) : ''}</div></td><td><div class="mini-bar">${progBar(k.modul ? Math.round(k.selesai * 100 / k.modul) : 0)}<span class="small">${k.selesai}/${k.modul}</span></div></td><td>${fmtTgl(k.beli)}</td><td>${k.akhir ? fmtTgl(k.akhir) : 'Selamanya'}</td><td>${k.aktif ? '<span class="badge green">Aktif</span>' : '<span class="badge gray">Nonaktif</span>'}</td>
      <td>${k.aktif ? `<button class="btn sm ghost" data-act="cabutAkses" data-id="${esc(k.akses_id)}" data-m="${esc(p.id)}">Cabut</button>` : ''}</td></tr>`).join('') : emptyRow(6, 'Belum memiliki kelas.')}</tbody></table></div>`;
  } else if (tab === 'notifikasi') {
    body = `<div class="row between mb8"><h2>Riwayat Notifikasi</h2><button class="btn sm" data-act="kirimKe" data-id="${esc(p.id)}">${ic('send', 'sm')} Kirim Pesan</button></div>${dt.logs.length ? dt.logs.map((l) => `<div class="file-row"><span class="file-ic">${ic(l.kanal === 'WA' ? 'wa' : 'mail')}</span><div class="grow"><b>${esc(NOTIF_TRIGGERS_LBL(l.event))}</b><div class="small muted">${esc(l.kanal)} • ${ago(l.waktu)}${l.pesan_error ? ' • ' + esc(l.pesan_error) : ''}</div></div><span class="badge ${l.status_kirim === 'Terkirim' ? 'green' : 'red'}">${esc(l.status_kirim)}</span></div>`).join('') : '<p class="muted">Belum ada notifikasi terkirim.</p>'}`;
  } else {
    body = `<div class="field"><label for="catIsi">Tambah catatan internal</label><textarea id="catIsi" class="textarea" style="min-height:80px" maxlength="1000" placeholder="Misal: sudah dihubungi via WA, tertarik kelas lanjutan…"></textarea></div><button class="btn sm mb16" data-act="tambahCatatan" data-id="${esc(p.id)}">Simpan Catatan</button>
      ${dt.catatan.map((c) => `<div class="note"><div class="row between"><span class="badge">${esc(c.jenis)}</span><span class="xs muted">${ago(c.waktu)} • ${esc(c.oleh)}</span></div><p class="mt8">${esc(c.isi)}</p></div>`).join('') || '<p class="muted">Belum ada catatan.</p>'}`;
  }
  return `<div class="crumbs"><button data-act="back">${ic('arrowl', 'sm')} CRM Member</button><span>/</span><b>${esc(m.nama)}</b></div>
    <section class="panel mb16"><div class="crm-head"><div class="row" style="gap:16px">${memAvatar(m, 'lg')}<div class="grow"><div class="row wrap"><h1 style="font-size:22px">${esc(m.nama)}</h1>${statusBadge(m.status)}</div><div class="small muted">${esc(m.email)}${m.wa ? ' • ' + esc(m.wa) : ''}</div><div class="small muted">Bergabung ${fmtTgl(m.daftar)}${m.optOut ? ' • <span style="color:var(--danger-text)">Opt-out notifikasi</span>' : ''}</div></div></div>
      <div class="row wrap">${tagList(m.tags).map(tagBadge).join('') || '<span class="small muted">Belum ada tag</span>'}<button class="btn sm ghost" data-act="ubahTag" data-id="${esc(p.id)}">${ic('tag', 'sm')} Ubah Tag</button><button class="btn sm ghost" data-act="ubahMember" data-id="${esc(p.id)}">${ic('edit', 'sm')} Ubah Profil</button><button class="btn sm" data-act="kirimKe" data-id="${esc(p.id)}">${ic('send', 'sm')} Kirim Pesan</button></div></div></section>
    <div class="tabs" role="tablist">${TB('ringkasan', 'Ringkasan')}${TB('kelas', 'Kelas')}${TB('notifikasi', 'Notifikasi')}${TB('catatan', 'Catatan')}</div>${body}`;
};
const NOTIF_TRIGGERS_LBL = (e) => (S.d.triggers && S.d.triggers[e] ? S.d.triggers[e].label : e || 'Pesan');
ACT.crmTab = (d) => { S.ui.pt['crm_' + d.id] = d.t; render(true); };
ACT.crmMuat = (d) => { delete S.ui.detail[d.id]; render(true); };
function refreshDetail(id) { delete S.ui.detail[id]; if (S.view === 'a_crm_profil') render(true); }
ACT.tambahCatatan = async (d, el) => {
  const t = $('#catIsi').value.trim(); if (t.length < 2) { toast('Catatan tidak boleh kosong.', 'err'); return; }
  if (await aksi(el, () => api('apiTambahCatatan', S.token, d.id, t), 'Catatan disimpan', false)) refreshDetail(d.id);
};
ACT.ubahTag = (d) => {
  const m = memberById(d.id); const sug = ['Active Member', 'Needs Nudge', 'Siap Upsell', 'Tidak Aktif', 'Premium'];
  openModal(`<div class="modal-head"><h2>Ubah Tag</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <div class="field"><label for="tagIn">Tag (pisahkan dengan koma)</label><input id="tagIn" class="input" value="${esc(tagList(m.tags).join(', '))}"></div>
    <div class="var-chips mb16">${sug.map((s) => `<button class="var-chip" data-act="tagSug" data-t="${esc(s)}">+ ${esc(s)}</button>`).join('')}</div>
    <div class="modal-foot"><button class="btn ghost" data-act="closeModal">Batal</button><button class="btn" data-act="simpanTag" data-id="${esc(d.id)}">Simpan</button></div>`);
};
ACT.tagSug = (d) => { const i = $('#tagIn'); const a = i.value.split(',').map((s) => s.trim()).filter(Boolean); if (a.indexOf(d.t) < 0) a.push(d.t); i.value = a.join(', '); };
ACT.simpanTag = async (d, el) => {
  const arr = $('#tagIn').value.split(',').map((s) => s.trim()).filter(Boolean); const m = memberById(d.id); const old = m.tags;
  m.tags = arr.join(','); closeModal(); render(true);                     // optimistic
  try { await api('apiSimpanTag', S.token, d.id, arr); toast('Tag diperbarui', 'ok'); refreshDetail(d.id); refreshBoot(true); }
  catch (e) { m.tags = old; render(true); toast(errMsg(e), 'err'); }
};
ACT.ubahMember = (d) => {
  const m = memberById(d.id);
  openModal(`<div class="modal-head"><h2>Ubah Profil Member</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <div id="umForm"><div class="field"><label for="umN">Nama</label><input id="umN" name="nama" class="input" value="${esc(m.nama)}"></div><div class="field"><label for="umW">Nomor WhatsApp</label><input id="umW" name="no_wa" class="input" inputmode="tel" value="${esc(m.wa)}" placeholder="08xxxxxxxxxx"></div>
    <div class="field"><label for="umS">Status</label><select id="umS" name="status" class="select">${['Aktif', 'Pasif', 'Diblokir'].map((s) => `<option ${m.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    <label class="check"><input type="checkbox" name="opt_out" ${m.optOut ? 'checked' : ''}> Opt-out notifikasi (tidak menerima pesan)</label></div>
    <div class="modal-foot"><button class="btn ghost" data-act="closeModal">Batal</button><button class="btn" data-act="simpanUbahMember" data-id="${esc(d.id)}">Simpan</button></div>`);
};
ACT.simpanUbahMember = async (d, el) => {
  const f = formData($('#umForm')); f.member_id = d.id;
  if (f.no_wa && !WA_RE.test(f.no_wa.replace(/[\s-]/g, ''))) { toast('Nomor WhatsApp tidak valid.', 'err'); return; }
  if (await aksi(el, () => api('apiUbahMember', S.token, f), 'Profil diperbarui')) { closeModal(); refreshDetail(d.id); }
};
ACT.beriAkses = (d) => {
  const m = memberById(d.id); const punya = {}; (S.ui.detail[d.id] ? S.ui.detail[d.id].kelas || [] : []).forEach((k) => { if (k.aktif) punya[k.course_id] = 1; });
  openModal(`<div class="modal-head"><h2>Beri Akses Kelas</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <p class="muted small mb16">Untuk ${esc(m.nama)}. Alasan dicatat pada riwayat.</p><div id="baForm"><div class="field"><label for="baC">Kelas</label><select id="baC" name="course_id" class="select">${S.d.kursus.filter((c) => !punya[c.course_id]).map((c) => `<option value="${esc(c.course_id)}">${esc(c.judul)}</option>`).join('')}</select></div>
    <div class="field"><label for="baA">Alasan</label><input id="baA" name="alasan" class="input" maxlength="200" placeholder="Misal: kompensasi, hadiah, transfer manual"></div>
    <div class="field"><label for="baT">Berakhir pada (opsional)</label><input id="baT" name="akhir" type="date" class="input" min="${todayStr(new Date(Date.now() + 86400000))}"><span class="hint">Kosongkan untuk akses selamanya.</span></div></div>
    <div class="modal-foot"><button class="btn ghost" data-act="closeModal">Batal</button><button class="btn" data-act="simpanAkses" data-id="${esc(d.id)}">Beri Akses</button></div>`);
};
ACT.simpanAkses = async (d, el) => {
  const f = formData($('#baForm')); if (!f.course_id) { toast('Pilih kelas.', 'err'); return; } if (f.alasan.trim().length < 3) { toast('Alasan wajib diisi.', 'err'); return; }
  if (await aksi(el, () => api('apiBeriAkses', S.token, d.id, f.course_id, f.alasan, f.akhir ? f.akhir + 'T23:59:59' : ''), 'Akses diberikan')) { closeModal(); refreshDetail(d.id); }
};
ACT.cabutAkses = (d) => {
  openModal(`<div class="modal-head"><h2>Cabut Akses</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <div class="field"><label for="caA">Alasan pencabutan</label><input id="caA" class="input" maxlength="200"></div>
    <div class="modal-foot"><button class="btn ghost" data-act="closeModal">Batal</button><button class="btn danger" data-act="simpanCabut" data-id="${esc(d.id)}" data-m="${esc(d.m)}">Cabut Akses</button></div>`);
};
ACT.simpanCabut = async (d, el) => {
  const a = $('#caA').value.trim(); if (a.length < 3) { toast('Alasan wajib diisi.', 'err'); return; }
  if (await aksi(el, () => api('apiCabutAkses', S.token, d.id, a), 'Akses dicabut')) { closeModal(); refreshDetail(d.m); }
};

// ==========================================================================
//  NOTIFIKASI: TEMPLATE, PEMICU, KIRIM MANUAL, RIWAYAT
// ==========================================================================
TITLES.a_notif = 'Template & Pemicu Notifikasi';
const VAR_LIST = ['nama', 'kelas', 'link', 'institusi', 'progres', 'modul', 'tanggal'];
function tplSample(txt) {
  const v = { nama: 'Sarah', kelas: 'UI/UX Mastery', link: S.d.cfg.APP_URL || 'https://academy.contoh.id/start', institusi: S.d.cfg.INSTITUSI, progres: '60', modul: 'Modul 4', tanggal: fmtTgl(new Date(Date.now() + 7 * 86400000)), email: 'sarah@contoh.id' };
  const al = { name: 'nama', course: 'kelas', module: 'modul', progress: 'progres', date: 'tanggal' };
  return String(txt || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => { k = k.toLowerCase(); k = al[k] || k; return v[k] !== undefined ? v[k] : ''; });
}
function tplEditor(t) {
  const adm = isAdmin(); const dis = adm ? '' : 'disabled';
  const wa = t.kanal === 'WA';
  return `<section class="panel" id="tplPanel"><div class="row between wrap" style="gap:12px"><div class="row"><span class="tpl-ic ${wa ? 'wa' : 'em'}">${ic(wa ? 'wa' : 'mail')}</span><div><h2>${esc(t.nama || 'Template Baru')}</h2><div class="small muted">Pemicu: ${esc(NOTIF_TRIGGERS_LBL(t.trigger))} • Saluran: ${wa ? 'WhatsApp' : 'Email'}</div></div></div>${t.template_id ? (String(t.aktif) === 'YA' ? '<span class="badge green">Aktif</span>' : '<span class="badge gray">Nonaktif</span>') : ''}</div><hr style="border:0;border-top:1px solid var(--border);margin:14px 0">
    <div id="tplForm"><input type="hidden" name="template_id" value="${esc(t.template_id || '')}"><div class="form-grid">
    <div class="field"><label for="tN">Nama template</label><input id="tN" name="nama" class="input" value="${esc(t.nama)}" ${dis}></div>
    <div class="field"><label for="tK">Saluran</label><select id="tK" name="kanal" class="select" data-change="tplKanal" ${dis}><option value="WA" ${wa ? 'selected' : ''}>WhatsApp</option><option value="EMAIL" ${!wa ? 'selected' : ''}>Email</option></select></div>
    <div class="field"><label for="tT">Pemicu</label><select id="tT" name="trigger" class="select" ${dis}>${Object.keys(S.d.triggers).map((k) => `<option value="${k}" ${t.trigger === k ? 'selected' : ''}>${esc(S.d.triggers[k].label)} — ${esc(S.d.triggers[k].ket)}</option>`).join('')}</select></div>
    <div class="field"><label for="tJ">Jeda / keterangan waktu</label><input id="tJ" name="jeda" class="input" value="${esc(t.jeda || '')}" placeholder="mis. Instan, setelah 72 jam" ${dis}></div>
    <div class="field full ${wa ? 'hide' : ''}" id="subjWrap"><label for="tS">Subjek <span class="muted">(untuk email)</span></label><input id="tS" name="subjek" class="input" value="${esc(t.subjek)}" data-input="tplPreview" ${dis}></div>
    <div class="field full"><div class="row between wrap"><label for="tI">Pesan</label><div class="var-chips"><span class="small muted">Sisipkan variabel:</span>${VAR_LIST.map((v) => `<button class="var-chip" ${dis} data-act="sisipVar" data-v="${v}">{{${v}}}</button>`).join('')}</div></div>
    <textarea id="tI" name="isi" class="textarea" style="min-height:150px" maxlength="1000" data-input="tplPreview" ${dis}>${esc(t.isi)}</textarea><div class="small muted" style="text-align:right"><span id="tCount">${(t.isi || '').length}</span> / 1000 karakter</div></div></div></div>
    <div class="wa-preview mb16"><div class="row between mb8"><b class="small">${ic(wa ? 'wa' : 'mail', 'sm')} <span id="prevLbl">Pratinjau ${wa ? 'WhatsApp' : 'Email'} Langsung</span></b><span class="xs muted">Contoh: Sarah • UI/UX Mastery</span></div><div class="wa-bubble" id="tPrev">${esc(tplSample(t.isi))}</div></div>
    ${adm ? `<div class="modal-foot" style="margin-top:0"><button class="btn ghost" data-act="kirimUji">Kirim Uji Coba</button>${t.template_id ? '<button class="btn ghost" data-act="hapusTpl" data-id="' + esc(t.template_id) + '">Hapus</button>' : ''}<button class="btn" data-act="simpanTpl">Simpan Template</button></div>` : '<p class="small muted">Hanya admin yang dapat mengubah template.</p>'}</section>`;
}
VIEWS.a_notif = function () {
  const d = S.d; const tab = S.ui.notifTab;
  const tpls = d.templates; if (!S.ui.tplSel && tpls.length) S.ui.tplSel = tpls[0].template_id;
  const sel = S.ui.tplSel === 'baru' ? { nama: '', kanal: 'WA', trigger: 'MANUAL', subjek: '', isi: '', aktif: 'TIDAK', jeda: '' } : (tpls.find((t) => t.template_id === S.ui.tplSel) || tpls[0] || { nama: '', kanal: 'WA', trigger: 'MANUAL', subjek: '', isi: '' });
  const grp = {}; tpls.forEach((t) => { const g = (d.triggers[t.trigger] || {}).grup || 'Lainnya'; (grp[g] = grp[g] || []).push(t); });
  const colors = { 'Selamat Datang': '#7C4DFF', Pengingat: '#FFB400', 'Modul Selesai': '#22C55E', 'Kelas Selesai': '#22C55E', 'Akses Berakhir': '#FF5A5F', Manual: '#6B6584' };
  const aktifN = tpls.filter((t) => String(t.aktif) === 'YA').length;
  const kuota = d.kuotaEmail; const lim = kuota > 100 ? 1500 : 100;
  const list = Object.keys(grp).map((g) => `<div class="grp"><i class="dot-s" style="color:${colors[g] || '#7C4DFF'}"></i>${esc(g)}</div>${grp[g].map((t) => `<div class="tpl-item ${t.template_id === S.ui.tplSel ? 'sel' : ''}" role="button" tabindex="0" data-act="pilihTpl" data-id="${esc(t.template_id)}"><span class="tpl-ic ${t.kanal === 'WA' ? 'wa' : 'em'}">${ic(t.kanal === 'WA' ? 'wa' : 'mail')}</span><div class="grow"><b class="small">${esc(t.nama)}</b><div class="xs muted">${t.kanal === 'WA' ? 'WhatsApp' : 'Email'} • ${esc(t.jeda || 'Instan')}</div></div>
    <label class="switch" data-stop><input type="checkbox" ${String(t.aktif) === 'YA' ? 'checked' : ''} ${isAdmin() ? '' : 'disabled'} data-change="tplToggle" data-id="${esc(t.template_id)}" aria-label="Aktifkan ${esc(t.nama)}"><span class="track"></span></label></div>`).join('')}`).join('');
  const TB = (k, l) => `<button class="tab ${tab === k ? 'active' : ''}" role="tab" aria-selected="${tab === k}" data-act="notifTab" data-t="${k}">${l}</button>`;
  const head = `<div class="page-head"><div><span class="badge mb8">Panel ${isAdmin() ? 'Admin' : 'Marketing'}</span><h1>Template & Pemicu Notifikasi</h1><p class="sub">Konfigurasikan pesan WhatsApp dan Email otomatis untuk pencapaian peserta.</p></div>
    <div class="panel quota"><div class="row between small mb8"><span>${ic('mail', 'sm')} Sisa kuota email hari ini</span><b>${kuota}/${lim}</b></div>${progBar(Math.min(100, Math.round(kuota * 100 / lim)))}<div class="row between xs muted mt8"><span>Antrean: ${d.antrian.Antri}</span><span>Gagal: ${d.antrian.Gagal}</span></div></div></div>
    <div class="row wrap mb16"><button class="btn" data-act="kirimManualUmum">${ic('send', 'sm')} Kirim Pesan Manual</button>${isAdmin() ? `<button class="btn soft" data-act="prosesAntrian">${ic('refresh', 'sm')} Proses Antrean Sekarang</button>` : ''}
    ${!d.waAktif ? '<span class="badge yellow">WhatsApp nonaktif</span>' : ''}${!d.emailAktif ? '<span class="badge yellow">Email nonaktif</span>' : ''}</div>
    <div class="tabs" role="tablist">${TB('tpl', 'Template Pemicu')}${TB('log', 'Riwayat Pengiriman')}</div>`;
  if (tab === 'log') {
    return head + `<div class="tbl-wrap"><table class="tbl" style="min-width:640px"><thead><tr><th>Waktu</th><th>Kanal</th><th>Member</th><th>Pemicu</th><th>Status</th><th>Keterangan</th></tr></thead><tbody>${d.logs.length ? d.logs.map((l) => `<tr><td class="small">${ago(l.waktu)}</td><td>${esc(l.kanal)}</td><td>${esc((memberById(l.member_id) || {}).nama || l.tujuan || '—')}</td><td>${esc(NOTIF_TRIGGERS_LBL(l.event))}</td><td><span class="badge ${l.status_kirim === 'Terkirim' ? 'green' : 'red'}">${esc(l.status_kirim)}</span></td><td class="small muted">${esc(l.pesan_error || '')}</td></tr>`).join('') : emptyRow(6, 'Belum ada riwayat pengiriman.')}</tbody></table></div>`;
  }
  return head + `<div class="tpl-layout"><section class="panel"><div class="panel-title"><h2>Template Pemicu</h2><span class="badge">${aktifN} Aktif</span></div>${list}${isAdmin() ? `<button class="btn soft block mt16" data-act="tplBaru">${ic('plus', 'sm')} Template Baru</button>` : ''}</section>${tplEditor(sel)}</div>`;
};
ACT.notifTab = (d) => { S.ui.notifTab = d.t; render(true); };
ACT.pilihTpl = (d) => { S.ui.tplSel = d.id; render(true); };
ACT.tplBaru = () => { S.ui.tplSel = 'baru'; render(true); };
ACT.sisipVar = (d) => { const ta = $('#tI'); const s = ta.selectionStart, e = ta.selectionEnd; const v = '{{' + d.v + '}}'; ta.value = ta.value.slice(0, s) + v + ta.value.slice(e); ta.focus(); ta.selectionStart = ta.selectionEnd = s + v.length; previewTpl(); };
function previewTpl() { const ta = $('#tI'); if (!ta) return; $('#tPrev').textContent = tplSample(ta.value); $('#tCount').textContent = ta.value.length; }
ACT.simpanTpl = async (d, el) => {
  const f = formData($('#tplForm')); f.aktif = (S.d.templates.find((t) => t.template_id === f.template_id) || {}).aktif === 'YA';
  if (f.nama.trim().length < 3) { toast('Nama template minimal 3 karakter.', 'err'); return; }
  if (f.isi.trim().length < 5) { toast('Isi pesan terlalu pendek.', 'err'); return; }
  if (f.kanal === 'EMAIL' && !f.subjek.trim()) { toast('Subjek email wajib diisi.', 'err'); return; }
  const r = await aksi(el, () => api('apiSimpanTemplate', S.token, f), 'Template disimpan');
  if (r && r.template_id) { S.ui.tplSel = r.template_id; render(true); }
};
ACT.hapusTpl = async (d) => {
  if (!(await confirmBox({ title: 'Hapus template?', text: 'Template ini tidak akan dipakai lagi oleh pemicu.', ok: 'Hapus', danger: true }))) return;
  S.ui.tplSel = null; aksi(null, () => api('apiHapusTemplate', S.token, d.id), 'Template dihapus');
};
ACT.kirimUji = async (d, el) => {
  const f = formData($('#tplForm'));
  const r = await aksi(el, () => api('apiKirimUji', S.token, { kanal: f.kanal, subjek: f.subjek, isi: f.isi }), '', false);
  if (r) toast('Uji coba terkirim ke ' + r.tujuan, 'ok');
};
ACT.prosesAntrian = async (d, el) => { const r = await aksi(el, () => api('apiJalankanAntrian', S.token), '', true); if (r && r !== true) toast(`Antrean: ${r.terkirim} terkirim, ${r.gagal} gagal, sisa ${r.sisa}`, 'ok'); };

// ---------- Kirim manual ----------
ACT.kirimManualUmum = () => komposisi(Object.keys(S.ui.crm.sel).filter((k) => S.ui.crm.sel[k]));
function komposisi(ids) {
  const d = S.d; const tpls = d.templates.filter((t) => t.trigger === 'MANUAL');
  S.ui.compose = { ids: ids || [] };
  const seg = [];
  if (ids && ids.length) seg.push(['sel', `Member terpilih (${ids.length})`]);
  seg.push(['aktif', 'Semua member aktif'], ['nudge', 'Perlu Nudge'], ['upsell', 'Siap Upsell'], ['pasif', 'Member pasif / tidak aktif'], ['semua', 'Semua member']);
  openModal(`<div class="modal-head"><h2>Kirim Pesan</h2><button class="icon-btn plain sm" data-act="closeModal" aria-label="Tutup">${ic('x', 'sm')}</button></div>
    <div id="cmForm"><div class="field"><label for="cmS">Penerima</label><select id="cmS" name="seg" class="select" data-change="cmHitung">${seg.map((s) => `<option value="${s[0]}">${s[1]}</option>`).join('')}</select><span class="hint" id="cmInfo"></span></div>
    <div class="field"><span class="label">Saluran</span><div class="row wrap"><label class="check"><input type="checkbox" name="wa" ${d.waAktif ? 'checked' : 'disabled'} data-change="cmHitung"> WhatsApp ${d.waAktif ? '' : '(nonaktif)'}</label><label class="check"><input type="checkbox" name="email" ${d.emailAktif ? 'checked' : 'disabled'} data-change="cmHitung"> Email ${d.emailAktif ? '' : '(nonaktif)'}</label></div></div>
    <div class="field"><label for="cmT">Template (opsional)</label><select id="cmT" name="tpl" class="select" data-change="cmTpl"><option value="">— Tulis sendiri —</option>${tpls.map((t) => `<option value="${esc(t.template_id)}">${esc(t.nama)} (${t.kanal === 'WA' ? 'WA' : 'Email'})</option>`).join('')}</select></div>
    <div class="field"><label for="cmSub">Subjek (email)</label><input id="cmSub" name="subjek" class="input" maxlength="150" data-input="cmPrev"></div>
    <div class="field"><label for="cmI">Pesan</label><textarea id="cmI" name="isi" class="textarea" maxlength="1000" data-input="cmPrev" placeholder="Halo {{nama}}, …"></textarea><div class="var-chips mt8">${VAR_LIST.slice(0, 5).map((v) => `<button class="var-chip" data-act="cmVar" data-v="${v}">{{${v}}}</button>`).join('')}</div></div>
    <div class="wa-preview"><div class="xs muted mb8">Pratinjau untuk penerima pertama</div><div class="wa-bubble" id="cmPrev">—</div></div></div>
    <div class="modal-foot"><button class="btn ghost" data-act="closeModal">Batal</button><button class="btn" data-act="cmKirim">${ic('send', 'sm')} Antrekan Pesan</button></div>`, { wide: true, label: 'Kirim pesan' });
  cmHitung();
}
function cmTarget() {
  const f = formData($('#cmForm')); const d = S.d;
  let list = d.members;
  if (f.seg === 'sel') { const s = {}; S.ui.compose.ids.forEach((i) => { s[i] = 1; }); list = list.filter((m) => s[m.id]); }
  else if (f.seg === 'aktif') list = list.filter((m) => m.status === 'Aktif');
  else if (f.seg === 'nudge') list = list.filter((m) => tagList(m.tags).indexOf('Needs Nudge') >= 0);
  else if (f.seg === 'upsell') list = list.filter((m) => tagList(m.tags).indexOf('Siap Upsell') >= 0);
  else if (f.seg === 'pasif') list = list.filter((m) => m.status === 'Pasif' || tagList(m.tags).indexOf('Tidak Aktif') >= 0);
  return { f, list };
}
function cmHitung() {
  const { f, list } = cmTarget(); const ok = list.filter((m) => !m.optOut);
  const wa = ok.filter((m) => WA_RE.test(String(m.wa).replace(/\D/g, ''))).length;
  $('#cmInfo').textContent = `${list.length} member • ${list.length - ok.length} opt-out dilewati • ${f.wa ? wa + ' punya WA' : ''}${f.wa && f.email ? ' • ' : ''}${f.email ? ok.length + ' punya email' : ''}`;
  cmPrev();
}
function cmPrev() {
  const { list } = cmTarget(); const m = list[0]; const t = $('#cmI').value; const el = $('#cmPrev');
  if (!t.trim()) { el.textContent = '—'; return; }
  const al = { name: 'nama', course: 'kelas', module: 'modul' };
  const v = { nama: m ? String(m.nama).split(' ')[0] : 'Sarah', kelas: '', link: S.d.cfg.APP_URL || '', institusi: S.d.cfg.INSTITUSI, progres: m ? String(m.skor) : '0', modul: '', tanggal: '' };
  el.textContent = t.replace(/\{\{\s*(\w+)\s*\}\}/g, (x, k) => { k = k.toLowerCase(); k = al[k] || k; return v[k] !== undefined ? v[k] : ''; });
}
ACT.cmVar = (d) => { const ta = $('#cmI'); const s = ta.selectionStart; const v = '{{' + d.v + '}}'; ta.value = ta.value.slice(0, s) + v + ta.value.slice(ta.selectionEnd); ta.focus(); cmPrev(); };
ACT.cmKirim = async (d, el) => {
  const { f, list } = cmTarget();
  const kanal = []; if (f.wa) kanal.push('WA'); if (f.email) kanal.push('EMAIL');
  if (!list.length) { toast('Tidak ada penerima.', 'err'); return; } if (!kanal.length) { toast('Pilih minimal satu saluran.', 'err'); return; }
  if (f.isi.trim().length < 3) { toast('Isi pesan terlalu pendek.', 'err'); return; } if (f.email && !f.subjek.trim()) { toast('Subjek email wajib diisi.', 'err'); return; }
  const r = await aksi(el, () => api('apiKirimManual', S.token, { ids: list.map((m) => m.id), kanal, subjek: f.subjek, isi: f.isi, template_id: f.tpl, judul: 'Pesan manual' }), '', true);
  if (r && r !== true) { closeModal(); S.ui.crm.sel = {}; toast(`${r.antri} pesan diantrekan (opt-out dilewati: ${r.optOut}). Dikirim otomatis oleh sistem.`, 'ok'); }
};

// ==========================================================================
//  PENGATURAN (admin)
// ==========================================================================
TITLES.a_setelan = 'Pengaturan';
VIEWS.a_setelan = function () {
  if (!isAdmin()) return emptyState('Akses dibatasi', 'Hanya admin yang dapat membuka pengaturan.');
  const c = S.d.cfg, tab = S.ui.setTab;
  const TB = (k, l) => `<button class="tab ${tab === k ? 'active' : ''}" role="tab" aria-selected="${tab === k}" data-act="setTab" data-t="${k}">${l}</button>`;
  const inp = (k, l, o) => { o = o || {}; return `<div class="field ${o.full ? 'full' : ''}"><label for="s_${k}">${l}</label><${o.area ? 'textarea class="textarea" style="min-height:80px"' : `input class="input" type="${o.type || 'text'}"`} id="s_${k}" name="${k}" ${o.area ? '' : `value="${esc(c[k])}"`} ${o.ph ? `placeholder="${esc(o.ph)}"` : ''}>${o.area ? esc(c[k]) + '</textarea>' : ''}${o.hint ? `<span class="hint">${o.hint}</span>` : ''}</div>`; };
  const sw = (k, l, h) => `<div class="set-row full"><div><b>${l}</b><div class="small muted">${h}</div></div><label class="switch"><input type="checkbox" name="${k}" ${c[k] === 'YA' ? 'checked' : ''} aria-label="${l}"><span class="track"></span></label></div>`;
  let body = '';
  if (tab === 'umum') body = `<section class="panel"><h2 class="mb16">Identitas & Kontak</h2><div id="setForm" data-keys="APP_NAME,INSTITUSI,APP_URL,WA_ADMIN,EMAIL_ADMIN,URL_CHECKOUT"><div class="form-grid">${inp('APP_NAME', 'Nama aplikasi')}${inp('INSTITUSI', 'Nama institusi / brand')}${inp('APP_URL', 'URL aplikasi (dipakai di pesan {{link}})', { ph: 'https://…', hint: 'Isi URL Web App atau alamat PWA Anda.' })}${inp('WA_ADMIN', 'WhatsApp admin', { ph: '08xxxxxxxxxx' })}${inp('EMAIL_ADMIN', 'Email bantuan')}${inp('URL_CHECKOUT', 'URL halaman pembayaran', { full: true, ph: 'https://pembayaran.contoh.id/checkout?kelas={course_id}&email={email}', hint: 'Gunakan {course_id} dan {email} sebagai variabel.' })}</div><button class="btn" data-act="simpanSet">Simpan</button></div></section>`;
  if (tab === 'tampilan') body = `<section class="panel"><h2 class="mb16">Banner Hero & Kartu Promo</h2><div id="setForm" data-keys="HERO_AKTIF,HERO_LABEL,HERO_JUDUL,HERO_TOMBOL,PROMO_AKTIF,PROMO_JUDUL,PROMO_TEKS,PROMO_HARGA,PROMO_TOMBOL">${sw('HERO_AKTIF', 'Tampilkan banner hero', 'Banner gradien di beranda member.')}<div class="form-grid mt16">${inp('HERO_LABEL', 'Label kecil')}${inp('HERO_TOMBOL', 'Teks tombol')}${inp('HERO_JUDUL', 'Judul banner', { full: true })}</div>${sw('PROMO_AKTIF', 'Tampilkan kartu promo premium', 'Disembunyikan otomatis untuk member bertag Premium.')}<div class="form-grid mt16">${inp('PROMO_JUDUL', 'Judul promo')}${inp('PROMO_HARGA', 'Harga per bulan (Rp)', { type: 'number' })}${inp('PROMO_TEKS', 'Teks penawaran', { full: true, area: true })}${inp('PROMO_TOMBOL', 'Teks tombol promo')}</div><button class="btn" data-act="simpanSet">Simpan</button></div><p class="small muted mt16">Urutan "Kelas Populer" diatur pada form tiap kursus (kolom Urutan).</p></section>`;
  if (tab === 'notif') body = `<section class="panel"><h2 class="mb16">Notifikasi & Antrean</h2><div id="setForm" data-keys="NOTIF_WA_AKTIF,NOTIF_EMAIL_AKTIF,NUDGE_HARI,AKSES_REMINDER_HARI,PASIF_HARI,BLAST_UKURAN,BLAST_JEDA_MIN,BLAST_JEDA_MAX">${sw('NOTIF_WA_AKTIF', 'Saklar utama WhatsApp', 'Perlu token Fonnte di tab Integrasi.')}${sw('NOTIF_EMAIL_AKTIF', 'Saklar utama Email', 'Memakai kuota MailApp akun Google Anda.')}<div class="form-grid mt16">${inp('NUDGE_HARI', 'Member dianggap stagnan setelah (hari)', { type: 'number' })}${inp('AKSES_REMINDER_HARI', 'Pengingat sebelum akses berakhir (hari)', { type: 'number' })}${inp('PASIF_HARI', 'Tandai pasif setelah (hari)', { type: 'number' })}${inp('BLAST_UKURAN', 'Ukuran batch kirim (maks 50)', { type: 'number' })}${inp('BLAST_JEDA_MIN', 'Jeda WA minimum (detik)', { type: 'number' })}${inp('BLAST_JEDA_MAX', 'Jeda WA maksimum (detik)', { type: 'number' })}</div><button class="btn" data-act="simpanSet">Simpan</button></div></section>`;
  if (tab === 'integrasi') {
    const r = S.d.rahasia;
    const rs = (k, l, h) => `<div class="set-row" style="display:block"><div class="row between wrap"><div><b>${l}</b><div class="small muted">${h}</div></div><span class="badge ${r[k].ada ? 'green' : 'gray'}">${r[k].ada ? 'Tersimpan' : 'Belum diisi'}</span></div><div class="row mt8"><input class="input grow secret-state" id="sec_${k}" type="${k === 'GOOGLE_CLIENT_ID' ? 'text' : 'password'}" autocomplete="off" placeholder="${r[k].ada ? esc(r[k].mask) + ' (kosongkan = tidak berubah)' : 'Tempel nilai…'}"><button class="btn sm" data-act="simpanSecret" data-k="${k}">Simpan</button>${r[k].ada ? `<button class="btn sm ghost" data-act="hapusSecret" data-k="${k}">Hapus</button>` : ''}</div></div>`;
    body = `<section class="panel"><h2 class="mb8">Integrasi & Rahasia</h2><p class="small muted mb16">Rahasia disimpan hanya di Script Properties server — tidak pernah dikirim ke browser maupun ditulis ke Google Sheets.</p>${rs('FONNTE_TOKEN', 'Token Fonnte (WhatsApp)', 'Dari dashboard fonnte.com')}${rs('GOOGLE_CLIENT_ID', 'Google OAuth Client ID', 'Opsional — untuk tombol "Login Staf dengan Google"')}
      <div class="set-row" style="display:block"><div class="row between wrap"><div><b>Secret Webhook Pembayaran</b><div class="small muted">Tanda tangan HMAC-SHA256 (hex) dari body mentah dikirim lewat query <span class="code">?sig=</span></div></div><span class="badge ${r.WEBHOOK_SECRET.ada ? 'green' : 'gray'}">${r.WEBHOOK_SECRET.ada ? 'Tersimpan ' + esc(r.WEBHOOK_SECRET.mask) : 'Belum diisi'}</span></div><button class="btn sm soft mt8" data-act="buatSecret">${ic('refresh', 'sm')} Buat secret baru</button></div>
      <p class="small muted mt16">Payload webhook (POST JSON ke URL Web App): <span class="code">{"order_id","status":"paid","email","nama","no_wa","course_id"}</span></p></section>`;
  }
  if (tab === 'staf') {
    body = `<section class="panel"><h2 class="mb16">Staf Internal</h2><div class="tbl-wrap" style="box-shadow:none"><table class="tbl" style="min-width:480px"><thead><tr><th>Nama</th><th>Email</th><th>Peran</th><th></th></tr></thead><tbody>${S.d.staf.map((s) => `<tr><td><b>${esc(s.nama)}</b></td><td>${esc(s.email_google)}</td><td><span class="badge">${esc(s.peran)}</span></td><td>${String(s.email_google).toLowerCase() === S.d.saya.email.toLowerCase() ? '<span class="xs muted">Anda</span>' : `<button class="icon-btn plain sm" data-act="hapusStaf" data-e="${esc(s.email_google)}" aria-label="Hapus ${esc(s.nama)}">${ic('trash', 'sm')}</button>`}</td></tr>`).join('')}</tbody></table></div>
      <h3 class="mt16 mb8">Tambah / ubah staf</h3><div id="stafForm"><div class="form-grid"><div class="field"><label for="sfE">Email</label><input id="sfE" name="email_google" type="email" class="input"></div><div class="field"><label for="sfN">Nama</label><input id="sfN" name="nama" class="input"></div><div class="field"><label for="sfP">Peran</label><select id="sfP" name="peran" class="select"><option>Marketing</option><option>Admin</option></select></div></div><button class="btn" data-act="simpanStaf">Simpan Staf</button></div></section>`;
  }
  if (tab === 'sistem') body = `<section class="panel"><h2 class="mb16">Sistem</h2><div class="set-row"><div><b>Versi backend</b><div class="small muted">${esc(S.lastV || S.d.versi)}</div></div></div>
    <div class="set-row"><div><b>Respons terakhir</b><div class="small muted">${S.lastMs !== undefined ? S.lastMs + ' ms di server • ' + S.lastRtt + ' ms total (termasuk jaringan)' : '—'}</div></div></div>
    <div class="set-row"><div><b>Bersihkan cache server</b><div class="small muted">Gunakan setelah mengedit sheet secara manual.</div></div><button class="btn sm soft" data-act="bersihCache">Bersihkan</button></div>
    <div class="set-row"><div><b>Jalankan pekerjaan harian</b><div class="small muted">Akses berakhir, pengingat, member stagnan, bersih-bersih OTP.</div></div><button class="btn sm soft" data-act="jalankanHarian">Jalankan</button></div>
    <div class="set-row"><div><b>Segarkan data</b><div class="small muted">Muat ulang seluruh data dari server.</div></div><button class="btn sm ghost" data-act="segarkan">${ic('refresh', 'sm')} Segarkan</button></div></section>`;
  return `<div class="page-head"><div><h1>Pengaturan</h1><p class="sub">Kelola identitas, tampilan, notifikasi, integrasi, dan staf.</p></div></div>
    <div class="tabs" role="tablist">${TB('umum', 'Umum')}${TB('tampilan', 'Tampilan')}${TB('notif', 'Notifikasi')}${TB('integrasi', 'Integrasi')}${TB('staf', 'Staf')}${TB('sistem', 'Sistem')}</div>${body}`;
};
ACT.setTab = (d) => { S.ui.setTab = d.t; render(true); };
ACT.simpanSet = async (d, el) => {
  const root = $('#setForm'); const keys = root.dataset.keys.split(','); const f = formData(root); const o = {};
  keys.forEach((k) => { o[k] = typeof f[k] === 'boolean' ? (f[k] ? 'YA' : 'TIDAK') : f[k]; });
  if (o.WA_ADMIN && !WA_RE.test(String(o.WA_ADMIN).replace(/[\s-]/g, ''))) { toast('Nomor WA admin tidak valid.', 'err'); return; }
  await aksi(el, () => api('apiSimpanPengaturan', S.token, o), 'Pengaturan disimpan');
};
ACT.simpanSecret = async (d, el) => {
  const v = $('#sec_' + d.k).value.trim(); if (!v) { toast('Isi nilai terlebih dahulu.', 'err'); return; }
  const r = await aksi(el, () => api('apiSimpanRahasia', S.token, d.k, v), 'Tersimpan di server', false);
  if (r && r !== true) { S.d.rahasia = r; render(true); }
};
ACT.hapusSecret = async (d, el) => {
  if (!(await confirmBox({ title: 'Hapus rahasia?', text: 'Nilai ' + d.k + ' akan dihapus dari server.', ok: 'Hapus', danger: true }))) return;
  const r = await aksi(null, () => api('apiSimpanRahasia', S.token, d.k, '__HAPUS__'), 'Dihapus', false);
  if (r && r !== true) { S.d.rahasia = r; render(true); }
};
ACT.buatSecret = async () => {
  if (!(await confirmBox({ title: 'Buat secret webhook baru?', text: 'Secret lama tidak berlaku lagi. Anda harus memperbarui pengaturan di payment gateway.', ok: 'Buat baru' }))) return;
  const a = new Uint8Array(24); crypto.getRandomValues(a); const s = Array.from(a).map((b) => ('0' + b.toString(16)).slice(-2)).join('');
  const r = await aksi(null, () => api('apiSimpanRahasia', S.token, 'WEBHOOK_SECRET', s), '', false);
  if (r && r !== true) {
    S.d.rahasia = r; render(true);
    openModal(`<div class="modal-head"><h2>Secret webhook baru</h2></div><p class="muted small">Salin sekarang — nilai ini <b>tidak akan ditampilkan lagi</b>.</p><div class="code mt16" id="secShow" style="padding:12px;font-size:13px">${s}</div>
      <div class="modal-foot"><button class="btn ghost" data-act="salinSecret">${ic('copy', 'sm')} Salin</button><button class="btn" data-act="closeModal">Selesai</button></div>`);
  }
};
ACT.salinSecret = async () => { try { await navigator.clipboard.writeText($('#secShow').textContent); toast('Disalin', 'ok'); } catch (e) { toast('Salin manual dari kotak di atas.', 'info'); } };
ACT.simpanStaf = async (d, el) => {
  const f = formData($('#stafForm')); if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email_google.trim())) { toast('Email staf tidak valid.', 'err'); return; }
  const r = await aksi(el, () => api('apiSimpanStaf', S.token, f), 'Staf disimpan', false); if (r && r !== true) { S.d.staf = r; render(true); }
};
ACT.hapusStaf = async (d) => {
  if (!(await confirmBox({ title: 'Hapus staf?', text: d.e + ' tidak dapat lagi masuk ke panel staf.', ok: 'Hapus', danger: true }))) return;
  const r = await aksi(null, () => api('apiHapusStaf', S.token, d.e), 'Staf dihapus', false); if (r && r !== true) { S.d.staf = r; render(true); }
};
ACT.bersihCache = (d, el) => aksi(el, () => api('apiBersihkanCache', S.token), 'Cache dibersihkan');
ACT.jalankanHarian = async (d, el) => { const r = await aksi(el, () => api('apiJalankanHarian', S.token), '', true); if (r && r !== true) toast('Selesai: ' + JSON.stringify(r), 'ok'); };

/* ==========================================================================
   EVENT GLOBAL (delegasi) & INISIALISASI
   ========================================================================== */
const INPUT = {}, CHANGE = {};

// ---- aksi umum ----
ACT.nav = (d) => { if (d.tab) S.ui.kelasTab = d.tab; if (d.v === S.view && !d.tab) { $('#view').scrollTop = 0; closeMenus(); return; } go(d.v); };
ACT.back = () => back();
ACT.menuAvatar = (d, el) => { const m = $('#avMenu'); const on = m.classList.contains('hide'); m.classList.toggle('hide', !on); el.setAttribute('aria-expanded', on); };
ACT.tema = () => { toggleTheme(); render(true); };
ACT.logout = async () => {
  if (S.outbox.length && !(await confirmBox({ title: 'Keluar?', text: 'Masih ada perubahan yang belum tersinkron. Keluar sekarang tetap akan mencoba menyinkronkannya.', ok: 'Keluar' }))) return;
  doLogout();
};
ACT.modeMember = () => ganti('member');
ACT.modeStaf = () => ganti('auto');
ACT.overlayClick = (d, el, e) => { if (e.target === el) closeModal(); };
ACT.closeModal = () => closeModal();
ACT.dlgYes = () => { if (S.dlg) S.dlg(true); };
ACT.dlgNo = () => { if (S.dlg) S.dlg(false); };
ACT.scroll = (d) => { const t = document.getElementById(d.t); if (t) t.scrollBy({ left: Number(d.dir) * Math.max(240, t.clientWidth * 0.85), behavior: 'smooth' }); };
ACT.statTab = (d) => { S.ui.statTab = d.t; render(true); };
ACT.kirimKode = () => kirimKode(false);
ACT.kirimUlang = () => kirimKode(true);
ACT.gantiEmail = () => { clearInterval(S.rsT); resetLogin(); $('#loginEmail').focus(); };
ACT.verifikasiKode = () => verifikasiKode();
ACT.loginGoogle = () => loginGoogle();

// ---- input terdelegasi ----
INPUT.cari = debounce((el) => {
  const v = el.value.trim();
  if (isAdminUI()) { S.ui.q = v; S.ui.crm.q = v; S.ui.crm.page = 1; if (S.view === 'a_crm') { const f = $('#crmQ'); if (f) f.value = v; crmRefresh(); } else if (S.view === 'a_kursus') render(true); else if (v) go('a_crm'); return; }
  S.ui.q = v;
  if (S.view === 'home' || S.view === 'kelas') render(true);
  else if (v) { S.ui.kelasTab = 'semua'; go('kelas'); }
}, 250);
INPUT.catatanMember = (el) => { LS.set('pkd_note_' + el.dataset.mid, el.value); };
INPUT.crmCari = debounce((el) => { S.ui.crm.q = el.value.trim(); S.ui.crm.page = 1; crmRefresh(); }, 250);
INPUT.tplPreview = () => previewTpl();
INPUT.cmPrev = () => cmPrev();

// ---- change terdelegasi ----
CHANGE.rentang = (el) => { S.ui.rentang = el.value; render(true); };
CHANGE.tema = () => { toggleTheme(); render(true); };
CHANGE.crmSel = (el) => { S.ui.crm.sel[el.dataset.id] = el.checked; render(true); };
CHANGE.crmSelAll = (el) => {
  const f = S.ui.crm; const list = crmFiltered().slice((f.page - 1) * PER, f.page * PER);
  list.forEach((m) => { f.sel[m.id] = el.checked; }); render(true);
};
CHANGE.crmFilter = (el) => { S.ui.crm[el.dataset.k] = el.value; S.ui.crm.page = 1; crmRefresh(); };
CHANGE.tplToggle = async (el) => {
  const t = S.d.templates.find((x) => x.template_id === el.dataset.id); const on = el.checked; const old = t.aktif;
  t.aktif = on ? 'YA' : 'TIDAK';
  try { await api('apiToggleTemplate', S.token, t.template_id, on); toast(on ? 'Template diaktifkan' : 'Template dinonaktifkan', 'ok'); }
  catch (e) { t.aktif = old; el.checked = old === 'YA'; toast(errMsg(e), 'err'); }
  const n = $('.panel-title .badge'); if (n) n.textContent = S.d.templates.filter((x) => String(x.aktif) === 'YA').length + ' Aktif';
};
CHANGE.tplKanal = (el) => {
  const wa = el.value === 'WA'; $('#subjWrap').classList.toggle('hide', wa); $('#prevLbl').textContent = 'Pratinjau ' + (wa ? 'WhatsApp' : 'Email') + ' Langsung';
};
CHANGE.cmHitung = () => cmHitung();
CHANGE.cmTpl = (el) => {
  const t = S.d.templates.find((x) => x.template_id === el.value); if (!t) return;
  $('#cmSub').value = t.subjek || ''; $('#cmI').value = t.isi || '';
  const f = $('#cmForm'); if (t.kanal === 'WA' && !f.querySelector('[name=wa]').disabled) { f.querySelector('[name=wa]').checked = true; } if (t.kanal === 'EMAIL' && !f.querySelector('[name=email]').disabled) { f.querySelector('[name=email]').checked = true; }
  cmHitung();
};
CHANGE.tipeMateri = (el) => {
  const t = el.value; const h = SRC_HINT[t];
  $('#mSL').textContent = h[0]; $('#mSH').textContent = h[1];
  const up = $('#mUp'); up.classList.toggle('hide', !(t === 'dokumen' || t === 'zip')); up.dataset.accept = t === 'zip' ? '.zip' : '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt';
};

// ---- listener ----
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) { if (!e.target.closest('.menu-wrap')) closeMenus(); return; }
  const stop = e.target.closest('[data-stop]');
  if (stop && stop !== el && el.contains(stop)) return;
  if (el.tagName === 'A' && el.getAttribute('target') === '_blank') return;
  const fn = ACT[el.dataset.act];
  if (!fn) return;
  if (el.dataset.act !== 'menuAvatar' && !e.target.closest('.menu-wrap')) closeMenus();
  if (el.tagName !== 'INPUT') e.preventDefault();
  try { const r = fn(el.dataset, el, e); if (r && r.catch) r.catch((x) => toast(errMsg(x), 'err')); } catch (x) { console.error(x); toast(errMsg(x), 'err'); }
});
document.addEventListener('input', (e) => { const el = e.target.closest('[data-input]'); if (el && INPUT[el.dataset.input]) INPUT[el.dataset.input](el, e); });
document.addEventListener('change', (e) => { const el = e.target.closest('[data-change]'); if (el && CHANGE[el.dataset.change]) CHANGE[el.dataset.change](el, e); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if ($('#overlayHost').firstChild) { if (S.dlg) S.dlg(false); else closeModal(); } else closeMenus(); return; }
  const en = e.target.closest && e.target.closest('[data-enter]');
  if (en && e.key === 'Enter') { e.preventDefault(); const f = ACT[en.dataset.enter]; if (f) f(en.dataset, en, e); return; }
  const rb = e.target.closest && e.target.closest('[role=button][data-act]');
  if (rb && (e.key === 'Enter' || e.key === ' ') && e.target === rb) { e.preventDefault(); rb.click(); }
});
// perangkap fokus sederhana di dalam dialog
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return; const m = $('#overlayHost .modal'); if (!m) return;
  const f = $$('a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled])', m).filter((x) => x.offsetParent !== null);
  if (!f.length) return; const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

init();

