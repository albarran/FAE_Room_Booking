// ╭──────────────────────────────────────────────────────────╮
// │ Reserva Espacios FAE — Backend (Google Apps Script)      │
// │ Auth: Google OAuth + session token propio                │
// │ Constantes en Config.gs (NO editar aquí).                │
// ╰──────────────────────────────────────────────────────────╯

// ─── Sheet helpers ──────────────────────────────────────

function getOrCreateSheet(name, headers) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(headers);
  }
  return sheet;
}

function doGet(e)  { return handleRequest(e); }
function doPost(e) { return handleRequest(e); }

function handleRequest(e) {
  const body = e.postData ? JSON.parse(e.postData.contents || '{}') : {};
  const action = (e.parameter && e.parameter.action) || body.action;
  let result;
  try {
    const publicActions = ['googleAuth', 'logout'];
    if (publicActions.includes(action)) {
      switch (action) {
        case 'googleAuth':  result = googleAuth(body); break;
        case 'logout':      result = withLock(() => logout(body)); break;
      }
    } else {
      const caller = verifyCaller(body);
      if (!caller) {
        result = { error: 'No autenticado' };
      } else {
        switch (action) {
          case 'getBookings':     result = getBookings(body, caller); break;
          case 'addBooking':      result = addBooking(body, caller); break;
          case 'deleteBooking':   result = withLock(() => deleteBooking(body, caller)); break;
          case 'getUsers':        result = getUsers(caller); break;
          case 'deleteUser':      result = withLock(() => deleteUser(body, caller)); break;
          case 'getAllowlist':    result = getAllowlist(caller); break;
          case 'addAllowlist':    result = withLock(() => addAllowlist(body, caller)); break;
          case 'removeAllowlist': result = withLock(() => removeAllowlist(body, caller)); break;
          default: result = { error: 'Unknown action' };
        }
      }
    }
  } catch (err) {
    result = { error: err.toString() };
  }
  return ContentService
    .createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

// Los borrados localizan la fila por índice: sin lock, otro borrado simultáneo
// desplaza las filas y se elimina la reserva equivocada.
function withLock(fn) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (e) {
    return { error: 'Server busy, try again' };
  }
  try {
    const out = fn();
    SpreadsheetApp.flush(); // escrito antes de soltar el lock
    return out;
  } finally {
    lock.releaseLock();
  }
}

// ─── Verificación del que llama ─────────────────────────

function verifyCaller(body) {
  if (body.idToken)      return verifyGoogleToken(body.idToken);
  if (body.sessionToken) return verifySession(body.sessionToken);
  return null;
}

function verifyGoogleToken(idToken) {
  const url = 'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken);
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  const data = JSON.parse(res.getContentText());
  if (data.aud !== GOOGLE_CLIENT_ID) return null;
  if (String(data.email_verified) !== 'true') return null;
  const email = String(data.email || '').toLowerCase();
  if (!email) return null;
  const domain = email.split('@')[1];
  if (!GOOGLE_AUTH_DOMAINS.includes(domain)) return null;
  if (!isEmailAuthorized(email)) return null;
  return {
    email,
    name: data.name || email,
    isAdmin: ADMIN_EMAILS.includes(email),
    authType: 'google'
  };
}

// Valida el sessionToken emitido por googleAuth. Solo valen las filas con
// auth_type=google: las sesiones antiguas de contraseña quedan rechazadas.
function verifySession(token) {
  if (!token) return null;
  const sheet = usersSheet();
  const data = sheet.getDataRange().getValues();
  const now = Date.now();
  for (let i = 1; i < data.length; i++) {
    if (data[i][3] === token && Number(data[i][4]) > now && data[i][5] === 'google') {
      const email = String(data[i][0]).toLowerCase();
      return {
        email,
        name: data[i][1],
        isAdmin: ADMIN_EMAILS.includes(email),
        authType: 'google'
      };
    }
  }
  return null;
}

function isEmailAuthorized(email) {
  const e = String(email || '').toLowerCase();
  if (!e) return false;
  if (ADMIN_EMAILS.includes(e)) return true;
  const domain = e.split('@')[1];
  if (AUTO_ALLOWED_DOMAINS.includes(domain)) return true;
  // Fallback: allowlist explícita (para excepciones de otros dominios)
  const sheet = getOrCreateSheet('allowlist', ['email']);
  const list = sheet.getDataRange().getValues().flat().map(x => String(x).toLowerCase());
  return list.includes(e);
}

