import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Features } from './Features';
import { Hero } from './Hero';

afterEach(cleanup);

describe('public landing market display', () => {
  it('shows no provider price or fabricated numeric quote in the dashboard preview', () => {
    render(<Hero onNavigate={() => undefined} />);

    expect(screen.getByRole('status').textContent)
      .toBe('Public price display unavailable · no provider quote is shown.');
    expect(screen.queryByText('2,648.40')).toBeNull();
    expect(screen.queryByText('2,644.20')).toBeNull();
    expect(screen.queryByText('2,639.80')).toBeNull();
  });

  it('labels public signal cards as examples and omits sample market price levels', () => {
    render(<Features />);

    expect(screen.getByText('Illustrative Signal Examples')).toBeTruthy();
    expect(screen.getByText(/public preview does not show current quotes/i)).toBeTruthy();
    expect(screen.queryByText('2,638.5')).toBeNull();
    expect(screen.queryByText(/below 2635/i)).toBeNull();
  });
});
