// The canteen: entry point. The rules and tables are in core.js; each area's routes are in its own file below,
// registered in this order when the app starts (the order routes are added is the order Express tries them).
export * from './core.ts';
import { setCtx } from './ctx.ts';
import * as receipts from './receipts.ts';
import * as kit from './kit.ts';
import * as student from './student.ts';
import * as setup from './setup.ts';
import * as menu from './menu.ts';
import * as menuUpload from './menu-upload.ts';
import * as day from './day.ts';
import * as orders from './orders.ts';
import * as counter from './counter.ts';
import * as printers from './printers.ts';
import * as kitchen from './kitchen.ts';
import * as inventory from './inventory.ts';
import * as inventoryCategories from './inventory-categories.ts';
import * as inventorySheets from './inventory-sheets.ts';
import * as inventoryUpload from './inventory-upload.ts';
import * as reports from './reports.ts';
import * as tables from './tables.ts';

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
}
