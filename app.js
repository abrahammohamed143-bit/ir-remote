'use strict';
/* ريموت ATA — تطبيق ريموت بالأشعة تحت الحمرا لشاشات ATA وغيرها.
   الأكواد كلها من قواعد بيانات منشورة (Flipper-IRDB و irdb) وبتتبعت من باعث
   الأشعة اللي في الموبايل عن طريق جسر جافا اسمه AndroidIR. */

const APP_VERSION = 8;
const APK_URL = 'https://github.com/abrahammohamed143-bit/ir-remote/releases/latest/download/ir-remote.apk';
const VERSION_URL = 'https://abrahammohamed143-bit.github.io/ir-remote/version.json';
const AUTO_MS = 2400;

/* ============================ تخزين ============================ */
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};

/* مخزن ثابت: بنكتب في متصفح التطبيق وفي SharedPreferences بتاعة أندرويد مع بعض.
   التخزين اللي في أندرويد هو اللي بيفضل بعد قفل التطبيق أو تحديثه، وبنقرأ منه الأول. */
const Store = {
  bridge() {
    if (typeof window === 'undefined' || !window.AndroidIR) return null;
    try {
      const b = window.AndroidIR;
      return (typeof b.fileGet === 'function' || typeof b.storeGet === 'function') ? b : null;
    } catch (e) { return null; }
  },
  /* القراءة بالترتيب: ملف في مجلد التطبيق ← SharedPreferences ← متصفح التطبيق.
     وأي قيمة نلاقيها بننسخها للمخزنين التانيين عشان المرة الجاية تبقى أسرع وأأمن. */
  get(k, d) {
    const b = this.bridge();
    if (b) {
      try {
        const raw = b.fileGet ? b.fileGet(k) : null;
        if (raw) {
          try {
            const v = JSON.parse(raw);
            if (b.storeSet) { try { b.storeSet(k, raw); } catch (e) {} }
            return v;
          } catch (e) {}
        }
      } catch (e) {}
      try {
        const raw = b.storeGet ? b.storeGet(k) : null;
        if (raw) {
          try {
            const v = JSON.parse(raw);
            if (b.fileSet) { try { b.fileSet(k, raw); } catch (e) {} }
            return v;
          } catch (e) {}
        }
      } catch (e) {}
    }
    const fallback = LS.get(k, d);
    if (b && fallback !== null && fallback !== undefined) {
      try {
        const raw = JSON.stringify(fallback);
        if (b.storeSet) b.storeSet(k, raw);
        if (b.fileSet) b.fileSet(k, raw);
      } catch (e) {}
    }
    return fallback;
  },
  set(k, v) {
    LS.set(k, v);
    const b = this.bridge();
    if (b) {
      try { const raw = JSON.stringify(v); if (b.storeSet) b.storeSet(k, raw); if (b.fileSet) b.fileSet(k, raw); } catch (e) {}
    }
  },
  del(k) {
    LS.del(k);
    const b = this.bridge();
    if (b) { try { if (b.storeDel) b.storeDel(k); if (b.fileDel) b.fileDel(k); } catch (e) {} }
  },
};

/* الشاشة المحفوظة: لو الخريطة ناقصة أو مش فيها باور، نعتبرها مش صالحة ونرجع للاختيار */
function normalizeSaved(v) {
  if (!v || typeof v !== 'object') return null;
  if (!v.c || v.c.power == null) return null;
  v.o = v.o || {};
  v.flip = !!v.flip;
  v.r = v.r || [];
  v.a = v.a || [0, 0];
  v.p = v.p || 'nec';
  return v;
}

/* ============================ الإرسال ============================ */
const IR = {
  bridge: null,
  init() {
    this.bridge = (typeof window !== 'undefined' && window.AndroidIR) ? window.AndroidIR : null;
  },
  hasEmitter() {
    if (!this.bridge) return false;
    try { return !!JSON.parse(this.bridge.status()).has; } catch (e) { return false; }
  },
  status() {
    if (!this.bridge) return { has: false, freqs: [], api: 0, app: 'browser' };
    try { return JSON.parse(this.bridge.status()); } catch (e) { return { has: false, freqs: [], api: 0, app: 'unknown' }; }
  },
  send(pattern, freq) {
    if (!this.bridge) return false;
    try { return this.bridge.transmit(pattern.join(','), freq || 38000); } catch (e) { return false; }
  },
  buzz(ms) {
    if (this.bridge) { try { this.bridge.vibrate(ms || 14); } catch (e) {} }
    else if (navigator.vibrate) { try { navigator.vibrate(ms || 14); } catch (e) {} }
  },
};

/* ====================== توليد نبضات NEC ======================
   NEC: تردد ٣٨ كيلوهرتز. هيدر ٩٠٠٠/٤٥٠٠ ميكروثانية، البت ٥٦٠ + (٥٦٠ = صفر
   أو ١٦٩٠ = واحد)، والبتات بتتبعت من الأقل للأهم (LSB) في كل بايت.
   الفريم = عنوان + عنوان مقلوب + أمر + أمر مقلوب.
   NEC الممتد (extended): ١٦ بت عنوان بدل ٨، والأمر زي ما هو. */
function necPattern(a1, a2, cmd) {
  const bytes = [a1 & 255, a2 & 255, cmd & 255, (~cmd) & 255];
  const p = [9000, 4500];
  for (let i = 0; i < 4; i++) {
    const b = bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      p.push(560);
      p.push((b >> bit) & 1 ? 1690 : 560);
    }
  }
  p.push(560);
  p.push(40000);
  return p;
}

function patternFor(proto, a1, a2, cmd) {
  return { freq: 38000, pattern: necPattern(a1, a2, cmd) };
}


