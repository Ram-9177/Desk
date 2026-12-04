// Canteen screens. Student side (#/d/<campus>/canteen…): browse the menu without logging in, verify email once per device,
// order, get a token, watch the status refresh by itself, collect at the counter. Desk side (#/c/canteen): canteen managers
// open the canteen for the day, run the order board, build the menu and see reports; the super admin sets it up.
// app.js hands in its helpers (initCanteen) so these screens look and behave like the rest of ONE Desk.
//   canteen/core.js        shared helpers and the helpers app.js hands in
//   canteen/print.js       bills and KOTs, and the print station button
//   canteen/student.js     the student side: menu, order, token, my orders
//   canteen/staff.js       the desk: tabs for each role (orders, counter, kitchen, menu, reports, printers, set up, stock)
//   canteen/time-menus.js  time menus (Morning, Night …)
export { initCanteen, hoursText } from './canteen/core.js';
export { billHtml, kotHtml, printHtml, station, emojiFor } from './canteen/print.js';
export { canteenCard, studentCanteen, utrOf } from './canteen/student.js';
export { canteenPage } from './canteen/staff.js';