function usersSheet() {
  return getOrCreateSheet('users',
    ['email','name','pass','session_token','session_expires','auth_type']);
}

// ─── Endpoints públicos ─────────────────────────────────

function googleAuth(body) {
  const idToken = body.idToken;
  if (!idToken) return { error: 'Falta idToken' };
  const url = 'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken);
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return { error: 'Token inválido' };
  const data = JSON.parse(res.getContentText());
  if (data.aud !== GOOGLE_CLIENT_ID) return { error: 'Token no autorizado para esta app' };
  if (String(data.email_verified) !== 'true') return { error: 'Email no verificado' };
  const email = String(data.email || '').toLowerCase();
  const name  = plainText(data.name) || email.split('@')[0]; // nunca el email: el nombre lo ven todos
  const domain = email.split('@')[1];
  if (!GOOGLE_AUTH_DOMAINS.includes(domain)) {
    return { error: 'Dominio ' + domain + ' no permitido para Google Sign-In' };
  }
  if (!isEmailAuthorized(email)) return { error: 'Email no autorizado por el administrador' };

  const token   = Utilities.getUuid();
  const expires = Date.now() + SESSION_TTL_MS;
  // Lock: con dos altas simultáneas, getLastRow() podría dar la fila del otro.
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (e) {
    return { error: 'Server busy, try again' };
  }
  try {
    // Upsert usuario (columna `pass` vacía, marca auth_type=google).
    const sheet = usersSheet();
    const all = sheet.getDataRange().getValues();
    let row = -1;
    for (let i = 1; i < all.length; i++) {
      if (String(all[i][0]).toLowerCase() === email) {
        sheet.getRange(i + 1, 2).setValue(name);
        row = i + 1;
        break;
      }
    }
    if (row < 0) {
      sheet.appendRow([email, name, '', '', '', 'google']);
      row = sheet.getLastRow();
    }

    // Emitir sessionToken propio: el idToken de Google caduca a la hora;
    // este token dura SESSION_TTL_MS y lo valida verifySession.
    sheet.getRange(row, 4).setValue(token);
    sheet.getRange(row, 5).setValue(expires);
    // Al final: así un token antiguo de contraseña nunca coincide con auth_type=google.
    sheet.getRange(row, 6).setValue('google');
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }

  return {
    ok: true,
    name,
    email,
    isAdmin: ADMIN_EMAILS.includes(email),
    authType: 'google',
    sessionToken: token
  };
}

function logout(body) {
  if (!body.sessionToken) return { ok: true };
  const sheet = usersSheet();
  const data  = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][3] === body.sessionToken) {
      sheet.getRange(i + 1, 4).setValue('');
      sheet.getRange(i + 1, 5).setValue('');
      break;
    }
  }
  return { ok: true };
}

