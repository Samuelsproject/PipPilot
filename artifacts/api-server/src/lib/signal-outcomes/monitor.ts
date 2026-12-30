import { logger } from "../logger";
import { evaluateSignalOutcome } from "./evaluator";
import { SignalOutcomeMarketDataError, type SignalOutcomeMarketSource } from "./biquote-source";
import { isTerminalOutcome, type SignalOutcomeRepository } from "./repository";
import type { PreviousSignalOutcome } from "./types";

export interface SignalOutcomeMonitorRun {
  scanned: number;
  appended: number;
  skippedTerminal: number;
  waitingForNextCandle: number;
  providerFailures: number;
  invalidDataFailures: number;
  recordFailures: number;
}

function previousFromEvent(
  event: Awaited<ReturnType<SignalOutcomeRepository["getLatest"]>>,
): PreviousSignalOutcome | null {
  if (!event) return null;
  return {
    classification: event.classification,
    terminal: event.terminal,
    sourceTimestamp: event.sourceTimestamp?.toISOString() ?? null,
    details: event.details,
  };
}

export async function runSignalOutcomeMonitor(
  repository: SignalOutcomeRepository,
  marketSource: SignalOutcomeMarketSource,
  options: { pageSize?: number; now?: () => number } = {},
): Promise<SignalOutcomeMonitorRun> {
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 50));
  const now = options.now ?? Date.now;
  const result: SignalOutcomeMonitorRun = {
    scanned: 0,
    appended: 0,
    skippedTerminal: 0,
    waitingForNextCandle: 0,
    providerFailures: 0,
    invalidDataFailures: 0,
    recordFailures: 0,
  };
  let after: { generatedAt: string; id: string } | null = null;

  for (;;) {
    const page = await repository.listMonitoringPage(after, pageSize);
    for (const signal of page.signals) {
      result.scanned += 1;
      try {
        const previous = previousFromEvent(await repository.getLatest(signal.userId, signal.id));
        if (previous && isTerminalOutcome(previous.classification, previous.terminal)) {
          result.skippedTerminal += 1;
          continue;
        }
        const eligibility = evaluateSignalOutcome(signal, null, now(), previous);
        if (eligibility?.classification === "not_actionable") {
          await repository.appendEvent(signal, eligibility);
          result.appended += 1;
          continue;
        }

        let evaluation;
        try {
          const snapshot = await marketSource.observe(signal);
          evaluation = evaluateSignalOutcome(signal, snapshot, now(), previous);
        } catch (error) {
          const base = evaluateSignalOutcome(signal, null, now(), previous);
          if (!base) {
            result.skippedTerminal += 1;
            continue;
          }
          const invalid = error instanceof SignalOutcomeMarketDataError &&
            error.kind === "invalid_data";
          if (invalid) result.invalidDataFailures += 1;
          else result.providerFailures += 1;
          evaluation = {
            ...base,
            classification: invalid ? "insufficient_data" as const : base.classification,
            terminal: invalid
              ? base.terminal || now() >= (signal.expiresAt ?? Number.POSITIVE_INFINITY)
              : base.terminal,
            summary: invalid
              ? "Biquote data failed provenance or validity checks; no outcome was inferred."
              : base.summary,
            dataMode: "unavailable" as const,
            freshness: "unavailable" as const,
            details: {
              ...base.details,
              reason: invalid ? "invalid_provider_data" : "provider_unavailable",
              entryReached: previous?.details["entryReached"] === true,
              lastSourceTimestamp: previous?.sourceTimestamp ??
                previous?.details["lastSourceTimestamp"] ?? null,
            },
          };
        }
        if (!evaluation) {
          result.waitingForNextCandle += 1;
          continue;
        }
        await repository.appendEvent(signal, evaluation);
        result.appended += 1;
      } catch (error) {
        result.recordFailures += 1;
        logger.warn(
          { signalId: signal.id, errorType: error instanceof Error ? error.name : "unknown" },
          "Could not process one signal outcome; continuing with the remaining signals",
        );
      }
    }
    if (!page.nextCursor) break;
    after = page.nextCursor;
  }
  return result;
}
