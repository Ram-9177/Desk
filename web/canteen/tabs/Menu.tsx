// Menu (managers): the student link and QR poster; the canteen's name, timings, payments, delivery and printing; time
// menus; and the master menu by category: prices typed in place, available / sold out switches, deals, photos, recipes,
// combos, and the menu upload.
import { useState } from 'react';
import { itemEmoji } from '../../../public/shared.js';
import { Icon, Loading, cx } from '../../shared/desk.tsx';
import { useCanteen } from '../App.tsx';
import { useAct, useTab } from '../data.ts';
import { DAYS, hoursText, na, pic, rupees, type Hours } from '../lib/core.ts';
import { billHtml, kotHtml, printHtml, type Order } from '../lib/print.ts';
import { FilterBar, useFilters, type FRow } from '../filters.tsx';
import { TimeMenusCard, type TM } from '../TimeMenus.tsx';
import { ComboLine, DealBadge, TabError, Thumb, VegDot } from '../ui.tsx';
import { CatDialog, ComboDialog, DealDialog, ItemDialog, PhotoDialog, RecipeDialog, UploadMenuDialog, type MCat, type MItem } from './menu-dialogs.tsx';

interface MenuData {
  name: string;
  slug: string;
  link: string;
  open: boolean;
  hours?: Hours & { open: string; close: string; last_order_min?: number; days?: number[] };
  categories: MCat[];
  uncategorised: MItem[];
  left?: Record<string, number | null>;
  stock_items?: { id: string; name: string; unit: string }[];
  recipes: { item_id: string; inv_id: string; qty: number }[];
  time_menus?: TM[];
  menus_now?: { name: string }[];
  campus_blocks: string[];
  pay: {
    upi_id: string;
    upi_name: string;
    prep_sla_min?: number;
    delivery_sla_min?: number;
    pay_window_min: number;
    delivery: boolean;
    delivery_fee: number;
    delivery_note: string;
    delivery_blocks?: string[];
    paper?: string;
    tagline?: string;
    bill_footer?: string;
    auto_bill?: boolean;
    auto_kot?: boolean;
    kot_at_counter?: boolean;
  };
}
type Dlg =
  | { k: 'cat'; id?: string; name?: string }
  | { k: 'item'; it: Partial<MItem> }
  | { k: 'combo'; it: Partial<MItem> }
  | { k: 'photo'; it: MItem }
  | { k: 'deal'; it?: MItem }
  | { k: 'rec'; it: MItem }
  | { k: 'up' }
  | null;
type FF = HTMLFormElement & Record<string, HTMLInputElement>;

