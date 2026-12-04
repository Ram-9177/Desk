// End-to-end tests, part of test/e2e.mjs (run with npm test): screens.
import { T, ids } from './core.mjs';
import { uiSmoke } from './ui-smoke.mjs';
import { dev, tea } from './28-canteen-basics.mjs';

export async function steps() {
  // ======================= H. UI smoke test =======================
  await uiSmoke(
    { pavan: T.pavan, asha: T.asha, sa: T.sa, lata: T.lata, kavya: T.kavya, owner: T.owner, store: T.store, mira: T.mira, ravi: T.ravi },
    {
      t1: ids.t1,
      alpha: ids.alpha,
      beta: ids.beta,
      joinerNo: ids.joinerNo,
      sharedId: ids.sharedId,
      closedId: ids.closedId,
      joinedId: ids.joinedId,
      device: dev.device,
      tea: tea.id,
    },
  );
}
