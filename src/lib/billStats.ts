import type { BillPayment, PurchaseBill } from '../types';

/**
 * Totals for party (purchase) bills. Every sum is kept in whole paise so the
 * totals of hundreds of bills never drift by a fraction of a rupee.
 */

const toPaise = (amount: number) => Math.round(amount * 100);
const fromPaise = (paise: number) => paise / 100;

/** Amount paid against each bill, by bill id. */
export function paidByBill(payments: BillPayment[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const payment of payments) {
    map.set(payment.billId, (map.get(payment.billId) ?? 0) + toPaise(payment.amount));
  }
  for (const [id, paise] of map) map.set(id, fromPaise(paise));
  return map;
}

export type BillStatus = 'unpaid' | 'part' | 'paid';

/** Paid is capped at the bill amount: paying extra does not make a bill "more than paid". */
export function billFigures(bill: PurchaseBill, paidMap: Map<string, number>) {
  const billedPaise = Math.max(0, toPaise(bill.netAmount));
  const paidPaise = Math.min(toPaise(paidMap.get(bill.id) ?? 0), billedPaise);
  const leftPaise = billedPaise - paidPaise;
  const status: BillStatus = leftPaise <= 0 ? 'paid' : paidPaise > 0 ? 'part' : 'unpaid';
  return {
    billed: fromPaise(billedPaise),
    paid: fromPaise(paidPaise),
    left: fromPaise(leftPaise),
    status,
  };
}

export interface BillTotals {
  billed: number;
  paid: number;
  left: number;
  billCount: number;
  /** Bills with any amount still to pay (unpaid + part paid). */
  dueCount: number;
  /** Bills paid in full. */
  paidCount: number;
  /** Bills with some, but not all, paid. */
  partCount: number;
  /** Share of the billed amount already paid, 0–1. */
  paidShare: number;
}

export function summarizeBills(bills: PurchaseBill[], paidMap: Map<string, number>): BillTotals {
  let billed = 0;
  let paid = 0;
  let dueCount = 0;
  let partCount = 0;
  for (const bill of bills) {
    const f = billFigures(bill, paidMap);
    billed += toPaise(f.billed);
    paid += toPaise(f.paid);
    if (f.status !== 'paid') dueCount += 1;
    if (f.status === 'part') partCount += 1;
  }
  return {
    billed: fromPaise(billed),
    paid: fromPaise(paid),
    left: fromPaise(billed - paid),
    billCount: bills.length,
    dueCount,
    paidCount: bills.length - dueCount,
    partCount,
    paidShare: billed > 0 ? paid / billed : 0,
  };
}

export interface PartyTotals {
  name: string;
  billed: number;
  paid: number;
  left: number;
  billCount: number;
  dueCount: number;
}

/** One row per party (name trimmed), largest amount left first. */
export function partyTotals(bills: PurchaseBill[], paidMap: Map<string, number>): PartyTotals[] {
  const map = new Map<string, { billed: number; paid: number; billCount: number; dueCount: number }>();
  for (const bill of bills) {
    const name = bill.firmName.trim();
    const f = billFigures(bill, paidMap);
    const entry = map.get(name) ?? { billed: 0, paid: 0, billCount: 0, dueCount: 0 };
    entry.billed += toPaise(f.billed);
    entry.paid += toPaise(f.paid);
    entry.billCount += 1;
    if (f.status !== 'paid') entry.dueCount += 1;
    map.set(name, entry);
  }
  return Array.from(map, ([name, e]) => ({
    name,
    billed: fromPaise(e.billed),
    paid: fromPaise(e.paid),
    left: fromPaise(e.billed - e.paid),
    billCount: e.billCount,
    dueCount: e.dueCount,
  })).sort((a, b) => b.left - a.left || b.billed - a.billed || a.name.localeCompare(b.name));
}

export interface PartySlice {
  name: string;
  amount: number;
  /** Share of the total, 0–1. */
  share: number;
  /** Set on the "Others" slice: the parties folded into it. */
  others?: { name: string; amount: number; share: number }[];
}

/**
 * Splits the paid (or left) amount by party for a pie: the largest `maxSlices`
 * parties each get a slice, the rest fold into one "Others" slice so the
 * chart never needs more colours than people can tell apart.
 */
export function partySlices(
  parties: PartyTotals[],
  metric: 'paid' | 'left',
  maxSlices = 5
): { slices: PartySlice[]; total: number } {
  const withAmount = parties
    .filter((p) => p[metric] > 0)
    .sort((a, b) => b[metric] - a[metric] || a.name.localeCompare(b.name));
  const totalPaise = withAmount.reduce((sum, p) => sum + toPaise(p[metric]), 0);
  const total = fromPaise(totalPaise);
  const share = (amount: number) => (totalPaise > 0 ? toPaise(amount) / totalPaise : 0);

  // Folding a single party into "Others" hides its name for nothing.
  const keep = withAmount.length <= maxSlices + 1 ? withAmount.length : maxSlices;
  const slices: PartySlice[] = withAmount.slice(0, keep).map((p) => ({
    name: p.name,
    amount: p[metric],
    share: share(p[metric]),
  }));
  const rest = withAmount.slice(keep);
  if (rest.length > 0) {
    const restPaise = rest.reduce((sum, p) => sum + toPaise(p[metric]), 0);
    slices.push({
      name: 'Others',
      amount: fromPaise(restPaise),
      share: totalPaise > 0 ? restPaise / totalPaise : 0,
      others: rest.map((p) => ({ name: p.name, amount: p[metric], share: share(p[metric]) })),
    });
  }
  return { slices, total };
}

/** ₹87,700 / ₹87,700.20 — whole rupees stay whole, paise always show two digits. */
export function formatRupees(amount: number): string {
  const hasPaise = Math.round(amount * 100) % 100 !== 0;
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

/** Share as a whole percent, but never "0%" for a real amount or "100%" for a part. */
export function formatShare(share: number): string {
  if (share <= 0) return '0%';
  if (share >= 1) return '100%';
  const pct = Math.round(share * 100);
  if (pct === 0) return '<1%';
  if (pct === 100) return '>99%';
  return `${pct}%`;
}
