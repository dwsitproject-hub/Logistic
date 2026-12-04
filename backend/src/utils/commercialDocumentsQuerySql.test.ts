import { describe, expect, it } from 'vitest';
import {
  buildCommercialDocumentsBaseCte,
  buildCommercialDocumentsCompletenessByPlantQuery,
  buildCommercialDocumentsListQuery,
  buildCommercialDocumentsSummaryQuery,
  commercialCompletenessPct,
  COMMERCIAL_DOCUMENT_SLOT_COUNT,
} from './commercialDocumentsQuerySql';
import { buildCommercialDocumentsCompletenessByCreatorQuery, buildCommercialDocumentsListQuery as buildListForArchive, COMMERCIAL_ARCHIVE_BEFORE } from './commercialDocumentsQuerySql';

/** The slots of a PO: 12 for a shipment PO (the BL / SI uploaded in KLIP is the twelfth), 11 for any other. */
const SLOTS = "(CASE WHEN UPPER(TRIM(COALESCE(e.transport_mode, ''))) IN ('SEA', 'MIX') THEN 12 ELSE 11 END)";

describe('commercialDocumentsQuerySql Region/Site', () => {
  it('plant_site uses Discharge Destination with B2B overlay, not master_plants.group_plant', () => {
    const cte = buildCommercialDocumentsBaseCte();
    expect(cte).toContain('discharge_destination');
    expect(cte).toContain('b2b_ending_child_snapshot');
    expect(cte).not.toContain('master_plants');
    expect(cte).not.toContain('group_plant');
  });

  it('filters plant= by destinasi case-insensitively and ignores Blank', () => {
    const { sql, values } = buildCommercialDocumentsListQuery({
      plant: ['BONTANG', 'Blank'],
      page: 1,
      limit: 50,
    });
    expect(sql).toContain("UPPER(NULLIF(TRIM(e.plant_site), 'Blank'))");
    expect(values).toContain('BONTANG');
    expect(values).not.toContain('Blank');
  });

  it('empty plant filter does not restrict destinasi (including Blank rows)', () => {
    const { sql } = buildCommercialDocumentsListQuery({ page: 1, limit: 50 });
    expect(sql).not.toContain('UPPER(NULLIF(TRIM(e.plant_site)');
  });

  it('orders by requested column then stable tie-breakers (all pages)', () => {
    const { sql } = buildCommercialDocumentsListQuery({
      page: 1,
      limit: 50,
      sortKey: 'po_number',
      sortDir: 'asc',
    });
    expect(sql).toContain('ORDER BY e.po_number ASC NULLS LAST, e.contract_ext_no ASC, e.contract_id ASC');
    expect(sql).not.toContain('ORDER BY e.contract_date DESC NULLS LAST, e.contract_ext_no ASC, e.contract_id ASC');
  });

  it('defaults ORDER BY contract_date DESC when sortKey is missing', () => {
    const { sql } = buildCommercialDocumentsListQuery({ page: 1, limit: 50 });
    expect(sql).toContain('ORDER BY e.contract_date DESC NULLS LAST');
  });

  it('selects payoff_date from SAP / MV / payments and new doc flags', () => {
    const cte = buildCommercialDocumentsBaseCte();
    expect(cte).toContain("->>'payoff_date'");
    expect(cte).toContain("'Payoff Date'");
    expect(cte).toContain('pay.payoff_date');
    expect(cte).toContain('AS payoff_date');
    expect(cte).toContain('AS doc_draft_contract');
    expect(cte).toContain('AS doc_berita_acara');
    expect(cte).toContain('AS doc_bea_cukai');
    expect(cte).toContain('AS doc_delivery_order');
  });
});

