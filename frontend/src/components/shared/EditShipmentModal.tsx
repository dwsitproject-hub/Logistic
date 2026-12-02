'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { CodFilesBlock } from '@/components/shared/CodFilesBlock'
import { DocumentPreviewDialog, type PreviewableDocument } from '@/components/shared/DocumentPreviewDialog'
import { codGroupsOfType, useCodFiles } from '@/lib/codFiles'
import { shipmentDocumentsSummary } from '@/lib/shipmentDocumentsSummary'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { DateInputDdMmYyyy } from '@/components/DateInputDdMmYyyy'
import { JpsEstimateField, jpsEstimateIso } from '@/components/shared/JpsEstimateField'
import {
  JETTY_SEND_FAILED,
  JettyStatusBadge,
  formatJettySyncDates,
  jettyCanRefresh,
  jettySendStateTooltip,
  jettyStatusLabel,
  jettyStatusText,
  jettySubmitMode,
  jettySyncDatesTooltip,
  type JettyStatusFields,
} from '@/lib/jettyStatus'
import {
  ModalReadonlyDateInput,
  ModalReadonlyTextInput,
} from '@/components/shared/ModalReadonlyControl'
import {
  AlertCircle,
  Anchor,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Edit2,
  Eye,
  FileText,
  FlaskConical,
  Gauge,
  History,
  Loader2,
  MapPin,
  Trash2,
  Undo2,
  MessageSquare,
  Plus,
  RefreshCw,
  Ship,
  Upload,
  Download,
  X,
  Save,
} from 'lucide-react'
import { MasterVesselCombobox, type MasterVesselOption } from '@/components/MasterVesselCombobox'
import { charterTypeFromMasterTerms } from '@/lib/masterVesselTerms'
import { refreshDocumentPresence } from '@/lib/documentPresence'
import {
  firstNonEmptyVesselField,
  hasKlipVesselNameOverride,
  isContractSapClosedFlag,
  normalizeVesselNameKey,
  sapVesselNameForCompare,
  shipmentVesselPrimaryName,
} from '@/lib/shipmentVesselCompare'
import { invalidateMissingEtaAlertCache } from '@/lib/clientDataCache'
import {
  resolveEditShipmentStoNumber,
  resolveShipmentApiLookupKey,
} from '@/lib/shipmentStoDisplay'
import { formatDateTimeDMY, toApiDateOnly } from '@/lib/dateFormat'
import { formatVesselCodeDisplay } from '@/lib/formatVesselCodeDisplay'
import api from '@/lib/api'
import { JETTY_COLUMNS_ENABLED } from '@/lib/jettyFeature'
import { SubmitToJettyDialog } from '@/components/shared/SubmitToJettyDialog'
import { describeJettyRefresh, jettyRefreshNeedsReload, type JettyRefreshResult } from '@/lib/jettySubmit'
import { drawnPortLabel } from '@/lib/dischargePortFilter'
import { useDischargePortResolver } from '@/lib/useDischargePortResolver'
import { cn, formatQtyMtFromKg } from '@/lib/utils'
import { isMultiStoPo } from '@/lib/poStoOutstanding'
import { PoStoOutstandingHelp } from '@/components/shared/PoStoOutstandingHelp'
import { formatSapDisplayValue } from '@/lib/sapDisplayValue'
import { resolveKlipPortInputValue, resolveKlipPortNameFromRow, resolveSapPortNameFromRow } from '@/lib/loadingPortDisplay'
import { hasShipmentPlanQtyEdits, hasVesselPortsQuantityUserEdits, quantityKgValuesEqual } from '@/lib/vesselPortsQuantityEdits'
import { DECIMAL_DOT_HINT } from '@/lib/decimalDotInput'
import { DecimalDotInput } from '@/components/shared/DecimalDotInput'
import {
  seedKlipQtyFromShipmentHeader,
  sapContractDetailQtyToKg,
  shipmentModalGrandTotalSource,
  shipmentModalGrandTotalsKg,
  shipmentStoredQtyKg,
} from '@/lib/shipmentQuantityUnits'
import {
  sumVesselPortsQuantityEdits,
  type VesselPortsQuantityEdits,
  type VesselPortsQuantityRow,
} from '@/components/shipments/VesselPortsQuantitiesTable'
import type { AddNewShipmentSubmitPayload, ShipmentEditContextData, ShipmentPoOption } from '@/components/shared/addNewShipmentTypes'
import { attachPurchaseOrderToShipment, OPERATION_ALREADY_COMPLETED, revertPurchaseOrderFromShipment } from '@/components/shared/addNewShipmentTypes'
import { MasterLoadingPortCombobox } from '@/components/MasterLoadingPortCombobox'
import { ShipmentPoSearchCombobox } from '@/components/shared/ShipmentPoSearchCombobox'
import {
  ContractDetailModal,
  fetchContractForDetailModalByPo,
  type ContractDetailModalContract,
} from '@/components/contracts/ContractDetailModal'
import {
  VESSEL_MODAL_BODY_CLASS,
  VESSEL_MODAL_COMPACT_TD,
  VESSEL_MODAL_COMPACT_TH,
  VESSEL_MODAL_FOOTER_BAR_CLASS,
  VESSEL_MODAL_HEADER_CLASS,
  VESSEL_MODAL_OVERLAY_CLASS,
  VESSEL_MODAL_PANEL_CLASS,
  VESSEL_MODAL_SECTION_CLASS,
  VESSEL_MODAL_STEP_STRIP_CLASS,
  VESSEL_MODAL_TABLE_FOOTER_CLASS,
  vesselModalSectionHeaderClass,
} from '@/lib/vesselModalUi'
import {
  saveEditShipmentChanges,
  saveShipmentEditRemark,
  type DischargeEtaFields,
  type EditEtaFields,
  type LoadingAtaFields,
  type LoadingPortRef,
} from '@/lib/editShipmentModalSave'
import { klipQtyEditableFromApi, shipmentSaveErrorMessage } from '@/lib/shipmentEditSave'
import { FieldHelp } from '@/components/FieldHelp'
import { computeShipmentFreightBudgetIdrKg } from '@/lib/shipmentTcFreightBudget'
import { computeShipmentR4ShortageMt } from '@/lib/shipmentTcR4Shortage'
import { TC_VESSEL_PERF_LABELS, TC_VESSEL_PERF_TOOLTIPS } from '@/lib/shipmentTcPerformanceLabels'
import {
  buildShipmentEtaBaseline,
  DISCHARGE_QUALITY_PORT_KEY,
  hasShipmentAtaEdits,
  hasShipmentQualityEdits,
  hasShipmentEtaEdits,
  resolveCurrentQualityByPortKey,
  type ShipmentEtaBaseline,
  type ShipmentEtaBlockSnapshot,
} from '@/lib/editShipmentRemarkGate'
import {
  shipmentQualityFieldsFromPort,
  emptyShipmentQualityFields,
  qualitySapReferenceFromPort,
  type ShipmentQualityFields,
} from '@/lib/shipmentQualityFields'
import { isKlipEditedField } from '@/lib/klipProvenance'
import { sapFigureView } from '@/lib/sapFigure'
import { describeKlipFieldEdit, type KlipFieldEditInfo } from '@/lib/klipFieldHistory'
import {
  describePortProvenance,
  summarizePortProvenance,
} from '@/lib/klipSapProvenanceSummary'
import {
  KlipSapCompareField,
  KlipSapCompareLegend,
  KlipSapReferenceFooter,
  KlipSapSourceBadge,
  KlipSapValueWithBadge,
} from '@/components/shared/KlipSapCompareField'
import {
  hasKlipSapMismatch,
  resolveKlipSapProvenance,
  shouldShowKlipSapFooter,
} from '@/lib/klipSapCompare'
import {
  SectionActionGroup,
  SectionAddButton,
  SectionCancelButton,
} from '@/components/shared/ShipmentModalSectionActions'
import {
  ataFieldsFromShipmentInfo,
  ataSapReferenceFromShipmentInfo,
  ataPortColumnForField,
  resolveAtaSapReferenceValue,
  emptyAtaFields,
  type ShipmentAtaApiField,
  type ShipmentAtaFields,
} from '@/lib/shipmentAtaFields'
import {
  usePermissions,
  canCreatePermission,
  canEditPermission,
} from '@/components/PermissionsContext'
import {
  formatShipmentStatusLabel,
  normalizeShipmentStatusKey,
  shipmentStatusBadgeClass,
} from '@/lib/shipmentStatusDisplay'
/**
 * The documents a shipment carries, in the order they appear on the modal.
 *
 * SLD and SDD were here and are gone: they gated Received Qty, which meant a user could not record
 * a quantity they already knew until a PDF arrived. Ryan replaced them with these three on
 * 2026-09-25, and removed the gate with them - uploading is now something you may do, not something
 * you must do first.
 *
 * JPS receives the download URL of each of the first three (contract_document_url, shipping_instruction_document_url,
 * bl_document_url). The PDF stays on the Synology share at
 * documents\shipment\contract|si|bl\<shipment id>.
 *
 * Loading, Discharge and Others (added 2026-11-27) sit in a second row. They reuse the types the database already allowed: Loading = SLD and Discharge = SDD (the old
 * quantity-authorisation documents, so the 18 files on production show up again here), Others = OTHER (what the Shipments page Docs dialog uploads). They are for the team's
 * own use: nothing sends them to JPS or the Jetty email.
 */
const SHIPMENT_DOC_TYPES = [
  { type: 'CONTRACT', label: 'Contract Document' },
  { type: 'SI', label: 'SI Document' },
  { type: 'BL', label: 'BL Document' },
  { type: 'SLD', label: 'Loading Document' },
  { type: 'SDD', label: 'Discharge Document' },
  { type: 'OTHER', label: 'Other Documents' },
] as const

/** In production the Contract is uploaded only in Commercial Documents (Ryan, 2026-11-27); KLIP lists the COD Contract per PO and no longer offers an upload for it. */
const isContractUploadedInCod = (type: string): boolean => type === 'CONTRACT'

interface ShipmentDocumentItem {
  id: string
  document_type?: string
  file_name: string
  created_at?: string
}
const VESSEL_MODAL_TABLE_QTY_VALUE_CLASS = 'text-xs font-normal tabular-nums text-gray-900'

const LOADING_ETA_FIELD_ROWS: { key: keyof EditEtaFields; label: string }[] = [
  { key: 'etaVesselArrivalAtLoadingPort', label: 'ETA at Loading Port' },
  { key: 'etaVesselBerthedAtLoadingPort', label: 'ETB at Loading Port' },
  { key: 'etaVesselStartLoading', label: 'ETS Loading' },
  { key: 'etaVesselCompletedLoading', label: 'ETC Loading' },
  { key: 'etaVesselSailedFromLoadingPort', label: 'ET Sailed to Discharge Port' },
]

const DISCHARGE_ETA_FIELD_ROWS: { key: keyof DischargeEtaFields; label: string }[] = [
  { key: 'etaVesselArriveAtDischargePort', label: 'ETA at Discharge Port' },
  { key: 'etaVesselBerthedAtDischargePort', label: 'ETB at Discharge Port' },
  { key: 'etaVesselStartDischarging', label: 'ETS at Discharge Port' },
  { key: 'etaVesselCompleteDischarge', label: 'ETC at Discharge Port' },
]

const ETA_FIELD_ROWS: { key: keyof EditEtaFields; label: string }[] = [
  ...LOADING_ETA_FIELD_ROWS,
  ...DISCHARGE_ETA_FIELD_ROWS,
]

const ATA_FIELD_ROWS: { key: ShipmentAtaApiField; label: string }[] = [
  { key: 'ata_vessel_arrival_at_loading_port', label: 'ATA at Loading Port' },
  { key: 'ata_vessel_berthed_at_loading_port', label: 'ATB at Loading Port' },
  { key: 'ata_vessel_start_loading', label: 'ATS Loading' },
  { key: 'ata_vessel_completed_loading', label: 'ATC Loading' },
  { key: 'ata_vessel_sailed_from_loading_port', label: 'AT Sailed to Discharge Port' },
  { key: 'ata_vessel_arrive_at_discharge_port', label: 'ATA at Discharge Port' },
  { key: 'ata_vessel_berthed_at_discharge_port', label: 'ATB at Discharge Port' },
  { key: 'ata_vessel_start_discharging', label: 'ATS Discharge' },
  { key: 'ata_vessel_complete_discharge', label: 'ATC Discharge' },
]

// Use "discharg" so both "...discharge..." and "...discharging..." count as discharge ATA.
const LOADING_ATA_FIELD_ROWS = ATA_FIELD_ROWS.filter((row) => !row.key.includes('discharg'))

const DISCHARGE_ATA_FIELD_ROWS = ATA_FIELD_ROWS.filter((row) => row.key.includes('discharg'))

const QUALITY_METRICS: { portKey: string; label: string }[] = [
  { portKey: 'quality_ffa', label: 'FFA' },
  { portKey: 'quality_mi', label: 'M&I' },
  { portKey: 'quality_dobi', label: 'DOBI' },
  { portKey: 'quality_red', label: 'Color' },
  { portKey: 'quality_ds', label: 'D&S' },
  { portKey: 'quality_stone', label: 'Stone' },
]

function emptyDischargeEtaFields(): DischargeEtaFields {
  return {
    etaVesselArriveAtDischargePort: '',
    etaVesselBerthedAtDischargePort: '',
    etaVesselStartDischarging: '',
    etaVesselCompleteDischarge: '',
  }
}

function emptyEtaFields(): EditEtaFields {
  return {
    ...emptyDischargeEtaFields(),
    etaVesselArrivalAtLoadingPort: '',
    etaVesselBerthedAtLoadingPort: '',
    etaVesselStartLoading: '',
    etaVesselCompletedLoading: '',
    etaVesselSailedFromLoadingPort: '',
  }
}

function dischargeEtaFromInfo(
  info: Record<string, unknown>,
  row: Record<string, unknown>,
): DischargeEtaFields {
  return {
    etaVesselArriveAtDischargePort:
      sliceIsoDate(info.eta_vessel_arrive_at_discharge_port as string) ||
      sliceIsoDate(row.eta_discharge_arrival as string),
    etaVesselBerthedAtDischargePort:
      sliceIsoDate(info.eta_vessel_berthed_at_discharge_port as string) ||
      sliceIsoDate(row.eta_discharge_berthed as string),
    etaVesselStartDischarging:
      sliceIsoDate(info.eta_vessel_start_discharging as string) ||
      sliceIsoDate(row.eta_discharge_start as string),
    etaVesselCompleteDischarge:
      sliceIsoDate(info.eta_vessel_complete_discharge as string) ||
      sliceIsoDate(row.eta_discharge_complete as string),
  }
}

function loadingAtaFromPortRow(
  portRow: LoadingPortRef | undefined,
  info: Record<string, unknown>,
): LoadingAtaFields {
  return {
    ata_vessel_arrival_at_loading_port:
      sliceIsoDate(portRow?.ata_vessel_arrival as string) ||
      sliceIsoDate(info.ata_vessel_arrival_at_loading_port as string),
    ata_vessel_berthed_at_loading_port:
      sliceIsoDate(portRow?.ata_vessel_berthed as string) ||
      sliceIsoDate(info.ata_vessel_berthed_at_loading_port as string),
    ata_vessel_start_loading:
      sliceIsoDate(portRow?.ata_loading_start as string) ||
      sliceIsoDate(info.ata_vessel_start_loading as string),
    ata_vessel_completed_loading:
      sliceIsoDate(portRow?.ata_loading_completed as string) ||
      sliceIsoDate(info.ata_vessel_completed_loading as string),
    ata_vessel_sailed_from_loading_port:
      sliceIsoDate(portRow?.ata_vessel_sailed as string) ||
      sliceIsoDate(info.ata_vessel_sailed_from_loading_port as string),
  }
}

function loadingPortAtaStateKey(portRow: Pick<LoadingPortRef, 'id' | 'port_sequence'>): string {
  if (portRow.id && String(portRow.id).trim()) return String(portRow.id).trim()
  return `seq-${portRow.port_sequence ?? 1}`
}

function buildQualityBaselineFromPorts(
  loadingPortRows: LoadingPortRef[],
  dischargePortRow: LoadingPortRef | undefined,
  info: Record<string, unknown>,
  anchorShipmentId: string,
): Record<string, ShipmentQualityFields> {
  const out: Record<string, ShipmentQualityFields> = {}
  for (const portRow of loadingPortRows) {
    const isAnchor =
      Boolean(portRow.shipment_id) && String(portRow.shipment_id) === anchorShipmentId
    out[loadingPortAtaStateKey(portRow)] = shipmentQualityFieldsFromPort(
      portRow as Record<string, unknown>,
      isAnchor ? info : {},
      `quality_at_loading_loc_${portRow.port_sequence ?? 1}`,
    )
  }
  if (dischargePortRow) {
    out[DISCHARGE_QUALITY_PORT_KEY] = shipmentQualityFieldsFromPort(
      dischargePortRow as Record<string, unknown>,
      info,
      'quality_at_discharge_loc_1',
    )
  }
  return out
}

function loadingEtaFromPortRow(
  portRow: LoadingPortRef | undefined,
  info: Record<string, unknown>,
  row: Record<string, unknown>,
): EditEtaFields {
  return {
    etaVesselArrivalAtLoadingPort:
      sliceIsoDate(portRow?.eta_vessel_arrival as string) ||
      sliceIsoDate(info.eta_vessel_arrival_at_loading_port as string) ||
      sliceIsoDate(row.eta_arrival as string),
    etaVesselBerthedAtLoadingPort:
      sliceIsoDate(portRow?.eta_vessel_berthed_at_loading_port as string) ||
      sliceIsoDate(info.eta_vessel_berthed_at_loading_port as string) ||
      sliceIsoDate(row.eta_berthed as string),
    etaVesselStartLoading:
      sliceIsoDate(portRow?.eta_loading_start as string) ||
      sliceIsoDate(info.eta_vessel_start_loading as string) ||
      sliceIsoDate(row.eta_loading_start as string),
    etaVesselCompletedLoading:
      sliceIsoDate(portRow?.eta_loading_completed as string) ||
      sliceIsoDate(info.eta_vessel_completed_loading as string) ||
      sliceIsoDate(row.eta_loading_complete as string),
    etaVesselSailedFromLoadingPort:
      sliceIsoDate(portRow?.eta_vessel_sailed as string) ||
      sliceIsoDate(info.eta_vessel_sailed_from_loading_port as string) ||
      sliceIsoDate(row.eta_sailed as string),
    ...emptyDischargeEtaFields(),
  }
}

function sliceIsoDate(value: string | null | undefined): string {
  if (!value) return ''
  return String(value).slice(0, 10)
}

function parseApiNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const normalized = String(value).replace(/,/g, '').trim()
  if (!normalized) return null
  const parsed = parseFloat(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—'
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })
}

function mergeContractNumberLists(...sources: Array<string | null | undefined>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const src of sources) {
    for (const part of String(src ?? '').split(',')) {
      const trimmed = part.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return out
}

function formatInfoDisplayValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  const text = String(value).trim()
  return text || '—'
}

function ReadOnlyInfoField({
  label,
  value,
  compact = false,
  className,
  helpText,
}: {
  label: string
  value: unknown
  compact?: boolean
  className?: string
  helpText?: string
}) {
  return (
    <div className={className}>
      <label
        className={
          compact
            ? 'mb-1 block text-[0.625rem] font-medium text-gray-600'
            : 'mb-1 block text-xs font-medium text-gray-600'
        }
      >
        <span className="inline-flex items-center gap-1">
          {label}
          {helpText ? <FieldHelp text={helpText} /> : null}
        </span>
      </label>
      <ModalReadonlyTextInput
        value={formatInfoDisplayValue(value)}
        compact={compact}
      />
    </div>
  )
}

function ModalPortKlipSapLabel({
  portRow,
  shipmentInfo,
  sequence,
  textDisplay,
}: {
  /** How the port text is DRAWN (a discharge port as its Master Port); the loading ports are not passed one and stay as written. Display only. */
  textDisplay?: (text: string) => string
  portRow:
    | {
        port_name?: unknown
        sap_port_name?: unknown
        is_discharge_port?: unknown
        klip_edited_fields?: unknown
      }
    | null
    | undefined
  shipmentInfo?: Record<string, unknown> | null
  sequence?: number
}) {
  const klip = resolveKlipPortNameFromRow(portRow, shipmentInfo, sequence)
  const sap = resolveSapPortNameFromRow(portRow, shipmentInfo, sequence)
  const provenance = resolveKlipSapProvenance({
    klipValue: klip,
    sapValue: sap,
    format: 'text',
    // The data records a user writing this name: KLIP even when it equals a name SAP reported.
    klipEdited: isKlipEditedField(portRow?.klip_edited_fields, 'port_name'),
  })
  const showFooter = shouldShowKlipSapFooter(provenance, sap, 'text')
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-gray-600">
        <span>{klip ? (textDisplay ? textDisplay(klip) : klip) : '—'}</span>
        <KlipSapSourceBadge provenance={provenance} />
      </div>
      {showFooter ? <KlipSapReferenceFooter sapValue={sap} format="text" textDisplay={textDisplay} /> : null}
    </div>
  )
}