export function Menu() {
  const { head } = useCanteen();
  const q = useTab<MenuData>('menu', '/canteen/menu');
  if (q.isLoading && !q.data) return <Loading />;
  if (!q.data)
    return (
      <>
        {head}
        <TabError error={q.error} />
      </>
    );
  return <MenuBody m={q.data} />;
}
function MenuBody({ m }: { m: MenuData }) {
  const { head, acc, can } = useCanteen();
  const { api, toast, refresh, act } = useAct();
  const [dlg, setDlg] = useState<Dlg>(null);
  const cats = m.categories,
    all = [...cats.flatMap(c => c.items), ...m.uncategorised],
    groups: { id: string; name: string; items: MItem[] }[] = [
      ...cats,
      ...(m.uncategorised.length ? [{ id: '', name: 'No category', items: m.uncategorised }] : []),
    ];
  const fcats = groups.map(g => ({ id: g.id || 'none', name: g.name })),
    f = useFilters('canteen-menu-filters', fcats),
    filtering = all.length > 3;
  const fr = (it: MItem): FRow => ({
    name: (it.name + ' ' + (it.description || '')).toLowerCase(),
    cat: it.category_id || 'none',
    veg: !!it.is_veg,
    price: it.price_now ?? it.price_paise,
    deal: !!it.deal,
    avail: !it.active ? 'gone' : na(it) ? 'na' : it.sold_out ? 'so' : 'ok',
  });
  const hit = (it: MItem) => !filtering || f.hit(fr(it)),
    n = all.filter(hit).length,
    sorted = filtering && f.cmp ? all.filter(hit).sort((a, b) => f.cmp!(fr(a), fr(b))) : null;
  const close = () => {
    setDlg(null);
    void refresh();
  };
  const row = (it: MItem) => (
    <div
      key={it.id}
      className={cx('cn-item', !it.active && 'gone', !!it.active && na(it) && 'na')}
      data-name={fr(it).name}
      data-cat={it.category_id || 'none'}
      data-veg={it.is_veg ? 1 : 0}
      data-price={it.price_now ?? it.price_paise}
      data-deal={it.deal ? 1 : 0}
      data-avail={fr(it).avail}
      hidden={!hit(it)}
    >
      <div className="cn-in">
        {it.active && can.menu_photos ? (
          <button
            type="button"
            className="cn-phb"
            data-photo={it.id}
            title={it.img ? 'Change photo' : 'Add photo'}
            aria-label={`Photo of ${it.name}`}
            onClick={() => setDlg({ k: 'photo', it })}
          >
            {it.img ? <Thumb src={it.img} /> : <Icon name="camera" size={18} />}
          </button>
        ) : it.active && it.img ? (
          <Thumb src={it.img} />
        ) : null}
        {!pic(it) && (
          <span className="cn-emo menu" title="Emoji (Edit to change)" aria-hidden="true">
            {itemEmoji(it, cats.find(c => c.id === it.category_id)?.name || '')}
          </span>
        )}
        <VegDot v={it.is_veg} />
        <div>
          <b>{it.name}</b>
          {!!it.menus?.length && (
            <>
              {' '}
              <span className={cx('cn-tm', it.off_now && 'off')} title={it.off_now ? 'Not on sale now: its time menu is not running' : 'On sale now'}>
                <Icon name="clock" size={11} /> {it.menus.join(' · ')}
                {it.off_now ? ' · off now' : ''}
              </span>
            </>
          )}
          {!!it.is_combo && (
            <>
              {' '}
              <span className="cn-combo">Combo</span>{' '}
              <span className="muted small">
                <ComboLine it={it} />
              </span>
            </>
          )}{' '}
          {it.active && can.menu_items ? (
            <label className="cn-qp">
              ₹
              <input
                inputMode="decimal"
                data-price={it.id}
                defaultValue={it.price_paise / 100}
                aria-label={`Price of ${it.name} in rupees`}
                onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()}
                onChange={() => {}}
                onBlur={async e => {
                  const inp = e.currentTarget;
                  if (inp.value === String(it.price_paise / 100)) return;
                  try {
                    await api('/canteen/items/' + it.id, { method: 'PATCH', body: { price: inp.value } });
                    toast('Price saved');
                    void refresh();
                  } catch (er) {
                    toast((er as Error).message);
                    inp.value = String(it.price_paise / 100);
                  }
                }}
              />
            </label>
          ) : (
            <span className="cn-price">{rupees(it.price_paise)}</span>
          )}
          {it.deal && (
            <>
              {' '}
              <DealBadge d={it.deal} /> <b className="cn-price">{rupees(it.price_now)}</b>
            </>
          )}
          {it.description && <div className="muted small">{it.description}</div>}
          {!!it.active && m.left?.[it.id] != null && (
            <div className={cx('small', m.left[it.id] ? 'muted' : 'err')}>
              {it.sold_out_by === 'stock' || !m.left[it.id]
                ? 'Out in the store: sold out until stock comes in'
                : `Store has enough for ${m.left[it.id]} plate${m.left[it.id] === 1 ? '' : 's'}`}
            </div>
          )}
        </div>
      </div>
      <div className="cn-acts">
        {it.active ? (
          <>
            {can.menu_deals && (
              <button
                className="iconbtn"
                data-deal={it.id}
                aria-label={`Deal on ${it.name}`}
                title="Discount / flash sale"
                onClick={() => setDlg({ k: 'deal', it })}
              >
                🏷️
              </button>
            )}
            {(can.stock || can.menu_items) && (
              <>
                <label
                  className="chk cn-sw"
                  title={
                    it.unavailable_by === 'part'
                      ? 'A part of this combo is unavailable: make that item available again'
                      : 'Off: shown as unavailable; nobody can order it, online or at the counter, until you switch it back'
                  }
                >
                  <input
                    type="checkbox"
                    data-av={it.id}
                    defaultChecked={!na(it)}
                    disabled={it.unavailable_by === 'part'}
                    onChange={async e => {
                      const b = e.currentTarget,
                        on = b.checked;
                      try {
                        await api('/canteen/items/' + it.id, { method: 'PATCH', body: { available: on } });
                        toast(
                          on
                            ? 'Available: students and the counter can order it again'
                            : 'Unavailable: shown greyed out; nobody can order it until you switch it back',
                        );
                        void refresh();
                      } catch (er) {
                        toast((er as Error).message);
                        b.checked = !on;
                      }
                    }}
                  />{' '}
                  Available
                </label>
                <label className="chk cn-sw">
                  <input
                    type="checkbox"
                    data-so={it.id}
                    defaultChecked={!!it.sold_out}
                    onChange={async e => {
                      const b = e.currentTarget,
                        on = b.checked;
                      try {
                        await api('/canteen/items/' + it.id, { method: 'PATCH', body: { sold_out: on } });
                        toast(
                          on
                            ? 'Marked sold out'
                            : m.left?.[it.id] === 0
                              ? 'Back on the menu, but the store is out of its recipe stock: stock in or count it, or it goes sold out again with the next stock change'
                              : 'Back in stock',
                          6000,
                        );
                        void refresh();
                      } catch (er) {
                        toast((er as Error).message);
                        b.checked = !on;
                      }
                    }}
                  />{' '}
                  Sold out
                </label>
              </>
            )}
            {can.menu_items && !!m.stock_items?.length && (
              <button
                className="iconbtn"
                data-rec={it.id}
                aria-label={`Recipe of ${it.name} (stock per plate)`}
                title="Recipe: stock one plate takes"
                onClick={() => setDlg({ k: 'rec', it })}
              >
                🧾
              </button>
            )}
            {can.menu_items && (
              <>
                <button
                  className="iconbtn"
                  data-edit={it.id}
                  aria-label={`Edit ${it.name}`}
                  onClick={() => setDlg(it.is_combo ? { k: 'combo', it } : { k: 'item', it })}
                >
                  <Icon name="pencil" size={16} />
                </button>
                <button
                  className="iconbtn"
                  data-del={it.id}
                  aria-label={`Remove ${it.name}`}
                  onClick={() => confirm('Remove this item from the menu?') && void act(() => api('/canteen/items/' + it.id, { method: 'DELETE' }))}
                >
                  <Icon name="x" size={16} />
                </button>
              </>
            )}
          </>
        ) : can.menu_items ? (
          <button
            className="btn soft"
            data-back={it.id}
            onClick={() => void act(() => api('/canteen/items/' + it.id, { method: 'PATCH', body: { active: true } }))}
          >
            Put back
          </button>
        ) : null}
      </div>
    </div>
  );
  const settingsName = [can.settings_name && 'Name', can.settings_hours && 'timings', can.settings_payments && 'payments, delivery & printing']
    .filter(Boolean)
    .join(', ')
    .replace(/^./, c => c.toUpperCase());
  const settings = (
    <>
      {can.settings_name && (
        <form
          className="card cn-openbar"
          id="cnname"
          onSubmit={async e => {
            e.preventDefault();
            try {
              await api('/canteen/name', { method: 'PUT', body: { name: ((e.currentTarget as FF).elements.namedItem('name') as HTMLInputElement).value } });
              toast('Name saved');
            } catch (er) {
              toast((er as Error).message);
            }
          }}
        >
          <div>
            <b>Canteen name</b>
            <div className="muted small">Students see it on the menu, the order page and emails.</div>
            <input name="name" maxLength={60} defaultValue={m.name} required />
          </div>
          <button className="btn soft">Save name</button>
          <button
            type="button"
            className="btn"
            id="cnnamex"
            onClick={async () => {
              if (!confirm('Remove the canteen name? Students will see the default name.')) return;
              try {
                const r = await api<{ name: string }>('/canteen/name', { method: 'PUT', body: { name: '' } });
                toast(`Name reset to “${r.name}”`);
                void refresh();
              } catch (er) {
                toast((er as Error).message);
              }
            }}
          >
            Reset to default
          </button>
        </form>
      )}
      {can.settings_hours && (
        <form
          className="card"
          id="cnhrs"
          onSubmit={e => {
            e.preventDefault();
            const hf = e.currentTarget as FF;
            void act(
              () =>
                api('/canteen/hours', {
                  method: 'PUT',
                  body: {
                    open: hf.open.value,
                    close: hf.close.value,
                    last_order_min: +hf.last.value,
                    days: [...hf.querySelectorAll<HTMLInputElement>('[name=d]:checked')].map(x => +x.value),
                  },
                }),
              'Timings saved',
            );
          }}
        >
          <b>Canteen timings</b>
          <div className="muted small">
            Students see these and can only order inside them. You still open the canteen each day.
            {m.hours ? '' : ' No timings yet: orders are taken whenever the canteen is open.'}
          </div>
          <div className="cn-hgrid">
            <label>
              Opens
              <input type="time" name="open" defaultValue={m.hours?.open || '08:00'} required />
            </label>
            <label>
              Closes
              <input type="time" name="close" defaultValue={m.hours?.close || '20:00'} required />
            </label>
            <label>
              Last orders (min before closing)
              <input type="number" name="last" min="0" max="120" defaultValue={m.hours?.last_order_min ?? 15} />
            </label>
          </div>
          <div className="cn-days">
            {DAYS.map((d, i) => (
              <label className="chk" key={d}>
                <input type="checkbox" name="d" value={i} defaultChecked={(m.hours?.days || [1, 2, 3, 4, 5, 6]).includes(i)} /> {d}
              </label>
            ))}
          </div>
          <p className="row">
            <button className="btn soft">Save timings</button>
            {m.hours && (
              <button
                type="button"
                className="btn"
                id="cnhclr"
                onClick={() => void act(() => api('/canteen/hours', { method: 'PUT', body: { clear: true } }), 'Time limit removed')}
              >
                No time limit
              </button>
            )}
          </p>
        </form>
      )}
      {can.settings_payments && <PayForm m={m} />}
    </>
  );
  return (
    <>
      {head}
      <div className={cx('card cn-openbar', m.open && 'on')}>
        <img className="cn-qr" src={`/api/canteen-qr/${m.slug}.svg`} alt="QR code for the canteen menu" width="112" height="112" />
        <div>
          <b>Student link &amp; QR code</b>
          <div className="muted small">Students scan the QR at the counter or open the link. No login needed to see the menu.</div>
          <code className="cn-link">{m.link}</code>
          <p className="row cn-qrb" style={{ margin: '8px 0 0' }}>
            <button type="button" className="btn primary" id="cnposter" onClick={() => poster(m, toast)}>
              <Icon name="download" size={16} /> Print QR poster
            </button>
            <a className="btn" href={`/api/canteen-qr/${m.slug}.svg`} download={`${m.slug}-cafeteria-qr.svg`}>
              Download QR
            </a>
          </p>
        </div>
        <button
          className="btn soft"
          id="cncopy"
          onClick={() =>
            navigator.clipboard?.writeText(m.link).then(
              () => toast('Link copied'),
              () => toast('Copy the link from the box'),
            )
          }
        >
          <Icon name="copy" size={16} /> Copy
        </button>
      </div>
      {acc.rename ? (
        <details className="cn-set" open={!m.hours}>
          <summary>
            <Icon name="settings" size={16} /> {settingsName}{' '}
            <span className="muted small">
              {m.name}
              {m.hours ? ' · ' + hoursText(m.hours) : ' · no timings yet'}
            </span>
          </summary>
          {settings}
        </details>
      ) : (
        settings
      )}
      {(can.settings_hours || can.menu_items) && (
        <TimeMenusCard key={JSON.stringify(m.time_menus || [])} menus={m.time_menus || []} now={(m.menus_now || []).map(x => x.name)} items={all} />
      )}
      <p className="row cn-mbtns">
        {can.menu_items && (
          <>
            <button className="btn primary" id="additem" onClick={() => setDlg({ k: 'item', it: { category_id: cats[0]?.id } })}>
              <Icon name="plus" size={16} /> Add item
            </button>
            <button className="btn soft" id="addcombo" onClick={() => setDlg({ k: 'combo', it: { category_id: cats[0]?.id } })}>
              <Icon name="plus" size={16} /> Add combo
            </button>
          </>
        )}
        {can.menu_categories && (
          <button className="btn soft" id="addcat" onClick={() => setDlg({ k: 'cat' })}>
            <Icon name="plus" size={16} /> Add category
          </button>
        )}
        {can.menu_upload && (
          <button className="btn soft" id="upmenu" onClick={() => setDlg({ k: 'up' })}>
            <Icon name="file" size={16} /> Upload menu
          </button>
        )}
        {can.menu_deals && (
          <button className="btn soft" id="eodall" onClick={() => setDlg({ k: 'deal' })}>
            🌙 Sale on everything
          </button>
        )}
        {can.menu_deals && all.some(i => i.deal) && (
          <button
            className="btn"
            id="enddeals"
            onClick={() => confirm('End every deal now?') && void act(() => api('/canteen/deals', { method: 'DELETE' }), 'All deals ended')}
          >
            End all deals
          </button>
        )}
      </p>
      {filtering && <FilterBar id="cnmf" f={f} cats={fcats} offers={all.some(i => i.deal)} staff n={n} />}
      <div className="card cn-list cn-flat" hidden={!sorted || !n}>
        {sorted?.map(row)}
      </div>
      {groups.length ? (
        groups.map(g => (
          <section className="cn-cat" key={g.id || 'none'} hidden={!!sorted || (filtering && !g.items.some(hit))}>
            <div className="cn-ch">
              <h2>{g.name}</h2>
              {g.id && can.menu_categories && (
                <span>
                  <button
                    className="iconbtn"
                    data-up={g.id}
                    aria-label={`Move ${g.name} up`}
                    disabled={cats[0]?.id === g.id}
                    onClick={() =>
                      void act(async () => {
                        const i = cats.findIndex(c => c.id === g.id),
                          order = cats.map(c => c.id);
                        [order[i - 1], order[i]] = [order[i], order[i - 1]];
                        for (const [k, id] of order.entries()) await api('/canteen/categories/' + id, { method: 'PATCH', body: { sort_order: k } });
                      })
                    }
                  >
                    ▲
                  </button>
                  <button className="iconbtn" data-ren={g.id} aria-label="Rename" onClick={() => setDlg({ k: 'cat', id: g.id, name: g.name })}>
                    <Icon name="pencil" size={15} />
                  </button>
                  <button
                    className="iconbtn"
                    data-cdel={g.id}
                    aria-label="Remove category"
                    onClick={() => confirm('Remove this category?') && void act(() => api('/canteen/categories/' + g.id, { method: 'DELETE' }))}
                  >
                    <Icon name="x" size={15} />
                  </button>
                </span>
              )}
            </div>
            <div className="card cn-list">{sorted ? null : g.items.length ? g.items.map(row) : <p className="muted small">No items yet.</p>}</div>
          </section>
        ))
      ) : (
        <div className="card empty">
          <span className="et">Start your menu</span>
          <span>Add a category (Snacks, Meals, Drinks…) and then its items with prices.</span>
        </div>
      )}
      {dlg?.k === 'cat' && <CatDialog id={dlg.id} name={dlg.name} onClose={close} />}
      {dlg?.k === 'item' && <ItemDialog it={dlg.it} cats={cats} onClose={close} />}
      {dlg?.k === 'combo' && <ComboDialog c={dlg.it} cats={cats} all={all} onClose={close} />}
      {dlg?.k === 'photo' && <PhotoDialog it={dlg.it} cats={cats} onClose={close} />}
      {dlg?.k === 'deal' && <DealDialog it={dlg.it} onClose={close} />}
      {dlg?.k === 'rec' && <RecipeDialog it={dlg.it} stock={m.stock_items || []} recipes={m.recipes} onClose={close} />}
      {dlg?.k === 'up' && <UploadMenuDialog slug={m.slug} onClose={close} />}
    </>
  );
}
function PayForm({ m }: { m: MenuData }) {
  const { api, toast } = useAct();
  const p = m.pay;
  return (
    <form
      className="card"
      id="cnpay"
      onSubmit={async e => {
        e.preventDefault();
        const pf = e.currentTarget as FF;
        try {
          await api('/canteen/payments', {
            method: 'PUT',
            body: {
              upi_id: pf.upi_id.value.trim(),
              upi_name: pf.upi_name.value.trim(),
              pay_window_min: +pf.pay_window_min.value,
              delivery: pf.delivery.checked,
              delivery_fee: +pf.delivery_fee.value,
              delivery_note: pf.delivery_note.value,
              delivery_blocks: pf.delivery_blocks.value,
              paper: pf.paper.value,
              tagline: pf.tagline.value,
              bill_footer: pf.bill_footer.value,
              auto_bill: pf.auto_bill.checked,
              auto_kot: pf.kot_where.value === 'kitchen',
              kot_at_counter: pf.kot_where.value === 'counter',
              prep_sla_min: +pf.prep_sla_min.value,
              delivery_sla_min: +pf.delivery_sla_min.value,
            },
          });
          toast('Payments & delivery saved');
        } catch (er) {
          toast((er as Error).message);
        }
      }}
    >
      <b>Payments &amp; delivery</b>
      <div className="muted small">
        No payment gateway: an order reaches the kitchen only after your staff confirm the payment (cash at the counter, or the UPI payment seen in the
        canteen's UPI app).
      </div>
      <div className="cn-note" style={{ marginTop: 10 }}>
        <b>Cash is only for buying at the counter.</b> Orders placed online (pickup or delivery) are paid by UPI, so students can order online only once the
        canteen UPI ID is set below.
      </div>
      <div className="cn-hgrid">
        <label>
          Canteen UPI ID
          <input name="upi_id" defaultValue={p.upi_id} placeholder="canteen@okhdfcbank" maxLength={100} />
        </label>
        <label>
          Name shown in UPI apps
          <input name="upi_name" defaultValue={p.upi_name} placeholder={m.name} maxLength={60} />
        </label>
        <label>
          Kitchen target (min, paid → ready)
          <input type="number" name="prep_sla_min" min="1" max="180" defaultValue={p.prep_sla_min ?? 15} />
        </label>
        <label>
          Delivery target (min, out → delivered)
          <input type="number" name="delivery_sla_min" min="1" max="180" defaultValue={p.delivery_sla_min ?? 20} />
        </label>
        <label>
          Minutes to pay before an order is cancelled
          <input type="number" name="pay_window_min" min="5" max="120" defaultValue={p.pay_window_min} />
        </label>
      </div>
      <label className="chk" style={{ marginTop: 10 }}>
        <input type="checkbox" name="delivery" defaultChecked={!!p.delivery} /> Door delivery on campus
      </label>
      <div className="cn-hgrid">
        <label>
          Delivery charge (₹)
          <input type="number" name="delivery_fee" min="0" max="500" step="0.5" defaultValue={p.delivery_fee} />
        </label>
        <label style={{ gridColumn: 'span 2' }}>
          Note for students
          <input name="delivery_note" maxLength={120} defaultValue={p.delivery_note} placeholder="e.g. Hostels and academic blocks only" />
        </label>
      </div>
      <label>
        Blocks you deliver to{' '}
        <span className="muted small">
          (one per line; leave empty to use the campus's blocks
          {m.campus_blocks.length ? ': ' + m.campus_blocks.slice(0, 6).join(', ') + (m.campus_blocks.length > 6 ? '…' : '') : ''})
        </span>
      </label>
      <textarea name="delivery_blocks" rows={4} placeholder={'Boys hostel A\nGirls hostel\nMain block'} defaultValue={(p.delivery_blocks || []).join('\n')} />
      <b style={{ display: 'block', marginTop: 14 }}>Printing</b>
      <div className="muted small">
        Bills and KOTs print by themselves on the <b>printer stations</b>: on the counter and kitchen computers, press <b>🖨 Printer on this computer</b> (on the
        Counter, Orders or Kitchen screen) once. It has the start file that prints with no print window. Other screens send their prints there; with no station
        on, a screen prints on its own printer.
      </div>
      <div className="cn-hgrid">
        <label>
          Paper width
          <select name="paper" defaultValue={p.paper === '58' ? '58' : '80'}>
            <option value="80">80 mm</option>
            <option value="58">58 mm</option>
          </select>
        </label>
        <label>
          Tagline on the bill
          <input name="tagline" maxLength={80} defaultValue={p.tagline || ''} placeholder="e.g. Good Food Good Fuel" />
        </label>
        <label>
          Bill footer
          <input name="bill_footer" maxLength={120} defaultValue={p.bill_footer ?? ''} />
        </label>
      </div>
      <label className="chk">
        <input type="checkbox" name="auto_bill" defaultChecked={p.auto_bill !== false} /> Print the bill as soon as a payment is taken at the counter
      </label>
      <div className="muted small" style={{ marginTop: 8 }}>
        Where do KOTs print?
      </div>
      <label className="chk">
        <input type="radio" name="kot_where" value="counter" defaultChecked={p.kot_at_counter !== false && !p.auto_kot} /> On the counter printer, right after
        the bill (one printer)
      </label>
      <label className="chk">
        <input type="radio" name="kot_where" value="kitchen" defaultChecked={!!p.auto_kot} /> On a kitchen printer, from the kitchen screen
      </label>
      <label className="chk">
        <input type="radio" name="kot_where" value="none" defaultChecked={p.kot_at_counter === false && !p.auto_kot} /> Don't print KOTs (the kitchen works from
        the screen)
      </label>
      <p className="row">
        <button
          type="button"
          className="btn"
          id="cntestp"
          onClick={async e => {
            // a sample bill and KOT with the settings on screen, to check the printer, paper width and layout (not recorded anywhere)
            const pf = e.currentTarget.form as FF,
              pr = { paper: pf.paper.value, footer: pf.bill_footer.value, tagline: pf.tagline.value },
              now = new Date().toISOString();
            const o = {
              token_no: 0,
              token: '#000',
              bill_no: 'TEST',
              name: 'Printer test',
              cashier: 'Test',
              channel: 'counter',
              service: 'takeaway',
              paid_at: now,
              accepted_at: now,
              items: [{ name: 'Test item (not a sale)', qty: 1, price_paise: 100 }],
              total_paise: 100,
              pay_mode: 'cash',
              note: 'printer test',
            } as unknown as Order;
            await printHtml(billHtml(o, m.name, pr as never, false));
            if (pf.kot_where.value !== 'none') await printHtml(kotHtml(o, m.name, pr as never, false));
            toast('Test page sent to the printer');
          }}
        >
          <Icon name="file" size={15} /> Print test page
        </button>
      </p>
      <p className="row">
        <button className="btn soft">Save payments, delivery &amp; printing</button>
      </p>
    </form>
  );
}
// an A4 poster for the counter or notice board: name, timings, big QR, the short link
function poster(m: MenuData, toast: (s: string) => void) {
  const w = window.open('', '_blank');
  if (!w) return toast('Allow pop-ups to print the poster');
  const d = w.document,
    el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, attrs: Record<string, string> = {}) => {
      const x = d.createElement(tag);
      if (text) x.textContent = text;
      for (const [k, v] of Object.entries(attrs)) x.setAttribute(k, v);
      return x;
    };
  d.title = `${m.name} QR`;
  const st = el('style');
  st.textContent =
    'body{font-family:Inter,Arial,sans-serif;text-align:center;margin:0;padding:48px 24px;color:#0F172A}h1{font-size:44px;margin:0 0 8px}p{font-size:20px;margin:6px 0;color:#475569}img{width:min(70vw,420px);height:auto;margin:28px auto;display:block}.u{font:600 22px ui-monospace,monospace;color:#1E4B8F}.s{display:flex;justify-content:center;gap:28px;margin-top:24px;font-size:18px}.s b{display:block;font-size:30px;color:#1E4B8F}@media print{button{display:none}}';
  d.head.append(st);
  const steps = el('div', '', { class: 's' });
  ['Scan', 'Order', 'Get a token', 'Collect & pay'].forEach((s, i) => {
    const x = el('div');
    x.append(el('b', String(i + 1)), s);
    steps.append(x);
  });
  const pb = el('button', 'Print', { style: 'font-size:18px;padding:10px 22px' });
  pb.onclick = () => w.print(); // set from here: an inline script in the page would not run (Content-Security-Policy)
  const pp = el('p', '', { style: 'margin-top:28px' });
  pp.append(pb);
  d.body.append(
    el('h1', m.name),
    el('p', 'Scan to see the menu and order ahead'),
    ...(m.hours ? [el('p', hoursText(m.hours))] : []),
    el('img', '', { src: `${location.origin}/api/canteen-qr/${m.slug}.svg`, alt: '' }),
    el('div', m.link, { class: 'u' }),
    steps,
    pp,
  );
}
