/**
 * Automatic VESSEL PORT (SAP) names for Master Port (migration 237).
 *
 * SAP writes the Vessel Discharge Port as free text, very often a PLANT's name that ENDS with the port it stands for: "PLANT EUP BONTANG", "EUP PALM & LAURIC BONTANG" ->
 * PORT BONTANG. Nobody should have to add each spelling by hand, so after every SAP import (and once when the leader backend starts) the discharge texts that resolve to
 * NO port are checked against one narrow rule and, when it holds, stored as a VESSEL PORT (SAP) name of that port. The name then shows on the Master Port page like one added by
 * hand, and an explicit name on another port always wins (a SAP name is unique across ports).
 *
 * The rule (suggestPortForSapText), deliberately narrow so that nothing is invented:
 *   - the text, in the port identity of the filters (upper-case, punctuation to a space, a leading PORT / DERMAGA ... removed), ENDS with a whole word group that is a live Master Port
 *     ("EUP PALM LAURIC BONTANG" ends with "BONTANG"); the longest such port wins;
 *   - a text with TRADING in it is never mapped: those are the middle B2B plants (EUP / TSB / PRISCOLIN TRADING PLANT), decided to stay without a port (Ryan, 2026-10-14);
 *   - a price term in front (CIF JAKARTA, CFR ..., FOB ...) is never mapped: it names a contract term, not where the plant is;
 *   - the port name must be at least 4 characters, so a 2-3 letter stray word at the end of a plant name cannot be taken for a port.
 * Only DISCHARGE texts are looked at (shipments.port_of_discharge and discharge legs). Loading ports stay as SAP wrote them.
 */
import { query } from '../database/connection';
import logger from './logger';
import { cleanSapName, dedupeSapNames, refreshMasterPortIds } from './masterPortSapNames';
import { normalizeDischargePortIdentity } from './shipmentDischargePortSql';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRICE_TERMS = new Set(['CIF', 'CFR', 'CNF', 'FOB', 'FCA', 'DAP', 'DDP', 'EXW']);
const MIN_PORT_IDENTITY_LENGTH = 4;

export interface MasterPortRef {
  id: string;
  port: string;
}

/** The Master Port a SAP discharge text should be filed under by the "ends with a port" rule, or null when the rule does not apply (or is ambiguous). */
export function suggestPortForSapText(text: string, ports: readonly MasterPortRef[]): MasterPortRef | null {
  const identity = normalizeDischargePortIdentity(text);
  const words = identity.split(' ').filter(Boolean);
  if (words.length < 2) return null;
  if (words.includes('TRADING')) return null;
  if (PRICE_TERMS.has(words[0])) return null;

  // One entry per port identity; for the same identity the PORT-prefixed name first, as the resolver does (klip_resolve_master_port_id).
  const byIdentity = new Map<string, MasterPortRef>();
  const ordered = [...ports].sort((a, b) => Number(/^PORT\s/i.test(b.port)) - Number(/^PORT\s/i.test(a.port)) || a.port.length - b.port.length);
  for (const p of ordered) {
    const portIdentity = normalizeDischargePortIdentity(p.port);
    if (portIdentity.length >= MIN_PORT_IDENTITY_LENGTH && !byIdentity.has(portIdentity)) byIdentity.set(portIdentity, p);
  }

  let best: { identity: string; port: MasterPortRef } | null = null;
  for (const [portIdentity, port] of byIdentity) {
    if (portIdentity === identity) continue; // the text IS that port: the resolver already finds it
    if (!identity.endsWith(` ${portIdentity}`)) continue;
    if (!best || portIdentity.length > best.identity.length) best = { identity: portIdentity, port };
  }
  return best ? best.port : null;
}

export interface AutoMapResult {
  considered: number;
  added: Array<{ sapName: string; port: string }>;
}

/**
 * Files every unresolved discharge text that the rule recognises under its port, then re-resolves the stored Master Port ids. Never throws (an import must not fail
 * because of it); a text it cannot place is left for a person to add on the Master Port page.
 */
export async function autoMapSapPortTexts(): Promise<AutoMapResult> {
  const result: AutoMapResult = { considered: 0, added: [] };
  try {
    const texts = await query(
      `SELECT DISTINCT btrim(port_of_discharge) AS txt
         FROM shipments
        WHERE discharge_master_port_id IS NULL AND btrim(coalesce(port_of_discharge, '')) <> ''
       UNION
       SELECT DISTINCT btrim(port_name)
         FROM vessel_loading_ports
        WHERE COALESCE(is_discharge_port, FALSE) IS TRUE AND master_port_id IS NULL AND btrim(coalesce(port_name, '')) <> ''`,
    );
    const unresolved = (texts.rows as Array<{ txt: string }>).map((r) => cleanSapName(r.txt)).filter(Boolean);
    result.considered = unresolved.length;
    if (unresolved.length === 0) return result;

    const portRows = await query(
      `SELECT id::text AS id, port FROM master_loading_ports WHERE COALESCE(dhm_is_deleted, FALSE) = FALSE AND btrim(coalesce(port, '')) <> ''`,
    );
    const ports = (portRows.rows as Array<{ id: string; port: string }>).filter((p) => UUID_RE.test(String(p.id)));

    const picks: Array<{ portId: string; port: string; sapName: string }> = [];
    for (const name of dedupeSapNames(unresolved)) {
      const port = suggestPortForSapText(name, ports);
      if (port) picks.push({ portId: port.id, port: port.port, sapName: name });
    }
    if (picks.length === 0) return result;

    // A unique index on the identity of the name makes a name that is already someone's a no-op (explicit names win, and a parallel run cannot duplicate).
    const inserted = await query(
      `INSERT INTO master_port_sap_names (port_id, sap_name)
       SELECT x.port_id, x.sap_name FROM unnest($1::uuid[], $2::text[]) AS x(port_id, sap_name)
       ON CONFLICT DO NOTHING
       RETURNING sap_name`,
      [picks.map((p) => p.portId), picks.map((p) => p.sapName)],
    );
    const insertedNames = new Set((inserted.rows as Array<{ sap_name: string }>).map((r) => r.sap_name));
    result.added = picks.filter((p) => insertedNames.has(p.sapName)).map((p) => ({ sapName: p.sapName, port: p.port }));
    if (result.added.length > 0) {
      logger.info('Master Port: SAP discharge texts filed under their port by the "ends with a port" rule', { added: result.added });
      await refreshMasterPortIds();
    }
  } catch (error) {
    logger.error('Master Port auto-map of SAP discharge texts failed (nothing was changed by it)', error);
  }
  return result;
}
