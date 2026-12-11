import { describe, expect, it } from 'vitest';
import { formatDateTime, formatTimestampsIn } from '../src/lib/time.js';

describe('formatTimestampsIn (Batch F closure)', () => {
  it('shows a server ISO timestamp inside free text as a local date and time', () => {
    const iso = '2026-12-12T23:49:00.000Z';
    const out = formatTimestampsIn(`Extended to ${iso}`);
    expect(out).toBe(`Extended to ${formatDateTime(iso)}`);
    expect(out).not.toMatch(/\d{4}-\d\d-\d\dT/);
  });

  it('leaves text without timestamps unchanged', () => {
    expect(formatTimestampsIn('Damage to lens hood, 2026 model')).toBe(
      'Damage to lens hood, 2026 model',
    );
  });
});
