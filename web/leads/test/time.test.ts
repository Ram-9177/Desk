import { describe, expect, it } from 'vitest';
import { QUICK, ago, localVal, mins, when } from '../lib/time.ts';

describe('times as the Leads screens say them', () => {
  const now = Date.parse('2026-12-05T06:30:00Z'); // noon in India
  it('says today, tomorrow and yesterday in India time', () => {
    expect(when('2026-12-05T11:00:00Z', now)).toBe('today 4:30 pm');
    expect(when('2026-12-06T04:30:00Z', now)).toBe('tomorrow 10:00 am');
    expect(when('2026-12-04T03:45:00Z', now)).toBe('yesterday 9:15 am');
    expect(when(null, now)).toBe('');
  });
  it('says how long ago and how long', () => {
    expect(ago('2026-12-05T06:29:50Z', now)).toBe('just now');
    expect(ago('2026-12-05T05:30:00Z', now)).toBe('1 h ago');
    expect(ago('2026-12-02T06:30:00Z', now)).toBe('3 d ago');
    expect(mins(45)).toBe('45 min');
    expect(mins(90)).toBe('1 h 30 min');
    expect(mins(120)).toBe('2 h');
    expect(mins(2880)).toBe('2 days');
    expect(mins(null)).toBe('—');
  });
  it('works out the quick picks for the next call', () => {
    const from = new Date(2026, 11, 5, 12, 0); // a Saturday, noon (the phone's time)
    const pick = (label: string) => localVal(QUICK.find(q => q[0] === label)![1](from));
    expect(pick('In 1 hour')).toBe('2026-12-05T13:00');
    expect(pick('This evening 5 pm')).toBe('2026-12-05T17:00');
    expect(pick('Tomorrow 10 am')).toBe('2026-12-06T10:00');
    expect(pick('Next Monday')).toBe('2026-12-07T10:00');
  });
});
