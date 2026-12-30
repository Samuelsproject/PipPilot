import type { MarketDataService } from "../market-data/service";
import { MarketDataProviderError } from "../market-data/types";
import type { SignalOutcomeCandidate, SignalOutcomeMarketSnapshot } from "./types";

export class SignalOutcomeMarketDataError extends Error {
  constructor(
    readonly kind: "provider_unavailable" | "invalid_data",
    message: string,
  ) {
    super(message);
    this.name = "SignalOutcomeMarketDataError";
  }
}

export interface SignalOutcomeMarketSource {
  observe(signal: SignalOutcomeCandidate): Promise<SignalOutcomeMarketSnapshot>;
}

/**
 * Reuses the production MarketDataService and Biquote provider selection.
 * Outcome reads fail closed when Biquote is not the selected analysis source.
 */
export class BiquoteSignalOutcomeMarketSource implements SignalOutcomeMarketSource {
  constructor(
    private readonly marketDataService: MarketDataService,
    private readonly clock: () => number = Date.now,
  ) {}

  async observe(signal: SignalOutcomeCandidate): Promise<SignalOutcomeMarketSnapshot> {
    if (!signal.providerSymbol?.trim()) {
      throw new SignalOutcomeMarketDataError(
        "invalid_data",
        "The saved signal has no verified Biquote symbol.",
      );
    }
    try {
      const observed = await this.marketDataService.fetchOutcomeObservation(
        signal.providerSymbol,
        signal.setupTimeframe,
        signal.instrument,
      );
      return {
        providerId: "biquote",
        providerSymbol: observed.providerSymbol,
        timeframe: observed.timeframe,
        dataMode: observed.dataMode,
        freshness: observed.freshness,
        fetchedAt: observed.fetchedAt || this.clock(),
        // The production Biquote adapter returns only validated closed candles.
        candles: observed.candles.map((candle) => ({ ...candle, complete: true })),
      };
    } catch (error) {
      const kind = error instanceof MarketDataProviderError ? error.kind : undefined;
      throw new SignalOutcomeMarketDataError(
        kind === "invalid_response" ? "invalid_data" : "provider_unavailable",
        "Biquote did not return a usable outcome observation.",
      );
    }
  }
}
