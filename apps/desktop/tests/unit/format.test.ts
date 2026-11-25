// A fixed zone, so a local time means the same on every machine.
process.env['TZ'] = 'Europe/Berlin';

import { describe, expect, it } from 'vitest';
import { fromLocalInput, repeatText, toDateInput, toLocalInput } from '../../src/renderer/src/lib/format';

describe('times in the edit fields', () => {
  it('shows a stored moment in local time, whatever offset it was stored with', () => {
    expect(toLocalInput('2026-03-14T08:30:00Z')).toBe('2026-03-14T09:30');
    expect(toLocalInput('2026-03-14T23:45:10-05:00')).toBe('2026-03-15T05:45');
  });

  it('turns what a field holds back into the same moment', () => {
    expect(fromLocalInput('2026-03-14T09:30')).toBe('2026-03-14T08:30:00.000Z');
    expect(toLocalInput(fromLocalInput('2026-07-01T00:05')!)).toBe('2026-07-01T00:05');
  });

  it('gives nothing for an empty or unreadable field', () => {
    expect(fromLocalInput('')).toBeNull();
    expect(fromLocalInput('soon')).toBeNull();
  });

  it('keeps a calendar day as it is, and takes the local day of a moment', () => {
    expect(toDateInput('2026-03-14')).toBe('2026-03-14');
    expect(toDateInput('2026-03-14T23:30:00Z')).toBe('2026-03-15');
  });

  it('names the repeat rules the screens offer, and says only "repeats" for any other', () => {
    expect(repeatText('FREQ=WEEKLY')).toBe('every week');
    expect(repeatText('FREQ=WEEKLY;BYDAY=MO;INTERVAL=2')).toBe('repeats');
  });
});
