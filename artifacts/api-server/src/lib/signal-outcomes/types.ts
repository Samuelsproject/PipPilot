import type {
  SignalLedgerRecordContract,
  SignalOutcomeClassificationContract,
} from "@workspace/api-zod";

export const SIGNAL_OUTCOME_CLASSIFICATIONS = [
  "monitoring",
  "target_reached",
  "stop_loss_reached",
  "expired",
  "insufficient_data",
  "provider_unavailable",
  "ambiguous",
  "not_actionable",
] as const;

export type SignalOutcomeClassification = typeof SIGNAL_OUTCOME_CLASSIFICATIONS[number];
export type SignalOutcomeDataMode = "live" | "delayed" | "unavailable";
export type SignalOutcomeFreshness = "fresh" | "stale" | "unavailable";

export interface SignalOutcomeTarget {
  label: "TP1" | "TP2" | "TP3";
  price: number;
  riskReward: number;
}

export interface SignalOutcomeCandidate extends SignalLedgerRecordContract {
  userId: string;
  providerId: "biquote";
  expiresAt: number | null;
}

export interface OutcomeCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  complete: boolean;
}

export interface SignalOutcomeMarketSnapshot {
  providerId: "biquote";
  providerSymbol: string;
  timeframe: SignalOutcomeCandidate["setupTimeframe"];
  dataMode: SignalOutcomeDataMode;
  freshness: SignalOutcomeFreshness;
  fetchedAt: number;
  candles: OutcomeCandle[];
}

export interface PreviousSignalOutcome {
  classification: SignalOutcomeClassification;
  terminal: boolean;
  sourceTimestamp: string | null;
  details: Record<string, unknown>;
}

export interface SignalOutcomeEvaluation {
  classification: SignalOutcomeClassificationContract;
  terminal: boolean;
  summary: string;
  sourceTimestamp: string | null;
  observedAt: string | null;
  observedPrice: number | null;
  candleHigh: number | null;
  candleLow: number | null;
  candleComplete: boolean | null;
  dataMode: SignalOutcomeDataMode;
  freshness: SignalOutcomeFreshness;
  details: Record<string, unknown>;
}
