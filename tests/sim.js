// Simulador: ejecuta los .gs reales y el <script> real de index.html en node.
// Sheets, LockService, DOM y fetch son dobles en memoria; nada sale a la red.
const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = path.resolve(__dirname, '../..');

// Modelo de Sheets al escribir con appendRow/setValue en una celda SIN formato
// de texto: '=…' es fórmula, un número en texto pasa a número, TRUE/FALSE a
// booleano. Con formato '@' (columnas B:D de bookings) queda el texto literal.
function sheetsParse(v, sheets) {
  if (typeof v !== 'string') return v;
  if (v.startsWith('=')) {
    const m = /^=(\w+)!([A-Z])(\d+)$/.exec(v);
    return m ? sheets[m[1]][+m[3] - 1][m[2].charCodeAt(0) - 65] : '#FORMULA(' + v + ')';
  }
  if (/^[+-]?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  return v;
}

function makeBackend(dir) {
  const now = Date.now();
  const sheets = {
    users: [
      ['email', 'name', 'pass', 'session_token', 'session_expires', 'auth_type'],
      ['pedro.albarran@gmail.com', 'Admin', '', 'tok-adm', now + 1e9, 'google'],
      ['a@gmail.com', 'Ana', '', 'tok-a', now + 1e9, 'google'],
      ['b@gmail.com', 'Blas', '', 'tok-b', now + 1e9, 'google'],
    ],
    bookings: [['room', 'date', 'start', 'end', 'email', 'note']],
    allowlist: [['email']],
  };
  const textCols = { users: new Set(), bookings: new Set(), allowlist: new Set() };
  const lock = { held: false, log: [] };
  const mkSheet = name => ({
    appendRow: r => sheets[name].push(r.map((v, j) => textCols[name].has(j) ? v : sheetsParse(v, sheets))),
    getLastRow: () => sheets[name].length,
    getLastColumn: () => sheets[name][0].length,
    deleteRow: i => { lock.log.push({ op: 'deleteRow', sheet: name, held: lock.held }); sheets[name].splice(i - 1, 1); },
    getDataRange: () => ({ getValues: () => sheets[name].map(r => r.slice()) }),
    getRange: (r, c, nr = 1, nc = 1) => {
      if (typeof r === 'string') {            // 'B:D'
        const [a, b] = r.split(':').map(x => x.charCodeAt(0) - 65);
        return { setNumberFormat: f => { if (f === '@') for (let j = a; j <= b; j++) textCols[name].add(j); } };
      }
      return {
        setValue: v => { sheets[name][r - 1][c - 1] = textCols[name].has(c - 1) ? v : sheetsParse(v, sheets); },
        getValue: () => sheets[name][r - 1][c - 1],
        getValues: () => sheets[name].slice(r - 1, r - 1 + nr).map(x => x.slice(c - 1, c - 1 + nc)),
        setValues: () => {}, clearContent: () => {}, setNumberFormat: () => {},
      };
    },
  });
  const ctx = {
    console, JSON, Date, String, Number, Math, Error, Object, Array,
    SpreadsheetApp: { flush() {}, openById: () => ({ getSheetByName: n => sheets[n] ? mkSheet(n) : null, insertSheet: n => { sheets[n] = []; return mkSheet(n); } }) },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 400, getContentText: () => '{}' }) },
    LockService: { getScriptLock: () => ({
      waitLock: () => { if (lock.held) throw new Error('lock anidado'); lock.held = true; },
      releaseLock: () => { lock.held = false; } }) },
    Utilities: {
      getUuid: () => 'uuid-' + Math.random(),
      formatDate: (d, tz, fmt) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
        return fmt === 'HH:mm' ? `${p.hour}:${p.minute}` : `${p.year}-${p.month}-${p.day}`;
      },
    },
    Session: { getScriptTimeZone: () => 'Europe/Madrid' },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ s, setMimeType() { return this; } }) },
    Logger: { log() {} },
  };
  vm.createContext(ctx);
  for (const f of ['Config.gs', 'Code.gs']) vm.runInContext(fs.readFileSync(path.join(ROOT, dir, 'apps_script', f), 'utf8'), ctx, { filename: f });
  const call = body => JSON.parse(ctx.handleRequest({ postData: { contents: JSON.stringify(body) }, parameter: {} }).s);
  return { sheets, lock, call, ctx };
}

function makeEl(id) {
  const cls = new Set();
  return { id, value: '', textContent: '', innerHTML: '', className: '', disabled: false, style: {},
    classList: { add: c => cls.add(c), remove: c => cls.delete(c), contains: c => cls.has(c), toggle: (c, on) => on ? cls.add(c) : cls.delete(c) },
    focus() {} };
}

// Frontend real (config.js + último <script> de index.html) contra un backend simulado.
function makeFrontend(dir, backend) {
  const els = {};
  const el = id => els[id] || (els[id] = makeEl(id));
  ['screen-login', 'screen-overview', 'screen-room', 'screen-admin'].forEach(el);
  const net = { loseNextResponse: false, calls: [] };
  const alerts = [];
  const ctx = {
    console, JSON, Date, String, Number, Math, Error, Object, Array, Promise, parseInt, Intl,
    setTimeout: (f, ms) => setTimeout(f, 0),
    alert: m => alerts.push(m),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: {
      getElementById: el,
      querySelector: () => makeEl('q'),
      querySelectorAll: sel => sel === '.screen' ? Object.values(els).filter(e => e.id.startsWith('screen-')) : [makeEl('q0'), makeEl('q1'), makeEl('q2'), makeEl('q3')],
    },
    fetch: async (url, opts) => {
      const body = JSON.parse(opts.body);
      net.calls.push(body);
      const out = backend.call(body);              // el servidor SÍ procesa la petición
      if (net.loseNextResponse) { net.loseNextResponse = false; throw new Error('network'); }
      return { json: async () => out };
    },
  };
  ctx.window = ctx; ctx.addEventListener = () => {};
  vm.createContext(ctx);
  const html = fs.readFileSync(path.join(ROOT, dir, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  vm.runInContext(fs.readFileSync(path.join(ROOT, dir, 'config.js'), 'utf8'), ctx, { filename: 'config.js' });
  vm.runInContext(scripts[scripts.length - 1][1], ctx, { filename: 'index.html' });
  const ev = code => vm.runInContext(code, ctx);
  const login = async (email, name, token, isAdmin = false) => {
    ev(`S.sessionToken=${JSON.stringify(token)}; S.user={name:${JSON.stringify(name)},email:${JSON.stringify(email)},isAdmin:${isAdmin},authType:'google'};`);
    el('screen-overview').classList.add('active');
    await ev('loadBookings()');
  };
  // Rellena y envía el modal tal como quedó abierto; devuelve el mensaje mostrado.
  const save = async (fields = {}) => {
    for (const [k, v] of Object.entries(fields)) el('modal-' + k).value = v;
    await ev('saveBookingFromModal()');
    return el('modal-msg').textContent;
  };
  return { ev, el, els, net, alerts, login, save };
}

module.exports = { makeBackend, makeFrontend, ROOT };
