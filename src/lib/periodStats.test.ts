import { describe, expect, it } from 'vitest';
import type { BillPayment, PurchaseBill } from '../types';
import {
  bucketFor,
  bucketStart,
  earliestDate,
  formatCompactRupees,
  paidByPartyInRange,
  periodTotals,
  presetRange,
  trendRows,
  type SaleEntry,
} from './periodStats';

function bill(id: string, firmName: string, netAmount: number, billDate: string): PurchaseBill {
  return {
    id,
    firmName,
    billNo: id,
    billDate,
    gstNumber: '',
    lrNo: '',
    transportName: '',
    items: [],
    grossAmount: netAmount,
    discounts: [],
    discount: 0,
    gstAmount: 0,
    netAmount,
    photoUrl: null,
    createdAt: '2026-11-01T10:00:00Z',
  };
}

function pay(id: string, billId: string, amount: number, paidOn: string, groupId: string | null = null): BillPayment {
  return { id, billId, paidOn, amount, method: 'UPI', reference: '', bankName: '', photoUrl: null, groupId, createdAt: '' };
}

const bills = [
  bill('a', 'Manak', 1000, '2026-11-20'),
  bill('b', 'Shree', 500.5, '2026-10-02'),
  bill('c', 'Shree', 200, ''), // no date: counts on the day it was entered (1 Nov)
];
const payments = [
  pay('p1', 'a', 300, '2026-11-25', 'g1'),
  pay('p2', 'b', 200, '2026-11-25', 'g1'),
  pay('p3', 'b', 100, '2026-10-05'),
];
const sales: SaleEntry[] = [
  { date: '2026-11-27', total: 150000, received: 100000 },
  { date: '2026-11-03', total: 50000, received: 50000 },
  { date: '2026-09-15', total: 20000, received: 0 },
];

describe('preset ranges', () => {
  it('ends today and counts today as a day', () => {
    expect(presetRange('7d', '2026-11-28')).toEqual({ from: '2026-11-22', to: '2026-11-28' });
    expect(presetRange('30d', '2026-11-28')).toEqual({ from: '2026-10-30', to: '2026-11-28' });
    expect(presetRange('month', '2026-11-28')).toEqual({ from: '2026-11-01', to: '2026-11-28' });
    expect(presetRange('all', '2026-11-28')).toBeNull();
  });
});

describe('period totals', () => {
  it('adds sales, purchases and payments dated inside the range', () => {
    const t = periodTotals({ from: '2026-11-01', to: '2026-11-28' }, sales, bills, payments);
    expect(t).toEqual({
      sales: 2000,
      salesCount: 2,
      salesReceived: 1500,
      salesDue: 500,
      purchases: 1200,
      purchaseCount: 2,
      paid: 500,
      paymentCount: 1, // one combined payment for two bills
    });
  });

  it('covers everything for all time', () => {
    const t = periodTotals(null, sales, bills, payments);
    expect(t.sales).toBe(2200);
    expect(t.purchases).toBe(1700.5);
    expect(t.paid).toBe(600);
    expect(t.paymentCount).toBe(2);
  });

  it('splits payments in the range by party', () => {
    const rows = paidByPartyInRange({ from: '2026-11-01', to: '2026-11-30' }, bills, payments);
    expect(rows).toEqual([
      { name: 'Manak', paid: 300 },
      { name: 'Shree', paid: 200 },
    ]);
  });
});

describe('trend rows', () => {
  it('uses days for up to two weeks, weeks for up to a quarter and months for longer', () => {
    expect(bucketFor({ from: '2026-11-22', to: '2026-11-28' })).toBe('day');
    expect(bucketFor({ from: '2026-10-30', to: '2026-11-28' })).toBe('week');
    expect(bucketFor({ from: '2026-09-01', to: '2026-11-28' })).toBe('week');
    expect(bucketFor({ from: '2026-01-01', to: '2026-11-28' })).toBe('month');
  });

  it('starts weeks on Monday', () => {
    expect(bucketStart('2026-11-28', 'week')).toBe('2026-11-23'); // a Saturday
    expect(bucketStart('2026-11-23', 'week')).toBe('2026-11-23');
  });

  it('fills every month, empty ones too, oldest first', () => {
    const { bucket, rows } = trendRows({ from: '2026-09-01', to: '2026-12-31' }, sales, bills, payments);
    expect(bucket).toBe('month');
    expect(rows.map((r) => r.label)).toEqual(['Sep 2026', 'Oct 2026', 'Nov 2026', 'Dec 2026']);
    expect(rows[2]).toMatchObject({ sales: 2000, purchases: 1200, paid: 500 });
    expect(rows[3]).toMatchObject({ sales: 0, purchases: 0, paid: 0 });
  });

  it('finds where "all time" starts', () => {
    expect(earliestDate(sales, bills, payments)).toBe('2026-09-15');
    expect(earliestDate([], [], [])).toBeNull();
  });
});

describe('compact rupees', () => {
  it('uses Indian lakh and crore', () => {
    expect(formatCompactRupees(950)).toBe('₹950');
    expect(formatCompactRupees(12500)).toBe('₹12.5K');
    expect(formatCompactRupees(340000)).toBe('₹3.4L');
    expect(formatCompactRupees(12000000)).toBe('₹1.2Cr');
  });
});
