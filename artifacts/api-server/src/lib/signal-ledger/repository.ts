import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AnalyzeMarketDataResponseContract,
  ListWorkspaceSignalsResponseContract,
  type SignalLedgerRecordContract,
  type SignalHistoryCursorPayloadContract as SignalHistoryCursor,
  type SignalDecisionContract,
} from "@workspace/api-zod";
import {
  AdminSupabaseConfigError,
  createAdminSupabaseClient,
} from "../admin-supabase";
import { logger } from "../logger";
import type { MarketDataAnalysisResult } from "../market-data/service";
import { encodeSignalHistoryCursor, InvalidSignalHistoryCursorError } from "./cursor";

export const SIGNAL_LEDGER_TABLE = "signal_ledger";

export interface SignalLedgerEntry {
  record: SignalLedgerRecordContract;
  analysis: MarketDataAnalysisResult;
  requestedSymbol: string;
}

export interface SignalLedgerPage {
  records: SignalLedgerRecordContract[];
  nextCursor: string | null;
}

export interface SignalLedgerListParams {
  direction?: SignalDecisionContract;
  limit?: number;
  cursor?: SignalHistoryCursor;
}

export interface SignalLedgerRepository {
  findByRequestId(userId: string, analysisRequestId: string): Promise<SignalLedgerEntry | null>;
  saveAnalysis(userId: string, analysisRequestId: string, analysis: MarketDataAnalysisResult): Promise<SignalLedgerEntry>;
  list(userId: string, params: SignalLedgerListParams): Promise<SignalLedgerPage>;
}

export class SignalLedgerPersistenceError extends Error {
  constructor(message: string, readonly causeCode?: string) {
    super(message);
    this.name = "SignalLedgerPersistenceError";
  }
}

type Row = Record<string, unknown>;

function parseDate(value: unknown): Date {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    throw new SignalLedgerPersistenceError("Signal history contains an invalid timestamp.", "invalid_timestamp");
  }
  return date;
}

function parseAnalysis(value: unknown): MarketDataAnalysisResult {
  try {
    const { historyPersistence: _ignored, ...snapshot } =
      value as Record<string, unknown>;
    return AnalyzeMarketDataResponseContract.omit({ historyPersistence: true }).parse(snapshot);
  } catch {
    throw new SignalLedgerPersistenceError("Signal history contains an invalid analysis snapshot.", "invalid_snapshot");
  }
}

function toEntry(row: Row): SignalLedgerEntry {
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
      record,
      analysis: parseAnalysis(row["analysis_snapshot"]),
      requestedSymbol: String(row["requested_symbol"]),
    };
  } catch (error) {
    if (error instanceof SignalLedgerPersistenceError) throw error;
    throw new SignalLedgerPersistenceError("Signal history contains an invalid record.", "invalid_record");
  }
}

function toInsert(
  userId: string,
  requestId: string,
  analysis: MarketDataAnalysisResult,
): Row {
  const signal = analysis.analysis.signal;
  const quoteTimestamp = analysis.quote?.timestamp ?? null;
  const sourceFingerprint = createHash("sha256").update(JSON.stringify({
    providerId: analysis.providerId,
    providerSymbol: analysis.providerSymbol,
    quoteTimestamp,
    sourceTimeframes: analysis.sourceTimeframes,
  })).digest("hex");
  const freshLive = analysis.dataMode === "live" &&
    analysis.freshness === "fresh" &&
    analysis.analysis.marketFreshness === "fresh";

  return {
    user_id: userId,
    analysis_request_id: requestId,
    requested_symbol: analysis.analysis.requestedSymbol,
    provider_id: "biquote",
    provider_symbol: analysis.providerSymbol,
    provider_exchange: analysis.providerExchange,
    decision: signal.decision,
    signal_status: signal.status,
    setup_timeframe: signal.setupTimeframe,
    generated_at: new Date(analysis.analysis.analysisTimestamp).toISOString(),
    data_mode: analysis.dataMode,
    freshness: analysis.freshness,
    quote_timestamp: quoteTimestamp == null ? null : new Date(quoteTimestamp).toISOString(),
    source_timeframes: analysis.sourceTimeframes,
    reference_price: analysis.quote?.price ?? null,
    entry_price: signal.entryPrice,
    entry_low: signal.entryLow,
    entry_high: signal.entryHigh,
    stop_loss: signal.stopLoss,
    targets: signal.targets,
    confluence_score: freshLive ? signal.confidence : null,
    confidence_explanation: signal.confidenceExplanation,
    source_fingerprint: sourceFingerprint,
    analysis_provenance: {
      providerId: analysis.providerId,
      providerName: analysis.providerName,
      dataMode: analysis.dataMode,
      freshness: analysis.freshness,
      analysisTimestamp: analysis.analysis.analysisTimestamp,
      sourceTimeframes: analysis.sourceTimeframes,
    },
    analysis_snapshot: analysis,
    warnings: analysis.warnings,
  };
}

