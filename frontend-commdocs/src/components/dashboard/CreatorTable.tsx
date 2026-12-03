"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { CompletenessRows } from "@/components/dashboard/CompletenessRows";
import { ErrorNote, Spinner } from "@/components/ui";
import { longDate, pct, plural, poUploaded } from "@/lib/format";
import type { CreatorCompleteness } from "@/lib/types";

type Order = "complete" | "gaps";
/** The list can also be read for one document only: every user against Contract, or against Invoice + FP (any of DP, Payoff, Full Receive). */
type DocMode = "contract" | "invoice";
const DOC_MODE: Record<DocMode, { label: string; key: string; title: string }> =
  {
    contract: { label: "By Contract", key: "contract", title: "Contract" },
    invoice: {
      label: "By Invoice (FP)",
      key: "invoice_fp_any",
      title: "Invoice + FP",
    },
  };
type Run = {
  outcome: string;
  trigger: string;
  at: string;
  fileName: string | null;
  detail: string | null;
};
export type CreatorPayload = {
  creators: CreatorCompleteness[];
  loaded: { pos: number; creators: number; loadedAt: string | null };
  /** The scheduled load from the SAP share: whether it is on, the last run that loaded a file, and the last run of any kind. */
  auto?: { enabled: boolean; lastLoaded: Run | null; lastRun: Run | null };
};

/**
 * The "By user" view of the Dashboard's Completeness: the same bars as By plant, one per person, with the number of POs that person created in SAP
 * (GET /api/commercial-documents/completeness-by-creator). The creator is the "Created by" of the SAP ME2N report, loaded every morning from the SAP
 * share by the schedule; the ME2N Report menu (administrators) is the backup, so this view has no buttons.
 * SAP gives an employee number (NIK); its name comes from the SAP user master (the SAP Users menu, table sap_users) and is what shows here, in
 * capitals, with no NIK. The NIK shows only for someone the master does not know. POs the report does not know have no creator, so they are not
 * listed (the API still returns them as an empty createdBy, so the totals there add up).
 */
