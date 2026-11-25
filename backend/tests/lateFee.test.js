import { describe, expect, it } from 'vitest';
import { computeLateFee, LATE_FEE_METHOD } from '../src/modules/operations/lifecycle.js';

const policy = { graceMinutes: 30, hourlyFeePerUnit: 100 };
const due = new Date('2026-12-01T10:00:00Z');
const late = (minutes) => computeLateFee(due, new Date(due.getTime() + minutes * 60_000), policy);

describe('late fee: deductible grace period', () => {
  it.each([
    [0, 0],
    [15, 0],
    [30, 0],
    [31, 100],
    [60, 100],
    [90, 100],
    [91, 200],
    [150, 200],
    [151, 300],
  ])('%i minutes late → Rs %i', (minutes, amount) => {
    expect(late(minutes).amount).toBe(amount);
  });

  it('charges only the time after the grace period, rounded up to started hours', () => {
    expect(late(91)).toMatchObject({
      overdueMinutes: 91,
      billableMinutes: 61,
      billableHours: 2,
      method: LATE_FEE_METHOD,
    });
  });

  it('early or on-time returns are free; a zero grace period charges from the first minute', () => {
    expect(late(-10).amount).toBe(0);
    const strict = computeLateFee(due, new Date(due.getTime() + 60_001), {
      graceMinutes: 0,
      hourlyFeePerUnit: 250,
    });
    expect(strict).toMatchObject({ billableHours: 1, amount: 250 });
  });
});
