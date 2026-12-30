import React, { useEffect, useState } from "react";
import { Clock3, History, ShieldAlert } from "lucide-react";
import type {
  SignalLedgerRecord,
  SignalOutcomeClassification,
} from "@workspace/api-client-react";
import { useAuth } from "../../context/AuthContext";
import { useSignalHistory } from "../../lib/signal-history/query";
import {
  useSignalOutcomeEvents,
  useSignalOutcomeLatest,
  useSignalOutcomeStats,
} from "../../lib/signal-outcomes/query";

type DirectionFilter = "ALL" | "BUY" | "SELL" | "NO_TRADE";
const PAGE_SIZE = 25;

const OUTCOME_LABELS: Record<SignalOutcomeClassification, string> = {
  monitoring: "Still monitoring",
  target_reached: "Target reached (theoretical)",
  stop_loss_reached: "Stop-loss reached (theoretical)",
  expired: "Expired without a verified broker outcome",
  insufficient_data: "Inconclusive — insufficient data",
  provider_unavailable: "Inconclusive — provider unavailable",
  ambiguous: "Inconclusive — candle order is ambiguous",
  not_actionable: "Not an actionable trade",
};

interface HistoryState {
  key: string;
  cursor: string | null;
  records: SignalLedgerRecord[];
  nextCursor: string | null | undefined;
}

function formatDate(value: string | number | Date): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date)
    : "Time unavailable";
}

