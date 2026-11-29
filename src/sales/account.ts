/**
 * One customer's account: every bill, the old balance (from before the app),
 * the money they paid, and what they owe now with the parts it is made of.
 * Kept apart from the screen so it can be tested.
 *
 * Owed = old balance + what is left on their bills − money received from them
 * without a bill (towards the old balance). The same sum as the Udhaar list.
 */
import type { Paise } from './money';
import type { ShopInvoice, ShopParty } from './types';

/** Money received from the customer, against a bill or without one. */
export interface AccountPayment {
  id: string;
  /** Null: received without a bill (towards the old balance). */
  invoiceId: string | null;
  direction: 'in' | 'out';
  amount: Paise;
  mode: string;
  paymentDate: string;
  createdAt: string;
}

/** One part of the udhaar total, in the order shown. */
export type UdhaarPart =
  | { kind: 'old'; amount: Paise }
  | { kind: 'paidOld'; amount: Paise; paymentDate: string; mode: string }
  | { kind: 'bill'; clientId: string; billNumber: string | null; billDate: string; total: Paise; paid: Paise; due: Paise };

export interface CustomerAccount {
  /** Owed from before the app (minus: the shop owed them). */
  oldBalance: Paise;
  /** Received without a bill, towards the old balance. */
  paidOnAccount: Paise;
  /** What is still left of the old balance. */
  oldLeft: Paise;
  /** What is left to pay on their bills. */
  billsDue: Paise;
  /** What they owe now. 0 or less: nothing owed (less: the shop owes them). */
  total: Paise;
  /** The parts that add up to `total`: old balance, payments towards it, bills with a balance (oldest first). */
  parts: UdhaarPart[];
  /** Every sale bill, newest first (cancelled ones too). */
  bills: ShopInvoice[];
  /** Bills with something left to pay. */
  dueCount: number;
  /** Sum of all their active bills, and what was paid on them. */
  billsTotal: Paise;
  billsPaid: Paise;
  /** Money received, newest first. */
  payments: AccountPayment[];
}

export function billDue(bill: ShopInvoice): Paise {
  if (bill.billType !== 'sale' || bill.status !== 'active') return 0;
  return Math.max(0, bill.total - bill.paidAmount);
}

export function buildCustomerAccount({
  party,
  bills,
  payments,
}: {
  party: Pick<ShopParty, 'openingBalance'>;
  /** Their bills: from the server and still waiting on this phone (the same bill twice is counted once). */
  bills: ShopInvoice[];
  payments: AccountPayment[];
}): CustomerAccount {
  const byClientId = new Map<string, ShopInvoice>();
  for (const bill of bills) {
    if (bill.billType !== 'sale') continue;
    // The server copy wins over the copy waiting on the phone.
    const seen = byClientId.get(bill.clientId);
    if (!seen || (seen.syncState !== 'synced' && bill.syncState === 'synced')) byClientId.set(bill.clientId, bill);
  }
  const all = [...byClientId.values()].sort(
    (a, b) => b.billDate.localeCompare(a.billDate) || b.createdAt.localeCompare(a.createdAt)
  );

  const onAccount = payments
    .filter((p) => p.invoiceId === null && p.direction === 'in')
    .sort((a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.createdAt.localeCompare(b.createdAt));
  const paidOnAccount = onAccount.reduce((sum, p) => sum + p.amount, 0);

  const parts: UdhaarPart[] = [];
  if (party.openingBalance !== 0) parts.push({ kind: 'old', amount: party.openingBalance });
  for (const p of onAccount) parts.push({ kind: 'paidOld', amount: p.amount, paymentDate: p.paymentDate, mode: p.mode });

  const dueBills = all.filter((b) => billDue(b) > 0).reverse();
  for (const bill of dueBills) {
    parts.push({
      kind: 'bill',
      clientId: bill.clientId,
      billNumber: bill.billNumber,
      billDate: bill.billDate,
      total: bill.total,
      paid: bill.paidAmount,
      due: billDue(bill),
    });
  }
  const billsDue = dueBills.reduce((sum, b) => sum + billDue(b), 0);

  const active = all.filter((b) => b.status === 'active');
  return {
    oldBalance: party.openingBalance,
    paidOnAccount,
    oldLeft: Math.max(0, party.openingBalance - paidOnAccount),
    billsDue,
    total: party.openingBalance + billsDue - paidOnAccount,
    parts,
    bills: all,
    dueCount: dueBills.length,
    billsTotal: active.reduce((sum, b) => sum + b.total, 0),
    billsPaid: active.reduce((sum, b) => sum + Math.min(b.total, b.paidAmount), 0),
    payments: [...payments]
      .filter((p) => p.direction === 'in')
      .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate) || b.createdAt.localeCompare(a.createdAt)),
  };
}

