import { useMutation, useQuery, useQueries, useQueryClient } from "@tanstack/react-query";
import type { CustomFetchOptions } from "./custom-fetch";
import { customFetch } from "./custom-fetch";
import type {
  MarketDataAnalysisInput,
  MarketDataAnalysisResponse,
} from "./generated/api.schemas";

export type SignalDecision = "BUY" | "SELL" | "NO_TRADE";
export type SignalTimeframe = "30M" | "1H" | "4H" | "1D";
export type SignalOutcomeClassification =
  | "monitoring" | "target_reached" | "stop_loss_reached" | "expired"
  | "insufficient_data" | "provider_unavailable" | "ambiguous" | "not_actionable";

export interface MarketDataSourceTimeframe {
  timeframe: SignalTimeframe;
  latestCandleTimestamp: number | null;
  candleCount: number;
  dataStatus: "available" | "missing" | "insufficient" | "stale";
}

export interface SignalLedgerRecord {
  id: string;
  instrument: string;
  providerSymbol: string | null;
  providerExchange: string | null;
  providerId: "biquote";
  decision: SignalDecision;
  status: "valid" | "stale" | "expired" | "invalidated" | "unavailable";
  setupTimeframe: SignalTimeframe;
  generatedAt: string;
  dataMode: "live" | "delayed" | "unavailable";
  freshness: "fresh" | "stale" | "unavailable";
  quoteTimestamp: string | null;
  sourceTimeframes: MarketDataSourceTimeframe[];
  referencePrice: number | null;
  entryPrice: number | null;
  entryLow: number | null;
  entryHigh: number | null;
  stopLoss: number | null;
  targets: Array<{ label: "TP1" | "TP2" | "TP3"; price: number; riskReward: number }>;
  confluenceScore: number | null;
  confidenceExplanation: string;
}

export interface SignalLedgerPage {
  records: SignalLedgerRecord[];
  limit: number;
  nextCursor: string | null;
}

export interface SignalOutcomeEvent {
  id: string;
  signalId: string;
  instrument: string;
  providerId: "biquote";
  providerSymbol: string | null;
  timeframe: SignalTimeframe;
  sourceTimestamp: string | null;
  observedAt: string | null;
  recordedAt: string;
  evaluatedAt: string;
  observedPrice: number | null;
  candleHigh: number | null;
  candleLow: number | null;
  candleComplete: boolean | null;
  dataMode: "live" | "delayed" | "unavailable";
  freshness: "fresh" | "stale" | "unavailable";
  evaluationRule: "ohlc-level-touch-v1";
  classification: SignalOutcomeClassification;
  terminal: boolean;
  summary: string;
  details: Record<string, unknown>;
}

export interface SignalOutcomeLatestBatch {
  records: Array<{
    signalId: string;
    theoreticalStatus: SignalOutcomeClassification;
    event: SignalOutcomeEvent | null;
  }>;
  executionDataAvailable: false;
  disclaimer: string;
}

export interface SignalOutcomeStats {
  evaluatedCount: number;
  targetReachedCount: number;
  stopLossReachedCount: number;
  targetReachedRate: number | null;
  denominator: number;
  noTradeExcludedCount: number;
  notActionableExcludedCount: number;
  ambiguousExcludedCount: number;
  insufficientDataExcludedCount: number;
  expiredExcludedCount: number;
  metricName: "theoretical_target_reached_rate";
  executionDataAvailable: false;
  disclaimer: string;
}

export interface AnalyzeMarketDataWithHistoryInput extends MarketDataAnalysisInput {
  analysisRequestId: string;
}

export interface AnalyzeMarketDataWithHistoryResponse extends MarketDataAnalysisResponse {
  sourceTimeframes: MarketDataSourceTimeframe[];
  historyPersistence: {
    status: "saved" | "not_saved" | "not_applicable";
    signalRecordId: string | null;
    reason: "saved" | "persistence_failed" | "provider_not_eligible" | "source_data_unavailable";
  };
}

export interface SignalListParams {
  direction?: SignalDecision;
  limit?: number;
  cursor?: string;
}

export interface SignalOutcomeEventsParams {
  signalId: string;
  limit?: number;
  cursor?: string;
}

const queryString = (values: Record<string, string | number | undefined>) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const result = params.toString();
  return result ? `?${result}` : "";
};

export function analyzeMarketDataWithHistory(
  data: AnalyzeMarketDataWithHistoryInput,
  options?: CustomFetchOptions,
) {
  const headers = new Headers(options?.headers);
  headers.set("Content-Type", "application/json");
  return customFetch<AnalyzeMarketDataWithHistoryResponse>(
    "/api/workspace/market-data/analyze",
    { ...options, method: "POST", headers, body: JSON.stringify(data) },
  );
}

