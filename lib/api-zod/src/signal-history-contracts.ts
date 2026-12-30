import { z } from "zod";
import { AnalyzeMarketDataBody, AnalyzeMarketDataResponse } from "./generated/api";

export const TradingTimeframeContract = z.enum(["30M", "1H", "4H", "1D"]);
export const SignalDecisionContract = z.enum(["BUY", "SELL", "NO_TRADE"]);
export const SignalModeContract = z.enum(["live", "delayed", "unavailable"]);
export const SignalFreshnessContract = z.enum(["fresh", "stale", "unavailable"]);

export const MarketDataSourceTimeframeContract = z.object({
  timeframe: TradingTimeframeContract,
  latestCandleTimestamp: z.number().int().positive().nullable(),
  candleCount: z.number().int().min(0),
  dataStatus: z.enum(["available", "missing", "insufficient", "stale"]),
});

export const SignalHistoryPersistenceContract = z.object({
  status: z.enum(["saved", "not_saved", "not_applicable"]),
  signalRecordId: z.string().uuid().nullable(),
  reason: z.enum([
    "saved",
    "persistence_failed",
    "provider_not_eligible",
    "source_data_unavailable",
  ]),
});

export const AnalyzeMarketDataBodyContract = AnalyzeMarketDataBody.extend({
  analysisRequestId: z.string().uuid(),
});

export const AnalyzeMarketDataResponseContract = AnalyzeMarketDataResponse.extend({
  sourceTimeframes: z.array(MarketDataSourceTimeframeContract).length(4),
  historyPersistence: SignalHistoryPersistenceContract,
});

export const SignalLedgerRecordContract = z.object({
  id: z.string().uuid(),
  instrument: z.string().min(1),
  providerSymbol: z.string().nullable(),
  providerExchange: z.string().nullable(),
  providerId: z.literal("biquote"),
  decision: SignalDecisionContract,
  status: z.enum(["valid", "stale", "expired", "invalidated", "unavailable"]),
  setupTimeframe: TradingTimeframeContract,
  generatedAt: z.coerce.date(),
  dataMode: SignalModeContract,
  freshness: SignalFreshnessContract,
  quoteTimestamp: z.coerce.date().nullable(),
  sourceTimeframes: z.array(MarketDataSourceTimeframeContract).length(4),
  referencePrice: z.number().positive().nullable(),
  entryPrice: z.number().positive().nullable(),
  entryLow: z.number().positive().nullable(),
  entryHigh: z.number().positive().nullable(),
  stopLoss: z.number().positive().nullable(),
  targets: z.array(z.object({
    label: z.enum(["TP1", "TP2", "TP3"]),
    price: z.number().positive(),
    riskReward: z.number(),
  })),
  confluenceScore: z.number().int().min(0).max(100).nullable(),
  confidenceExplanation: z.string(),
});

export const SignalHistoryCursorPayloadContract = z.object({
  v: z.literal(1),
  generated_at: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
  direction: SignalDecisionContract.nullable(),
}).strict();

export const ListWorkspaceSignalsQueryParamsContract = z.object({
  direction: SignalDecisionContract.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
  cursor: z.string().max(2048).regex(/^[A-Za-z0-9_-]+$/).optional(),
});

export const ListWorkspaceSignalsResponseContract = z.object({
  records: z.array(SignalLedgerRecordContract),
  limit: z.number().int().min(1).max(50),
  nextCursor: z.string().nullable(),
});

export const SignalHistoryErrorResponseContract = z.object({
  code: z.enum(["HISTORY_UNAVAILABLE", "INVALID_QUERY", "REQUEST_RATE_LIMITED"]),
  error: z.string(),
  retryAfterSeconds: z.number().int().nullable().optional(),
});

export const SignalOutcomeClassificationContract = z.enum([
  "monitoring",
  "target_reached",
  "stop_loss_reached",
  "expired",
  "insufficient_data",
  "provider_unavailable",
  "ambiguous",
  "not_actionable",
]);

