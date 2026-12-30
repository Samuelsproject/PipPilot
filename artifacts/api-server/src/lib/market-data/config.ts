import type {
  MarketDataProviderStatusResponse,
  MarketDataProviderStatusResponseConnectionState,
  MarketDataProviderStatusResponseDataMode,
  MarketDataProviderStatusResponseProviderId,
} from "@workspace/api-zod";
import {
  MarketDataProviderError,
  type ProviderSymbol,
} from "./types";
import { BiquoteMarketDataService, normalizeBiquoteSymbol } from "./biquote";
import { BiquoteProvider } from "./biquote-provider";
import { TwelveDataProvider } from "./twelve-data";

export type MarketDataFeedMode = "live" | "delayed";

interface ProviderQuotaConfiguration {
  feedMode: MarketDataFeedMode;
  symbolMappings: Record<string, ProviderSymbol>;
  creditsPerMinute: number;
  creditsPerDay: number;
}

export interface TwelveDataConfiguration extends ProviderQuotaConfiguration {
  providerId: "twelvedata";
  apiKey: string;
  externalDisplayLicensed: true;
}

export interface BiquoteConfiguration extends ProviderQuotaConfiguration {
  providerId: "biquote";
  externalDisplayLicensed: true;
}

export type MarketDataProviderConfiguration =
  | TwelveDataConfiguration
  | BiquoteConfiguration;

export interface BiquotePublicDisplayConfiguration {
  enabled: boolean;
  feedMode: MarketDataFeedMode | null;
  symbolMappings: Record<string, ProviderSymbol>;
  message: string;
}

export interface MarketDataRuntimeConfiguration {
  providerId: MarketDataProviderStatusResponseProviderId;
  providerName: string;
  connectionState: MarketDataProviderStatusResponseConnectionState;
  dataMode: MarketDataProviderStatusResponseDataMode;
  configuration: MarketDataProviderConfiguration | null;
  message: string;
}

const DEFAULT_SYMBOL_MAPPINGS: Record<string, ProviderSymbol> = {
  XAUUSD: { symbol: "XAU/USD" },
  BTCUSD: { symbol: "BTC/USD" },
};

const DEFAULT_BIQUOTE_SYMBOL_MAPPINGS: Record<string, ProviderSymbol> = {
  XAUUSD: { symbol: "XAUUSD" },
  BTCUSD: { symbol: "BTCUSD" },
  EURUSD: { symbol: "EURUSD" },
  US30: { symbol: "US30" },
};

const FX_CURRENCIES = new Set([
  "USD", "EUR", "GBP", "JPY", "AUD", "NZD", "CAD", "CHF",
  "NOK", "SEK", "SGD", "HKD", "MXN", "ZAR", "TRY", "PLN",
  "CNH", "CNY",
]);

function boundedInteger(
  value: string | undefined,
  fallback: number,
  maximum: number,
): number {
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maximum
    ? parsed
    : fallback;
}

function validProviderSymbol(value: unknown): value is string {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    /^[A-Za-z0-9][A-Za-z0-9./_-]*$/.test(value);
}

function validProviderExchange(value: unknown): value is string {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    /^[A-Za-z0-9][A-Za-z0-9 .&/_-]*$/.test(value);
}

function parseSymbolMappings(
  value: string | undefined,
): Record<string, ProviderSymbol> | null {
  if (!value?.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;

  const mappings: Record<string, ProviderSymbol> = {};
  for (const [rawKey, rawMapping] of Object.entries(parsed)) {
    const key = rawKey.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!key || key.length > 32) return null;
    const mapping = typeof rawMapping === "string"
      ? { symbol: rawMapping }
      : rawMapping;
    if (
      typeof mapping !== "object" ||
      mapping === null ||
      Array.isArray(mapping) ||
      !validProviderSymbol((mapping as Record<string, unknown>).symbol)
    ) return null;
    const exchange = (mapping as Record<string, unknown>).exchange;
    if (exchange !== undefined && !validProviderExchange(exchange)) return null;
    mappings[key] = {
      symbol: (mapping as Record<string, string>).symbol,
      ...(typeof exchange === "string" ? { exchange } : {}),
    };
  }
  return mappings;
}

