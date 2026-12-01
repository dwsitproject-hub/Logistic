import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { chooseNotifyRule, cleanNotifyRuleInput, validateNotifyRule, type NotifyRule, type NotifyRuleInput } from './notifyRules';
import {
  buildNotifyEmail,
  buildRuleTestEmail,
  chooseContractRowsPerPo,
  chooseNotifyAttachments,
  notifyShipmentScope,
  notifyRowsFromCargo,
  skippedAttachmentsNote,
  stripPortPrefix,
  type NotifyDocumentRow,
  DEFAULT_NOTIFY_BODY,
  buildPoTableHtml,
  buildQualityTableHtml,
  qualityFromPortRows,
  DEFAULT_NOTIFY_SUBJECT,
  fillPlaceholders,
  formatNotifyDate,
  formatNotifyQty,
  isProductionEnvironment,
  JPS_NOTIFY_NON_PRODUCTION_RECIPIENT,
  markAsTestMail,
  resolveNotifyRecipients,
  type NotifyData,
} from './notifyEmail';
import { findIntegration, findSetting, parseEmailList } from '../integrations/registry';

const data: NotifyData = {
  vessel: 'TB. TELUK BAJAU DELTA / BG. SMS 3002',
  commodity: 'CRUDE PALM OIL (CPO)',
  shipper: 'PT. BERAU KARETINDO LESTARI',
  loadingPort: 'LABANAN',
  dischargePort: 'BONTANG',
  masterPort: 'PORT BONTANG',
  qtyKg: 2645542,
  eta: '22 Nov 2026',
  incoterm: 'FOB',
  stoNumber: '1006021140',
  revision: 1,
  rows: [{ shipper: 'PT. BERAU KARETINDO LESTARI', contract: '027/BKL/CPO_EUP/X/2026', po: '1001033468', qtyKg: 2645542 }],
  quality: [{ port: 'LABANAN', values: { ffa: 3.5, mi: 0.25, dobi: 2.8, red: null, ds: 0, stone: null } }],
};

describe('Submit to Jetty email: wording', () => {
  it('writes the subject of the hand-written mail when the subject setting is empty', () => {
    const { subject } = buildNotifyEmail(data, {});
    expect(subject).toBe('UPCOMING Vessel EUP BONTANG - TB. TELUK BAJAU DELTA / BG. SMS 3002 - LABANAN to BONTANG');
    expect(DEFAULT_NOTIFY_SUBJECT).toContain('{revision_note}');
  });

  it('marks a resubmission in the subject, and only a resubmission', () => {
    expect(buildNotifyEmail({ ...data, revision: 2 }, {}).subject).toMatch(/ \(Revisi R2\)$/);
    expect(buildNotifyEmail(data, {}).subject).not.toContain('Revisi');
  });

  it('uses the subject and body from the settings, not the built-in ones', () => {
    const { subject, html } = buildNotifyEmail(data, { subject: 'Kapal {vessel} ETA {eta}', body: 'Halo\nSTO {sto_number}\n{po_table}' });
    expect(subject).toBe('Kapal TB. TELUK BAJAU DELTA / BG. SMS 3002 ETA 22 Nov 2026');
    expect(html).toContain('STO 1006021140');
    expect(html).toContain('<table');
    expect(html).not.toContain('Dengan Hormat');
  });

  it('fills every block of the built-in body and keeps the line breaks', () => {
    const { html } = buildNotifyEmail(data, {});
    for (const text of ['Dengan Hormat', 'VESSEL : TB. TELUK BAJAU DELTA / BG. SMS 3002', 'COMMODITY : CRUDE PALM OIL (CPO)', 'LOADING PORT : LABANAN', 'QTY : 2.645.542 Kg', 'ETA BONTANG : 22 Nov 2026', 'TERM : FOB', 'Demikian saya sampaikan']) {
      expect(html, text).toContain(text);
    }
    expect(html).toContain('<br>');
  });

  it('leaves a placeholder nobody defined as typed, so a typo in the setting is visible', () => {
    expect(fillPlaceholders('A {vesel} B {vessel}', { vessel: 'X' })).toBe('A {vesel} B X');
  });

  it('escapes what a vessel or shipper name could do to the HTML', () => {
    const { html } = buildNotifyEmail({ ...data, vessel: '<b>X</b> & Y' }, { body: '{vessel}' });
    expect(html).toContain('&lt;b&gt;X&lt;/b&gt; &amp; Y');
    expect(html).not.toContain('<b>X</b>');
  });
});