export class SupabaseSignalLedgerRepository implements SignalLedgerRepository {
  constructor(
    private readonly provideClient: () => SupabaseClient = createAdminSupabaseClient,
  ) {}

  private client(): SupabaseClient {
    try {
      return this.provideClient();
    } catch (error) {
      if (error instanceof AdminSupabaseConfigError) {
        throw new SignalLedgerPersistenceError("Server-side Supabase is not configured for signal history.", "supabase_not_configured");
      }
      throw new SignalLedgerPersistenceError("Could not initialize signal-history storage.", "supabase_client_error");
    }
  }

  async findByRequestId(userId: string, analysisRequestId: string): Promise<SignalLedgerEntry | null> {
    const { data, error } = await this.client().from(SIGNAL_LEDGER_TABLE)
      .select("*")
      .eq("user_id", userId)
      .eq("analysis_request_id", analysisRequestId)
      .maybeSingle();
    if (error) {
      logger.warn({ code: error.code }, "Could not look up a signal-history idempotency key");
      throw new SignalLedgerPersistenceError("Could not read signal history.", error.code ?? "read_error");
    }
    return data ? toEntry(data as Row) : null;
  }

  async saveAnalysis(userId: string, analysisRequestId: string, analysis: MarketDataAnalysisResult): Promise<SignalLedgerEntry> {
    const { data, error } = await this.client().from(SIGNAL_LEDGER_TABLE)
      .upsert(toInsert(userId, analysisRequestId, analysis), {
        onConflict: "user_id,analysis_request_id",
        ignoreDuplicates: true,
      })
      .select("*")
      .maybeSingle();
    if (error) {
      logger.warn({ code: error.code }, "Could not persist a genuine Biquote signal");
      throw new SignalLedgerPersistenceError("Could not save signal history.", error.code ?? "write_error");
    }
    if (data) return toEntry(data as Row);
    const existing = await this.findByRequestId(userId, analysisRequestId);
    if (!existing) throw new SignalLedgerPersistenceError("Signal history could not confirm the idempotent write.", "write_unconfirmed");
    return existing;
  }

  async list(userId: string, params: SignalLedgerListParams): Promise<SignalLedgerPage> {
    const limit = params.limit ?? 25;
    const cursor = params.cursor;
    if (cursor && cursor.direction !== (params.direction ?? null)) {
      throw new InvalidSignalHistoryCursorError();
    }
    let query = this.client().from(SIGNAL_LEDGER_TABLE)
      .select("*")
      .eq("user_id", userId);
    if (params.direction) query = query.eq("decision", params.direction);
    if (cursor) {
      query = query.or(
        `generated_at.lt.${cursor.generated_at},and(generated_at.eq.${cursor.generated_at},id.lt.${cursor.id})`,
      );
    }
    const { data, error } = await query
      .order("generated_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit + 1);
    if (error) {
      logger.warn({ code: error.code }, "Could not list signal history");
      throw new SignalLedgerPersistenceError("Could not read signal history.", error.code ?? "list_error");
    }
    const rows = (data ?? []) as Row[];
    const pageRows = rows.slice(0, limit);
    const records = pageRows.map((row) => toEntry(row).record);
    const last = pageRows.at(-1);
    const nextCursor = rows.length > limit && last
      ? encodeSignalHistoryCursor({
        v: 1,
        generated_at: parseDate(last["generated_at"]).toISOString(),
        id: String(last["id"]),
        direction: params.direction ?? null,
      })
      : null;
    return { records, nextCursor };
  }
}
