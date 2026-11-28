import type { BillPayment, PurchaseBill } from '../types';

/**
 * Money over a date range for the analytics page: sales, party bills bought
 * and payments made to parties, totalled and split into days, weeks or months.
 * Dates are plain YYYY-MM-DD strings; sums are kept in whole paise.
 */

export interface DateRange {
  from: string;
  to: string;
}

export type PeriodKey = '7d' | '30d' | 'month' | 'all' | 'custom';

const DAY_MS = 86_400_000;

function isoToUtc(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function utcToIso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDaysIso(iso: string, days: number): string {
  return utcToIso(isoToUtc(iso) + days * DAY_MS);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((isoToUtc(to) - isoToUtc(from)) / DAY_MS) + 1;
}

/** The dates a preset covers, ending today. "All time" has no fixed start: null. */
export function presetRange(key: Exclude<PeriodKey, 'custom'>, today: string): DateRange | null {
  if (key === '7d') return { from: addDaysIso(today, -6), to: today };
  if (key === '30d') return { from: addDaysIso(today, -29), to: today };
  if (key === 'month') return { from: `${today.slice(0, 8)}01`, to: today };
  return null;
}

const inRange = (iso: string, range: DateRange | null) =>
  Boolean(iso) && (!range || (iso >= range.from && iso <= range.to));

/** A party bill's date; a bill saved without one counts on the day it was entered. */
export const purchaseDate = (bill: PurchaseBill) => bill.billDate || bill.createdAt.slice(0, 10);

/** One sale bill, reduced to what the analytics needs (amounts in paise). */
export interface SaleEntry {
  date: string;
  total: number;
  received: number;
}

export interface PeriodTotals {
  sales: number;
  salesCount: number;
  /** Paid at the counter or later against these sale bills. */
  salesReceived: number;
  /** Still to come in from customers for these bills (udhaar). */
  salesDue: number;
  purchases: number;
  purchaseCount: number;
  paid: number;
  /** One payment that covered several bills counts once. */
  paymentCount: number;
}

export function periodTotals(
  range: DateRange | null,
  sales: SaleEntry[],
  bills: PurchaseBill[],
  payments: BillPayment[]
): PeriodTotals {
  let salesPaise = 0;
  let receivedPaise = 0;
  let salesCount = 0;
  for (const sale of sales) {
    if (!inRange(sale.date, range)) continue;
    salesPaise += sale.total;
    receivedPaise += Math.min(sale.received, sale.total);
    salesCount += 1;
  }

  let purchasePaise = 0;
  let purchaseCount = 0;
  for (const bill of bills) {
    if (!inRange(purchaseDate(bill), range)) continue;
    purchasePaise += Math.round(bill.netAmount * 100);
    purchaseCount += 1;
  }

  let paidPaise = 0;
  const paymentIds = new Set<string>();
  for (const payment of payments) {
    if (!inRange(payment.paidOn, range)) continue;
    paidPaise += Math.round(payment.amount * 100);
    paymentIds.add(payment.groupId ?? payment.id);
  }

  return {
    sales: salesPaise / 100,
    salesCount,
    salesReceived: receivedPaise / 100,
    salesDue: (salesPaise - receivedPaise) / 100,
    purchases: purchasePaise / 100,
    purchaseCount,
    paid: paidPaise / 100,
    paymentCount: paymentIds.size,
  };
}

/** Paid to each party within the range, for the party-wise pie. */
export function paidByPartyInRange(
  range: DateRange | null,
  bills: PurchaseBill[],
  payments: BillPayment[]
): { name: string; paid: number }[] {
  const partyOf = new Map(bills.map((b) => [b.id, b.firmName.trim()]));
  const map = new Map<string, number>();
  for (const payment of payments) {
    if (!inRange(payment.paidOn, range)) continue;
    const name = partyOf.get(payment.billId);
    if (!name) continue;
    map.set(name, (map.get(name) ?? 0) + Math.round(payment.amount * 100));
  }
  return Array.from(map, ([name, paise]) => ({ name, paid: paise / 100 }));
}

/* ---------- Splitting a range into days, weeks or months ---------- */

export type Bucket = 'day' | 'week' | 'month';

/**
 * Days for two weeks or less, weeks up to about three months, months beyond.
 * Party bills and payments come on a few days only, so day points over a
 * whole month would be mostly zeros with spikes.
 */
export function bucketFor(range: DateRange): Bucket {
  const days = daysBetween(range.from, range.to);
  if (days <= 14) return 'day';
  if (days <= 100) return 'week';
  return 'month';
}

/** The first day of the bucket a date falls in (weeks start on Monday). */
export function bucketStart(iso: string, bucket: Bucket): string {
  if (bucket === 'day') return iso;
  if (bucket === 'month') return `${iso.slice(0, 8)}01`;
  const weekday = (new Date(isoToUtc(iso)).getUTCDay() + 6) % 7; // Monday = 0
  return addDaysIso(iso, -weekday);
}

function nextBucket(start: string, bucket: Bucket): string {
  if (bucket === 'day') return addDaysIso(start, 1);
  if (bucket === 'week') return addDaysIso(start, 7);
  const [y, m] = start.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function bucketLabel(start: string, bucket: Bucket): string {
  const [y, m, d] = start.split('-').map(Number);
  if (bucket === 'month') return `${MONTHS_SHORT[m - 1]} ${y}`;
  const day = `${d} ${MONTHS_SHORT[m - 1]}`;
  return bucket === 'week' ? `Week of ${day}` : day;
}

export interface TrendRow {
  start: string;
  label: string;
  sales: number;
  purchases: number;
  paid: number;
}

/** One row per day / week / month in the range, empty ones included, oldest first. */
export function trendRows(
  range: DateRange,
  sales: SaleEntry[],
  bills: PurchaseBill[],
  payments: BillPayment[]
): { bucket: Bucket; rows: TrendRow[] } {
  const bucket = bucketFor(range);
  const sums = new Map<string, { sales: number; purchases: number; paid: number }>();
  const add = (iso: string, field: 'sales' | 'purchases' | 'paid', paise: number) => {
    if (!inRange(iso, range)) return;
    const key = bucketStart(iso, bucket);
    const entry = sums.get(key) ?? { sales: 0, purchases: 0, paid: 0 };
    entry[field] += paise;
    sums.set(key, entry);
  };
  for (const sale of sales) add(sale.date, 'sales', sale.total);
  for (const bill of bills) add(purchaseDate(bill), 'purchases', Math.round(bill.netAmount * 100));
  for (const payment of payments) add(payment.paidOn, 'paid', Math.round(payment.amount * 100));

  const rows: TrendRow[] = [];
  // A cap keeps a typo'd custom range (year 1900) from drawing thousands of points.
  for (let start = bucketStart(range.from, bucket); start <= range.to && rows.length < 400; start = nextBucket(start, bucket)) {
    const entry = sums.get(start) ?? { sales: 0, purchases: 0, paid: 0 };
    rows.push({
      start,
      label: bucketLabel(start, bucket),
      sales: entry.sales / 100,
      purchases: entry.purchases / 100,
      paid: entry.paid / 100,
    });
  }
  return { bucket, rows };
}

/** The earliest date anything happened, so "All time" has a start for its chart. */
export function earliestDate(sales: SaleEntry[], bills: PurchaseBill[], payments: BillPayment[]): string | null {
  let min: string | null = null;
  const see = (iso: string) => {
    if (iso && (!min || iso < min)) min = iso;
  };
  sales.forEach((s) => see(s.date));
  bills.forEach((b) => see(purchaseDate(b)));
  payments.forEach((p) => see(p.paidOn));
  return min;
}

/** ₹950 / ₹12.5K / ₹3.4L / ₹1.2Cr — for chart axes, where space is short. */
export function formatCompactRupees(amount: number): string {
  const abs = Math.abs(amount);
  const trim = (n: number) => (n >= 100 ? Math.round(n).toString() : n.toFixed(1).replace(/\.0$/, ''));
  if (abs >= 1e7) return `₹${trim(amount / 1e7)}Cr`;
  if (abs >= 1e5) return `₹${trim(amount / 1e5)}L`;
  if (abs >= 1e3) return `₹${trim(amount / 1e3)}K`;
  return `₹${Math.round(amount)}`;
}
