/**
 * Sending one customer their statement on WhatsApp, from their account page:
 * one table of the chosen bills (date, bill no, items, transport / bilty,
 * amount, paid, balance) with what is due and a QR to pay. A full copy of
 * each bill can go after it. The shop picks the bills (the ones with udhaar
 * left are picked to start with), sees every page before sending, and sends
 * it as one PDF or as pictures.
 *
 * With the Android helper app the customer's chat opens by itself with the
 * file attached (pictures: one after another). Otherwise the phone's share
 * menu opens with the file(s): tap WhatsApp, then the customer.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckSquare, Download, Eye, FileText, Image as ImageIcon, MessageCircle, RefreshCw, Send, Square, Truck } from 'lucide-react';
import { AppModal } from '../../components/AppModal';
import { FormInput } from '../../components/FormInput';
import { ImageViewer } from '../../components/ImageViewer';
import { billDue, type CustomerAccount } from '../account';
import { fetchSaleByClientId, uploadSharedBill } from '../db';
import { billLabel, billTitle, formatBillDate, istToday } from '../fy';
import { useT } from '../i18n';
import { formatRupees } from '../money';
import { billPage, packPdfFile, pageFile, statementPages, type PackPage } from '../share/accountPack';
import { buildStatement } from '../statement';
import { downloadFile, shareFile, shareFiles } from '../share/shareBill';
import {
  canOpenChatDirectly,
  canUseHelper,
  helperBatchList,
  helperBatchMissing,
  openBatchInHelper,
  openInHelper,
  setHelperBatchMissing,
  setHelperMissing,
  whatsAppNumber,
} from '../share/whatsapp';
import { toPhoneDigits } from '../states';
import type { ShopInvoice, ShopParty, ShopSettings } from '../types';
import { spacedNumber } from './DueReminders';
import { ActionButton, Segmented } from './ui';
import { HelperInstallCard } from './WhatsAppHelper';

type Format = 'pdf' | 'image';

/** One page ready to show and send. */
interface ShownPage {
  page: PackPage;
  url: string;
  label: string;
  /** What is due on it, for the helper's list. */
  amount: number;
}

/** More bills than this in one go make a file too big for WhatsApp on a slow phone. */
const MAX_BILLS = 30;