function MtQtyInput({
  valueKg,
  disabled,
  onChange,
}: {
  valueKg: number | null
  disabled?: boolean
  onChange: (kg: number | null) => void
}) {
  if (disabled) {
    return (
      <div className="text-right">
        <div
          className={`flex min-h-0 items-center justify-end ${VESSEL_MODAL_TABLE_QTY_VALUE_CLASS}`}
        >
          {formatQtyMtFromKg(valueKg)}
        </div>
      </div>
    )
  }

  return (
    <div className="text-right">
      <div className="relative w-full min-w-[5.5rem]">
        {/* A cleared cell is stored as 0 here, so emptyAs is 0. */}
        <DecimalDotInput
          value={valueKg === null ? null : valueKg / 1000}
          emptyAs={0}
          onValueChange={(mt) => onChange(mt === null ? 0 : mt * 1000)}
          className={`h-7 px-2 py-1 pr-9 text-right ${VESSEL_MODAL_TABLE_QTY_VALUE_CLASS}`}
        />
        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[0.625rem] font-normal text-gray-500">
          MT
        </span>
      </div>
    </div>
  )
}

function MtQtyReadOnly({ valueKg }: { valueKg: number | null | undefined }) {
  return (
    <div className={`text-right ${VESSEL_MODAL_TABLE_QTY_VALUE_CLASS}`}>
      <div>{formatQtyMtFromKg(valueKg)}</div>
    </div>
  )
}

/** T/C, TC, T-C, "Time Charter" all normalize to true. Mirrors backend normalizeCharterType. */
function isTcCharterType(value: unknown): boolean {
  const raw = String(value ?? '').trim().toUpperCase()
  if (!raw) return false
  if (raw === 'T/C' || raw === 'TC' || raw === 'T-C' || raw === 'TIME CHARTER') return true
  return raw.includes('TIME')
}

/** Plain decimal metric input (not KG-scaled) for TC / SFAL / SFBD fields. Dot decimal only. */
function MetricDecimalInput({
  value,
  onChange,
  unit,
}: {
  value: number | null
  onChange: (value: number | null) => void
  unit?: string
}) {
  return (
    <div className="relative w-full">
      <DecimalDotInput
        value={value}
        onValueChange={onChange}
        className={`h-9 text-right ${unit ? 'pr-12' : ''}`}
      />
      {unit && (
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[0.625rem] font-normal text-gray-500">
          {unit}
        </span>
      )}
    </div>
  )
}

function formatMetricReadOnly(value: number | null, unit?: string): string | null {
  if (value === null) return null
  return unit ? `${formatNumber(value)} ${unit}` : formatNumber(value)
}

/**
 * SFAL / SFBD with the SAP / KLIP badge (lib/sapFigure.ts for the rules). The figure is KLIP input and, since the SAP Phase 3 template, SAP's too: the badge says which
 * wrote the number on screen and, when a user's differs from SAP's, SAP's is shown underneath. On a multi-PO STO the working figure is empty while SAP's is not (the backend
 * keeps SAP's as a reference only there): no badge, but SAP's number still appears.
 */
function SapFigureField({
  label,
  klipKg,
  sapKg,
  klipEdited,
  editing,
  onChangeKg,
}: {
  label: string
  klipKg: number | null
  sapKg: number | null
  klipEdited: boolean
  editing: boolean
  onChangeKg: (kg: number | null) => void
}) {
  const view = sapFigureView(klipKg, sapKg)
  return (
    <div>
      <KlipSapCompareField
        label={label}
        klipValue={view.klipMt}
        sapValue={view.sapMt}
        format="number"
        klipEdited={klipEdited}
        zeroIsEmpty
        editing={editing}
        editControl={
          <MetricDecimalInput value={view.klipMt} onChange={(mt) => onChangeKg(mt === null ? null : mt * 1000)} />
        }
      />
      {editing ? <p className="mt-1 text-[0.6875rem] text-gray-500">{DECIMAL_DOT_HINT}</p> : null}
      {view.referenceOnly ? <KlipSapReferenceFooter sapValue={view.sapMt} format="number" /> : null}
    </div>
  )
}

type ShipmentDetailRow = {
  rowKey: string
  /** False for a PO with no live shipment in this STO / operation group: its quantities cannot be saved (see klipQtyEditableFromApi). */
  klip_qty_editable: boolean
  contract_number: string
  po_number: string
  supplier: string
  product: string
  contract_qty: number
  outstanding_qty_actual: number
  /** @deprecated alias for outstanding_qty_actual */
  outstanding_qty: number
  /** SAP STO-scoped delivered (read-only in PO table). */
  quantity_delivered_sap: number | null
  /** SAP STO-scoped receive (read-only in PO table). */
  quantity_receive_sap: number | null
  /** Shipment Plan Qty entered at Add New Shipment, editable here (a plan, not a delivery). */
  quantity_shipment_plan: number | null
  /** KLIP delivered seed (editable directly). */
  quantity_delivered_klip: number | null
  /** KLIP receive seed (editable directly; SLD/SDD no longer gate it). */
  quantity_receive_klip: number | null
  /** SAP Vessel OA Budget (IDR/KG) for this PO line. */
  vessel_oa_budget_sap: number | null
  /** Distinct SAP STOs on the PO: above 1, outstanding_qty_actual is the PO's (reduced by the other STOs too). */
  po_sto_count: number
  /** Contract row id, to list the PO's STOs next to the OS Qty. Null for a SAP-only contract. */
  contract_row_id: string | null
  /** Why Revert PO is disabled for this PO, in a few words (OS Qty empty, closed or cancelled in SAP, already submitted to Jetty, ...). Null: it can be tried. */
  revert_block: string | null
  incoterm: string
}

async function fetchContractValidateEnrichment(contractNumber: string): Promise<{
  supplier: string
  product: string
  po_number: string
  contract_qty: number
  outstanding_qty: number
}> {
  try {
    const valRes = await api.get(
      `/shipments/contracts/validate?contract_number=${encodeURIComponent(contractNumber)}`,
    )
    const cd = valRes.data?.data as Record<string, unknown> | undefined
    return {
      supplier: String(cd?.supplier ?? ''),
      product: String(cd?.product ?? ''),
      po_number: String(cd?.po_number ?? ''),
      contract_qty: parseApiNumber(cd?.quantity_ordered) ?? 0,
      outstanding_qty: parseApiNumber(cd?.outstanding_quantity) ?? 0,
    }
  } catch {
    return {
      supplier: '',
      product: '',
      po_number: '',
      contract_qty: 0,
      outstanding_qty: 0,
    }
  }
}

function contractDetailRowFromApi(
  d: Record<string, unknown>,
  shipmentId: string,
): ShipmentDetailRow {
  const cn = String(d.contract_number ?? '').trim()
  const po = String(d.po_number ?? '').trim()
  const contractQty = parseApiNumber(d.contract_qty) ?? 0
  const osActual = parseApiNumber(d.outstanding_qty_actual ?? d.outstanding_qty) ?? 0
  return {
    rowKey: `${shipmentId}-${cn}-${po || 'po'}`,
    klip_qty_editable: klipQtyEditableFromApi(d.klip_qty_editable),
    contract_number: cn,
    po_number: po,
    supplier: String(d.supplier ?? '').trim(),
    product: String(d.product ?? '').trim(),
    contract_qty: contractQty,
    outstanding_qty_actual: osActual,
    outstanding_qty: osActual,
    quantity_delivered_sap: sapContractDetailQtyToKg(parseApiNumber(d.quantity_delivered), contractQty),
    quantity_receive_sap: sapContractDetailQtyToKg(parseApiNumber(d.quantity_receive), contractQty),
    quantity_shipment_plan: shipmentStoredQtyKg(parseApiNumber(d.quantity_shipment_plan)),
    quantity_delivered_klip: shipmentStoredQtyKg(parseApiNumber(d.quantity_delivered_klip)),
    quantity_receive_klip: shipmentStoredQtyKg(parseApiNumber(d.quantity_receive_klip)),
    vessel_oa_budget_sap: parseApiNumber(d.vessel_oa_budget_sap),
    po_sto_count: Math.max(1, Math.trunc(parseApiNumber(d.po_sto_count) ?? 1)),
    contract_row_id: String(d.contract_row_id ?? '').trim() || null,
    revert_block: String((d.revert_block as { message?: unknown } | null | undefined)?.message ?? '').trim() || null,
    incoterm: String(d.incoterm ?? '').trim(),
  }
}

async function buildContractDetailRows(
  detailsData: Array<Record<string, unknown>>,
  shipmentId: string,
  contractNumbers: string[],
): Promise<ShipmentDetailRow[]> {
  let contractDetails = detailsData.map((d) => contractDetailRowFromApi(d, shipmentId))

  const needsEnrichment = contractDetails
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.contract_number && !row.supplier && !row.product)

  if (needsEnrichment.length > 0) {
    const enrichments = await Promise.all(
      needsEnrichment.map(({ row }) => fetchContractValidateEnrichment(row.contract_number)),
    )
    contractDetails = contractDetails.map((row, index) => {
      const enrichIdx = needsEnrichment.findIndex((item) => item.index === index)
      if (enrichIdx < 0) return row
      const enriched = enrichments[enrichIdx]
      return {
        ...row,
        supplier: row.supplier || enriched.supplier,
        product: row.product || enriched.product,
      }
    })
  }

  if (contractDetails.length === 0 && contractNumbers.length > 0) {
    const enrichments = await Promise.all(
      contractNumbers.map((cn) => fetchContractValidateEnrichment(cn)),
    )
    contractDetails = contractNumbers.map((cn, i) => {
      const enriched = enrichments[i]
      return {
        rowKey: `${shipmentId}-${cn}`,
        klip_qty_editable: true,
        contract_number: cn,
        po_number: enriched.po_number,
        supplier: enriched.supplier,
        product: enriched.product,
        contract_qty: enriched.contract_qty,
        outstanding_qty_actual: enriched.outstanding_qty,
        outstanding_qty: enriched.outstanding_qty,
        quantity_delivered_sap: null,
        quantity_receive_sap: null,
        quantity_shipment_plan: null,
        quantity_delivered_klip: null,
        quantity_receive_klip: null,
        vessel_oa_budget_sap: null,
        po_sto_count: 1,
        contract_row_id: null,
        revert_block: null,
        incoterm: '',
      }
    })
  }

  return contractDetails
}

type EtaBlock = {
  id: string
  portId?: string
  portSequence: number
  status: 'active' | 'historical'
  loadingPort: string
  contractLabels: string[]
  fields: EditEtaFields
  isEditing: boolean
  /** Unsaved block created via Add — Cancel restores the previous active ETA. */
  isDraft?: boolean
}

type ActivityLogRow = {
  id: string
  action: string
  entity_type: string
  timestamp: string
  username?: string
  full_name?: string
  before_data?: Record<string, unknown> | null
  after_data?: Record<string, unknown> | null
}

type ShipmentRemarkRow = {
  id: string
  text: string
  category?: string | null
  created_at?: string | null
  username?: string
  full_name?: string
}

function formatShipmentRemarkAuthor(remark: ShipmentRemarkRow): string {
  return remark.full_name?.trim() || remark.username?.trim() || '—'
}

function formatShipmentRemarkCategory(category?: string | null): string | null {
  const key = String(category ?? '').trim().toUpperCase()
  if (key === 'CANCEL_SHIPMENT') return 'Shipment cancellation'
  if (key === 'EDIT_SHIPMENT') return 'Edit shipment'
  return null
}

function formatActivityLabel(log: ActivityLogRow): string {
  const user = log.full_name?.trim() || log.username?.trim() || 'Unknown User'
  const entity = log.entity_type?.replace(/_/g, ' ') ?? 'Record'
  const action = log.action?.toUpperCase() ?? 'UPDATE'
  if (action === 'UPDATE' && log.entity_type === 'SHIPMENT') return `Updated Shipment — ${user}`
  if (action === 'CREATE' && log.entity_type === 'LOADING_PORT') return `Added Loading Port — ${user}`
  if (action === 'UPDATE' && log.entity_type === 'LOADING_PORT') return `Updated Estimation / Port — ${user}`
  if (action === 'CANCEL' && log.entity_type === 'LOADING_PORT') return `Cancelled Port Activity — ${user}`
  if (action === 'CANCEL' && log.entity_type === 'SHIPMENT') return `Cancelled Shipment — ${user}`
  if (log.entity_type === 'DOCUMENT' && (action === 'CREATE' || action === 'DELETE')) {
    const info = ((action === 'DELETE' ? log.before_data : log.after_data) ?? {}) as { file_name?: unknown; document_type?: unknown }
    const kind = String(info.document_type ?? '').trim().toUpperCase()
    const file = String(info.file_name ?? '').trim()
    const reason = action === 'DELETE' ? String((log.after_data as { reason?: unknown } | null)?.reason ?? '').trim() : ''
    const what = `${kind ? `${kind} ` : ''}document${file ? ` "${file}"` : ''}`
    return action === 'DELETE'
      ? `Deleted ${what}${reason ? ` (reason: ${reason})` : ''} — ${user}`
      : `Uploaded ${what} — ${user}`
  }
  if (action === 'REVERT_PO' && log.entity_type === 'SHIPMENT') {
    const before = (log.before_data ?? {}) as { poNumber?: unknown; contractNumber?: unknown }
    const po = String(before.poNumber ?? before.contractNumber ?? '').trim()
    return `Reverted PO${po ? ` ${po}` : ''} to Unplanned — ${user}`
  }
  return `${action} ${entity} — ${user}`
}

export type EditShipmentModalProps = {
  open: boolean
  onClose: () => void
  onSubmit: (payload: AddNewShipmentSubmitPayload) => Promise<void>
  editContractId?: string | null
  editShipmentId?: string | null
  /** Lookup key from the list row (sto_key). May be an operation id. */
  editStoNumber?: string | null
  /**
   * STO column of the list row that opened this modal. Null means that row has no STO.
   * Omit when the caller has no list column (the modal then derives it from the shipment).
   */
  displayStoNumber?: string | null
  /** All contract numbers on the grouped list row (comma-separated). */
  editContractNumbers?: string | null
  /** Read-only mode (e.g. Cancelled shipments on Shipments view table). */
  readOnly?: boolean
  /** Allow ATA + Quality edits while core sections stay read-only (View Shipment). */
  enableAtaQualityEditInView?: boolean
  /** Raise z-index when opened above contract detail modal. */
  stacked?: boolean
  /**
   * Called after PO attach or a save so the parent can refresh its list. After a save that changed SFAL / SFBD it carries what was saved (kg), so a page that shows
   * them (Oil Loss) can draw the new figure at once instead of waiting for its snapshot to be rebuilt.
   */
  onShipmentChanged?: (saved?: { sfalKg: number | null; sfbdKg: number | null }) => void
  /**
   * The Jetty Status the list showed for this row when the modal was opened. The modal reads the status fresh from the server, the list only when it was loaded: when
   * the two differ (JPS moved on while the table sat open) the list is re-read at once, so the badge behind the modal does not keep an older stage.
   */
  listJettyLabel?: string | null
}

