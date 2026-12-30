import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ListWorkspaceSignalsResponseContract,
  SignalOutcomeEventContract,
  SignalOutcomeHistoryResponseContract,
  SignalOutcomeStatsResponseContract,
  type SignalOutcomeEventContract as SignalOutcomeEventData,
  type SignalOutcomeCursorPayloadContract as SignalOutcomeCursor,
} from "@workspace/api-zod";
import {
  AdminSupabaseConfigError,
  createAdminSupabaseClient,
} from "../admin-supabase";
import { logger } from "../logger";
import { encodeSignalOutcomeCursor } from "./cursor";
import type {
  SignalOutcomeCandidate,
  SignalOutcomeEvaluation,
  SignalOutcomeTarget,
} from "./types";

export const SIGNAL_OUTCOME_EVENTS_TABLE = "signal_outcome_events";

export class SignalOutcomePersistenceError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = "SignalOutcomePersistenceError";
  }
}

export interface SignalOutcomeEventPage {
  events: SignalOutcomeEventData[];
  nextCursor: string | null;
}

export interface SignalOutcomeMonitoringPage {
  signals: SignalOutcomeCandidate[];
  nextCursor: { generatedAt: string; id: string } | null;
}

export interface SignalOutcomeRepository {
  getSignal(userId: string, signalId: string): Promise<SignalOutcomeCandidate | null>;
  getSignals(userId: string, signalIds: string[]): Promise<Map<string, SignalOutcomeCandidate> | null>;
  listEvents(userId: string, signalId: string, limit: number, cursor?: SignalOutcomeCursor): Promise<SignalOutcomeEventPage | null>;
  getEvent(userId: string, signalId: string, eventId: string): Promise<SignalOutcomeEventData | null>;
  getLatest(userId: string, signalId: string): Promise<SignalOutcomeEventData | null>;
  getLatestMany(userId: string, signalIds: string[]): Promise<Map<string, SignalOutcomeEventData | null> | null>;
  getStats(userId: string): Promise<ReturnType<typeof SignalOutcomeStatsResponseContract.parse>>;
  listMonitoringPage(after: { generatedAt: string; id: string } | null, limit: number): Promise<SignalOutcomeMonitoringPage>;
  appendEvent(signal: SignalOutcomeCandidate, evaluation: SignalOutcomeEvaluation): Promise<SignalOutcomeEventData>;
}

type Row = Record<string, unknown>;

