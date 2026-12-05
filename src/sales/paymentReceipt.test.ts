import { describe, expect, it } from 'vitest';
import type { PaymentPiece } from './account';
import type { BillPayment } from './db';
import {
  accountPaymentReceipt,
  billPaymentReceipt,
  oldBalanceReceipt,
  pastBillPaymentReceipt,
  receiptAmounts,
  type ReceivedPayment,
} from './paymentReceipt';
import { charsPerLine, layoutPaymentReceipt, layoutReceipt, receiptToTextRows, type ReceiptLine } from './print/receipt';
import { billLabel } from './fy';
import type { ShopInvoice, ShopSettings } from './types';

const settings: ShopSettings = {
  shopName: 'Akshay Traders',
  address: 'Main Bazaar, Jabalpur',
  phone: '9876543210',
  gstin: '23AAAAA0000A1Z5',
  stateCode: '23',
  upiId: 'akshaytraders@upi',
  printerWidthMm: 58,
  ratesIncludeGst: true,
  receiptFooter: '',
  language: 'en',
};

/** An udhaar bill of ₹1,000 with ₹200 paid when it was made. */
const bill: ShopInvoice = {
  id: 'inv-1',
  clientId: 'c-1',
  billType: 'sale',
  series: 'A',
  billNumber: 'S-A/2026-27/0012',
  fy: '2026-27',
  billDate: '2026-11-20',
  partyId: 'p-1',
  partyName: 'Ramesh Kirana',
  partyGstin: '',
  isGst: false,
  isInterstate: false,
  ratesIncludeGst: true,
  paymentMode: 'partial',
  paidMode: 'cash',
  itemsTotal: 100000,
  subtotal: 100000,
  discount: 0,
  discountPercent: null,
  cgst: 0,
  sgst: 0,
  igst: 0,
  roundOff: 0,
  total: 100000,
  paidAmount: 20000,
  status: 'active',
  notes: '',
  createdBy: null,
  createdAt: '2026-11-20T06:30:00Z',
  syncState: 'synced',
  lines: [
    { itemId: 'i1', itemName: 'Lux Soap 100g', hsn: '', unit: 'pcs', qty: 10000, rate: 4000, gstRate: 0, discountAmount: 0, taxableAmount: 40000, taxAmount: 0, lineTotal: 40000 },
    { itemId: 'i2', itemName: 'Surf Excel 1kg', hsn: '', unit: 'pcs', qty: 5000, rate: 12000, gstRate: 0, discountAmount: 0, taxableAmount: 60000, taxAmount: 0, lineTotal: 60000 },
  ],
};

const now: Omit<ReceivedPayment, 'amount'> = { mode: 'upi', date: '2026-12-02', at: '2026-12-02T10:15:00Z' };

const rows = (lines: ReceiptLine[], width: 58 | 80 = 58) => receiptToTextRows(lines, width);

function expectInsidePaper(lines: ReceiptLine[], width: 58 | 80) {
  for (const line of lines) {
    const max = charsPerLine(width, line.kind === 'rule' || ('small' in line && Boolean(line.small)));
    for (const row of receiptToTextRows([line], width)) expect(row.length).toBeLessThanOrEqual(max);
  }
}