/* الشاشة الافتراضية: كود ATA اللي اتأكد إنه بيشغّل شاشته (A05F، أمر الباور 0x1C).
   التطبيق بيفتح عليه على طول من أول تشغيل، والاختيار بيتحفظ بعد كده في التخزين. */
const DEFAULT_CODE = {"id": "nec-A05F-1C-20", "p": "nec", "a": [160, 95], "c": {"power": 28, "vol_up": 64, "vol_dn": 93, "mute": 95, "ch_up": 3, "ch_dn": 71, "num1": 83, "num2": 80, "num3": 18, "num4": 79, "num5": 76, "num6": 14, "num7": 75, "num8": 72, "num9": 10, "num0": 68, "aspect": 77, "guide": 87, "text": 15, "info": 24, "fav": 84, "menu": 90, "source": 26, "back": 19, "exit": 16, "up": 89, "right": 20, "down": 81, "left": 86, "ok": 85, "sleep": 94, "play": 9, "last": 5, "red": 66, "green": 65, "yellow": 1, "blue": 0}, "b": ["Strong"], "s": [{"s": "flipper", "b": "Strong", "f": "TVs/Strong/Strong_RCU-Z400N.ir"}], "r": [["0", 68], ["1", 83], ["2", 80], ["3", 18], ["4", 79], ["5", 76], ["6", 14], ["7", 75], ["8", 72], ["9", 10], ["Aspect", 91], ["Back", 19], ["Blue", 0], ["Ch_next", 3], ["Ch_prev", 31], ["Ch_previous", 71], ["Down", 81], ["Epg", 87], ["Exit", 16], ["Fav", 84], ["Green", 65], ["Info", 24], ["Input", 26], ["Last_track", 5], ["Left", 86], ["Menu", 90], ["Mute", 95], ["Ok", 85], ["Play/pause", 9], ["Power", 28], ["Red", 66], ["Right", 20], ["Size", 77], ["Sleep", 94], ["Sub", 11], ["Sub.page", 15], ["Text", 67], ["Up", 89], ["Vol_dn", 93], ["Vol_up", 64], ["Yellow", 1]]};

function defaultSaved() {
  const d = DEFAULT_CODE;
  return { id: d.id, p: d.p, a: d.a, c: d.c, b: d.b, s: d.s, r: d.r, o: {}, flip: false };
}

/* ============================ الحالة ============================ */
const S = {
  data: null,
  view: 'search',
  list: [],          // قائمة المرشحين الحالية
  idx: 0,
  auto: false,
  timer: null,
  sent: 0,
  saved: null,
  mode: 'normal',    // normal | extended
};

const PROTO_LABEL = { nec: 'NEC', necext: 'NEC ممتد' };

function toast(msg, ms) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), ms || 2200);
}

function el(tag, cls, html) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
}

function hex2(n) { return (n < 16 ? '0' : '') + n.toString(16).toUpperCase(); }

/* ============================ القوائم ============================ */
function normalList() {
  return (S.data ? S.data.sets : []).map((s) => ({ ...s, kind: 'pub' }));
}

function extendedList() {
  const used = new Set();
  (S.data ? S.data.sets : []).forEach((s) => used.add(s.a[0] + ':' + s.c.power));
  const powers = [0x12, 0x0a, 0x08, 0x01, 0x1c, 0x40];
  const out = [];
  for (let addr = 0; addr < 256; addr++) {
    for (const pw of powers) {
      if (used.has(addr + ':' + pw)) continue;
      out.push({
        id: 'ext-' + hex2(addr) + '-' + hex2(pw),
        p: 'nec',
        a: [addr, (~addr) & 255],
        c: { power: pw },
        b: [],
        n: 0,
        s: [],
        kind: 'ext',
      });
    }
  }
  return out;
}

function loadList(mode) {
  S.mode = mode;
  S.list = mode === 'extended' ? extendedList() : normalList();
  S.idx = 0;
  S.sent = 0;
}

function current() { return S.list[S.idx] || null; }

/* ============================ الإرسال الفعلي ============================ */
function sendCandidate(c, cmdKey) {
  if (!c) return false;
  const cmd = c.c[cmdKey || 'power'];
  if (cmd == null) return false;
  const { freq, pattern } = patternFor(c.p, c.a[0], c.a[1], cmd);
  const ok = IR.send(pattern, freq);
  IR.buzz(12);
  S.sent++;
  return ok;
}

function stopAuto() {
  S.auto = false;
  clearTimeout(S.timer);
  S.timer = null;
}

function startAuto() {
  if (!S.auto) return;
  const c = current();
  if (!c) { stopAuto(); return; }
  sendCandidate(c);
  S.timer = setTimeout(() => {
    if (!S.auto) return;
    S.idx = Math.min(S.idx + 1, S.list.length - 1);
    paintSearch();
    startAuto();
  }, AUTO_MS);
}

function nextCode() {
  clearTimeout(S.timer);
  S.timer = null;
  if (S.idx < S.list.length - 1) S.idx++;
  paintSearch();
  if (S.auto) startAuto();
}

function prevCode() {
  clearTimeout(S.timer);
  S.timer = null;
  if (S.idx > 0) S.idx--;
  paintSearch();
  if (S.auto) startAuto();
}


/* فتح شاشة اختيار الشاشة/الكود من غير ما نبدأ إرسال تلقائي */
function openPicker() {
  stopAuto();
  S.view = 'search';
  S.auto = false;
  paint();
}

