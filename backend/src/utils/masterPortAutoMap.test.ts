import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryMock = vi.fn();
vi.mock('../database/connection', () => ({
  query: (...args: unknown[]) => queryMock(...args),
  default: { connect: vi.fn() },
}));
vi.mock('./logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { autoMapSapPortTexts, suggestPortForSapText, type MasterPortRef } from './masterPortAutoMap';

const U = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const BONTANG: MasterPortRef = { id: U(1), port: 'PORT BONTANG' };
const BATAM: MasterPortRef = { id: U(2), port: 'PORT BATAM' };
const KIJING: MasterPortRef = { id: U(3), port: 'PORT PELINDO KIJING' };
const MARUNDA: MasterPortRef = { id: U(4), port: 'PORT MARUNDA CENTRAL (MCT)' };
const KUBU: MasterPortRef = { id: U(5), port: 'PORT KUBU' };
const SHORT: MasterPortRef = { id: U(6), port: 'PORT ABC' };
const PORTS = [BONTANG, BATAM, KIJING, MARUNDA, KUBU, SHORT];

beforeEach(() => queryMock.mockReset());

describe('suggestPortForSapText: a plant name that ENDS with a Master Port', () => {
  it('maps the two names seen on production to PORT BONTANG', () => {
    expect(suggestPortForSapText('PLANT EUP BONTANG', PORTS)).toBe(BONTANG);
    expect(suggestPortForSapText('EUP PALM & LAURIC BONTANG', PORTS)).toBe(BONTANG);
    expect(suggestPortForSapText('eup  palm & lauric  bontang', PORTS)).toBe(BONTANG);
  });

  it('is never applied to a TRADING plant (they stay without a port by decision)', () => {
    expect(suggestPortForSapText('TSB TRADING PLANT 1 BONTANG', PORTS)).toBeNull();
    expect(suggestPortForSapText('EUP TRADING PLANT', PORTS)).toBeNull();
  });

  it('is never applied to a price term in front', () => {
    expect(suggestPortForSapText('CIF BATAM', PORTS)).toBeNull();
    expect(suggestPortForSapText('FOB BONTANG', PORTS)).toBeNull();
  });

  it('needs a whole word group at the END, not a fragment or a word in the middle', () => {
    expect(suggestPortForSapText('PLANT EUP BONTANGAN', PORTS)).toBeNull();
    expect(suggestPortForSapText('BONTANG PLANT EUP', PORTS)).toBeNull();
    expect(suggestPortForSapText('PLANT EUP BATAM BARAT', PORTS)).toBeNull();
  });

  it('needs at least two words (a single word that is a port is the resolver\'s job) and a port name of 4+ characters', () => {
    expect(suggestPortForSapText('BONTANG', PORTS)).toBeNull();
    expect(suggestPortForSapText('PORT BONTANG', PORTS)).toBeNull();
    expect(suggestPortForSapText('PLANT EUP ABC', PORTS)).toBeNull();
  });

  it('takes the longest port that ends the text', () => {
    const both = [...PORTS, { id: U(7), port: 'PORT CENTRAL (MCT)' }];
    expect(suggestPortForSapText('PLANT X MARUNDA CENTRAL MCT', both)).toBe(MARUNDA);
  });

  it('leaves alone what no port ends (PORT KIJING is a SHORTER name of PORT PELINDO KIJING: a person confirms that one)', () => {
    expect(suggestPortForSapText('PORT KIJING', PORTS)).toBeNull();
    expect(suggestPortForSapText('PLANT CRC TANGERANG', PORTS)).toBeNull();
  });

  it('ignores a DHM-deleted style duplicate: the PORT-prefixed spelling of the same identity wins', () => {
    const dup = [{ id: U(8), port: 'BONTANG' }, BONTANG];
    expect(suggestPortForSapText('PLANT EUP BONTANG', dup)).toBe(BONTANG);
  });
});

describe('autoMapSapPortTexts', () => {
  it('files the recognised texts, skips the rest, and re-resolves the ids once', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [{ txt: 'PLANT EUP BONTANG' }, { txt: 'TSB TRADING PLANT 1' }, { txt: 'CIF JAKARTA' }, { txt: 'EUP PALM & LAURIC BONTANG' }] })
      .mockResolvedValueOnce({ rows: PORTS.map((p) => ({ id: p.id, port: p.port })) })
      .mockResolvedValueOnce({ rows: [{ sap_name: 'PLANT EUP BONTANG' }, { sap_name: 'EUP PALM & LAURIC BONTANG' }] })
      .mockResolvedValueOnce({ rows: [{ changed: 24 }] });
    const result = await autoMapSapPortTexts();
    expect(result.considered).toBe(4);
    expect(result.added).toEqual([
      { sapName: 'PLANT EUP BONTANG', port: 'PORT BONTANG' },
      { sapName: 'EUP PALM & LAURIC BONTANG', port: 'PORT BONTANG' },
    ]);
    const insert = queryMock.mock.calls[2];
    expect(String(insert[0])).toContain('ON CONFLICT DO NOTHING');
    expect(insert[1]).toEqual([[BONTANG.id, BONTANG.id], ['PLANT EUP BONTANG', 'EUP PALM & LAURIC BONTANG']]);
    expect(String(queryMock.mock.calls[3][0])).toContain('klip_refresh_master_port_ids');
  });

  it('does nothing (no insert, no refresh) when no text is recognised', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [{ txt: 'TSB TRADING PLANT 1' }] })
      .mockResolvedValueOnce({ rows: PORTS.map((p) => ({ id: p.id, port: p.port })) });
    const result = await autoMapSapPortTexts();
    expect(result.added).toEqual([]);
    expect(queryMock).toHaveBeenCalledTimes(2);
  });

  it('a name that is already some port\'s (the insert returns nothing) is not reported and nothing is refreshed', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [{ txt: 'PLANT EUP BONTANG' }] })
      .mockResolvedValueOnce({ rows: PORTS.map((p) => ({ id: p.id, port: p.port })) })
      .mockResolvedValueOnce({ rows: [] });
    const result = await autoMapSapPortTexts();
    expect(result.added).toEqual([]);
    expect(queryMock).toHaveBeenCalledTimes(3);
  });

  it('never throws: a database error leaves the import and the startup untouched', async () => {
    queryMock.mockRejectedValueOnce(new Error('db down'));
    await expect(autoMapSapPortTexts()).resolves.toEqual({ considered: 0, added: [] });
  });

  it('does nothing when no discharge text is unresolved', async () => {
    queryMock.mockResolvedValueOnce({ rows: [] });
    const result = await autoMapSapPortTexts();
    expect(result).toEqual({ considered: 0, added: [] });
    expect(queryMock).toHaveBeenCalledTimes(1);
  });
});