export function resolveTwelveDataSymbol(
  canonicalSymbol: string,
  mappings: Record<string, ProviderSymbol> = {},
  requestedSymbol = canonicalSymbol,
): ProviderSymbol {
  const canonical = canonicalSymbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const requested = requestedSymbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const explicitAlias = mappings[requested];
  if (explicitAlias) return explicitAlias;
  const explicit = mappings[canonical];
  if (explicit) return explicit;
  if (requested !== canonical) {
    throw new MarketDataProviderError(
      "unsupported_symbol",
      "This broker alias needs an explicit provider symbol mapping.",
    );
  }
  const defaultMapping = DEFAULT_SYMBOL_MAPPINGS[canonical];
  if (defaultMapping) return defaultMapping;
  if (canonical.length === 6) {
    const base = canonical.slice(0, 3);
    const quote = canonical.slice(3);
    if (FX_CURRENCIES.has(base) && FX_CURRENCIES.has(quote) && base !== quote) {
      return { symbol: `${base}/${quote}` };
    }
  }
  throw new MarketDataProviderError(
    "unsupported_symbol",
    "This instrument has no verified provider symbol mapping.",
  );
}

export function resolveBiquoteSymbol(
  canonicalSymbol: string,
  mappings: Record<string, ProviderSymbol> = {},
  requestedSymbol = canonicalSymbol,
): ProviderSymbol {
  const canonical = canonicalSymbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const requested = requestedSymbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const mapped = mappings[requested] ?? mappings[canonical] ??
    DEFAULT_BIQUOTE_SYMBOL_MAPPINGS[requested] ??
    DEFAULT_BIQUOTE_SYMBOL_MAPPINGS[canonical];

  if (requested !== canonical && !mappings[requested]) {
    throw new MarketDataProviderError(
      "unsupported_symbol",
      "This broker alias needs an explicit Biquote symbol mapping.",
    );
  }
  if (!mapped) {
    throw new MarketDataProviderError(
      "unsupported_symbol",
      "This instrument has no verified Biquote symbol mapping.",
    );
  }

  return {
    symbol: normalizeBiquoteSymbol(mapped.symbol),
    ...(mapped.exchange ? { exchange: mapped.exchange } : {}),
  };
}

function configuredFeedMode(value: string | undefined): MarketDataFeedMode | null {
  return value === "live" || value === "delayed" ? value : null;
}

function biquoteMode(env: Record<string, string | undefined>) {
  const mode = configuredFeedMode(env.BIQUOTE_FEED_MODE ?? env.MARKET_DATA_FEED_MODE);
  // A pre-existing Twelve Data classification is not proof of a live Biquote feed.
  const liveFeedConfirmed =
    env.BIQUOTE_LIVE_FEED_VERIFIED?.trim().toLowerCase() === "true";
  return mode === "live" && !liveFeedConfirmed ? null : mode;
}

function biquoteMappings(value: string | undefined) {
  const mappings = parseSymbolMappings(value);
  if (!mappings) return null;
  try {
    for (const mapping of Object.values(mappings)) {
      if (mapping.exchange) return null; // Biquote cannot select an exchange.
      normalizeBiquoteSymbol(mapping.symbol);
    }
    return mappings;
  } catch {
    return null;
  }
}

function mergeMappings(
  defaults: Record<string, ProviderSymbol>,
  configured: Record<string, ProviderSymbol> | null,
): Record<string, ProviderSymbol> {
  return { ...defaults, ...(configured ?? {}) };
}

