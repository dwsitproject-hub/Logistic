-- Master Port: three more SAP discharge texts that stand for a port, confirmed by Ryan on 2026-12-01 from the unresolved texts on production.
--
--   PORT KIJING       4 shipments   a shorter spelling of PORT PELINDO KIJING (the Port sheet already files PLANT EUP KIJING, EUP EDIBLE OIL TJ.PURA ... there)
--   DERMAGA MARUNDA   6 shipments   the Marunda terminal = PORT MARUNDA CENTRAL (MCT) (the sheet files PRC PALM & LAURIC KARAWANG / BEKASI there)
--   PORT (MCT)        4 shipments   the same terminal by its code
--
-- A SAP text is matched by identity (upper-case, punctuation to a space, a leading PORT / DERMAGA removed), so "PORT KIJING" also covers "KIJING" and "DERMAGA MARUNDA" also covers
-- "MARUNDA" and "PORT MARUNDA" (72 plain MARUNDA shipments on the dev copy). Same rules as the seed of migration 237: a port this database lacks is reported and skipped, a name that
-- already belongs to a port is kept, and a text that is itself a Master Port is skipped. Then the stored Master Port ids are re-resolved.
--
-- Additive and idempotent.

DO $$
DECLARE
  r record;
  pid uuid;
  existing_port text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('PORT KIJING', 'PORT PELINDO KIJING'),
      ('DERMAGA MARUNDA', 'PORT MARUNDA CENTRAL (MCT)'),
      ('PORT (MCT)', 'PORT MARUNDA CENTRAL (MCT)')
    ) AS v(s_name, p_name)
  LOOP
    SELECT mp.id INTO pid FROM master_loading_ports mp
      WHERE UPPER(BTRIM(mp.port)) = r.p_name
      ORDER BY COALESCE(mp.dhm_is_deleted, false), mp.port
      LIMIT 1;
    IF pid IS NULL THEN
      RAISE NOTICE 'master_port_sap_names: % not added, % is not in Master Port', r.s_name, r.p_name;
      CONTINUE;
    END IF;

    existing_port := NULL;
    SELECT mp2.port INTO existing_port
      FROM master_port_sap_names n JOIN master_loading_ports mp2 ON mp2.id = n.port_id
      WHERE klip_port_identity(n.sap_name) = klip_port_identity(r.s_name)
      LIMIT 1;
    IF existing_port IS NOT NULL THEN
      RAISE NOTICE 'master_port_sap_names: % kept, it already belongs to %', r.s_name, existing_port;
      CONTINUE;
    END IF;

    IF EXISTS (SELECT 1 FROM master_loading_ports mp3 WHERE klip_port_identity(mp3.port) = klip_port_identity(r.s_name)) THEN
      RAISE NOTICE 'master_port_sap_names: % skipped, the text is itself a Master Port', r.s_name;
      CONTINUE;
    END IF;

    INSERT INTO master_port_sap_names (port_id, sap_name) VALUES (pid, r.s_name) ON CONFLICT DO NOTHING;
    RAISE NOTICE 'master_port_sap_names: % -> %', r.s_name, r.p_name;
  END LOOP;
END
$$;

SELECT klip_refresh_master_port_ids();
