import { describe, expect, it } from 'vitest';
import { combinePaymentStatuses, contractPaymentStatus } from './contractPaymentStatus';

describe('contractPaymentStatus (the Contracts page rule)', () => {
  it('is PAID with a Payoff Date, PENDING with only a due date, and - with neither', () => {
    expect(contractPaymentStatus({ hasPayoffDate: true, hasDueDate: true })).toBe('PAID');
    expect(contractPaymentStatus({ hasPayoffDate: true, hasDueDate: false })).toBe('PAID');
    expect(contractPaymentStatus({ hasPayoffDate: false, hasDueDate: true })).toBe('PENDING');
    expect(contractPaymentStatus({ hasPayoffDate: false, hasDueDate: false })).toBe('-');
  });
});

describe('combinePaymentStatuses (a row that stands for several contracts)', () => {
  it('is PAID only when every contract is paid, PARTIAL when some are', () => {
    expect(combinePaymentStatuses(['PAID', 'PAID'])).toBe('PAID');
    expect(combinePaymentStatuses(['PAID', 'PENDING'])).toBe('PARTIAL');
    expect(combinePaymentStatuses(['PAID', '-'])).toBe('PARTIAL');
  });
  it('is PENDING when none is paid and one is pending, else -', () => {
    expect(combinePaymentStatuses(['PENDING', '-'])).toBe('PENDING');
    expect(combinePaymentStatuses(['-', '-'])).toBe('-');
    expect(combinePaymentStatuses([])).toBe('-');
    expect(combinePaymentStatuses([null, undefined])).toBe('-');
  });
});