/* ============================ شاشة البحث ============================ */
function paintSearch() {
  const app = document.getElementById('app');
  app.innerHTML = '';
  const c = current();

  if (!c) {
    const card = el('div', 'card');
    card.appendChild(el('h2', null, 'خلصت كل الأكواد'));
    card.appendChild(el('p', 'muted', 'جرّبنا كل الأكواد المنشورة ومفيش ولا واحد شغّل الشاشة. جرّب «المسح الشامل» أو ابدأ من الأول.'));
    const b1 = el('button', 'btn primary', 'المسح الشامل (كل العناوين)');
    b1.onclick = () => startSearch('extended');
    const b2 = el('button', 'btn ghost', 'ابدأ من الأول');
    b2.style.marginTop = '10px';
    b2.onclick = () => startSearch('normal');
    card.appendChild(b1); card.appendChild(b2);
    app.appendChild(card);
    paintGear();
    return;
  }

  const wrap = el('div', 'card');
  const top = el('div', 'search-top');
  top.appendChild(el('span', 'search-count', 'كود <b>' + (S.idx + 1) + '</b> من ' + S.list.length));
  top.appendChild(el('span', 'search-count', PROTO_LABEL[c.p] || c.p));
  wrap.appendChild(top);

  wrap.appendChild(el('div', 'search-code', hex2(c.a[0]) + ' ' + hex2(c.a[1]) + ' · ' + hex2(c.c.power)));
  wrap.appendChild(el('div', 'search-brands', c.b && c.b.length ? 'زي ريموتات: ' + c.b.join('، ') : (c.kind === 'ext' ? 'مسح شامل' : '')));

  const bar = el('div', 'bar');
  const fill = el('i');
  fill.style.width = Math.round(((S.idx + 1) / S.list.length) * 100) + '%';
  bar.appendChild(fill);
  wrap.appendChild(bar);

  const test = el('button', 'test-btn', 'جرّب الباور<span class="sub">بيبعت إشارة تشغيل/إطفاء للشاشة</span>');
  test.onclick = () => {
    const ok = sendCandidate(c);
    toast(ok ? 'اتبعتت الإشارة' : 'مفيش باعث أشعة متاح', 1400);
  };
  wrap.appendChild(test);

  const good = el('button', 'btn good', 'الشاشة استجابت ✓');
  good.onclick = () => confirmCode(c);
  wrap.appendChild(good);

  const row = el('div', 'row');
  row.style.marginTop = '10px';
  const prev = el('button', 'btn ghost sm', 'السابق');
  prev.onclick = prevCode;
  const next = el('button', 'btn ghost sm', 'كمّل ›');
  next.onclick = nextCode;
  row.appendChild(prev); row.appendChild(next);
  wrap.appendChild(row);

  const autoRow = el('div', 'auto-note');
  const dot = el('span', 'dot' + (S.auto ? ' live' : ''));
  autoRow.appendChild(dot);
  autoRow.appendChild(el('span', null, S.auto ? 'بيجرّب لوحده كل ' + (AUTO_MS / 1000) + ' ثانية — راقب الشاشة' : 'الجرّب التلقائي واقف'));
  const toggle = el('button', 'btn ghost sm', S.auto ? 'وقّف' : 'تلقائي');
  toggle.style.marginInlineStart = 'auto';
  toggle.style.width = 'auto';
  toggle.style.padding = '8px 14px';
  toggle.onclick = () => {
    if (S.auto) { stopAuto(); paintSearch(); }
    else { S.auto = true; paintSearch(); startAuto(); }
  };
  autoRow.appendChild(toggle);
  wrap.appendChild(autoRow);

  app.appendChild(wrap);

  const tip = el('div', 'card');
  tip.appendChild(el('p', 'muted small', 'لو الشاشة بقت تشتغل أو قفلت، دوس «الشاشة استجابت». ولو مش عارف، سيبه يكمّل لوحده.'));
  if (S.saved) {
    const back = el('button', 'btn ghost sm', '‹ رجوع للريموت');
    back.style.marginTop = '10px';
    back.onclick = () => { stopAuto(); S.view = 'remote'; paint(); };
    tip.appendChild(back);
  }
  app.appendChild(tip);

  paintGear();
}

function startSearch(mode) {
  loadList(mode || 'normal');
  S.view = 'search';
  S.auto = true;
  Store.set('ir.searchPos', { mode: S.mode, idx: 0 });
  paintSearch();
  startAuto();
}

function confirmCode(c) {
  stopAuto();
  S.saved = { id: c.id, p: c.p, a: c.a, c: c.c, b: c.b || [], s: c.s || [], n: c.n || 0, r: c.r || [], o: {}, flip: false };
  Store.set('ir.saved', S.saved);
  S.view = 'remote';
  toast('اتحفظ الكود ✓ جرّب الأزرار', 2600);
  paint();
}

/* ============================ شاشة الريموت ============================ */
/* كل زر هنا بيقابل زر على ريموت ATA الأصلي بنفس الاسم والترتيب من فوق لتحت.
   src.k   = مفتاح في خريطة الكود
   src.raw = اسم الأمر زي ما هو مكتوب في ملف المصدر (Flipper-IRDB)
   لو المصدر مفيهوش الأمر ده، الزر بيظهر مقفول (منقّط وباهت) ومش بيبعت أي حاجة. */
