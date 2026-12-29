import { Router, type IRouter, type Response } from "express";
import {
  GetLandingMarketSnapshotParams,
  GetLandingMarketSnapshotResponse,
} from "@workspace/api-zod";
import {
  BiquoteDisplayService,
  defaultBiquoteDisplayService,
} from "../lib/market-data/biquote-display-service";
import { MarketDataProviderError } from "../lib/market-data/types";

const LANDING_SYMBOLS = new Set(["XAUUSD", "EURUSD", "US30"]);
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

export function createPublicMarketDataRouter(
  displayService: BiquoteDisplayService = defaultBiquoteDisplayService,
): IRouter {
  const router: IRouter = Router();

  router.get("/market-data/landing/:symbol", async (req, res): Promise<void> => {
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

    res.set("Cache-Control", "no-store");
    try {
      const snapshot = await displayService.getSnapshot(symbol, `landing:${req.ip}`);
      res.json(GetLandingMarketSnapshotResponse.parse(snapshot));
    } catch (error) {
      req.log?.warn(
        { providerCode: error instanceof MarketDataProviderError ? error.kind : "unexpected" },
        "Public Biquote snapshot request was not completed",
      );
      sendProviderError(res, error);
    }
  });

  return router;
}

export default createPublicMarketDataRouter();
