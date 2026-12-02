import React, { useEffect, useRef, useState } from 'react';
import { Banknote, HandCoins, Smartphone } from 'lucide-react';
import { AppModal } from '../../components/AppModal';
import { describeDbError } from '../../lib/dbErrors';
import { planAccountPayment, type CustomerAccount, type PaymentPiece } from '../account';
import { receiveOldBalanceRpc, receivePaymentRpc } from '../db';
import { billLabel, formatBillDate, istToday } from '../fy';
import { newId } from '../ids';
import { useT } from '../i18n';
import { formatRupees, paiseToInput, parsePaise, type Paise } from '../money';
import { accountPaymentReceipt, billPaymentReceipt, oldBalanceReceipt, type PaymentReceipt, type ReceivedPayment } from '../paymentReceipt';
import { upiLink, upiPayee } from '../print/receipt';
import type { PaidMode, ShopInvoice, ShopSettings } from '../types';
import { PaymentReceiptSheet } from './PaymentReceiptSheet';
import { QrSvg } from './PrintUi';
import { FormError } from '../../components/FormInput';
import { ActionButton } from './ui';

/** After a payment is saved, its receipt opens: print it, or send it on WhatsApp. */
interface ReceiptProps {
  /** Customer phone, for WhatsApp. */
  phone?: string;
  /** False for staff: they print the receipt but do not send it. */
  canShare?: boolean;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

/** The payment just saved: now, today (India time). */
function paidNow(amount: Paise, mode: PaidMode): ReceivedPayment {
  return { amount, mode, date: istToday(), at: new Date().toISOString() };
}

interface ReceivePaymentModalProps extends ReceiptProps {
  /** The udhaar / part-paid bill; null closes the sheet. */
  bill: ShopInvoice | null;
  settings: ShopSettings | null;
  onClose: () => void;
  /** After the server saved it: the bill's new paid amount and what was received. */
  onReceived: (paidAmount: number, received: number) => void;
}

/** Money received later against an udhaar bill: amount, cash or UPI, save; then its receipt. */
export function ReceivePaymentModal({ bill, settings, onClose, onReceived, phone, canShare, showToast }: ReceivePaymentModalProps) {
  const { t } = useT();
  const [receipt, setReceipt] = useState<PaymentReceipt | null>(null);
  const target: PaymentTarget | null = bill
    ? {
        key: bill.clientId,
        name: bill.partyName || t('cashSale'),
        balance: Math.max(0, bill.total - bill.paidAmount),
        canSave: Boolean(bill.id),
        needsSql: t('receivePaymentNeedsSql'),
        save: async (clientId, amount, mode) => {
          const paidAmount = await receivePaymentRpc({ clientId, invoiceId: bill.id as string, amount, mode });
          onReceived(paidAmount, amount);
          setReceipt(billPaymentReceipt({ ...bill, paidAmount }, paidNow(amount, mode)));
        },
      }
    : null;
  return (
    <>
      <PaymentSheet target={target} settings={settings} onClose={onClose} />
      <PaymentReceiptSheet
        receipt={receipt}
        settings={settings}
        phone={phone}
        canShare={canShare}
        showToast={showToast}
        onClose={() => setReceipt(null)}
      />
    </>
  );
}

/** A customer's old balance (from before the app) that is still to be paid. */
export interface OldBalanceDue {
  partyId: string;
  name: string;
  /** Old balance less what they already paid towards it. */
  left: Paise;
  /** Everything they owe (old balance and bills), for the balance on the receipt. */
  totalDue?: Paise;
  phone?: string;
}

/** Money a customer paid towards their old balance: amount, cash or UPI, save. */
export function ReceiveOldBalanceModal({
  customer,
  settings,
  onClose,
  onReceived,
  canShare,
  showToast,
}: ReceiptProps & {
  customer: OldBalanceDue | null;
  settings: ShopSettings | null;
  onClose: () => void;
  /** After the server saved it: what they have now paid without a bill, and what was received. */
  onReceived: (paidOnAccount: Paise, received: Paise) => void;
}) {
  const { t } = useT();
  const [receipt, setReceipt] = useState<{ receipt: PaymentReceipt; phone?: string } | null>(null);
  const target: PaymentTarget | null = customer
    ? {
        key: `old:${customer.partyId}`,
        name: customer.name,
        title: t('receiveOldBalance'),
        balanceLabel: t('oldBalanceLeft'),
        balance: customer.left,
        canSave: true,
        needsSql: t('oldBalanceNeedsSql'),
        save: async (clientId, amount, mode) => {
          const paid = await receiveOldBalanceRpc({ clientId, partyId: customer.partyId, amount, mode });
          onReceived(paid, amount);
          const owed = Math.max(customer.left, customer.totalDue ?? 0);
          setReceipt({ receipt: oldBalanceReceipt({ name: customer.name }, paidNow(amount, mode), owed), phone: customer.phone });
        },
      }
    : null;
  return (
    <>
      <PaymentSheet target={target} settings={settings} onClose={onClose} />
      <PaymentReceiptSheet
        receipt={receipt?.receipt ?? null}
        settings={settings}
        phone={receipt?.phone}
        canShare={canShare}
        showToast={showToast}
        onClose={() => setReceipt(null)}
      />
    </>
  );
}

/** The customer whose account page is open, and what they owe. */
export interface AccountPaymentDue {
  partyId: string;
  name: string;
  account: CustomerAccount;
  /** The most that can be received (see accountReceivable). */
  receivable: Paise;
  phone?: string;
  gstin?: string;
}

/**
 * Money a customer paid, received from their account page: it clears the old
 * balance first, then their bills, oldest first. The sheet shows where it goes.
 * When some of it was saved and the rest could not be, `onReceived` gets what
 * was saved and the problem, so the account can be loaded again.
 */
export function ReceiveAccountPaymentModal({
  customer,
  settings,
  onClose,
  onReceived,
  canShare,
  showToast,
}: ReceiptProps & {
  customer: AccountPaymentDue | null;
  settings: ShopSettings | null;
  onClose: () => void;
  onReceived: (received: Paise, problem?: string) => void;
}) {
  const { t } = useT();
  const [receipt, setReceipt] = useState<{ receipt: PaymentReceipt; phone?: string } | null>(null);
  // One id per part of one attempt: a retry after a slow answer saves each part once.
  const pieceIds = useRef(new Map<string, string>());
  const target: PaymentTarget | null = customer
    ? {
        key: `acct:${customer.partyId}`,
        name: customer.name,
        balanceLabel: t('acctTotalUdhaar'),
        balance: customer.receivable,
        canSave: customer.receivable > 0,
        needsSql: t('receivePaymentNeedsSql'),
        breakdown: (amount) => <PaymentSplit pieces={amount ? planAccountPayment(customer.account, amount) : []} />,
        save: async (clientId, amount, mode) => {
          const pieces = planAccountPayment(customer.account, amount);
          if (pieces.length === 0) throw new Error(t('paymentAmountInvalid', { amount: formatRupees(customer.receivable, true) }));
          const idFor = (piece: PaymentPiece) => {
            const key = [clientId, amount, piece.kind === 'old' ? 'old' : piece.clientId, piece.amount].join('|');
            let id = pieceIds.current.get(key);
            if (!id) {
              id = newId();
              pieceIds.current.set(key, id);
            }
            return id;
          };
          let saved = 0;
          // The receipt shows what was saved, even when the rest could not be.
          const showReceipt = () =>
            setReceipt({
              receipt: accountPaymentReceipt(
                { name: customer.name, gstin: customer.gstin },
                customer.account.total,
                pieces,
                saved,
                { mode, date: istToday(), at: new Date().toISOString() }
              ),
              phone: customer.phone,
            });
          for (const piece of pieces) {
            try {
              if (piece.kind === 'old') {
                await receiveOldBalanceRpc({ clientId: idFor(piece), partyId: customer.partyId, amount: piece.amount, mode });
              } else {
                await receivePaymentRpc({ clientId: idFor(piece), invoiceId: piece.invoiceId, amount: piece.amount, mode });
              }
            } catch (err) {
              // Nothing saved yet: the sheet shows the problem and can try again.
              if (saved === 0) throw err;
              const { message = '' } = (err ?? {}) as { message?: string };
              onReceived(saved, message || t('receivePaymentFailed'));
              showReceipt();
              return;
            }
            saved += piece.amount;
          }
          onReceived(saved);
          showReceipt();
        },
      }
    : null;
  return (
    <>
      <PaymentSheet target={target} settings={settings} onClose={onClose} />
      <PaymentReceiptSheet
        receipt={receipt?.receipt ?? null}
        settings={settings}
        phone={receipt?.phone}
        canShare={canShare}
        showToast={showToast}
        onClose={() => setReceipt(null)}
      />
    </>
  );
}

/** Where the money goes: old balance, then each bill (cleared or part). */
function PaymentSplit({ pieces }: { pieces: PaymentPiece[] }) {
  const { t } = useT();
  if (pieces.length === 0) return null;
  return (
    <div className="rounded-xl border border-slate-200 overflow-hidden" data-testid="payment-split">
      <p className="px-3 py-2 text-sm font-bold text-slate-700 bg-slate-50 border-b border-slate-200">{t('paySplitTitle')}</p>
      <ul className="divide-y divide-slate-100">
        {pieces.map((piece) => (
          <li key={piece.kind === 'old' ? 'old' : piece.clientId} className="px-3 py-2 flex items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-800 truncate">
                {piece.kind === 'old'
                  ? t('partOld')
                  : t('partBill', { bill: billLabel(piece.billNumber) ?? '—', date: formatBillDate(piece.billDate) })}
              </span>
              {piece.kind === 'bill' && (
                <span className={`block text-xs font-bold ${piece.amount === piece.due ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {piece.amount === piece.due
                    ? t('paySplitCleared')
                    : t('paySplitPart', { left: formatRupees(piece.due - piece.amount) })}
                </span>
              )}
            </span>
            <span className="shrink-0 text-sm font-extrabold tabular-nums text-[#166534]">{formatRupees(piece.amount)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What money is being received for: a bill, or a customer's old balance. */
interface PaymentTarget {
  /** A new target starts afresh. */
  key: string;
  name: string;
  title?: string;
  balanceLabel?: string;
  /** The most that can be received. */
  balance: Paise;
  canSave: boolean;
  /** Under the amounts: where this amount goes (null: the amount is not valid). */
  breakdown?: (amount: Paise | null) => React.ReactNode;
  /** Shown when the database function is not there yet. */
  needsSql: string;
  save: (clientId: string, amount: Paise, mode: PaidMode) => Promise<void>;
}

function PaymentSheet({
  target,
  settings,
  onClose,
}: {
  target: PaymentTarget | null;
  settings: ShopSettings | null;
  onClose: () => void;
}) {
  const { t } = useT();
  const balance = target ? target.balance : 0;
  const payee = settings ? upiPayee(settings) : null;
  const [amountText, setAmountText] = useState('');
  const [mode, setMode] = useState<PaidMode>('cash');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<{ message: string; detail: string } | null>(null);
  // One id per attempt: a retry after a slow answer cannot record the money twice.
  const [clientId, setClientId] = useState(newId);

  useEffect(() => {
    if (!target) return;
    setAmountText(paiseToInput(balance));
    setMode('cash');
    setProblem(null);
    setClientId(newId());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.key]);

  const amount = parsePaise(amountText.trim() || '0');
  const amountOk = amount !== null && amount > 0 && amount <= balance;
  const left = amountOk ? balance - (amount as number) : balance;

  const save = async () => {
    if (!target?.canSave || !amountOk) return;
    setSaving(true);
    setProblem(null);
    try {
      await target.save(clientId, amount as number, mode);
    } catch (err) {
      const { code = '', message = '' } = (err ?? {}) as { code?: string; message?: string };
      if (code === 'P0001' && message) setProblem({ message, detail: '' });
      else if (code === 'PGRST202') setProblem({ message: target.needsSql, detail: '' });
      else setProblem(describeDbError(err, t('receivePaymentFailed')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppModal
      open={Boolean(target)}
      onClose={onClose}
      title={target?.title ?? t('receivePayment')}
      description={target ? `${target.name} · ${target.balanceLabel ?? t('balanceLeft')} ${formatRupees(balance)}` : undefined}
      icon={<HandCoins className="h-5 w-5" />}
      accent="emerald"
    >
      <div className="space-y-4">
        <label className="block space-y-1.5">
          <span className="block text-sm font-bold text-slate-700">{t('amountReceived')}</span>
          <div className="flex gap-2">
            <div className="flex min-w-0 flex-1 h-14 rounded-xl border border-slate-200 bg-slate-50 overflow-hidden focus-within:border-amber-500 focus-within:bg-white transition-colors">
              <span className="pl-3.5 flex items-center text-lg font-semibold text-slate-400" aria-hidden="true">
                ₹
              </span>
              <input
                inputMode="decimal"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                data-testid="payment-amount"
                className="min-w-0 flex-1 bg-transparent px-2 text-xl font-bold text-slate-900 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setAmountText(paiseToInput(balance))}
              className={`shrink-0 min-h-14 px-3 rounded-xl border text-sm font-bold cursor-pointer ${
                amount === balance ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-white text-slate-700'
              }`}
            >
              {t('fullBalance')}
            </button>
          </div>
        </label>

        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('payment')}>
          {(
            [
              { value: 'cash', icon: Banknote },
              { value: 'upi', icon: Smartphone },
            ] as const
          ).map(({ value, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={mode === value}
              onClick={() => setMode(value)}
              className={`min-h-12 flex items-center justify-center gap-1.5 rounded-xl border text-sm font-semibold cursor-pointer ${
                mode === value
                  ? 'border-emerald-500 bg-emerald-50 text-emerald-800 ring-1 ring-emerald-500'
                  : 'border-slate-200 bg-white text-slate-700'
              }`}
            >
              <Icon className="h-4 w-4" />
              {t(`pay_${value}`)}
            </button>
          ))}
        </div>

        {mode === 'upi' && amountOk && payee && (
          <div className="flex items-center gap-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
            <div className="shrink-0 rounded-lg bg-white p-1.5 border border-slate-200">
              <QrSvg data={upiLink(payee.upiId, payee.name, amount, payee.merchantCode)} className="h-32 w-32" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-600">{t('upiQrScan')}</p>
              <p className="text-2xl font-extrabold text-slate-900 tabular-nums">{formatRupees(amount as number, true)}</p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-[#DCFCE7] px-3 py-2">
            <p className="text-xs font-bold text-[#166534]">{t('receivedLabel')}</p>
            <p className="text-lg font-extrabold text-[#166534] tabular-nums">{formatRupees(amountOk ? (amount as number) : 0, true)}</p>
          </div>
          <div className={`rounded-xl px-3 py-2 ${left > 0 ? 'bg-red-50' : 'bg-slate-50'}`}>
            <p className={`text-xs font-bold ${left > 0 ? 'text-red-700' : 'text-slate-500'}`}>{t('balanceAfter')}</p>
            <p className={`text-lg font-extrabold tabular-nums ${left > 0 ? 'text-red-700' : 'text-slate-500'}`}>{formatRupees(left, true)}</p>
          </div>
        </div>

        {target?.breakdown?.(amountOk ? (amount as number) : null)}

        {!amountOk && amountText.trim() !== '' && (
          <p className="text-sm font-semibold text-red-700">{t('paymentAmountInvalid', { amount: formatRupees(balance, true) })}</p>
        )}
        {problem && <FormError message={problem.message} detail={problem.detail} />}

        <ActionButton
          size="lg"
          tone="success"
          icon={<HandCoins className="h-5 w-5" />}
          label={t('savePayment')}
          busy={saving}
          disabled={!amountOk || !target?.canSave}
          onClick={save}
          className="w-full"
        />
      </div>
    </AppModal>
  );
}