export function useAnalyzeMarketDataWithHistory(options?: { request?: CustomFetchOptions }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ data }: { data: AnalyzeMarketDataWithHistoryInput }) =>
      analyzeMarketDataWithHistory(data, options?.request),
    onSuccess: async (result) => {
      if (result.historyPersistence.status === "saved") {
        await queryClient.invalidateQueries({ queryKey: ["/api/workspace/signals"] });
      }
    },
  });
}

export function listWorkspaceSignals(params: SignalListParams, options?: CustomFetchOptions) {
  return customFetch<SignalLedgerPage>(
    `/api/workspace/signals${queryString({ direction: params.direction, limit: params.limit, cursor: params.cursor })}`,
    { ...options, method: "GET" },
  );
}

export function useListWorkspaceSignals(
  params: SignalListParams,
  options: { request?: CustomFetchOptions; query?: { enabled?: boolean; queryKey?: readonly unknown[]; retry?: boolean; staleTime?: number } } = {},
) {
  const queryKey = options.query?.queryKey ?? ["/api/workspace/signals", params];
  return useQuery({
    queryKey,
    queryFn: ({ signal }) => listWorkspaceSignals(params, { ...options.request, signal }),
    enabled: options.query?.enabled,
    retry: options.query?.retry,
    staleTime: options.query?.staleTime,
  });
}

export function listLatestWorkspaceSignalOutcomes(signalIds: string[], options?: CustomFetchOptions) {
  return customFetch<SignalOutcomeLatestBatch>(
    `/api/workspace/signal-outcomes/latest${queryString({ signalIds: signalIds.join(",") })}`,
    { ...options, method: "GET" },
  );
}

export function useListLatestWorkspaceSignalOutcomes(
  memberId: string | null,
  accessToken: string | undefined,
  signalIds: string[],
  enabled: boolean,
) {
  const batches: string[][] = [];
  for (let i = 0; i < signalIds.length; i += 50) batches.push(signalIds.slice(i, i + 50));
  const queries = useQueries({
    queries: batches.map((batch) => ({
      queryKey: ["/api/workspace/signal-outcomes/latest", memberId, batch],
      queryFn: ({ signal }) => listLatestWorkspaceSignalOutcomes(batch, {
        signal,
        ...(accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {}),
      }),
      enabled: Boolean(enabled && memberId && accessToken),
      retry: false,
      staleTime: 15_000,
    })),
  });
  const records = queries.flatMap((query) => query.data?.records ?? []);
  return {
    data: records.length ? { records, executionDataAvailable: false as const, disclaimer: "Theoretical Biquote outcomes only." } : undefined,
    isLoading: queries.some((query) => query.isLoading),
    isError: queries.some((query) => query.isError),
  };
}

export function listWorkspaceSignalOutcomeEvents(params: SignalOutcomeEventsParams, options?: CustomFetchOptions) {
  return customFetch<{ events: SignalOutcomeEvent[]; limit: number; nextCursor: string | null }>(
    `/api/workspace/signal-outcomes/events${queryString({ signalId: params.signalId, limit: params.limit, cursor: params.cursor })}`,
    { ...options, method: "GET" },
  );
}

export function useListWorkspaceSignalOutcomeEvents(
  params: SignalOutcomeEventsParams,
  options: { request?: CustomFetchOptions; query?: { enabled?: boolean; queryKey?: readonly unknown[]; retry?: boolean; staleTime?: number } } = {},
) {
  return useQuery({
    queryKey: options.query?.queryKey ?? ["/api/workspace/signal-outcomes/events", params],
    queryFn: ({ signal }) => listWorkspaceSignalOutcomeEvents(params, { ...options.request, signal }),
    enabled: options.query?.enabled,
    retry: options.query?.retry,
    staleTime: options.query?.staleTime,
  });
}

export function getWorkspaceSignalOutcomeStats(options?: CustomFetchOptions) {
  return customFetch<SignalOutcomeStats>("/api/workspace/signal-outcomes/stats", { ...options, method: "GET" });
}

export function useGetWorkspaceSignalOutcomeStats(
  memberId: string | null,
  accessToken: string | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["/api/workspace/signal-outcomes/stats", memberId],
    queryFn: () => getWorkspaceSignalOutcomeStats(accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : undefined),
    enabled: Boolean(enabled && memberId && accessToken),
    retry: false,
    staleTime: 30_000,
  });
}
