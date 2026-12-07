import { describe, expect, it } from 'vitest';
import { getRemainingDueMinorUnits } from './cod-amount';

describe('getRemainingDueMinorUnits', () => {
  it('subtracts settled payments and adds settled refunds to the balance', () => {
    expect(
      getRemainingDueMinorUnits({
        totalWithTax: 130_000,
        payments: [
          {
            amount: 50_000,
            state: 'Settled',
            refunds: [
              { total: 10_000, state: 'Settled' },
              { total: 5_000, state: 'Pending' },
            ],
          },
          { amount: 20_000, state: 'Created' },
        ],
      }),
    ).toBe(90_000);
  });

  it('never returns a negative balance', () => {
    expect(
      getRemainingDueMinorUnits({
        totalWithTax: 10_000,
        payments: [{ amount: 15_000, state: 'Settled' }],
      }),
    ).toBe(0);
  });
});