describe('payment receipt amounts', () => {
  it('on a bill: paid earlier, received now, and the balance left on it', () => {
    // ₹500 more received: the bill now has ₹700 paid.
    const receipt = billPaymentReceipt({ ...bill, paidAmount: 70000 }, { ...now, amount: 50000 });
    expect(receiptAmounts(receipt)).toEqual({ received: 50000, paidEarlier: 20000, dueAfter: 30000 });
  });

  it('an earlier payment listed under the bill shows the balance as it was then', () => {
    const payments: BillPayment[] = [
      { id: 'a', amount: 30000, mode: 'cash', paymentDate: '2026-11-25', createdAt: '2026-11-25T05:00:00Z', createdBy: null },
      { id: 'b', amount: 50000, mode: 'upi', paymentDate: '2026-12-01', createdAt: '2026-12-01T05:00:00Z', createdBy: null },
    ];
    // ₹200 on the bill + ₹300 + ₹500 = fully paid now.
    const current = { ...bill, paidAmount: 100000 };
    const first = pastBillPaymentReceipt(current, payments, 'a');
    expect(first && receiptAmounts(first)).toEqual({ received: 30000, paidEarlier: 20000, dueAfter: 50000 });
    expect(first?.payment).toEqual({ amount: 30000, mode: 'cash', date: '2026-11-25', at: '2026-11-25T05:00:00Z' });
    const second = pastBillPaymentReceipt(current, payments, 'b');
    expect(second && receiptAmounts(second)).toEqual({ received: 50000, paidEarlier: 50000, dueAfter: 0 });
    expect(pastBillPaymentReceipt(current, payments, 'missing')).toBeNull();
  });

  it('towards the old balance: the balance is everything they still owe', () => {
    const receipt = oldBalanceReceipt({ name: 'Ramesh Kirana' }, { ...now, amount: 30000 }, 110000);
    expect(receiptAmounts(receipt).dueAfter).toBe(80000);
    expect(receipt.kind === 'account' && receipt.parts).toEqual([{ kind: 'old', amount: 30000 }]);
  });

  it('from the account page: lists only the parts that were saved', () => {
    const pieces: PaymentPiece[] = [
      { kind: 'old', amount: 10000 },
      { kind: 'bill', clientId: 'c-1', invoiceId: 'inv-1', billNumber: bill.billNumber, billDate: bill.billDate, due: 80000, amount: 80000 },
      { kind: 'bill', clientId: 'c-2', invoiceId: 'inv-2', billNumber: 'S-A/2026-27/0015', billDate: '2026-11-28', due: 50000, amount: 20000 },
    ];
    const all = accountPaymentReceipt({ name: 'Ramesh Kirana' }, 140000, pieces, 110000, now);
    expect(receiptAmounts(all)).toEqual({ received: 110000, paidEarlier: 0, dueAfter: 30000 });
    expect(all.kind === 'account' && all.parts.map((p) => (p.kind === 'bill' ? p.leftAfter : -1))).toEqual([-1, 0, 30000]);

    // The third part could not be saved.
    const some = accountPaymentReceipt({ name: 'Ramesh Kirana' }, 140000, pieces, 90000, now);
    expect(some.kind === 'account' && some.parts.length).toBe(2);
    expect(receiptAmounts(some).dueAfter).toBe(50000);
  });

  it('settling the rest: the bill shows cleared, nothing left, settled not counted as paid earlier', () => {
    // Bill ₹1,000, ₹300 paid before; now ₹695 received and ₹5 let go.
    const onBill = billPaymentReceipt({ ...bill, paidAmount: 100000 }, { ...now, amount: 69500, settled: 500 });
    expect(receiptAmounts(onBill)).toEqual({ received: 69500, paidEarlier: 30000, dueAfter: 0 });
    const text = rows(layoutPaymentReceipt(onBill, settings, { hindi: false, showUpiQr: false, widthMm: 58 })).join('\n');
    expect(text).toContain('Settled');

    const pieces: PaymentPiece[] = [
      { kind: 'old', amount: 10000 },
      { kind: 'bill', clientId: 'c-1', invoiceId: 'inv-1', billNumber: bill.billNumber, billDate: bill.billDate, due: 1650, amount: 1650 },
    ];
    // ₹110 received, ₹6.50 of the bill let go.
    const acct = accountPaymentReceipt({ name: 'Ramesh Kirana' }, 11650, pieces, 11000, now, 650);
    expect(receiptAmounts(acct).dueAfter).toBe(0);
    expect(acct.kind === 'account' && acct.parts).toEqual([
      { kind: 'old', amount: 10000 },
      { kind: 'bill', billNumber: bill.billNumber, billDate: bill.billDate, amount: 1000, leftAfter: 0 },
    ]);
    expect(acct.payment.settled).toBe(650);
  });
});

