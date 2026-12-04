// The canteen: entry point. The rules and tables are in core.js; each area's routes are in its own file below,
// registered in this order when the app starts (the order routes are added is the order Express tries them).
export * from './core.js';
import { setCtx } from './ctx.js';
import * as receipts from './receipts.js';
import * as kit from './kit.js';
import * as student from './student.js';
import * as setup from './setup.js';
import * as menu from './menu.js';
import * as menuUpload from './menu-upload.js';
import * as day from './day.js';
import * as orders from './orders.js';
import * as counter from './counter.js';
import * as printers from './printers.js';
import * as kitchen from './kitchen.js';
import * as inventory from './inventory.js';
import * as inventoryCategories from './inventory-categories.js';
import * as inventorySheets from './inventory-sheets.js';
import * as inventoryUpload from './inventory-upload.js';
import * as reports from './reports.js';
import * as tables from './tables.js';
import * as today from './today.js';

export function canteen(d) {
  setCtx(d);
  receipts.register();
  kit.register();
  student.register();
  setup.register();
  menu.register();
  menuUpload.register();
  day.register();
  orders.register();
  counter.register();
  printers.register();
  kitchen.register();
  inventory.register();
  inventoryCategories.register();
  inventorySheets.register();
  inventoryUpload.register();
  reports.register();
  tables.register();
  today.register();
}
