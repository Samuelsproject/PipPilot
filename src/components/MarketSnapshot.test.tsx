import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { MarketDataSnapshotResponse } from '@workspace/api-client-react';
import { LandingSnapshot, SnapshotValue } from './MarketSnapshot';

const quote = {
  symbol: 'XAUUSD',
  exchange: 'Biquote',
  price: 2350.25,
  timestamp: Date.now(),
  marketOpen: true,
};

afterEach(cleanup);

function response(
  dataMode: MarketDataSnapshotResponse['dataMode'],
): MarketDataSnapshotResponse {
  return {
    providerId: 'biquote',
    providerName: 'Biquote',
    symbol: 'XAUUSD',
    providerSymbol: 'XAUUSD',
    dataMode,
    freshness: 'fresh',
    quote,
    lastSuccessfulUpdateAt: quote.timestamp,
    message: 'Snapshot ready.',
  };
}

describe('market snapshot display', () => {
  it('labels a current, verified quote as live', () => {
    render(<SnapshotValue symbol="XAUUSD" data={response('live')} isLoading={false} isError={false} />);

    expect(screen.getByText('2,350.25')).toBeTruthy();
    expect(screen.getByText('Biquote · Live')).toBeTruthy();
    expect(screen.getByText('XAUUSD')).toBeTruthy();
  });

  it('labels an explicitly delayed quote as delayed', () => {
    render(<SnapshotValue symbol="XAUUSD" data={response('delayed')} isLoading={false} isError={false} />);

    expect(screen.getByText('Biquote · Delayed')).toBeTruthy();
  });

  it('hides the price and identifies an unknown feed mode', () => {
    const unknown = {
      ...response('unavailable'),
      providerId: 'biquote' as const,
      freshness: 'unavailable' as const,
      quote: null,
      message: 'Feed mode is unknown.',
    };
    render(<SnapshotValue symbol="XAUUSD" data={unknown} isLoading={false} isError={false} />);

    expect(screen.getByText('Biquote · feed mode unknown · price hidden')).toBeTruthy();
    expect(screen.queryByText('2,350.25')).toBeNull();
    expect(screen.queryByText('Biquote · Live')).toBeNull();
    expect(screen.queryByText('Biquote · Delayed')).toBeNull();
  });

  it('never displays stale prices or marks them live', () => {
    const stale = { ...response('unavailable'), freshness: 'stale' as const, quote: null };
    render(<SnapshotValue symbol="XAUUSD" data={stale} isLoading={false} isError={false} />);

    expect(screen.getByText('Stale · price hidden')).toBeTruthy();
    expect(screen.queryByText('2,350.25')).toBeNull();
    expect(screen.queryByText('Biquote · Live')).toBeNull();
  });

  it('shows the explicit disabled-state message without a price', () => {
    const disabled = {
      ...response('unavailable'),
      providerId: 'none' as const,
      freshness: 'unavailable' as const,
      quote: null,
      message: 'Licensing approval is required.',
    };
    render(<SnapshotValue symbol="XAUUSD" data={disabled} isLoading={false} isError={false} />);

    expect(screen.getByText('Licensing approval is required.')).toBeTruthy();
    expect(screen.queryByText('2,350.25')).toBeNull();
  });

  it('shows a clear unavailable state on the landing page without requesting a public quote', () => {
    render(<LandingSnapshot asset="XAU/USD" />);

    expect(screen.getByRole('status').textContent)
      .toBe('Public price display unavailable · no provider quote is shown.');
    expect(screen.getByText('XAUUSD')).toBeTruthy();
    expect(screen.queryByText('2,350.25')).toBeNull();
  });
});