const SLOTS = {
  power:    { label: 'باور', sub: 'POWER', src: { k: 'power' }, cls: 'power' },
  round2:   { label: '', sub: '', src: null },
  num1:     { label: '1', src: { k: 'num1' } },
  num2:     { label: '2', src: { k: 'num2' } },
  num3:     { label: '3', src: { k: 'num3' } },
  num4:     { label: '4', src: { k: 'num4' } },
  num5:     { label: '5', src: { k: 'num5' } },
  num6:     { label: '6', src: { k: 'num6' } },
  num7:     { label: '7', src: { k: 'num7' } },
  num8:     { label: '8', src: { k: 'num8' } },
  num9:     { label: '9', src: { k: 'num9' } },
  dash:     { label: '- /--', src: null },
  num0:     { label: '0', src: { k: 'num0' } },
  ret:      { label: '↩', src: { raw: 'Exit' } },
  sleep:    { label: 'SLEEP', src: { raw: 'Sleep' } },
  audio:    { label: 'AUDIO', src: { raw: 'Audio' } },
  fav:      { label: 'FAV', src: { raw: 'Fav' } },
  home:     { label: 'HOME', src: null },
  net:      { label: 'e', src: null },
  mouse:    { label: 'MOUSE', src: null },
  prtsc:    { label: 'PRTSC', src: null },
  source:   { label: 'INPUT', src: { raw: 'Input' } },
  up:       { label: '▲', src: { k: 'up' } },
  info:     { label: 'INFO', src: { raw: 'Info' } },
  left:     { label: '◀', src: { k: 'left' } },
  ok:       { label: 'OK', src: { k: 'ok' }, cls: 'ok' },
  right:    { label: '▶', src: { k: 'right' } },
  menu:     { label: 'MENU', src: { raw: 'Back' } },
  down:     { label: '▼', src: { k: 'down' } },
  exit:     { label: 'EXIT', src: { k: 'exit' } },
  aspect:   { label: 'ASPECT', src: { raw: 'Aspect' } },
  vol_up:   { label: '+', sub: 'VOL', src: { k: 'vol_up' } },
  pmode:    { label: 'P.MODE', src: null },
  ch_up:    { label: '▲', sub: 'CH', src: { k: 'ch_up' } },
  vol_dn:   { label: '−', sub: 'VOL', src: { k: 'vol_dn' } },
  smode:    { label: 'S.MODE', src: null },
  ch_dn:    { label: '▼', sub: 'CH', src: { k: 'ch_dn' } },
  red:      { label: '', src: { k: 'red' }, cls: 'c-red' },
  green:    { label: '', src: { k: 'green' }, cls: 'c-green' },
  yellow:   { label: '', src: { k: 'yellow' }, cls: 'c-yellow' },
  blue:     { label: '', src: { k: 'blue' }, cls: 'c-blue' },
  text:     { label: 'TXT', src: { raw: 'Text' } },
  mix:      { label: 'MIX', src: { raw: 'Mix' } },
  subpage:  { label: 'SUBPAGE', src: { raw: 'Sub.page' } },
  play:     { label: '⏯', src: { k: 'play' } },
  ffwd:     { label: '▶▶', src: { raw: 'Fast_fwd' } },
  reveal:   { label: 'REVEAL', src: { raw: 'Reveal' } },
  index:    { label: 'INDEX', src: { raw: 'Index' } },
  next:     { label: '▶▶|', src: { raw: 'Next_track' } },
  size:     { label: 'SIZE', src: { raw: 'Size' } },
};

const SLOT_ORDER = Object.keys(SLOTS);

/* بحث عن أمر باسمه الأصلي في قايمة أوامر الكود */
function rawCmd(name) {
  if (!name || !S.saved || !S.saved.r) return null;
  const want = String(name).toLowerCase();
  for (let i = 0; i < S.saved.r.length; i++) {
    const pair = S.saved.r[i];
    if (String(pair[0]).toLowerCase() === want) return pair[1];
  }
  return null;
}

/* الأمر اللي بيتحسب للزر: تعديل المستخدم ← تبديل الأسهم ← خريطة الكود أو اسم الأمر الأصلي */
function slotCmd(id) {
  const o = (S.saved && S.saved.o) || {};
  if (o[id] != null) return o[id];
  const d = SLOTS[id];
  if (!d || !d.src) return null;
  if (d.src.k) {
    let k = d.src.k;
    if (S.saved.flip && (k === 'left' || k === 'right')) k = k === 'left' ? 'right' : 'left';
    const v = S.saved.c ? S.saved.c[k] : null;
    return v == null ? null : v;
  }
  if (d.src.raw) return rawCmd(d.src.raw);
  return null;
}

function has(key) { return slotCmd(key) != null; }
function cmdFor(key) { return slotCmd(key); }

/* تبعت أمر واحد بالبايت على نفس الكود الحالي، من غير ما تغيّر أي إعداد. */
function fireCmd(cb) {
  if (cb == null) return false;
  const { freq, pattern } = patternFor(S.saved.p, S.saved.a[0], S.saved.a[1], cb);
  const ok = IR.send(pattern, freq);
  IR.buzz(14);
  return ok;
}

/* أوامر مرشحة لبعض الأزرار، الأقرب للزر في الريموت الأول.
   الكود ده (A0 5F) مفيهوش أسماء Home/Smart/Apps/Guide، فبنحط أقرب الأسماء
   اللي ممكن تكون هي هي، وكل الأوامر الـ57 تحتيهم برضه. */