export function EditShipmentModal({
  open,
  onClose,
  onSubmit,
  editContractId = null,
  editShipmentId: editShipmentIdProp = null,
  editStoNumber = null,
  displayStoNumber,
  editContractNumbers = null,
  readOnly = false,
  enableAtaQualityEditInView = false,
  stacked = false,
  onShipmentChanged,
  listJettyLabel = null,
}: EditShipmentModalProps) {
  // the read-only discharge port is drawn as its Master Port when the map has one (display only; loading ports stay as written)
  const portResolver = useDischargePortResolver()
  const drawDischargePort = useCallback((text: string) => drawnPortLabel(text, portResolver), [portResolver])
  const perms = usePermissions()
  const canEditShipment = canEditPermission(perms, 'data.shipments')
  const canAddShipment = canCreatePermission(perms, 'data.shipments')

  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [shipmentId, setShipmentId] = useState<string | null>(null)
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null)

  const [vesselName, setVesselName] = useState('')
  const [originalVesselName, setOriginalVesselName] = useState('')
  const [sapVesselName, setSapVesselName] = useState('')
  /** The master vessel the loaded shipment resolved to, and the one SAP's own code / name resolves to (for the KLIP / SAP badge). */
  const [loadedMasterVesselId, setLoadedMasterVesselId] = useState('')
  const [sapMasterVesselId, setSapMasterVesselId] = useState('')
  const [sapVesselCode, setSapVesselCode] = useState('')
  const [pendingMasterVessel, setPendingMasterVessel] = useState<MasterVesselOption | null>(null)
  const [vesselMeta, setVesselMeta] = useState<Record<string, string>>({})
  const [operationId, setOperationId] = useState('')
  const [stoNumber, setStoNumber] = useState('')
  const [plantSiteName, setPlantSiteName] = useState('')

  const [detailRows, setDetailRows] = useState<ShipmentDetailRow[]>([])
  const [contractDetailTarget, setContractDetailTarget] =
    useState<ContractDetailModalContract | null>(null)
  const [contractDetailLoading, setContractDetailLoading] = useState(false)
  const [qtyEdits, setQtyEdits] = useState<VesselPortsQuantityEdits>({})
  const [sfalQty, setSfalQty] = useState<number | null>(null)
  const [sfbdQty, setSfbdQty] = useState<number | null>(null)
  const [originalSfalQty, setOriginalSfalQty] = useState<number | null>(null)
  const [originalSfbdQty, setOriginalSfbdQty] = useState<number | null>(null)
  // SAP's own SFAL / SFBD for this row (reference beside the working figure) and the columns a user wrote on this shipment (klip_edited_fields), for the SAP / KLIP badge.
  const [sapSfalQty, setSapSfalQty] = useState<number | null>(null)
  const [sapSfbdQty, setSapSfbdQty] = useState<number | null>(null)
  const [shipmentKlipEdited, setShipmentKlipEdited] = useState<string[]>([])
  // TC (Time Charter) vessel performance metrics - manually entered, SAP does not feed these.
  const [fuelConsumption, setFuelConsumption] = useState<number | null>(null)
  const [freight, setFreight] = useState<number | null>(null)
  const [pumpRate, setPumpRate] = useState<number | null>(null)
  const [sailingSpeed, setSailingSpeed] = useState<number | null>(null)
  const [originalFuelConsumption, setOriginalFuelConsumption] = useState<number | null>(null)
  const [originalFreight, setOriginalFreight] = useState<number | null>(null)
  const [originalPumpRate, setOriginalPumpRate] = useState<number | null>(null)
  const [originalSailingSpeed, setOriginalSailingSpeed] = useState<number | null>(null)
  const [originalShortage, setOriginalShortage] = useState<number | null>(null)
  const [originalDeliveredKg, setOriginalDeliveredKg] = useState<number | null>(null)
  const [originalReceiveKg, setOriginalReceiveKg] = useState<number | null>(null)

  const [uploadingDocType, setUploadingDocType] = useState<string | null>(null)
  const [dragOverDocType, setDragOverDocType] = useState<string | null>(null)
  const [viewingDocId, setViewingDocId] = useState<string | null>(null)
  /** The Contract / SI / BL the user asked to delete, until they confirm or back out. */
  const [deleteDocTarget, setDeleteDocTarget] = useState<{ id: string; fileName: string; label: string } | null>(null)
  const [deleteDocReason, setDeleteDocReason] = useState('')
  const [deletingDoc, setDeletingDoc] = useState(false)
  /** Set when the server says the shipment was already sent to JPS: the file's link there stops working, so the user is asked once more. */
  const [deleteDocJpsWarning, setDeleteDocJpsWarning] = useState(false)
  const [pdfPreview, setPdfPreview] = useState<{ id: string; fileName: string; url: string } | null>(null)
  const pdfPreviewUrlRef = useRef<string | null>(null)
  const [shipmentStatus, setShipmentStatus] = useState<string | null>(null)
  /**
   * What the Shipment Status badge SHOWS: the status as the table and cards derive it from the effective ATAs (the server
   * sends it as effectiveStatus). `shipmentStatus` above stays the STORED value on purpose - it decides whether a JPS actual
   * locks an ATA field, and the server's JPS-first read uses that same stored value.
   */
  const [displayedShipmentStatus, setDisplayedShipmentStatus] = useState<string | null>(null)
  /** GR Close on the shipment's contract: the View Table then reads SAP quantities first, and so does the PO table's Grand Total. */
  const [contractSapClosed, setContractSapClosed] = useState(false)
  /** The PO sits in several KLIP shipments (no STO of their own): SAP's Delivered / Received are the PO's, so the Grand Total is the KLIP quantity only. */
  const [sapQtyShared, setSapQtyShared] = useState(false)
  const [shipmentDocuments, setShipmentDocuments] = useState<ShipmentDocumentItem[]>([])
  const [docsLoading, setDocsLoading] = useState(false)
  // The Contract uploaded in Commercial Documents for each PO of this shipment (read only, every version). A COD file opens in the shared preview dialog, through COD's own route.
  const [codPreview, setCodPreview] = useState<PreviewableDocument | null>(null)
  const codPoKeys = useMemo(() => detailRows.map((r) => String(r.po_number || r.contract_number || '').trim()).filter(Boolean), [detailRows])
  const { groups: codContractFiles } = useCodFiles(codPoKeys, ['contract'], open)
  const codContractGroups = useMemo(() => codGroupsOfType(codContractFiles, 'contract', codPoKeys), [codContractFiles, codPoKeys])
  const documentsSummary = useMemo(() => shipmentDocumentsSummary(shipmentDocuments, codContractGroups.length), [shipmentDocuments, codContractGroups])

  const [loadingPort, setLoadingPort] = useState('')
  const [dischargePort, setDischargePort] = useState('')
  const [loadingPorts, setLoadingPorts] = useState<LoadingPortRef[]>([])
  const [etaBlocks, setEtaBlocks] = useState<EtaBlock[]>([])
  const [dischargeEtaFields, setDischargeEtaFields] = useState<DischargeEtaFields>(emptyDischargeEtaFields)
  const [isMultiPortLoading, setIsMultiPortLoading] = useState(false)
  const [shipmentInfo, setShipmentInfo] = useState<Record<string, unknown>>({})
  const [jettyStatus, setJettyStatus] = useState<JettyStatusFields | null>(null)
  const [jettyDialogOpen, setJettyDialogOpen] = useState(false)
  const [jettyRefreshing, setJettyRefreshing] = useState(false)
  const [jettyRefreshNote, setJettyRefreshNote] = useState<string>('')
  /** Show the JPS legend entry only when JPS has actually reported an actual for this shipment. */
  const jpsCoversShipment = Object.values(jettyStatus?.jps_ata ?? {}).some((v) => Boolean(v))
  const [ataFields, setAtaFields] = useState<ShipmentAtaFields>(emptyAtaFields)
  const [originalAtaFields, setOriginalAtaFields] = useState<ShipmentAtaFields>(emptyAtaFields)
  // The latest of both, for refreshJettyStatus: it runs after an await, when the closure of the render that started it is already old.
  const ataFieldsRef = useRef<ShipmentAtaFields>(ataFields)
  const originalAtaFieldsRef = useRef<ShipmentAtaFields>(originalAtaFields)
  ataFieldsRef.current = ataFields
  originalAtaFieldsRef.current = originalAtaFields
  const [ataSapReference, setAtaSapReference] = useState<ShipmentAtaFields>(emptyAtaFields)
  const [loadingPortAtaByKey, setLoadingPortAtaByKey] = useState<Record<string, LoadingAtaFields>>({})
  const [originalLoadingPortAtaByKey, setOriginalLoadingPortAtaByKey] = useState<
    Record<string, LoadingAtaFields>
  >({})
  const [klipFieldHistory, setKlipFieldHistory] = useState<Record<string, KlipFieldEditInfo>>({})
  const [showAtaDifferencesOnly, setShowAtaDifferencesOnly] = useState(false)
  const [showQualityDifferencesOnly, setShowQualityDifferencesOnly] = useState(false)
  const [qualityEditsByPortKey, setQualityEditsByPortKey] = useState<
    Record<string, ShipmentQualityFields>
  >({})
  const [originalQualityByPortKey, setOriginalQualityByPortKey] = useState<
    Record<string, ShipmentQualityFields>
  >({})
  const [activityLog, setActivityLog] = useState<ActivityLogRow[]>([])
  const [activityLoading, setActivityLoading] = useState(false)
  const [shipmentRemarks, setShipmentRemarks] = useState<ShipmentRemarkRow[]>([])
  const [shipmentRemarksLoading, setShipmentRemarksLoading] = useState(false)

  const [editContext, setEditContext] = useState<ShipmentEditContextData | null>(null)
  const [selectedAddPoOption, setSelectedAddPoOption] = useState<ShipmentPoOption | null>(null)
  const [addingPo, setAddingPo] = useState(false)
  /** The PO the user asked to revert, until they confirm or back out. */
  const [revertPoTarget, setRevertPoTarget] = useState<{ contractRowId: string; label: string } | null>(null)
  const [revertingPo, setRevertingPo] = useState(false)
  /** Why the server refused, shown inside the confirm panel (the notification at the top of the modal is out of sight while the PO table is on screen). */
  const [revertPoError, setRevertPoError] = useState<string | null>(null)
  /** Set when the operation already finished discharging: the date to show while asking to reopen it. */
  const [reopenConfirmAta, setReopenConfirmAta] = useState<string | null>(null)
  const [editRemark, setEditRemark] = useState('')
  const [etaBaseline, setEtaBaseline] = useState<ShipmentEtaBaseline | null>(null)

  const initSessionRef = useRef<string | null>(null)
  // Refs, so the load callback does not change identity (and re-run the open effect) when the page re-renders its list.
  const listJettyLabelRef = useRef<string | null>(null)
  const onShipmentChangedRef = useRef(onShipmentChanged)
  onShipmentChangedRef.current = onShipmentChanged

  const isCancelledShipment = normalizeShipmentStatusKey(shipmentStatus) === 'CANCELLED'
  const canModifyCoreSections = canEditShipment && !readOnly
  // The Discharge Port stays editable until the shipment is COMPLETED (Ryan, 2026-12-01); the status is the one the page shows.
  const canEditDischargePort =
    canModifyCoreSections && normalizeShipmentStatusKey(displayedShipmentStatus ?? shipmentStatus) !== 'COMPLETED'
  const canEditAtaQuality =
    canEditShipment &&
    (!readOnly || enableAtaQualityEditInView) &&
    !isCancelledShipment
  const canAddPoOnEdit =
    (canEditShipment || canAddShipment) &&
    !readOnly &&
    Boolean(shipmentId) &&
    editContext?.can_add_po === true

  const applyMasterVessel = useCallback((v: MasterVesselOption) => {
    const charterFromTerms = charterTypeFromMasterTerms(v.terms)
    setVesselName(String(v.vessel_name ?? '').trim())
    setPendingMasterVessel(v)
    setVesselMeta((prev) => ({
      ...prev,
      vessel_code: v.vessel_code ?? '',
      vessel_owner: v.vessel_owner ?? '',
      vessel_capacity: v.vessel_capacity_mt != null ? String(v.vessel_capacity_mt) : prev.vessel_capacity,
      vessel_hull_type: String(v.vessel_type ?? v.hull_type ?? prev.vessel_hull_type ?? ''),
      charter_type: charterFromTerms || prev.charter_type,
    }))
  }, [])

  // The vessel on screen is the master's spelling; SAP may spell the same vessel differently. Same master vessel = same vessel, no KLIP badge.
  const sapVesselNameCompared = sapVesselNameForCompare(
    vesselName,
    sapVesselName,
    sapMasterVesselId,
    pendingMasterVessel?.id || loadedMasterVesselId,
  )
  const vesselOverride = hasKlipVesselNameOverride(vesselName, sapVesselNameCompared)
  const vesselMismatch = hasKlipSapMismatch(vesselName, sapVesselNameCompared, 'text')
  const vesselProvenance = resolveKlipSapProvenance({
    klipValue: vesselName,
    sapValue: sapVesselNameCompared,
    format: 'text',
  })
  const showVesselSapFooter = shouldShowKlipSapFooter(vesselProvenance, sapVesselName, 'text')

  const qtyTableRows: VesselPortsQuantityRow[] = useMemo(
    () =>
      detailRows.map((d) => ({
        rowKey: d.rowKey,
        contract_ext_no: d.contract_number,
        po_number: d.po_number,
        contract_qty: d.contract_qty,
        quantity_delivered: d.quantity_delivered_klip,
        quantity_receive: d.quantity_receive_klip,
        quantity_shipment_plan: d.quantity_shipment_plan,
      })),
    [detailRows],
  )

  const vesselCapacityMt = parseApiNumber(vesselMeta.vessel_capacity)

  const poTableQtyTotals = useMemo(() => {
    let contractQty = 0
    let sapDelivered = 0
    let sapReceive = 0
    let osQty = 0
    let shipmentPlan = 0
    let hasShipmentPlan = false
    for (const row of detailRows) {
      contractQty += row.contract_qty ?? 0
      sapDelivered += row.quantity_delivered_sap ?? 0
      sapReceive += row.quantity_receive_sap ?? 0
      osQty += row.outstanding_qty_actual ?? 0
      // the plan as edited on screen, so the Grand Total follows what the user types
      const planKg = qtyEdits[row.rowKey]?.quantity_shipment_plan !== undefined
        ? qtyEdits[row.rowKey]?.quantity_shipment_plan
        : row.quantity_shipment_plan
      if (planKg != null) {
        shipmentPlan += planKg
        hasShipmentPlan = true
      }
    }
    return { contractQty, sapDelivered, sapReceive, osQty, shipmentPlan: hasShipmentPlan ? shipmentPlan : null }
  }, [detailRows, qtyEdits])

  const qtyTotals = useMemo(
    () => sumVesselPortsQuantityEdits(qtyTableRows, qtyEdits),
    [qtyTableRows, qtyEdits],
  )

  // What the PO table's Grand Total shows for Delivered / Received: the same number as the Shipments View Table (KLIP, else SAP; SAP for a COMPLETED shipment).
  const shipmentCompletedForQty =
    normalizeShipmentStatusKey(displayedShipmentStatus ?? shipmentStatus) === 'COMPLETED'
  const grandTotalKg = useMemo(
    () =>
      shipmentModalGrandTotalsKg({
        klipDeliveredKg: qtyTotals.quantity_delivered,
        klipReceiveKg: qtyTotals.quantity_receive,
        sapDeliveredKg: poTableQtyTotals.sapDelivered,
        sapReceiveKg: poTableQtyTotals.sapReceive,
        contractSapClosed,
        sapQtyShared,
        shipmentCompleted: shipmentCompletedForQty,
      }),
    [qtyTotals, poTableQtyTotals, contractSapClosed, sapQtyShared, shipmentCompletedForQty],
  )
  // The footer under the Klip columns adds up the Klip column. The View Table total can be SAP's instead (a COMPLETED shipment, or no Klip quantity),
  // so it is a line of its own, with its source, and only when it differs from what the columns add up to.
  const grandTotalSource = useMemo(
    () => ({
      delivered: shipmentModalGrandTotalSource(grandTotalKg.delivered, qtyTotals.quantity_delivered, poTableQtyTotals.sapDelivered),
      receive: shipmentModalGrandTotalSource(grandTotalKg.receive, qtyTotals.quantity_receive, poTableQtyTotals.sapReceive),
    }),
    [grandTotalKg, qtyTotals, poTableQtyTotals],
  )
  const viewTableTotalDiffers =
    !quantityKgValuesEqual(grandTotalKg.delivered, qtyTotals.quantity_delivered) ||
    !quantityKgValuesEqual(grandTotalKg.receive, qtyTotals.quantity_receive)

  const isTcCharter = isTcCharterType(vesselMeta.charter_type)
  const headerVesselOaBudget = parseApiNumber(shipmentInfo.vessel_oa_budget)

  const tcFreightBudgetIdrKg = useMemo(
    () =>
      computeShipmentFreightBudgetIdrKg(
        detailRows.map((d) => {
          const edited = qtyEdits[d.rowKey]
          return {
            vessel_oa_budget_sap: d.vessel_oa_budget_sap,
            quantity_kg:
              edited?.quantity_delivered !== undefined
                ? edited.quantity_delivered ?? 0
                : d.quantity_delivered_klip ?? 0,
          }
        }),
        headerVesselOaBudget,
      ),
    [detailRows, qtyEdits, headerVesselOaBudget],
  )

  const tcR4ShortageMt = useMemo(() => {
    const rows = detailRows.map((d) => {
      const edited = qtyEdits[d.rowKey]
      return {
        quantity_delivered_klip:
          edited?.quantity_delivered !== undefined ? edited.quantity_delivered : d.quantity_delivered_klip,
        quantity_delivered_sap: d.quantity_delivered_sap,
        quantity_receive_klip:
          edited?.quantity_receive !== undefined ? edited.quantity_receive : d.quantity_receive_klip,
        quantity_receive_sap: d.quantity_receive_sap,
      }
    })
    return computeShipmentR4ShortageMt(rows)
  }, [detailRows, qtyEdits])

  const loadingPortRows = useMemo(
    () =>
      loadingPorts
        .filter((p) => !p.is_discharge_port)
        .slice()
        .sort((a, b) => (a.port_sequence ?? 0) - (b.port_sequence ?? 0)),
    [loadingPorts],
  )

  /*
   * The header's one-line answer to "does this shipment need checking?". Computed over every port,
   * loading and discharge, because a disagreement can sit three scrolls down inside a collapsed
   * block and would otherwise only be found by reading the whole modal.
   */
  const provenanceNote = useMemo(
    () =>
      describePortProvenance(
        summarizePortProvenance(loadingPorts as unknown as Record<string, unknown>[]),
      ),
    [loadingPorts],
  )

  const dischargePortRow = useMemo(
    () => loadingPorts.find((p) => p.is_discharge_port),
    [loadingPorts],
  )

  const etaBlockSnapshots: ShipmentEtaBlockSnapshot[] = useMemo(
    () =>
      etaBlocks.map((block) => ({
        portSequence: block.portSequence,
        status: block.status,
        isDraft: block.isDraft,
        fields: block.fields,
      })),
    [etaBlocks],
  )

  const hasQtyEdits = useMemo(
    () => hasVesselPortsQuantityUserEdits(qtyTableRows, qtyEdits),
    [qtyTableRows, qtyEdits],
  )
  const hasPlanQtyEdits = useMemo(
    () => hasShipmentPlanQtyEdits(qtyTableRows, qtyEdits),
    [qtyTableRows, qtyEdits],
  )

  const hasEtaEdits = useMemo(
    () =>
      hasShipmentEtaEdits(etaBaseline, {
        isMultiPortLoading,
        dischargeEta: dischargeEtaFields,
        etaBlocks: etaBlockSnapshots,
      }),
    [etaBaseline, isMultiPortLoading, dischargeEtaFields, etaBlockSnapshots],
  )

  const hasAtaEdits = useMemo(
    () =>
      hasShipmentAtaEdits({
        isMultiPortLoading,
        ataFields,
        originalAtaFields,
        loadingPortAtaByKey,
        originalLoadingPortAtaByKey,
      }),
    [
      isMultiPortLoading,
      ataFields,
      originalAtaFields,
      loadingPortAtaByKey,
      originalLoadingPortAtaByKey,
    ],
  )

  const currentQualityByPortKey = useMemo(
    () => resolveCurrentQualityByPortKey(originalQualityByPortKey, qualityEditsByPortKey),
    [originalQualityByPortKey, qualityEditsByPortKey],
  )

  const hasQualityEdits = useMemo(
    () => hasShipmentQualityEdits(originalQualityByPortKey, currentQualityByPortKey),
    [originalQualityByPortKey, currentQualityByPortKey],
  )

  const hasSfalSfbdEdits =
    !quantityKgValuesEqual(sfalQty, originalSfalQty) || !quantityKgValuesEqual(sfbdQty, originalSfbdQty)
  const hasLimitedEdits = hasAtaEdits || hasQualityEdits || hasSfalSfbdEdits

  const requiresEditRemark =
    hasEtaEdits || hasQtyEdits || hasPlanQtyEdits || hasAtaEdits || hasQualityEdits || hasSfalSfbdEdits
  const editRemarkMissing = requiresEditRemark && !editRemark.trim()
  const showSaveButton = canModifyCoreSections || (canEditAtaQuality && hasLimitedEdits)
  // Submit to Jetty: only where the Jetty columns exist at all (NEXT_PUBLIC_JPS_ENABLED), for someone who may edit shipments, in the edit modal (not View).
  const showSubmitToJetty = JETTY_COLUMNS_ENABLED && canEditShipment && !readOnly && Boolean(shipmentId)
  const refreshJettyStatus = async () => {
    if (!shipmentId) return
    try {
      // The Jetty answer is keyed on the shipment's STO, so no `sto` hint is needed to re-read it.
      const res = await api.get(`/shipments/${shipmentId}/edit-payload`)
      const payload = res.data?.data as { jettyStatus?: JettyStatusFields | null; shipmentInfo?: Record<string, unknown> | null } | null
      setJettyStatus(payload?.jettyStatus ?? null)
      /*
       * JPS can report an actual while this modal is open (Hose On logged, a webhook, the Refresh icon). The Jetty status above then carries it, but the date fields
       * were read once when the modal opened, so the new JPS date showed only as the small reference line under an EMPTY field. Take the fresh effective dates into
       * every ATA field the user has not touched (its value still equals what was loaded); a field the user edited keeps the edit, and the baseline moves with the
       * fields that moved, so the save does not read a JPS date as a KLIP edit.
       */
      if (payload?.shipmentInfo) {
        const fresh = ataFieldsFromShipmentInfo(payload.shipmentInfo)
        const current = ataFieldsRef.current
        const baseline = originalAtaFieldsRef.current
        const nextCurrent = { ...current }
        const nextBaseline = { ...baseline }
        for (const key of Object.keys(fresh) as Array<keyof ShipmentAtaFields>) {
          if (current[key] === baseline[key]) {
            nextCurrent[key] = fresh[key]
            nextBaseline[key] = fresh[key]
          }
        }
        setAtaFields(nextCurrent)
        setOriginalAtaFields(nextBaseline)
        setAtaSapReference(ataSapReferenceFromShipmentInfo(payload.shipmentInfo))
      }
    } catch {
      /* the badge refreshes the next time the modal opens */
    }
  }
  /**
   * Whatever changed the Jetty status (a submission, a resubmission, a refresh that found a new status) must reach the list behind this modal too: the page
   * re-reads it through onShipmentChanged, as it does after a save. The backend has already cleared its own cache for the list.
   */
  const jettyChanged = () => {
    void refreshJettyStatus()
    onShipmentChanged?.()
  }
  /** Ask JPS now (the icon beside the Jetty Status), so the user does not wait for the next check; shows what JPS said and updates the list when it changed. */
  const refreshJettyFromJps = async () => {
    if (!shipmentId || jettyRefreshing) return
    setJettyRefreshing(true)
    setJettyRefreshNote('')
    try {
      const res = await api.post(`/shipments/${shipmentId}/jetty/refresh`)
      const data = res.data?.data as JettyRefreshResult | undefined
      if (data?.refresh) {
        setJettyRefreshNote(describeJettyRefresh(data.refresh).text)
        // Also when JPS was not asked ("too soon"): KLIP may already hold a newer status than this modal opened with.
        if (jettyRefreshNeedsReload(data.refresh, jettyStatus?.jetty_status)) jettyChanged()
      }
    } catch (err) {
      const e = err as { response?: { data?: { error?: { message?: string } } }; message?: string }
      setJettyRefreshNote(e?.response?.data?.error?.message || e?.message || 'Could not ask JPS')
    } finally {
      setJettyRefreshing(false)
    }
  }
  const showRemarkField =
    requiresEditRemark && (canModifyCoreSections || canEditAtaQuality)

  const totalDeliveredKlipKg = qtyTotals.quantity_delivered ?? 0
  const capacityPct =
    vesselCapacityMt != null && vesselCapacityMt > 0
      ? Math.min(100, (totalDeliveredKlipKg / 1000 / vesselCapacityMt) * 100)
      : 0

  const resetState = useCallback(() => {
    setShipmentId(null)
    setVesselName('')
    setOriginalVesselName('')
    setSapVesselName('')
    setLoadedMasterVesselId('')
    setSapMasterVesselId('')
    setSapVesselCode('')
    setPendingMasterVessel(null)
    setVesselMeta({})
    setDetailRows([])
    setQtyEdits({})
    setSfalQty(null)
    setSfbdQty(null)
    setSapSfalQty(null)
    setSapSfbdQty(null)
    setShipmentKlipEdited([])
    setFuelConsumption(null)
    setFreight(null)
    setPumpRate(null)
    setSailingSpeed(null)
    setOriginalShortage(null)
    setEtaBlocks([])
    setDischargeEtaFields(emptyDischargeEtaFields())
    setIsMultiPortLoading(false)
    setActivityLog([])
    setShipmentRemarks([])
    setShipmentRemarksLoading(false)
    setShipmentInfo({})
    setJettyStatus(null)
    setAtaFields(emptyAtaFields())
    setOriginalAtaFields(emptyAtaFields())
    setAtaSapReference(emptyAtaFields())
    setOriginalLoadingPortAtaByKey({})
    setShowAtaDifferencesOnly(false)
    setShowQualityDifferencesOnly(false)
    setQualityEditsByPortKey({})
    setOriginalQualityByPortKey({})
    setUploadingDocType(null)
    setDragOverDocType(null)
    setViewingDocId(null)
    if (pdfPreviewUrlRef.current) {
      window.URL.revokeObjectURL(pdfPreviewUrlRef.current)
      pdfPreviewUrlRef.current = null
    }
    setPdfPreview(null)
    setShipmentStatus(null)
    setDisplayedShipmentStatus(null)
    setShipmentDocuments([])
    setDocsLoading(false)
    setEditContext(null)
    setSelectedAddPoOption(null)
    setAddingPo(false)
    setReopenConfirmAta(null)
    setEditRemark('')
    setEtaBaseline(null)
    setPlantSiteName('')
    initSessionRef.current = null
  }, [])

  const loadShipmentDocuments = useCallback(async (sid: string) => {
    setDocsLoading(true)
    try {
      const params = new URLSearchParams()
      params.append('shipmentId', sid)
      const res = await api.get(`/documents?${params.toString()}`)
      setShipmentDocuments(res.data?.data ?? [])
    } catch {
      setShipmentDocuments([])
    } finally {
      setDocsLoading(false)
    }
  }, [])

  const handleDownloadDocument = useCallback(async (docId: string, fileName: string) => {
    try {
      const response = await api.get(`/documents/${docId}/download`, { responseType: 'blob' })
      const blob = new Blob([response.data])
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.URL.revokeObjectURL(url)
    } catch {
      setNotification({ type: 'error', message: 'Failed to download document. Please try again.' })
    }
  }, [])

  const loadActivityLog = useCallback(async (sid: string) => {
    setActivityLoading(true)
    try {
      const res = await api.get(`/shipments/${sid}/activity-log`)
      setActivityLog(res.data?.data ?? [])
    } catch {
      setActivityLog([])
    } finally {
      setActivityLoading(false)
    }
  }, [])

  const loadShipmentRemarks = useCallback(async (sid: string) => {
    setShipmentRemarksLoading(true)
    try {
      const res = await api.get(`/shipments/${sid}/remarks`)
      setShipmentRemarks(Array.isArray(res.data?.data) ? res.data.data : [])
    } catch {
      setShipmentRemarks([])
    } finally {
      setShipmentRemarksLoading(false)
    }
  }, [])

  const loadShipment = useCallback(
    async (
      contractId: string,
      directShipmentId?: string | null,
      preferredStoNumber?: string | null,
    ) => {
      setLoading(true)
      setShipmentId(null)
      try {
        let sid = directShipmentId?.trim() || ''
        if (!sid) {
          const listRes = await api.get('/shipments', {
            params: { contract: contractId, limit: 100, page: 1, compact: 'true' },
          })
          const shipments: Array<Record<string, unknown>> = listRes.data?.data?.shipments ?? []
          const first = shipments[0]
          if (!first?.id) throw new Error('No shipment found for this contract')
          sid = String(first.id)
        }

        const payloadRes = await api.get(`/shipments/${sid}/edit-payload`, {
          params: preferredStoNumber?.trim() ? { sto: preferredStoNumber.trim() } : undefined,
        })
        const payload = payloadRes.data?.data as {
          shipment?: Record<string, unknown>
          editContext?: ShipmentEditContextData | null
          ports?: LoadingPortRef[]
          shipmentInfo?: Record<string, unknown> | null
          contractDetails?: Array<Record<string, unknown>>
          jettyStatus?: JettyStatusFields | null
          effectiveStatus?: string | null
        } | null
        if (!payload?.shipment) throw new Error('Failed to load shipment')

        const row = { ...payload.shipment, id: sid } as Record<string, unknown>
        const editContext = payload.editContext ?? null
        setKlipFieldHistory(
          (payload as { fieldHistory?: Record<string, KlipFieldEditInfo> }).fieldHistory ?? {},
        )
        const ports: LoadingPortRef[] = payload.ports ?? []
        const info: Record<string, unknown> = payload.shipmentInfo ?? {}

        setShipmentId(sid)

        const contractNumbers = mergeContractNumberLists(
          editContractNumbers,
          editContext?.contract_numbers,
          row.contract_numbers as string | undefined,
          row.contract_number as string | undefined,
          contractId,
        )

        setShipmentStatus(String(row.status ?? info.status ?? '').trim() || null)
        setDisplayedShipmentStatus(
          String(payload.effectiveStatus ?? row.status ?? info.status ?? '').trim() || null,
        )
        setLoadingPorts(ports)
        setJettyStatus(payload.jettyStatus ?? null)
        // Once per opening: the list showed another Jetty Status than the server holds now, so re-read the list.
        const shownInList = listJettyLabelRef.current
        listJettyLabelRef.current = null
        if (JETTY_COLUMNS_ENABLED && shownInList != null && jettyStatusLabel(payload.jettyStatus ?? null) !== shownInList) {
          onShipmentChangedRef.current?.()
        }
        setShipmentInfo(info)
        const loadedAta = ataFieldsFromShipmentInfo(info)
        setAtaFields(loadedAta)
        setOriginalAtaFields(loadedAta)
        setAtaSapReference(ataSapReferenceFromShipmentInfo(info))

        setEditContext(editContext)
        setSelectedAddPoOption(null)

        // preferredStoNumber is the list lookup key (sto_key), which is the OP- id on a
        // second voyage. The STO field follows the table column when the page passed it,
        // otherwise the SAP shell (numeric shipment_id) keeps the contract STO and a
        // KLIP-added row does not.
        const displaySto = resolveEditShipmentStoNumber({
          listStoNumber: displayStoNumber,
          listStoProvided: displayStoNumber !== undefined,
          lookupKey: preferredStoNumber,
          shipmentId: row.shipment_id as string | null,
          operationId: row.operation_id as string | null,
          contractStoNumber: (row.contract_sto_number ?? row.sto_number) as string | null,
        })

        const detailsData = Array.isArray(payload.contractDetails) ? payload.contractDetails : []
        let contractDetails = await buildContractDetailRows(
          detailsData,
          sid,
          contractNumbers,
        )

        const hasPerPoKlip = contractDetails.some(
          (r) => r.quantity_delivered_klip != null || r.quantity_receive_klip != null,
        )
        const shipmentDeliveredKlipKg = shipmentStoredQtyKg(parseApiNumber(info.quantity_delivered_klip))
        const shipmentDeliveredKg = shipmentStoredQtyKg(parseApiNumber(info.quantity_delivered))
        const shipmentReceiveKg = shipmentStoredQtyKg(parseApiNumber(info.actual_vessel_qty_receive))
        if (!hasPerPoKlip) {
          // Legacy: header-only KLIP sum (pre per-PO persist) — redistribute for display.
          const klipSeeded = seedKlipQtyFromShipmentHeader(
            contractDetails.map((r) => ({
              quantity_delivered: r.quantity_delivered_sap,
              quantity_receive: r.quantity_receive_sap,
            })),
            {
              shipmentDeliveredKlipKg,
              shipmentDeliveredKg,
              shipmentReceiveKg,
            },
          )
          contractDetails = contractDetails.map((row, i) => ({
            ...row,
            quantity_delivered_klip: klipSeeded[i]?.quantity_delivered ?? null,
            quantity_receive_klip: klipSeeded[i]?.quantity_receive ?? null,
          }))
        }

        setDetailRows(contractDetails)
        setQtyEdits({})

        const klipVn = String(row.vessel_name_klip ?? row.vessel_name ?? '').trim()
        const sapVn = String(row.vessel_name_sap ?? '').trim()
        const masterVn = String(row.vessel_name_master ?? '').trim()
        const grClosed = isContractSapClosedFlag(row.is_contract_sap_closed)
        setContractSapClosed(grClosed)
        setSapQtyShared(row.sap_qty_shared === true)
        const primaryVn = shipmentVesselPrimaryName(klipVn, sapVn, {
          masterName: masterVn,
          contractSapClosed: grClosed,
        })
        const nameOverride = hasKlipVesselNameOverride(klipVn, sapVn)
        const masterAlignedWithKlip =
          !nameOverride ||
          (Boolean(masterVn) &&
            normalizeVesselNameKey(masterVn) === normalizeVesselNameKey(klipVn))
        setSapVesselName(sapVn)
        setLoadedMasterVesselId(String(row.master_vessel_resolved_id ?? '').trim())
        setSapMasterVesselId(String(row.master_vessel_sap_resolved_id ?? '').trim())
        setSapVesselCode(String(row.vessel_code_sap ?? '').trim())
        setVesselName(primaryVn)
        setOriginalVesselName(primaryVn)
        setPendingMasterVessel(
          masterAlignedWithKlip && (masterVn || row.vessel_code_master)
            ? {
                id: String(
                  row.master_vessel_resolved_id ?? row.master_vessel_id ?? '',
                ),
                vessel_code: String(row.vessel_code_master ?? row.vessel_code ?? '') || null,
                vessel_name: masterVn || primaryVn,
                vessel_capacity_mt:
                  row.vessel_capacity_mt_master != null
                    ? Number(row.vessel_capacity_mt_master)
                    : null,
                vessel_owner: String(row.vessel_owner_master ?? row.vessel_owner ?? '') || null,
                vessel_type: String(row.vessel_type_master ?? '') || null,
                terms: String(row.vessel_terms_master ?? '') || null,
              }
            : null,
        )
        const charterFromMaster = masterAlignedWithKlip
          ? charterTypeFromMasterTerms(String(row.vessel_terms_master ?? '') || null)
          : ''
        setVesselMeta({
          vessel_code: firstNonEmptyVesselField(
            row.vessel_code,
            masterAlignedWithKlip ? row.vessel_code_master : null,
            !nameOverride ? row.vessel_code_sap : null,
          ),
          // Owner from Master Vessel (no SAP compare line in UI).
          vessel_owner: firstNonEmptyVesselField(
            row.vessel_owner,
            masterAlignedWithKlip ? row.vessel_owner_master : null,
            !nameOverride ? row.vessel_owner_sap : null,
          ),
          vessel_capacity: firstNonEmptyVesselField(
            row.vessel_capacity && String(row.vessel_capacity) !== '0' && String(row.vessel_capacity) !== '0.00'
              ? row.vessel_capacity
              : null,
            masterAlignedWithKlip ? row.vessel_capacity_mt_master : null,
          ),
          vessel_draft: String(row.vessel_draft ?? ''),
          vessel_hull_type: firstNonEmptyVesselField(
            row.vessel_hull_type,
            masterAlignedWithKlip ? row.vessel_type_master : null,
          ),
          charter_type: firstNonEmptyVesselField(
            charterFromMaster,
            row.charter_type,
          ),
          port_of_discharge: String(row.port_of_discharge ?? info.vessel_discharge_port_1 ?? ''),
        })
        setOperationId(String(row.operation_id ?? ''))
        setStoNumber(displaySto === '-' ? '' : displaySto)

        const loadingPortRows = ports
          .filter((p) => !p.is_discharge_port)
          .slice()
          .sort((a, b) => (a.port_sequence ?? 0) - (b.port_sequence ?? 0))

        const polKlip =
          resolveKlipPortInputValue(loadingPortRows[0]?.port_name) ||
          resolveKlipPortInputValue(info.vessel_loading_port_1) ||
          resolveKlipPortInputValue(row.port_of_loading)
        const podKlip =
          resolveKlipPortInputValue(info.vessel_discharge_port_1) ||
          resolveKlipPortInputValue(row.port_of_discharge)
        setLoadingPort(polKlip)
        setDischargePort(podKlip)

        const sfal = parseApiNumber(info.sfal_qty ?? row.sfal_qty)
        const sfbd = parseApiNumber(info.sfbd_qty ?? row.sfbd_qty)
        setSfalQty(sfal)
        setSfbdQty(sfbd)
        setOriginalSfalQty(sfal)
        setOriginalSfbdQty(sfbd)
        setSapSfalQty(parseApiNumber(info.sap_sfal_qty))
        setSapSfbdQty(parseApiNumber(info.sap_sfbd_qty))
        setShipmentKlipEdited(Array.isArray(info.klip_edited_fields) ? (info.klip_edited_fields as unknown[]).map((c) => String(c)) : [])

        const fuelConsumptionVal = parseApiNumber(info.fuel_consumption ?? row.fuel_consumption)
        const freightVal = parseApiNumber(info.freight ?? row.freight)
        const pumpRateVal = parseApiNumber(info.pump_rate ?? row.pump_rate)
        const sailingSpeedVal = parseApiNumber(info.sailing_speed ?? row.sailing_speed)
        const shortageVal = parseApiNumber(info.shortage ?? row.shortage)
        setFuelConsumption(fuelConsumptionVal)
        setFreight(freightVal)
        setPumpRate(pumpRateVal)
        setSailingSpeed(sailingSpeedVal)
        setOriginalFuelConsumption(fuelConsumptionVal)
        setOriginalFreight(freightVal)
        setOriginalPumpRate(pumpRateVal)
        setOriginalSailingSpeed(sailingSpeedVal)
        setOriginalShortage(shortageVal)

        const deliveredKg =
          contractDetails.reduce((s, r) => s + (r.quantity_delivered_klip ?? 0), 0)
          || shipmentDeliveredKlipKg
          || shipmentDeliveredKg
        const receiveKg =
          contractDetails.reduce((s, r) => s + (r.quantity_receive_klip ?? 0), 0)
          || shipmentReceiveKg
        setOriginalDeliveredKg(deliveredKg)
        setOriginalReceiveKg(receiveKg)

        const dischargeEta = dischargeEtaFromInfo(info, row)
        setDischargeEtaFields(dischargeEta)

        const poLabels = contractDetails.map((d) => d.po_number || d.contract_number).filter(Boolean)
        const multiPort = loadingPortRows.length > 1
        setIsMultiPortLoading(multiPort)

        if (multiPort) {
          // Multi-contract STO group: each loading port belongs to one contract's shipment
          // row — label it with that contract's PO(s) rather than the whole group's list.
          const labelsByContract = new Map<string, string[]>()
          for (const d of contractDetails) {
            const cn = String(d.contract_number ?? '').trim()
            if (!cn) continue
            const label = d.po_number || d.contract_number
            if (!label) continue
            labelsByContract.set(cn, [...(labelsByContract.get(cn) ?? []), label])
          }
          // `info`/`row` are shipment-level fields scoped to the anchor shipment (sid) only —
          // they must not leak into other ports' blocks, or every port with no data of its
          // own on `vessel_loading_ports` would incorrectly display the anchor's dates.
          const portBelongsToAnchor = (p: LoadingPortRef) =>
            Boolean(p.shipment_id) && String(p.shipment_id) === sid
          const blocks: EtaBlock[] = loadingPortRows.map((portRow) => {
            const portContract = String(portRow.contract_number ?? '').trim()
            const contractLabels =
              (portContract && labelsByContract.get(portContract)) || poLabels
            const isAnchorPort = portBelongsToAnchor(portRow)
            return {
              id: portRow.id || `port-${portRow.port_sequence ?? 1}`,
              portId: portRow.id,
              portSequence: portRow.port_sequence ?? 1,
              status: 'active' as const,
              loadingPort: resolveKlipPortInputValue(portRow.port_name),
              contractLabels,
              fields: loadingEtaFromPortRow(portRow, isAnchorPort ? info : {}, isAnchorPort ? row : {}),
              isEditing: false,
            }
          })
          setEtaBlocks(blocks)
          const ataByKey: Record<string, LoadingAtaFields> = {}
          for (const portRow of loadingPortRows) {
            ataByKey[loadingPortAtaStateKey(portRow)] = loadingAtaFromPortRow(
              portRow,
              portBelongsToAnchor(portRow) ? info : {},
            )
          }
          setLoadingPortAtaByKey(ataByKey)
          setOriginalLoadingPortAtaByKey({ ...ataByKey })
          setEtaBaseline(
            buildShipmentEtaBaseline({
              isMultiPortLoading: true,
              dischargeEta,
              etaBlocks: blocks,
            }),
          )
        } else {
          setLoadingPortAtaByKey({})
          setOriginalLoadingPortAtaByKey({})
          const loadingPortRow = loadingPortRows[0]

          const etaFields: EditEtaFields = {
            ...loadingEtaFromPortRow(loadingPortRow, info, row),
            ...dischargeEta,
          }

          const blocks: EtaBlock[] = [
            {
              id: `eta-active-${Date.now()}`,
              portId: loadingPortRow?.id,
              portSequence: loadingPortRow?.port_sequence ?? 1,
              status: 'active',
              loadingPort: polKlip,
              contractLabels: poLabels,
              fields: etaFields,
              isEditing: false,
            },
          ]
          setEtaBlocks(blocks)
          setEtaBaseline(
            buildShipmentEtaBaseline({
              isMultiPortLoading: false,
              dischargeEta,
              etaBlocks: blocks,
            }),
          )
        }
        const dischargePortForQuality = ports.find((p) => p.is_discharge_port)
        setOriginalQualityByPortKey(
          buildQualityBaselineFromPorts(loadingPortRows, dischargePortForQuality, info, sid),
        )
        setQualityEditsByPortKey({})
        setEditRemark('')

        const plantCode = String(row.plant_code ?? '').trim()
        const groupPlant = String(row.plant_site ?? '').trim()
        if (groupPlant && groupPlant !== 'Blank') {
          setPlantSiteName(groupPlant)
        } else if (plantCode) {
          setPlantSiteName(plantCode)
          void api
            .get('/master-plants', { params: { search: plantCode, limit: 20 } })
            .then((plantsRes) => {
              const items: Array<{ plant_code?: string; plant_name?: string; group_plant?: string }> =
                plantsRes?.data?.data?.items ?? []
              const match = items.find(
                (p) => String(p.plant_code ?? '').trim().toUpperCase() === plantCode.toUpperCase(),
              )
              const resolved =
                match?.group_plant?.trim() || match?.plant_name?.trim() || ''
              if (resolved) setPlantSiteName(resolved)
            })
            .catch(() => {})
        } else {
          setPlantSiteName('')
        }

        void (async () => {
          await loadShipmentDocuments(sid)
          void loadActivityLog(sid)
          void loadShipmentRemarks(sid)
        })()
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'Failed to load shipment'
        setNotification({ type: 'error', message: msg })
      } finally {
        setLoading(false)
      }
    },
    [loadActivityLog, loadShipmentRemarks, loadShipmentDocuments, editContractNumbers, readOnly, displayStoNumber],
  )

  const handleRevertPo = useCallback(async () => {
    if (!shipmentId || !revertPoTarget) return
    setRevertingPo(true)
    setRevertPoError(null)
    setNotification(null)
    try {
      const outcome = await revertPurchaseOrderFromShipment({ shipmentId, contractRowId: revertPoTarget.contractRowId })
      setRevertPoTarget(null)
      onShipmentChanged?.()
      if (outcome.removedShipmentId && outcome.removedShipmentId === shipmentId) {
        // The row this modal had open belonged to that PO and is gone: the operation's row is another one now, so the list reopens it from there.
        onClose()
        return
      }
      setNotification({ type: 'success', message: `PO ${outcome.poNumber || outcome.contractNumber} returned to Unplanned.` })
      const contractId = editContractId?.trim()
      const directId = editShipmentIdProp?.trim()
      const sto = editStoNumber?.trim()
      if (directId) {
        await loadShipment(contractId || directId, directId, sto)
      } else if (contractId) {
        await loadShipment(contractId, null, sto)
      }
    } catch (error: unknown) {
      const axiosErr = error as { response?: { data?: { error?: { message?: string } } }; message?: string }
      // The panel stays open with the reason, so the refusal is read where the button was pressed.
      setRevertPoError(axiosErr.response?.data?.error?.message || axiosErr.message || 'Failed to revert the PO')
    } finally {
      setRevertingPo(false)
    }
  }, [shipmentId, revertPoTarget, onShipmentChanged, onClose, editContractId, editShipmentIdProp, editStoNumber, loadShipment])

  const handleAddPo = useCallback(async (reopenOperation = false) => {
    if (!shipmentId || !selectedAddPoOption) {
      setNotification({ type: 'error', message: 'Select a PO to add.' })
      return
    }

    setAddingPo(true)
    setNotification(null)
    setReopenConfirmAta(null)
    try {
      const outcome = await attachPurchaseOrderToShipment({
        shipmentId,
        contractRowId: selectedAddPoOption.key,
        stoQtyAssignedKg: 0,
        reopenOperation,
      })
      const baseMessage = 'PO added. Set Delivered Qty (Klip) and Received Qty (Klip) on the row.'
      if (outcome.reopenedFromAta && outcome.remainingAta) {
        // A manual clear only overrides: SAP / JPS / the discharge port row still carry a discharge-complete ATA, so the operation did not reopen.
        setNotification({
          type: 'error',
          message: `${baseMessage} The discharge-complete ATA (${outcome.reopenedFromAta}) could not be cleared: ${outcome.remainingAta} still comes from SAP, JPS or the discharge port, so the operation stays Completed until that is cleared.`,
        })
      } else if (outcome.reopenedFromAta) {
        setNotification({
          type: 'success',
          message: `${baseMessage} The operation was reopened: its discharge-complete ATA (${outcome.reopenedFromAta}) was cleared.`,
        })
      } else {
        setNotification({ type: 'success', message: baseMessage })
      }
      const contractId = editContractId?.trim()
      const directId = editShipmentIdProp?.trim()
      const sto = editStoNumber?.trim()
      if (directId) {
        await loadShipment(contractId || directId, directId, sto)
      } else if (contractId) {
        await loadShipment(contractId, null, sto)
      }
      onShipmentChanged?.()
    } catch (error: unknown) {
      const axiosErr = error as {
        response?: { data?: { error?: { message?: string; code?: string; dischargeCompleteAta?: string } } }
        message?: string
      }
      const apiError = axiosErr.response?.data?.error
      if (apiError?.code === OPERATION_ALREADY_COMPLETED) {
        // Not a failure: ask first, then repeat the add with the confirmation.
        setReopenConfirmAta(apiError.dischargeCompleteAta || '')
      } else {
        setNotification({
          type: 'error',
          message: apiError?.message || axiosErr.message || 'Failed to add PO to shipment',
        })
      }
    } finally {
      setAddingPo(false)
    }
  }, [
    editContractId,
    editShipmentIdProp,
    editStoNumber,
    loadShipment,
    onShipmentChanged,
    selectedAddPoOption,
    shipmentId,
  ])

  useEffect(() => {
    if (!open) {
      initSessionRef.current = null
      return
    }
    const sessionKey = `${editContractId ?? ''}:${editShipmentIdProp ?? ''}:${editStoNumber ?? ''}:${editContractNumbers ?? ''}`
    if (initSessionRef.current === sessionKey) return
    initSessionRef.current = sessionKey
    listJettyLabelRef.current = listJettyLabel
    resetState()
    const contractId = editContractId?.trim()
    const directId = editShipmentIdProp?.trim()
    const sto = editStoNumber?.trim()
    if (directId) {
      void loadShipment(contractId || directId, directId, sto)
    } else if (contractId) {
      void loadShipment(contractId, null, sto)
    }
  }, [open, editContractId, editShipmentIdProp, editStoNumber, editContractNumbers, listJettyLabel, loadShipment, resetState])

  const closePdfPreview = useCallback(() => {
    if (pdfPreviewUrlRef.current) {
      window.URL.revokeObjectURL(pdfPreviewUrlRef.current)
      pdfPreviewUrlRef.current = null
    }
    setPdfPreview(null)
  }, [])

  const handleDeleteDocument = useCallback(
    async (confirmJps = false) => {
      if (!deleteDocTarget) return
      const reason = deleteDocReason.trim()
      if (!reason) {
        setNotification({ type: 'error', message: 'Give a reason for deleting the document.' })
        return
      }
      setDeletingDoc(true)
      setNotification(null)
      try {
        const api = (await import('@/lib/api')).default
        await api.delete(`/documents/${encodeURIComponent(deleteDocTarget.id)}`, { data: { reason, confirmJps } })
        if (pdfPreview?.id === deleteDocTarget.id) closePdfPreview()
        setNotification({ type: 'success', message: `${deleteDocTarget.label} document deleted.` })
        setDeleteDocTarget(null)
        setDeleteDocReason('')
        setDeleteDocJpsWarning(false)
        refreshDocumentPresence()
        if (shipmentId) {
          void loadShipmentDocuments(shipmentId)
          void loadActivityLog(shipmentId)
        }
      } catch (error: unknown) {
        const axiosErr = error as { response?: { data?: { error?: { message?: string; code?: string } } }; message?: string }
        const apiError = axiosErr.response?.data?.error
        if (apiError?.code === 'SENT_TO_JPS') {
          // Not a failure: ask again, naming the consequence, and repeat the delete with the confirmation.
          setDeleteDocJpsWarning(true)
        } else {
          setNotification({ type: 'error', message: apiError?.message || axiosErr.message || 'Failed to delete the document' })
        }
      } finally {
        setDeletingDoc(false)
      }
    },
    [deleteDocTarget, deleteDocReason, pdfPreview, closePdfPreview, shipmentId, loadShipmentDocuments, loadActivityLog],
  )


  const uploadShipmentPdfs = async (
    kind: (typeof SHIPMENT_DOC_TYPES)[number]['type'],
    files: File[],
  ) => {
    if (!shipmentId || !canModifyCoreSections || uploadingDocType || isContractUploadedInCod(kind)) return
    const pdfs = files.filter(
      (file) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'),
    )
    if (pdfs.length === 0) {
      setNotification({ type: 'error', message: 'Only PDF files are allowed.' })
      return
    }
    setUploadingDocType(kind)
    setNotification(null)
    try {
      for (const file of pdfs) {
        const form = new FormData()
        form.append('file', file)
        form.append('document_type', kind)
        form.append('shipment_id', shipmentId)
        form.append('description', `${kind} document for shipment ${shipmentId}`)
        const res = await api.post('/documents/upload', form, {
          headers: { 'Content-Type': 'multipart/form-data' },
        })
        if (!res.data?.success) {
          throw new Error(res.data?.error?.message || 'Upload failed')
        }
      }
      await loadShipmentDocuments(shipmentId)
      refreshDocumentPresence()
      setNotification({
        type: 'success',
        message: pdfs.length === 1 ? 'Document uploaded.' : `${pdfs.length} documents uploaded.`,
      })
    } catch (err: unknown) {
      const axiosMsg = (err as { response?: { data?: { error?: { message?: string } } } }).response?.data
        ?.error?.message
      const msg = axiosMsg || (err instanceof Error ? err.message : 'Upload failed')
      setNotification({ type: 'error', message: msg })
      await loadShipmentDocuments(shipmentId)
    } finally {
      setUploadingDocType(null)
    }
  }

  const handleViewDocument = useCallback(async (docId: string, fileName: string) => {
    if (pdfPreview?.id === docId) {
      closePdfPreview()
      return
    }
    setViewingDocId(docId)
    try {
      const response = await api.get(`/documents/${docId}/download`, { responseType: 'blob' })
      const url = window.URL.createObjectURL(new Blob([response.data], { type: 'application/pdf' }))
      if (pdfPreviewUrlRef.current) window.URL.revokeObjectURL(pdfPreviewUrlRef.current)
      pdfPreviewUrlRef.current = url
      setPdfPreview({ id: docId, fileName, url })
    } catch {
      setNotification({ type: 'error', message: 'Failed to open document. Please try again.' })
    } finally {
      setViewingDocId(null)
    }
  }, [closePdfPreview, pdfPreview?.id])

  const resolveRowQty = (
    row: VesselPortsQuantityRow,
    field: 'quantity_delivered' | 'quantity_receive' | 'quantity_shipment_plan',
  ): number | null => {
    const edited = qtyEdits[row.rowKey]?.[field]
    if (edited !== undefined) return edited
    return row[field] ?? null
  }

  const handleSave = async () => {
    if (!shipmentId) return
    if (perms.loaded && !canEditShipment) {
      setNotification({ type: 'error', message: 'You need Edit permission on Shipments.' })
      return
    }

    const isLimitedViewSave = readOnly && enableAtaQualityEditInView

    if (isLimitedViewSave && !hasLimitedEdits) {
      setNotification({ type: 'error', message: 'No ATA, Quality, or SFAL/SFBD changes to save.' })
      return
    }

    let saveActiveEta: EditEtaFields | null = null
    if (!isLimitedViewSave) {
      const activeBlock = isMultiPortLoading
        ? etaBlocks.find((b) => b.portSequence === 1) ?? etaBlocks[0]
        : etaBlocks.find((b) => b.status === 'active')
      if (!activeBlock) {
        setNotification({ type: 'error', message: 'No active Estimation block to save.' })
        return
      }

      saveActiveEta = isMultiPortLoading
        ? {
            ...activeBlock.fields,
            ...dischargeEtaFields,
          }
        : activeBlock.fields
    }

    if (requiresEditRemark && !editRemark.trim()) {
      setNotification({
        type: 'error',
        message:
          'Remark is required when editing Estimation, quantities, ATA, or Quality.',
      })
      return
    }

    setSaving(true)
    setNotification(null)
    try {
      await saveEditShipmentChanges({
        shipmentId,
        vesselName,
        originalVesselName,
        vesselCode: vesselMeta.vessel_code,
        vesselOwner: vesselMeta.vessel_owner,
        vesselCapacity: vesselMeta.vessel_capacity,
        vesselHullType: vesselMeta.vessel_hull_type,
        charterType: vesselMeta.charter_type,
        masterVesselId: pendingMasterVessel?.id ?? null,
        sfalQty,
        sfbdQty,
        originalSfalQty,
        originalSfbdQty,
        fuelConsumption,
        freight,
        pumpRate,
        sailingSpeed,
        autoPersistShortageMt: isTcCharter ? tcR4ShortageMt : undefined,
        originalFuelConsumption,
        originalFreight,
        originalPumpRate,
        originalSailingSpeed,
        originalShortage,
        loadingPort,
        dischargePort,
        activeEta: saveActiveEta ?? emptyEtaFields(),
        isMultiPortLoading,
        loadingPortEtas: isMultiPortLoading
          ? etaBlocks.map((block) => ({
              portId: block.portId,
              portSequence: block.portSequence,
              portName: block.loadingPort,
              fields: {
                etaVesselArrivalAtLoadingPort: block.fields.etaVesselArrivalAtLoadingPort,
                etaVesselBerthedAtLoadingPort: block.fields.etaVesselBerthedAtLoadingPort,
                etaVesselStartLoading: block.fields.etaVesselStartLoading,
                etaVesselCompletedLoading: block.fields.etaVesselCompletedLoading,
                etaVesselSailedFromLoadingPort: block.fields.etaVesselSailedFromLoadingPort,
              },
            }))
          : undefined,
        dischargeEta: isMultiPortLoading ? dischargeEtaFields : undefined,
        qtyRows: qtyTableRows,
        qtyEdits,
        originalDeliveredKg,
        originalReceiveKg,
        loadingPorts,
        ataFields,
        originalAtaFields,
        loadingPortAtas: isMultiPortLoading
          ? loadingPortRows.map((portRow) => {
              const ataKey = loadingPortAtaStateKey(portRow)
              return {
                portId: portRow.id,
                portSequence: portRow.port_sequence ?? 1,
                fields:
                  loadingPortAtaByKey[ataKey] ??
                  loadingAtaFromPortRow(
                    portRow,
                    portRow.shipment_id && String(portRow.shipment_id) === shipmentId
                      ? shipmentInfo
                      : {},
                  ),
              }
            })
          : undefined,
        qualityByPortKey: currentQualityByPortKey,
        originalQualityByPortKey,
        ataQualityOnly: isLimitedViewSave,
      })

      if (requiresEditRemark) {
        await saveShipmentEditRemark(shipmentId, editRemark)
      }

      if (isLimitedViewSave) {
        const message =
          hasSfalSfbdEdits && !hasAtaEdits && !hasQualityEdits
            ? 'SFAL and SFBD updated successfully.'
            : hasSfalSfbdEdits
              ? 'Shipment updated successfully.'
              : 'ATA and Quality updated successfully.'
        setNotification({ type: 'success', message })
        setEditRemark('')
        const contractId = editContractId?.trim()
        const directId = editShipmentIdProp?.trim()
        const sto = editStoNumber?.trim()
        if (directId) {
          await loadShipment(contractId || directId, directId, sto)
        } else if (contractId) {
          await loadShipment(contractId, null, sto)
        }
        void loadActivityLog(shipmentId)
        void loadShipmentRemarks(shipmentId)
        onShipmentChanged?.(hasSfalSfbdEdits ? { sfalKg: sfalQty, sfbdKg: sfbdQty } : undefined)
        return
      }

      // KLIP Delivered/Receive already persisted per PO via /po-klip-qty in
      // saveEditShipmentChanges — do not re-PUT a summed qty onto the anchor row
      // (that overwrote sibling per-PO values and made edits look unsaved).
      await onSubmit({
        kind: 'update',
        shipmentId,
        vessel_name: vesselName.trim() !== originalVesselName.trim() ? vesselName.trim() : undefined,
        ...(vesselName.trim() !== originalVesselName.trim()
          ? {
              vessel_code: vesselMeta.vessel_code || undefined,
              vessel_owner: vesselMeta.vessel_owner || undefined,
              vessel_capacity: vesselMeta.vessel_capacity || undefined,
              vessel_hull_type: vesselMeta.vessel_hull_type || undefined,
              charter_type: vesselMeta.charter_type || undefined,
              master_vessel_id: pendingMasterVessel?.id ?? undefined,
            }
          : {}),
        sfal_qty: sfalQty,
        sfbd_qty: sfbdQty,
        fuel_consumption: fuelConsumption,
        freight,
        pump_rate: pumpRate,
        sailing_speed: sailingSpeed,
        ...(isTcCharter ? { shortage: tcR4ShortageMt } : {}),
        eta_arrival: toApiDateOnly(saveActiveEta!.etaVesselArrivalAtLoadingPort),
        eta_berthed: toApiDateOnly(saveActiveEta!.etaVesselBerthedAtLoadingPort),
        eta_loading_start: toApiDateOnly(saveActiveEta!.etaVesselStartLoading),
        eta_loading_complete: toApiDateOnly(saveActiveEta!.etaVesselCompletedLoading),
        eta_sailed: toApiDateOnly(saveActiveEta!.etaVesselSailedFromLoadingPort),
        eta_discharge_arrival: toApiDateOnly(saveActiveEta!.etaVesselArriveAtDischargePort),
        eta_discharge_berthed: toApiDateOnly(saveActiveEta!.etaVesselBerthedAtDischargePort),
        eta_discharge_start: toApiDateOnly(saveActiveEta!.etaVesselStartDischarging),
        eta_discharge_complete: toApiDateOnly(saveActiveEta!.etaVesselCompleteDischarge),
      })

      setNotification({ type: 'success', message: 'Shipment updated successfully.' })
      invalidateMissingEtaAlertCache()
      onShipmentChanged?.(hasSfalSfbdEdits ? { sfalKg: sfalQty, sfbdKg: sfbdQty } : undefined)
      onClose()
    } catch (error: unknown) {
      setNotification({ type: 'error', message: shipmentSaveErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  const handleAddEta = () => {
    if (isMultiPortLoading) return
    setEtaBlocks((prev) => {
      const active = prev.find((b) => b.status === 'active')
      if (!active || active.isDraft) return prev
      const historical = { ...active, status: 'historical' as const, isEditing: false, isDraft: false }
      const newActive: EtaBlock = {
        id: `eta-${Date.now()}`,
        portId: active.portId,
        portSequence: active.portSequence,
        status: 'active',
        loadingPort: active.loadingPort,
        contractLabels: [...active.contractLabels],
        fields: emptyEtaFields(),
        isEditing: true,
        isDraft: true,
      }
      return [...prev.filter((b) => b.id !== active.id), historical, newActive]
    })
  }

  const handleCancelAddEta = () => {
    setEtaBlocks((prev) => {
      const draft = prev.find((b) => b.status === 'active' && b.isDraft)
      if (!draft) return prev
      const withoutDraft = prev.filter((b) => b.id !== draft.id)
      const promotedHistorical = [...withoutDraft]
        .reverse()
        .find((b) => b.status === 'historical')
      if (!promotedHistorical) return withoutDraft
      const restored: EtaBlock = {
        ...promotedHistorical,
        status: 'active',
        isEditing: false,
        isDraft: false,
      }
      return [
        ...withoutDraft.filter((b) => b.id !== promotedHistorical.id),
        restored,
      ]
    })
  }

  const handleCancelEtaEdit = () => {
    if (isMultiPortLoading) {
      if (etaBaseline) {
        setDischargeEtaFields({ ...etaBaseline.dischargeEta })
        setEtaBlocks((prev) =>
          prev.map((block) => {
            const baselinePort = etaBaseline.loadingPorts.find(
              (p) => p.portSequence === block.portSequence,
            )
            if (!baselinePort || block.status !== 'active') {
              return { ...block, isEditing: false }
            }
            return {
              ...block,
              isEditing: false,
              fields: {
                ...block.fields,
                ...baselinePort.fields,
              },
            }
          }),
        )
      }
      return
    }

    const draft = etaBlocks.find((b) => b.status === 'active' && b.isDraft)
    if (draft) {
      handleCancelAddEta()
      return
    }

    if (!etaBaseline?.singlePortActiveEta) {
      setEtaBlocks((prev) =>
        prev.map((b) => (b.status === 'active' ? { ...b, isEditing: false } : b)),
      )
      return
    }

    setEtaBlocks((prev) =>
      prev.map((b) =>
        b.status === 'active'
          ? { ...b, isEditing: false, fields: { ...etaBaseline.singlePortActiveEta! } }
          : b,
      ),
    )
  }

  const qualityFieldsForPortKey = (portKey: string): ShipmentQualityFields =>
    currentQualityByPortKey[portKey] ??
    originalQualityByPortKey[portKey] ??
    emptyShipmentQualityFields()

  const resolveAtaSapReference = (
    key: ShipmentAtaApiField,
    portRow?: LoadingPortRef,
  ): string => {
    const isDischargeRow = Boolean(portRow?.is_discharge_port)
    return resolveAtaSapReferenceValue(key, {
      loadingPortRow: isDischargeRow ? undefined : (portRow as Record<string, unknown> | undefined),
      // Discharge SAP chips must never read loading-port sap_ata_* (single-port layout bug).
      dischargePortRow: isDischargeRow
        ? (portRow as Record<string, unknown> | undefined)
        : (dischargePortRow as Record<string, unknown> | undefined),
      shipmentSapRef: ataSapReference,
    })
  }

  const updateQualityField = (
    portKey: string,
    fieldKey: keyof ShipmentQualityFields,
    nextValue: number | null,
  ) => {
    setQualityEditsByPortKey((prev) => {
      const baseline = originalQualityByPortKey[portKey] ?? emptyShipmentQualityFields()
      const current = prev[portKey] ?? baseline
      return {
        ...prev,
        [portKey]: { ...current, [fieldKey]: nextValue },
      }
    })
  }

  const updateActiveEtaField = (key: keyof EditEtaFields, value: string) => {
    setEtaBlocks((prev) =>
      prev.map((b) =>
        b.status === 'active' ? { ...b, fields: { ...b.fields, [key]: value } } : b,
      ),
    )
  }

  const updateMultiPortEtaField = (blockId: string, key: keyof EditEtaFields, value: string) => {
    setEtaBlocks((prev) =>
      prev.map((b) => (b.id === blockId ? { ...b, fields: { ...b.fields, [key]: value } } : b)),
    )
  }

  const updateDischargeEtaField = (key: keyof DischargeEtaFields, value: string) => {
    setDischargeEtaFields((prev) => ({ ...prev, [key]: value }))
  }

  const openContractDetailFromPoRow = async (row: ShipmentDetailRow) => {
    const po = String(row.po_number || '').trim()
    const contractNumber = String(row.contract_number || '').trim()
    if (!po && !contractNumber) return
    setContractDetailLoading(true)
    try {
      const contract = await fetchContractForDetailModalByPo(po || contractNumber, contractNumber)
      if (contract) {
        setContractDetailTarget(contract)
      } else {
        setNotification({
          type: 'error',
          message: 'Contract details not found for this PO.',
        })
      }
    } finally {
      setContractDetailLoading(false)
    }
  }

  if (!open) return null

  const activeEtaBlock = etaBlocks.find((b) => b.status === 'active')
  const historicalEtaBlocks = etaBlocks.filter((b) => b.status === 'historical')

  const step1Done = Boolean(vesselName.trim())
  const step2Done = detailRows.length > 0 || Boolean(stoNumber.trim())
  const step3Done = Boolean(
    activeEtaBlock &&
      Object.values(activeEtaBlock.fields).some((v) => String(v ?? '').trim() !== ''),
  )
  const step4Done = Object.values(ataFields).some((v) => String(v ?? '').trim() !== '')
  const step5Done = loadingPortRows.length > 0

  return (
    <>
    <div
      className={
        stacked
          ? 'fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4'
          : VESSEL_MODAL_OVERLAY_CLASS
      }
    >
      <div className={VESSEL_MODAL_PANEL_CLASS}>
        <div className={VESSEL_MODAL_HEADER_CLASS}>
          <div className="flex items-center justify-between px-6 py-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-600 text-white">
                <Ship className="h-4 w-4" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-semibold text-gray-900">
                    {readOnly ? 'View Shipment' : 'Edit Shipment'}
                  </h3>
                  {readOnly && (
                    <Badge className={shipmentStatusBadgeClass(displayedShipmentStatus ?? shipmentStatus)}>
                      {formatShipmentStatusLabel(displayedShipmentStatus ?? shipmentStatus)}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-gray-500">
                  {readOnly
                    ? stoNumber
                      ? `STO ${stoNumber} — read-only shipment execution details`
                      : 'Read-only view of shipment execution details'
                    : stoNumber
                      ? `STO ${stoNumber} — edit Estimation schedule and manual ATA (SAP reference preserved)`
                      : 'Update vessel, quantities, Estimation schedule, and manual ATA'}
                </p>
                {provenanceNote ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span
                      className="rounded bg-amber-50 px-2 py-0.5 text-[0.6875rem] font-medium text-amber-800"
                      title="Dihitung dari perbandingan nilai KLIP terhadap referensi SAP pada setiap port"
                    >
                      {provenanceNote}
                    </span>
                    <button
                      type="button"
                      className="text-[0.6875rem] font-medium text-blue-700 underline-offset-2 hover:underline"
                      onClick={() => {
                        const next = !(showAtaDifferencesOnly && showQualityDifferencesOnly)
                        setShowAtaDifferencesOnly(next)
                        setShowQualityDifferencesOnly(next)
                      }}
                    >
                      {showAtaDifferencesOnly && showQualityDifferencesOnly
                        ? 'Tampilkan semua field'
                        : 'Tampilkan hanya yang berbeda'}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
            <Button variant="ghost" size="icon" className="text-gray-400 hover:text-gray-600" onClick={onClose}>
              <X className="h-5 w-5" />
            </Button>
          </div>
          <div className={VESSEL_MODAL_STEP_STRIP_CLASS}>
            {[
              { num: 1, label: 'Vessel', done: step1Done },
              { num: 2, label: 'Shipment Detail', done: step2Done },
              { num: 3, label: 'Estimation', done: step3Done },
              { num: 4, label: 'ATA', done: step4Done },
              { num: 5, label: 'Quality', done: step5Done },
            ].map((step, i, arr) => (
              <div key={step.num} className="flex items-center">
                <div className="flex items-center gap-1.5">
                  <div
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-[0.6875rem] font-bold transition-colors ${
                      step.done ? 'bg-green-500 text-white' : 'bg-gray-200 text-gray-500'
                    }`}
                  >
                    {step.done ? <Check className="h-3.5 w-3.5" /> : step.num}
                  </div>
                  <span className={`text-xs font-medium ${step.done ? 'text-green-700' : 'text-gray-500'}`}>
                    {step.label}
                  </span>
                </div>
                {i < arr.length - 1 && (
                  <ChevronRight className="mx-3 h-3.5 w-3.5 shrink-0 text-gray-300" />
                )}
              </div>
            ))}
          </div>
        </div>

        <div className={VESSEL_MODAL_BODY_CLASS}>
          {loading && (
            <div className="mb-4 flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading shipment details…
            </div>
          )}

          {notification && (
            <div
              className={`mb-4 flex items-start gap-3 rounded-lg border px-4 py-3 text-sm ${
                notification.type === 'success'
                  ? 'border-green-200 bg-green-50 text-green-800'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              {notification.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              )}
              <p>{notification.message}</p>
            </div>
          )}

          <div className="space-y-5">
            {/* Section 1: Vessel Detail */}
            <div className={VESSEL_MODAL_SECTION_CLASS}>
              <div className={vesselModalSectionHeaderClass('cyan')}>
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cyan-100">
                  <Anchor className="h-3.5 w-3.5 text-cyan-600" />
                </div>
                <h4 className="text-sm font-semibold text-gray-800">1. Vessel Detail</h4>
                {step1Done && <CheckCircle2 className="ml-auto h-4 w-4 text-green-500" />}
              </div>
              <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 lg:grid-cols-3">
                <div
                  className={cn(
                    'md:col-span-2 lg:col-span-3',
                    vesselMismatch && 'border-l-2 border-amber-400 pl-2',
                  )}
                >
                  <div className="mb-1 flex items-center gap-2">
                    <label className="block text-xs font-medium text-gray-600">Vessel Name</label>
                    <KlipSapCompareLegend className="ml-auto" />
                  </div>
                  <KlipSapValueWithBadge provenance={vesselProvenance}>
                    {canModifyCoreSections ? (
                      <MasterVesselCombobox
                        value={vesselName}
                        onSelect={applyMasterVessel}
                        placeholder="Search and select from Master Vessel"
                      />
                    ) : (
                      <ModalReadonlyTextInput value={formatInfoDisplayValue(vesselName)} />
                    )}
                  </KlipSapValueWithBadge>
                  {showVesselSapFooter ? (
                    <KlipSapReferenceFooter sapValue={sapVesselName} format="text" />
                  ) : null}
                </div>
                <KlipSapCompareField
                  label="Vessel Code"
                  klipValue={
                    formatVesselCodeDisplay(vesselMeta.vessel_code) === '-'
                      ? ''
                      : formatVesselCodeDisplay(vesselMeta.vessel_code)
                  }
                  sapValue={
                    formatVesselCodeDisplay(sapVesselCode) === '-'
                      ? ''
                      : formatVesselCodeDisplay(sapVesselCode)
                  }
                  format="text"
                  showKlipBadge={hasKlipSapMismatch(
                    formatVesselCodeDisplay(vesselMeta.vessel_code) === '-'
                      ? ''
                      : formatVesselCodeDisplay(vesselMeta.vessel_code),
                    formatVesselCodeDisplay(sapVesselCode) === '-'
                      ? ''
                      : formatVesselCodeDisplay(sapVesselCode),
                    'text',
                  )}
                  showOverrideBadge={hasKlipSapMismatch(
                    formatVesselCodeDisplay(vesselMeta.vessel_code) === '-'
                      ? ''
                      : formatVesselCodeDisplay(vesselMeta.vessel_code),
                    formatVesselCodeDisplay(sapVesselCode) === '-'
                      ? ''
                      : formatVesselCodeDisplay(sapVesselCode),
                    'text',
                  )}
                />
                {[
                  ['Vessel Owner', vesselMeta.vessel_owner],
                  ['Vessel Capacity (MT)', vesselMeta.vessel_capacity],
                  ['Vessel Draft', vesselMeta.vessel_draft],
                  ['Vessel Type', vesselMeta.vessel_hull_type],
                  ['Charter Type', vesselMeta.charter_type],
                  ['Plant / Site', plantSiteName],
                ].map(([label, value]) => (
                  <ReadOnlyInfoField key={String(label)} label={String(label)} value={value} />
                ))}
                <KlipSapCompareField
                  label="Discharge Port"
                  klipValue={resolveKlipPortNameFromRow(
                    dischargePortRow ?? {
                      is_discharge_port: true,
                      port_name: vesselMeta.port_of_discharge,
                    },
                    shipmentInfo,
                  )}
                  sapValue={resolveSapPortNameFromRow(
                    dischargePortRow ?? { is_discharge_port: true },
                    shipmentInfo,
                  )}
                  format="text"
                  textDisplay={drawDischargePort}
                  editing={canEditDischargePort}
                  editControl={
                    // A Master Port picked from the list, never free text: a plant name typed here is not a port (STO 1006021152 held "TSB TRADING PLANT 1").
                    <MasterLoadingPortCombobox
                      strict
                      value={drawDischargePort(dischargePort)}
                      onChange={setDischargePort}
                      placeholder="Search Master Port..."
                      className="h-9 text-sm"
                    />
                  }
                />
              </div>

              {isTcCharter && (
                <div className="border-t border-gray-100 p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <Gauge className="h-4 w-4 text-cyan-600" />
                    <h5 className="text-sm font-semibold text-gray-800">
                      {TC_VESSEL_PERF_LABELS.sectionTitle}
                    </h5>
                  </div>
                  {canModifyCoreSections ? (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-gray-600">
                          {TC_VESSEL_PERF_LABELS.fuelConsumptionKl}
                        </label>
                        <MetricDecimalInput value={fuelConsumption} onChange={setFuelConsumption} />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-gray-600">
                          {TC_VESSEL_PERF_LABELS.freightActualIdrKg}
                        </label>
                        <MetricDecimalInput value={freight} onChange={setFreight} />
                      </div>
                      <ReadOnlyInfoField
                        label={TC_VESSEL_PERF_LABELS.freightBudgetIdrKg}
                        value={formatMetricReadOnly(tcFreightBudgetIdrKg)}
                      />
                      <div>
                        <label className="mb-1 block text-xs font-medium text-gray-600">
                          {TC_VESSEL_PERF_LABELS.pumpRateMtH}
                        </label>
                        <MetricDecimalInput value={pumpRate} onChange={setPumpRate} />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-gray-600">
                          {TC_VESSEL_PERF_LABELS.sailingSpeed}
                        </label>
                        <MetricDecimalInput value={sailingSpeed} onChange={setSailingSpeed} />
                      </div>
                      <ReadOnlyInfoField
                        label={TC_VESSEL_PERF_LABELS.shortageMt}
                        value={formatMetricReadOnly(tcR4ShortageMt)}
                        helpText={TC_VESSEL_PERF_TOOLTIPS.shortageMt}
                      />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      <ReadOnlyInfoField
                        label={TC_VESSEL_PERF_LABELS.fuelConsumptionKl}
                        value={formatMetricReadOnly(fuelConsumption)}
                      />
                      <ReadOnlyInfoField
                        label={TC_VESSEL_PERF_LABELS.freightActualIdrKg}
                        value={formatMetricReadOnly(freight)}
                      />
                      <ReadOnlyInfoField
                        label={TC_VESSEL_PERF_LABELS.freightBudgetIdrKg}
                        value={formatMetricReadOnly(tcFreightBudgetIdrKg)}
                      />
                      <ReadOnlyInfoField
                        label={TC_VESSEL_PERF_LABELS.pumpRateMtH}
                        value={formatMetricReadOnly(pumpRate)}
                      />
                      <ReadOnlyInfoField label={TC_VESSEL_PERF_LABELS.sailingSpeed} value={formatMetricReadOnly(sailingSpeed)} />
                      <ReadOnlyInfoField
                        label={TC_VESSEL_PERF_LABELS.shortageMt}
                        value={formatMetricReadOnly(tcR4ShortageMt)}
                        helpText={TC_VESSEL_PERF_TOOLTIPS.shortageMt}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Section 2: Shipment Detail */}
            <div className={VESSEL_MODAL_SECTION_CLASS}>
              <div className={vesselModalSectionHeaderClass('blue')}>
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-100">
                  <FileText className="h-3.5 w-3.5 text-blue-600" />
                </div>
                <h4 className="text-sm font-semibold text-gray-800">2. Shipment Detail</h4>
                {step2Done && <CheckCircle2 className="ml-auto h-4 w-4 text-green-500" />}
              </div>
              <div className="space-y-4 p-4">
                {/*
                  Status row. Both badges sit above the fields because they answer the first two
                  questions a user opens this modal with: where is the shipment, and has a berth
                  been arranged. Jetty Status reads "Not Sent" for anything KLIP has not tried to
                  send (e.g. not discharging at BONTANG), which is the correct answer rather than a
                  gap. "Send Failed" and "On Hold" mean KLIP DID try; the banner below says why.
                */}
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-gray-600">Shipment Status</span>
                    <Badge className={shipmentStatusBadgeClass(displayedShipmentStatus ?? shipmentStatus)}>
                      {formatShipmentStatusLabel(displayedShipmentStatus ?? shipmentStatus)}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-gray-600">Jetty Status</span>
                    <JettyStatusBadge row={jettyStatus} />
                    {showSubmitToJetty && jettyCanRefresh(jettyStatus) && (
                      <button
                        type="button"
                        onClick={() => void refreshJettyFromJps()}
                        disabled={jettyRefreshing}
                        className="rounded p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50"
                        title="Ask JPS for the current status now"
                        aria-label="Refresh Jetty Status from JPS"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${jettyRefreshing ? 'animate-spin' : ''}`} />
                      </button>
                    )}
                    {jettyStatus?.jetty_name && (
                      <span className="text-xs text-gray-500">{jettyStatus.jetty_name}</span>
                    )}
                  </div>
                  {jettyStatus?.jetty_status && (
                    <span
                      className="text-xs text-gray-500 tabular-nums"
                      title={jettySyncDatesTooltip(jettyStatus)}
                    >
                      Synced {formatJettySyncDates(jettyStatus)}
                    </span>
                  )}
                </div>
                {jettyRefreshNote && (
                  <div role="status" className="rounded border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
                    {jettyRefreshNote}
                  </div>
                )}
                {jettyStatus?.jetty_rejection_reason && (
                  <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    Jetty request rejected: {jettyStatus.jetty_rejection_reason}
                  </div>
                )}
                {!jettyStatus?.jetty_status && jettySendStateTooltip(jettyStatus) && (
                  <div
                    role="status"
                    className={`whitespace-pre-line rounded border px-3 py-2 text-xs ${
                      jettyStatusLabel(jettyStatus) === JETTY_SEND_FAILED
                        ? 'border-orange-200 bg-orange-50 text-orange-800'
                        : 'border-violet-200 bg-violet-50 text-violet-800'
                    }`}
                  >
                    {jettySendStateTooltip(jettyStatus)}
                  </div>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <ReadOnlyInfoField
                    label="STO Number"
                    value={formatSapDisplayValue(stoNumber)}
                  />
                  <ReadOnlyInfoField
                    label="Operation ID"
                    value={formatSapDisplayValue(operationId)}
                  />
                </div>

                {canModifyCoreSections && (
                  <p className="text-[0.6875rem] text-gray-500">{DECIMAL_DOT_HINT}</p>
                )}

                {editContext?.has_sap_sto && !readOnly && (
                  <p className="text-xs italic text-gray-500">
                    SAP STO shipment — PO can still be added when OS Qty (Actual) &gt; 0.
                  </p>
                )}

                {canAddPoOnEdit && shipmentId && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-semibold text-gray-700">Add PO to shipment</label>
                      <span className="text-[0.625rem] text-gray-500">OS Qty (Actual) &gt; 0</span>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <div className="min-w-0 flex-1">
                        <label className="mb-1 block text-xs font-medium text-gray-600">
                          PO Number
                        </label>
                        <ShipmentPoSearchCombobox
                          shipmentId={shipmentId}
                          selected={selectedAddPoOption}
                          onSelect={setSelectedAddPoOption}
                          disabled={addingPo}
                          className="h-9 text-sm"
                        />
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        className="h-9 shrink-0 bg-blue-600 px-4 text-white hover:bg-blue-700"
                        disabled={!selectedAddPoOption || addingPo}
                        onClick={() => void handleAddPo(false)}
                      >
                        {addingPo ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <>
                            <Plus className="mr-1 h-3.5 w-3.5" />
                            Add PO
                          </>
                        )}
                      </Button>
                    </div>
                    {reopenConfirmAta !== null && selectedAddPoOption ? (
                      <div
                        role="alertdialog"
                        aria-label="Reopen the operation"
                        className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
                      >
                        <p>
                          This operation already finished discharging{reopenConfirmAta ? ` on ${reopenConfirmAta}` : ''}. Adding this PO reopens it: the
                          discharge-complete ATA is cleared for every PO of the operation, and the operation is no longer Completed until it is entered again.
                        </p>
                        <div className="flex gap-2">
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 bg-amber-600 px-3 text-white hover:bg-amber-700"
                            disabled={addingPo}
                            onClick={() => void handleAddPo(true)}
                          >
                            Reopen and add PO
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 px-3"
                            disabled={addingPo}
                            onClick={() => setReopenConfirmAta(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : null}
                    <p className="text-xs italic text-gray-500">
                      Search by PO, contract, supplier, or product (min. 2 characters). Delivered Qty (Klip) and Received Qty (Klip) can be edited directly on the row.
                    </p>
                  </div>
                )}

                {revertPoTarget ? (
                  <div
                    role="alertdialog"
                    aria-label="Revert PO"
                    className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
                  >
                    <p>
                      Return PO {revertPoTarget.label} to Unplanned? The shipment and its other POs stay as they are. This PO's own shipment row and Shipment Plan
                      Qty are removed (not cancelled), and the PO can be planned again from Unplanned. It is only possible while the operation has no SAP STO, has
                      not finished discharging and has not been sent to JPS.
                    </p>
                    {revertPoError ? (
                      <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-2 py-1.5 font-medium text-red-800">
                        {revertPoError}
                      </p>
                    ) : null}
                    <div className="flex gap-2">
                      {revertPoError ? null : (
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 bg-amber-600 px-3 text-white hover:bg-amber-700"
                          disabled={revertingPo}
                          onClick={() => void handleRevertPo()}
                        >
                          {revertingPo ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Undo2 className="mr-1 h-3.5 w-3.5" />}
                          Revert PO
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 px-3"
                        disabled={revertingPo}
                        onClick={() => {
                          setRevertPoTarget(null)
                          setRevertPoError(null)
                        }}
                      >
                        {revertPoError ? 'Close' : 'Cancel'}
                      </Button>
                    </div>
                  </div>
                ) : null}

                <div className="overflow-x-auto rounded-lg border border-gray-200">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className={VESSEL_MODAL_COMPACT_TH}>PO</TableHead>
                        <TableHead className={VESSEL_MODAL_COMPACT_TH}>Supplier</TableHead>
                        <TableHead className={VESSEL_MODAL_COMPACT_TH}>Product</TableHead>
                        <TableHead className={`${VESSEL_MODAL_COMPACT_TH} text-right`}>
                          <span title="Metric tons (1 MT = 1,000 kg)">Contract Qty</span>
                        </TableHead>
                        <TableHead className={`${VESSEL_MODAL_COMPACT_TH} text-right`}>
                          <span title="SAP STO-scoped delivered quantity">Delivered Qty (SAP)</span>
                        </TableHead>
                        <TableHead className={`${VESSEL_MODAL_COMPACT_TH} text-right`}>
                          <span title="SAP STO-scoped receive quantity">Receive Qty (SAP)</span>
                        </TableHead>
                        <TableHead className={`${VESSEL_MODAL_COMPACT_TH} text-right`}>
                          <span title="Contract Qty minus the Delivery / Receive of the PO (by Incoterm). When the PO has several STOs, the total of all of them - the same OS Qty as the Shipments View Table.">
                            OS Qty
                          </span>
                        </TableHead>
                        <TableHead className={`${VESSEL_MODAL_COMPACT_TH} text-right`}>
                          <span title="Planned quantity of this PO on the shipment. Editable; a plan is not a delivery, so it does not reduce OS Qty.">
                            Shipment Plan Qty
                          </span>
                        </TableHead>
                        <TableHead className={`${VESSEL_MODAL_COMPACT_TH} text-right`}>
                          Delivered Qty (Klip)
                        </TableHead>
                        <TableHead className={`${VESSEL_MODAL_COMPACT_TH} text-right`}>
                          Received Qty (Klip)
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {detailRows.map((row) => {
                        const qtyRow = qtyTableRows.find((r) => r.rowKey === row.rowKey)!
                        const deliveredKlipKg = resolveRowQty(qtyRow, 'quantity_delivered')
                        const receiveKlipKg = resolveRowQty(qtyRow, 'quantity_receive')
                        const qtyLocked = !row.klip_qty_editable
                        return (
                          <TableRow key={row.rowKey} className={qtyLocked ? 'bg-gray-50/70' : undefined}>
                            <TableCell className={VESSEL_MODAL_COMPACT_TD}>
                              {String(row.po_number || row.contract_number || '').trim() ? (
                                <button
                                  type="button"
                                  className="text-left font-medium text-blue-600 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                                  title="View contract details"
                                  disabled={contractDetailLoading}
                                  onClick={() => void openContractDetailFromPoRow(row)}
                                >
                                  {formatSapDisplayValue(row.po_number || row.contract_number)}
                                </button>
                              ) : (
                                '—'
                              )}
                              {canModifyCoreSections && detailRows.length > 1 && row.contract_row_id && !qtyLocked ? (
                                // The title sits on a wrapper: a disabled button does not always show its own tooltip.
                                <span
                                  className="mt-0.5 inline-block"
                                  title={row.revert_block ? `Cannot revert: ${row.revert_block}` : 'Take this PO out of the operation and return it to Unplanned'}
                                >
                                  <button
                                    type="button"
                                    className="flex items-center gap-1 text-[0.625rem] font-normal text-gray-500 hover:text-amber-700 hover:underline disabled:cursor-not-allowed disabled:text-gray-300 disabled:no-underline"
                                    disabled={revertingPo || Boolean(row.revert_block)}
                                    onClick={() => {
                                      setRevertPoError(null)
                                      setRevertPoTarget({
                                        contractRowId: String(row.contract_row_id),
                                        label: String(row.po_number || row.contract_number || '').trim(),
                                      })
                                    }}
                                  >
                                    <Undo2 className="h-3 w-3" />
                                    Revert PO
                                  </button>
                                </span>
                              ) : null}
                              {qtyLocked ? (
                                <span
                                  className="block text-[0.625rem] font-normal text-amber-700"
                                  title="This PO has no active shipment on this STO / operation (its shipment was cancelled, or it is only linked in SAP), so a quantity cannot be saved for it here."
                                >
                                  No active shipment
                                </span>
                              ) : null}
                            </TableCell>
                            <TableCell className={VESSEL_MODAL_COMPACT_TD}>
                              <span className="line-clamp-2 text-gray-600">{row.supplier || '—'}</span>
                            </TableCell>
                            <TableCell className={VESSEL_MODAL_COMPACT_TD}>
                              <span className="line-clamp-2 text-gray-600">{row.product || '—'}</span>
                            </TableCell>
                            <TableCell className={VESSEL_MODAL_COMPACT_TD}>
                              <MtQtyReadOnly valueKg={row.contract_qty} />
                            </TableCell>
                            <TableCell className={VESSEL_MODAL_COMPACT_TD}>
                              <MtQtyReadOnly valueKg={row.quantity_delivered_sap} />
                            </TableCell>
                            <TableCell className={VESSEL_MODAL_COMPACT_TD}>
                              <MtQtyReadOnly valueKg={row.quantity_receive_sap} />
                            </TableCell>
                            <TableCell className={VESSEL_MODAL_COMPACT_TD}>
                              <div className="flex items-center justify-end gap-1">
                                {isMultiStoPo(row.po_sto_count) ? (
                                  <PoStoOutstandingHelp
                                    stoCount={row.po_sto_count}
                                    incoterm={row.incoterm}
                                    contractRowId={row.contract_row_id}
                                    currentSto={stoNumber}
                                  />
                                ) : null}
                                <MtQtyReadOnly valueKg={row.outstanding_qty_actual} />
                              </div>
                            </TableCell>
                            <TableCell className={VESSEL_MODAL_COMPACT_TD}>
                              {readOnly ? (
                                <MtQtyReadOnly valueKg={resolveRowQty(qtyRow, 'quantity_shipment_plan')} />
                              ) : (
                                <MtQtyInput
                                  valueKg={resolveRowQty(qtyRow, 'quantity_shipment_plan')}
                                  disabled={!canModifyCoreSections || qtyLocked}
                                  onChange={(kg) =>
                                    setQtyEdits((p) => ({
                                      ...p,
                                      [row.rowKey]: { ...p[row.rowKey], quantity_shipment_plan: kg },
                                    }))
                                  }
                                />
                              )}
                            </TableCell>
                            <TableCell className={VESSEL_MODAL_COMPACT_TD}>
                              {readOnly ? (
                                <MtQtyReadOnly valueKg={deliveredKlipKg} />
                              ) : (
                                <MtQtyInput
                                  valueKg={deliveredKlipKg}
                                  disabled={!canModifyCoreSections || qtyLocked}
                                  onChange={(kg) =>
                                    setQtyEdits((p) => ({
                                      ...p,
                                      [row.rowKey]: { ...p[row.rowKey], quantity_delivered: kg },
                                    }))
                                  }
                                />
                              )}
                            </TableCell>
                            <TableCell className={VESSEL_MODAL_COMPACT_TD}>
                              {readOnly ? (
                                <MtQtyReadOnly valueKg={receiveKlipKg} />
                              ) : (
                                <MtQtyInput
                                  valueKg={receiveKlipKg}
                                  disabled={!canModifyCoreSections || qtyLocked}
                                  onChange={(kg) =>
                                    setQtyEdits((p) => ({
                                      ...p,
                                      [row.rowKey]: { ...p[row.rowKey], quantity_receive: kg },
                                    }))
                                  }
                                />
                              )}
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                    <TableFooter>
                      <TableRow className={VESSEL_MODAL_TABLE_FOOTER_CLASS}>
                        <TableCell colSpan={3} className={VESSEL_MODAL_COMPACT_TD}>
                          Grand Total
                        </TableCell>
                        <TableCell className={`${VESSEL_MODAL_COMPACT_TD} text-right`}>
                          <MtQtyReadOnly valueKg={poTableQtyTotals.contractQty} />
                        </TableCell>
                        <TableCell className={`${VESSEL_MODAL_COMPACT_TD} text-right`}>
                          <MtQtyReadOnly valueKg={poTableQtyTotals.sapDelivered} />
                        </TableCell>
                        <TableCell className={`${VESSEL_MODAL_COMPACT_TD} text-right`}>
                          <MtQtyReadOnly valueKg={poTableQtyTotals.sapReceive} />
                        </TableCell>
                        <TableCell className={`${VESSEL_MODAL_COMPACT_TD} text-right`}>
                          <MtQtyReadOnly valueKg={poTableQtyTotals.osQty} />
                        </TableCell>
                        <TableCell className={`${VESSEL_MODAL_COMPACT_TD} text-right`}>
                          <MtQtyReadOnly valueKg={poTableQtyTotals.shipmentPlan} />
                        </TableCell>
                        <TableCell className={`${VESSEL_MODAL_COMPACT_TD} text-right`}>
                          <MtQtyReadOnly valueKg={qtyTotals.quantity_delivered} />
                        </TableCell>
                        <TableCell className={`${VESSEL_MODAL_COMPACT_TD} text-right`}>
                          <MtQtyReadOnly valueKg={qtyTotals.quantity_receive} />
                        </TableCell>
                      </TableRow>
                      {viewTableTotalDiffers ? (
                        <TableRow className={VESSEL_MODAL_TABLE_FOOTER_CLASS} data-testid="view-table-total-row">
                          <TableCell colSpan={8} className={`${VESSEL_MODAL_COMPACT_TD} text-right font-normal text-muted-foreground`}>
                            Total on Shipments View Table
                          </TableCell>
                          <TableCell className={`${VESSEL_MODAL_COMPACT_TD} text-right`}>
                            <MtQtyReadOnly valueKg={grandTotalKg.delivered} />
                            {grandTotalSource.delivered ? (
                              <div className="text-[0.625rem] font-normal text-muted-foreground">
                                {grandTotalSource.delivered === 'SAP' ? 'from SAP' : 'from Klip'}
                              </div>
                            ) : null}
                          </TableCell>
                          <TableCell className={`${VESSEL_MODAL_COMPACT_TD} text-right`}>
                            <MtQtyReadOnly valueKg={grandTotalKg.receive} />
                            {grandTotalSource.receive ? (
                              <div className="text-[0.625rem] font-normal text-muted-foreground">
                                {grandTotalSource.receive === 'SAP' ? 'from SAP' : 'from Klip'}
                              </div>
                            ) : null}
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </TableFooter>
                  </Table>
                </div>
                <p className="mt-1.5 text-[0.6875rem] text-muted-foreground">
                  Grand Total under the Klip columns adds up the Klip quantities. When the STO total shown on Shipments View Table differs, it appears on the line below with its source:
                  the Klip quantity, or SAP when no Klip quantity is entered or the shipment is COMPLETED
                  (Klip only when the PO is also in another shipment: SAP books the PO, not each shipment).
                  One PO with several STOs: each shipment row is that STO only.
                </p>
                {detailRows.some((row) => isMultiStoPo(row.po_sto_count)) ? (
                  <p className="mt-1 text-[0.6875rem] text-muted-foreground">
                    OS Qty of a PO with several STOs is the PO&apos;s: Contract Qty less the total Delivery / Receive of all its STOs, the same as the Shipments View Table.
                    Hover the (i) beside it to see each STO&apos;s Delivery | Receive.
                  </p>
                ) : null}

                {vesselCapacityMt != null && vesselCapacityMt > 0 && (
                  <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                    <div className="mb-1 flex justify-between text-xs text-gray-600">
                      <span>Total Delivered Qty (Klip) vs vessel capacity</span>
                      <span className="tabular-nums">
                        {formatNumber(totalDeliveredKlipKg / 1000)} / {formatNumber(vesselCapacityMt)} MT
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-gray-200">
                      <div
                        className="h-full rounded-full bg-blue-600"
                        style={{ width: `${Math.min(100, capacityPct)}%` }}
                      />
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <SapFigureField
                    label="SFAL Qty (MT)"
                    klipKg={sfalQty}
                    sapKg={sapSfalQty}
                    klipEdited={isKlipEditedField(shipmentKlipEdited, 'sfal_qty')}
                    editing={canEditAtaQuality}
                    onChangeKg={setSfalQty}
                  />
                  <SapFigureField
                    label="SFBD Qty (MT)"
                    klipKg={sfbdQty}
                    sapKg={sapSfbdQty}
                    klipEdited={isKlipEditedField(shipmentKlipEdited, 'sfbd_qty')}
                    editing={canEditAtaQuality}
                    onChangeKg={setSfbdQty}
                  />
                </div>
              </div>
            </div>

            {/* Section 3: ETA + Loading Port */}
            <div className={VESSEL_MODAL_SECTION_CLASS}>
              <div className={vesselModalSectionHeaderClass('violet', 'justify-between gap-2')}>
                <div className="flex items-center gap-2">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-100">
                    <Clock className="h-3.5 w-3.5 text-violet-600" />
                  </div>
                  <h4 className="text-sm font-semibold text-gray-800">3. Estimation + Loading Port</h4>
                  {step3Done && <CheckCircle2 className="h-4 w-4 text-green-500" />}
                </div>
                {canModifyCoreSections && !isMultiPortLoading && activeEtaBlock && (
                  <SectionActionGroup>
                    {activeEtaBlock.isDraft ? (
                      <SectionCancelButton onClick={handleCancelEtaEdit} />
                    ) : (
                      <SectionAddButton onClick={handleAddEta} />
                    )}
                  </SectionActionGroup>
                )}
              </div>
              <div className="space-y-4 p-4">
                {isMultiPortLoading ? (
                  <>
                    {etaBlocks.map((block, portIndex) => (
                      <div key={block.id} className="rounded-lg border border-blue-100 bg-white p-3">
                        <div className="mb-3 flex flex-wrap items-center gap-2">
                          <Badge className="bg-blue-600 text-white text-[0.625rem]">
                            Loading Port {portIndex + 1}
                          </Badge>
                          <span className="text-xs text-gray-600">
                            {/* Multi-contract STO groups can have several ports sharing the same
                                port_sequence (each contract's shipment numbers its own ports from 1),
                                so match the exact row by portId — not by sequence, which would
                                collide and always resolve to the first port. */}
                            <ModalPortKlipSapLabel
                              portRow={
                                loadingPortRows.find((p) => p.id === block.portId) ??
                                loadingPortRows.find((p) => (p.port_sequence ?? 1) === block.portSequence)
                              }
                              shipmentInfo={shipmentInfo}
                              sequence={block.portSequence}
                            />
                          </span>
                        </div>
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                          {LOADING_ETA_FIELD_ROWS.map(({ key, label }) => (
                            <div key={`${block.id}-${key}`}>
                              <label className="mb-1 block text-[0.625rem] font-medium text-gray-600">
                                {label}
                              </label>
                              {canModifyCoreSections ? (
                                <DateInputDdMmYyyy
                                  valueIso={block.fields[key]}
                                  onChangeIso={(iso) => updateMultiPortEtaField(block.id, key, iso)}
                                  className="h-8 text-xs"
                                />
                              ) : (
                                <ModalReadonlyDateInput valueIso={block.fields[key]} compact />
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}

                    <div className="rounded-lg border border-indigo-100 bg-indigo-50/40 p-3">
                      <div className="mb-3 flex items-center gap-2">
                        <Badge variant="outline" className="border-indigo-300 text-[0.625rem] text-indigo-700">
                          Shared discharge Estimation
                        </Badge>
                        <span className="text-xs text-gray-600">
                          One vessel timeline — unloading is the same for all loading ports
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                        {DISCHARGE_ETA_FIELD_ROWS.map(({ key, label }) => jpsEstimateIso(jettyStatus?.jps_est, key) ? (
                          <JpsEstimateField
                            key={key}
                            label={label}
                            jpsIso={jpsEstimateIso(jettyStatus?.jps_est, key)}
                            klipIso={dischargeEtaFields[key]}
                          />
                        ) : (
                          <div key={key}>
                            <label className="mb-1 block text-[0.625rem] font-medium text-gray-600">
                              {label}
                            </label>
                            {canModifyCoreSections ? (
                              <DateInputDdMmYyyy
                                valueIso={dischargeEtaFields[key]}
                                onChangeIso={(iso) => updateDischargeEtaField(key, iso)}
                                className="h-8 text-xs"
                              />
                            ) : (
                              <ModalReadonlyDateInput valueIso={dischargeEtaFields[key]} compact />
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                {activeEtaBlock && (
                  <div className="rounded-lg border border-blue-100 bg-white p-3">
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                      <Badge
                        className={
                          activeEtaBlock.isDraft
                            ? 'bg-amber-600 text-white text-[0.625rem]'
                            : 'bg-blue-600 text-white text-[0.625rem]'
                        }
                      >
                        {activeEtaBlock.isDraft ? 'New Estimation' : 'Active Estimation'}
                      </Badge>
                    </div>
                    <div className="mb-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                      <KlipSapCompareField
                        label="Loading Port"
                        klipValue={resolveKlipPortNameFromRow(
                          loadingPortRows[0],
                          shipmentInfo,
                          loadingPortRows[0]?.port_sequence ?? 1,
                        )}
                        sapValue={resolveSapPortNameFromRow(
                          loadingPortRows[0],
                          shipmentInfo,
                          loadingPortRows[0]?.port_sequence ?? 1,
                        )}
                        format="text"
                        klipEdited={isKlipEditedField(loadingPortRows[0]?.klip_edited_fields, 'port_name')}
                        editing={canModifyCoreSections}
                        editControl={
                          <Input
                            value={activeEtaBlock.loadingPort}
                            onChange={(e) =>
                              setEtaBlocks((prev) =>
                                prev.map((b) =>
                                  b.status === 'active' ? { ...b, loadingPort: e.target.value } : b,
                                ),
                              )
                            }
                            className="h-9 text-sm"
                          />
                        }
                      />
                      <div>
                        <label className="mb-1 block text-xs font-medium text-gray-600">Apply to PO</label>
                        <ModalReadonlyTextInput
                          value={formatInfoDisplayValue(activeEtaBlock.contractLabels.join(', '))}
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                      {ETA_FIELD_ROWS.map(({ key, label }) => jpsEstimateIso(jettyStatus?.jps_est, key) ? (
                        <JpsEstimateField
                          key={key}
                          label={label}
                          jpsIso={jpsEstimateIso(jettyStatus?.jps_est, key)}
                          klipIso={activeEtaBlock.fields[key]}
                        />
                      ) : (
                        <div key={key}>
                          <label className="mb-1 block text-[0.625rem] font-medium text-gray-600">{label}</label>
                          {canModifyCoreSections ? (
                            <DateInputDdMmYyyy
                              valueIso={activeEtaBlock.fields[key]}
                              onChangeIso={(iso) => updateActiveEtaField(key, iso)}
                              className="h-8 text-xs"
                            />
                          ) : (
                            <ModalReadonlyDateInput valueIso={activeEtaBlock.fields[key]} compact />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {historicalEtaBlocks.map((block) => (
                  <div key={block.id} className="rounded-lg border border-gray-200 bg-gray-50 p-3 opacity-80">
                    <div className="mb-2 flex items-center gap-2">
                      <Badge variant="outline" className="text-[0.625rem]">
                        Previous Estimation (historical)
                      </Badge>
                      <span className="text-xs text-gray-500">
                        <ModalPortKlipSapLabel
                          portRow={
                            loadingPortRows.find((p) => p.id === block.portId) ??
                            loadingPortRows.find((p) => (p.port_sequence ?? 1) === block.portSequence)
                          }
                          shipmentInfo={shipmentInfo}
                          sequence={block.portSequence}
                        />
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
                      {ETA_FIELD_ROWS.map(({ key, label }) => (
                        <div key={key}>
                          <div className="mb-1 text-[0.625rem] text-gray-500">{label}</div>
                          <ModalReadonlyDateInput valueIso={block.fields[key]} compact />
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                  </>
                )}
              </div>
            </div>

            {/* Section 4: ATA */}
            <div className={VESSEL_MODAL_SECTION_CLASS}>
              <div className={vesselModalSectionHeaderClass('emerald', 'justify-between gap-2')}>
                <div className="flex items-center gap-2">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-100">
                    <MapPin className="h-3.5 w-3.5 text-emerald-600" />
                  </div>
                  <h4 className="text-sm font-semibold text-gray-800">4. ATA Vessel Information</h4>
                  {step4Done && <CheckCircle2 className="h-4 w-4 text-green-500" />}
                </div>
                <KlipSapCompareLegend className="ml-auto" showJps={jpsCoversShipment} />
              </div>
              <div className="space-y-4 p-4">
                {isMultiPortLoading ? (
                  <>
                    {loadingPortRows.map((portRow, portIndex) => {
                      const ataKey = loadingPortAtaStateKey(portRow)
                      const portAta =
                        loadingPortAtaByKey[ataKey] ??
                        loadingAtaFromPortRow(
                          portRow,
                          portRow.shipment_id && String(portRow.shipment_id) === shipmentId
                            ? shipmentInfo
                            : {},
                        )
                      return (
                        <div
                          key={portRow.id || `ata-port-${portRow.port_sequence ?? 1}`}
                          className="rounded-lg border border-emerald-100 bg-white p-3"
                        >
                          <div className="mb-3 flex flex-wrap items-center gap-2">
                            <Badge className="bg-emerald-600 text-white text-[0.625rem]">
                              Loading Port {portIndex + 1}
                            </Badge>
                            <span className="text-xs text-gray-600">
                              <ModalPortKlipSapLabel
                                portRow={portRow}
                                shipmentInfo={shipmentInfo}
                                sequence={portRow.port_sequence ?? 1}
                              />
                            </span>
                          </div>
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                            {LOADING_ATA_FIELD_ROWS.map(({ key, label }) => {
                              const klipVal = portAta[key as keyof LoadingAtaFields]
                              const sapVal = resolveAtaSapReference(key, portRow)
                              return (
                                <KlipSapCompareField
                                  key={`${portRow.id ?? portRow.port_sequence}-${key}`}
                                  label={label}
                                  klipValue={klipVal}
                                  sapValue={sapVal}
                                  klipEdited={isKlipEditedField(
                                    portRow.klip_edited_fields,
                                    ataPortColumnForField(key),
                                  )}
                                  klipEditedBy={describeKlipFieldEdit(
                                    klipFieldHistory,
                                    ataPortColumnForField(key),
                                  )}
                                  format="date"
                                  jpsValue={jettyStatus?.jps_ata?.[key]}
                                  compact
                                  showOverrideBadge={Boolean(klipVal && klipVal !== (sapVal || ''))}
                                  hidden={
                                    showAtaDifferencesOnly &&
                                    !hasKlipSapMismatch(klipVal, sapVal, 'date')
                                  }
                                  editing={canEditAtaQuality}
                                  editControl={
                                    <DateInputDdMmYyyy
                                      valueIso={klipVal}
                                      onChangeIso={(iso) =>
                                        setLoadingPortAtaByKey((prev) => ({
                                          ...prev,
                                          [ataKey]: {
                                            ...portAta,
                                            [key]: iso,
                                          },
                                        }))
                                      }
                                      className="h-8 text-xs"
                                    />
                                  }
                                />
                              )
                            })}
                          </div>
                        </div>
                      )
                    })}
                    <div className="rounded-lg border border-emerald-100 bg-white p-3">
                      <div className="mb-3 flex flex-wrap items-center gap-2">
                        <p className="text-[0.625rem] font-medium text-gray-600">Discharge Port</p>
                        <ModalPortKlipSapLabel
                          portRow={dischargePortRow ?? { is_discharge_port: true }}
                          shipmentInfo={shipmentInfo}
                          textDisplay={drawDischargePort}
                        />
                      </div>
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                        {DISCHARGE_ATA_FIELD_ROWS.map(({ key, label }) => {
                          const sapRef = resolveAtaSapReference(key, dischargePortRow)
                          const klipVal = ataFields[key]
                          const hasOverride = Boolean(klipVal && klipVal !== (sapRef || ''))
                          // While the shipment is open JPS is read first (JPS -> KLIP -> SAP), so a KLIP edit of a
                          // milestone JPS already reported would be saved but never shown. Lock it instead of letting
                          // the save look ignored; it opens again when JPS has no value or the shipment is Completed.
                          const jpsHeld =
                            Boolean(jettyStatus?.jps_ata?.[key]) &&
                            normalizeShipmentStatusKey(shipmentStatus) !== 'COMPLETED'
                          return (
                            <KlipSapCompareField
                              key={key}
                              label={label}
                              klipValue={klipVal}
                              sapValue={sapRef}
                              klipEdited={isKlipEditedField(
                                dischargePortRow?.klip_edited_fields,
                                ataPortColumnForField(key),
                              )}
                              klipEditedBy={describeKlipFieldEdit(
                                klipFieldHistory,
                                ataPortColumnForField(key),
                              )}
                              format="date"
                              jpsValue={jettyStatus?.jps_ata?.[key]}
                              compact
                              showOverrideBadge={hasOverride}
                              hidden={
                                showAtaDifferencesOnly &&
                                !hasKlipSapMismatch(klipVal, sapRef, 'date')
                              }
                              editing={canEditAtaQuality && !jpsHeld}
                              editControl={
                                <DateInputDdMmYyyy
                                  valueIso={klipVal}
                                  onChangeIso={(iso) =>
                                    setAtaFields((prev) => ({ ...prev, [key]: iso }))
                                  }
                                  className="h-8 text-xs"
                                />
                              }
                            />
                          )
                        })}
                      </div>
                      {canEditAtaQuality &&
                      DISCHARGE_ATA_FIELD_ROWS.some(
                        ({ key }) =>
                          Boolean(jettyStatus?.jps_ata?.[key]) &&
                          normalizeShipmentStatusKey(shipmentStatus) !== 'COMPLETED',
                      ) ? (
                        <p className="mt-2 text-[0.625rem] text-gray-500">
                          Tanggal yang sudah dikirim JPS tidak bisa diubah di sini selama shipment belum Completed
                          (prioritas pembacaan: JPS, lalu KLIP, lalu SAP).
                        </p>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {ATA_FIELD_ROWS.map(({ key, label }) => {
                      const loadingPortRow = loadingPortRows[0]
                      // Discharge keys use dischargePortRow inside resolveAtaSapReference.
                      const sapRef = resolveAtaSapReference(key, loadingPortRow)
                      const klipVal = ataFields[key]
                      const hasOverride = Boolean(klipVal && klipVal !== (sapRef || ''))
                      return (
                        <KlipSapCompareField
                          key={key}
                          label={label}
                          klipValue={klipVal}
                          sapValue={sapRef}
                          format="date"
                          jpsValue={jettyStatus?.jps_ata?.[key]}
                          compact
                          showOverrideBadge={hasOverride}
                          hidden={
                            showAtaDifferencesOnly &&
                            !hasKlipSapMismatch(klipVal, sapRef, 'date')
                          }
                          editing={canEditAtaQuality}
                          editControl={
                            <DateInputDdMmYyyy
                              valueIso={ataFields[key]}
                              onChangeIso={(iso) =>
                                setAtaFields((prev) => ({ ...prev, [key]: iso }))
                              }
                              className="h-8 text-xs"
                            />
                          }
                        />
                      )
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Section 5: Quality */}
            <div className={VESSEL_MODAL_SECTION_CLASS}>
              <div className={vesselModalSectionHeaderClass('violet', 'justify-between gap-2')}>
                <div className="flex items-center gap-2">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-100">
                    <FlaskConical className="h-3.5 w-3.5 text-violet-600" />
                  </div>
                  <h4 className="text-sm font-semibold text-gray-800">5. Quality Vessel Information</h4>
                  {step5Done && <CheckCircle2 className="h-4 w-4 text-green-500" />}
                </div>
                <KlipSapCompareLegend className="ml-auto" />
              </div>
              <div className="space-y-4 p-4">
                {loadingPortRows.map((portRow, portIndex) => {
                  const qualityPortKey = loadingPortAtaStateKey(portRow)
                  const portQuality = qualityFieldsForPortKey(qualityPortKey)
                  const sapQuality = qualitySapReferenceFromPort(
                    portRow as Record<string, unknown>,
                  )
                  return (
                  <div
                    key={portRow.id || `quality-loading-${portRow.port_sequence ?? 1}`}
                    className="rounded-lg border border-violet-100 bg-white p-3"
                  >
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                      {isMultiPortLoading ? (
                        <Badge className="bg-violet-600 text-white text-[0.625rem]">
                          Loading Port {portIndex + 1}
                        </Badge>
                      ) : null}
                      <span className="text-[0.625rem] font-medium text-gray-600">Quality at Loading</span>
                      {isMultiPortLoading ? (
                        <span className="text-xs text-gray-600">
                          <ModalPortKlipSapLabel
                            portRow={portRow}
                            shipmentInfo={shipmentInfo}
                            sequence={portRow.port_sequence ?? 1}
                          />
                        </span>
                      ) : null}
                    </div>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                      {QUALITY_METRICS.map(({ portKey, label }) => {
                        const fieldKey = portKey as keyof ShipmentQualityFields
                        const klipVal = portQuality[fieldKey]
                        const sapVal = sapQuality[fieldKey]
                        return (
                          <KlipSapCompareField
                            key={`${portRow.id ?? portRow.port_sequence}-${portKey}`}
                            label={label}
                            klipValue={klipVal}
                            sapValue={sapVal}
                            klipEdited={isKlipEditedField(portRow.klip_edited_fields, portKey)}
                            klipEditedBy={describeKlipFieldEdit(klipFieldHistory, portKey)}
                            format="number"
                            compact
                            zeroIsEmpty
                            hidden={
                              showQualityDifferencesOnly &&
                              !hasKlipSapMismatch(klipVal, sapVal, 'number')
                            }
                            editing={canEditAtaQuality}
                            editControl={
                              <DecimalDotInput
                                value={klipVal ?? null}
                                onValueChange={(n) => updateQualityField(qualityPortKey, fieldKey, n)}
                                title={DECIMAL_DOT_HINT}
                                className="h-8 text-xs"
                              />
                            }
                          />
                        )
                      })}
                    </div>
                  </div>
                )})}
                <div className="rounded-lg border border-violet-100 bg-white p-3">
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <p className="text-[0.625rem] font-medium text-gray-600">Quality at Discharge</p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {QUALITY_METRICS.map(({ portKey, label }) => {
                      const fieldKey = portKey as keyof ShipmentQualityFields
                      const dischargeQuality = qualityFieldsForPortKey(DISCHARGE_QUALITY_PORT_KEY)
                      const sapQuality = qualitySapReferenceFromPort(
                        dischargePortRow as Record<string, unknown> | undefined,
                      )
                      const klipVal = dischargeQuality[fieldKey]
                      const sapVal = sapQuality[fieldKey]
                      return (
                        <KlipSapCompareField
                          key={`discharge-${portKey}`}
                          label={label}
                          klipValue={klipVal}
                          sapValue={sapVal}
                          klipEdited={isKlipEditedField(
                            dischargePortRow?.klip_edited_fields,
                            portKey,
                          )}
                          klipEditedBy={describeKlipFieldEdit(klipFieldHistory, portKey)}
                          format="number"
                          compact
                          zeroIsEmpty
                          hidden={
                            showQualityDifferencesOnly &&
                            !hasKlipSapMismatch(klipVal, sapVal, 'number')
                          }
                          editing={canEditAtaQuality}
                          editControl={
                            <DecimalDotInput
                              value={klipVal ?? null}
                              onValueChange={(n) => updateQualityField(DISCHARGE_QUALITY_PORT_KEY, fieldKey, n)}
                              title={DECIMAL_DOT_HINT}
                              className="h-8 text-xs"
                            />
                          }
                        />
                      )
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Section 6: Documents */}
            <div className={VESSEL_MODAL_SECTION_CLASS}>
              <div className={vesselModalSectionHeaderClass('violet', 'justify-between gap-2')}>
                <div className="flex items-center gap-2">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-100">
                    <FileText className="h-3.5 w-3.5 text-violet-600" />
                  </div>
                  <h4 className="text-sm font-semibold text-gray-800">6. Documents</h4>
                </div>
                <p className="ml-auto text-[0.6875rem] text-gray-500" data-testid="documents-summary">{documentsSummary}</p>
              </div>
              <div className="p-4">
                <div className="space-y-3">
                  {deleteDocTarget ? (
                    <div
                      role="alertdialog"
                      aria-label="Delete document"
                      className="flex flex-col gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900"
                    >
                      <p>
                        Delete {deleteDocTarget.label} document <span className="font-medium">{deleteDocTarget.fileName}</span>? It disappears from this shipment but the
                        file is kept, and the deletion is recorded in Activity History.
                      </p>
                      {deleteDocJpsWarning ? (
                        <p className="font-medium">
                          This shipment was already sent to JPS and its instruction links to this file. After the delete that link no longer opens. Delete anyway?
                        </p>
                      ) : null}
                      <div>
                        <label htmlFor="delete-document-reason" className="mb-1 block text-xs font-semibold">
                          Reason <span className="text-red-600">*</span>
                        </label>
                        <textarea
                          id="delete-document-reason"
                          rows={2}
                          maxLength={500}
                          value={deleteDocReason}
                          onChange={(e) => setDeleteDocReason(e.target.value)}
                          disabled={deletingDoc}
                          placeholder="Why is this file deleted?"
                          className="w-full rounded-md border border-red-200 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-red-400 focus:outline-none"
                        />
                      </div>
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 bg-red-600 px-3 text-white hover:bg-red-700"
                          disabled={deletingDoc || !deleteDocReason.trim()}
                          onClick={() => void handleDeleteDocument(deleteDocJpsWarning)}
                        >
                          {deletingDoc ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Trash2 className="mr-1 h-3.5 w-3.5" />}
                          {deleteDocJpsWarning ? 'Delete anyway' : 'Delete document'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 px-3"
                          disabled={deletingDoc}
                          onClick={() => {
                            setDeleteDocTarget(null)
                            setDeleteDocReason('')
                            setDeleteDocJpsWarning(false)
                          }}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : null}
                  {docsLoading ? (
                    <div className="flex items-center gap-2 text-sm text-gray-500">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading documents…
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      {SHIPMENT_DOC_TYPES.map(({ type, label }) => {
                        const busy = uploadingDocType === type
                        const inputId = `edit-shipment-doc-${type.toLowerCase()}`
                        const docs = shipmentDocuments.filter(
                          (doc) => String(doc.document_type ?? '').toUpperCase() === type,
                        )
                        const dropping = dragOverDocType === type
                        // The Contract is uploaded in Commercial Documents only: no Upload button and no drop zone here (a Contract already in KLIP stays listed and can still be deleted).
                        const uploadAllowed = canModifyCoreSections && !isContractUploadedInCod(type)
                        return (
                          <div
                            key={type}
                            className={`rounded-lg border bg-gray-50/60 p-3 ${
                              dropping ? 'border-blue-400 bg-blue-50' : 'border-gray-200'
                            }`}
                            onDragOver={(event) => {
                              event.preventDefault()
                              if (!uploadAllowed) return
                              setDragOverDocType(type)
                            }}
                            onDragLeave={(event) => {
                              const next = event.relatedTarget as Node | null
                              if (next && event.currentTarget.contains(next)) return
                              setDragOverDocType((current) => (current === type ? null : current))
                            }}
                            onDrop={(event) => {
                              event.preventDefault()
                              setDragOverDocType(null)
                              if (!uploadAllowed) return
                              void uploadShipmentPdfs(type, Array.from(event.dataTransfer.files ?? []))
                            }}
                          >
                            <p className="text-xs font-medium text-gray-800">{label}</p>
                            <p className="mt-0.5 text-[0.6875rem] text-gray-500">
                              {isContractUploadedInCod(type)
                                ? 'PDF. Uploaded in Commercial Documents.'
                                : canModifyCoreSections
                                  ? 'PDF. Drop one or more files here, or use Upload.'
                                  : 'PDF.'}
                            </p>
                            {uploadAllowed ? (
                              <>
                                <input
                                  id={inputId}
                                  type="file"
                                  accept=".pdf,application/pdf"
                                  multiple
                                  className="hidden"
                                  onChange={(event) => {
                                    const picked = Array.from(event.target.files ?? [])
                                    event.target.value = ''
                                    void uploadShipmentPdfs(type, picked)
                                  }}
                                  disabled={busy}
                                />
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="mt-2 h-8 text-xs"
                                  disabled={busy}
                                  onClick={() => document.getElementById(inputId)?.click()}
                                >
                                  {busy ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <>
                                      <Upload className="mr-1 h-3.5 w-3.5" /> Upload
                                    </>
                                  )}
                                </Button>
                              </>
                            ) : null}
                            {docs.length === 0 ? (
                              <p className="mt-2 text-[0.6875rem] text-gray-400">No file yet.</p>
                            ) : (
                              <ul className="mt-2 space-y-1.5">
                                {docs.map((doc) => (
                                  <li
                                    key={doc.id}
                                    className="rounded-md border border-gray-100 bg-white px-2 py-1.5"
                                  >
                                    <p className="truncate text-xs font-medium text-gray-800" title={doc.file_name}>
                                      {doc.file_name}
                                    </p>
                                    {doc.created_at ? (
                                      <p className="text-[0.625rem] tabular-nums text-gray-500">
                                        {formatDateTimeDMY(doc.created_at)}
                                      </p>
                                    ) : null}
                                    <div className="mt-1 flex gap-1">
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-7 px-2 text-[0.6875rem]"
                                        disabled={viewingDocId === doc.id}
                                        onClick={() => void handleViewDocument(doc.id, doc.file_name)}
                                      >
                                        {viewingDocId === doc.id ? (
                                          <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : (
                                          <Eye className="mr-1 h-3 w-3" />
                                        )}
                                        {pdfPreview?.id === doc.id ? 'Hide' : 'View'}
                                      </Button>
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-7 px-2 text-[0.6875rem]"
                                        onClick={() => void handleDownloadDocument(doc.id, doc.file_name)}
                                      >
                                        <Download className="mr-1 h-3 w-3" />
                                        Download
                                      </Button>
                                      {canModifyCoreSections ? (
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="sm"
                                          className="h-7 px-2 text-[0.6875rem] text-red-700 hover:bg-red-50 hover:text-red-800"
                                          title="Delete this file (it is kept, and the deletion is recorded)"
                                          disabled={deletingDoc}
                                          onClick={() => {
                                            setDeleteDocJpsWarning(false)
                                            setDeleteDocReason('')
                                            setDeleteDocTarget({ id: doc.id, fileName: doc.file_name, label })
                                          }}
                                        >
                                          <Trash2 className="mr-1 h-3 w-3" />
                                          Delete
                                        </Button>
                                      ) : null}
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            )}
                            {type === 'CONTRACT'
                              ? codContractGroups.map((group) => (
                                  <CodFilesBlock
                                    key={`${group.poNumber}-${group.type}`}
                                    group={group}
                                    onPreview={setCodPreview}
                                    // Sure to be the file that goes out only when this is the one PO and the shipment has no Contract of its own; with several POs each PO's own file decides.
                                    inUse={detailRows.length <= 1 && docs.length === 0}
                                    note="Sent to JPS and attached to the Jetty email when the PO has no Contract uploaded in KLIP."
                                    onError={(message) => setNotification({ type: 'error', message })}
                                  />
                                ))
                              : null}
                          </div>
                        )
                      })}
                    </div>
                  )}
                  <DocumentPreviewDialog doc={codPreview} onClose={() => setCodPreview(null)} />
                  {pdfPreview ? (
                    <div className="overflow-hidden rounded-lg border border-gray-200 bg-white">
                      <div className="flex items-center justify-between gap-2 border-b border-gray-100 px-3 py-1.5">
                        <p className="truncate text-xs font-medium text-gray-700">{pdfPreview.fileName}</p>
                        <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={closePdfPreview}>
                          Close
                        </Button>
                      </div>
                      <iframe title={pdfPreview.fileName} src={pdfPreview.url} className="h-80 w-full" />
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            {/* Section 7: Remarks */}
            <div className={VESSEL_MODAL_SECTION_CLASS}>
              <div className={vesselModalSectionHeaderClass('orange')}>
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-orange-100">
                  <MessageSquare className="h-3.5 w-3.5 text-orange-700" />
                </div>
                <h4 className="text-sm font-semibold text-gray-800">7. Remarks</h4>
              </div>
              <div className="p-4">
                {shipmentRemarksLoading ? (
                  <div className="flex items-center gap-2 text-sm text-gray-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading remarks…
                  </div>
                ) : shipmentRemarks.length === 0 ? (
                  <p className="text-sm text-gray-500">
                    {readOnly
                      ? 'No remarks recorded for this shipment yet.'
                      : 'No remarks yet. A remark is required when you change Estimation, quantities, ATA, or Quality.'}
                  </p>
                ) : (
                  <ul className="space-y-3">
                    {shipmentRemarks.map((remark) => (
                      <li
                        key={remark.id}
                        className="rounded-md border border-amber-100 bg-amber-50/40 px-3 py-2.5"
                      >
                        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-gray-800">
                              {formatShipmentRemarkAuthor(remark)}
                            </span>
                            {formatShipmentRemarkCategory(remark.category) ? (
                              <span className="rounded-full bg-red-100 px-2 py-0.5 text-[0.625rem] font-semibold uppercase tracking-wide text-red-800">
                                {formatShipmentRemarkCategory(remark.category)}
                              </span>
                            ) : null}
                          </div>
                          <span className="text-xs text-gray-500 tabular-nums">
                            {remark.created_at ? formatDateTimeDMY(remark.created_at) : '—'}
                          </span>
                        </div>
                        <p className="mt-2 whitespace-pre-wrap break-words text-sm text-gray-800">
                          {remark.text}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* Section 8: Activity History */}
            <div className={VESSEL_MODAL_SECTION_CLASS}>
              <div className={vesselModalSectionHeaderClass('slate')}>
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100">
                  <History className="h-3.5 w-3.5 text-slate-600" />
                </div>
                <h4 className="text-sm font-semibold text-gray-800">8. Activity History</h4>
              </div>
              <div className="p-4">
                {activityLoading ? (
                  <div className="flex items-center gap-2 text-sm text-gray-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading activity…
                  </div>
                ) : activityLog.length === 0 ? (
                  <p className="text-sm text-gray-500">No edit history recorded for this shipment yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {activityLog.map((log) => (
                      <li
                        key={log.id}
                        className="flex flex-col gap-0.5 rounded-md border border-gray-100 bg-gray-50 px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
                      >
                        <span className="font-medium text-gray-800">{formatActivityLabel(log)}</span>
                        <span className="text-xs text-gray-500 tabular-nums">
                          {formatDateTimeDMY(log.timestamp)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className={VESSEL_MODAL_FOOTER_BAR_CLASS}>
          {showRemarkField ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
              <label htmlFor="edit-shipment-remark" className="mb-1 block text-xs font-semibold text-amber-900">
                Remark <span className="text-red-600">*</span>
              </label>
              <textarea
                id="edit-shipment-remark"
                rows={2}
                value={editRemark}
                onChange={(e) => setEditRemark(e.target.value)}
                placeholder="Explain why Estimation, quantities, ATA, or Quality were changed…"
                className="w-full rounded-md border border-amber-200 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-amber-400 focus:outline-none focus:ring-1 focus:ring-amber-300"
              />
              <p className="mt-1 text-[0.6875rem] text-amber-800">
                Required when changing Estimation, Quantity Delivered (Klip), Received Qty (Klip), ATA, or Quality.
              </p>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {readOnly ? 'Close' : 'Cancel'}
          </Button>
          {showSaveButton ? (
            <Button
              className="h-9 bg-blue-600 text-white hover:bg-blue-700"
              onClick={() => void handleSave()}
              disabled={
                saving ||
                loading ||
                !shipmentId ||
                editRemarkMissing ||
                (readOnly && !hasLimitedEdits)
              }
              title={
                editRemarkMissing
                  ? 'Enter a remark before saving changes'
                  : undefined
              }
            >
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Saving…
                </>
              ) : (
                <><Save className="mr-2 h-4 w-4" aria-hidden />Save Changes</>
              )}
            </Button>
          ) : null}
          {showSubmitToJetty ? (
            <Button
              className="h-9 bg-green-600 text-white hover:bg-green-700"
              onClick={() => setJettyDialogOpen(true)}
              disabled={saving || loading || !shipmentId || requiresEditRemark || jettySubmitMode(jettyStatus) === 'locked'}
              title={
                requiresEditRemark
                  ? 'Save your changes first: the check reads the saved data'
                  : jettySubmitMode(jettyStatus) === 'locked'
                    ? `JPS already holds this instruction (${jettyStatusText(jettyStatus)}). It cannot be sent again; only a rejected or deleted instruction can be resubmitted.`
                    : jettySubmitMode(jettyStatus) === 'resubmit'
                      ? 'JPS closed the last instruction (rejected or deleted): check what JPS needs and send a new one'
                      : 'Check what JPS needs for this STO and send it to the Jetty Planning System'
              }
            >
              <Anchor className="mr-2 h-4 w-4" aria-hidden />
              {jettySubmitMode(jettyStatus) === 'resubmit' ? 'Resubmit to Jetty' : 'Submit to Jetty'}
            </Button>
          ) : null}
          {jettyDialogOpen && shipmentId ? (
            <SubmitToJettyDialog
              shipmentId={shipmentId}
              shownJettyStatus={jettyStatus?.jetty_status}
              onClose={() => setJettyDialogOpen(false)}
              onSent={jettyChanged}
            />
          ) : null}
          </div>
        </div>
      </div>
    </div>

    <ContractDetailModal
      contract={contractDetailTarget}
      onClose={() => setContractDetailTarget(null)}
      stacked
    />
    </>
  )
}
