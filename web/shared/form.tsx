// A service's ticket form, as the desk draws it everywhere (new ticket, Forward to service, the public form): the form
// type's built-in questions (student details, location) in titled sections, then the service's own questions. The
// fields are plain form controls named fd_<key>; collectForm reads them back. An "Other…" choice opens a box to type in.
import { useState } from 'react';
import { builtinFields, fieldsOf, otherOf } from '../../public/shared.js';

export interface Field {
  key: string;
  label: string;
  type: string;
  required?: boolean;
  placeholder?: string;
  options?: string[];
}
export interface Svc {
  id: string;
  name: string;
  form_type?: string;
  form_schema?: { fields?: Field[]; form_type?: string } & Record<string, unknown>;
}
function Input({ f }: { f: Field }) {
  const [other, setOther] = useState(false);
  const name = `fd_${f.key}`,
    req = !!f.required;
  if (f.type === 'long_text') return <textarea name={name} required={req} placeholder={f.placeholder} />;
  if (f.type === 'select') {
    const oth = otherOf(f.options) as string | null;
    return (
      <>
        <select name={name} required={req} data-other={oth || undefined} defaultValue="" onChange={e => setOther(!!oth && e.target.value === oth)}>
          <option value="">Choose…</option>
          {(f.options || []).map(o => (
            <option key={o}>{o}</option>
          ))}
        </select>
        {oth && (
          <input
            type="text"
            name={`${name}__other`}
            className="other-input"
            maxLength={200}
            placeholder="Please type it here"
            hidden={!other}
            required={other && req}
            autoFocus={other}
          />
        )}
      </>
    );
  }
  if (f.type === 'multi_select')
    return (
      <select name={name} multiple required={req}>
        {(f.options || []).map(o => (
          <option key={o}>{o}</option>
        ))}
      </select>
    );
  if (f.type === 'yes_no')
    return (
      <select name={name} required={req} defaultValue="">
        <option value="">Choose…</option>
        <option>Yes</option>
        <option>No</option>
      </select>
    );
  const t = ({ number: 'number', date: 'date', phone: 'tel', email: 'email' } as Record<string, string>)[f.type] || 'text';
  return <input type={t} name={name} required={req} placeholder={f.placeholder} />;
}
const Fields = ({ list }: { list: Field[] }) => (
  <>
    {list.map(f => (
      <span key={f.key} style={{ display: 'contents' }}>
        <label>{f.label}</label>
        <Input f={f} />
      </span>
    ))}
  </>
);
// the form type's built-in questions (student details and/or location), in titled sections
export function TypeFields({ svc }: { svc: Svc }) {
  const b = builtinFields(svc.form_schema || {}) as Field[];
  const sec = (title: string, pre: string) => {
    const f = b.filter(x => x.key.startsWith(pre));
    return f.length ? (
      <div className="fsec" data-sec={pre.slice(0, -1)}>
        <b>{title}</b>
        <Fields list={f} />
      </div>
    ) : null;
  };
  return (
    <>
      {sec('Your student details', 'stu_')}
      {sec('Where is the problem?', 'loc_')}
    </>
  );
}
// the service's own questions; each one is required only if its Required box is ticked
export const CustomFields = ({ svc }: { svc: Svc }) => <Fields list={svc.form_schema?.fields || []} />;
export function collectForm(form: HTMLFormElement, svc: Svc) {
  const fd: Record<string, string | string[]> = {},
    els = form.elements as unknown as Record<string, HTMLSelectElement | undefined>;
  for (const f of fieldsOf(svc.form_schema || {}) as Field[]) {
    const el = els[`fd_${f.key}`];
    if (!el) continue;
    fd[f.key] = f.type === 'multi_select' ? [...el.selectedOptions].map(o => o.value) : el.value;
    const typed = (els[`fd_${f.key}__other`] as HTMLInputElement | undefined)?.value.trim();
    if (typed && el.dataset.other && el.value === el.dataset.other) fd[f.key] = `${el.value}: ${typed}`;
  }
  return fd;
}