export function CreatorTable({
  payload,
  loading,
  error,
  isAdmin,
}: {
  /** Loaded by the Dashboard in the background as soon as the plants are in, so opening this view shows it at once. */
  payload: CreatorPayload | null;
  loading: boolean;
  error: string;
  isAdmin: boolean;
}) {
  // Only users the report names: the row of POs without a creator is left out.
  const data = useMemo(
    () =>
      payload
        ? {
            ...payload,
            creators: (payload.creators || []).filter((c) => c.createdBy),
          }
        : null,
    [payload],
  );
  const [order, setOrder] = useState<Order>("complete");
  const [docMode, setDocMode] = useState<DocMode | null>(null);
  const [showAll, setShowAll] = useState(false);

  const rows = useMemo(() => {
    const list = data?.creators || [];
    // The share of POs uploaded (at least one document), the same % the rows show.
    const share = (c: CreatorCompleteness) =>
      poUploaded(c.contractCount, c.emptyCount).pct;
    const sorted = [...list].sort((a, b) => {
      if (order === "gaps")
        return share(a) - share(b) || b.emptyCount - a.emptyCount;
      return share(b) - share(a) || b.contractCount - a.contractCount;
    });
    return showAll ? sorted : sorted.slice(0, 10);
  }, [data, order, showAll]);

  // One document only (By Contract / By Invoice (FP)): each user's POs with it, out of all the POs of that user. Same order chips: most complete first, or biggest gaps.
  const docRows = useMemo(() => {
    if (!docMode) return [];
    const key = DOC_MODE[docMode].key;
    const list = (data?.creators || []).map((c) => {
      const uploaded = c.byType?.[key] || 0;
      return {
        c,
        uploaded,
        total: c.contractCount,
        missing: Math.max(0, c.contractCount - uploaded),
        pct: pct(uploaded, c.contractCount),
      };
    });
    list.sort((a, b) =>
      order === "gaps"
        ? a.pct - b.pct || b.missing - a.missing
        : b.pct - a.pct || b.total - a.total,
    );
    return showAll ? list : list.slice(0, 10);
  }, [data, docMode, order, showAll]);

  // The name from the SAP user master (in capitals); the NIK only when the master has no name for it.
  const label = (c: CreatorCompleteness) => c.displayName || c.createdBy;
  const known = data?.loaded.pos || 0;
  const total = data?.creators.length || 0;
  // A problem shows while the last check is newer than the last successful load: quiet "unchanged" runs do not hide it.
  const lastRun = data?.auto?.lastRun;
  const problem =
    lastRun &&
    ["failed", "source_missing", "no_file"].includes(lastRun.outcome) &&
    (!data?.auto?.lastLoaded || lastRun.at > data.auto.lastLoaded.at)
      ? lastRun
      : null;

  return (
    <>
      <div style={{ padding: "10px 16px 0" }} className="chips">
        <button
          className="chip"
          type="button"
          aria-pressed={order === "complete"}
          onClick={() => setOrder("complete")}
        >
          Most complete
        </button>
        <button
          className="chip"
          type="button"
          aria-pressed={order === "gaps"}
          onClick={() => setOrder("gaps")}
        >
          Biggest gaps
        </button>
        <span
          aria-hidden
          style={{ width: 1, background: "var(--line)", margin: "0 0.25rem" }}
        />
        {(Object.keys(DOC_MODE) as DocMode[]).map((m) => (
          <button
            key={m}
            className="chip"
            type="button"
            aria-pressed={docMode === m}
            onClick={() => setDocMode((cur) => (cur === m ? null : m))}
          >
            {DOC_MODE[m].label}
          </button>
        ))}
      </div>
      <div style={{ padding: "8px 16px 0" }}>
        <ErrorNote>{error}</ErrorNote>
      </div>
      {loading ? (
        <div style={{ padding: 16 }}>
          <Spinner />
        </div>
      ) : !known ? (
        <p className="hint" style={{ padding: 16, margin: 0 }}>
          No user data yet.{" "}
          {isAdmin ? (
            <>
              The SAP ME2N report has the &quot;Created by&quot; of every PO: it
              is loaded every morning, or open{" "}
              <Link className="link" href="/me2n-report">
                ME2N Report
              </Link>{" "}
              to load it now.
            </>
          ) : (
            "The SAP ME2N report has not been loaded yet."
          )}
        </p>
      ) : (
        <>
          {docMode ? (
            <div className="cr">
              <div className="cr-row cr-docs cr-head">
                <span>User</span>
                <span>POs with {DOC_MODE[docMode].title}</span>
                <span className="r">%</span>
                <span className="r">POs with it</span>
                <span className="r cr-hide">POs missing it</span>
                <span className="r cr-hide">Total POs</span>
              </div>
              {docRows.map((d) => (
                <div
                  className="cr-row cr-docs"
                  key={d.c.createdBy}
                  style={{ cursor: "default" }}
                >
                  <span className="cr-name" title={label(d.c)}>
                    <b>{label(d.c)}</b>
                  </span>
                  <span
                    className="track"
                    title={`${label(d.c)}: ${d.uploaded.toLocaleString("en-US")} of ${plural(d.total, "PO")} have ${DOC_MODE[docMode].title}, ${d.missing.toLocaleString("en-US")} do not`}
                  >
                    <i className="a" style={{ width: `${d.pct}%` }} />
                  </span>
                  <span className="r">
                    <b>{d.pct.toFixed(1)}%</b>
                  </span>
                  <span className="r">
                    {d.uploaded.toLocaleString("en-US")}
                  </span>
                  <span
                    className="r cr-hide"
                    style={{ color: d.missing ? "var(--bad)" : undefined }}
                  >
                    {d.missing.toLocaleString("en-US")}
                  </span>
                  <span className="r cr-hide">
                    {d.total.toLocaleString("en-US")}
                  </span>
                </div>
              ))}
              {docMode === "invoice" ? (
                <p
                  className="hint"
                  style={{ padding: "8px 16px 0", margin: 0 }}
                >
                  A PO counts as having Invoice (FP) when any of Invoice + FP
                  Down Payment, Payoff or Full Receive is uploaded.
                </p>
              ) : null}
            </div>
          ) : (
            <CompletenessRows
              firstLabel="User"
              rows={rows.map((c) => ({
                key: c.createdBy,
                name: label(c),
                contractCount: c.contractCount,
                completeCount: c.completeCount,
                emptyCount: c.emptyCount,
                completenessPct: c.completenessPct,
                uploadedSlots: c.uploadedSlots,
                totalSlots: c.totalSlots,
                byType: c.byType,
                shipmentPoCount: c.shipmentPoCount,
              }))}
            />
          )}
          {!total ? (
            <p className="hint" style={{ padding: "0 16px" }}>
              No POs in this period.
            </p>
          ) : null}
        </>
      )}
      {known ? (
        <div className="legend">
          <span>
            <i style={{ background: "var(--accent)" }} />
            All documents
          </span>
          <span>
            <i style={{ background: "#8FC1C6" }} />
            Some documents
          </span>
          <span>
            <i
              style={{
                background: "var(--muted-bg)",
                border: "1px solid var(--line)",
              }}
            />
            Nothing yet
          </span>
          {total > 10 ? (
            <button
              className="link"
              type="button"
              onClick={() => setShowAll((v) => !v)}
              style={{ marginLeft: "auto" }}
            >
              {showAll ? "Show top 10" : `Show all ${total} users`}
            </button>
          ) : null}
        </div>
      ) : null}
      {known ? (
        <p className="hint" style={{ padding: "0 16px 14px", margin: 0 }}>
          POs are counted by the SAP user who created them, from the SAP ME2N
          report loaded
          {data?.loaded.loadedAt
            ? ` on ${longDate(data.loaded.loadedAt)}`
            : ""}{" "}
          ({plural(known, "PO")}, {plural(data?.loaded.creators || 0, "user")}).
          A PO created after that is not listed until the report is loaded
          again.{" "}
          {data?.auto?.enabled
            ? "The SAP share is checked for a new report every morning."
            : "Automatic loading is off on this server."}{" "}
          Names come from the SAP user master (SAP Users menu).
        </p>
      ) : null}
      {problem ? (
        <div style={{ padding: "0 16px 14px" }}>
          <div className="alert bad" role="alert">
            <span>
              The last check of the SAP share ({longDate(problem.at)}) found a
              problem: {problem.detail || problem.outcome}
              {isAdmin ? (
                <>
                  {" "}
                  <Link className="link" href="/me2n-report">
                    Open ME2N Report
                  </Link>
                </>
              ) : null}
            </span>
          </div>
        </div>
      ) : null}
    </>
  );
}