interface SendAccountBillsProps {
  open: boolean;
  onClose: () => void;
  party: ShopParty;
  account: CustomerAccount;
  settings: ShopSettings | null;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

/** A bill's page changes when it is paid, edited or cancelled: it is drawn again. */
const billKey = (b: ShopInvoice) => ['bill', b.clientId, b.total, b.paidAmount, b.status, b.version ?? 1].join('|');

export function SendAccountBillsSheet({ open, onClose, party, account, settings, showToast }: SendAccountBillsProps) {
  const { t } = useT();
  const today = istToday();
  const owes = account.total > 0;
  // Cancelled bills are not sent; newest first, as on the account page.
  const bills = useMemo(() => account.bills.filter((b) => b.status === 'active'), [account.bills]);
  const dueIds = useMemo(() => bills.filter((b) => billDue(b) > 0).map((b) => b.clientId), [bills]);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  // A full copy of each bill after the statement.
  const [withCopies, setWithCopies] = useState(false);
  const [format, setFormat] = useState<Format>('pdf');
  const [direct, setDirect] = useState(() => canOpenChatDirectly());
  const [batchMissing, setBatchMissing] = useState(() => helperBatchMissing());
  const [typedNumber, setTypedNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);

  // The pages for what is picked now, drawn one after another.
  const [shown, setShown] = useState<ShownPage[] | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [prepFailed, setPrepFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  // Ready to send at the tap (the phone only opens WhatsApp straight after one).
  const [pdf, setPdf] = useState<File | null>(null);
  const [link, setLink] = useState<{ key: string; url: string } | null>(null);
  const [linkFailed, setLinkFailed] = useState(false);

  const fullBills = useRef(new Map<string, Promise<ShopInvoice>>());
  const partCache = useRef(new Map<string, Promise<PackPage[]>>());
  const previewUrls = useRef(new Map<string, string>());
  const uploads = useRef(new Map<string, Promise<string>>());
  const prepSeq = useRef(0);

  // Each opening starts with the udhaar bills picked.
  useEffect(() => {
    if (!open) {
      prepSeq.current++;
      return;
    }
    setSelected(new Set(dueIds.slice(0, MAX_BILLS)));
    setWithCopies(false);
    setFormat('pdf');
    setDirect(canOpenChatDirectly());
    setBatchMissing(helperBatchMissing());
    setTypedNumber('');
    setViewing(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Pictures for the preview are let go when the sheet closes or the customer changes.
  useEffect(() => {
    const urls = previewUrls.current;
    const cache = partCache.current;
    const full = fullBills.current;
    const up = uploads.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
      cache.clear();
      full.clear();
      up.clear();
    };
  }, [open, party.id]);

  const picked = useMemo(() => bills.filter((b) => selected.has(b.clientId)), [bills, selected]);
  // The bills oldest first, as in the statement.
  const oldestFirst = useMemo(() => [...picked].reverse(), [picked]);
  const hasStatement = picked.length > 0 || owes;
  /** What is being sent, in order: the statement (one page or more), then each bill's copy if wanted. */
  const partKeys = useMemo(() => {
    const statementKey = [
      'statement',
      today,
      account.total,
      account.payments.length,
      ...oldestFirst.map((b) => `${billKey(b)}|${b.bilty?.biltyNo ?? ''}|${b.bilty?.transportName ?? ''}`),
    ].join('~');
    return [...(hasStatement ? [statementKey] : []), ...(withCopies ? oldestFirst.map(billKey) : [])];
  }, [today, account.total, account.payments.length, oldestFirst, hasStatement, withCopies]);
  const packKey = partKeys.join('#');

  const fullBill = (bill: ShopInvoice): Promise<ShopInvoice> => {
    // A bill still on this phone already has its lines; the account list has none.
    if (bill.lines.length > 0) return Promise.resolve(bill);
    let full = fullBills.current.get(bill.clientId);
    if (!full) {
      full = fetchSaleByClientId(bill.clientId).then((found) => {
        if (!found) throw new Error(t('loadFailed'));
        // The list copy may know a newer bilty than the one fetched earlier.
        return { ...found, bilty: bill.bilty ?? found.bilty };
      });
      fullBills.current.set(bill.clientId, full);
      full.catch(() => fullBills.current.delete(bill.clientId));
    }
    return full;
  };

  const partFor = (key: string): Promise<PackPage[]> => {
    let part = partCache.current.get(key);
    if (!part) {
      if (!settings) return Promise.reject(new Error(t('loadFailed')));
      const s = settings;
      if (key.startsWith('statement~')) {
        part = Promise.all(oldestFirst.map(fullBill)).then((full) =>
          statementPages(buildStatement({ party, account, bills: full }), s, today)
        );
      } else {
        const bill = picked.find((b) => billKey(b) === key);
        part = bill ? fullBill(bill).then(async (full) => [await billPage(full, s)]) : Promise.reject(new Error(t('loadFailed')));
      }
      partCache.current.set(key, part);
      part.catch(() => partCache.current.delete(key));
    }
    return part;
  };

  // Draws the pages for what is picked (one part at a time: a phone has little memory).
  useEffect(() => {
    if (!open || !settings) return;
    const seq = ++prepSeq.current;
    setShown(null);
    setPdf(null);
    setLink(null);
    setLinkFailed(false);
    setPrepFailed(false);
    setProgress({ done: 0, total: partKeys.length });
    if (partKeys.length === 0) {
      setShown([]);
      return;
    }
    // A short wait while bills are being ticked, so each tap does not start drawing.
    const timer = window.setTimeout(async () => {
      const out: ShownPage[] = [];
      try {
        for (const key of partKeys) {
          const part = await partFor(key);
          if (seq !== prepSeq.current) return;
          const bill = key.startsWith('statement~') ? null : picked.find((b) => billKey(b) === key);
          part.forEach((page, i) => {
            const urlKey = `${key}#${page.key}`;
            let url = previewUrls.current.get(urlKey);
            if (!url) {
              url = URL.createObjectURL(page.blob);
              previewUrls.current.set(urlKey, url);
            }
            out.push({
              page,
              url,
              label: bill
                ? t('sendBillsCopyLabel', { bill: billLabel(bill.billNumber) ?? t('numberOnUpload') })
                : part.length > 1
                  ? t('sendStatementPart', { n: i + 1, total: part.length })
                  : t('sendStatement'),
              amount: bill ? billDue(bill) || bill.total : Math.max(0, account.total),
            });
          });
          setProgress({ done: partKeys.indexOf(key) + 1, total: partKeys.length });
        }
        setShown(out);
      } catch (err) {
        if (seq !== prepSeq.current) return;
        console.warn('The pages to send could not be made:', err);
        setPrepFailed(true);
      }
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settings, packKey, retry]);

  const pages = useMemo(() => shown?.map((p) => p.page) ?? null, [shown]);

  // The PDF is made as soon as the pages are, so the tap shares it at once.
  useEffect(() => {
    if (!pages || pages.length === 0 || format !== 'pdf' || !settings) return;
    let cancelled = false;
    packPdfFile(pages, party.name, settings.shopName)
      .then((file) => !cancelled && setPdf(file))
      .catch((err) => {
        console.warn('The PDF could not be made:', err);
        if (!cancelled) setPrepFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [pages, format, settings, party.name]);

  const savedNumber = whatsAppNumber(party.phone);
  const batch = direct && !batchMissing;
  // The helper opens the chat by itself; otherwise the share menu opens.
  const viaHelper = direct && (format === 'pdf' || batch);
  const askNumber = viaHelper && !savedNumber;
  const number = savedNumber ?? whatsAppNumber(typedNumber);
  const numberIncomplete = askNumber && typedNumber !== '' && !number;

  const upload = (key: string, file: File): Promise<string> => {
    let url = uploads.current.get(key);
    if (!url) {
      url = uploadSharedBill(file);
      uploads.current.set(key, url);
      url.catch(() => uploads.current.delete(key));
    }
    return url;
  };

  /** Pictures for the helper: each one online, then the list it goes through (same chat each time). */
  const uploadPictureList = async (list: ShownPage[], to: string | null): Promise<string> => {
    const urls = await Promise.all(list.map(({ page }) => upload(`img|${packKey}|${page.key}`, pageFile(page))));
    const json = helperBatchList(
      list.map((item, i) => ({
        name: `${party.name} · ${item.label}`,
        number: to,
        url: urls[i],
        fileName: item.page.fileName,
        mimeType: 'image/jpeg',
        amount: formatRupees(item.amount),
      }))
    );
    return uploadSharedBill(new File([json], 'Akshay-Traders-Account.json', { type: 'application/json' }));
  };

  // With the helper, the file goes online ahead too.
  const linkKey = `${format}#${packKey}#${number ?? ''}`;
  useEffect(() => {
    if (!direct || !shown || !pages || pages.length === 0) return;
    if (format === 'image' && !batch) return;
    if (format === 'pdf' && !pdf) return;
    let cancelled = false;
    setLinkFailed(false);
    const ready = format === 'pdf' ? upload(`pdf|${packKey}`, pdf as File) : uploadPictureList(shown, number);
    ready
      .then((url) => !cancelled && setLink({ key: linkKey, url }))
      .catch(() => !cancelled && setLinkFailed(true));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direct, batch, pages, pdf, format, linkKey]);

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    try {
      await task();
    } catch (err) {
      showToast(`${t('shareFailed')} ${err instanceof Error ? err.message : ''}`.trim(), 'error');
    } finally {
      setBusy(false);
    }
  };

  const send = () =>
    run(async () => {
      if (!pages || pages.length === 0) return;
      const helperReady = direct && link?.key === linkKey;
      if (format === 'pdf') {
        if (!pdf) return;
        if (direct) {
          if (!helperReady) return showToast(t('shareUploadFailed'), 'error');
          if (await openInHelper(link.url, number, pdf.name, pdf.type)) {
            showToast(t('sendBillsSent', { name: party.name }), 'success');
            onClose();
          } else setDirect(false);
          return;
        }
        const outcome = await shareFile(pdf);
        if (outcome === 'saved') showToast(t('fileSaved'), 'info');
        if (outcome !== 'cancelled') onClose();
        return;
      }
      if (batch) {
        if (!helperReady) return showToast(t('shareUploadFailed'), 'error');
        if (await openBatchInHelper(link.url)) {
          showToast(t('sendBillsSent', { name: party.name }), 'success');
          onClose();
        } else setBatchMissing(true);
        return;
      }
      const outcome = await shareFiles(pages.map(pageFile));
      if (outcome === 'saved') showToast(t('fileSaved'), 'info');
      if (outcome !== 'cancelled') onClose();
    });

  const save = () =>
    run(async () => {
      if (!pages || pages.length === 0) return;
      if (format === 'pdf') {
        if (pdf) downloadFile(pdf);
      } else pages.forEach((page) => downloadFile(pageFile(page)));
      showToast(t('fileSaved'), 'success');
    });

  /** The PDF itself, in the phone's PDF viewer. */
  const openPdf = () => {
    if (!pdf) return;
    const url = URL.createObjectURL(pdf);
    const win = window.open(url, '_blank');
    if (!win) downloadFile(pdf);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const helperDownloaded = () => {
    setHelperMissing(false);
    setHelperBatchMissing(false);
    setBatchMissing(false);
    setDirect(true);
  };

  const toggle = (clientId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(clientId)) next.delete(clientId);
      else if (next.size < MAX_BILLS) next.add(clientId);
      else showToast(t('sendBillsMax', { n: MAX_BILLS }), 'info');
      return next;
    });

  // Known once the pages are drawn (a long statement takes more than one).
  const pageCount = pages?.length ?? partKeys.length;
  const preparing = partKeys.length > 0 && pages === null && !prepFailed;
  const readyToSend =
    pages !== null &&
    pages.length > 0 &&
    (format === 'image' || pdf !== null) &&
    (!direct || (format === 'image' && !batch) || link?.key === linkKey);
  const pickedDue = picked.reduce((sum, b) => sum + billDue(b), 0);

  const sendLabel =
    format === 'pdf'
      ? pageCount === 1
        ? t('sendBillsPdfOne')
        : t('sendBillsPdf', { n: pageCount })
      : pageCount === 1
        ? t('sendBillsImageOne')
        : t('sendBillsImages', { n: pageCount });

  const hint = numberIncomplete
    ? t('shareNumberIncomplete')
    : viaHelper
      ? number
        ? format === 'image' && batch && pageCount > 1
          ? t('sendBillsDirectMany', { name: party.name, phone: spacedNumber(number) })
          : t('shareDirectTo', { name: savedNumber ? party.name : spacedNumber(number), phone: spacedNumber(number) })
        : t('shareDirectPick')
      : number
        ? t('shareWhatsAppPick', { name: party.name, phone: spacedNumber(number) })
        : t('shareWhatsAppHint');

  return (
    <AppModal
      open={open}
      onClose={onClose}
      title={t('sendBillsTitle')}
      description={`${party.name}${owes ? ` · ${t('acctTotalUdhaar')} ${formatRupees(account.total)}` : ''}`}
      icon={<MessageCircle className="h-5 w-5" />}
      accent="emerald"
      fullHeight
    >
      <div className="space-y-4" data-testid="send-account-bills">
        {/* What goes in: the statement, and which bills. */}
        <section className="space-y-2">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2.5">
            <p className="text-base font-bold text-slate-900">{t('sendStatement')}</p>
            <p className="text-sm text-slate-600 leading-snug">{t('sendStatementTableHint')}</p>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <p className="text-sm font-bold text-slate-700">
              {t('sendBillsPicked', { n: picked.length, total: bills.length })}
              {pickedDue > 0 && <span className="font-semibold text-red-700"> · {t('acctUdhaarLeft', { amount: formatRupees(pickedDue) })}</span>}
            </p>
          </div>
          {bills.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <QuickPick
                label={t('sendBillsPickDue', { n: dueIds.length })}
                active={dueIds.length > 0 && picked.length === dueIds.length && dueIds.every((id) => selected.has(id))}
                disabled={dueIds.length === 0}
                onClick={() => setSelected(new Set(dueIds.slice(0, MAX_BILLS)))}
              />
              <QuickPick
                label={t('sendBillsPickAll', { n: bills.length })}
                active={picked.length === bills.length}
                onClick={() => setSelected(new Set(bills.slice(0, MAX_BILLS).map((b) => b.clientId)))}
              />
              <QuickPick label={t('sendBillsPickNone')} active={picked.length === 0} onClick={() => setSelected(new Set())} />
            </div>
          )}
          {bills.length === 0 ? (
            <p className="p-4 text-center text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-xl">{t('acctNoBills')}</p>
          ) : (
            <ul className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden max-h-72 overflow-y-auto" data-testid="send-bill-list">
              {bills.map((bill) => {
                const due = billDue(bill);
                const checked = selected.has(bill.clientId);
                return (
                  <li key={bill.clientId}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      onClick={() => toggle(bill.clientId)}
                      className={`w-full min-h-14 flex items-center gap-3 px-3 py-2 text-left cursor-pointer ${checked ? 'bg-emerald-50/50' : 'hover:bg-slate-50'}`}
                    >
                      {checked ? (
                        <CheckSquare className="h-5 w-5 shrink-0 text-emerald-600" />
                      ) : (
                        <Square className="h-5 w-5 shrink-0 text-slate-400" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block text-base font-bold text-slate-900 truncate">{billTitle(bill) ?? t('numberOnUpload')}</span>
                        <span className="block text-sm text-slate-500">{formatBillDate(bill.billDate)}</span>
                        {bill.bilty && (
                          <span className="flex items-center gap-1 text-xs font-semibold text-slate-600 truncate">
                            <Truck className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <span className="truncate">
                              {[bill.bilty.biltyNo ? t('biltyNoShort', { no: bill.bilty.biltyNo }) : '', bill.bilty.transportName]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-base font-extrabold tabular-nums text-slate-900">{formatRupees(bill.total)}</span>
                        <span
                          className={`inline-block mt-0.5 px-2 py-0.5 text-xs font-bold rounded-full ${
                            due > 0 ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'
                          }`}
                        >
                          {due > 0 ? t('acctUdhaarLeft', { amount: formatRupees(due) }) : t('status_paid')}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {picked.length > 0 && (
            <label className="flex min-h-12 items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 cursor-pointer">
              <input
                type="checkbox"
                checked={withCopies}
                onChange={() => setWithCopies((v) => !v)}
                className="h-5 w-5 accent-emerald-600 shrink-0"
                data-testid="send-with-copies"
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-slate-900">{t('sendBillsWithCopies')}</span>
                <span className="block text-xs text-slate-500">{t('sendBillsWithCopiesHint')}</span>
              </span>
            </label>
          )}
        </section>

        {/* How it goes: one PDF, or pictures. */}
        <Segmented<Format>
          label={t('sendBillsAs')}
          value={format}
          options={[
            { value: 'pdf', label: t('sendBillsAsPdf') },
            { value: 'image', label: t('sendBillsAsImages') },
          ]}
          onChange={setFormat}
        />

        {/* Every page, as the customer will see it. */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-bold text-slate-700">
              {pageCount === 0 ? t('sendBillsNothing') : t('sendBillsPreview', { n: pageCount })}
            </p>
            {format === 'pdf' && pdf && (
              <button
                type="button"
                onClick={openPdf}
                className="shrink-0 whitespace-nowrap min-h-10 px-3 flex items-center gap-1.5 rounded-lg text-sm font-bold text-emerald-800 hover:bg-emerald-50 cursor-pointer"
                data-testid="send-open-pdf"
              >
                <Eye className="h-4 w-4" />
                {t('sendBillsOpenPdf')}
              </button>
            )}
          </div>
          {preparing && (
            <div className="space-y-1.5">
              <p className="text-sm text-slate-600">{t('sendBillsPreparing', { n: progress.done, total: progress.total })}</p>
              <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${(progress.done / Math.max(progress.total, 1)) * 100}%` }}
                />
              </div>
            </div>
          )}
          {prepFailed && (
            <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 space-y-2">
              <p className="text-sm font-semibold text-red-800">{t('sendBillsPrepareFailed')}</p>
              <ActionButton
                tone="secondary"
                icon={<RefreshCw className="h-5 w-5" />}
                label={t('tryAgain')}
                onClick={() => setRetry((n) => n + 1)}
                className="w-full"
              />
            </div>
          )}
          {shown && shown.length > 0 && (
            <ol className="grid grid-cols-2 @lg:grid-cols-3 gap-2" data-testid="send-preview">
              {shown.map((item, i) => (
                <li key={`${item.page.key}-${i}`}>
                  <button
                    type="button"
                    onClick={() => setViewing(i)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 overflow-hidden text-left cursor-pointer hover:border-emerald-400"
                    aria-label={t('sendBillsViewPage', { n: i + 1, name: item.label })}
                  >
                    <img src={item.url} alt="" className="w-full h-44 object-cover object-top bg-white" />
                    <span className="flex items-center justify-between gap-2 px-2 py-1.5 border-t border-slate-200 bg-white">
                      <span className="min-w-0 truncate text-xs font-bold text-slate-800">{item.label}</span>
                      <span className="shrink-0 text-xs font-semibold text-slate-400">
                        {format === 'pdf' ? t('sendBillsPage', { n: i + 1 }) : i + 1}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>

        {/* Send. */}
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 space-y-3">
          {askNumber && (
            <FormInput
              label={t('shareNumberOptional')}
              type="tel"
              inputMode="numeric"
              value={typedNumber}
              onChange={(e) => setTypedNumber(toPhoneDigits(e.target.value))}
              placeholder="98XXXXXXXX"
              accent="emerald"
            />
          )}
          <ActionButton
            tone="success"
            size="lg"
            icon={format === 'pdf' ? <FileText className="h-5 w-5" /> : pageCount > 1 ? <Send className="h-5 w-5" /> : <ImageIcon className="h-5 w-5" />}
            label={sendLabel}
            busy={busy || (pageCount > 0 && !readyToSend && !prepFailed && !linkFailed)}
            disabled={pageCount === 0 || !readyToSend || numberIncomplete || !settings}
            onClick={send}
            className="w-full"
            data-testid="send-bills"
          />
          {linkFailed && <p className="text-sm font-semibold text-red-700">{t('shareUploadFailed')}</p>}
          <p className={`text-sm leading-snug ${numberIncomplete ? 'font-semibold text-red-700' : 'text-emerald-900/80'}`}>{hint}</p>
        </div>

        {canUseHelper() && !direct && <HelperInstallCard onDownload={helperDownloaded} />}
        {canUseHelper() && direct && format === 'image' && batchMissing && pageCount > 1 && (
          <HelperInstallCard variant="update" onDownload={helperDownloaded} />
        )}

        <ActionButton
          tone="secondary"
          icon={<Download className="h-5 w-5" />}
          label={format === 'pdf' ? t('savePdf') : t('sendBillsSaveImages')}
          onClick={save}
          disabled={busy || !pages || pages.length === 0 || (format === 'pdf' && !pdf)}
          className="w-full"
        />
      </div>

      <ImageViewer
        open={viewing !== null && Boolean(shown?.[viewing])}
        src={viewing !== null ? (shown?.[viewing]?.url ?? null) : null}
        title={viewing !== null ? (shown?.[viewing]?.label ?? t('sendBillsPage', { n: viewing + 1 })) : undefined}
        subtitle={party.name}
        downloadName={viewing !== null ? pages?.[viewing]?.fileName.replace(/\.jpg$/, '') : undefined}
        onClose={() => setViewing(null)}
      />
    </AppModal>
  );
}

function QuickPick({ label, active, disabled, onClick }: { label: string; active: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={`min-h-10 px-3 rounded-full border text-sm font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
        active ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-white text-slate-700'
      }`}
    >
      {label}
    </button>
  );
}
