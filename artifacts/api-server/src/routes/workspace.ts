import { Router, type IRouter, type RequestHandler, type Response } from "express";
import {
  AnalyzeTradingBody,
  AnalyzeTradingResponse,
  GetWorkspaceMarketSnapshotParams,
  GetMarketDataStatusResponse,
  GetWorkspaceAccessResponse,
  GetWorkspaceMarketSnapshotResponse,
  AnalyzeMarketDataBodyContract,
  AnalyzeMarketDataResponseContract,
  ListWorkspaceSignalsQueryParamsContract,
  ListWorkspaceSignalsResponseContract,
  ListWorkspaceSignalOutcomeEventsQueryParamsContract,
  ListLatestWorkspaceSignalOutcomesQueryParamsContract,
  GetWorkspaceSignalOutcomeEventQueryParamsContract,
  SignalOutcomeHistoryResponseContract,
  SignalOutcomeLatestBatchResponseContract,
  SignalOutcomeEventResponseContract,
  SignalOutcomeStatsResponseContract,
  type SignalHistoryCursorPayloadContract,
  type SignalOutcomeCursorPayloadContract,
} from "@workspace/api-zod";
import { createRequireApprovedMembership } from "../middlewares/require-membership";
import type { MembershipClientProvider } from "../middlewares/require-membership";
import { createUserRateLimit } from "../middlewares/user-rate-limit";
import { analyzeTrading, TradingInputError } from "../lib/trading-analysis";
import {
  SignalLedgerPersistenceError,
  SupabaseSignalLedgerRepository,
  type SignalLedgerRepository,
} from "../lib/signal-ledger/repository";
import {
  decodeSignalHistoryCursor,
  InvalidSignalHistoryCursorError,
} from "../lib/signal-ledger/cursor";
import {
  SupabaseSignalOutcomeRepository,
  type SignalOutcomeRepository,
} from "../lib/signal-outcomes/repository";
import { decodeSignalOutcomeCursor } from "../lib/signal-outcomes/cursor";
import { BiquoteSignalOutcomeMarketSource } from "../lib/signal-outcomes/biquote-source";
import { runSignalOutcomeMonitor } from "../lib/signal-outcomes/monitor";
import {
  createDefaultMarketDataService,
  MarketDataService,
  MarketDataServiceError,
} from "../lib/market-data/service";
import {
  BiquoteDisplayService,
  defaultBiquoteDisplayService,
} from "../lib/market-data/biquote-display-service";
import { sendProviderError } from "./public-market-data";
import { MarketDataProviderError } from "../lib/market-data/types";

const defaultMarketDataService = createDefaultMarketDataService();
const defaultSignalLedgerRepository = new SupabaseSignalLedgerRepository();
const defaultSignalOutcomeRepository = new SupabaseSignalOutcomeRepository();

export interface WorkspaceRateLimitOverrides {
  localAnalysis?: number;
  providerAnalysis?: number;
  signalHistory?: number;
  outcomes?: number;
}

const OUTCOME_DISCLAIMER =
  "Theoretical Biquote candle touches only; broker execution and realized P&L are not available.";

function sendOutcomeUnavailable(res: Response): void {
  res.status(503).json({
    code: "OUTCOME_UNAVAILABLE",
    error: "Signal outcome history is temporarily unavailable.",
  });
}

function outcomeDefaultStatus(signal: {
  decision: "BUY" | "SELL" | "NO_TRADE";
  status: "valid" | "stale" | "expired" | "invalidated" | "unavailable";
  dataMode: "live" | "delayed" | "unavailable";
  freshness: "fresh" | "stale" | "unavailable";
  sourceTimeframes: Array<{ dataStatus: string }>;
}): "monitoring" | "not_actionable" {
  return signal.decision !== "NO_TRADE" &&
    signal.status === "valid" &&
    signal.dataMode === "live" &&
    signal.freshness === "fresh" &&
    signal.sourceTimeframes.length === 4 &&
    signal.sourceTimeframes.every((item) => item.dataStatus === "available")
    ? "monitoring"
    : "not_actionable";
}

