/**
 * Opens right after a payment is saved (and from a payment listed under a
 * bill): print the "payment received" receipt, or send it on WhatsApp as a
 * picture or PDF. It shows what was received and what is still to pay.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Check, CircleCheck, Eye, Printer, ReceiptText } from 'lucide-react';
import { AppModal } from '../../components/AppModal';
import { uploadSharedBill } from '../db';
import { formatBillDate, formatIstTime } from '../fy';
import { useT } from '../i18n';
import { formatRupees } from '../money';
import { receiptAmounts, receiptPartyName, type PaymentReceipt } from '../paymentReceipt';
import { paymentReceiptLinesFor, printPaymentReceipt } from '../print/printBill';
import type { PrintResult } from '../print/printer';
import { paymentReceiptFileName, paymentReceiptImageFile, paymentReceiptPdfFile } from '../share/paymentReceiptImage';
import type { ShareFormat } from '../share/shareBill';
import type { ShopSettings } from '../types';
import { openPrinterHelp, printDetail, printMessageKey, ReceiptPreviewModal } from './PrintUi';
import { ShareFilePanel } from './ShareBill';
import { ActionButton } from './ui';

interface PaymentReceiptSheetProps {
  /** The payment to show; null keeps the sheet closed. */
  receipt: PaymentReceipt | null;
  settings: ShopSettings | null;
  /** Customer phone: WhatsApp opens straight on their chat (with the helper app). */
  phone?: string;
  /** False for staff: they print, but never send anything to customers. */
  canShare?: boolean;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  onClose: () => void;
}

export function PaymentReceiptSheet({ receipt, settings, phone, canShare = true, showToast, onClose }: PaymentReceiptSheetProps) {
  const { t } = useT();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [printMessage, setPrintMessage] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    setPreviewOpen(false);
    setPrintMessage(null);
  }, [receipt]);

  // Each receipt is put online once per format, for the WhatsApp helper app.
  const links = useMemo(() => new Map<ShareFormat, Promise<{ url: string; name: string }>>(), [receipt]);
  const makeFile = (format: ShareFormat) =>
    format === 'pdf'
      ? paymentReceiptPdfFile(receipt as PaymentReceipt, settings as ShopSettings)
      : paymentReceiptImageFile(receipt as PaymentReceipt, settings as ShopSettings);
  const fileLink = (format: ShareFormat) => {
    let link = links.get(format);
    if (!link) {
      link = makeFile(format)
        .then(uploadSharedBill)
        .then((url) => ({ url, name: paymentReceiptFileName(receipt as PaymentReceipt, format === 'pdf' ? 'pdf' : 'png') }));
      links.set(format, link);
      // A failed upload (no internet) is tried again next time.
      link.catch(() => links.delete(format));
    }
    return link;
  };

  const showResult = (result: PrintResult) =>
    setPrintMessage({ text: [t(printMessageKey(result)), printDetail(result)].filter(Boolean).join(' '), ok: result.ok });

  const print = async () => {
    if (!receipt || !settings) return;
    setPreviewOpen(false);
    setPrinting(true);
    const result = await printPaymentReceipt(receipt, settings);
    setPrinting(false);
    showResult(result);
    if (!result.ok) {
      openPrinterHelp({
        result,
        retry: async () => {
          const again = await printPaymentReceipt(receipt, settings);
          showResult(again);
          return again;
        },
      });
    }
  };

  const amounts = receipt ? receiptAmounts(receipt) : null;
  const name = receipt ? receiptPartyName(receipt) || t('cashSale') : '';

  return (
    <AppModal
      open={Boolean(receipt)}
      onClose={onClose}
      title={t('receiptTitle')}
      description={name}
      icon={<ReceiptText className="h-5 w-5" />}
      accent="emerald"
    >
      {receipt && amounts && (
        <div className="space-y-4" data-testid="payment-receipt">
          <div className="rounded-xl border border-emerald-200 bg-[#DCFCE7] p-3.5 space-y-2.5">
            <p className="flex items-start gap-2 text-base font-bold text-[#166534]">
              <CircleCheck className="h-5 w-5 shrink-0 mt-0.5" />
              <span className="min-w-0">{t('receiptReceived', { amount: formatRupees(amounts.received, true), name })}</span>
            </p>
            <p className="text-sm font-semibold text-[#166534]/80">
              {modeText(receipt.payment.mode, t)} · {formatBillDate(receipt.payment.date)}, {formatIstTime(receipt.payment.at)}
            </p>
            {(receipt.payment.settled ?? 0) > 0 && (
              <p className="text-sm font-semibold text-slate-600" data-testid="receipt-settled">
                {t('receiptSettled', { amount: formatRupees(receipt.payment.settled ?? 0, true) })}
              </p>
            )}
            <div className={`rounded-lg px-3 py-2 ${amounts.dueAfter > 0 ? 'bg-white text-red-700' : 'bg-white text-[#166534]'}`}>
              <p className="text-xs font-bold">{receipt.kind === 'bill' ? t('receiptBillBalance') : t('receiptBalance')}</p>
              <p className="text-xl font-extrabold tabular-nums" data-testid="receipt-balance">
                {amounts.dueAfter > 0 ? formatRupees(amounts.dueAfter, true) : t('receiptFullyPaid')}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <ActionButton
              tone="success"
              icon={<Printer className="h-5 w-5" />}
              label={t('receiptPrint')}
              busy={printing}
              disabled={!settings}
              onClick={print}
            />
            <ActionButton
              tone="secondary"
              icon={<Eye className="h-5 w-5" />}
              label={t('printPreview')}
              disabled={!settings}
              onClick={() => setPreviewOpen(true)}
            />
          </div>
          {printMessage && (
            <p
              role="status"
              className={`rounded-xl px-3 py-2 text-sm font-semibold ${printMessage.ok ? 'bg-[#DCFCE7] text-[#166534]' : 'bg-red-50 text-red-700'}`}
            >
              {printMessage.text}
            </p>
          )}

          {canShare && (
            <ShareFilePanel
              active={Boolean(receipt)}
              ready={Boolean(settings)}
              phone={phone}
              partyName={name}
              showToast={showToast}
              onShared={() => {}}
              makeFile={makeFile}
              fileLink={fileLink}
            />
          )}

          <ActionButton tone="secondary" icon={<Check className="h-5 w-5" />} label={t('done')} onClick={onClose} className="w-full" />
        </div>
      )}
      {receipt && settings && (
        <ReceiptPreviewModal
          open={previewOpen}
          lines={paymentReceiptLinesFor(receipt, settings)}
          widthMm={settings.printerWidthMm}
          onClose={() => setPreviewOpen(false)}
          onPrint={print}
          busy={printing}
        />
      )}
    </AppModal>
  );
}

function modeText(mode: string, t: ReturnType<typeof useT>['t']): string {
  if (mode === 'cash') return t('pay_cash');
  if (mode === 'upi') return t('pay_upi');
  return mode;
}