const CANDIDATES = {
  menu:   ['Back', 'Menu', 'Prog', 'List', 'Tv/r', 'Info', 'Hold', 'Epg', 'Hdmi', 'Mix'],
  exit:   ['Exit', 'Back', 'Menu'],
  ret:    ['Exit', 'Back', 'Menu'],
  source: ['Input', 'Hdmi', 'Dtv', 'Tv/r', 'Epg'],
  info:   ['Info', 'Epg', 'Index'],
  /* HOME / الشاشة الذكية */
  home:   ['List', 'Prog', 'Input', 'Hdmi', 'Dtv', 'Epg', 'Index', 'Fav', 'Hold', 'Menu', 'Back', 'Info'],
  /* e / المتصفح */
  net:    ['Prog', 'List', 'Epg', 'Index', 'Hold', 'Info', 'Mix', 'Sub'],
  /* الماوس */
  mouse:  ['Hold', 'Index', 'Mix', 'Size', 'Reveal', 'Sub'],
  /* PRTSC */
  prtsc:  ['Picture', 'Size', 'Aspect', 'Hold', 'Mix', 'Reveal'],
  /* P.MODE (مود الصورة) */
  pmode:  ['Picture', 'Aspect', 'Size', 'Mix', 'Sound', 'Hold'],
  /* S.MODE (مود الصوت) */
  smode:  ['Sound', 'Audio', 'Mix', 'Sub', 'Text', 'Hold'],
  /* -/-- */
  dash:   ['Sub.page', 'Sub', 'Index', 'Mix', 'Text', 'Hold'],
};

function pressSlot(id) {
  const cmd = slotCmd(id);
  if (cmd == null) {
    toast('الزر ده مش في الكود — تقدر تظبطه من الإعدادات ← ظبط الأزرار', 2200);
    return;
  }
  const { freq, pattern } = patternFor(S.saved.p, S.saved.a[0], S.saved.a[1], cmd);
  const ok = IR.send(pattern, freq);
  IR.buzz(16);
  if (!ok) toast('مفيش باعث أشعة — افتح التطبيق على الموبايل', 2000);
}

function slotBtn(id, extra) {
  const d = SLOTS[id] || { label: id };
  const off = slotCmd(id) == null;
  const b = el('button', 'rm-btn ' + (d.cls || '') + ' ' + (extra || '') + (off ? ' off' : ''));
  const lbl = d.label || '';
  b.innerHTML = (lbl ? '<span>' + lbl + '</span>' : '<span class="dot"></span>') + (d.sub ? '<small>' + d.sub + '</small>' : '');
  b.onclick = () => pressSlot(id);
  return b;
}

function rmRow(ids) {
  const r = el('div', 'rm-row');
  ids.forEach((id) => r.appendChild(slotBtn(id)));
  return r;
}

function paintRemote() {
  const app = document.getElementById('app');
  app.innerHTML = '';
  if (!S.saved) {
    const card = el('div', 'card');
    card.appendChild(el('h2', null, 'لسه مفيش كود'));
    card.appendChild(el('p', 'muted', 'اختار الشاشة الأول عشان نعرف نبعت أنهي كود.'));
    const b = el('button', 'btn primary', 'اختار الشاشة');
    b.onclick = () => startSearch('normal');
    card.appendChild(b);
    app.appendChild(card);
    paintGear();
    return;
  }

  const wrap = el('div', 'rm');

  const rounds = el('div', 'rm-rounds');
  rounds.appendChild(slotBtn('power'));
  rounds.appendChild(slotBtn('round2'));
  wrap.appendChild(rounds);

  wrap.appendChild(rmRow(['num1', 'num2', 'num3']));
  wrap.appendChild(rmRow(['num4', 'num5', 'num6']));
  wrap.appendChild(rmRow(['num7', 'num8', 'num9']));
  wrap.appendChild(rmRow(['dash', 'num0', 'ret']));
  wrap.appendChild(rmRow(['sleep', 'audio', 'fav']));
  wrap.appendChild(rmRow(['home', 'net']));
  wrap.appendChild(rmRow(['mouse', 'prtsc']));

  const ring = el('div', 'rm-grid3');
  ['source', 'up', 'info', 'left', 'ok', 'right', 'menu', 'down', 'exit'].forEach((id) => ring.appendChild(slotBtn(id)));
  wrap.appendChild(ring);

  wrap.appendChild(rmRow(['aspect']));
  wrap.appendChild(rmRow(['vol_up', 'pmode', 'ch_up']));
  wrap.appendChild(rmRow(['vol_dn', 'smode', 'ch_dn']));

  const cols = el('div', 'rm-colors');
  ['red', 'green', 'yellow', 'blue'].forEach((id) => cols.appendChild(slotBtn(id)));
  wrap.appendChild(cols);

  wrap.appendChild(rmRow(['text', 'mix', 'subpage']));
  wrap.appendChild(rmRow(['play', 'ffwd']));
  wrap.appendChild(rmRow(['reveal', 'index']));
  wrap.appendChild(rmRow(['next', 'size']));

  app.appendChild(wrap);

  const off = SLOT_ORDER.filter((id) => slotCmd(id) == null).length;
  const foot = el('div', 'card');
  foot.style.marginTop = '12px';
  foot.appendChild(el('p', 'muted small', 'الكود: ' + hex2(S.saved.a[0]) + ' ' + hex2(S.saved.a[1]) + ' · ' + (PROTO_LABEL[S.saved.p] || S.saved.p) +
    (off ? ' — ' + off + ' زر مش موجود في الكود (باهت) وبيتظبط من الإعدادات' : '')));
  const ch = el('button', 'btn ghost sm', 'غيّر الكود / ابحث تاني');
  ch.onclick = () => { S.view = 'settings'; paint(); };
  foot.appendChild(ch);
  app.appendChild(foot);

  paintGear();
}

/* ============================ ظبط الأزرار ============================ */
const BUTTON_ORDER = SLOT_ORDER.map((id) => [id, (SLOTS[id] && (SLOTS[id].label || id)) || id]);