export function readMarketDataConfiguration(
  env: Record<string, string | undefined> = process.env,
): MarketDataRuntimeConfiguration {
  const requestedProvider = env.MARKET_DATA_PROVIDER?.trim().toLowerCase();
  if (!requestedProvider || requestedProvider === "none") {
    return {
      providerId: "none",
      providerName: "No provider selected",
      connectionState: "configuration_required",
      dataMode: "unavailable",
      configuration: null,
      message: "Select a server-side provider to enable market data. CSV imports remain available.",
    };
  }
  if (requestedProvider !== "twelvedata" && requestedProvider !== "biquote") {
    return {
      providerId: "none",
      providerName: "Unsupported provider",
      connectionState: "configuration_required",
      dataMode: "unavailable",
      configuration: null,
      message: "The selected provider is not installed. CSV imports remain available.",
    };
  }

  const isTwelveData = requestedProvider === "twelvedata";
  const providerName = isTwelveData ? "Twelve Data" : "Biquote";
  const apiKey = isTwelveData ? env.TWELVE_DATA_API_KEY?.trim() : undefined;
  const feedMode = isTwelveData ? configuredFeedMode(env.MARKET_DATA_FEED_MODE) : biquoteMode(env);
  const hasLicenseConfirmation = isTwelveData
    ? env.MARKET_DATA_EXTERNAL_DISPLAY_LICENSED?.trim().toLowerCase() === "true"
    : env.BIQUOTE_EXTERNAL_DISPLAY_LICENSED?.trim().toLowerCase() === "true";
  const symbolMappings = isTwelveData
    ? parseSymbolMappings(env.MARKET_DATA_SYMBOL_MAP_JSON)
    : biquoteMappings(env.BIQUOTE_SYMBOL_MAP_JSON);
  const missing: string[] = [];
  if (isTwelveData && !apiKey) missing.push("server-side API credentials");
  if (!hasLicenseConfirmation) missing.push("external-display data-use approval");
  if (!feedMode) {
    missing.push("a live or delayed feed classification");
  }
  if (symbolMappings === null) missing.push("a valid provider symbol map");

  if (missing.length > 0 || !feedMode || !symbolMappings) {
    return {
      providerId: requestedProvider,
      providerName,
      connectionState: "configuration_required",
      dataMode: "unavailable",
      configuration: null,
      message: `Market data is not enabled: configure ${missing.join(", ")}. CSV imports remain available.`,
    };
  }

  return {
    providerId: requestedProvider,
    providerName,
    connectionState: "disconnected",
    dataMode: feedMode,
    configuration: {
      ...(isTwelveData ? { providerId: "twelvedata" as const, apiKey: apiKey! } : { providerId: "biquote" as const }),
      externalDisplayLicensed: true,
      feedMode,
      symbolMappings: { ...symbolMappings },
      // These process-local defaults limit calls; they are not provider quota claims.
      // Raise only after verifying the account's actual plan and entitlements.
      creditsPerMinute: boundedInteger(
        isTwelveData
          ? env.MARKET_DATA_CREDITS_PER_MINUTE
          : env.BIQUOTE_REQUESTS_PER_MINUTE,
        8,
        100_000,
      ),
      creditsPerDay: boundedInteger(
        isTwelveData
          ? env.MARKET_DATA_CREDITS_PER_DAY
          : env.BIQUOTE_REQUESTS_PER_DAY,
        800,
        10_000_000,
      ),
    },
    message: "Provider settings and display approval are configured; fetch data to verify connectivity.",
  };
}

// One process-wide client shares cache, in-flight requests and quota across
// member analysis and display. Tests with injected clocks use isolated clients.
export function createBiquoteClient(
  env: Record<string, string | undefined>, clock: () => number, fetcher: typeof fetch,
) {
  const minuteLimit = boundedInteger(env.BIQUOTE_REQUESTS_PER_MINUTE, 8, 100_000);
  const dayLimit = boundedInteger(env.BIQUOTE_REQUESTS_PER_DAY, 800, 10_000_000);
  let day = -1;
  let count = 0;
  let recent: number[] = [];
  return new BiquoteMarketDataService({
    clock,
    fetcher: async (url, init) => {
      const now = clock();
      const today = Math.floor(now / 86_400_000);
      if (day !== today) { day = today; count = 0; }
      recent = recent.filter(t => t > now - 60_000);
      if (count >= dayLimit || recent.length >= minuteLimit) {
        throw new MarketDataProviderError("rate_limited", "Biquote request budget reached.", 60);
      }
      count++;
      recent.push(now);
      return fetcher(url, init);
    },
  });
}

export const sharedBiquoteClient = createBiquoteClient(process.env, Date.now, fetch);

export function createProviderFromConfiguration(
  configuration: MarketDataProviderConfiguration | null,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
  env: Record<string, string | undefined> = process.env,
) {
  if (!configuration) return null;
  return configuration.providerId === "twelvedata"
    ? new TwelveDataProvider(configuration.apiKey, fetcher)
    : new BiquoteProvider({ service: env === process.env && fetcher === fetch && clock === Date.now
      ? sharedBiquoteClient : createBiquoteClient(env, clock, fetcher) });
}

