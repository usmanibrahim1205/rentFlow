import { afterEach, describe, expect, it } from 'vitest';
import {
  karachiToday,
  rangeRole,
  selectDate,
  shiftDate,
  shiftMonth,
} from '../src/features/rental/calendarSelection.js';
import {
  clearGuestRecent,
  readGuestRecent,
  addGuestRecent,
} from '../src/features/browsing/browsingStorage.js';

describe('calendar selection (Batch A)', () => {
  it('first click sets the pickup date with a default time and asks for the return', () => {
    const next = selectDate({ start: '', end: '' }, '2027-03-10', 'start');
    expect(next).toEqual({ period: { start: '2027-03-10T10:00', end: '' }, phase: 'end' });
  });

  it('keeps chosen times and sets the return date', () => {
    const next = selectDate(
      { start: '2027-03-10T09:30', end: '2027-03-11T18:00' },
      '2027-03-14',
      'end',
    );
    expect(next).toEqual({
      period: { start: '2027-03-10T09:30', end: '2027-03-14T18:00' },
      phase: 'start',
    });
  });

  it('a return before the pickup becomes the new pickup', () => {
    const next = selectDate({ start: '2027-03-10T09:30', end: '' }, '2027-03-05', 'end');
    expect(next.period).toEqual({ start: '2027-03-05T09:30', end: '' });
    expect(next.phase).toBe('end');
  });

  it('a same-day return gets a later time (capped at 23:45)', () => {
    expect(selectDate({ start: '2027-03-10T09:00', end: '' }, '2027-03-10', 'end').period.end).toBe(
      '2027-03-10T13:00',
    );
    expect(selectDate({ start: '2027-03-10T22:00', end: '' }, '2027-03-10', 'end').period.end).toBe(
      '2027-03-10T23:45',
    );
  });

  it('moving the pickup past the return drops the return', () => {
    const next = selectDate(
      { start: '2027-03-10T10:00', end: '2027-03-12T10:00' },
      '2027-03-20',
      'start',
    );
    expect(next.period).toEqual({ start: '2027-03-20T10:00', end: '' });
  });

  it('ignores malformed dates', () => {
    const period = { start: '', end: '' };
    expect(selectDate(period, 'nope', 'start')).toEqual({ period, phase: 'start' });
  });

  it('marks range roles and shifts months and days across boundaries', () => {
    const period = { start: '2027-03-10T10:00', end: '2027-03-12T10:00' };
    expect(rangeRole(period, '2027-03-10')).toBe('start');
    expect(rangeRole(period, '2027-03-11')).toBe('between');
    expect(rangeRole(period, '2027-03-12')).toBe('end');
    expect(rangeRole(period, '2027-03-13')).toBeNull();
    expect(shiftMonth('2027-12', 1)).toBe('2028-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(shiftDate('2027-02-28', 1)).toBe('2027-03-01');
    expect(shiftDate('2027-03-01', -7)).toBe('2027-02-22');
  });

  it("uses Pakistan time for today's date", () => {
    // 20:00 UTC on 31 Dec is already 1 Jan in Karachi (UTC+5).
    expect(karachiToday(new Date('2026-12-31T20:00:00Z'))).toBe('2027-01-01');
  });
});

describe('guest recently viewed storage (Batch A)', () => {
  afterEach(() => clearGuestRecent());

  it('keeps one entry per listing, newest first, bounded', () => {
    addGuestRecent('equipment', 'drill');
    addGuestRecent('package', 'party');
    addGuestRecent('equipment', 'drill');
    const entries = readGuestRecent();
    expect(entries.map((e) => `${e.kind}:${e.slug}`)).toEqual(['equipment:drill', 'package:party']);

    for (let i = 0; i < 30; i += 1) addGuestRecent('equipment', `item-${i}`);
    expect(readGuestRecent()).toHaveLength(20);
  });

  it('ignores corrupt storage and invalid input', () => {
    localStorage.setItem('rentflow.recent', '{not json');
    expect(readGuestRecent()).toEqual([]);
    addGuestRecent('vendor', 'x');
    addGuestRecent('equipment', '');
    expect(readGuestRecent()).toEqual([]);
  });
});