// --- Money received from the customer's account page ---

/** One part of a payment received from the account page: towards the old balance, or on one bill. */
export type PaymentPiece =
  | { kind: 'old'; amount: Paise }
  | { kind: 'bill'; clientId: string; invoiceId: string; billNumber: string | null; billDate: string; due: Paise; amount: Paise };

/** Bills a payment can go on: uploaded, with the customer saved on them, something left; oldest first. */
function payableBills(account: CustomerAccount): ShopInvoice[] {
  return account.bills.filter((b) => b.id && b.partyId && billDue(b) > 0).reverse();
}

/**
 * The most that can be received from the account page: what they owe, but
 * only as much as the old balance left and the bills that can take a payment.
 */
export function accountReceivable(account: CustomerAccount): Paise {
  const room = account.oldLeft + payableBills(account).reduce((sum, b) => sum + billDue(b), 0);
  return Math.max(0, Math.min(account.total, room));
}

/**
 * Where a payment from the account page goes: the old balance first (the
 * oldest money owed), then the bills, oldest first. Empty when the amount is
 * not more than 0 or more than can be received.
 */
export function planAccountPayment(account: CustomerAccount, amount: Paise): PaymentPiece[] {
  if (!(amount > 0) || amount > accountReceivable(account)) return [];
  const pieces: PaymentPiece[] = [];
  let left = amount;
  const old = Math.min(left, account.oldLeft);
  if (old > 0) {
    pieces.push({ kind: 'old', amount: old });
    left -= old;
  }
  for (const bill of payableBills(account)) {
    if (left <= 0) break;
    const due = billDue(bill);
    const part = Math.min(left, due);
    pieces.push({
      kind: 'bill',
      clientId: bill.clientId,
      invoiceId: bill.id as string,
      billNumber: bill.billNumber,
      billDate: bill.billDate,
      due,
      amount: part,
    });
    left -= part;
  }
  return pieces;
}

/**
 * The account as the udhaar statement sent on WhatsApp: old balance, every
 * bill with something left (oldest first), money paid on account, the total.
 */
export function accountStatement(
  party: Pick<ShopParty, 'id' | 'name'>,
  phone: string | null,
  account: CustomerAccount
): {
  key: string;
  partyId: string;
  name: string;
  phone: string | null;
  oldBalance: Paise;
  bills: { clientId: string; billNumber: string | null; billDate: string; due: Paise }[];
  billsDue: Paise;
  paidOnAccount: Paise;
  total: Paise;
} {
  const bills = account.parts.flatMap((part) =>
    part.kind === 'bill' ? [{ clientId: part.clientId, billNumber: part.billNumber, billDate: part.billDate, due: part.due }] : []
  );
  return {
    key: party.id,
    partyId: party.id,
    name: party.name.trim(),
    phone,
    oldBalance: account.oldBalance,
    bills,
    billsDue: account.billsDue,
    paidOnAccount: account.paidOnAccount,
    total: account.total,
  };
}
