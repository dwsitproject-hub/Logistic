-- POs of earlier years (2024, from the KJB 2024 register and the ME2N report) for Commercial Documents (COD) only.
--
-- The COD list is built from KLIP's contracts table, which holds only what the SAP logistics report brought in (2025 onward). The POs of 2024 are not there, and putting
-- 9,000 rows without SAP data into contracts would reach every KLIP page (Contracts, Shipments, outstanding). So they live here, and only COD reads them: the base query
-- of the COD list adds these rows (utils/commercialDocumentsQuerySql.ts), after the rows of contracts, skipping a PO that contracts already has.
--
-- Loaded by docs/scripts/import-commercial-po-archive.cjs. The PO creator (Dashboard > By user) goes to commercial_po_creators, as a daily ME2N load does.

CREATE TABLE IF NOT EXISTS commercial_po_archive (
  po_number         VARCHAR(20) PRIMARY KEY,
  contract_ext_no   VARCHAR(100),
  contract_date     DATE,
  supplier          VARCHAR(255),
  supplier_b2b      VARCHAR(255),
  b2b_reference_po  VARCHAR(50),
  product           VARCHAR(255),
  material_code     VARCHAR(50),
  plant_code        VARCHAR(20),
  incoterm          VARCHAR(50),
  incoterm_part2    VARCHAR(255),
  plant_site        VARCHAR(255),
  quantity_ordered  NUMERIC(18, 2),
  unit             VARCHAR(10),
  unit_price        NUMERIC(18, 2),
  currency          VARCHAR(10),
  payment_due_date  DATE,
  item_count        INTEGER NOT NULL DEFAULT 1,
  source            VARCHAR(100) NOT NULL,
  source_file       TEXT,
  loaded_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_commercial_po_archive_contract_date ON commercial_po_archive (contract_date);