describe('payment receipt printout', () => {
  it('on a bill: the same bill, titled Payment Receipt, with the payment and the balance', () => {
    const receipt = billPaymentReceipt({ ...bill, paidAmount: 70000 }, { ...now, amount: 50000 });
    const text = rows(layoutPaymentReceipt(receipt, settings, { hindi: false, showUpiQr: false, widthMm: 58 })).join('\n');
    expect(text).toContain('Payment Receipt');
    expect(text).toContain('Ramesh Kirana');
    expect(text).toContain('Date: 02/12/2026');
    expect(text).toContain(`Bill No: ${billLabel(bill.billNumber)}`);
    expect(text).toContain('Bill date: 20/11/2026');
    expect(text).toContain('Payment mode: UPI');
    // The items, as on the bill.
    expect(text).toContain('Lux Soap 100g');
    expect(text).toContain('Surf Excel 1kg');
    expect(text).toMatch(/Paid earlier\s+:\s+200\n/);
    expect(text).toMatch(/Received now\s+:\s+500\n/);
    expect(text).toMatch(/Balance due\s+:\s+300\n/);
    expect(text).not.toContain('Invoice');
  });

  it('puts the balance beside a QR for it, and no QR once the bill is paid', () => {
    const owing = billPaymentReceipt({ ...bill, paidAmount: 70000 }, { ...now, amount: 50000 });
    const lines = layoutPaymentReceipt(owing, settings, { hindi: false, showUpiQr: true, widthMm: 58 });
    const qr = lines.find((l) => l.kind === 'qr');
    expect(qr && qr.kind === 'qr' && qr.data).toContain('am=300');
    expect(qr && qr.kind === 'qr' && qr.side).toEqual([{ label: 'Balance due', value: '300', strong: true }]);

    const paid = billPaymentReceipt({ ...bill, paidAmount: 100000 }, { ...now, amount: 80000 });
    const paidLines = layoutPaymentReceipt(paid, settings, { hindi: false, showUpiQr: true, widthMm: 58 });
    expect(paidLines.some((l) => l.kind === 'qr')).toBe(false);
    expect(rows(paidLines).join('\n')).toContain('Bill fully paid. Thank you!');
  });

  it('leaves the normal bill printout as it was', () => {
    const plain = rows(layoutReceipt(bill, settings, { hindi: false, showUpiQr: false, widthMm: 58 })).join('\n');
    expect(plain).toContain('Invoice');
    expect(plain).not.toContain('Payment Receipt');
  });

  for (const width of [58, 80] as const) {
    it(`on the account: what the money went towards, and what is left (${width}mm)`, () => {
      const pieces: PaymentPiece[] = [
        { kind: 'old', amount: 10000 },
        { kind: 'bill', clientId: 'c-1', invoiceId: 'inv-1', billNumber: bill.billNumber, billDate: bill.billDate, due: 80000, amount: 80000 },
        { kind: 'bill', clientId: 'c-2', invoiceId: 'inv-2', billNumber: 'S-A/2026-27/0015', billDate: '2026-11-28', due: 50000, amount: 20000 },
      ];
      const receipt = accountPaymentReceipt({ name: 'Ramesh Kirana' }, 140000, pieces, 110000, { ...now, mode: 'cash' });
      const lines = layoutPaymentReceipt(receipt, settings, { hindi: false, showUpiQr: false, widthMm: width });
      expectInsidePaper(lines, width);
      const text = rows(lines, width).join('\n');
      expect(text).toContain('Payment Receipt');
      expect(text).toContain('Payment mode: Cash');
      expect(text).toContain('Old balance');
      expect(text).toContain(`Bill ${billLabel(bill.billNumber)} (20/11/2026)`);
      expect(text).toContain('>> BILL CLEARED <<');
      expect(text).toContain('>> Left on bill: 300');
      expect(text).toMatch(/Due before\s+:\s+1400\n/);
      expect(text).toMatch(/Received now\s+:\s+1100\n/);
      expect(text).toMatch(/Balance due\s+:\s+300\n/);
    });
  }

  it('fits the paper on a bill receipt too', () => {
    const receipt = billPaymentReceipt({ ...bill, paidAmount: 70000 }, { ...now, amount: 50000 });
    for (const width of [58, 80] as const) {
      expectInsidePaper(layoutPaymentReceipt(receipt, settings, { hindi: false, showUpiQr: true, widthMm: width }), width);
    }
  });
});
