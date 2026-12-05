// Canteen insights (src/modules/canteen/insights.ts): the rules read a sales report and say what went up or down, what sells
// best and least, when demand peaks and what to pair. No database needed. Run with: npm run test:insights
import { aiInput, insightsOf, parseAi } from '../src/modules/canteen/insights.ts';

let pass = 0,
  fail = 0;
const ok = (cond, name, detail = '') => {
  if (cond) pass++;
  else fail++;
  console.log(`  ${cond ? '✓' : '✗'} ${name}${cond || !detail ? '' : ' — ' + detail}`);
};
const item = (name, qty, price, category = 'Snacks') => ({ id: name, name, category, qty, paise: qty * price, orders: qty, discount_paise: 0 });
const base = (over = {}) => {
  const items = over.items_all || [
    item('Dosa', 60, 5000, 'Tiffin'),
    item('Tea', 90, 1500, 'Drinks'),
    item('Samosa', 20, 2000),
    item('Idli', 10, 4000, 'Tiffin'),
  ];
  const sales = items.reduce((s, e) => s + e.paise, 0);
  items.forEach(e => (e.share = Math.round((e.paise / sales) * 1000) / 10));
  items.sort((x, y) => y.paise - x.paise);
  return {
    span: 7,
    collected: 120,
    revenue_paise: sales,
    aov_paise: Math.round(sales / 120),
    discount_paise: 0,
    items_all: items,
    least: [...items].sort((x, y) => x.qty - y.qty),
    unsold: [],
    categories: [
      { category: 'Tiffin', paise: 340000, qty: 70, share: 60, best: 'Dosa', items: 2 },
      { category: 'Drinks', paise: 135000, qty: 90, share: 25, best: 'Tea', items: 1 },
    ],
    hours: [
      { hour: 8, orders: 50, paise: 0 },
      { hour: 13, orders: 40, paise: 0 },
      { hour: 17, orders: 30, paise: 0 },
    ],
    days: Array.from({ length: 7 }, (_, i) => ({ day: `2026-12-0${i + 1}`, orders: 17, paise: 60000 })),
    weekdays: [],
    services: [
      { service: 'dine_in', name: 'Dine-in', orders: 70 },
      { service: 'takeaway', name: 'Takeaway', orders: 50 },
    ],
    pairs: [{ items: ['Dosa', 'Tea'], orders: 25 }],
    feedback: { items: [] },
    prev: { collected: 100, revenue_paise: 400000, aov_paise: 4000, items: { Dosa: 40, Tea: 95, Samosa: 30, Idli: 10 } },
    ...over,
  };
};
const titles = r => insightsOf(r).map(i => i.title);
const find = (r, re) => insightsOf(r).find(i => re.test(i.title));

ok(insightsOf(base({ collected: 0 }))[0].title === 'No sales in this period', 'no sales: one plain note, nothing made up');
const up = find(base(), /^Sales up/);
ok(up && up.kind === 'up' && /29%/.test(up.title), 'sales up against the period before, with the percentage', JSON.stringify(titles(base())));
ok(find(base({ prev: { ...base().prev, revenue_paise: 700000 } }), /^Sales down/)?.kind === 'down', 'sales down is a down insight');
ok(!!find(base({ prev: { ...base().prev, revenue_paise: 500000 } }), /steady/), 'a change under 5% reads as steady');
ok(
  /nothing was sold/i.test(find(base({ prev: { collected: 0, revenue_paise: 0, items: {} } }), /in sales$/)?.text || ''),
  'no sales before: no made-up percentage',
);
ok(
  find(base(), /^Best seller: Tea/) && /Dosa brings in the most money/.test(find(base(), /^Best seller/).text),
  'best seller by quantity, and the top earner when it differs',
);
ok(find(base(), /^Rising: Dosa/)?.kind === 'up', 'a rising item (40 → 60)');
ok(/Samosa/.test(find(base(), /^Falling/)?.title || ''), 'a falling item (30 → 20)');
ok(
  /Ghee roast/.test(find(base({ unsold: [{ name: 'Ghee roast' }] }), /sold nothing/)?.text || ''),
  'items that sold nothing are named, with what to do about them',
);
ok(find(base(), /^Tiffin leads with 60%/)?.area === 'categories', 'the leading category, with its share and the lowest one');
ok(/8 am–9 am/.test(find(base(), /^Rush hour/)?.title || ''), 'the rush hour');
ok(/Tea ~13/.test(find(base(), /Daily prep guide/)?.text || ''), 'a daily prep guide from the average sold per open day');
ok(/Dosa \+ Tea/.test(find(base(), /Often ordered together/)?.title || ''), 'items often ordered together, as a combo idea');
ok(/Dine-in 58%/.test(find(base(), /most common/)?.text || ''), 'dine-in against takeaway');
ok(!!find(base({ discount_paise: 100000 }), /^Discounts at/), 'heavy discounts are flagged');
ok(!!find(base({ feedback: { items: [{ name: 'Idli', avg: 2.3, ratings: 4 }] } }), /^Low ratings: Idli/), 'a poorly rated item is flagged');
ok(
  !!find(
    base({
      items_all: [item('A', 50, 10000), item('B', 40, 10000), item('C', 30, 10000), item('D', 2, 1000), item('E', 2, 1000), item('F', 1, 1000)],
    }),
    /from 3 items/,
  ),
  'sales leaning on three items are flagged',
);
ok(
  insightsOf(base()).every(i => ['up', 'down', 'tip', 'warn', 'info'].includes(i.kind) && i.title && i.text),
  'every insight has a kind, a title and a text',
);
// the AI summary: only the numbers go out, and only a well-formed answer comes back
{
  const r = base({
    from: '2026-12-01',
    to: '2026-12-07',
    items_sold: 180,
    prev: { ...base().prev, items_sold: 160 },
    feedback: { items: [{ name: 'Idli', avg: 2.5, ratings: 4 }], comments: [{ name: 'Ravi Kumar', comment: 'cold', email: 'ravi@x.in' }] },
    staff: [{ name: 'Kavya Cashier' }],
    refunds: [{ name: 'Ravi Kumar', ref: 'UTR123' }],
  });
  const sent = JSON.stringify(aiInput(r));
  ok(!/Ravi|Kavya|@|UTR123|cold/.test(sent), 'the AI gets no names, emails, comments or payment references', sent);
  ok(/"rupees":5150/.test(sent) && /"low_rated":\[\{"name":"Idli"/.test(sent), 'it gets the sales in rupees and the low-rated items');
  const good = parseAi('Here you go:\n```json\n{"summary":"Sales grew.","points":["Tea led", 5, ""],"actions":["Stock tea"]}\n```');
  ok(
    good && good.summary === 'Sales grew.' && good.points.length === 1 && good.actions[0] === 'Stock tea',
    'a JSON answer, even inside a code block, is read; empty and non-text points are dropped',
    JSON.stringify(good),
  );
  ok(parseAi('sorry, I cannot') === null && parseAi('{"points":[]}') === null, 'an answer without a summary is refused');
  ok(parseAi(JSON.stringify({ summary: 'x'.repeat(2000), points: Array(20).fill('p') })).summary.length === 600, 'long answers are cut to size');
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