describe('commercialDocumentsQuerySql SAP OA amounts', () => {
  const cte = buildCommercialDocumentsBaseCte();

  it('selects the four OA amounts from the latest SAP row', () => {
    for (const col of ['vessel_oa_budget', 'vessel_oa_actual', 'truck_oa_budget', 'truck_oa_actual']) {
      expect(cte).toContain(`AS ${col},`);
    }
    expect(cte).toContain("latest_spd.data->'raw'->>'Vessel OA Budget'");
    expect(cte).toContain("latest_spd.data->'raw'->>'Vessel OA Actual'");
    expect(cte).toContain("latest_spd.data->'raw'->>'Trucking OA Budget'");
    expect(cte).toContain("latest_spd.data->'raw'->>'Trucking OA Actual'");
  });

  it('reads Trucking OA before the Truck OA spelling, and turns text that is not a number into NULL instead of failing', () => {
    expect(cte.indexOf("->>'Trucking OA Budget'")).toBeLessThan(cte.indexOf("->>'Truck OA Budget'"));
    expect(cte).toContain("~ '^-?[0-9]+(\\.[0-9]+)?$' THEN");
  });

  it('can be sorted by each of them', () => {
    for (const key of ['vessel_oa_budget', 'vessel_oa_actual', 'truck_oa_budget', 'truck_oa_actual']) {
      const { sql } = buildCommercialDocumentsListQuery({ page: 1, limit: 10, sortKey: key, sortDir: 'asc' });
      expect(sql).toContain(`ORDER BY e.${key} ASC NULLS LAST`);
    }
  });
});

describe('commercialDocumentsQuerySql summary cards', () => {
  const scope = { dateFrom: '2026-01-01', dateTo: '2026-10-05', product: 'CPO', plant: ['BONTANG'] };

  it('counts every document type in one pass over all contracts in scope (not only open)', () => {
    const { sql } = buildCommercialDocumentsSummaryQuery(scope);
    expect(sql).toContain('COUNT(*)::int AS total_contract_count');
    for (const key of [
      'draft_contract',
      'contract',
      'addendum_contract',
      'berita_acara',
      'bea_cukai',
      'sppb',
      'sppd',
      'delivery_order',
      'invoice_fp_full',
    ]) {
      expect(sql).toContain(`FILTER (WHERE e.doc_${key})::int AS uploaded_${key}`);
    }
    expect(sql).not.toContain('is_open = true');
  });

  it('Invoice + FP DP and Payoff count only the POs that have a DP / Payoff date in SAP, as the total and as the uploaded ones', () => {
    const { sql } = buildCommercialDocumentsSummaryQuery(scope);
    expect(sql).toContain('FILTER (WHERE e.doc_invoice_fp_dp AND e.dp_due_date IS NOT NULL)::int AS uploaded_invoice_fp_dp');
    expect(sql).toContain('FILTER (WHERE e.dp_due_date IS NOT NULL)::int AS total_invoice_fp_dp');
    expect(sql).toContain('FILTER (WHERE e.doc_invoice_fp_payoff AND e.payoff_date IS NOT NULL)::int AS uploaded_invoice_fp_payoff');
    expect(sql).toContain('FILTER (WHERE e.payoff_date IS NOT NULL)::int AS total_invoice_fp_payoff');
  });

  it('clicking the DP / Payoff card lists the same dated POs, so the card number equals the rows', () => {
    const dp = buildCommercialDocumentsListQuery({ documentType: 'invoice_fp_dp', documentStatus: 'checked', page: 1, limit: 50 });
    expect(dp.sql).toContain('e.doc_invoice_fp_dp = true');
    expect(dp.sql).toContain('e.dp_due_date IS NOT NULL');
    expect(dp.countSql).toContain('e.dp_due_date IS NOT NULL');
    const payoff = buildCommercialDocumentsListQuery({ documentType: 'invoice_fp_payoff', documentStatus: 'checked', page: 1, limit: 50 });
    expect(payoff.sql).toContain('e.payoff_date IS NOT NULL');
    // the other types keep every PO
    const contract = buildCommercialDocumentsListQuery({ documentType: 'contract', documentStatus: 'checked', page: 1, limit: 50 });
    expect(contract.sql).not.toContain('dp_due_date IS NOT NULL');
    expect(contract.sql).not.toContain('payoff_date IS NOT NULL');
  });

  it('uses the same scope filters and bind values as the table, so a card number equals its table total', () => {
    const summary = buildCommercialDocumentsSummaryQuery(scope);
    const list = buildCommercialDocumentsListQuery({ ...scope, page: 1, limit: 50 });
    expect(summary.values).toEqual(list.values.slice(0, list.values.length - 2));
  });

  it('table click-through (document type + status) filters on the flag without forcing open', () => {
    const { sql } = buildCommercialDocumentsListQuery({
      documentType: 'contract',
      documentStatus: 'checked',
      page: 1,
      limit: 50,
    });
    expect(sql).toContain('e.doc_contract = true');
    expect(sql).not.toContain('e.is_open = true');
  });
});

