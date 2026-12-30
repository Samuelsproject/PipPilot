import type {
  OutcomeCandle,
  PreviousSignalOutcome,
  SignalOutcomeCandidate,
  SignalOutcomeEvaluation,
  SignalOutcomeMarketSnapshot,
} from "./types";

export const SIGNAL_OUTCOME_RULE = "ohlc-level-touch-v1";

export const TIMEFRAME_INTERVAL_MS: Record<SignalOutcomeCandidate["setupTimeframe"], number> = {
  "30M": 30 * 60_000,
  "1H": 60 * 60_000,
  "4H": 4 * 60 * 60_000,
  "1D": 24 * 60 * 60_000,
};

function isPositive(value: number | null): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}

function empty(
  classification: SignalOutcomeEvaluation["classification"],
  terminal: boolean,
  summary: string,
  dataMode: SignalOutcomeEvaluation["dataMode"],
  freshness: SignalOutcomeEvaluation["freshness"],
  now: number,
  details: Record<string, unknown> = {},
): SignalOutcomeEvaluation {
  return {
    classification,
    terminal,
    summary,
    sourceTimestamp: null,
    observedAt: null,
    observedPrice: null,
    candleHigh: null,
    candleLow: null,
    candleComplete: null,
    dataMode,
    freshness,
    details: { ...details, evaluatedAt: new Date(now).toISOString() },
  };
}

function isValidCandle(candle: OutcomeCandle): boolean {
  return Number.isSafeInteger(candle.timestamp) &&
    candle.timestamp > 0 &&
    [candle.open, candle.high, candle.low, candle.close].every(isPositive) &&
    candle.low <= Math.min(candle.open, candle.close) &&
    candle.high >= Math.max(candle.open, candle.close) &&
    candle.high >= candle.low;
}

function touchesEntry(candle: OutcomeCandle, signal: SignalOutcomeCandidate): boolean {
  const low = signal.entryLow ?? signal.entryPrice;
  const high = signal.entryHigh ?? signal.entryPrice;
  return isPositive(low) && isPositive(high) &&
    candle.low <= Math.max(low, high) &&
    candle.high >= Math.min(low, high);
}

function touchedLevels(candle: OutcomeCandle, signal: SignalOutcomeCandidate) {
  const buy = signal.decision === "BUY";
  const sortedTargets = [...signal.targets].sort((a, b) =>
    buy ? a.price - b.price : b.price - a.price,
  );
  const target = sortedTargets.find((item) =>
    buy ? candle.high >= item.price : candle.low <= item.price,
  ) ?? null;
  const stop = isPositive(signal.stopLoss) &&
    (buy ? candle.low <= signal.stopLoss : candle.high >= signal.stopLoss);
  return { target, stop };
}

function candleResult(
  candle: OutcomeCandle,
  signal: SignalOutcomeCandidate,
  snapshot: SignalOutcomeMarketSnapshot,
  now: number,
  classification: SignalOutcomeEvaluation["classification"],
  terminal: boolean,
  summary: string,
  details: Record<string, unknown>,
): SignalOutcomeEvaluation {
  const interval = TIMEFRAME_INTERVAL_MS[signal.setupTimeframe];
  return {
    classification,
    terminal,
    summary,
    sourceTimestamp: new Date(candle.timestamp).toISOString(),
    observedAt: new Date(candle.timestamp + interval).toISOString(),
    observedPrice: candle.close,
    candleHigh: candle.high,
    candleLow: candle.low,
    candleComplete: candle.complete,
    dataMode: snapshot.dataMode,
    freshness: snapshot.freshness,
    details: { ...details, evaluatedAt: new Date(now).toISOString() },
  };
}

/**
 * Evaluates up to two complete Biquote candles, beginning with the first
 * candle whose open timestamp is at or after signal generation. Results are
 * theoretical OHLC touches, never evidence of broker execution.
 */
