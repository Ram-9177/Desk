// The mail desk: entry point. The rules and tables are in core.js; each area's routes are in its own file below,
// registered in this order when the app starts (the order routes are added is the order Express tries them).
export * from './core.ts';
import { setCtx } from './ctx.ts';
import * as setup from './setup.ts';
import * as send from './send.ts';
import * as jobs from './jobs.ts';
import * as inbound from './inbound.ts';
import * as threads from './threads.ts';
import * as aiBudget from './ai-budget.ts';
import * as threadActions from './thread-actions.ts';
import * as confirm from './confirm.ts';
import * as settings from './settings.ts';
import * as aiProviders from './ai-providers.ts';
import * as hr from './hr.ts';
import * as attachments from './attachments.ts';
import * as backup from './backup.ts';
import * as apps from './apps.ts';
import * as onedrive from './onedrive.ts';
import * as start from './start.ts';
import { aiRun } from './ai-spend.ts';
import { setAiAsk } from '../../lib/ai-hook.ts';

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