describe('commercialDocuments completeness by plant', () => {
  it('counts uploaded checklist slots against the slots of each PO: 12 for a shipment PO, 11 for any other', () => {
    expect(COMMERCIAL_DOCUMENT_SLOT_COUNT).toBe(11);
    const { sql, values } = buildCommercialDocumentsCompletenessByPlantQuery({
      dateFrom: '2026-01-01',
      dateTo: '2026-10-20',
    });
    expect(sql).toContain(`COALESCE(SUM(${SLOTS}), 0)::int AS total_slots`);
    expect(sql).toContain('CASE WHEN e.doc_shipment_docs THEN 1 ELSE 0 END');
    expect(sql).toContain('AS shipment_po_count');
    expect(sql).toContain('AS uploaded_shipment_docs');
    expect(sql).toContain('AS uploaded_slots');
    expect(sql).toContain("THEN 'Unassigned'");
    expect(sql).toContain('CASE WHEN e.doc_draft_contract THEN 1 ELSE 0 END');
    expect(sql).toContain('CASE WHEN e.doc_invoice_fp_full THEN 1 ELSE 0 END');
    expect(sql).toContain('e.contract_date >= $1::date');
    expect(sql).toContain('e.contract_date <= $2::date');
    expect(sql).not.toContain('e.doc_contract = true');
    expect(values).toEqual(['2026-01-01', '2026-10-20']);
    expect(sql).toMatch(/END ASC/);
  });

  it('applies the Region/Plant filter without a document-type filter', () => {
    const { sql, values } = buildCommercialDocumentsCompletenessByPlantQuery({
      dateFrom: '2026-01-01',
      dateTo: '2026-10-20',
      plant: ['BONTANG', 'Blank'],
    });
    expect(sql).toContain("UPPER(NULLIF(TRIM(e.plant_site), 'Blank'))");
    expect(values).toContain('BONTANG');
    expect(values).not.toContain('Blank');
    expect(sql).not.toContain('e.doc_contract = true');
  });

  it('reports completeness as one decimal percent', () => {
    expect(commercialCompletenessPct(1, 9)).toBe(11.1);
    expect(commercialCompletenessPct(9, 9)).toBe(100);
    expect(commercialCompletenessPct(0, 0)).toBe(0);
  });
});