describe('Submit to Jetty email: Note with the Quality at Loading', () => {
  const none = { ffa: null, mi: null, dobi: null, red: null, ds: null, stone: null };

  it('is a table like the PO table: one row per loading port, one column per figure in Edit Shipment order, - for an empty or 0 one', () => {
    const html = buildQualityTableHtml(data.quality);
    for (const h of ['>Loading Port<', '>FFA<', '>M&amp;I<', '>DOBI<', '>Color<', '>D&amp;S<', '>Stone<']) expect(html, h).toContain(h);
    const cells = (html.match(/<td [^>]*>[^<]*<\/td>/g) ?? []).map((c) => c.replace(/<[^>]+>/g, ''));
    expect(cells).toEqual(['LABANAN', '3,5', '0,25', '2,8', '-', '-', '-']);
    const two = buildQualityTableHtml([
      { port: 'LABANAN', values: { ...none, ffa: 3.5, red: 25 } },
      { port: 'SAMPIT', values: { ...none, stone: 0.01 } },
    ]);
    expect(two.match(/<tr>/g)).toHaveLength(3);
    expect(two).toContain('>SAMPIT<');
    expect(two).toContain('0,01');
  });

  it('says the data is not in SAP across the row of a port with no figure, and for a shipment with no loading port', () => {
    const noFigure = buildQualityTableHtml([{ port: 'LABANAN', values: none }]);
    expect(noFigure).toContain('>LABANAN<');
    expect(noFigure).toContain('colspan="6"');
    expect(noFigure).toContain('belum tersedia di SAP');
    expect(buildQualityTableHtml([])).toContain('belum tersedia di SAP');
  });

  it('is the last block of the built-in mail, before the closing line, and {quality_note} works in a setting', () => {
    const { html } = buildNotifyEmail(data, {});
    expect(html).toContain('Note :<br><table');
    expect(html.indexOf('>Loading Port<')).toBeGreaterThan(html.indexOf('>TOTAL<'));
    expect(html.indexOf('>Loading Port<')).toBeLessThan(html.indexOf('Demikian saya sampaikan'));
    expect(buildNotifyEmail(data, { body: '{quality_note}' }).html).toContain('3,5');
  });

  it('lists a loading port once, takes a missing figure from the next row of that port, and skips the discharge port', () => {
    const rows = [
      { port_name: 'PORT LABANAN', is_discharge: false, q_ffa: '3.50', q_mi: null },
      { port_name: 'PORT LABANAN', is_discharge: false, q_ffa: '9.99', q_mi: '0.20' },
      { port_name: 'PORT BONTANG', is_discharge: true, q_ffa: '1.00' },
    ];
    expect(qualityFromPortRows(rows)).toEqual([{ port: 'LABANAN', values: { ffa: 3.5, mi: 0.2, dobi: null, red: null, ds: null, stone: null } }]);
  });
});