function object(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function parseExpiry(value: unknown): number | null {
  const analysis = object(object(value)["analysis"]);
  const signal = object(analysis["signal"]);
  const expiresAt = signal["expiresAt"];
  return typeof expiresAt === "number" && Number.isFinite(expiresAt) ? expiresAt : null;
}

function candidateFromRow(row: Row): SignalOutcomeCandidate {
  try {
    const record = ListWorkspaceSignalsResponseContract.parse({
      records: [{
        id: row["id"],
        instrument: row["requested_symbol"],
        providerSymbol: row["provider_symbol"],
        providerExchange: row["provider_exchange"],
        providerId: row["provider_id"],
        decision: row["decision"],
        status: row["signal_status"],
        setupTimeframe: row["setup_timeframe"],
        generatedAt: row["generated_at"],
        dataMode: row["data_mode"],
        freshness: row["freshness"],
        quoteTimestamp: row["quote_timestamp"],
        sourceTimeframes: row["source_timeframes"],
        referencePrice: row["reference_price"],
        entryPrice: row["entry_price"],
        entryLow: row["entry_low"],
        entryHigh: row["entry_high"],
        stopLoss: row["stop_loss"],
        targets: row["targets"],
        confluenceScore: row["confluence_score"],
        confidenceExplanation: row["confidence_explanation"],
      }],
      limit: 1,
      nextCursor: null,
    }).records[0]!;
    return {
      ...record,
      userId: String(row["user_id"]),
      providerId: "biquote",
      expiresAt: parseExpiry(row["analysis_snapshot"]),
    };
  } catch {
    throw new SignalOutcomePersistenceError("A persisted signal has an invalid shape.", "invalid_signal");
  }
}

function eventFromRow(row: Row): SignalOutcomeEventData {
  try {
    return SignalOutcomeEventContract.parse({
      id: row["id"],
      signalId: row["signal_id"],
      instrument: row["instrument"],
      providerId: row["provider_id"],
      providerSymbol: row["provider_symbol"],
      timeframe: row["timeframe"],
      sourceTimestamp: row["source_timestamp"],
      observedAt: row["observed_at"],
      recordedAt: row["recorded_at"],
      evaluatedAt: row["evaluated_at"],
      observedPrice: row["observed_price"],
      candleHigh: row["candle_high"],
      candleLow: row["candle_low"],
      candleComplete: row["candle_complete"],
      dataMode: row["data_mode"],
      freshness: row["freshness"],
      evaluationRule: row["evaluation_rule"],
      classification: row["classification"],
      terminal: row["terminal"],
      summary: row["summary"],
      details: row["details"],
    });
  } catch {
    throw new SignalOutcomePersistenceError("A persisted outcome event has an invalid shape.", "invalid_event");
  }
}

function eventKey(signal: SignalOutcomeCandidate, evaluation: SignalOutcomeEvaluation): string {
  const evaluatedAt = evaluation.details["evaluatedAt"];
  const hourBucket = typeof evaluatedAt === "string" && Number.isFinite(Date.parse(evaluatedAt))
    ? Math.floor(Date.parse(evaluatedAt) / 3_600_000)
    : 0;
  return createHash("sha256").update(JSON.stringify({
    signalId: signal.id,
    rule: "ohlc-level-touch-v1",
    classification: evaluation.classification,
    sourceTimestamp: evaluation.sourceTimestamp,
    observedPrice: evaluation.observedPrice,
    candleHigh: evaluation.candleHigh,
    candleLow: evaluation.candleLow,
    terminal: evaluation.terminal,
    reason: evaluation.details["reason"],
    ...(evaluation.sourceTimestamp ? {} : { hourBucket }),
  })).digest("hex");
}

export class SupabaseSignalOutcomeRepository implements SignalOutcomeRepository {
  constructor(
    private readonly provideClient: () => SupabaseClient = createAdminSupabaseClient,
  ) {}

  private client(): SupabaseClient {
    try {
      return this.provideClient();
    } catch (error) {
      if (error instanceof AdminSupabaseConfigError) {
        throw new SignalOutcomePersistenceError("Server-side Supabase is not configured for signal outcomes.", "supabase_not_configured");
      }
      throw new SignalOutcomePersistenceError("Could not initialize signal-outcome storage.", "supabase_client_error");
    }
  }

  async getSignal(userId: string, signalId: string): Promise<SignalOutcomeCandidate | null> {
    const { data, error } = await this.client().from("signal_ledger")
      .select("*").eq("user_id", userId).eq("id", signalId).maybeSingle();
    if (error) throw new SignalOutcomePersistenceError("Could not read the owned signal.", error.code);
    return data ? candidateFromRow(data as Row) : null;
  }

  async getSignals(userId: string, signalIds: string[]): Promise<Map<string, SignalOutcomeCandidate> | null> {
    const { data, error } = await this.client().from("signal_ledger")
      .select("*").eq("user_id", userId).in("id", signalIds);
    if (error) throw new SignalOutcomePersistenceError("Could not verify signal ownership.", error.code);
    const signals = new Map(((data ?? []) as Row[]).map((row) => {
      const signal = candidateFromRow(row);
      return [signal.id, signal] as const;
    }));
    return signals.size === signalIds.length ? signals : null;
  }

  async listEvents(userId: string, signalId: string, limit: number, cursor?: SignalOutcomeCursor): Promise<SignalOutcomeEventPage | null> {
    if (!await this.getSignal(userId, signalId)) return null;
    let query = this.client().from(SIGNAL_OUTCOME_EVENTS_TABLE)
      .select("*").eq("user_id", userId).eq("signal_id", signalId);
    if (cursor) {
      query = query.or(`evaluated_at.lt.${cursor.evaluated_at},and(evaluated_at.eq.${cursor.evaluated_at},id.lt.${cursor.id})`);
    }
    const { data, error } = await query.order("evaluated_at", { ascending: false })
      .order("id", { ascending: false }).limit(limit + 1);
    if (error) throw new SignalOutcomePersistenceError("Could not read outcome events.", error.code);
    const rows = (data ?? []) as Row[];
    const pageRows = rows.slice(0, limit);
    const events = pageRows.map(eventFromRow);
    const last = pageRows.at(-1);
    return {
      events,
      nextCursor: rows.length > limit && last
        ? encodeSignalOutcomeCursor({
          v: 1,
          signal_id: signalId,
          evaluated_at: String(last["evaluated_at"]),
          id: String(last["id"]),
        })
        : null,
    };
  }

  async getEvent(userId: string, signalId: string, eventId: string): Promise<SignalOutcomeEventData | null> {
    const { data, error } = await this.client().from(SIGNAL_OUTCOME_EVENTS_TABLE)
      .select("*").eq("user_id", userId).eq("signal_id", signalId).eq("id", eventId).maybeSingle();
    if (error) throw new SignalOutcomePersistenceError("Could not read the outcome event.", error.code);
    return data ? eventFromRow(data as Row) : null;
  }

  async getLatest(userId: string, signalId: string): Promise<SignalOutcomeEventData | null> {
    const { data, error } = await this.client().from(SIGNAL_OUTCOME_EVENTS_TABLE)
      .select("*").eq("user_id", userId).eq("signal_id", signalId)
      .order("evaluated_at", { ascending: false }).order("id", { ascending: false })
      .limit(1).maybeSingle();
    if (error) throw new SignalOutcomePersistenceError("Could not read the latest outcome.", error.code);
    return data ? eventFromRow(data as Row) : null;
  }

  async getLatestMany(userId: string, signalIds: string[]): Promise<Map<string, SignalOutcomeEventData | null> | null> {
    const { data, error } = await this.client().rpc("signal_outcome_latest_many", {
      p_user_id: userId,
      p_signal_ids: signalIds,
    });
    if (error) throw new SignalOutcomePersistenceError("Could not read the latest outcomes.", error.code);
    const result = new Map<string, SignalOutcomeEventData | null>(signalIds.map((id) => [id, null]));
    for (const row of (data ?? []) as Row[]) {
      const signalId = String(row["signal_id"]);
      if (result.has(signalId)) result.set(signalId, eventFromRow(row));
    }
    return result;
  }

  async getStats(userId: string) {
    const { data, error } = await this.client().rpc("signal_outcome_stats", { p_user_id: userId });
    if (error) throw new SignalOutcomePersistenceError("Could not calculate theoretical outcome statistics.", error.code);
    const raw = data && typeof data === "object" ? data as Row : {};
    return SignalOutcomeStatsResponseContract.parse({
      ...raw,
      disclaimer: "Theoretical Biquote candle touches only; not broker execution, realized P&L, or a trading win rate.",
    });
  }

  async listMonitoringPage(after: { generatedAt: string; id: string } | null, limit: number): Promise<SignalOutcomeMonitoringPage> {
    let query = this.client().from("signal_ledger").select("*")
      .eq("provider_id", "biquote").in("decision", ["BUY", "SELL", "NO_TRADE"])
      .order("generated_at", { ascending: true }).order("id", { ascending: true });
    if (after) query = query.or(`generated_at.gt.${after.generatedAt},and(generated_at.eq.${after.generatedAt},id.gt.${after.id})`);
    const { data, error } = await query.limit(limit);
    if (error) throw new SignalOutcomePersistenceError("Could not list signals for monitoring.", error.code);
    const rows = (data ?? []) as Row[];
    const last = rows.at(-1);
    return {
      signals: rows.map(candidateFromRow),
      nextCursor: rows.length === limit && last
        ? { generatedAt: String(last["generated_at"]), id: String(last["id"]) }
        : null,
    };
  }

  async appendEvent(signal: SignalOutcomeCandidate, evaluation: SignalOutcomeEvaluation): Promise<SignalOutcomeEventData> {
    const evaluatedAt = evaluation.details["evaluatedAt"];
    if (typeof evaluatedAt !== "string" || !Number.isFinite(Date.parse(evaluatedAt))) {
      throw new SignalOutcomePersistenceError("Evaluation timestamp is invalid.", "invalid_evaluated_at");
    }
    const row = {
      signal_id: signal.id,
      user_id: signal.userId,
      instrument: signal.instrument,
      provider_id: "biquote",
      provider_symbol: signal.providerSymbol,
      timeframe: signal.setupTimeframe,
      source_timestamp: evaluation.sourceTimestamp,
      observed_at: evaluation.observedAt,
      evaluated_at: new Date(Date.parse(evaluatedAt)).toISOString(),
      observed_price: evaluation.observedPrice,
      candle_high: evaluation.candleHigh,
      candle_low: evaluation.candleLow,
      candle_complete: evaluation.candleComplete,
      data_mode: evaluation.dataMode,
      freshness: evaluation.freshness,
      evaluation_rule: "ohlc-level-touch-v1",
      classification: evaluation.classification,
      terminal: evaluation.terminal,
      summary: evaluation.summary,
      details: evaluation.details,
      idempotency_key: eventKey(signal, evaluation),
    };
    const { data, error } = await this.client().from(SIGNAL_OUTCOME_EVENTS_TABLE)
      .upsert(row, { onConflict: "signal_id,idempotency_key", ignoreDuplicates: true })
      .select("*").maybeSingle();
    if (error) {
      logger.warn({ code: error.code }, "Could not append a signal outcome event");
      throw new SignalOutcomePersistenceError("Could not append the outcome observation.", error.code);
    }
    if (data) return eventFromRow(data as Row);
    const { data: existing, error: readError } = await this.client().from(SIGNAL_OUTCOME_EVENTS_TABLE)
      .select("*").eq("user_id", signal.userId).eq("signal_id", signal.id)
      .eq("idempotency_key", row.idempotency_key).maybeSingle();
    if (readError || !existing) {
      throw new SignalOutcomePersistenceError("Outcome retry could not confirm an idempotent event.", readError?.code ?? "write_unconfirmed");
    }
    return eventFromRow(existing as Row);
  }
}

export function isTerminalOutcome(classification: string, terminal: boolean): boolean {
  return terminal || ["target_reached", "stop_loss_reached", "expired", "ambiguous", "not_actionable"].includes(classification);
}
