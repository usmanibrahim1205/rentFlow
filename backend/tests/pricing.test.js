import { describe, expect, it } from 'vitest';
import {
  billableHours,
  priceLine,
  priceUnit,
  quoteVersion,
  totals,
} from '../src/modules/reservations/pricing.js';

const H = 60 * 60 * 1000;
const start = new Date('2027-01-10T05:00:00.000Z');
const after = (ms) => new Date(start.getTime() + ms);

describe('billable hours', () => {
  it('rounds partial hours up', () => {
    expect(billableHours(start, after(1))).toBe(1); // 1 ms
    expect(billableHours(start, after(60 * 60 * 1000))).toBe(1);
    expect(billableHours(start, after(61 * 60 * 1000))).toBe(2);
    expect(billableHours(start, after(24 * H + 60 * 1000))).toBe(25);
  });

  it('rejects empty or negative periods', () => {
    expect(() => billableHours(start, start)).toThrow(/after start/);
    expect(() => billableHours(start, after(-H))).toThrow(/after start/);
  });
});

describe('daily-only pricing', () => {
  const daily = { dailyRate: 5000, hourlyRate: null };

  it('charges every started 24-hour period', () => {
    expect(priceUnit(daily, 1)).toEqual({ days: 1, hours: 0, unitCharge: 5000 });
    expect(priceUnit(daily, 24)).toEqual({ days: 1, hours: 0, unitCharge: 5000 });
    expect(priceUnit(daily, 25)).toEqual({ days: 2, hours: 0, unitCharge: 10000 });
    expect(priceUnit(daily, 72)).toEqual({ days: 3, hours: 0, unitCharge: 15000 });
  });
});

describe('hourly + daily pricing (cheapest combination)', () => {
  const both = { dailyRate: 5000, hourlyRate: 800 };

  it.each([
    [3, { days: 0, hours: 3, unitCharge: 2400 }], // 3 h hourly beats a day
    [6, { days: 0, hours: 6, unitCharge: 4800 }],
    [7, { days: 1, hours: 0, unitCharge: 5000 }], // 7 × 800 = 5600 > 5000
    [24, { days: 1, hours: 0, unitCharge: 5000 }],
    [26, { days: 1, hours: 2, unitCharge: 6600 }], // 1 day + 2 h
    [30, { days: 1, hours: 6, unitCharge: 9800 }], // vs 2 days = 10000
    [31, { days: 2, hours: 0, unitCharge: 10000 }], // 1 day + 7 h = 10600
    [49, { days: 2, hours: 1, unitCharge: 10800 }],
  ])('%i hours', (hours, expected) => {
    expect(priceUnit(both, hours)).toEqual(expected);
  });

  it('never uses hours when they are dearer than a day', () => {
    expect(priceUnit({ dailyRate: 5000, hourlyRate: 6000 }, 2)).toEqual({
      days: 1,
      hours: 0,
      unitCharge: 5000,
    });
  });

  it('prefers whole days on ties', () => {
    // 6 × 1000 = 6000 = one day
    expect(priceUnit({ dailyRate: 6000, hourlyRate: 1000 }, 6)).toEqual({
      days: 1,
      hours: 0,
      unitCharge: 6000,
    });
  });
});

describe('lines and totals', () => {
  it('multiplies by quantity and keeps deposits separate', () => {
    const line = priceLine({ dailyRate: 5000, hourlyRate: 800, securityDeposit: 20000 }, 26, 3);
    expect(line).toEqual({
      dailyRate: 5000,
      hourlyRate: 800,
      securityDeposit: 20000,
      billableHours: 26,
      days: 1,
      hours: 2,
      unitCharge: 6600,
      rentalCharge: 19800,
      deposit: 60000,
    });
  });

  it('sums lines into totals using integers only', () => {
    const lines = [
      priceLine({ dailyRate: 5000, hourlyRate: null, securityDeposit: 20000 }, 48, 2),
      priceLine({ dailyRate: 1500, hourlyRate: 300, securityDeposit: 5000 }, 48, 1),
    ];
    expect(totals(lines, 48)).toEqual({
      currency: 'PKR',
      billableHours: 48,
      rentalSubtotal: 20000 + 3000,
      depositTotal: 40000 + 5000,
      totalPayable: 68000,
    });
    for (const value of Object.values(totals(lines, 48))) {
      if (typeof value === 'number') expect(Number.isInteger(value)).toBe(true);
    }
  });

  it('rejects totals beyond the supported range', () => {
    expect(() =>
      priceLine({ dailyRate: 10_000_000, hourlyRate: null, securityDeposit: 0 }, 2160, 50_000),
    ).toThrow(/outside the supported range/);
  });
});

describe('quote version', () => {
  const equipment = { _id: '64b000000000000000000001' };
  const make = (dailyRate) => {
    const line = {
      equipment,
      quantity: 1,
      package: null,
      pricing: priceLine({ dailyRate, hourlyRate: null, securityDeposit: 0 }, 24, 1),
    };
    return quoteVersion({
      startAt: start,
      endAt: after(24 * H),
      lines: [line],
      pricing: totals([line.pricing], 24),
    });
  };

  it('changes when a price changes and is stable otherwise', () => {
    expect(make(5000)).toBe(make(5000));
    expect(make(5000)).not.toBe(make(5001));
    expect(make(5000)).toMatch(/^[a-f0-9]{64}$/);
  });
});