// Defensive: cells may have been auto-converted by Sheets to Date objects.
// Fechas y horas se comparan como TEXTO en todo el código (solapes, orden,
// clave de cancelación), así que deben salir siempre con el mismo ancho:
// «2027-1-5» → «2027-01-05»; «9:00», « 09:00 », «09:00:00» → «09:00».
// Con «9:00» sin normalizar, '9:00' < '19:00' es falso y el solape no se ve.
// Lo que no encaja en el patrón se devuelve tal cual.
function fmtDateCell(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(String(v));
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : String(v);
}
function fmtTimeCell(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'HH:mm');
  const m = /^\s*(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*$/.exec(String(v));
  return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : String(v);
}
// Una celda que empieza por = + - @ la interpreta Sheets como fórmula
// (p. ej. «=users!D2» publicaría el token de sesión de otro usuario).
function plainText(v) {
  return String(v == null ? '' : v).replace(/^[\s=+@'-]+/, '').trim();
}

function getBookings(body, caller) {
  const sheet = getOrCreateSheet('bookings', ['room','date','start','end','email','note']);
  const data  = sheet.getDataRange().getValues().slice(1);
  const u = usersSheet().getDataRange().getValues().slice(1);
  const nameByEmail = {};
  u.forEach(r => { nameByEmail[String(r[0]).toLowerCase()] = r[1]; });
  const result = data
    .filter(r => !body.room || r[0] === body.room)
    .map(r => {
      const email = String(r[4] || '').toLowerCase();
      const own = caller.isAdmin || email === caller.email;
      return {
        room: r[0],
        date:  fmtDateCell(r[1]),
        start: fmtTimeCell(r[2]),
        end:   fmtTimeCell(r[3]),
        // Privacidad: el email solo se expone al dueño de la reserva o a un admin.
        email: own ? email : '',
        note:  r[5] == null ? '' : String(r[5]),
        userName: nameByEmail[email] || email.split('@')[0]
      };
    });
  return { bookings: result };
}

// ─── Endpoints protegidos (caller ya verificado) ────────

// ─── Seminarios y bloqueos (SEMINARS y BLOCKS de config.js) ─

// Extrae los objetos planos de `const NAME = [ {clave: "valor", …}, … ];`.
// Se lee como texto, sin eval: nada de lo descargado se ejecuta aquí.
function parseConfigList(js, name) {
  // Quita comentarios (también a mitad de línea) sin tocar los «//» de dentro de una cadena.
  const src = js.replace(/("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|\/\*[\s\S]*?\*\/|\/\/.*$/gm, (all, str) => str || '');
  const at = new RegExp('^\\s*const\\s+' + name + '\\s*=\\s*\\[', 'm').exec(src);
  if (!at) throw new Error('config.js sin ' + name);
  const body = src.slice(at.index + at[0].length);
  // Recorre objetos completos (las cadenas pueden llevar llaves o corchetes) hasta el `]`.
  const token = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[{}\]]/g;
  const out = [];
  let m, open = -1;
  while ((m = token.exec(body))) {
    if (m[0] === '{') open = m.index;
    else if (m[0] === '}') {
      const o = {}, field = /(\w+)["']?\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;
      const text = body.slice(open + 1, m.index);
      let f;
      while ((f = field.exec(text))) o[f[1]] = f[2].slice(1, -1);
      out.push(o);
    } else if (m[0] === ']') return out;
  }
  throw new Error('config.js: ' + name + ' sin cerrar');
}

// Franja normalizada, o null si le falta algún dato (se ignora y queda en el registro).
function fixedSlot(kind, room, from, to, start, end) {
  const s = { kind: kind, room: room, from: fmtDateCell(from), to: fmtDateCell(to), start: fmtTimeCell(start), end: fmtTimeCell(end) };
  const ok = s.room && [s.from, s.to].every(d => /^\d{4}-\d{2}-\d{2}$/.test(d)) && [s.start, s.end].every(t => /^\d{2}:\d{2}$/.test(t));
  if (!ok) console.error('config.js, franja incompleta: ' + JSON.stringify(s));
  return ok ? s : null;
}

// Franjas no reservables. Si GitHub no responde vale la última copia (6 h) y,
// sin ella, se sigue sin seminarios: mejor eso que impedir toda reserva.
function fixedSlots() {
  let cache = null;
  try {
    cache = CacheService.getScriptCache();
    const hit = cache.get('fixed');
    if (hit) return JSON.parse(hit);
    const res = UrlFetchApp.fetch(FRONTEND_CONFIG_URL, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('config.js HTTP ' + res.getResponseCode());
    const js = res.getContentText();
    const slots = parseConfigList(js, 'SEMINARS')
      .map(s => fixedSlot('seminar', s.room, s.date, s.date, s.start, s.end))
      .concat(parseConfigList(js, 'BLOCKS')
        .map(b => fixedSlot('block', b.room, b.dateStart, b.dateEnd, b.start || '00:00', b.end || '24:00')))
      .filter(Boolean);
    const json = JSON.stringify(slots);
    try {
      cache.put('fixed', json, 300);
      cache.put('fixed_last', json, 21600);
    } catch (e) { console.error('fixedSlots, caché: ' + e); }
    return slots;
  } catch (err) {
    console.error('fixedSlots: ' + err);
    try {
      const last = cache && cache.get('fixed_last');
      if (last) {
        cache.put('fixed', last, 60); // no reintentar la descarga en cada reserva
        return JSON.parse(last);
      }
    } catch (e) {}
    return [];
  }
}

const PAST_MSG = 'Cannot book in the past';

function addBooking(body, caller) {
  const email = caller.email;
  const { room, date, start, end } = body;
  const note = plainText(body.note);
  if (!room || !date || !start || !end) return { error: 'Missing fields' };
  if (!note) return { error: 'Subject is required' };
  // Formato estricto: el frontend inserta estos campos en el HTML de todos.
  if (![room, date, start, end].every(v => typeof v === 'string') ||
      !/^[A-Za-z][A-Za-z0-9_-]{0,19}$/.test(room) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(start) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(end) ||
      start >= end) return { error: 'Invalid room, date or time' };
  // Fecha real (2026-02-31 pasa la regex) y no anterior a hoy: el frontend ya
  // impide reservar en el pasado, aquí se impone también a peticiones directas.
  const ymd = date.split('-').map(Number);
  const real = new Date(Date.UTC(ymd[0], ymd[1] - 1, ymd[2]));
  if (real.getUTCMonth() !== ymd[1] - 1 || real.getUTCDate() !== ymd[2]) {
    return { error: 'Invalid room, date or time' };
  }
  if (date < Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd')) {
    return { error: PAST_MSG };
  }
  const fixed = fixedSlots().find(s => s.room === room && s.from <= date && date <= s.to &&
    s.start < end && s.end > start);
  // Lock: el check de conflicto + appendRow no son atómicos; sin lock,
  // dos peticiones simultáneas pueden crear una doble reserva.
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (e) {
    return { error: 'Server busy, try again' };
  }
  try {
    const sheet = getOrCreateSheet('bookings', ['room','date','start','end','email','note']);
    // Force date/time/note columns to TEXT to avoid auto-conversion to Date.
    sheet.getRange('B:F').setNumberFormat('@');
    const data = sheet.getDataRange().getValues().slice(1);
    // Reintento de una reserva que ya se grabó (la respuesta se perdió por la
    // red): se confirma en vez de devolver un solape consigo misma.
    if (data.some(r =>
      r[0] === room &&
      fmtDateCell(r[1]) === date &&
      fmtTimeCell(r[2]) === start &&
      fmtTimeCell(r[3]) === end &&
      String(r[4]).toLowerCase() === email &&
      String(r[5]).trim() === note
    )) return { ok: true, existing: true };
    if (fixed) {
      return { error: 'Conflicts with a ' + fixed.kind + ' (' + fixed.start + '–' + fixed.end + '). Reload the page to see it.' };
    }
    const conflict = data.find(r =>
      r[0] === room &&
      fmtDateCell(r[1]) === date &&
      fmtTimeCell(r[2]) < end &&
      fmtTimeCell(r[3]) > start
    );
    if (conflict) {
      return { error: 'Conflicts with another booking (' + fmtTimeCell(conflict[2]) + '–' + fmtTimeCell(conflict[3]) + ')' };
    }
    sheet.appendRow([room, date, start, end, email, note]);
    SpreadsheetApp.flush(); // escrito antes de soltar el lock
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function deleteBooking(body, caller) {
  const { room, email } = body;
  // La clave llega tal como la tenía el cliente; una página abierta antes de
  // normalizar aún envía «9:00». Se normalizan los dos lados.
  const date = fmtDateCell(body.date), start = fmtTimeCell(body.start), end = fmtTimeCell(body.end);
  if (!caller.isAdmin && caller.email !== String(email).toLowerCase()) return { error: 'Forbidden' };
  const sheet = getOrCreateSheet('bookings', ['room','date','start','end','email','note']);
  const data  = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === room &&
        fmtDateCell(data[i][1]) === date &&
        fmtTimeCell(data[i][2]) === start &&
        fmtTimeCell(data[i][3]) === end &&
        String(data[i][4]).toLowerCase() === String(email).toLowerCase()) {
      sheet.deleteRow(i + 1);
      return { ok: true };
    }
  }
  return { error: 'Booking not found' };
}

function getUsers(caller) {
  if (!caller.isAdmin) return { error: 'Sin permiso' };
  const sheet = usersSheet();
  const data  = sheet.getDataRange().getValues().slice(1);
  return { users: data.map(r => ({
    email: r[0],
    name: r[1],
    authType: r[5] || 'password'
  })) };
}

function deleteUser(body, caller) {
  if (!caller.isAdmin) return { error: 'Sin permiso' };
  const email = String(body.email || '').toLowerCase();
  const sheet = usersSheet();
  const data  = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]).toLowerCase() === email) {
      sheet.deleteRow(i + 1);
      // borrar también sus reservas
      const bs = getOrCreateSheet('bookings', ['room','date','start','end','email','note']);
      const bd = bs.getDataRange().getValues();
      for (let j = bd.length - 1; j >= 1; j--) {
        if (String(bd[j][4]).toLowerCase() === email) bs.deleteRow(j + 1);
      }
      return { ok: true };
    }
  }
  return { error: 'Usuario no encontrado' };
}

function getAllowlist(caller) {
  if (!caller.isAdmin) return { error: 'Sin permiso' };
  const sheet = getOrCreateSheet('allowlist', ['email']);
  return { allowlist: sheet.getDataRange().getValues().flat()
    .filter(e => e && String(e).toLowerCase() !== 'email') };
}

function addAllowlist(body, caller) {
  if (!caller.isAdmin) return { error: 'Sin permiso' };
  const email = String(body.email || '').toLowerCase();
  const sheet = getOrCreateSheet('allowlist', ['email']);
  if (!/^[a-z0-9][\w.+-]*@[\w-]+(\.[\w-]+)+$/.test(email)) return { error: 'Email no válido' };
  const existing = sheet.getDataRange().getValues().flat().map(e => String(e).toLowerCase());
  if (existing.includes(email)) return { error: 'Ya existe' };
  sheet.appendRow([email]);
  return { ok: true };
}

function removeAllowlist(body, caller) {
  if (!caller.isAdmin) return { error: 'Sin permiso' };
  const email = String(body.email || '').toLowerCase();
  const sheet = getOrCreateSheet('allowlist', ['email']);
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]).toLowerCase() === email) {
      sheet.deleteRow(i + 1);
      return { ok: true };
    }
  }
  return { error: 'No encontrado' };
}

