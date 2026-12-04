// The mail desk: entry point. The rules and tables are in core.js; each area's routes are in its own file below,
// registered in this order when the app starts (the order routes are added is the order Express tries them).
export * from './core.js';
import { setCtx } from './ctx.js';
import * as setup from './setup.js';
import * as send from './send.js';
import * as jobs from './jobs.js';
import * as inbound from './inbound.js';
import * as threads from './threads.js';
import * as aiBudget from './ai-budget.js';
import * as threadActions from './thread-actions.js';
import * as confirm from './confirm.js';
import * as settings from './settings.js';
import * as aiProviders from './ai-providers.js';
import * as hr from './hr.js';
import * as attachments from './attachments.js';
import * as backup from './backup.js';
import * as apps from './apps.js';
import * as onedrive from './onedrive.js';
import * as start from './start.js';
import { aiRun } from './ai-spend.js';
import { setAiAsk } from '../../lib/ai-hook.js';

export async function mail(d) {
  setCtx(d);
  await setup.register();
  await send.register();
  await jobs.register();
  await inbound.register();
  await threads.register();
  await aiBudget.register();
  await threadActions.register();
  await confirm.register();
  await settings.register();
  await aiProviders.register();
  await hr.register();
  await attachments.register();
  await backup.register();
  await apps.register();
  await onedrive.register();
  await start.register();
  // the AI providers set up here also serve the other desks (the canteen's AI sales summary); spend counts in the same budget
  setAiAsk((purpose, system, user, maxTokens, parse) => aiRun(null, purpose, system, user, maxTokens, parse));
}