describe('commercialDocumentsQuerySql filters for the Commercial Documents app', () => {
  it('takes several products, suppliers and incoterms (any of them), and a single value still works', () => {
    const many = buildCommercialDocumentsListQuery({ product: ['CPO', 'PK'], supplier: ['PT A'], incoterm: ['fob', 'CIF'] });
    expect(many.sql).toContain("TRIM(COALESCE(e.product, '')) = ANY(");
    expect(many.values).toEqual(expect.arrayContaining([['CPO', 'PK'], ['PT A'], ['FOB', 'CIF']]));
    const one = buildCommercialDocumentsListQuery({ product: 'CPO' });
    expect(one.values).toContainEqual(['CPO']);
  });

  it('completeness narrows to every slot filled (12 for a shipment PO, 11 for trucking), none, or anything short', () => {
    const slots = SLOTS;
    expect(buildCommercialDocumentsListQuery({ completeness: 'complete' }).countSql).toContain(`) = ${slots}`);
    expect(buildCommercialDocumentsListQuery({ completeness: 'incomplete' }).countSql).toContain(`) < ${slots}`);
    expect(buildCommercialDocumentsListQuery({ completeness: 'empty' }).countSql).toContain(') = 0');
    expect(buildCommercialDocumentsListQuery({}).countSql).not.toContain(') = 0');
  });

  it('summary and per-plant queries count complete and empty contracts', () => {
    expect(buildCommercialDocumentsSummaryQuery({}).sql).toMatch(/AS complete_contract_count[\s\S]*AS empty_contract_count/);
    expect(buildCommercialDocumentsCompletenessByPlantQuery({}).sql).toMatch(/AS complete_count[\s\S]*AS empty_count/);
  });

  it('by plant: also counts the POs with each document type, for the detail of a row', () => {
    const { sql } = buildCommercialDocumentsCompletenessByPlantQuery({});
    for (const key of ['draft_contract', 'berita_acara', 'sppb', 'sppd', 'invoice_fp_full']) {
      expect(sql).toContain(`COUNT(*) FILTER (WHERE e.doc_${key})::int AS uploaded_${key}`);
    }
  });

  it('by creator: joins the ME2N creators by PO, counts 12 slots for a shipment PO and 11 for the rest, every document type, and keeps the date scope', () => {
    const { sql, values } = buildCommercialDocumentsCompletenessByCreatorQuery({ dateFrom: '2026-01-01', dateTo: '2026-11-11' });
    expect(sql).toContain('LEFT JOIN commercial_po_creators pc ON pc.po_number = NULLIF(TRIM(e.po_number)');
    expect(sql).toContain('LEFT JOIN sap_users su ON su.user_id = pc.created_by');
    expect(sql).not.toContain('commercial_creator_names');
    expect(sql).toContain("COALESCE(NULLIF(TRIM(pc.created_by), ''), '') AS created_by");
    expect(sql).toContain(`COALESCE(SUM(${SLOTS}), 0)::int AS total_slots`);
    expect(sql).toMatch(/GROUP BY 1\s*$/);
    for (const key of ['draft_contract', 'berita_acara', 'bea_cukai', 'sppb', 'sppd', 'invoice_fp_full']) {
      expect(sql).toContain(`COUNT(*) FILTER (WHERE e.doc_${key})::int AS uploaded_${key}`);
    }
    expect(sql).toContain('e.contract_date >= $1::date');
    expect(values).toEqual(['2026-01-01', '2026-11-11']);
  });

  it('by creator: also counts the POs with an Invoice + FP of any kind (DP, Payoff or Full Receive) for the By Invoice (FP) view', () => {
    const { sql } = buildCommercialDocumentsCompletenessByCreatorQuery({});
    expect(sql).toContain('COUNT(*) FILTER (WHERE e.doc_invoice_fp_dp OR e.doc_invoice_fp_payoff OR e.doc_invoice_fp_full)::int AS uploaded_invoice_fp_any');
  });
});

describe('commercialDocuments Created by filter', () => {
  it('keeps the POs created by the chosen SAP user, in the table and in the cards (the same scope)', () => {
    const scope = { dateFrom: '2026-01-01', dateTo: '2026-11-11', createdBy: ['04124040143'] };
    const list = buildCommercialDocumentsListQuery({ ...scope, page: 1, limit: 50 });
    expect(list.sql).toContain('FROM commercial_po_creators pcf');
    expect(list.sql).toContain('pcf.created_by = ANY($3::text[])');
    expect(list.values.slice(0, 3)).toEqual(['2026-01-01', '2026-11-11', ['04124040143']]);
    const summary = buildCommercialDocumentsSummaryQuery(scope);
    expect(summary.sql).toContain('FROM commercial_po_creators pcf');
    expect(summary.values).toEqual(list.values.slice(0, list.values.length - 2));
  });
  it('no creator, no condition', () => {
    expect(buildCommercialDocumentsListQuery({ page: 1, limit: 50 }).sql).not.toContain('pcf');
    expect(buildCommercialDocumentsListQuery({ createdBy: [], page: 1, limit: 50 }).sql).not.toContain('pcf');
  });
});

