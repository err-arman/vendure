export interface OrderBalancePayment {
  amount: number;
  state: string;
  refunds?: ReadonlyArray<{
    state: string;
    total: number;
  }> | null;
}

export interface OrderBalance {
  totalWithTax: number;
  payments?: ReadonlyArray<OrderBalancePayment> | null;
}

export function getRemainingDueMinorUnits(order: OrderBalance): number {
  const netSettledPayments = (order.payments ?? []).reduce((total, payment) => {
    if (payment.state !== 'Settled') {
      return total;
    }
    const settledRefunds = (payment.refunds ?? []).reduce(
      (refundTotal, refund) =>
        refund.state === 'Settled' ? refundTotal + refund.total : refundTotal,
      0,
    );
    return total + Math.max(0, payment.amount - settledRefunds);
  }, 0);

  return Math.max(0, order.totalWithTax - netSettledPayments);
}
