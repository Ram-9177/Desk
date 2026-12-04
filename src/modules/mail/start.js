import { graphReady, loadMs, ms } from './graph.js';
import { recover } from './send.js';

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  // used by the HR resumes step next

  await loadMs();
  await recover(0); // one process: anything left running or sending is from before this start
  console.log(
    'Mail desk on (each campus: Tenants → Features → Mail desk)' +
      (graphReady()
        ? ` · Microsoft 365 connected (${ms.source === 'env' ? '.env' : 'Mail → Settings'})`
        : ': Microsoft 365 not connected yet (Mail → Settings → Connections)'),
  );
}