export const SignalOutcomeEventContract = z.object({
  id: z.string().uuid(),
  signalId: z.string().uuid(),
  instrument: z.string(),
  providerId: z.literal("biquote"),
  providerSymbol: z.string().nullable(),
  timeframe: TradingTimeframeContract,
  sourceTimestamp: z.coerce.date().nullable(),
  observedAt: z.coerce.date().nullable(),
  recordedAt: z.coerce.date(),
  evaluatedAt: z.coerce.date(),
  observedPrice: z.number().positive().nullable(),
  candleHigh: z.number().positive().nullable(),
  candleLow: z.number().positive().nullable(),
  candleComplete: z.boolean().nullable(),
  dataMode: SignalModeContract,
  freshness: SignalFreshnessContract,
  evaluationRule: z.literal("ohlc-level-touch-v1"),
  classification: SignalOutcomeClassificationContract,
  terminal: z.boolean(),
  summary: z.string(),
  details: z.record(z.string(), z.unknown()),
});

export const SignalOutcomeCursorPayloadContract = z.object({
  v: z.literal(1),
  signal_id: z.string().uuid(),
  evaluated_at: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
}).strict();

export const ListWorkspaceSignalOutcomeEventsQueryParamsContract = z.object({
  signalId: z.string().uuid(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
  cursor: z.string().max(2048).regex(/^[A-Za-z0-9_-]+$/).optional(),
});

export const GetWorkspaceSignalOutcomeEventQueryParamsContract = z.object({
  signalId: z.string().uuid(),
  eventId: z.string().uuid(),
});

export const ListLatestWorkspaceSignalOutcomesQueryParamsContract = z.object({
  signalIds: z.string().min(1).max(1900),
});

export const SignalOutcomeLatestBatchResponseContract = z.object({
  records: z.array(z.object({
    signalId: z.string().uuid(),
    theoreticalStatus: SignalOutcomeClassificationContract,
    event: SignalOutcomeEventContract.nullable(),
  })).max(50),
  executionDataAvailable: z.literal(false),
  disclaimer: z.string(),
});

export const SignalOutcomeHistoryResponseContract = z.object({
  events: z.array(SignalOutcomeEventContract),
  limit: z.number().int().min(1).max(50),
  nextCursor: z.string().nullable(),
});

export const SignalOutcomeEventResponseContract = z.object({
  event: SignalOutcomeEventContract,
  executionDataAvailable: z.literal(false),
  disclaimer: z.string(),
});

export const SignalOutcomeStatsResponseContract = z.object({
  evaluatedCount: z.number().int().min(0),
  targetReachedCount: z.number().int().min(0),
  stopLossReachedCount: z.number().int().min(0),
  targetReachedRate: z.number().min(0).max(1).nullable(),
  denominator: z.number().int().min(0),
  noTradeExcludedCount: z.number().int().min(0),
  notActionableExcludedCount: z.number().int().min(0),
  ambiguousExcludedCount: z.number().int().min(0),
  insufficientDataExcludedCount: z.number().int().min(0),
  expiredExcludedCount: z.number().int().min(0),
  metricName: z.literal("theoretical_target_reached_rate"),
  executionDataAvailable: z.literal(false),
  disclaimer: z.string(),
});

export const SignalOutcomeErrorResponseContract = z.object({
  code: z.enum(["OUTCOME_UNAVAILABLE", "INVALID_QUERY", "SIGNAL_NOT_FOUND", "REQUEST_RATE_LIMITED"]),
  error: z.string(),
  retryAfterSeconds: z.number().int().nullable().optional(),
});

export type MarketDataSourceTimeframeContract = z.infer<typeof MarketDataSourceTimeframeContract>;
export type SignalHistoryCursorPayloadContract = z.infer<typeof SignalHistoryCursorPayloadContract>;
export type SignalLedgerRecordContract = z.infer<typeof SignalLedgerRecordContract>;
export type SignalOutcomeCursorPayloadContract = z.infer<typeof SignalOutcomeCursorPayloadContract>;
export type SignalOutcomeEventContract = z.infer<typeof SignalOutcomeEventContract>;
export type SignalOutcomeClassificationContract = z.infer<typeof SignalOutcomeClassificationContract>;
export type SignalOutcomeStatsResponseContract = z.infer<typeof SignalOutcomeStatsResponseContract>;
export type SignalOutcomeLatestBatchResponseContract = z.infer<typeof SignalOutcomeLatestBatchResponseContract>;
export type SignalOutcomeHistoryResponseContract = z.infer<typeof SignalOutcomeHistoryResponseContract>;
export type SignalDecisionContract = z.infer<typeof SignalDecisionContract>;
