// New voucher (and Edit): filled in on a copy of the paper voucher pad. The black band picks the type (Debit, On
// account, Credit); the amount goes in the RS. box and is written in words as it is typed; Save, or Save and print.
import { useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useBoot, useChange, useVoucher } from '../api.ts';
import { useHost } from '../host.tsx';
import { dmy, inr, todayIso } from '../lib/format.ts';
import { LOGO, PAPER, printPage, vouchersPage } from '../lib/print.ts';
import { MODES, type VType, type Voucher } from '../lib/types.ts';
import { inWords } from '../lib/words.ts';
import { paper, setPaper, usePrint } from '../print.ts';
import { useCan } from '../App.tsx';
import { Button, ErrorLine, Icon, Loading } from '../ui/index.tsx';
import { TypePill } from './Vouchers.tsx';

const LABEL: Record<VType, string> = { debit: 'Debit voucher', onaccount: 'On account voucher', credit: 'Credit voucher' };
type Form = Partial<Voucher> & { type: VType };
const lastType = (): VType => {
  try {
    return (JSON.parse(localStorage.getItem('acc-type') || '"debit"') as VType) || 'debit';
  } catch {
    return 'debit';
  }
};

export function EditVoucher() {
  const { id } = useParams();
  const v = useVoucher(id);
  if (v.isLoading) return <Loading what="the voucher" />;
  if (v.error || !v.data) return <ErrorLine error={v.error} />;
  return <VoucherForm editing={v.data} key={v.data.id} />;
}