function paintAssign() {
  const app = document.getElementById('app');
  app.innerHTML = '';
  const A = S.assign || { step: 'list', key: null };

  const back = el('button', 'btn ghost sm', '‹ رجوع للإعدادات');
  back.style.marginBottom = '10px';
  back.onclick = () => { S.view = 'settings'; S.assign = { step: 'list', key: null }; paint(); };
  app.appendChild(back);

  const labelOf = (k) => (BUTTON_ORDER.find((x) => x[0] === k) || [k, k])[1];

  if (A.step === 'list') {
    const card = el('div', 'card');
    card.appendChild(el('h2', null, 'ظبط الأزرار'));
    card.appendChild(el('p', 'muted small', 'دوس على أي زر عشان تختار الأمر اللي بيبعته. جوه شاشة الزر تقدر تجرّب أي أمر من أوامر الكود وتشوفه بيحصل على الشاشة قبل ما تثبّته. التعديل بيتحفظ على الجهاز.'));
    SLOT_ORDER.forEach((key) => {
      const cur = cmdFor(key);
      const tag = cur == null ? 'مقفول' : '<span style="font-family:ui-monospace,monospace;direction:ltr">' + hex2(cur) + '</span>';
      const edited = (S.saved.o && S.saved.o[key] != null) ? ' ✎' : '';
      const b = el('button', 'btn ghost sm', '<span>' + labelOf(key) + '</span><span>' + tag + edited + '</span>');
      b.style.marginTop = '8px';
      b.style.justifyContent = 'space-between';
      if (cur == null) b.style.opacity = '.75';
      b.onclick = () => { S.assign = { step: 'pick', key }; paint(); };
      card.appendChild(b);
    });
    app.appendChild(card);
    paintGear();
    return;
  }

  /* ---------- خطوة اختيار الأمر: تجريب في نفس المكان ---------- */
  const key = A.key;
  const label = labelOf(key);
  const card = el('div', 'card');
  card.appendChild(el('h2', null, 'زر «' + label + '»'));
  card.appendChild(el('p', 'muted small', 'دوس «جرّب» على أي أمر: الأمر بيتبعت للشاشة على طول وإنت واقف هنا، ومش بيتغيّر أي إعداد. اللي يشتغل على شاشتك دوس «استخدمه» عشان يتحفظ للزر ده. الكود: ' + hex2(S.saved.a[0]) + ' ' + hex2(S.saved.a[1]) + '.'));

  const cur = cmdFor(key);
  const curLine = el('div', 'muted small');
  curLine.style.marginBottom = '8px';
  curLine.innerHTML = 'الزر دلوقتي بيبعت: ' + (cur == null ? 'مفيش (مقفول) — جرّب المرشحين تحت واختار اللي بيعمل اللي إنت عايزه' : '<b style="font-family:ui-monospace,monospace;direction:ltr">' + hex2(cur) + '</b>');
  card.appendChild(curLine);

  const fireRow = (name, cb, note) => {
    const isCur = cur === cb;
    const row = el('div', 'cmd-row' + (isCur ? ' cur' : ''));
    row.innerHTML = '<span class="cmd-name">' + String(name) + (note ? ' <small class="muted">' + note + '</small>' : '') + '</span>' +
                    '<span class="cmd-hex">' + hex2(cb) + '</span>';
    const t = el('button', 'btn ghost xs', 'جرّب');
    t.onclick = (ev) => {
      ev.stopPropagation();
      const ok = fireCmd(cb);
      row.classList.add('tried');
      toast((ok ? 'اتبعت: ' : 'مفيش باعث أشعة — ') + name + ' = ' + hex2(cb), 1800);
    };
    const u = el('button', 'btn primary xs', isCur ? '✓' : 'استخدمه');
    u.onclick = (ev) => {
      ev.stopPropagation();
      S.saved.o = S.saved.o || {};
      S.saved.o[key] = cb;
      Store.set('ir.saved', S.saved);
      toast('اتظبط: ' + label + ' = ' + name + ' (' + hex2(cb) + ')', 2000);
      S.assign = { step: 'list', key: null };
      paint();
    };
    row.appendChild(t);
    row.appendChild(u);
    return row;
  };

  /* المرشحين الأول */
  const cands = CANDIDATES[key] || [];
  const candPairs = [];
  cands.forEach((nm) => {
    const cb = rawCmd(nm);
    if (cb != null && !candPairs.some((p) => p[1] === cb)) candPairs.push([nm, cb]);
  });
  if (candPairs.length) {
    card.appendChild(el('h3', null, 'الأوامر المرشحة'));
    if (key === 'menu') {
      card.appendChild(el('p', 'muted small', 'المرشح الأول ' + hex2(candPairs[0][1]) + ' هو اللي في ملفات تانية بنفس الكود مسمّى Menu. لو مش فتح القايمة جرّب اللي بعده.'));
    }
    const cw = el('div');
    candPairs.forEach(([nm, cb]) => cw.appendChild(fireRow(nm, cb, '')));
    card.appendChild(cw);
  }

  /* كل أوامر الكود */
  const all = (S.saved.r && S.saved.r.length) ? S.saved.r.slice() : Object.keys(S.saved.c).map((k) => [k, S.saved.c[k]]);
  card.appendChild(el('h3', null, 'كل أوامر الكود (' + all.length + ')'));

  const wrap = el('div');
  wrap.style.maxHeight = '46vh';
  wrap.style.overflowY = 'auto';
  all.forEach(([name, cb]) => wrap.appendChild(fireRow(name, cb, '')));
  card.appendChild(wrap);

  if (S.saved.o && S.saved.o[key] != null) {
    const reset = el('button', 'btn danger sm', 'رجّع الأمر الأصلي');
    reset.style.marginTop = '10px';
    reset.onclick = () => {
      delete S.saved.o[key];
      Store.set('ir.saved', S.saved);
      toast('رجع للأصل', 1400);
      S.assign = { step: 'list', key: null };
      paint();
    };
    card.appendChild(reset);
  }
  app.appendChild(card);
  paintGear();
}