describe('Submit to Jetty email: PO table and figures', () => {
  it('has the Keterangan column of the hand-written mail, blank', () => {
    const html = buildPoTableHtml([{ shipper: 'A', contract: 'C1', po: 'P1', qtyKg: 1000 }]);
    expect(html).toContain('>Keterangan<');
    expect(html.match(/<td style="[^"]*"><\/td>/g)).toHaveLength(2);
  });

  it('lists each PO and a TOTAL that adds them', () => {
    const html = buildPoTableHtml([
      { shipper: 'A', contract: 'C1', po: 'P1', qtyKg: 1000 },
      { shipper: 'B', contract: 'C2', po: 'P2', qtyKg: 2500.5 },
    ]);
    expect(html).toContain('>P1<');
    expect(html).toContain('>P2<');
    expect(html).toContain('TOTAL');
    expect(html).toContain('3.500,5');
  });

  it('writes a quantity with dots for thousands and a missing one as a dash', () => {
    expect(formatNotifyQty(2645542)).toBe('2.645.542');
    expect(formatNotifyQty(null)).toBe('-');
  });

  it('writes the ETA date in Jakarta time and a missing one as a dash', () => {
    expect(formatNotifyDate('2026-11-21T20:00:00Z')).toBe('22 Nov 2026');
    expect(formatNotifyDate(null)).toBe('-');
    expect(formatNotifyDate('not a date')).toBe('-');
  });
});

describe('Submit to Jetty email: settings and rules', () => {
  const jps = findIntegration('jps')!;

  it('keeps only the master switch among the integration settings; recipients and wording live in the rules', () => {
    // the master switch is now filed under Integrations > Email (the key is the same)
    expect(findSetting(findIntegration('email')!, 'JPS_NOTIFY_ENABLED')).toBeTruthy();
    for (const key of ['JPS_NOTIFY_TO', 'JPS_NOTIFY_CC', 'JPS_NOTIFY_SUBJECT', 'JPS_NOTIFY_BODY']) {
      expect(findSetting(jps, key), key).toBeUndefined();
    }
  });

  it('splits a recipient list on commas, semicolons and line breaks, and drops a repeat', () => {
    const parsed = parseEmailList('a@x.com, b@x.com;\nA@x.com\r\n c@y.org ');
    expect(parsed.valid).toEqual(['a@x.com', 'b@x.com', 'c@y.org']);
    expect(parsed.invalid).toEqual([]);
  });

  const rule = (over: Partial<NotifyRuleInput> = {}): NotifyRuleInput => ({
    port: 'PORT BONTANG',
    enabled: true,
    emailTo: 'a@x.com',
    emailCc: '',
    subject: 'UPCOMING {vessel}',
    body: 'Dengan Hormat,\n\n{po_table}',
    ...over,
  });

  it('accepts a rule with spaces, line breaks and Indonesian text', () => {
    expect(validateNotifyRule(rule())).toEqual([]);
  });

  it('refuses an address that is not one, naming it, and a rule that is on with nobody to send to', () => {
    expect(validateNotifyRule(rule({ emailTo: 'a@x.com, nope' })).join(' ')).toContain('nope');
    expect(validateNotifyRule(rule({ emailTo: '' })).join(' ')).toContain('at least one address');
    expect(validateNotifyRule(rule({ emailTo: '', enabled: false }))).toEqual([]);
  });

  it('refuses a control character, a two-line subject and a body that is too long', () => {
    expect(validateNotifyRule(rule({ body: 'bad \u0001 text' })).join(' ')).toContain('control character');
    expect(validateNotifyRule(rule({ subject: 'a\nb' })).join(' ')).toContain('one line');
    expect(validateNotifyRule(rule({ body: 'x'.repeat(8001) })).join(' ')).toContain('8000');
  });

  it('cleans what a text box leaves: line breaks settled, ends trimmed, port in upper case, a blank port is the default', () => {
    const cleaned = cleanNotifyRuleInput({ port: ' port  bontang ', enabled: 'true', emailTo: ' a@x.com \r\n', emailCc: '', subject: ' S ', body: 'x\r\ny\n' });
    expect(cleaned).toEqual({ port: 'PORT BONTANG', enabled: true, emailTo: 'a@x.com', emailCc: '', subject: 'S', body: 'x\ny' });
    expect(cleanNotifyRuleInput({ port: '  ' }).port).toBeNull();
  });

  const rules = (ports: Array<[string | null, boolean]>): NotifyRule[] =>
    ports.map(([port, enabled], i) => ({ id: String(i), port, enabled, emailTo: 'a@x.com', emailCc: '', subject: '', body: '', updatedAt: null }));

  it('picks the rule of the shipment\'s own port, else the default, else none', () => {
    const all = rules([[null, true], ['PORT BONTANG', true], ['PORT LUBUK GAUNG', true]]);
    expect(chooseNotifyRule(all, 'PORT BONTANG')?.port).toBe('PORT BONTANG');
    expect(chooseNotifyRule(all, ' port lubuk  gaung ')?.port).toBe('PORT LUBUK GAUNG');
    expect(chooseNotifyRule(all, 'PORT DUMAI')?.port).toBeNull();
    expect(chooseNotifyRule(all, '')?.port).toBeNull();
    expect(chooseNotifyRule(rules([['PORT BONTANG', true]]), 'PORT DUMAI')).toBeNull();
  });

  it('a switched-off rule of a port still wins over the default, so that port sends nothing', () => {
    const all = rules([[null, true], ['PORT BONTANG', false]]);
    const chosen = chooseNotifyRule(all, 'PORT BONTANG');
    expect(chosen?.port).toBe('PORT BONTANG');
    expect(chosen?.enabled).toBe(false);
  });

  it('seeds the default rule with the built-in subject (migration 271) and brings its body to the built-in one (migration 275)', () => {
    const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', 'database', 'migrations', file), 'utf8').replace(/\r\n/g, '\n');
    expect(read('271_jps_notify_rules.sql')).toContain(DEFAULT_NOTIFY_SUBJECT);
    const m275 = read('275_jps_notify_quality_note.sql');
    expect(m275).toContain(`$new$${DEFAULT_NOTIFY_BODY}$new$`);
    // 275 only replaces a body that is still the one 271 seeded: the built-in body without its "Note :" block.
    const oldBody = DEFAULT_NOTIFY_BODY.replace('Note :\n{quality_note}\n\n', '');
    expect(m275).toContain(`$old$${oldBody}$old$`);
    expect(read('271_jps_notify_rules.sql')).toContain(oldBody);
  });

  it('builds a test mail from a rule draft with example values, marked as a test', () => {
    const mail = buildRuleTestEmail({ port: 'PORT LUBUK GAUNG', subject: '', body: '' });
    expect(mail.subject.startsWith('[TEST] UPCOMING Vessel EUP LUBUK GAUNG')).toBe(true);
    expect(mail.html).toContain('data contoh');
    expect(mail.html).toContain('<table');
  });
});

describe('Submit to Jetty email: who receives it outside production', () => {
  const to = 'a@x.com, b@x.com';
  const cc = 'c@x.com\nA@x.com';

  it('production uses the configured To and cc, without a repeat across the two', () => {
    const r = resolveNotifyRecipients(to, cc, true);
    expect(r).toMatchObject({ to: ['a@x.com', 'b@x.com'], cc: ['c@x.com'], redirected: false, configuredCount: 3 });
  });

  it('production copies the person who submitted, once: not again when they are already in To or cc', () => {
    expect(resolveNotifyRecipients(to, cc, true, 'Ryan.Pohan@energi-up.com').cc).toEqual(['c@x.com', 'Ryan.Pohan@energi-up.com']);
    expect(resolveNotifyRecipients(to, cc, true, 'b@x.com').cc).toEqual(['c@x.com']);
    expect(resolveNotifyRecipients(to, cc, true, 'C@x.com').cc).toEqual(['c@x.com']);
    expect(resolveNotifyRecipients(to, undefined, true, 'me@x.com').cc).toEqual(['me@x.com']);
  });

  it('no submitter, or an address that is not valid, adds nobody', () => {
    for (const bad of [null, undefined, '', 'not an address']) expect(resolveNotifyRecipients(to, cc, true, bad).cc).toEqual(['c@x.com']);
  });

  it('outside production the submitter is NOT copied: only the test address receives it', () => {
    const r = resolveNotifyRecipients(to, cc, false, 'someone@x.com');
    expect(r.to).toEqual([JPS_NOTIFY_NON_PRODUCTION_RECIPIENT]);
    expect(r.cc).toEqual([]);
  });

  it('anywhere else only the test address gets it, no cc, whatever is configured', () => {
    const r = resolveNotifyRecipients(to, cc, false);
    expect(r.to).toEqual([JPS_NOTIFY_NON_PRODUCTION_RECIPIENT]);
    expect(r.cc).toEqual([]);
    expect(r.redirected).toBe(true);
    expect(r.configuredCount).toBe(3);
  });

  it('a test host with nothing configured still sends to the test address; production with nothing sends to nobody', () => {
    expect(resolveNotifyRecipients(undefined, undefined, false).to).toEqual([JPS_NOTIFY_NON_PRODUCTION_RECIPIENT]);
    expect(resolveNotifyRecipients(undefined, undefined, true).to).toEqual([]);
  });

  it('counts as production only for KLIP_ENV prod / production; unset or sit fails safe', () => {
    const before = process.env.KLIP_ENV;
    try {
      for (const [value, expected] of [['prod', true], ['production', true], ['PROD', true], ['sit', false], ['', false], [undefined, false]] as const) {
        if (value === undefined) delete process.env.KLIP_ENV;
        else process.env.KLIP_ENV = value;
        expect(isProductionEnvironment(), String(value)).toBe(expected);
      }
    } finally {
      if (before === undefined) delete process.env.KLIP_ENV;
      else process.env.KLIP_ENV = before;
    }
  });

  it('marks a test mail in the subject and the body, and says how many people production would mail', () => {
    const marked = markAsTestMail({ subject: 'UPCOMING Vessel X', html: '<p>isi</p>' }, 61);
    expect(marked.subject).toBe('[TEST] UPCOMING Vessel X');
    expect(marked.html).toContain('61 penerima');
    expect(marked.html).toContain('<p>isi</p>');
  });
});

describe('Submit to Jetty email: attachments and the loading port', () => {
  const rows: NotifyDocumentRow[] = [
    { document_type: 'BL', file_name: 'bl.pdf', file_path: 'p/bl.pdf' },
    { document_type: 'CONTRACT', file_name: 'contract.pdf', file_path: 'p/contract.pdf' },
    { document_type: 'SI', file_name: 'si.pdf', file_path: 'p/si.pdf' },
  ];
  const resolve = (p: string) => `/uploads/${p}`;
  const MB = 1024 * 1024;

  it('attaches Contract, SI and BL, in that order, under their own file names', () => {
    const out = chooseNotifyAttachments(rows, () => MB, resolve);
    expect(out.attachments.map((a) => a.filename)).toEqual(['contract.pdf', 'si.pdf', 'bl.pdf']);
    expect(out.attachments[0].path).toBe('/uploads/p/contract.pdf');
    expect(out.skipped).toEqual([]);
  });

  it('attaches every Loading file after Contract, SI and BL, each under its own name', () => {
    const withLoading: NotifyDocumentRow[] = [
      { document_type: 'SLD', file_name: 'loading-1.pdf', file_path: 'p/l1.pdf', label: 'Loading: loading-1.pdf' },
      ...rows,
      { document_type: 'SLD', file_name: 'loading-2.pdf', file_path: 'p/l2.pdf', label: 'Loading: loading-2.pdf' },
    ];
    const out = chooseNotifyAttachments(withLoading, () => MB, resolve);
    expect(out.attachments.map((a) => a.filename)).toEqual(['contract.pdf', 'si.pdf', 'bl.pdf', 'loading-1.pdf', 'loading-2.pdf']);
  });

  it('when the total is over the limit the Loading files give way first, and the note names each one by its file', () => {
    const withLoading: NotifyDocumentRow[] = [...rows, { document_type: 'SLD', file_name: 'loading-big.pdf', file_path: 'p/lb.pdf', label: 'Loading: loading-big.pdf' }];
    const size = (p: string) => (p.endsWith('lb.pdf') ? 12 * MB : 2 * MB);
    const out = chooseNotifyAttachments(withLoading, size, resolve, 15 * MB);
    expect(out.attachments.map((a) => a.filename)).toEqual(['contract.pdf', 'si.pdf', 'bl.pdf']);
    expect(out.skipped).toEqual([{ kind: 'Loading: loading-big.pdf', reason: 'ukuran melebihi batas lampiran' }]);
  });

  it('skips a file that is not on disk and says so, and keeps the others', () => {
    const out = chooseNotifyAttachments(rows, (p) => (p.endsWith('si.pdf') ? null : MB), resolve);
    expect(out.attachments.map((a) => a.filename)).toEqual(['contract.pdf', 'bl.pdf']);
    expect(out.skipped).toEqual([{ kind: 'Shipping Instruction', reason: 'file tidak ditemukan di server' }]);
  });

  it('never cuts a file: one that would pass the limit is skipped, a smaller one after it still fits', () => {
    const size = (p: string) => (p.endsWith('contract.pdf') ? 10 * MB : p.endsWith('si.pdf') ? 8 * MB : 2 * MB);
    const out = chooseNotifyAttachments(rows, size, resolve, 15 * MB);
    expect(out.attachments.map((a) => a.filename)).toEqual(['contract.pdf', 'bl.pdf']);
    expect(out.skipped).toEqual([{ kind: 'Shipping Instruction', reason: 'ukuran melebihi batas lampiran' }]);
  });

  it('with no document there is nothing to attach and nothing to say', () => {
    expect(chooseNotifyAttachments([], () => MB, resolve)).toEqual({ attachments: [], skipped: [] });
    expect(skippedAttachmentsNote([])).toBe('');
  });

  describe('which shipments the mail reads its documents from', () => {
    it('every shipment of the voyage counts for the documents (a COMPLETED sibling of the same operation included), and the POs come back sorted and unique', () => {
      const out = notifyShipmentScope(
        [
          { id: 's1', po_key: 'PO-B', status: 'IN_PROGRESS' },
          { id: 's2', po_key: 'PO-A', status: 'COMPLETED' },
          { id: 's3', po_key: 'PO-B', status: 'PLANNED' },
        ],
        ['s1'],
      );
      expect(out.shipmentIds).toEqual(['s1', 's2', 's3']);
      expect(out.poKeys).toEqual(['PO-A', 'PO-B']);
    });

    it('a CANCELLED shipment keeps its documents in reach but does not add its PO (it would be reported as a missing Contract)', () => {
      const out = notifyShipmentScope(
        [
          { id: 's1', po_key: 'PO-A', status: 'IN_PROGRESS' },
          { id: 's2', po_key: 'PO-X', status: 'CANCELLED' },
        ],
        ['s1'],
      );
      expect(out.shipmentIds).toEqual(['s1', 's2']);
      expect(out.poKeys).toEqual(['PO-A']);
    });

    it('with no row at all the shipments the sweep found are used, and the POs are asked for separately', () => {
      expect(notifyShipmentScope([], ['s9'])).toEqual({ shipmentIds: ['s9'], poKeys: [] });
    });

    it('a shipment with no PO key adds none', () => {
      expect(notifyShipmentScope([{ id: 's1', po_key: null, status: 'PLANNED' }], ['s1']).poKeys).toEqual([]);
    });
  });

  describe('one Contract per PO of the STO (KLIP first, else Commercial Documents)', () => {
    const src = (poKey: string, fileName = 'contract.pdf') => ({ poKey, fileName, filePath: `p/${poKey}/${fileName}` });

    it('a PO keeps its own KLIP Contract even when Commercial Documents has one', () => {
      const out = chooseContractRowsPerPo(['PO-A'], [src('PO-A', 'klip.pdf')], [src('PO-A', 'cod.pdf')]);
      expect(out.rows.map((r) => r.file_path)).toEqual(['p/PO-A/klip.pdf']);
      expect(out.missing).toEqual([]);
    });

    it('a PO with none in KLIP takes the one from Commercial Documents', () => {
      const out = chooseContractRowsPerPo(['PO-A'], [], [src('PO-A', 'cod.pdf')]);
      expect(out.rows.map((r) => r.file_path)).toEqual(['p/PO-A/cod.pdf']);
    });

    it('three POs give three Contracts in the order of the POs, named with their PO so equal file names stay apart', () => {
      const out = chooseContractRowsPerPo(['PO-A', 'PO-B', 'PO-C'], [src('PO-B')], [src('PO-C'), src('PO-A')]);
      expect(out.rows.map((r) => r.file_name)).toEqual(['PO-A_contract.pdf', 'PO-B_contract.pdf', 'PO-C_contract.pdf']);
      expect(out.rows.map((r) => r.label)).toEqual(['Contract PO PO-A', 'Contract PO PO-B', 'Contract PO PO-C']);
    });

    it('one PO keeps the plain file name and the plain label', () => {
      const [row] = chooseContractRowsPerPo(['PO-A'], [src('PO-A')], []).rows;
      expect(row.file_name).toBe('contract.pdf');
      expect(row.label).toBeUndefined();
    });

    it('a PO with a Contract nowhere is reported as missing, the others still go', () => {
      const out = chooseContractRowsPerPo(['PO-A', 'PO-B'], [src('PO-A')], []);
      expect(out.rows).toHaveLength(1);
      expect(out.missing).toEqual(['PO-B']);
    });

    it('a Contract that is not on disk is named by its PO in the note, not just "Contract"', () => {
      const rows = chooseContractRowsPerPo(['PO-A', 'PO-B'], [src('PO-A'), src('PO-B')], []).rows;
      const out = chooseNotifyAttachments(rows, (p) => (p.includes('PO-B') ? null : MB), resolve);
      expect(out.attachments.map((a) => a.filename)).toEqual(['PO-A_contract.pdf']);
      expect(out.skipped).toEqual([{ kind: 'Contract PO PO-B', reason: 'file tidak ditemukan di server' }]);
    });
  });

  it('names what was left out in a line under the mail', () => {
    const note = skippedAttachmentsNote([{ kind: 'Bill of Lading', reason: 'file tidak ditemukan di server' }]);
    expect(note).toContain('Bill of Lading');
    expect(note).toContain('tidak disertakan');
  });

  it('writes a loading port without the PORT prefix, as the discharge port is', () => {
    expect(stripPortPrefix('PORT LABANAN')).toBe('LABANAN');
    expect(stripPortPrefix('  port  Lubuk Gaung ')).toBe('Lubuk Gaung');
    expect(stripPortPrefix('LABANAN')).toBe('LABANAN');
    expect(stripPortPrefix(null)).toBe('');
  });
});

describe('Submit to Jetty email: a B2B chain is written as its parent', () => {
  const cargo = [{ contract_no: '1004033142', po_no: '1001033142' }];
  const suppliers = new Map([['1004033142', 'TRITUNGGAL SENTRA BUANA PT.']]);

  it('names the parent (PO, contract, supplier) and carries the quantity of the child shipment, once', () => {
    const rows = notifyRowsFromCargo(
      cargo,
      [{ contract: '1004033142', po: '1001033142', qtyKg: 4_495_000, originContract: '9144101942', originPo: '9141001942', originSupplier: 'BUMI INDAWA' }],
      suppliers,
    );
    expect(rows).toEqual([{ shipper: 'BUMI INDAWA', contract: '9144101942', po: '9141001942', qtyKg: 4_495_000 }]);
  });

  it('lists a parent only once when two cargo lines belong to it', () => {
    const rows = notifyRowsFromCargo(
      [...cargo, { contract_no: '1004033999', po_no: '1001033999' }],
      [
        { contract: '1004033142', po: '1001033142', qtyKg: 2_000_000, originContract: '9144101942', originPo: '9141001942', originSupplier: 'BUMI INDAWA' },
        { contract: '1004033999', po: '1001033999', qtyKg: 2_000_000, originContract: '9144101942', originPo: '9141001942', originSupplier: 'BUMI INDAWA' },
      ],
      suppliers,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].contract).toBe('9144101942');
  });

  it('writes an ordinary PO as it is, with its own supplier and the quantity of its shipment', () => {
    const rows = notifyRowsFromCargo(cargo, [{ contract: '1004033142', po: '1001033142', qtyKg: 2_000_000 }], suppliers);
    expect(rows).toEqual([{ shipper: 'TRITUNGGAL SENTRA BUANA PT.', contract: '1004033142', po: '1001033142', qtyKg: 2_000_000 }]);
  });

  it('a PO with no Delivery Qty has no quantity (the dash), and still appears', () => {
    const rows = notifyRowsFromCargo(cargo, [{ contract: '1004033142', po: '1001033142', qtyKg: null }], suppliers);
    expect(rows[0].qtyKg).toBeNull();
  });
});
