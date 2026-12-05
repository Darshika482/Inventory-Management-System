/**
 * A "payment received" receipt: what the customer paid, how, and what they
 * still owe. Printed, sent on WhatsApp or saved, looking like the normal bill.
 *
 * Two kinds:
 * - 'bill': money received on one bill. The receipt is that bill (shop, customer,
 *   bill number, items, totals) with the payment and the balance left on it.
 * - 'account': money received on the customer's account (old balance and/or
 *   several bills). The receipt lists what the money went towards.
 *
 * Pure: no browser APIs, so it is unit tested.
 */
import type { PaymentPiece } from './account';
import type { BillPayment } from './db';
import type { Paise } from './money';
import type { ShopInvoice } from './types';

/** One payment: how much, how, and when. */
export interface ReceivedPayment {
  amount: Paise;
  /** 'cash' or 'upi' (older payments may carry another word). */
  mode: string;
  /** Day it counts for, YYYY-MM-DD (India time). */
  date: string;
  /** When it was saved (ISO timestamp), for the time on the receipt. */
  at: string;
  /** Written off at the same time (settled, not received). */
  settled?: Paise;
}

/** What part of an account payment went where. */
export type ReceiptPart =
  | { kind: 'old'; amount: Paise }
  | { kind: 'bill'; billNumber: string | null; billDate: string; amount: Paise; /** Left on that bill after this payment. */ leftAfter: Paise };

export type PaymentReceipt =
  | {
      kind: 'bill';
      /** The bill as it was right after this payment (its paidAmount includes it). */
      bill: ShopInvoice;
      payment: ReceivedPayment;
    }
  | {
      kind: 'account';
      partyName: string;
      partyGstin: string;
      payment: ReceivedPayment;
      /** What they owed before this payment, and what is left to pay now. */
      dueBefore: Paise;
      dueAfter: Paise;
      parts: ReceiptPart[];
    };

/** Received now, and what they still have to pay after it. */
export function receiptAmounts(receipt: PaymentReceipt): { received: Paise; paidEarlier: Paise; dueAfter: Paise } {
  if (receipt.kind === 'bill') {
    const { bill, payment } = receipt;
    return {
      received: payment.amount,
      paidEarlier: Math.max(0, bill.paidAmount - payment.amount - (payment.settled ?? 0)),
      dueAfter: Math.max(0, bill.total - bill.paidAmount),
    };
  }
  return { received: receipt.payment.amount, paidEarlier: 0, dueAfter: Math.max(0, receipt.dueAfter) };
}

/** Name of the person who paid. */
export function receiptPartyName(receipt: PaymentReceipt): string {
  return receipt.kind === 'bill' ? receipt.bill.partyName : receipt.partyName;
}

/** A receipt for money just received (or received earlier) on one bill. `bill.paidAmount` must include it. */
export function billPaymentReceipt(bill: ShopInvoice, payment: ReceivedPayment): PaymentReceipt {
  return { kind: 'bill', bill, payment };
}

/**
 * A receipt for one of the payments listed under a bill, received earlier.
 * The balance is as it was right after that payment: what is unpaid now plus
 * every payment that came after it. `payments` oldest first, as fetched.
 */
export function pastBillPaymentReceipt(bill: ShopInvoice, payments: BillPayment[], paymentId: string): PaymentReceipt | null {
  const index = payments.findIndex((p) => p.id === paymentId);
  if (index < 0) return null;
  const p = payments[index];
  const later = payments.slice(index + 1).reduce((sum, q) => sum + q.amount, 0);
  return billPaymentReceipt(
    { ...bill, paidAmount: bill.paidAmount - later },
    { amount: p.amount, mode: p.mode, date: p.paymentDate, at: p.createdAt }
  );
}

/**
 * A receipt for money received towards a customer's old balance.
 * `owedBefore`: everything they owed before it (old balance and bills).
 */
export function oldBalanceReceipt(
  customer: { name: string; gstin?: string },
  payment: ReceivedPayment,
  owedBefore: Paise
): PaymentReceipt {
  return {
    kind: 'account',
    partyName: customer.name,
    partyGstin: customer.gstin ?? '',
    payment,
    dueBefore: owedBefore,
    dueAfter: Math.max(0, owedBefore - payment.amount - (payment.settled ?? 0)),
    parts: [{ kind: 'old', amount: payment.amount }],
  };
}

/**
 * A receipt for money received from the customer's account page. `pieces` is
 * where the money was planned to go; when only some of it could be saved,
 * `saved` is how much, and only the parts saved (the first ones) are shown.
 * `settled`: let go of at the same time, after the money (the parts it covers
 * are left out of the list, but a bill the money and the settling clear shows
 * as cleared).
 */
export function accountPaymentReceipt(
  customer: { name: string; gstin?: string },
  owedBefore: Paise,
  pieces: PaymentPiece[],
  saved: Paise,
  payment: Omit<ReceivedPayment, 'amount'>,
  settled: Paise = 0
): PaymentReceipt {
  const parts: ReceiptPart[] = [];
  let left = saved;
  let settleLeft = settled;
  for (const piece of pieces) {
    if (left <= 0) break;
    const amount = Math.min(piece.amount, left);
    left -= amount;
    const settledHere = Math.min(piece.amount - amount, settleLeft);
    settleLeft -= settledHere;
    parts.push(
      piece.kind === 'old'
        ? { kind: 'old', amount }
        : {
            kind: 'bill',
            billNumber: piece.billNumber,
            billDate: piece.billDate,
            amount,
            leftAfter: piece.due - amount - settledHere,
          }
    );
  }
  return {
    kind: 'account',
    partyName: customer.name,
    partyGstin: customer.gstin ?? '',
    payment: { ...payment, amount: saved, ...(settled > 0 ? { settled } : {}) },
    dueBefore: owedBefore,
    dueAfter: Math.max(0, owedBefore - saved - settled),
    parts,
  };
}

/** "Cash", "UPI", or the word as saved. */
export function receiptModeLabel(mode: string): string {
  if (mode === 'cash') return 'Cash';
  if (mode === 'upi') return 'UPI';
  if (mode === 'settled') return 'Settled';
  return mode ? mode[0].toUpperCase() + mode.slice(1) : '';
}
