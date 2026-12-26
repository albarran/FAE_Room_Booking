const {makeBackend,makeFrontend}=require('./sim');
(async()=>{const be=makeBackend('FAE_Room_Booking');const fe=makeFrontend('FAE_Room_Booking',be);await fe.login('a@gmail.com','Ana','tok-a');
fe.ev(`S.bookings=[{room:'r1',date:todayStr(),start:'09:00',end:'19:00',email:'b@x.com',note:'v'},{room:'r1',date:todayStr(),start:'19:00',end:'19:30',email:'b@x.com',note:'w'}];S.room='r1';S.roomDay=todayStr();S.roomView='day';renderRoomCal()`);
const d=fe.el('room-cal-body').innerHTML;fe.ev(`S.roomWeekStart=weekStart(new Date());S.roomView='week';renderRoomCal()`);const w=fe.el('room-cal-body').innerHTML;
const n=(s,r)=>(s.match(r)||[]).length;const ok=n(d,/until 19:00/g)===9&&n(w,/↳ 19:00/g)===9&&n(d,/start:'19:30'/g)===1&&n(d,/flex:1 1 auto/g)===10&&!/undefined/.test(d+w);
console.log(ok?'vistas OK':'vistas FALLO',n(d,/until 19:00/g),n(w,/↳ 19:00/g),n(d,/start:'19:30'/g),n(d,/flex:1 1 auto/g));process.exit(ok?0:1)})();