function OutcomeHistory({
  memberId,
  accessToken,
  signalId,
  enabled,
}: {
  memberId: string | null;
  accessToken: string | undefined;
  signalId: string;
  enabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const events = useSignalOutcomeEvents(
    memberId,
    accessToken,
    { signalId, limit: 5 },
    enabled && open,
  );
  return (
    <div className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="text-[11px] font-semibold text-[#168BFF] hover:underline"
      >
        {open ? "Hide outcome observations" : "View outcome observations"}
      </button>
      {open && (events.isLoading
        ? <p className="text-[11px] text-[#A9BEB5]">Loading outcome history…</p>
        : events.isError
          ? <p role="alert" className="text-[11px] text-[#E69A36]">Outcome history unavailable. No execution result is assumed.</p>
          : !events.data?.events.length
            ? <p className="text-[11px] text-[#A9BEB5]">No outcome observations recorded yet.</p>
            : (
              <ol className="space-y-2">
                {events.data.events.map((event) => (
                  <li key={event.id} data-testid={`signal-outcome-event-${event.id}`} className="border-l border-[#1A363E] pl-3">
                    <p className="text-xs font-semibold text-[#E8F2EE]">{OUTCOME_LABELS[event.classification]}</p>
                    <p className="text-[11px] text-[#A9BEB5]">{event.summary}</p>
                    <p className="text-[10px] text-[#A9BEB5]">
                      Evaluated {formatDate(event.evaluatedAt)} · {event.timeframe} · {event.dataMode.toUpperCase()} · {event.freshness.toUpperCase()}
                    </p>
                  </li>
                ))}
              </ol>
            ))}
    </div>
  );
}

export const SignalHistoryPage: React.FC = () => {
  const { user, session, isApproved } = useAuth();
  const memberId = user?.id ?? session?.user?.id ?? null;
  const accessToken = session?.access_token;
  const [filter, setFilter] = useState<DirectionFilter>("ALL");
  const scopeKey = `${memberId ?? "anonymous"}:${filter}`;
  const [page, setPage] = useState<HistoryState>({
    key: "",
    cursor: null,
    records: [],
    nextCursor: undefined,
  });
  const current = page.key === scopeKey
    ? page
    : { key: scopeKey, cursor: null, records: [], nextCursor: undefined };
  const query = useSignalHistory(
    memberId,
    accessToken,
    {
      ...(filter === "ALL" ? {} : { direction: filter }),
      limit: PAGE_SIZE,
      ...(current.cursor ? { cursor: current.cursor } : {}),
    },
    isApproved,
  );
  const records = current.records;
  const response = query.isSuccess ? query.data : undefined;
  const nextCursor = response ? response.nextCursor : current.nextCursor;
  const outcomeLatest = useSignalOutcomeLatest(
    memberId,
    accessToken,
    records.map((record) => record.id),
    isApproved,
  );
  const outcomeStats = useSignalOutcomeStats(memberId, accessToken, isApproved);
  const outcomeBySignal = new Map(
    (outcomeLatest.data?.records ?? []).map((entry) => [entry.signalId, entry]),
  );

  useEffect(() => {
    if (!query.isSuccess || !query.data) return;
    setPage((old) => {
      const oldRecords = old.key === scopeKey ? old.records : [];
      const combined = current.cursor
        ? [...oldRecords, ...query.data.records.filter((incoming) => !oldRecords.some((item) => item.id === incoming.id))]
        : query.data.records;
      return {
        key: scopeKey,
        cursor: current.cursor,
        records: combined,
        nextCursor: query.data.nextCursor,
      };
    });
  }, [current.cursor, query.data, query.isSuccess, scopeKey]);

  const selectFilter = (next: DirectionFilter) => {
    setFilter(next);
    setPage({ key: `${memberId ?? "anonymous"}:${next}`, cursor: null, records: [], nextCursor: undefined });
  };
  const loadMore = () => {
    if (query.isError) {
      void query.refetch();
      return;
    }
    if (!query.isFetching && typeof nextCursor === "string") {
      setPage((old) => ({
        ...(old.key === scopeKey ? old : current),
        cursor: nextCursor,
      }));
    }
  };
  const filterName = filter === "NO_TRADE" ? "NO TRADE" : filter;

  return (
    <div className="space-y-6">
      <header className="bg-[#152B30] border border-[#1A363E] rounded-2xl p-5 purple-glow-box space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#168BFF] flex items-center gap-1">
              <History className="w-3.5 h-3.5" /> Biquote Signal History
            </span>
            <h2 className="mt-1 text-lg sm:text-xl font-extrabold text-[#E8F2EE] purple-glow-text">Signal History &amp; Outcome Log</h2>
            <p className="text-xs text-[#A9BEB5]">Only genuine, authenticated Biquote analysis records are shown. No samples or CSV analyses are used.</p>
          </div>
          <span className="text-[10px] font-mono text-[#A9BEB5]">{records.length} records loaded</span>
        </div>
        <div className="flex flex-wrap gap-1" aria-label="Filter signal history">
          {(["ALL", "BUY", "SELL", "NO_TRADE"] as const).map((item) => (
            <button key={item} type="button" aria-pressed={filter === item} onClick={() => selectFilter(item)} className={`px-3 py-1.5 rounded-lg text-xs font-mono ${filter === item ? "bg-[#16A36A] text-white" : "bg-[#101B20] text-[#A9BEB5]"}`}>
              {item === "NO_TRADE" ? "NO TRADE" : item}
            </button>
          ))}
        </div>
      </header>

      {isApproved && outcomeStats.data && (
        <section data-testid="signal-outcome-stats" className="rounded-2xl border border-[#1A363E] bg-[#152B30] p-4 text-xs text-[#A9BEB5]">
          <h3 className="font-bold text-[#E8F2EE]">Theoretical market outcomes</h3>
          <p className="mt-1">Target-touch rate: {outcomeStats.data.targetReachedRate == null ? "Not enough decisive outcomes" : `${(outcomeStats.data.targetReachedRate * 100).toFixed(1)}%`}</p>
          <p>Denominator: {outcomeStats.data.denominator} decisive BUY/SELL outcomes (target and stop touches only).</p>
          <p className="mt-1">NO TRADE, non-actionable, ambiguous, insufficient-data and expired records are excluded. This is not broker execution or realized P&amp;L.</p>
        </section>
      )}

      {!isApproved ? (
        <section data-testid="signal-history-unavailable-state" className="rounded-2xl border border-[#1A363E] bg-[#152B30] p-8 text-center">
          <ShieldAlert className="mx-auto mb-3 size-6 text-[#E69A36]" />
          <h3 className="font-bold text-[#E8F2EE]">Approved membership is required</h3>
          <p className="mt-2 text-xs text-[#A9BEB5]">Signal History is available to approved workspace members.</p>
        </section>
      ) : query.isLoading && records.length === 0 ? (
        <section data-testid="signal-history-loading-state" aria-live="polite" className="rounded-2xl border border-[#1A363E] bg-[#152B30] p-8 text-center text-sm text-[#A9BEB5]">Loading signal history…</section>
      ) : query.isError && records.length === 0 ? (
        <section data-testid="signal-history-unavailable-state" role="alert" className="rounded-2xl border border-[#1A363E] bg-[#152B30] p-8 text-center">
          <h3 className="font-bold text-[#E8F2EE]">Signal History is temporarily unavailable</h3>
          <p className="mt-2 text-xs text-[#A9BEB5]">The signal ledger could not be read. This is not an empty-history result.</p>
          <button type="button" onClick={() => void query.refetch()} className="mt-3 rounded-lg border border-[#1A363E] px-4 py-2 text-xs text-[#E8F2EE]">Retry</button>
        </section>
      ) : records.length === 0 ? (
        <section data-testid="signal-history-empty-state" role="status" className="rounded-2xl border border-[#1A363E] bg-[#152B30] p-8 text-center">
          <Clock3 className="mx-auto mb-3 size-6 text-[#A9BEB5]" />
          <h3 className="font-bold text-[#E8F2EE]">No saved {filterName === "ALL" ? "" : `${filterName} `}signals yet</h3>
          <p className="mt-2 text-xs text-[#A9BEB5]">Genuine Biquote analysis records will appear here when available. No sample records are used.</p>
          <p className="mt-2 text-[11px] text-[#A9BEB5]">Signal History does not represent MT5 execution, broker fills, or realized profit and loss.</p>
        </section>
      ) : (
        <section data-testid="signal-history-records" aria-label="Signal history records" className="space-y-3">
          {records.map((record) => {
            const outcome = outcomeBySignal.get(record.id);
            return (
              <article key={record.id} data-testid="signal-history-record" className="rounded-2xl border border-[#1A363E] bg-[#152B30] p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-bold text-[#E8F2EE]">{record.instrument} · {record.decision.replace("_", " ")}</h3>
                    <p className="text-xs text-[#A9BEB5]">Biquote · {record.setupTimeframe} · Generated {formatDate(record.generatedAt)}</p>
                  </div>
                  <span className="rounded bg-[#101B20] px-2 py-1 text-[10px] text-[#A9BEB5]">Status at generation: {record.status.toUpperCase()}</span>
                </div>
                <div data-testid="signal-history-source-status" className="rounded-lg border border-[#1A363E] bg-[#101B20] p-3 text-[11px] text-[#A9BEB5] space-y-1">
                  <p>Feed: {record.dataMode.toUpperCase()} · Freshness: {record.freshness.toUpperCase()}</p>
                  {record.referencePrice != null && <p>Stored reference price: {record.referencePrice}</p>}
                  <ul>{record.sourceTimeframes.map((item) => <li key={item.timeframe}>{item.timeframe} · {item.dataStatus.toUpperCase()} · {item.candleCount} candles{item.latestCandleTimestamp ? ` · latest ${formatDate(item.latestCandleTimestamp)}` : ""}</li>)}</ul>
                </div>
                <section data-testid="signal-outcome-status" className="rounded-lg border border-[#1A363E] bg-[#101B20] p-3 space-y-2">
                  <h4 className="text-xs font-semibold text-[#E8F2EE]">Theoretical outcome</h4>
                  {outcomeLatest.isLoading ? <p className="text-[11px] text-[#A9BEB5]">Loading outcome status…</p> :
                    outcomeLatest.isError ? <p role="alert" className="text-[11px] text-[#E69A36]">Outcome status unavailable; no result is assumed.</p> :
                      <p className="text-xs text-[#A9BEB5]">{outcome?.event ? OUTCOME_LABELS[outcome.event.classification] : outcome ? OUTCOME_LABELS[outcome.theoreticalStatus] : "Outcome status not returned; no execution is assumed."}</p>}
                  {outcome?.event && <p className="text-[11px] text-[#A9BEB5]">{outcome.event.summary} · evaluated {formatDate(outcome.event.evaluatedAt)}</p>}
                  <p className="text-[10px] text-[#A9BEB5]">Broker execution outcome: unavailable; no verified execution records are connected.</p>
                  <OutcomeHistory memberId={memberId} accessToken={accessToken} signalId={record.id} enabled={isApproved} />
                </section>
              </article>
            );
          })}
        </section>
      )}
      {isApproved && (query.isError || typeof nextCursor === "string") && records.length > 0 && (
        <button type="button" onClick={loadMore} disabled={query.isFetching} data-testid="signal-history-load-more" className="rounded-xl border border-[#1A363E] bg-[#152B30] px-4 py-2 text-xs font-semibold text-[#E8F2EE] disabled:opacity-60">
          {query.isFetching ? "Loading…" : query.isError ? "Retry page" : "Load older records"}
        </button>
      )}
    </div>
  );
};