/* ============================ الإعدادات ============================ */
function paintSettings() {
  const app = document.getElementById('app');
  app.innerHTML = '';

  const st = IR.status();

  const card = el('div', 'card');
  card.appendChild(el('h2', null, 'الكود الحالي'));
  if (S.saved) {
    const rows = [
      ['النظام', PROTO_LABEL[S.saved.p] || S.saved.p],
      ['العنوان', hex2(S.saved.a[0]) + ' ' + hex2(S.saved.a[1])],
      ['أمر الباور', hex2(S.saved.c.power)],
      ['عدد الأزرار', String(Object.keys(S.saved.c).length)],
    ];
    rows.forEach(([k, v]) => {
      const kv = el('div', 'kv');
      kv.appendChild(el('b', null, k));
      kv.appendChild(el('span', null, v));
      card.appendChild(kv);
    });
    if (S.saved.b && S.saved.b.length) card.appendChild(el('p', 'muted small', 'بيشبه ريموتات: ' + S.saved.b.join('، ')));
    if (S.saved.s && S.saved.s.length) {
      card.appendChild(el('p', 'muted small', 'المصدر:'));
      const ul = el('ul', 'srcs');
      S.saved.s.forEach((s) => ul.appendChild(el('li', null, (s.s === 'flipper' ? 'Flipper-IRDB — ' : 'irdb — ') + s.b + ' — ' + s.f)));
      card.appendChild(ul);
    }
    const t = el('button', 'btn primary sm', 'جرّب الباور');
    t.style.marginTop = '10px';
    t.onclick = () => { press('power'); };
    card.appendChild(t);
    const chg = el('button', 'btn ghost sm', 'تغيير الشاشة (اختار كود تاني)');
    chg.style.marginTop = '8px';
    chg.onclick = () => openPicker();
    card.appendChild(chg);
  } else {
    card.appendChild(el('p', 'muted', 'مفيش كود محفوظ لسه.'));
  }
  app.appendChild(card);

  const card2 = el('div', 'card');
  card2.appendChild(el('h2', null, 'التليفون'));
  const kv1 = el('div', 'kv');
  kv1.appendChild(el('b', null, 'باعث الأشعة'));
  kv1.appendChild(el('span', null, st.has ? 'موجود ✓' : (st.app === 'browser' ? 'جوه التطبيق بس' : 'غير موجود')));
  card2.appendChild(kv1);
  if (st.freqs && st.freqs.length) {
    const kv2 = el('div', 'kv');
    kv2.appendChild(el('b', null, 'الترددات'));
    kv2.appendChild(el('span', null, st.freqs.join(' / ')));
    card2.appendChild(kv2);
  }
  if (!st.has && st.app === 'browser') {
    card2.appendChild(el('p', 'warn', 'انت فاتح النسخة اللي في المتصفح. الإرسال بالأشعة بيشتغل بس جوه تطبيق الأندرويد.'));
  } else if (!st.has) {
    card2.appendChild(el('p', 'warn', 'التطبيق مش لاقي باعث أشعة في الموبايل. Redmi Note 9 فيه باعث في الضهر فوق — لو مش لاقيه، قولي.'));
  }
  app.appendChild(card2);

  const cardT = el('div', 'card');
  cardT.appendChild(el('h2', null, 'ظبط الأزرار'));
  if (S.saved) {
    const flipRow = el('div', 'kv');
    flipRow.appendChild(el('b', null, 'الأسهم معكوسة (يمين ↔ شمال)'));
    const sw = el('button', 'btn ghost sm', S.saved.flip ? 'مفعّل' : 'مقفول');
    sw.style.width = 'auto';
    sw.style.padding = '7px 14px';
    sw.onclick = () => {
      S.saved.flip = !S.saved.flip;
      Store.set('ir.saved', S.saved);
      toast(S.saved.flip ? 'الأسهم اتعكست' : 'الأسهم زي الأصل', 1400);
      paint();
    };
    flipRow.appendChild(sw);
    cardT.appendChild(flipRow);
    cardT.appendChild(el('p', 'muted small', 'لو دوسة يمين بتروح شمال (أو العكس)، فعّل ده.'));
    const edit = el('button', 'btn ghost', 'عدّل أي زر على مزاج شاشتك');
    edit.style.marginTop = '10px';
    edit.onclick = () => { S.assign = { step: 'list', key: null }; S.view = 'assign'; paint(); };
    cardT.appendChild(edit);
  } else {
    cardT.appendChild(el('p', 'muted', 'لازم تحفظ كود الأول.'));
  }
  app.appendChild(cardT);

  const card3 = el('div', 'card');
  card3.appendChild(el('h2', null, 'تغيير الكود'));
  const b1 = el('button', 'btn ghost', 'ابحث من الأول');
  b1.onclick = () => { S.view = 'search'; startSearch('normal'); };
  card3.appendChild(b1);
  const b2 = el('button', 'btn ghost', 'مسح شامل (٢٥٦ عنوان)');
  b2.style.marginTop = '10px';
  b2.onclick = () => { S.view = 'search'; startSearch('extended'); };
  card3.appendChild(b2);
  const b3 = el('button', 'btn danger', 'امسح الكود المحفوظ');
  b3.style.marginTop = '10px';
  b3.onclick = () => {
    Store.del('ir.saved'); S.saved = null;
    toast('اتمسح'); paint();
  };
  card3.appendChild(b3);
  app.appendChild(card3);

  const card4 = el('div', 'card');
  card4.appendChild(el('h2', null, 'عن التطبيق'));
  card4.appendChild(el('p', 'muted small', 'الأكواد كلها من قواعد بيانات منشورة: Flipper-IRDB (مجلد التلفزيونات) و irdb (ملفات NEC للتلفزيونات). ' + (S.data ? S.data.meta.candidates : '') + ' كود جاهز للتجربة، والمسح الشامل بيغطي كل عناوين NEC.'));
  card4.appendChild(el('p', 'muted small', 'مفيش طريقة أتأكد بيها إن الكود بيشتغل غير تجربتك: مفيش عندي باعث أشعة ولا شاشة ATA. أول ما الشاشة تستجيب وتحفظ الكود، الأزرار كلها بتبقى شغالة.'));
  const b4 = el('button', 'btn ghost sm', 'شوف لو فيه تحديث');
  b4.onclick = async () => { LS.del('ir.versionCheck'); await checkAppVersion(true); toast('اتأكدنا', 1200); };
  card4.appendChild(b4);
  card4.appendChild(el('p', 'muted small', 'النسخة ' + APP_VERSION));
  app.appendChild(card4);

  paintGear();
}