// ─── Setup y migración ──────────────────────────────────

function setup() {
  usersSheet();
  getOrCreateSheet('bookings', ['room','date','start','end','email','note']);
  const al = getOrCreateSheet('allowlist', ['email']);
  if (al.getLastRow() < 2) al.appendRow(['pedro.albarran@gmail.com']);
}

// Run ONCE from the Apps Script editor: fix existing bookings stored as Date
// (auto-converted by Sheets) back to text strings, and force columns as text.
function migrateBookings() {
  const sheet = getOrCreateSheet('bookings', ['room','date','start','end','email','note']);
  sheet.getRange('B:D').setNumberFormat('@');
  const range = sheet.getDataRange();
  const vals = range.getValues();
  for (let i = 1; i < vals.length; i++) {
    vals[i][1] = fmtDateCell(vals[i][1]);
    vals[i][2] = fmtTimeCell(vals[i][2]);
    vals[i][3] = fmtTimeCell(vals[i][3]);
  }
  range.setValues(vals);
}

// Ejecutar UNA VEZ desde el editor de Apps Script para migrar
// la pestaña `users` existente (3 columnas) al nuevo schema (6 columnas).
function migrateUsers() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sheet = ss.getSheetByName('users');
  if (!sheet) { setup(); return; }
  const headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0];
  const required = ['email','name','pass','session_token','session_expires','auth_type'];
  let nextCol = sheet.getLastColumn() + 1;
  required.forEach((h, i) => {
    if (!headers.includes(h)) {
      sheet.getRange(1, nextCol).setValue(h);
      nextCol++;
    }
  });
  // marcar las filas existentes como auth_type=password
  const lastRow = sheet.getLastRow();
  const last = sheet.getLastColumn();
  if (lastRow > 1) {
    const col = last; // auth_type columna recién creada (o ya existente)
    const range = sheet.getRange(2, col, lastRow - 1, 1);
    const vals = range.getValues();
    vals.forEach((r, i) => { if (!r[0]) vals[i][0] = 'password'; });
    range.setValues(vals);
  }
}

// Ejecutar DESPUÉS de publicar este backend: el `login` antiguo aceptaría la
// contraseña vacía. UNA VEZ, a mano, desde el editor (no hay acción web
// que la invoque: handleRequest no la enruta). Vacía la columna `pass` de
// todas las filas de `users`. No borra filas ni toca session_token,
// session_expires ni auth_type, así que las sesiones de Google siguen vivas.
function clearLegacyPasswords() {
  const sheet = usersSheet();
  const n = sheet.getLastRow() - 1;
  if (n < 1) { Logger.log('users sin filas de datos'); return 0; }
  if (String(sheet.getRange(1, 3).getValue()) !== 'pass') {
    throw new Error('La columna 3 de users no es `pass`; no se toca nada');
  }
  const range = sheet.getRange(2, 3, n, 1);
  const filled = range.getValues().filter(r => r[0] !== '').length;
  range.clearContent();
  Logger.log('Contraseñas vaciadas: ' + filled + ' de ' + n + ' filas');
  return filled;
}
