import { describe, expect, it, vi } from 'vitest';

vi.mock('../database/connection', () => ({ query: vi.fn() }));

import { requestNeedsLivePath } from './truckingSupplierViews.service';

describe('requestNeedsLivePath', () => {
  it('lets the toolbar scope (dates, plant, product, incoterm, supplier) through', () => {
    const cf = JSON.stringify({ product: { type: 'multi', values: ['CPO'] }, incoterm: { type: 'multi', values: ['FRC'] }, supplier: { type: 'multi', values: ['A'] } });
    expect(requestNeedsLivePath({ dateFrom: '2026-01-01', dateTo: '2026-12-11', plant: ['BONTANG'], columnFilters: cf })).toBe(false);
    expect(requestNeedsLivePath({})).toBe(false);
  });

  it('sends anything the stage snapshot cannot express to the live list', () => {
    expect(requestNeedsLivePath({ search: 'abc' })).toBe(true);
    expect(requestNeedsLivePath({ lateIndicator: 'LATE' })).toBe(true);
    expect(requestNeedsLivePath({ sourceType: 'Interco' })).toBe(true);
    expect(requestNeedsLivePath({ sto: '1004' })).toBe(true);
    expect(requestNeedsLivePath({ columnFilters: JSON.stringify({ po_number: { type: 'text', value: '10' } }) })).toBe(true);
  });

  it('ignores the "ALL" placeholders and a one-letter search', () => {
    expect(requestNeedsLivePath({ lateIndicator: 'ALL', sourceType: 'ALL', search: 'a' })).toBe(false);
  });
});
