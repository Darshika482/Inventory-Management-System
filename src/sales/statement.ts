/**
 * The customer statement sent on WhatsApp: one table with every chosen bill
 * (date, bill number, items, transport and bilty, amount, paid) plus the old
 * balance and money paid on account, with a running balance, oldest first.
 * Kept apart from the drawing so it can be tested.
 */
import { billDue, type CustomerAccount } from './account';
import { billLabel } from './fy';
import { formatQty, type Paise } from './money';
import type { ShopInvoice, ShopParty } from './types';

export interface StatementRow {
  kind: 'old' | 'bill' | 'payment';
  /** YYYY-MM-DD; '' for the old balance. */
  date: string;
  /** Bill number, or what the row is ("Old balance", "Payment"). */
  ref: string;
  /** What was sold, or how it was paid. */
  details: string;
  transport: string;
  biltyNo: string;
  /** Added to what they owe (bill total, old balance). */
  amount: Paise | null;
  /** Paid (on the bill, or on account). */
  paid: Paise | null;
  /** What they owed after this row. */
  balance: Paise;
}

export interface Statement {
  name: string;
  phone: string;
  address: string;
  rows: StatementRow[];
  /** Sums of the table. */
  amountTotal: Paise;
  paidTotal: Paise;
  /** First and last date in the table ('' when none). */
  from: string;
  to: string;
  /** From the whole account (not only the bills shown). */
  oldBalance: Paise;
  billsDue: Paise;
  paidOnAccount: Paise;
  totalDue: Paise;
  /** Bills with udhaar left that are not in the table. */
  dueNotShown: number;
}

/** "Cement bag 10 pcs, Sand 1 trolley" */
export function itemsSummary(bill: Pick<ShopInvoice, 'lines'>): string {
  return bill.lines.map((l) => `${l.itemName.trim()} ${formatQty(l.qty)} ${l.unit}`.trim()).join(', ');
}

const MODE: Record<string, string> = { cash: 'Cash', upi: 'UPI' };

export function buildStatement({
  party,
  account,
  bills,
}: {
  party: Pick<ShopParty, 'name' | 'phone' | 'address'>;
  account: CustomerAccount;
  /** The bills to show, with their lines (for the items). */
  bills: ShopInvoice[];
}): Statement {
  type Entry = { sort: string; row: Omit<StatementRow, 'balance'> };
  const entries: Entry[] = [];
  for (const bill of bills) {
    if (bill.billType !== 'sale' || bill.status !== 'active') continue;
    entries.push({
      sort: `${bill.billDate}|${bill.createdAt}`,
      row: {
        kind: 'bill',
        date: bill.billDate,
        ref: billLabel(bill.billNumber) ?? '—',
        details: itemsSummary(bill),
        transport: bill.bilty?.transportName ?? '',
        biltyNo: bill.bilty?.biltyNo ?? '',
        amount: bill.total,
        paid: Math.min(bill.total, bill.paidAmount),
      },
    });
  }
  for (const p of account.payments) {
    if (p.invoiceId !== null) continue; // Already in its bill's Paid.
    entries.push({
      sort: `${p.paymentDate}|${p.createdAt}`,
      row: {
        kind: 'payment',
        date: p.paymentDate,
        ref: 'Payment',
        details: p.mode === 'settled' ? 'Settled (let go)' : `Received${MODE[p.mode] ? ` (${MODE[p.mode]})` : ''}`,
        transport: '',
        biltyNo: '',
        amount: null,
        paid: p.amount,
      },
    });
  }
  entries.sort((a, b) => a.sort.localeCompare(b.sort));
  if (account.oldBalance !== 0) {
    entries.unshift({
      sort: '',
      row: {
        kind: 'old',
        date: '',
        ref: 'Opening',
        details: 'Old balance (from before)',
        transport: '',
        biltyNo: '',
        amount: account.oldBalance,
        paid: null,
      },
    });
  }

  let balance = 0;
  const rows = entries.map(({ row }) => {
    balance += (row.amount ?? 0) - (row.paid ?? 0);
    return { ...row, balance };
  });
  const dated = rows.filter((r) => r.date).map((r) => r.date);
  const shown = new Set(bills.map((b) => b.clientId));
  return {
    name: party.name.trim(),
    phone: party.phone,
    address: party.address,
    rows,
    amountTotal: rows.reduce((sum, r) => sum + (r.amount ?? 0), 0),
    paidTotal: rows.reduce((sum, r) => sum + (r.paid ?? 0), 0),
    from: dated[0] ?? '',
    to: dated[dated.length - 1] ?? '',
    oldBalance: account.oldBalance,
    billsDue: account.billsDue,
    paidOnAccount: account.paidOnAccount,
    totalDue: account.total,
    dueNotShown: account.bills.filter((b) => billDue(b) > 0 && !shown.has(b.clientId)).length,
  };
}
