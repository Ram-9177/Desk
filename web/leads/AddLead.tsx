// Add a lead by hand: someone who phoned or walked in. The same number already a lead: the note joins that lead.
import { useState } from 'react';
import { useHost } from '../shared/host.tsx';
import { useChange } from './api.ts';
import type { Lead } from './lib/types.ts';
import { Dialog } from './ui.tsx';

export function AddLead({ onClose }: { onClose: () => void }) {
  const { toast } = useHost(),
    [err, setErr] = useState('');
  const add = useChange((api, b: Record<string, string>) => api<{ result: string; lead: Lead }>('/leads', { method: 'POST', body: b }));
  return (
    <Dialog
      onClose={onClose}
      ok="Add lead"
      error={err}
      onSubmit={async f => {
        const body = Object.fromEntries(['phone', 'name', 'course', 'city', 'message'].map(k => [k, (f.elements.namedItem(k) as HTMLInputElement).value]));
        try {
          const r = await add.mutateAsync(body);
          toast(
            r.result === 'created'
              ? `Lead ${r.lead.ref} added`
              : `That number is already lead ${r.lead.ref}${r.lead.caller ? ` (with ${r.lead.caller})` : ''}: the note was added to it`,
          );
          (f.closest('dialog') as HTMLDialogElement).close();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h3>Add a lead</h3>
      <p className="muted small">Someone who phoned or walked in. If the number is already a lead, the note joins that lead.</p>
      <div className="row">
        <div>
          <label htmlFor="ldn_phone">Phone</label>
          <input id="ldn_phone" name="phone" inputMode="tel" required maxLength={20} placeholder="98765 43210" />
        </div>
        <div>
          <label htmlFor="ldn_name">Name</label>
          <input id="ldn_name" name="name" maxLength={80} />
        </div>
      </div>
      <div className="row">
        <div>
          <label htmlFor="ldn_course">Course</label>
          <input id="ldn_course" name="course" maxLength={120} />
        </div>
        <div>
          <label htmlFor="ldn_city">City</label>
          <input id="ldn_city" name="city" maxLength={120} />
        </div>
      </div>
      <label htmlFor="ldn_msg">What they asked</label>
      <textarea id="ldn_msg" name="message" rows={3} maxLength={2000} />
    </Dialog>
  );
}