export function evaluateSignalOutcome(
  signal: SignalOutcomeCandidate,
  snapshot: SignalOutcomeMarketSnapshot | null,
  now: number,
  previous: PreviousSignalOutcome | null = null,
): SignalOutcomeEvaluation | null {
  const generatedAt = Date.parse(signal.generatedAt.toISOString());
  const signalExpiry = signal.expiresAt;
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(generatedAt) ||
    generatedAt <= 0 ||
    signalExpiry == null ||
    !Number.isFinite(signalExpiry) ||
    signalExpiry <= generatedAt
  ) {
    return empty("not_actionable", true, "The signal lacks a valid generation or expiry time; no outcome was inferred.", "unavailable", "unavailable", now, { reason: "invalid_signal_timestamps" });
  }
  if (previous?.terminal) return null;

  const interval = TIMEFRAME_INTERVAL_MS[signal.setupTimeframe];
  const firstCandleAt = Math.ceil(generatedAt / interval) * interval;
  const deadline = Math.min(signalExpiry, firstCandleAt + interval * 2);
  const actionable = signal.decision !== "NO_TRADE" &&
    signal.status === "valid" &&
    signal.providerId === "biquote" &&
    signal.dataMode === "live" &&
    signal.freshness === "fresh" &&
    signal.sourceTimeframes.length === 4 &&
    signal.sourceTimeframes.every((item) => item.dataStatus === "available") &&
    isPositive(signal.entryPrice) &&
    isPositive(signal.stopLoss) &&
    signal.targets.length > 0 &&
    signal.targets.every((item) => isPositive(item.price));
  if (!actionable) {
    return empty(
      "not_actionable",
      true,
      signal.decision === "NO_TRADE"
        ? "NO_TRADE is not a trade outcome and is excluded from outcome statistics."
        : "The original signal was not a complete, fresh, live actionable Biquote setup.",
      signal.dataMode,
      signal.freshness,
      now,
      { reason: signal.decision === "NO_TRADE" ? "no_trade" : "signal_not_actionable" },
    );
  }

  if (!snapshot) {
    const expired = now >= deadline;
    return empty(
      expired ? "insufficient_data" : "provider_unavailable",
      expired,
      expired
        ? "The monitoring window ended without enough genuine market data to establish an outcome."
        : "Biquote could not provide an observation; no outcome was inferred.",
      "unavailable",
      "unavailable",
      now,
      { reason: "provider_unavailable" },
    );
  }

  if (
    snapshot.providerId !== "biquote" ||
    snapshot.providerSymbol.toUpperCase() !== signal.providerSymbol?.toUpperCase() ||
    snapshot.timeframe !== signal.setupTimeframe
  ) {
    return empty("insufficient_data", now >= deadline, "Biquote symbol or timeframe provenance did not match the saved signal.", snapshot.dataMode, "unavailable", now, { reason: "provenance_mismatch" });
  }
  if (!Number.isFinite(snapshot.fetchedAt) || snapshot.fetchedAt > now + 30_000) {
    return empty("insufficient_data", now >= deadline, "The Biquote observation timestamp is invalid or in the future.", snapshot.dataMode, "unavailable", now, { reason: "invalid_observation_timestamp" });
  }

  const latest = snapshot.candles.reduce<OutcomeCandle | null>(
    (result, candle) => !result || candle.timestamp > result.timestamp ? candle : result,
    null,
  );
  const lastClose = latest ? latest.timestamp + interval : null;
  const sourceFresh = lastClose != null &&
    now >= lastClose - 30_000 &&
    now - lastClose <= interval * 2;
  if (snapshot.dataMode !== "live" || snapshot.freshness !== "fresh" || !sourceFresh) {
    return empty(
      "insufficient_data",
      now >= deadline,
      "The Biquote observation is delayed, stale, or not yet complete; no price-level outcome was asserted.",
      snapshot.dataMode,
      sourceFresh ? snapshot.freshness : "stale",
      now,
      { reason: snapshot.dataMode !== "live" ? "delayed_feed" : "stale_or_incomplete_candles" },
    );
  }

  const unique = new Map<number, OutcomeCandle>();
  for (const candle of snapshot.candles) {
    if (!isValidCandle(candle)) {
      return empty("insufficient_data", now >= deadline, "Biquote returned an invalid candle; no level outcome was inferred.", snapshot.dataMode, "unavailable", now, { reason: "invalid_candle" });
    }
    const prior = unique.get(candle.timestamp);
    if (prior && (
      prior.open !== candle.open ||
      prior.high !== candle.high ||
      prior.low !== candle.low ||
      prior.close !== candle.close
    )) {
      return empty("ambiguous", true, "Biquote returned conflicting values for one candle time; evaluation stopped.", snapshot.dataMode, "unavailable", now, { reason: "conflicting_duplicate_candle" });
    }
    unique.set(candle.timestamp, candle);
  }

  const priorTimestampValue = previous?.sourceTimestamp ??
    (typeof previous?.details["lastSourceTimestamp"] === "string"
      ? previous.details["lastSourceTimestamp"]
      : null);
  const priorTimestamp = priorTimestampValue ? Date.parse(priorTimestampValue) : NaN;
  const firstExpected = Number.isFinite(priorTimestamp)
    ? priorTimestamp + interval
    : firstCandleAt;
  const windowEnd = firstCandleAt + interval * 2;
  const windowCandles = [...unique.values()].filter((candle) =>
    candle.timestamp >= firstCandleAt &&
    candle.timestamp < windowEnd &&
    candle.timestamp < deadline
  );
  if (windowCandles.some((candle) =>
    candle.timestamp + interval <= now && !candle.complete,
  )) {
    return empty("insufficient_data", now >= deadline, "An incomplete candle is present in the monitoring window; no touch was inferred.", snapshot.dataMode, "stale", now, { reason: "incomplete_candle" });
  }
  const eligible = windowCandles
    .filter((candle) =>
      candle.complete &&
      candle.timestamp >= firstExpected &&
      candle.timestamp + interval <= now &&
      candle.timestamp + interval <= deadline,
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  let expected = firstExpected;
  let entered = previous?.details["entryReached"] === true;
  for (const candle of eligible) {
    if (candle.timestamp !== expected) {
      return candleResult(candle, signal, snapshot, now, "insufficient_data", now >= deadline, "A gap in complete Biquote candles prevents a reliable outcome determination.", { reason: "candle_gap", expectedTimestamp: new Date(expected).toISOString() });
    }
    expected += interval;
    const entryTouched = touchesEntry(candle, signal);
    const levels = touchedLevels(candle, signal);
    if (!entered && entryTouched) {
      if (levels.target || levels.stop) {
        return candleResult(candle, signal, snapshot, now, "ambiguous", true, "Entry and an outcome level were inside the same unresolved candle.", { reason: "entry_and_level_same_candle", entryReached: true });
      }
      entered = true;
      continue;
    }
    if (entered) {
      if (levels.target && levels.stop) {
        return candleResult(candle, signal, snapshot, now, "ambiguous", true, "Both target and stop-loss were touched in one unresolved candle.", { reason: "target_and_stop_same_candle", target: levels.target.label, entryReached: true });
      }
      if (levels.stop) {
        return candleResult(candle, signal, snapshot, now, "stop_loss_reached", true, "A complete Biquote candle touched the original stop-loss after entry activation; execution is not verified.", { reason: "stop_loss_touch", levelPrice: signal.stopLoss, entryReached: true });
      }
      if (levels.target) {
        return candleResult(candle, signal, snapshot, now, "target_reached", true, `A complete Biquote candle touched ${levels.target.label} after entry activation; execution is not verified.`, { reason: "target_touch", levelPrice: levels.target.price, target: levels.target.label, entryReached: true });
      }
    }
  }

  const crossesExpiry = expected < deadline && expected + interval > deadline;
  if (crossesExpiry) {
    const boundaryCandle = windowCandles.find((candle) =>
      candle.timestamp === expected &&
      candle.timestamp < deadline &&
      candle.timestamp + interval > deadline,
    );
    if (!boundaryCandle || !boundaryCandle.complete || boundaryCandle.timestamp + interval > now) {
      if (now >= deadline) {
        return empty(
          "insufficient_data",
          true,
          "The candle spanning signal expiry is unavailable or incomplete; no expiry outcome was inferred.",
          snapshot.dataMode,
          "unavailable",
          now,
          { reason: "expiry_boundary_candle_unavailable", entryReached: entered },
        );
      }
      return null;
    }

    const entryTouched = touchesEntry(boundaryCandle, signal);
    const levels = touchedLevels(boundaryCandle, signal);
    if (entryTouched || levels.target || levels.stop) {
      return empty(
        "ambiguous",
        true,
        "A complete candle crossed signal expiry while touching an entry or outcome level; OHLC data cannot establish when the touch occurred.",
        snapshot.dataMode,
        snapshot.freshness,
        now,
        {
          reason: "expiry_inside_candle",
          entryReached: entered,
          entryTouched,
          targetTouched: levels.target?.label ?? null,
          stopLossTouched: levels.stop,
        },
      );
    }

    return empty(
      entered ? "expired" : "not_actionable",
      true,
      entered
        ? "The signal expired without a relevant level touch in the expiry-spanning candle."
        : "The signal expired before its original entry range was reached.",
      snapshot.dataMode,
      snapshot.freshness,
      now,
      { reason: entered ? "expired_without_level_touch" : "expired_before_entry", entryReached: entered },
    );
  }

  if (!eligible.length) {
    if (now >= deadline) {
      return empty("insufficient_data", true, "The monitoring window ended without complete post-generation Biquote candles.", snapshot.dataMode, snapshot.freshness, now, { reason: "no_post_signal_candles" });
    }
    return null;
  }

  const last = eligible.at(-1)!;
  if (now >= deadline) {
    return candleResult(last, signal, snapshot, now, entered ? "expired" : "not_actionable", true, entered
      ? "The two-candle monitoring window ended without a verified target or stop touch."
      : "The two-candle monitoring window ended before the original entry range was reached.", { reason: entered ? "expired_without_level_touch" : "expired_before_entry", entryReached: entered });
  }
  return candleResult(last, signal, snapshot, now, "monitoring", false, entered
    ? "Monitoring continues; no target or stop-loss touch has been observed."
    : "Monitoring continues while the original entry range has not been reached.", { reason: "no_terminal_level_touch", entryReached: entered });
}
