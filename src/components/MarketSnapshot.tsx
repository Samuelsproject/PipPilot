import { useEffect, useState } from 'react';
import {
  useGetWorkspaceMarketSnapshot,
  type MarketDataSnapshotResponse,
} from '@workspace/api-client-react';
import { useAuth } from '../context/AuthContext';

const polling = { retry: false, refetchInterval: 60_000, gcTime: 0 };

export function SnapshotValue({ symbol, data, isLoading, isError, unavailableMessage }: {
  symbol: string;
  data?: MarketDataSnapshotResponse;
  isLoading: boolean;
  isError: boolean;
  unavailableMessage?: string;
}) {
  const quote = data?.quote;
  const expires = (quote?.timestamp ?? 0) + 120_000;
  const [, refresh] = useState(0);
  useEffect(() => {
    const remaining = expires - Date.now();
    if (remaining <= 0 || remaining > 120_000) return;
    const id = setTimeout(() => refresh(n => n + 1), remaining + 1);
    return () => clearTimeout(id);
  }, [expires]);
  const now = Date.now();
  const valid = !isError && !isLoading && data?.providerId === 'biquote' &&
    data.symbol === symbol && data.freshness === 'fresh' && quote?.marketOpen === true &&
    quote.timestamp <= now && expires > now && Number.isFinite(quote.price) && quote.price > 0 &&
    (data.dataMode === 'live' || data.dataMode === 'delayed');
  const feedModeUnknown = data?.providerId === 'biquote' &&
    data.dataMode === 'unavailable' && data.freshness === 'unavailable';
  return (
    <div className="rounded-xl border border-[#1A363E] bg-[#101B20] p-3 font-mono text-xs text-[#A9BEB5]" data-testid={`snapshot-${symbol}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <strong className="text-[#E8F2EE]">{symbol || 'Market snapshot'}</strong>
        {valid ? <strong className="text-[#E8F2EE]">{quote.price.toLocaleString(undefined, { maximumFractionDigits: 6 })}</strong> :
          <span role="status">{isLoading ? 'Checking price…' : feedModeUnknown ? 'Biquote · feed mode unknown · price hidden' : data?.freshness === 'stale' ? 'Stale · price hidden' : data?.message ?? unavailableMessage ?? (isError ? 'Market snapshot unavailable' : 'Quote unavailable')}</span>}
      </div>
      {valid && <div className="mt-2 flex flex-wrap justify-between gap-1 text-[11px]">
        <span className={data.dataMode === 'live' ? 'text-[#42D89B]' : 'text-[#E69A36]'}>Biquote · {data.dataMode === 'live' ? 'Live' : 'Delayed'}</span>
        <time dateTime={new Date(quote.timestamp).toISOString()}>{new Date(quote.timestamp).toLocaleString()}</time>
      </div>}
    </div>
  );
}

export function LandingSnapshot({ asset }: { asset: 'XAU/USD' | 'EUR/USD' | 'US30' }) {
  const symbol = asset === 'XAU/USD' ? 'XAUUSD' : asset === 'EUR/USD' ? 'EURUSD' : 'US30';
  return (
    <SnapshotValue
      symbol={symbol}
      isLoading={false}
      isError={false}
      unavailableMessage="Public price display unavailable · no provider quote is shown."
    />
  );
}

export function MemberSnapshot({ instrument }: { instrument: string }) {
  const { session } = useAuth();
  const symbol = instrument.trim().toUpperCase().replace('/', '');
  const allowed = /^[A-Z0-9][A-Z0-9._-]{0,31}$/.test(symbol);
  const enabled = allowed && Boolean(session?.access_token && session.user?.id);
  const query = useGetWorkspaceMarketSnapshot(allowed ? symbol : '', {
    query: { ...polling, enabled, queryKey: ['member-snapshot', session?.user?.id, symbol] },
    request: session?.access_token
      ? { headers: { Authorization: `Bearer ${session.access_token}` } }
      : undefined,
  });
  return <SnapshotValue symbol={symbol.replace(/[^A-Z0-9]/g, '')} data={enabled ? query.data : undefined} isLoading={query.isLoading} isError={query.isError} />;
}
