import { logger } from "../lib/logger";
import { BiquoteSignalOutcomeMarketSource } from "../lib/signal-outcomes/biquote-source";
import { runSignalOutcomeMonitor } from "../lib/signal-outcomes/monitor";
import { SupabaseSignalOutcomeRepository } from "../lib/signal-outcomes/repository";
import { createDefaultMarketDataService } from "../lib/market-data/service";

// This entry point is invoked manually by an operator; it is not scheduled.
const marketDataService = createDefaultMarketDataService();
const repository = new SupabaseSignalOutcomeRepository();
const source = new BiquoteSignalOutcomeMarketSource(marketDataService);

try {
  const result = await runSignalOutcomeMonitor(repository, source);
  logger.info({ result }, "Manual signal-outcome monitor run completed");
  if (result.providerFailures || result.invalidDataFailures || result.recordFailures) {
    process.exitCode = 1;
  }
} catch (error) {
  logger.error(
    { errorType: error instanceof Error ? error.name : "unknown" },
    "Manual signal-outcome monitor run failed",
  );
  process.exitCode = 1;
}
