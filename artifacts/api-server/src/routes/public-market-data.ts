import { Router, type IRouter, type Response } from "express";
import { GetLandingMarketSnapshotParams } from "@workspace/api-zod";
import { MarketDataProviderError } from "../lib/market-data/types";

const LANDING_SYMBOLS = new Set(["XAUUSD", "EURUSD", "US30"]);
const REQUEST_WINDOW_MS = 60_000;
const REQUEST_LIMIT = 60;
const MAX_CALLER_ENTRIES = 10_000;

export function sendProviderError(
  res: Response,
  error: unknown,
): void {
  if (!(error instanceof MarketDataProviderError)) {
    res.status(503).json({
      code: "PROVIDER_UNAVAILABLE",
      error: "Market data is temporarily unavailable.",
      retryAfterSeconds: null,
    });
    return;
  }

  const status = error.kind === "unsupported_symbol"
    ? 400
    : error.kind === "timeout"
      ? 504
      : error.kind === "rate_limited"
        ? 429
        : 503;
  const code = error.kind === "unsupported_symbol"
    ? "SYMBOL_UNSUPPORTED"
    : error.kind === "timeout"
      ? "PROVIDER_TIMEOUT"
      : error.kind === "rate_limited"
        ? "REQUEST_RATE_LIMITED"
        : error.kind === "invalid_response"
          ? "PROVIDER_DATA_INVALID"
          : "PROVIDER_UNAVAILABLE";
  res.status(status).json({
    code,
    error: error.message,
    retryAfterSeconds: error.retryAfterSeconds,
  });
}

export function createPublicMarketDataRouter(): IRouter {
  const router: IRouter = Router();
  const callerRequests = new Map<string, number[]>();

  router.get("/market-data/landing/:symbol", (req, res): void => {
    const params = GetLandingMarketSnapshotParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({
        code: "SYMBOL_UNSUPPORTED",
        error: "Choose a supported landing-page market symbol.",
        retryAfterSeconds: null,
      });
      return;
    }

    const symbol = params.data.symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!LANDING_SYMBOLS.has(symbol)) {
      res.status(400).json({
        code: "SYMBOL_UNSUPPORTED",
        error: "Choose a supported landing-page market symbol.",
        retryAfterSeconds: null,
      });
      return;
    }

    const now = Date.now();
    const callerKey = req.ip ?? "unknown";
    const recent = (callerRequests.get(callerKey) ?? [])
      .filter((timestamp) => timestamp > now - REQUEST_WINDOW_MS);
    if (recent.length >= REQUEST_LIMIT) {
      res.set("Cache-Control", "no-store");
      res.status(429).json({
        code: "REQUEST_RATE_LIMITED",
        error: "Public market snapshot requests are limited. Wait before trying again.",
        retryAfterSeconds: 60,
      });
      return;
    }
    recent.push(now);
    callerRequests.set(callerKey, recent);
    if (callerRequests.size > MAX_CALLER_ENTRIES) {
      const expired = [...callerRequests.entries()]
        .filter(([, timestamps]) => timestamps.every((timestamp) => timestamp <= now - REQUEST_WINDOW_MS));
      for (const [key] of expired) callerRequests.delete(key);
      if (callerRequests.size > MAX_CALLER_ENTRIES) {
        const oldestKey = callerRequests.keys().next().value;
        if (oldestKey !== undefined) callerRequests.delete(oldestKey);
      }
    }

    res.set("Cache-Control", "no-store");
    res.status(503).json({
      code: "PROVIDER_UNAVAILABLE",
      error: "Public market prices are disabled; no provider quote is returned.",
      retryAfterSeconds: null,
    });
  });

  return router;
}

export default createPublicMarketDataRouter();
