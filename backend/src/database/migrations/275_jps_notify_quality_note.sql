-- Submit to Jetty email: the hand-written "UPCOMING Vessel" mail ends with "Note :" and the quality of the cargo at the loading port, so the mail gets a
-- {quality_note} placeholder (Quality at Loading Port LABANAN : FFA 3,5, M&I 0,2, ... from KLIP, else from SAP; "belum tersedia di SAP" when both are empty)
-- and the PO table a blank Keterangan column (code only, no data change).
--
-- A rule keeps its own copy of the body, so the built-in change does not reach a rule that was saved from the old default. This adds the "Note :" block to every
-- rule whose body is STILL EXACTLY the text migration 271 seeded (line endings and surrounding blanks aside). A rule someone edited is never touched: it can add
-- {quality_note} itself in Integrations > JPS > Email notifications. A rule with an empty body already follows the built-in text.
-- The new text is the same as DEFAULT_NOTIFY_BODY in notifyEmail.ts (a test compares them). Safe to run twice: the second run finds no old body.

UPDATE jps_notify_rules
   SET body = $new$Dengan Hormat,

Berikut saya informasikan detail pengapalan {discharge_port}, dengan detail sebagai berikut :

VESSEL : {vessel}
COMMODITY : {commodity}
SHIPPER : {shipper}
LOADING PORT : {loading_port}
QTY : {qty_kg} Kg
ETA {discharge_port} : {eta}
TERM : {incoterm}

{po_table}

Note :
{quality_note}

Demikian saya sampaikan, terima kasih.$new$,
       updated_at = NOW()
 WHERE TRIM(REPLACE(body, E'\r\n', E'\n')) = $old$Dengan Hormat,

Berikut saya informasikan detail pengapalan {discharge_port}, dengan detail sebagai berikut :

VESSEL : {vessel}
COMMODITY : {commodity}
SHIPPER : {shipper}
LOADING PORT : {loading_port}
QTY : {qty_kg} Kg
ETA {discharge_port} : {eta}
TERM : {incoterm}

{po_table}

Demikian saya sampaikan, terima kasih.$old$;