export function readBiquotePublicDisplayConfiguration(
  env: Record<string, string | undefined> = process.env,
): BiquotePublicDisplayConfiguration {
  const feedMode = biquoteMode(env);
  const rawMappings = biquoteMappings(env.BIQUOTE_SYMBOL_MAP_JSON);
  // Keep the external and public confirmations separate. The provider's display
  // grant may be limited by upstream-source terms, which are not verified here.
  const displayApproved =
    env.MARKET_DATA_PUBLIC_DISPLAY_ENABLED?.trim().toLowerCase() === "true" &&
    env.MARKET_DATA_PUBLIC_DISPLAY_PROVIDER?.trim().toLowerCase() === "biquote" &&
    env.BIQUOTE_EXTERNAL_DISPLAY_LICENSED === "true" &&
    env.BIQUOTE_PUBLIC_DISPLAY_LICENSED?.trim().toLowerCase() === "true";
  const enabled = displayApproved &&
    rawMappings !== null;

  if (enabled) {
    return {
      enabled: true,
      feedMode,
      symbolMappings: mergeMappings(DEFAULT_BIQUOTE_SYMBOL_MAPPINGS, rawMappings),
      message: feedMode
        ? "Biquote public display is configured; quote freshness is checked on every snapshot."
        : "Biquote feed mode is unknown. No price is displayed until delayed mode is configured or live mode is independently verified.",
    };
  }

  return {
    enabled: false,
    feedMode: null,
    symbolMappings: {},
    message: "Public market display is disabled until Biquote, an explicit feed classification, and licensing approval are configured.",
  };
}

export function readBiquoteMemberDisplayConfiguration(
  env: Record<string, string | undefined> = process.env,
): BiquotePublicDisplayConfiguration {
  const feedMode = biquoteMode(env);
  const mappings = biquoteMappings(env.BIQUOTE_SYMBOL_MAP_JSON);
  const displayApproved =
    env.BIQUOTE_MEMBER_DISPLAY_ENABLED?.trim().toLowerCase() === "true" &&
    env.BIQUOTE_EXTERNAL_DISPLAY_LICENSED?.trim().toLowerCase() === "true";
  const enabled = displayApproved &&
    mappings !== null;

  if (enabled) {
    return {
      enabled: true,
      feedMode,
      symbolMappings: mergeMappings(DEFAULT_BIQUOTE_SYMBOL_MAPPINGS, mappings),
      message: feedMode
        ? "Biquote member snapshots are configured; quote freshness is checked on every request."
        : "Biquote feed mode is unknown. No price is displayed until delayed mode is configured or live mode is independently verified.",
    };
  }

  return {
    enabled: false,
    feedMode: null,
    symbolMappings: {},
    message: "Member market snapshots are disabled until BIQUOTE_MEMBER_DISPLAY_ENABLED, external-display licensing approval, an explicit feed classification, and valid symbol mappings are configured.",
  };
}

export function statusResponse(
  config: MarketDataRuntimeConfiguration,
  lastSuccessfulUpdateAt: number | null,
  lastConnectionState?: MarketDataProviderStatusResponseConnectionState,
): MarketDataProviderStatusResponse {
  const isConfigured = config.configuration !== null;
  const state = isConfigured
    ? lastConnectionState ?? "disconnected"
    : config.connectionState;
  const mode = config.configuration?.feedMode ?? config.dataMode;
  const message = state === "connected"
    ? "Provider returned fresh data; source timestamps are shown with each analysis."
    : state === "delayed"
      ? "Provider data is delayed, closed-session, or stale. It will not generate a live signal."
      : state === "disconnected"
        ? config.message
        : config.message;
  return {
    providerId: config.providerId,
    providerName: config.providerName,
    connectionState: state,
    dataMode: isConfigured && (mode !== "live" || state === "connected") ? mode : "unavailable",
    lastSuccessfulUpdateAt,
    supportedInstrumentClasses: ["gold", "bitcoin", "forex", "index"],
    message,
  };
}