export function createWorkspaceRouter(
  provideClient?: MembershipClientProvider,
  marketDataService: MarketDataService = defaultMarketDataService,
  displayService: BiquoteDisplayService = defaultBiquoteDisplayService,
  signalLedgerRepository: SignalLedgerRepository = defaultSignalLedgerRepository,
  signalOutcomeRepository: SignalOutcomeRepository = defaultSignalOutcomeRepository,
  rateLimitOverrides: WorkspaceRateLimitOverrides = {},
): IRouter {
  const router: IRouter = Router();
  const rateLimit = (scope: string, configured: number | undefined, fallback: number) =>
    createUserRateLimit({ scope, maxRequests: configured ?? fallback });
  const outcomeRateLimit = rateLimit("workspace-signal-outcomes", rateLimitOverrides.outcomes, 60);
  const noStoreMemberSignalResponse: RequestHandler = (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  };

  // Set this before the membership gate so auth and validation errors are no-store too.
  router.use("/workspace/signals", noStoreMemberSignalResponse);
  router.use("/workspace/signal-outcomes", noStoreMemberSignalResponse);
  // Keep all workspace data APIs under this prefix so they inherit this gate.
  router.use(
    "/workspace",
    createRequireApprovedMembership(provideClient),
  );

  router.get(
    "/workspace/access",
    (req, res): void => {
      const userId = req.membershipUser?.id;
      if (!userId) {
        res.status(401).json({
          code: "INVALID_TOKEN",
          error: "The authenticated workspace member could not be verified.",
        });
        return;
      }

      res.json(
        GetWorkspaceAccessResponse.parse({
          userId,
          membershipStatus: "active",
        }),
      );
    },
  );

  router.post(
    "/workspace/trading/analyze",
    rateLimit("workspace-local-analysis", rateLimitOverrides.localAnalysis, 30),
    (req, res): void => {
    const parsed = AnalyzeTradingBody.safeParse(req.body);
    if (!parsed.success) {
      req.log?.warn({ errors: parsed.error.issues.length }, "Rejected invalid trading analysis input");
      res.status(400).json({ error: "Symbol or candle data is invalid." });
      return;
    }

    try {
      res.json(AnalyzeTradingResponse.parse(analyzeTrading(parsed.data)));
    } catch (error) {
      if (error instanceof TradingInputError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
    },
  );

  router.get("/workspace/market-data/status", (_req, res): void => {
    res.json(GetMarketDataStatusResponse.parse(marketDataService.getStatus()));
  });

  router.get(
    "/workspace/market-data/snapshot/:symbol",
    async (req, res): Promise<void> => {
      const params = GetWorkspaceMarketSnapshotParams.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({
          code: "SYMBOL_UNSUPPORTED",
          error: "Enter a supported market symbol.",
          retryAfterSeconds: null,
        });
        return;
      }
      const userId = req.membershipUser?.id;
      if (!userId) {
        res.status(401).json({
          code: "INVALID_TOKEN",
          error: "The authenticated workspace member could not be verified.",
        });
        return;
      }

      res.set("Cache-Control", "no-store");
      try {
        const snapshot = await displayService.getSnapshot(
          params.data.symbol,
          `member:${userId}`,
          "member",
        );
        res.json(GetWorkspaceMarketSnapshotResponse.parse(snapshot));
      } catch (error) {
        req.log?.warn(
          { providerCode: error instanceof MarketDataProviderError ? error.kind : "unexpected" },
          "Workspace Biquote snapshot request was not completed",
        );
        sendProviderError(res, error);
      }
    },
  );

  router.post(
    "/workspace/market-data/analyze",
    rateLimit("workspace-provider-analysis", rateLimitOverrides.providerAnalysis, 6),
    async (req, res): Promise<void> => {
      const parsed = AnalyzeMarketDataBodyContract.safeParse(req.body);
      if (!parsed.success) {
        req.log?.warn({ errors: parsed.error.issues.length }, "Rejected invalid provider-backed analysis input");
        res.status(400).json({
          code: "INVALID_REQUEST",
          error: "Analysis request is invalid. Provide a supported symbol and a valid request ID.",
          retryAfterSeconds: null,
        });
        return;
      }
      const userId = req.membershipUser?.id;
      if (!userId) {
        res.status(401).json({
          code: "INVALID_TOKEN",
          error: "The authenticated workspace member could not be verified.",
        });
        return;
      }

      const requestId = parsed.data.analysisRequestId;
      const normalizedSymbol = parsed.data.symbol.trim().toUpperCase();
      try {
        let existing = null;
        if (marketDataService.getStatus().providerId === "biquote") {
          try {
            existing = await signalLedgerRepository.findByRequestId(userId, requestId);
          } catch (error) {
            req.log?.warn(
              { errorType: error instanceof Error ? error.name : "unknown" },
              "Signal-history idempotency lookup failed; provider analysis will continue",
            );
          }
        }
        if (existing) {
          if (existing.requestedSymbol.trim().toUpperCase() !== normalizedSymbol) {
            res.status(409).json({
              code: "IDEMPOTENCY_CONFLICT",
              error: "Reuse an analysis request ID only for retries of the same instrument.",
              retryAfterSeconds: null,
            });
            return;
          }
          res.json(AnalyzeMarketDataResponseContract.parse({
            ...existing.analysis,
            historyPersistence: {
              status: "saved",
              signalRecordId: existing.record.id,
              reason: "saved",
            },
          }));
          return;
        }

        const result = await marketDataService.analyze(parsed.data.symbol, userId);
        if (result.providerId !== "biquote") {
          res.json(AnalyzeMarketDataResponseContract.parse({
            ...result,
            historyPersistence: {
              status: "not_applicable",
              signalRecordId: null,
              reason: "provider_not_eligible",
            },
          }));
          return;
        }
        const hasSourceData = result.quote !== null ||
          result.sourceTimeframes.some((item) => item.candleCount > 0);
        if (!hasSourceData) {
          res.json(AnalyzeMarketDataResponseContract.parse({
            ...result,
            historyPersistence: {
              status: "not_applicable",
              signalRecordId: null,
              reason: "source_data_unavailable",
            },
          }));
          return;
        }
        try {
          const saved = await signalLedgerRepository.saveAnalysis(userId, requestId, result);
          if (saved.requestedSymbol.trim().toUpperCase() !== normalizedSymbol) {
            res.status(409).json({
              code: "IDEMPOTENCY_CONFLICT",
              error: "Reuse an analysis request ID only for retries of the same instrument.",
              retryAfterSeconds: null,
            });
            return;
          }
          res.json(AnalyzeMarketDataResponseContract.parse({
            ...saved.analysis,
            historyPersistence: {
              status: "saved",
              signalRecordId: saved.record.id,
              reason: "saved",
            },
          }));
        } catch {
          req.log?.warn("Biquote analysis succeeded, but signal-history persistence failed");
          res.json(AnalyzeMarketDataResponseContract.parse({
            ...result,
            warnings: [
              ...result.warnings,
              "Analysis completed, but this result could not be saved to Signal History.",
            ],
            historyPersistence: {
              status: "not_saved",
              signalRecordId: null,
              reason: "persistence_failed",
            },
          }));
        }
      } catch (error) {
        if (error instanceof MarketDataServiceError) {
          req.log?.warn(
            { providerCode: error.logCode, status: error.statusCode },
            "Market-data analysis request was not completed",
          );
          res.status(error.statusCode).json(error.response);
          return;
        }
        req.log?.error(
          { errorType: error instanceof Error ? error.name : "unknown" },
          "Unexpected market-data processing failure",
        );
        res.status(503).json({
          code: "PROVIDER_UNAVAILABLE",
          error: "Market data is temporarily unavailable. No signal was generated.",
          retryAfterSeconds: null,
        });
      }
    },
  );

  router.get(
    "/workspace/signals",
    rateLimit("workspace-signal-history", rateLimitOverrides.signalHistory, 60),
    async (req, res): Promise<void> => {
      const parsed = ListWorkspaceSignalsQueryParamsContract.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({
          code: "INVALID_QUERY",
          error: "Use a supported direction, limit, and cursor.",
        });
        return;
      }
      let cursor: SignalHistoryCursorPayloadContract | undefined;
      if (parsed.data.cursor) {
        try {
          cursor = decodeSignalHistoryCursor(parsed.data.cursor);
          if (cursor.direction !== (parsed.data.direction ?? null)) {
            throw new InvalidSignalHistoryCursorError();
          }
        } catch {
          res.status(400).json({
            code: "INVALID_QUERY",
            error: "The signal history cursor is malformed or does not match its direction filter.",
          });
          return;
        }
      }
      const userId = req.membershipUser?.id;
      if (!userId) {
        res.status(401).json({
          code: "INVALID_TOKEN",
          error: "The authenticated workspace member could not be verified.",
        });
        return;
      }
      try {
        const page = await signalLedgerRepository.list(userId, {
          ...(parsed.data.direction ? { direction: parsed.data.direction } : {}),
          limit: parsed.data.limit,
          ...(cursor ? { cursor } : {}),
        });
        res.json(ListWorkspaceSignalsResponseContract.parse({
          records: page.records,
          limit: parsed.data.limit,
          nextCursor: page.nextCursor,
        }));
      } catch (error) {
        req.log?.warn(
          { code: error instanceof SignalLedgerPersistenceError ? error.causeCode : "unexpected" },
          "Signal history storage is unavailable",
        );
        res.status(503).json({
          code: "HISTORY_UNAVAILABLE",
          error: "Signal History is temporarily unavailable.",
        });
      }
    },
  );

  router.get(
    "/workspace/signal-outcomes/events",
    outcomeRateLimit,
    async (req, res): Promise<void> => {
      const parsed = ListWorkspaceSignalOutcomeEventsQueryParamsContract.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_QUERY", error: "Use a valid signal ID, page size, and cursor." });
        return;
      }
      const userId = req.membershipUser?.id;
      if (!userId) {
        res.status(401).json({ code: "INVALID_TOKEN", error: "The authenticated workspace member could not be verified." });
        return;
      }
      let cursor: SignalOutcomeCursorPayloadContract | undefined;
      if (parsed.data.cursor) {
        try {
          cursor = decodeSignalOutcomeCursor(parsed.data.cursor, parsed.data.signalId);
        } catch {
          res.status(400).json({ code: "INVALID_QUERY", error: "The outcome cursor is malformed or belongs to another signal." });
          return;
        }
      }
      try {
        const page = await signalOutcomeRepository.listEvents(
          userId,
          parsed.data.signalId,
          parsed.data.limit,
          cursor,
        );
        if (!page) {
          res.status(404).json({ code: "SIGNAL_NOT_FOUND", error: "The requested signal was not found for this member." });
          return;
        }
        res.json(SignalOutcomeHistoryResponseContract.parse({
          events: page.events,
          limit: parsed.data.limit,
          nextCursor: page.nextCursor,
        }));
      } catch (error) {
        req.log?.warn({ errorType: error instanceof Error ? error.name : "unknown" }, "Signal outcome event history is unavailable");
        sendOutcomeUnavailable(res);
      }
    },
  );

  router.get(
    "/workspace/signal-outcomes/latest",
    outcomeRateLimit,
    async (req, res): Promise<void> => {
      const parsed = ListLatestWorkspaceSignalOutcomesQueryParamsContract.safeParse(req.query);
      const rawIds = parsed.success ? parsed.data.signalIds.split(",") : [];
      const ids = [...new Set(rawIds)];
      if (
        !parsed.success ||
        ids.length < 1 ||
        ids.length > 50 ||
        ids.length !== rawIds.length ||
        ids.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
      ) {
        res.status(400).json({ code: "INVALID_QUERY", error: "Provide one to fifty distinct valid signal IDs." });
        return;
      }
      const userId = req.membershipUser?.id;
      if (!userId) {
        res.status(401).json({ code: "INVALID_TOKEN", error: "The authenticated workspace member could not be verified." });
        return;
      }
      try {
        const signals = await signalOutcomeRepository.getSignals(userId, ids);
        if (!signals) {
          res.status(404).json({ code: "SIGNAL_NOT_FOUND", error: "One or more requested signals were not found for this member." });
          return;
        }
        const events = await signalOutcomeRepository.getLatestMany(userId, ids);
        if (!events) {
          res.status(404).json({ code: "SIGNAL_NOT_FOUND", error: "One or more requested signals were not found for this member." });
          return;
        }
        res.json(SignalOutcomeLatestBatchResponseContract.parse({
          records: ids.map((signalId) => {
            const event = events.get(signalId) ?? null;
            return {
              signalId,
              theoreticalStatus: event?.classification ?? outcomeDefaultStatus(signals.get(signalId)!),
              event,
            };
          }),
          executionDataAvailable: false,
          disclaimer: OUTCOME_DISCLAIMER,
        }));
      } catch (error) {
        req.log?.warn({ errorType: error instanceof Error ? error.name : "unknown" }, "Latest signal outcomes are unavailable");
        sendOutcomeUnavailable(res);
      }
    },
  );

  router.get(
    "/workspace/signal-outcomes/event",
    outcomeRateLimit,
    async (req, res): Promise<void> => {
      const parsed = GetWorkspaceSignalOutcomeEventQueryParamsContract.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_QUERY", error: "Provide a valid signal and event ID." });
        return;
      }
      const userId = req.membershipUser?.id;
      if (!userId) {
        res.status(401).json({ code: "INVALID_TOKEN", error: "The authenticated workspace member could not be verified." });
        return;
      }
      try {
        const event = await signalOutcomeRepository.getEvent(userId, parsed.data.signalId, parsed.data.eventId);
        if (!event) {
          res.status(404).json({ code: "SIGNAL_NOT_FOUND", error: "The requested outcome event was not found for this member." });
          return;
        }
        res.json(SignalOutcomeEventResponseContract.parse({
          event,
          executionDataAvailable: false,
          disclaimer: OUTCOME_DISCLAIMER,
        }));
      } catch (error) {
        req.log?.warn({ errorType: error instanceof Error ? error.name : "unknown" }, "Signal outcome detail is unavailable");
        sendOutcomeUnavailable(res);
      }
    },
  );

  router.get(
    "/workspace/signal-outcomes/stats",
    outcomeRateLimit,
    async (req, res): Promise<void> => {
      const userId = req.membershipUser?.id;
      if (!userId) {
        res.status(401).json({ code: "INVALID_TOKEN", error: "The authenticated workspace member could not be verified." });
        return;
      }
      try {
        res.json(SignalOutcomeStatsResponseContract.parse(await signalOutcomeRepository.getStats(userId)));
      } catch (error) {
        req.log?.warn({ errorType: error instanceof Error ? error.name : "unknown" }, "Signal outcome statistics are unavailable");
        sendOutcomeUnavailable(res);
      }
    },
  );

  return router;
}

export default createWorkspaceRouter();