/* ============================ عام ============================ */
function paintGear() {
  const g = document.getElementById('gearBtn');
  if (g) g.classList.toggle('hidden', S.view === 'settings');
  const chip = document.getElementById('codeChip');
  if (chip) {
    if (S.saved) {
      chip.textContent = hex2(S.saved.a[0]) + hex2(S.saved.a[1]);
      chip.classList.remove('hidden');
      chip.style.cursor = 'pointer';
      chip.title = 'تغيير الشاشة';
      chip.onclick = () => openPicker();
    } else {
      chip.classList.add('hidden');
      chip.onclick = null;
    }
  }
}

function paint() {
  if (S.view === 'assign') paintAssign();
  else if (S.view === 'settings') paintSettings();
  else if (S.view === 'remote') paintRemote();
  else paintSearch();
}

/* ============================ تحديث النسخة ============================ */
function showUpdateBanner(text, onClick, kind) {
  let b = document.getElementById('updateBar');
  if (!b) { b = document.createElement('div'); b.id = 'updateBar'; document.body.appendChild(b); }
  b.className = 'update-bar' + (kind === 'sw' ? ' sw' : '');
  b.innerHTML = '<span>' + text + '</span><button id="updGo">' + (kind === 'sw' ? 'إعادة تحميل' : 'تنزيل') + '</button><button id="updX" aria-label="إغلاق">✕</button>';
  b.classList.add('show');
  b.querySelector('#updGo').addEventListener('click', onClick);
  b.querySelector('#updX').addEventListener('click', () => b.classList.remove('show'));
}

async function checkAppVersion(force) {
  if (!navigator.onLine) return;
  const last = LS.get('ir.versionCheck', 0);
  if (!force && Date.now() - last < 6 * 60 * 60 * 1000) return;
  LS.set('ir.versionCheck', Date.now());
  try {
    const r = await fetch(VERSION_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const v = await r.json();
    if (v && Number(v.version) > APP_VERSION) {
      showUpdateBanner('فيه نسخة جديدة من التطبيق', () => { window.location.href = v.apk || APK_URL; }, 'apk');
    }
  } catch (e) {}
}

function watchServiceWorker(reg) {
  if (!reg) return;
  const notify = (w) => {
    if (!w || !navigator.serviceWorker.controller) return;
    showUpdateBanner('فيه نسخة جديدة — إعادة تحميل', () => {
      w.postMessage({ type: 'SKIP_WAITING' });
      setTimeout(() => window.location.reload(), 300);
    }, 'sw');
  };
  if (reg.waiting) notify(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    if (!w) return;
    w.addEventListener('statechange', () => { if (w.state === 'installed') notify(w); });
  });
}

/* ============================ البدء ============================ */
async function boot() {
  IR.init();
  try {
    const r = await fetch('data/codes.json', { cache: 'no-store' });
    S.data = await r.json();
  } catch (e) { S.data = { meta: { candidates: 0 }, sets: [] }; }
  S.saved = normalizeSaved(Store.get('ir.saved', null));
  if (!S.saved) {
    // مفيش حاجة محفوظة (تثبيت جديد أو تخزين اتمسح): نبدأ بكود شاشته على طول
    S.saved = defaultSaved();
    Store.set('ir.saved', S.saved);
  }
  S.view = 'remote';
  loadList('normal');
  const pos = Store.get('ir.searchPos', null);
  if (pos && pos.mode === 'normal' && pos.idx > 0 && pos.idx < S.list.length) S.idx = pos.idx;

  document.getElementById('gearBtn').onclick = () => {
    S.view = S.view === 'settings' ? 'remote' : 'settings';
    paint();
  };
  paint();
  checkAppVersion(false);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(watchServiceWorker).catch(() => {});
}

if (typeof window !== 'undefined') {
  window.__ir = { S, necPattern, patternFor, normalList, extendedList, sendCandidate, startSearch, paint, cmdFor };
  // زر الرجوع في الأندرويد: يرجع من الإعدادات، ويوقف البحث التلقائي، وبعدها يقفل التطبيق
  window.__irBack = function () {
    if (S.view === 'assign') { S.view = 'settings'; S.assign = { step: 'list', key: null }; paint(); return true; }
    if (S.view === 'settings') { S.view = 'remote'; paint(); return true; }
    if (S.view === 'search' && S.auto) { stopAuto(); paint(); return true; }
    return false;
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { necPattern };
}
