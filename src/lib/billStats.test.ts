import { describe, expect, it } from 'vitest';
import type { BillPayment, PurchaseBill } from '../types';
import {
  billFigures,
  formatRupees,
  formatShare,
  paidByBill,
  partySlices,
  partyTotals,
  summarizeBills,
} from './billStats';

function bill(id: string, firmName: string, netAmount: number): PurchaseBill {
  return {
    id,
    firmName,
    billNo: id,
    billDate: '2026-11-20',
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
    createdAt: '',
  };
}

function pay(billId: string, amount: number): BillPayment {
  return {
    id: `${billId}-${amount}`,
    billId,
    paidOn: '2026-11-21',
    amount,
    method: 'Cash',
    reference: '',
    bankName: '',
    photoUrl: null,
    groupId: null,
    createdAt: '',
  };
}

describe('bill totals', () => {
  const bills = [
    bill('a', 'Manak Ratan', 87700.2),
    bill('b', 'Manak Ratan ', 27930),
    bill('c', 'Shree Textiles', 10000),
    bill('d', 'Shree Textiles', 5000),
  ];
  const paid = paidByBill([pay('b', 10000), pay('c', 10000), pay('d', 6000)]);

  it('caps paid at the bill amount and sorts each bill into a status', () => {
    expect(billFigures(bills[0], paid)).toMatchObject({ paid: 0, left: 87700.2, status: 'unpaid' });
    expect(billFigures(bills[1], paid)).toMatchObject({ paid: 10000, left: 17930, status: 'part' });
    expect(billFigures(bills[3], paid)).toMatchObject({ paid: 5000, left: 0, status: 'paid' });
  });

  it('adds up the whole list in paise', () => {
    const t = summarizeBills(bills, paid);
    expect(t.billed).toBe(130630.2);
    expect(t.paid).toBe(25000);
    expect(t.left).toBe(105630.2);
    expect(t).toMatchObject({ billCount: 4, dueCount: 2, paidCount: 2, partCount: 1 });
  });

  it('groups parties by trimmed name, most left to pay first', () => {
    const rows = partyTotals(bills, paid);
    expect(rows.map((r) => r.name)).toEqual(['Manak Ratan', 'Shree Textiles']);
    expect(rows[0]).toMatchObject({ billed: 115630.2, paid: 10000, left: 105630.2, dueCount: 2 });
    expect(rows[1]).toMatchObject({ left: 0, dueCount: 0 });
  });
});

describe('party slices', () => {
  const parties = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((name, i) => ({
    name,
    billed: 100,
    paid: 70 - i * 10,
    left: 0,
    billCount: 1,
    dueCount: 0,
  }));

  it('folds small parties into Others beyond the slice limit', () => {
    const { slices, total } = partySlices(parties, 'paid', 3);
    expect(total).toBe(280);
    expect(slices.map((s) => s.name)).toEqual(['A', 'B', 'C', 'Others']);
    expect(slices[3].amount).toBe(100);
    expect(slices[3].others?.map((o) => o.name)).toEqual(['D', 'E', 'F', 'G']);
    expect(slices.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1);
  });

  it('never folds a lone party into Others', () => {
    const { slices } = partySlices(parties.slice(0, 4), 'paid', 3);
    expect(slices.map((s) => s.name)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('leaves out parties with nothing in that metric', () => {
    const { slices, total } = partySlices(parties, 'left');
    expect(slices).toEqual([]);
    expect(total).toBe(0);
  });
});

describe('formatting', () => {
  it('shows paise with two digits only when there are paise', () => {
    expect(formatRupees(87700.2)).toBe('₹87,700.20');
    expect(formatRupees(27930)).toBe('₹27,930');
  });

  it('never rounds a real share to 0% or a part to 100%', () => {
    expect(formatShare(0.004)).toBe('<1%');
    expect(formatShare(0.996)).toBe('>99%');
    expect(formatShare(0.38)).toBe('38%');
  });
});