export default function VoucherForm({ editing }: { editing?: Voucher }) {
  const { me, toast } = useHost(),
    can = useCan(),
    nav = useNavigate(),
    print = usePrint();
  const boot = useBoot();
  const [v, setV] = useState<Form>(
    () =>
      editing || {
        type: lastType(),
        date: todayIso(),
        mode: 'Cash',
        prep_by: localStorage.getItem('acc-prep') || me(),
        amount: undefined as unknown as number,
      },
  );
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState<Voucher | null>(null);
  const [pp, setPp] = useState(paper());
  const save = useChange((api, body: Form) =>
    editing
      ? api<Voucher>(`/accounts/vouchers/${editing.id}`, { method: 'PUT', body: { ...body, updated_at: editing.updated_at } })
      : api<Voucher>('/accounts/vouchers', { method: 'POST', body }),
  );
  if (boot.isLoading) return <Loading />;
  if (!boot.data) return <ErrorLine error={boot.error} />;
  const b = boot.data,
    s = b.settings;
  const put = (k: keyof Form) => (e: { target: { value: string } }) => setV(o => ({ ...o, [k]: e.target.value }));
  const isCV = v.type === 'credit',
    isOA = v.type === 'onaccount';
  const lines = (s.inst_lines || '').split('\n').filter(Boolean);
  const words = inWords(v.amount);

  if (saved)
    return (
      <div className="card acx-done" data-testid="voucher-saved">
        <div className="acx-done-h">
          <Icon name="check" size={22} />
          <div>
            <b>{saved.voucher_no} saved</b>
            <span>
              <TypePill type={saved.type} /> {saved.party} · {inr(saved.amount)} · {dmy(saved.date)}
            </span>
          </div>
        </div>
        <p className="row">
          {can.print && (
            <Button icon="printer" onClick={() => print([saved])}>
              Print
            </Button>
          )}
          <Button
            variant="primary"
            icon="plus"
            data-testid="next-voucher"
            onClick={() => {
              setSaved(null);
              setV(o => ({ type: o.type, date: o.date, mode: 'Cash', prep_by: o.prep_by }) as Form);
              nav('/new');
            }}
          >
            Next voucher
          </Button>
          <Button variant="ghost" onClick={() => nav('/vouchers')}>
            See the list
          </Button>
        </p>
      </div>
    );

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErr('');
    const missing = [...e.currentTarget.querySelectorAll<HTMLInputElement>('[required]')].find(el => !String(el.value).trim());
    if (missing) {
      setErr(`Fill in ${missing.closest('label')?.querySelector('span')?.textContent?.replace(/\s*:$/, '') || 'the marked fields'}`);
      missing.focus();
      return;
    }
    try {
      const r = await save.mutateAsync({ ...v, amount: Number(v.amount) });
      if (v.prep_by) localStorage.setItem('acc-prep', v.prep_by);
      toast(`${r.voucher_no} saved`);
      if ((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'print') print([r]);
      setSaved(r);
    } catch (er) {
      setErr((er as Error).message);
    }
  };
  const line = (label: string, input: React.ReactNode, cls = '') => (
    <label className={`acx-line ${cls}`}>
      <span>{label}</span>
      {input}
    </label>
  );
  return (
    <form className="acx-paper-wrap" id="acf" noValidate onSubmit={submit}>
      {editing && (
        <p className="acx-editing">
          <Icon name="pencil" /> Editing <b>{editing.voucher_no}</b> · entered by {editing.created_by_name}
          <button type="button" className="linkbtn" onClick={() => nav('/vouchers')}>
            Cancel editing
          </button>
        </p>
      )}
      <div className={`acx-paper acx-paper-${v.type}`}>
        <div className="acx-ph">
          {LOGO[s.logo] && <img src={LOGO[s.logo]} alt="" width={46} height={46} />}
          <div>
            <b>{s.inst_name}</b>
            {!!lines.length && (
              <small>
                {lines.map((l, i) => (
                  <span key={i} className="block">
                    {l}
                  </span>
                ))}
              </small>
            )}
          </div>
        </div>
        <div className="acx-band">
          <div className="acx-types" role="radiogroup" aria-label="Voucher type">
            {(Object.keys(LABEL) as VType[]).map(t => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={v.type === t}
                className={v.type === t ? 'on' : ''}
                data-ty={t}
                onClick={() => {
                  setV(o => ({ ...o, type: t }));
                  if (!editing) localStorage.setItem('acc-type', JSON.stringify(t));
                }}
              >
                {LABEL[t]}
              </button>
            ))}
          </div>
          <label className="acx-date">
            <span>Date :</span>
            <input type="date" name="date" value={v.date || ''} max={todayIso()} onChange={put('date')} required />
          </label>
        </div>
        <div className="acx-fields">
          {isCV ? (
            <>
              {line(
                'Credit A/c',
                <input
                  name="head"
                  list="achl"
                  value={v.head && v.head !== 'Credit' ? v.head : ''}
                  onChange={put('head')}
                  placeholder="Credit (or an account head)"
                />,
              )}
              {line(
                'Received from',
                <input
                  name="received_from"
                  value={v.received_from || ''}
                  onChange={put('received_from')}
                  placeholder="Name of the person or source"
                  required
                />,
              )}
            </>
          ) : (
            <>
              {!isOA && line('Debit A/c', <input name="head" list="achl" value={v.head || ''} onChange={put('head')} placeholder="Account head" required />)}
              {line('Paid to', <input name="paid_to" value={v.paid_to || ''} onChange={put('paid_to')} placeholder="Name of the receiver" required />)}
              {isOA && (
                <>
                  {line(
                    'Receiver’s phone',
                    <input
                      name="recipient_phone"
                      list="acph"
                      type="tel"
                      inputMode="tel"
                      value={v.recipient_phone || ''}
                      onChange={put('recipient_phone')}
                      placeholder="Needed to follow up the advance"
                      required
                    />,
                  )}
                  {line(
                    'Head',
                    <input
                      name="head"
                      list="achl"
                      value={v.head === 'On Account' ? '' : v.head || ''}
                      onChange={put('head')}
                      placeholder="On Account (or an account head)"
                    />,
                  )}
                </>
              )}
            </>
          )}
          {line('Rupees', <output id="acw">{words || '— the amount in words appears here'}</output>, 'acx-words')}
          {line(
            'Towards',
            <textarea name="towards" rows={2} maxLength={500} value={v.towards || ''} onChange={put('towards')} placeholder="What it is for" required />,
            'acx-towards',
          )}
          {line('Block', <input name="block" list="acbl" value={v.block || ''} onChange={put('block')} placeholder="Building or block (optional)" />)}
          {v.type === 'debit' &&
            !!b.vendors.length &&
            line(
              'Vendor',
              <select name="vendor_code" value={v.vendor_code || ''} onChange={put('vendor_code')}>
                <option value="">No agreement (general / daily wages / not a contract)</option>
                {b.vendors.map(x => (
                  <option key={x.vendor_code} value={x.vendor_code}>
                    {x.vendor_code} — {x.name}
                  </option>
                ))}
              </select>,
            )}
          {isOA &&
            line(
              'Cleared on',
              <>
                <input type="date" name="cleared_on" value={v.cleared_on || ''} onChange={put('cleared_on')} />
                <small>Leave empty while the advance is out</small>
              </>,
            )}
          {line('Remarks', <input name="remarks" value={v.remarks || ''} onChange={put('remarks')} placeholder="Optional" />)}
        </div>
        <div className="acx-foot">
          <label className="acx-sig">
            <span>Checked by</span>
            <input name="checked_by" value={v.checked_by || ''} onChange={put('checked_by')} />
          </label>
          <label className="acx-rs">
            <span>RS.</span>
            <input
              name="amount"
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              value={v.amount ?? ''}
              onChange={put('amount')}
              placeholder="0"
              required
              aria-label="Amount in rupees"
            />
          </label>
          <label className="acx-sig">
            <span>Prepared by</span>
            <input name="prep_by" value={v.prep_by || ''} onChange={put('prep_by')} />
          </label>
        </div>
        <div className="acx-mode">
          <span>Mode</span>
          <div className="acx-chips">
            {MODES.map(m => (
              <label key={m}>
                <input type="radio" name="mode" value={m} checked={(v.mode || 'Cash') === m} onChange={put('mode')} />
                <span>{m}</span>
              </label>
            ))}
          </div>
          <input
            name="cheque"
            value={v.cheque || ''}
            onChange={put('cheque')}
            placeholder="Cheque / UTR / reference no."
            aria-label="Cheque or reference number"
          />
        </div>
      </div>
      <datalist id="achl">
        {b.heads.map(h => (
          <option key={h.id} value={h.name} />
        ))}
      </datalist>
      <datalist id="acph">
        {(b.phones || []).map(p => (
          <option key={p.phone} value={p.phone} label={p.name} />
        ))}
      </datalist>
      <datalist id="acbl">
        {b.blocks.map(h => (
          <option key={h.id} value={h.name} />
        ))}
      </datalist>
      <div className="err" role="alert">
        {err}
      </div>
      <p className="row acx-actions">
        <Button
          icon="eye"
          onClick={() =>
            printPage(
              vouchersPage(
                [{ ...v, date: v.date || '', amount: Number(v.amount), amt_words: words, voucher_no: editing?.voucher_no || '(number given on save)' }],
                s,
                pp,
              ),
            )
          }
        >
          Preview
        </Button>
        <Button type="submit" value="save" icon="check" disabled={save.isPending}>
          {editing ? 'Save changes' : 'Save'}
        </Button>
        {can.print && (
          <Button type="submit" value="print" variant="primary" icon="printer" disabled={save.isPending}>
            Save and print
          </Button>
        )}
      </p>
      <p className="muted small acx-paperpick">
        Prints on{' '}
        <select aria-label="Paper" value={pp} onChange={e => (setPaper(e.target.value), setPp(e.target.value))}>
          {Object.entries(PAPER).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
      </p>
    </form>
  );
}