describe('commercialDocuments cancelled POs', () => {
  it('a PO cancelled in SAP is neither listed nor counted, in every view (they share one scope)', () => {
    const params = { dateFrom: '2026-01-01', dateTo: '2026-12-31' };
    const list = buildCommercialDocumentsListQuery({ ...params, page: 1, limit: 20 });
    for (const sql of [list.sql, list.countSql, buildCommercialDocumentsSummaryQuery(params).sql, buildCommercialDocumentsCompletenessByPlantQuery(params).sql]) {
      expect(sql).toContain("UPPER(TRIM(COALESCE(e.status, ''))) NOT LIKE 'CANCEL%'");
    }
  });
  it('the rule does not depend on whether documents were uploaded', () => {
    expect(buildCommercialDocumentsListQuery({}).sql).not.toMatch(/CANCEL%'[^]*uploaded_count = 0/);
  });
});

describe('commercialDocuments Shipment Docs card', () => {
  it('flags the POs that have a BL or SI uploaded in KLIP, starting from the documents and never counting a deleted file or a cancelled shipment', () => {
    const sql = buildCommercialDocumentsBaseCte();
    expect(sql).toContain('shipment_doc_pos AS');
    expect(sql).toContain("d.document_type IN ('SI', 'BL')");
    expect(sql).toContain('d.deleted_at IS NULL');
    expect(sql).toContain("<> 'CANCELLED'");
    expect(sql).toContain('doc_shipment_docs');
    expect(sql).toContain('FROM contract_stos cs'); // by STO
    expect(sql).toContain('s3.operation_id'); // by operation
  });
  it('the summary counts them, and the card filter lists exactly those POs', () => {
    expect(buildCommercialDocumentsSummaryQuery({}).sql).toContain("COUNT(*) FILTER (WHERE e.doc_shipment_docs)::int AS uploaded_shipment_docs");
    const q = buildCommercialDocumentsListQuery({ documentType: 'shipment_docs', documentStatus: 'checked', page: 1, limit: 20 });
    expect(q.sql).toContain('e.doc_shipment_docs = true');
    expect(q.countSql).toContain('e.doc_shipment_docs = true');
  });
  it('is the twelfth slot of a shipment PO only: the eleven COD types stay eleven, a trucking PO keeps 11 and can still be complete', () => {
    expect(COMMERCIAL_DOCUMENT_SLOT_COUNT).toBe(11);
    const complete = buildCommercialDocumentsListQuery({ completeness: 'complete' }).countSql;
    expect(complete).toContain('CASE WHEN e.doc_shipment_docs THEN 1 ELSE 0 END');
    expect(complete).toContain(SLOTS);
    expect(buildCommercialDocumentsSummaryQuery({}).sql).toContain('THEN 12 ELSE 11 END))::int AS complete_contract_count');
  });
});

describe('commercialDocuments Shipment Docs card basis', () => {
  it('counts and lists only POs classified as a shipment (SEA / MIX), never trucking (LAND)', () => {
    const base = buildCommercialDocumentsBaseCte();
    expect(base).toContain("UPPER(TRIM(COALESCE(cr.transport_mode, ''))) IN ('SEA', 'MIX')");
    const summary = buildCommercialDocumentsSummaryQuery({}).sql;
    expect(summary).toContain("COUNT(*) FILTER (WHERE UPPER(TRIM(COALESCE(e.transport_mode, ''))) IN ('SEA', 'MIX'))::int AS total_shipment_docs");
  });
});

describe('POs of earlier years (commercial_po_archive)', () => {
  it('adds the archive after the live rows when the date range may reach it, keeping the columns of contract_rows', () => {
    const { sql } = buildListForArchive({ dateFrom: '2024-01-01', dateTo: '2024-12-31' });
    expect(sql).toContain('FROM commercial_po_archive a');
    expect(sql).toContain('enriched_live AS (');
    expect(sql).toContain('SELECT * FROM enriched_live');
    expect(sql).toContain('SELECT * FROM enriched_archive');
    // a PO that contracts already holds is not repeated
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM contracts c2');
  });
  it('adds it when there is no start date, and leaves the query as it was when the range starts on or after the archive cut-off', () => {
    expect(buildListForArchive({ dateTo: '2026-12-31' }).sql).toContain('commercial_po_archive');
    for (const dateFrom of [COMMERCIAL_ARCHIVE_BEFORE, '2026-01-01']) {
      const { sql } = buildListForArchive({ dateFrom, dateTo: '2026-12-31' });
      expect(sql).not.toContain('commercial_po_archive');
      expect(sql).toContain('enriched AS (');
    }
  });
});
