const { makeBackend, makeFrontend } = require('./sim');
const SUF = process.argv[2] === 'orig' ? '-orig' : '';
let fails = 0, total = 0;
const check = (tag, name, cond, detail) => {
  total++; if (!cond) fails++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} [${tag}] ${name}${cond ? '' : '  → ' + JSON.stringify(detail)}`);
};
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const plus = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const FUT = plus(30), PAST = plus(-3);
const A = { email: 'a@gmail.com', name: 'Ana', tok: 'tok-a' }, B = { email: 'b@gmail.com', name: 'Blas', tok: 'tok-b' };
const rowsOf = (be, f) => be.sheets.bookings.slice(1).filter(f || (() => true));

const APPS = [
  { dir: 'FAE_Room_Booking', room: 'r1', cap: 0 },
  { dir: 'FAE_Despachos_Compartidos', room: 'd1', cap: 8 },
];

async function runApp(app) {
  const dir = app.dir + SUF, R = app.room, desp = app.cap > 0;
  console.log(`\n=== ${dir} ===`);
  const add = (be, u, start, end, extra = {}) => be.call(Object.assign({ action: 'addBooking', sessionToken: u.tok, room: R, date: FUT, start, end, note: 'x' }, extra));
  let be, fe, r, msg;

  // ── Backend: horas de un dígito ─────────────────────────────────────────
  be = makeBackend(dir);
  be.sheets.bookings.push([R, FUT, '9:00', '19:00', B.email, 'visita']);
  // Booking: otro usuario pisa la sala. Despachos: el mismo usuario se solapa consigo mismo.
  r = add(be, desp ? B : A, '14:30', '16:30');
  check('fix', 'fila «9:00»-«19:00»: una reserva 14:30-16:30 dentro de ella se rechaza', !!r.error, r);
  r = be.call({ action: 'getBookings', sessionToken: B.tok }).bookings[0];
  check('fix', 'getBookings devuelve «09:00» para una celda «9:00»', r.start === '09:00' && r.end === '19:00', r);

  if (desp) {
    be = makeBackend(dir);
    for (let i = 0; i < app.cap; i++) be.sheets.bookings.push([R, FUT, '9:00', '13:00', `u${i}@gmail.com`, 'x']);
    r = add(be, A, '10:00', '11:00');
    check('fix', `aforo: ${app.cap} filas «9:00»-«13:00» llenan el despacho`, /No quedan/.test(r.error || ''), r);
    r = add(be, A, '13:00', '14:00');
    check('inv', 'aforo: despacho lleno hasta las 13:00, reserva 13:00-14:00 válida', r.ok === true, r);
  }

  // ── Backend: reservas contiguas, en todos los formatos de celda ─────────
  for (const [label, s, e, ns, ne, tag] of [
    ['«10:00»-«13:00»', '10:00', '13:00', '13:00', '14:00', 'inv'],
    ['con segundos «10:00:00»-«13:00:00»', '10:00:00', '13:00:00', '13:00', '14:00', 'fix'],
    ['con espacio final «13:00 »', '10:00', '13:00 ', '13:00', '14:00', 'fix'],
    ['un dígito «8:00»-«9:00», nueva 09:00-10:00', '8:00', '9:00', '09:00', '10:00', 'inv'],
    ['mezcla «08:00»-«9:00», nueva 13:00-14:00', '08:00', '9:00', '13:00', '14:00', 'fix'],
  ]) {
    for (const u of [A, B]) {
      be = makeBackend(dir);
      be.sheets.bookings.push([R, FUT, s, e, A.email, 'x']);
      r = add(be, u, ns, ne);
      check(tag, `contigua tras ${label} (${u === A ? 'propia' : 'ajena'})`, r.ok === true, r);
    }
  }
  be = makeBackend(dir);
  r = add(be, A, '10:00', '13:00'); const r2 = add(be, A, '13:00', '14:00'), r3 = add(be, A, '09:00', '10:00'), r4 = add(be, B, '14:00', '15:00');
  check('inv', 'cadena 09-10, 10-13, 13-14, 14-15 creada por API', [r, r2, r3, r4].every(x => x.ok === true), [r, r2, r3, r4]);
  r = add(be, desp ? A : B, '12:59', '13:01');
  check('inv', 'un minuto de solape real (12:59-13:01) sí se rechaza', !!r.error, r);

  // ── Backend: cancelación ───────────────────────────────────────────────
  for (const [label, s, e, tag] of [['página antigua, envía «9:00»', '9:00', '19:00', 'inv'], ['página recargada, envía «09:00»', '09:00', '19:00', 'fix'], ['con segundos', '09:00:00', '19:00:00', 'fix']]) {
    be = makeBackend(dir);
    be.sheets.bookings.push([R, FUT, '9:00', '19:00', A.email, 'x']);
    r = be.call({ action: 'deleteBooking', sessionToken: A.tok, room: R, date: FUT, start: s, end: e, email: A.email });
    check(tag, `cancelar fila «9:00»: ${label}`, r.ok === true && rowsOf(be).length === 0, r);
  }
  be = makeBackend(dir);
  be.sheets.bookings.push([R, FUT, '10:00', '11:00', A.email, 'x']);
  r = be.call({ action: 'deleteBooking', sessionToken: B.tok, room: R, date: FUT, start: '10:00', end: '11:00', email: A.email });
  check('inv', 'cancelar reserva ajena: Forbidden', r.error === 'Forbidden' && rowsOf(be).length === 1, r);
  r = be.call({ action: 'deleteBooking', sessionToken: 'tok-adm', room: R, date: FUT, start: '10:00', end: '11:00', email: A.email });
  check('inv', 'admin cancela reserva ajena', r.ok === true && rowsOf(be).length === 0, r);
  check('fix', 'el borrado de fila se hace con el lock tomado', be.lock.log.length === 1 && be.lock.log[0].held === true, be.lock.log);
  check('inv', 'el lock queda liberado', be.lock.held === false);

  // ── Backend: validación de entrada ─────────────────────────────────────
  be = makeBackend(dir);
  const y = new Date().getFullYear() + 1;
  r = add(be, A, '10:00', '11:00', { date: `${y}-02-31` });
  check('fix', `fecha inexistente ${y}-02-31 rechazada`, !!r.error && rowsOf(be).length === 0, r);
  r = add(be, A, '10:00', '11:00', { date: PAST });
  check('fix', 'fecha pasada rechazada por el backend', !!r.error && rowsOf(be).length === 0, r);
  r = add(be, A, '10:00', '11:00', { date: plus(0) });
  check('inv', 'fecha de hoy aceptada', r.ok === true, r);
  for (const bad of [{ start: '9:00' }, { end: '13:00:00' }, { start: '12:00', end: '11:00' }, { start: '11:00', end: '11:00' }, { end: '24:00' }]) {
    r = add(be, A, '10:00', '11:00', Object.assign({ date: plus(40) }, bad));
    check('inv', `entrada rechazada: ${JSON.stringify(bad)}`, r.error === 'Invalid room, date or time', r);
  }
  if (desp) for (const room of ['zz', 'constructor']) {
    r = add(be, A, '10:00', '11:00', { room });
    check('fix', `despacho inexistente «${room}» rechazado`, !!r.error, r);
  }

  // ── Backend: notas ─────────────────────────────────────────────────────
  be = makeBackend(dir);
  r = add(be, A, '10:00', '11:00', { note: '=users!D2' });
  const leaked = be.call({ action: 'getBookings', sessionToken: B.tok }).bookings.map(b => b.note);
  check('fix', 'nota «=users!D2» no publica el token de sesión del admin', !leaked.includes('tok-adm'), { r, leaked });
  r = add(be, A, '11:00', '12:00', { note: '2024' });
  const notes = be.call({ action: 'getBookings', sessionToken: B.tok }).bookings.map(b => b.note);
  check('fix', 'nota numérica «2024» vuelve como texto', notes.every(n => typeof n === 'string'), notes);
  r = add(be, A, '12:00', '13:00', { note: '   ' });
  check('inv', 'nota en blanco: Subject is required', r.error === 'Subject is required', r);

  // ── Backend: reintento tras respuesta perdida ──────────────────────────
  be = makeBackend(dir);
  add(be, A, '10:00', '13:00'); add(be, A, '13:00', '14:00');
  r = add(be, A, '13:00', '14:00');
  check('fix', 'reenviar la misma reserva confirma sin duplicar', r.ok === true && rowsOf(be).length === 2, { r, n: rowsOf(be).length });

  // ── Frontend real + backend: contiguas desde cada vista y botón ─────────
  const [Y, M] = FUT.split('-').map(Number);
  function pick(html, call) { if (!html.includes(`onclick="${call}"`)) throw new Error('celda no encontrada: ' + call); return call; }
  const entries = {
    'botón «+ New booking» (overview)': f => 'openBookingModal({})',
    'botón de la pantalla de sala': f => `S.room='${R}'; openBookingModal({room:S.room})`,
    'overview mes, celda del día': f => { f.ev(`S.ovYear=${Y};S.ovMonth=${M - 1};renderOvMonth()`); return pick(f.el('ov-mgrid').innerHTML, `openBookingModal({room:'${R}',date:'${FUT}'})`); },
    'overview semana, celda 13:00': f => { f.ev(`S.ovWeekStart=weekStart(new Date('${FUT}T00:00:00'));renderOvWeek()`); return pick(f.el('ov-week-grid').innerHTML, `openBookingModal({date:'${FUT}',start:'13:00'})`); },
    'sala mes, celda del día': f => { f.ev(`S.room='${R}';S.roomView='month';S.roomYear=${Y};S.roomMonth=${M - 1};renderRoomCal()`); return pick(f.el('room-cal-body').innerHTML, `openBookingModal({room:'${R}',date:'${FUT}'})`); },
    'sala semana, celda 13:00': f => { f.ev(`S.room='${R}';S.roomView='week';S.roomWeekStart=weekStart(new Date('${FUT}T00:00:00'));renderRoomCal()`); return pick(f.el('room-cal-body').innerHTML, `openBookingModal({room:'${R}',date:'${FUT}',start:'13:00'})`); },
    'sala día, celda 13:00': f => { f.ev(`S.room='${R}';S.roomView='day';S.roomDay='${FUT}';renderRoomCal()`); return pick(f.el('room-cal-body').innerHTML, `openBookingModal({room:'${R}',date:'${FUT}',start:'13:00'})`); },
  };
  for (const prev of ['propia', 'ajena', 'propia recién creada en memoria', 'ajena «10:00:00»-«13:00:00» en la hoja']) {
    for (const [name, open] of Object.entries(entries)) {
      be = makeBackend(dir);
      if (prev === 'propia') be.sheets.bookings.push([R, FUT, '10:00', '13:00', A.email, 'x']);
      if (prev === 'ajena') be.sheets.bookings.push([R, FUT, '10:00', '13:00', B.email, 'x']);
      if (prev.startsWith('ajena «')) be.sheets.bookings.push([R, FUT, '10:00:00', '13:00:00', B.email, 'x']);
      fe = makeFrontend(dir, be); await fe.login(A.email, A.name, A.tok);
      let ok = true, det = '';
      try {
        if (prev.includes('memoria')) { fe.ev('openBookingModal({})'); det = await fe.save({ room: R, date: FUT, start: '10:00', end: '13:00', note: 'x' }); ok = det === ''; }
        fe.ev(open(fe));
        const opened = { start: fe.el('modal-start').value, end: fe.el('modal-end').value };
        msg = await fe.save({ room: R, date: FUT, start: '13:00', end: '14:00', note: 'seguida' });
        ok = ok && msg === '' && rowsOf(be, x => x[2] === '13:00' && x[3] === '14:00').length === 1;
        if (name.includes('13:00')) ok = ok && opened.start === '13:00' && opened.end === '14:00';
        det = { msg, opened };
      } catch (e) { ok = false; det = String(e); }
      check(prev.includes('«') ? 'fix' : 'inv', `frontend: 13:00-14:00 tras 10:00-13:00 ${prev}, desde ${name}`, ok, det);
    }
  }
  // contigua por delante y franja de SEMINARS que termina a las 13:00
  be = makeBackend(dir); be.sheets.bookings.push([R, FUT, '10:00', '13:00', A.email, 'x']);
  fe = makeFrontend(dir, be); await fe.login(A.email, A.name, A.tok);
  fe.ev('openBookingModal({})'); msg = await fe.save({ room: R, date: FUT, start: '09:00', end: '10:00', note: 'antes' });
  check('inv', 'frontend: 09:00-10:00 antes de 10:00-13:00', msg === '', msg);
  fe.ev(`SEMINARS.push({room:'${R}',date:'${plus(31)}',start:'10:00',end:'13:00',note:'Seminario'})`);
  fe.ev('openBookingModal({})'); msg = await fe.save({ room: R, date: plus(31), start: '13:00', end: '14:00', note: 'tras seminario' });
  check('inv', 'frontend: 13:00-14:00 tras una franja de SEMINARS 10:00-13:00', msg === '', msg);
  fe.ev('openBookingModal({})'); msg = await fe.save({ room: R, date: FUT, start: '12:30', end: '13:30', note: 'solape' });
  check('inv', 'frontend: 12:30-13:30 sobre 10:00-13:00 propia sí se rechaza', msg !== '', msg);
  // el botón queda deshabilitado de forma síncrona: no hay doble envío por doble clic
  fe.ev('openBookingModal({})');
  fe.el('modal-room').value = R; fe.el('modal-date').value = plus(32); fe.el('modal-start').value = '10:00'; fe.el('modal-end').value = '11:00'; fe.el('modal-note').value = 'dc';
  const p = fe.ev('saveBookingFromModal()');
  check('inv', 'frontend: botón deshabilitado mientras se envía (sin doble clic)', fe.el('modal-save-btn').disabled === true);
  await p;

  // ── Frontend + backend: fila «9:00» ya en la hoja ───────────────────────
  be = makeBackend(dir);
  be.sheets.bookings.push([R, FUT, '14:00', '15:00', B.email, 'tarde'], [R, FUT, '9:00', '19:00', desp ? A.email : B.email, 'visita']);
  fe = makeFrontend(dir, be); await fe.login(A.email, A.name, A.tok);
  fe.ev('openBookingModal({})'); msg = await fe.save({ room: R, date: FUT, start: '15:30', end: '16:30', note: 'pisa' });
  check('fix', 'frontend: 15:30-16:30 dentro de una fila «9:00»-«19:00» se rechaza', msg !== '' && rowsOf(be).length === 2, { msg, n: rowsOf(be).length });
  fe.ev(`S.room='${R}';S.roomView='list';renderRoomCal()`);
  const list = fe.el('room-cal-body').innerHTML, i9 = list.search(/0?9:00–19:00/), i14 = list.indexOf('14:00–15:00');
  check('fix', 'frontend: la lista ordena 9:00 antes que 14:00', i9 >= 0 && i9 < i14, { i9, i14 });
  // cancelar desde el detalle la fila «9:00» (página recién cargada)
  const owner = desp ? A : B, fo = makeFrontend(dir, be); await fo.login(owner.email, owner.name, owner.tok);
  fo.ev(`openDetailModal(allBookings('${R}').find(b=>b.note==='visita'))`);
  const pd = fo.ev('deleteBookingFromModal()'); fo.ev('confirmResolve(true)'); await pd;
  check('inv', 'frontend: cancelar la fila «9:00» desde el detalle', fo.alerts.length === 0 && rowsOf(be, x => x[5] === 'visita').length === 0, fo.alerts);

  // ── Frontend + backend: nota numérica y vistas de mes ───────────────────
  be = makeBackend(dir); fe = makeFrontend(dir, be); await fe.login(A.email, A.name, A.tok);
  fe.ev('openBookingModal({})'); await fe.save({ room: R, date: FUT, start: '10:00', end: '11:00', note: '2024' });
  const fb = makeFrontend(dir, be); await fb.login(B.email, B.name, B.tok);
  let crash = '';
  try { fb.ev(`S.ovYear=${Y};S.ovMonth=${M - 1};renderOvMonth();S.room='${R}';S.roomView='month';S.roomYear=${Y};S.roomMonth=${M - 1};renderRoomCal()`); } catch (e) { crash = String(e); }
  check('fix', 'frontend: una nota «2024» no rompe las vistas de mes de los demás', crash === '', crash);

  // ── Frontend + backend: respuesta perdida y reintento ───────────────────
  be = makeBackend(dir); be.sheets.bookings.push([R, FUT, '10:00', '13:00', A.email, 'x']);
  fe = makeFrontend(dir, be); await fe.login(A.email, A.name, A.tok);
  fe.ev('openBookingModal({})'); fe.net.loseNextResponse = true;
  const m1 = await fe.save({ room: R, date: FUT, start: '13:00', end: '14:00', note: 'r' });
  const m2 = await fe.save();
  check('inv', 'respuesta perdida: el primer intento avisa de fallo de conexión y la fila queda grabada', /connection|conexi/i.test(m1) && rowsOf(be).length === 2, m1);
  check('fix', 'respuesta perdida: el reintento no da un falso solape', m2 === '' && rowsOf(be).length === 2, m2);

  // ── Datos viejos en memoria: otra pestaña canceló la reserva ────────────
  be = makeBackend(dir); be.sheets.bookings.push([R, FUT, '13:00', '14:00', A.email, 'vieja']);
  fe = makeFrontend(dir, be); await fe.login(A.email, A.name, A.tok);
  be.sheets.bookings.pop(); be.sheets.bookings.push([R, FUT, '10:00', '13:00', A.email, 'x']);
  fe.ev('openBookingModal({})'); msg = await fe.save({ room: R, date: FUT, start: '13:00', end: '14:00', note: 'nueva' });
  check('fix', 'pestaña con datos viejos: 13:00-14:00 ya cancelada se puede reservar', msg === '' && rowsOf(be).length === 2, msg);
  fe.ev('openBookingModal({})'); msg = await fe.save({ room: R, date: FUT, start: '12:00', end: '12:30', note: 'pisa' });
  check('fix', 'el aviso de solape dice con qué reserva choca', /10:00/.test(msg) && /13:00/.test(msg) && fe.el('modal-save-btn').disabled === false, msg);
  fe.net.loseNextResponse = true; await fe.ev('loadBookings()');
  check('fix', 'un fallo de red al recargar no vacía el calendario', fe.ev('S.bookings.length') === 2, fe.ev('S.bookings.length'));

  // ── Hallazgos de la segunda opinión ─────────────────────────────────────
  be = makeBackend(dir);
  r = add(be, A, '10:00', '11:00', { note: "'=users!D2" });
  check('fix', 'nota con apóstrofo y fórmula queda como texto', rowsOf(be)[0] && /^users/.test(rowsOf(be)[0][5]), rowsOf(be)[0]);
  r = add(be, A, '10:00', '11:00', { note: 'otro asunto' });
  check('inv', 'misma franja con otro asunto no se confirma en falso', !!r.error, r);
  r = add(be, A, '15:00', '16:00', { room: '-D2' });
  check('fix', 'sala «-D2» rechazada', !!r.error, r);
}

(async () => {
  for (const app of APPS) await runApp(app);
  console.log(`\n${total - fails}/${total} pasan, ${fails} fallan (${SUF ? 'ORIGINAL' : 'CORREGIDO'})`);
  process.exit(fails ? 1 : 0);
})();
