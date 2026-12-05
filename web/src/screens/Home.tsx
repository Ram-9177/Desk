import { Link } from 'react-router';
import type { Me } from '../api';
import { Card } from '../ui/kit';

/** Home of the new Desk. The parts not moved yet are still in the current Desk, one link away. */
export function Home({ me }: { me: Me }) {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold">Hello, {me.user.name.split(' ')[0]}</h1>
      <Card title="Accounts">
        <p className="text-meta">Vouchers, cash book, account heads, blocks and the vendor ledger of your campus.</p>
        <Link to="/accounts" className="mt-3 inline-block font-semibold text-accent">
          Open Accounts
        </Link>
      </Card>
      <Card title="Tickets, canteen, leads and mail">
        <p className="text-meta">These are moving to the new Desk one by one. Until then they open in the current Desk.</p>
        <a href="/#/c" className="mt-3 inline-block font-semibold text-accent">
          Open the current Desk
        </a>
      </Card>
    </div>
  );
}
