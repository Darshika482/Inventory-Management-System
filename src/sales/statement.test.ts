import { describe, expect, it } from 'vitest';
import { buildCustomerAccount } from './account';
import { buildStatement, itemsSummary } from './statement';
import type { ShopInvoice } from './types';

let n = 0;
const bill = (extra: Partial<ShopInvoice>): ShopInvoice =>
  ({
    id: `id${++n}`,
    clientId: `c${n}`,
    billType: 'sale',
    billNumber: null,
    billDate: '2026-10-01',
    partyId: 'p1',
    partyName: 'Ramesh',
    status: 'active',
    total: 100_00,
    paidAmount: 0,
    createdAt: '2026-10-01T10:00:00Z',
    lines: [],
    syncState: 'synced',
    ...extra,
  }) as ShopInvoice;

describe('buildStatement', () => {
  const party = { name: 'Ramesh', phone: '9876543210', address: '', openingBalance: 500_00 };
  const a = bill({
    clientId: 'a',
    billDate: '2026-11-05',
    total: 1000_00,
    paidAmount: 400_00,
    bilty: { biltyNo: '45821', transportName: 'VRL Logistics', biltyDate: '2026-11-06', photoUrl: null },
    lines: [
      { itemName: 'Cement bag', qty: 10_000, unit: 'pcs' },
      { itemName: 'Sand', qty: 1_500, unit: 'trolley' },
    ] as ShopInvoice['lines'],
  });
  const b = bill({ clientId: 'b', billDate: '2026-10-20', total: 300_00 });
  const paid = bill({ clientId: 'paid', billDate: '2026-10-25', total: 200_00, paidAmount: 200_00 });
  const account = buildCustomerAccount({
    party,
    bills: [a, b, paid],
    payments: [
      { id: 'x', invoiceId: null, direction: 'in', amount: 100_00, mode: 'upi', paymentDate: '2026-11-01', createdAt: '2026-11-01T09:00:00Z' },
      { id: 'y', invoiceId: 'id1', direction: 'in', amount: 400_00, mode: 'cash', paymentDate: '2026-11-07', createdAt: '2026-11-07T09:00:00Z' },
    ],
  });

  it('lists the old balance, then bills and payments oldest first, with a running balance', () => {
    const s = buildStatement({ party, account, bills: [a, b, paid] });
    expect(s.rows.map((r) => r.ref === 'Payment' || r.ref === 'Opening' ? r.ref : r.kind + ':' + r.date)).toEqual([
      'Opening',
      'bill:2026-10-20',
      'bill:2026-10-25',
      'Payment',
      'bill:2026-11-05',
    ]);
    expect(s.rows.map((r) => r.balance)).toEqual([500_00, 800_00, 800_00, 700_00, 1300_00]);
    // The money paid on bill a is in its row, not a row of its own.
    expect(s.rows[4]).toMatchObject({ amount: 1000_00, paid: 400_00, transport: 'VRL Logistics', biltyNo: '45821' });
    expect(s.rows[4].details).toBe('Cement bag 10 pcs, Sand 1.5 trolley');
    expect(s.amountTotal - s.paidTotal).toBe(1300_00);
    expect(s.totalDue).toBe(1300_00);
    expect(s.from).toBe('2026-10-20');
    expect(s.to).toBe('2026-11-05');
    expect(s.dueNotShown).toBe(0);
  });

  it('says how many bills with udhaar are left out', () => {
    const s = buildStatement({ party, account, bills: [a] });
    expect(s.dueNotShown).toBe(1);
    expect(s.totalDue).toBe(1300_00);
  });

  it('sums up the items of a bill', () => {
    expect(itemsSummary({ lines: [] })).toBe('');
  });
});
