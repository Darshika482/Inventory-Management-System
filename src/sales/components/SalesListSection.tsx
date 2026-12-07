import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  CalendarDays,
  ChevronDown,
  CloudOff,
  Loader2,
  ReceiptText,
  RefreshCw,
  Trash2,
  Upload,
  User as UserIcon,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import type { User } from '../../types';
import { AppModal } from '../../components/AppModal';
import { DateRangePicker, type DateRangeValue } from '../../components/DateRangePicker';
import { describeDbError, type FriendlyError } from '../../lib/dbErrors';
import {
  deleteSaleBill,
  fetchBillPayments,
  fetchPaidOnAccount,
  fetchBillVersions,
  fetchDueSales,
  fetchRecentSales,
  fetchSaleByClientId,
  fetchSales,
  fetchShopParties,
  fetchUserNames,
  type BillPayment,
  type BillVersion,
} from '../db';
import { ReceiveOldBalanceModal, ReceivePaymentModal, type OldBalanceDue } from './ReceivePayment';
import { PaymentReceiptSheet } from './PaymentReceiptSheet';
import { pastBillPaymentReceipt, type PaymentReceipt } from '../paymentReceipt';
import { loadWithCache } from '../cache';
import { loadLocalFirst, localCopy } from '../../lib/localFirst';
import { billLabel, billTimeLabel, billTitle, formatBillDate, formatIstTime, istToday } from '../fy';
import { useT } from '../i18n';
import { unitLabel } from '../labels';
import { formatQty, formatRupees, mulDivRound, paiseToInput } from '../money';
import { listQueuedSales, onBillsSynced, syncOutbox } from '../outbox';
import type { SaleBilty, ShopInvoice, ShopParty } from '../types';
import { ImageViewer } from '../../components/ImageViewer';
import { BiltyEditor, biltyText } from './BiltyEditor';
import { ActionButton, ErrorState, InfoRow, LoadingState, PageHeader, PageShell, PickerField } from './ui';
import { useBackDismiss } from '../../lib/backGuard';
import { ShowMoreButton, useShowMore } from '../../components/ShowMore';
import { EDIT_BILL_KEY, OPEN_BILL_KEY } from './NewSaleSection';
import { ReceiptPreviewModal, openPrinterHelp, printDetail, printMessageKey } from './PrintUi';
import { ShareBillButton } from './ShareBill';
import { DueRemindersSheet, dueBreakdown, spacedNumber } from './DueReminders';
import { CustomerAccountModal } from './CustomerAccount';
import { buildDueReminders, type DueReminder } from '../reminders';
import { printBill, receiptLinesFor } from '../print/printBill';
import { connectPrinter } from '../print/printer';
import { fetchShopSettings } from '../db';
import type { ShopSettings } from '../types';
import { Eye, HandCoins, MoreVertical, NotebookPen, Pencil, Printer, Truck } from 'lucide-react';

interface SalesListSectionProps {
  currentUser: User;
  onNavigate: (section: string) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

/** 'due': every bill with a balance left, whatever its date. */
type Preset = 'today' | 'due' | 'yesterday' | 'last7Days' | 'thisMonth' | 'custom';

function shiftDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function presetRange(preset: Exclude<Preset, 'custom' | 'due'>): DateRangeValue {
  const today = istToday();
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: shiftDays(today, -1), to: shiftDays(today, -1) };
    case 'last7Days':
      return { from: shiftDays(today, -6), to: today };
    case 'thisMonth':
      return { from: `${today.slice(0, 7)}-01`, to: today };
  }
}

const ALL_PARTIES = '';

/**
 * The bills of the last list looked at, kept on this phone so opening the
 * page shows them at once. One list only, so the saved copies never pile up.
 */
const savedList = localCopy<{ view: string; bills: ShopInvoice[] }>('shop-sales-list');

/** Staff see only this many of the newest bills. */
const STAFF_BILL_LIMIT = 5;

export function SalesListSection({ currentUser, onNavigate, showToast }: SalesListSectionProps) {
  const isStaff = currentUser.role !== 'Admin';
  const { t } = useT();
  const [preset, setPreset] = useState<Preset>('today');
  const [range, setRange] = useState<DateRangeValue>(() => presetRange('today'));
  const [partyId, setPartyId] = useState(ALL_PARTIES);
  const [parties, setParties] = useState<ShopParty[]>([]);
  const [userNames, setUserNames] = useState<Record<string, string>>({});
  const [serverBills, setServerBills] = useState<ShopInvoice[]>([]);
  const [queuedBills, setQueuedBills] = useState<ShopInvoice[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<FriendlyError | null>(null);
  const [openClientId, setOpenClientId] = useState<string | null>(() => {
    try {
      const id = sessionStorage.getItem(OPEN_BILL_KEY);
      sessionStorage.removeItem(OPEN_BILL_KEY);
      return id;
    } catch {
      return null;
    }
  });
  const [isRetrying, setIsRetrying] = useState(false);
  const [settings, setSettings] = useState<ShopSettings | null>(null);
  // Owner: send every customer who owes money a reminder picture on WhatsApp.
  const [remindOpen, setRemindOpen] = useState(false);
  // Udhaar view: money received without a bill (on account), by customer.
  const [paidOnAccount, setPaidOnAccount] = useState<Map<string, number>>(() => new Map());
  // Owner: a customer paying towards their old balance (from before the app).
  const [oldPaying, setOldPaying] = useState<OldBalanceDue | null>(null);
  // Owner: the bill being asked about before it is deleted.
  const [deleting, setDeleting] = useState<ShopInvoice | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  // Owner: one customer's whole account (bills, old balance, udhaar parts).
  const [accountParty, setAccountParty] = useState<ShopParty | null>(null);

  const confirmDelete = async () => {
    const bill = deleting;
    if (!bill?.id) return;
    setIsDeleting(true);
    try {
      const { keptPayments } = await deleteSaleBill(bill.id);
      const left = serverBills.filter((b) => b.clientId !== bill.clientId);
      setServerBills(left);
      savedList.write({ view, bills: left });
      if (openClientId === bill.clientId) setOpenClientId(null);
      setDeleting(null);
      const label = billLabel(bill.billNumber) ?? '';
      showToast(
        keptPayments > 0
          ? t('billDeletedKept', { bill: label, amount: formatRupees(keptPayments) })
          : t('billDeleted', { bill: label }),
        'success'
      );
    } catch (err) {
      showToast(describeDbError(err, t('billDeleteFailed')).message, 'error');
    } finally {
      setIsDeleting(false);
    }
  };

  const showDue = !isStaff && preset === 'due';

  // Which list is on screen; a saved copy is only shown for the same list.
  const view = isStaff ? 'staff' : `${showDue ? 'due' : `${range.from}|${range.to}`}|${partyId}`;
  const [freshView, setFreshView] = useState<string | null>(null);
  // Only the newest load may change the list (filters can change mid-load).
  const loadSeq = useRef(0);

  const loadBills = async () => {
    const seq = ++loadSeq.current;
    const current = () => seq === loadSeq.current;
    const loadingView = view;
    setIsLoading(true);
    setLoadError(null);
    setFreshView(null);
    const queued = await listQueuedSales();
    if (!current()) return;
    setQueuedBills(queued);
    try {
      const store = {
        read: async () => {
          const saved = await savedList.read();
          return saved && saved.view === loadingView ? saved.bills : null;
        },
        write: (bills: ShopInvoice[]) => savedList.write({ view: loadingView, bills }),
      };
      await loadLocalFirst(
        store,
        () =>
          isStaff
            ? fetchRecentSales(STAFF_BILL_LIMIT)
            : showDue
              ? fetchDueSales(partyId || null)
              : fetchSales({ from: range.from, to: range.to, partyId: partyId || null }),
        (bills, fresh) => {
          if (!current()) return;
          setServerBills(bills);
          setIsLoading(false);
          if (fresh) setFreshView(loadingView);
        }
      );
    } catch (err) {
      if (!current()) return;
      // Bills waiting on this phone can still be shown without the internet.
      if (queued.length === 0) setLoadError(describeDbError(err, 'Sale bills could not be loaded'));
      setServerBills([]);
    } finally {
      if (current()) setIsLoading(false);
    }
  };

  // A payment received here goes into the saved copy too.
  useEffect(() => {
    if (freshView === view) savedList.write({ view, bills: serverBills });
  }, [freshView, view, serverBills]);

  useEffect(() => {
    loadWithCache('settings', fetchShopSettings)
      .then((r) => setSettings(r.data))
      .catch(() => {});
    loadWithCache('parties', fetchShopParties)
      .then((r) => setParties(r.data))
      .catch(() => {});
    fetchUserNames()
      .then(setUserNames)
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadBills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range.from, range.to, partyId, showDue]);

  useEffect(() => {
    if (!showDue) return;
    fetchPaidOnAccount()
      .then(setPaidOnAccount)
      .catch(() => {});
  }, [showDue]);

  // A bill that finishes uploading moves from "waiting" to the server list.
  useEffect(() => onBillsSynced(() => void loadBills()), [range.from, range.to, partyId, showDue]); // eslint-disable-line react-hooks/exhaustive-deps

  const bills = useMemo(() => {
    const onServer = new Set(serverBills.map((b) => b.clientId));
    const waiting = queuedBills.filter(
      (b) =>
        !onServer.has(b.clientId) &&
        (isStaff ||
          ((!partyId || b.partyId === partyId) &&
            (showDue
              ? b.status === 'active' && b.total > b.paidAmount
              : b.billDate >= range.from && b.billDate <= range.to)))
    );
    // A bill paid off just now leaves the Udhaar list straight away.
    const all = [...waiting, ...serverBills].filter((b) => !showDue || b.total > b.paidAmount);
    return isStaff ? all.slice(0, STAFF_BILL_LIMIT) : all;
  }, [serverBills, queuedBills, range, partyId, isStaff, showDue]);

  // Long lists draw their first bills only; totals still use them all.
  const shownBills = useShowMore(bills, view);

  const activeBills = useMemo(() => bills.filter((b) => b.status === 'active'), [bills]);
  const total = activeBills.reduce((sum, b) => sum + b.total, 0);
  const totalDue = activeBills.reduce((sum, b) => sum + Math.max(0, b.total - b.paidAmount), 0);

  // Udhaar view: everyone who owes money, biggest first: their old balance (from
  // before the app) + what is left on their bills − money paid on account.
  const dueCustomers = useMemo(
    () => (showDue ? buildDueReminders({ parties, dueBills: activeBills, paidOnAccount }) : []),
    [showDue, parties, activeBills, paidOnAccount]
  );
  // Walk-in bills with a balance: no customer to put them under.
  const walkInDue = useMemo(() => {
    const walkIn = showDue ? activeBills.filter((b) => !b.partyId && !b.partyName.trim()) : [];
    return { bills: walkIn.length, due: walkIn.reduce((sum, b) => sum + Math.max(0, b.total - b.paidAmount), 0) };
  }, [activeBills, showDue]);
  const totalUdhaar = dueCustomers.reduce((sum, r) => sum + r.total, 0) + walkInDue.due;
  const shownCustomers = useShowMore<DueReminder>(dueCustomers, `customers|${view}`);
  /** What is left of a customer's old balance after what they paid towards it. */
  const oldBalanceLeft = (id: string) => {
    const party = parties.find((p) => p.id === id);
    return party ? Math.max(0, party.openingBalance - (paidOnAccount.get(id) ?? 0)) : 0;
  };
  // One customer chosen in the Udhaar view: their old balance, to receive against.
  const chosenParty = showDue && partyId ? parties.find((p) => p.id === partyId) : undefined;
  const chosenOldLeft = chosenParty ? oldBalanceLeft(chosenParty.id) : 0;
  // What the chosen customer owes in all: old balance + bills − paid towards the old balance.
  const chosenTotal = chosenParty ? (dueCustomers.find((r) => r.partyId === chosenParty.id)?.total ?? 0) : 0;
  const openBill = openClientId ? bills.find((b) => b.clientId === openClientId) ?? null : null;

  const choosePreset = (next: Preset) => {
    setPreset(next);
    if (next !== 'custom' && next !== 'due') setRange(presetRange(next));
  };

  const retryUploads = async () => {
    setIsRetrying(true);
    try {
      const done = await syncOutbox(true);
      if (done.length) showToast(t('billSaved', { number: done.map((d) => billLabel(d.billNumber)).join(', ') }), 'success');
      // Still not uploaded: say why, instead of leaving the same red label.
      const stuck = (await listQueuedSales()).filter((b) => b.syncState !== 'synced');
      if (stuck.length > 0 && done.length === 0) {
        const failed = stuck.find((b) => b.syncState === 'failed');
        showToast(failed?.syncError || t('retryUploadOffline'), 'error');
      }
      await loadBills();
    } finally {
      setIsRetrying(false);
    }
  };

  if (loadError) return <ErrorState error={loadError} onRetry={loadBills} />;

  const presets: { id: Preset; label: string }[] = [
    { id: 'today', label: t('today') },
    { id: 'due', label: t('dueFilter') },
    { id: 'yesterday', label: t('yesterday') },
    { id: 'last7Days', label: t('last7Days') },
    { id: 'thisMonth', label: t('thisMonth') },
    { id: 'custom', label: t('customDates') },
  ];

  return (
    <PageShell>
      <PageHeader
        title={t('salesTitle')}
        icon={<ReceiptText className="h-5 w-5" />}
        actions={
          <ActionButton tone="secondary" icon={<RefreshCw className="h-5 w-5" />} label={t('refresh')} onClick={loadBills} />
        }
      />

      {!isStaff && (
      <div className="space-y-2">
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => choosePreset(p.id)}
              className={`shrink-0 min-h-12 px-4 flex items-center gap-1.5 rounded-full border text-sm font-bold cursor-pointer whitespace-nowrap ${
                preset === p.id
                  ? p.id === 'due'
                    ? 'bg-red-600 border-red-600 text-white'
                    : 'bg-[#0F172A] border-[#0F172A] text-white'
                  : p.id === 'due'
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-white border-slate-200 text-slate-700'
              }`}
            >
              {p.id === 'custom' && <CalendarDays className="h-4 w-4" />}
              {p.id === 'due' && <NotebookPen className="h-4 w-4" />}
              {p.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 @xl:grid-cols-2 gap-2">
          {preset === 'custom' && (
            <DateRangePicker value={range} onChange={(value) => setRange(value)} disableFuture />
          )}
          <PickerField
            label={t('customer')}
            title={t('chooseCustomer')}
            icon={<Users className="h-5 w-5" />}
            value={partyId}
            options={[
              { value: ALL_PARTIES, label: t('allCustomers') },
              ...parties.map((p) => ({ value: p.id, label: p.name, description: p.phone })),
            ]}
            onChange={setPartyId}
            searchable
          />
        </div>
      </div>
      )}

      {showDue && (
        <ActionButton
          tone="success"
          size="lg"
          icon={<BellRing className="h-5 w-5" />}
          label={t('remindAll')}
          onClick={() => setRemindOpen(true)}
          disabled={!settings}
          className="w-full"
          data-testid="remind-open"
        />
      )}

      {chosenParty && (
        <button
          type="button"
          onClick={() => setAccountParty(chosenParty)}
          className="w-full flex items-center justify-between gap-3 bg-white border border-red-200 rounded-xl px-4 py-3 text-left cursor-pointer hover:bg-red-50/50"
          data-testid="due-chosen-total"
        >
          <span className="min-w-0">
            <span className="block text-base font-semibold text-slate-600">{t('acctTotalUdhaar')}</span>
            <span className="block text-sm text-slate-500">{t('dueChosenTap')}</span>
          </span>
          <span className="shrink-0 text-right">
            <span className="block text-lg font-extrabold tabular-nums text-red-700">{formatRupees(chosenTotal)}</span>
            <span className="block text-sm font-semibold text-slate-500">
              {t('dueSummary', { n: activeBills.length, amount: formatRupees(totalDue) })}
            </span>
          </span>
        </button>
      )}

      {!chosenParty && (
      <div className="flex items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-4 py-3">
        <span className="text-base font-semibold text-slate-600">
          {isStaff ? (
            t('lastBills', { n: STAFF_BILL_LIMIT })
          ) : showDue && !partyId ? (
            t('dueAllTitle')
          ) : showDue ? (
            t('dueTitle')
          ) : (
            <>
              {formatBillDate(range.from)}
              {range.to !== range.from && ` – ${formatBillDate(range.to)}`}
            </>
          )}
        </span>
        {/* Staff do not see the money total, only the owner does. */}
        {!isStaff && (
          <span className={`text-lg font-extrabold tabular-nums text-right ${showDue ? 'text-red-700' : 'text-slate-900'}`}>
            {showDue && !partyId ? (
              <>
                {formatRupees(totalUdhaar)}
                <span className="block text-sm font-semibold text-slate-500">
                  {t('dueAllCustomers', { n: dueCustomers.length })}
                </span>
              </>
            ) : showDue ? (
              t('dueSummary', { n: activeBills.length, amount: formatRupees(totalDue) })
            ) : (
              t('billsSummary', { n: activeBills.length, amount: formatRupees(total) })
            )}
          </span>
        )}
      </div>
      )}

      {/* Everyone who owes money (old balances too); tap one with bills to see only their bills. */}
      {showDue && !partyId && (dueCustomers.length > 0 || walkInDue.bills > 0) && !isLoading && (
        <section className="bg-white border border-red-200 rounded-xl overflow-hidden" data-testid="due-customers">
          <p className="px-4 pt-3 pb-2 text-sm font-bold text-slate-700">
            {t('dueCustomersCount', { n: dueCustomers.length })}
          </p>
          <ul className="divide-y divide-slate-100">
            {shownCustomers.visible.map((r) => {
              const canOpen = Boolean(r.partyId);
              const oldLeft = r.partyId ? oldBalanceLeft(r.partyId) : 0;
              return (
                <li key={r.key}>
                  <button
                    type="button"
                    disabled={!canOpen}
                    onClick={() => r.partyId && setPartyId(r.partyId)}
                    className="w-full min-h-14 px-4 py-2 flex items-center justify-between gap-3 text-left cursor-pointer disabled:cursor-default hover:bg-red-50/50"
                  >
                    <span className="min-w-0">
                      <span className="block text-base font-bold text-slate-900 truncate">{r.name}</span>
                      <span className="block text-sm text-slate-500 leading-snug">
                        {[r.phone ? spacedNumber(r.phone) : '', dueBreakdown(r, t)].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="shrink-0 text-lg font-extrabold text-red-700 tabular-nums">{formatRupees(r.total)}</span>
                  </button>
                  {r.partyId && oldLeft > 0 && (
                    <div className="px-4 pb-2.5 -mt-1">
                      <button
                        type="button"
                        onClick={() =>
                          setOldPaying({ partyId: r.partyId as string, name: r.name, left: oldLeft, totalDue: r.total, phone: r.phone ?? undefined })
                        }
                        className="min-h-10 inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-3 text-sm font-bold text-emerald-800 cursor-pointer hover:bg-emerald-100"
                        data-testid="receive-old-balance"
                      >
                        <HandCoins className="h-4 w-4" />
                        {t('receiveOldBalance')}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
            {shownCustomers.hidden === 0 && walkInDue.bills > 0 && (
              <li className="w-full min-h-14 px-4 py-2 flex items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-base font-bold text-slate-900 truncate">{t('cashSale')}</span>
                  <span className="block text-sm text-slate-500">
                    {walkInDue.bills === 1 ? t('dueCustomerOneBill') : t('dueCustomerBills', { n: walkInDue.bills })}
                  </span>
                </span>
                <span className="shrink-0 text-lg font-extrabold text-red-700 tabular-nums">{formatRupees(walkInDue.due)}</span>
              </li>
            )}
          </ul>
          <div className="px-3 pb-3">
            <ShowMoreButton
              hidden={shownCustomers.hidden}
              onMore={shownCustomers.showMore}
              label={t('showMore', { n: shownCustomers.hidden })}
            />
          </div>
        </section>
      )}

      {/* One customer chosen: their old balance (from before the app), to receive against. */}
      {chosenParty && chosenOldLeft > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-white px-4 py-3">
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-slate-500">{t('oldBalanceLeft')}</span>
            <span className="block text-lg font-extrabold text-red-700 tabular-nums">{formatRupees(chosenOldLeft)}</span>
          </span>
          <ActionButton
            tone="success"
            icon={<HandCoins className="h-5 w-5" />}
            label={t('receiveOldBalance')}
            onClick={() =>
              setOldPaying({
                partyId: chosenParty.id,
                name: chosenParty.name,
                left: chosenOldLeft,
                totalDue: chosenTotal,
                phone: chosenParty.phone,
              })
            }
            data-testid="receive-old-balance-chosen"
          />
        </div>
      )}

      {/* The bills behind it. */}
      {showDue && !partyId && activeBills.length > 0 && !isLoading && (
        <p className="px-1 text-sm font-bold text-slate-600" data-testid="due-bills-heading">
          {t('dueBillsHeading', { n: activeBills.length, amount: formatRupees(totalDue) })}
        </p>
      )}

      {queuedBills.some((b) => b.syncState === 'failed') && (
        <ActionButton
          tone="danger"
          icon={<Upload className="h-5 w-5" />}
          label={t('retryUpload')}
          busy={isRetrying}
          onClick={retryUploads}
          className="w-full"
        />
      )}

      {isLoading ? (
        <LoadingState />
      ) : bills.length === 0 ? (
        <div className="p-8 text-center text-slate-500 text-base bg-white border border-slate-200 rounded-xl">
          {showDue ? t('noDueBills') : t('noBills')}
        </div>
      ) : (
        <>
            <ul className="space-y-2 @3xl:grid @3xl:grid-cols-2 @3xl:gap-3 @3xl:space-y-0">
            {shownBills.visible.map((bill) => (
              <BillCard
                key={bill.clientId}
                bill={bill}
                settings={settings}
                phone={bill.partyId ? parties.find((p) => p.id === bill.partyId)?.phone : undefined}
                canShare={!isStaff}
                showToast={showToast}
                onOpen={() => setOpenClientId(bill.clientId)}
                onDelete={isStaff ? undefined : () => setDeleting(bill)}
              />
            ))}
          </ul>
          <ShowMoreButton hidden={shownBills.hidden} onMore={shownBills.showMore} label={t('showMore', { n: shownBills.hidden })} />
        </>
      )}

      <BillDetailModal
        bill={openBill}
        userNames={userNames}
        partyPhone={openBill?.partyId ? parties.find((p) => p.id === openBill.partyId)?.phone : undefined}
        canShare={!isStaff}
        canEdit
        onEdit={(bill) => {
          // The New Sale screen opens it for changing.
          try {
            sessionStorage.setItem(EDIT_BILL_KEY, bill.clientId);
          } catch {
            return;
          }
          onNavigate('shop-new-sale');
        }}
        showToast={showToast}
        onClose={() => setOpenClientId(null)}
        onPaid={(clientId, paidAmount) =>
          setServerBills((prev) => prev.map((b) => (b.clientId === clientId ? { ...b, paidAmount } : b)))
        }
        onBilty={(clientId, bilty) =>
          setServerBills((prev) => prev.map((b) => (b.clientId === clientId ? { ...b, bilty } : b)))
        }
      />

      <ReceiveOldBalanceModal
        customer={oldPaying}
        settings={settings}
        canShare={!isStaff}
        showToast={showToast}
        onClose={() => setOldPaying(null)}
        onReceived={(paid, received, settled) => {
          const customer = oldPaying;
          if (!customer) return;
          setPaidOnAccount((prev) => new Map(prev).set(customer.partyId, paid));
          setOldPaying(null);
          const left = formatRupees(Math.max(0, customer.left - received - settled));
          showToast(
            received > 0
              ? t('oldBalanceReceived', { amount: formatRupees(received), name: customer.name, left })
              : t('settleSaved', { amount: formatRupees(settled), name: customer.name, left }),
            'success'
          );
        }}
      />

      <CustomerAccountModal
        party={accountParty}
        parties={parties}
        settings={settings}
        showToast={showToast}
        onClose={() => setAccountParty(null)}
        onChanged={() => {
          fetchPaidOnAccount()
            .then(setPaidOnAccount)
            .catch(() => {});
          void loadBills();
        }}
        renderBillDetail={({ bill, onClose, onPaid, onBilty }) => (
          <BillDetailModal
            bill={bill}
            userNames={userNames}
            partyPhone={accountParty?.phone}
            canEdit
            onEdit={(b) => {
              try {
                sessionStorage.setItem(EDIT_BILL_KEY, b.clientId);
              } catch {
                return;
              }
              onNavigate('shop-new-sale');
            }}
            showToast={showToast}
            onClose={onClose}
            onPaid={onPaid}
            onBilty={onBilty}
          />
        )}
      />

      <DueRemindersSheet open={remindOpen} onClose={() => setRemindOpen(false)} settings={settings} showToast={showToast} />

      {/* Owner: delete a bill, after asking once more in plain words. */}
      <AppModal
        open={deleting !== null}
        onClose={() => !isDeleting && setDeleting(null)}
        title={t('deleteBillTitle', { bill: deleting ? (billLabel(deleting.billNumber) ?? '') : '' })}
        description={deleting ? `${deleting.partyName || t('cashSale')} · ${formatRupees(deleting.total)}` : undefined}
        icon={<Trash2 className="h-5 w-5" />}
        accent="red"
        centered
      >
        <div className="space-y-4">
          <p className="text-base text-slate-700 leading-relaxed">{t('deleteBillText')}</p>
          <div className="grid grid-cols-2 gap-2">
            <ActionButton
              tone="secondary"
              icon={<X className="h-5 w-5" />}
              label={t('cancel')}
              onClick={() => setDeleting(null)}
              disabled={isDeleting}
            />
            <ActionButton
              tone="danger"
              icon={<Trash2 className="h-5 w-5" />}
              label={t('deleteBillYes')}
              busy={isDeleting}
              onClick={confirmDelete}
            />
          </div>
        </div>
      </AppModal>
    </PageShell>
  );
}

// --- One bill in the list ---

type PayStatus = 'paid' | 'unpaid' | 'partial' | 'cancelled';

function payStatus(bill: ShopInvoice): PayStatus {
  if (bill.status === 'cancelled') return 'cancelled';
  if (bill.paidAmount >= bill.total) return 'paid';
  return bill.paidAmount > 0 ? 'partial' : 'unpaid';
}

const STATUS_STYLE: Record<PayStatus, string> = {
  paid: 'bg-emerald-100 text-emerald-700',
  unpaid: 'bg-red-100 text-red-700',
  partial: 'bg-amber-100 text-amber-800',
  cancelled: 'bg-slate-200 text-slate-600',
};

/** '2026-10-01' -> '01 Oct, 26' */
function shortDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  if (isNaN(d.getTime())) return iso;
  const month = d.toLocaleDateString('en-GB', { month: 'short' });
  return `${String(d.getDate()).padStart(2, '0')} ${month}, ${String(d.getFullYear()).slice(-2)}`;
}

/** Bills in the list have no lines; load them before printing or sharing. */
async function withLines(bill: ShopInvoice): Promise<ShopInvoice> {
  if (bill.lines.length > 0) return bill;
  const full = await fetchSaleByClientId(bill.clientId);
  if (!full) throw new Error('This bill could not be found.');
  return full;
}

interface BillCardProps {
  bill: ShopInvoice;
  settings: ShopSettings | null;
  phone?: string;
  /** Owner only: send the bill (WhatsApp, PDF, image). Staff never send anything to customers. */
  canShare: boolean;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  onOpen: () => void;
  /** Owner only: the ⋮ button opens a menu with Delete. */
  onDelete?: () => void;
}

function BillCard({ bill, settings, phone, canShare, showToast, onOpen, onDelete }: BillCardProps) {
  const { t } = useT();
  const [printing, setPrinting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  // Only a bill on the server can be deleted (one still waiting to upload is not there yet).
  const canDelete = Boolean(bill.id);

  useBackDismiss(menuOpen, () => setMenuOpen(false));
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [menuOpen]);
  const status = payStatus(bill);
  const balance = bill.status === 'cancelled' ? 0 : Math.max(0, bill.total - bill.paidAmount);
  const seq = billTitle(bill);

  const print = async () => {
    if (!settings) return;
    setPrinting(true);
    try {
      // Connect (or open the printer list) while the tap still counts, as the bill loads.
      const [full, ready] = await Promise.all([withLines(bill), connectPrinter()]);
      const result = ready.ok ? await printBill(full, settings) : ready;
      if (result.ok) showToast(t(printMessageKey(result)), 'success');
      else openPrinterHelp({ result, retry: () => printBill(full, settings) });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPrinting(false);
    }
  };

  return (
    <li>
      <div
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen();
          }
        }}
        className={`bg-white border rounded-xl pl-3.5 pr-1.5 pt-2.5 pb-1 cursor-pointer transition-colors hover:border-amber-300 shadow-xs ${
          bill.syncState === 'failed' ? 'border-red-300' : 'border-slate-200'
        }`}
      >
        <div className="flex items-start justify-between gap-2 pr-2">
          <div className="flex items-center gap-2 min-w-0">
            <p className="text-base font-semibold text-slate-900 truncate">{bill.partyName || t('cashSale')}</p>
            <span className={`shrink-0 px-2 py-0.5 rounded-md text-[11px] font-bold uppercase tracking-wide ${STATUS_STYLE[status]}`}>
              {t(`status_${status}`)}
            </span>
          </div>
          <span className="shrink-0 text-xs text-slate-400 pt-0.5">
            {t('saleLabel')}
            {seq ? ` #${seq}` : ''}
          </span>
        </div>

        <div className="flex items-baseline justify-between gap-2 pr-2">
          <p
            className={`text-lg font-bold tabular-nums ${
              status === 'cancelled' ? 'line-through text-slate-400' : 'text-slate-900'
            }`}
          >
            {formatRupees(bill.total)}
          </p>
          <span className="shrink-0 text-xs text-slate-400">{shortDate(bill.billDate)}</span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className={`text-sm ${balance > 0 ? 'text-red-600 font-semibold' : 'text-slate-400'}`}>
              {t('balanceLabel', { amount: formatRupees(balance) })}
            </p>
            {bill.bilty && (
              <p className="flex items-center gap-1 text-xs font-semibold text-slate-500 truncate">
                <Truck className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {[bill.bilty.biltyNo ? t('biltyNoShort', { no: bill.bilty.biltyNo }) : '', bill.bilty.transportName]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </p>
            )}
            <SyncBadge bill={bill} />
          </div>
          {/* Clicks here (and inside the share sheet) must not open the bill. */}
          <div className="flex items-center shrink-0" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={print}
              disabled={!settings || printing}
              aria-label={t('print')}
              title={t('print')}
              className="h-10 w-10 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer disabled:opacity-40"
            >
              {printing ? <Loader2 className="h-5 w-5 animate-spin" /> : <Printer className="h-5 w-5" />}
            </button>
            {canShare && (
              <ShareBillButton
                bill={bill}
                settings={settings}
                phone={phone}
                showToast={showToast}
                variant="icon"
                resolveBill={() => withLines(bill)}
              />
            )}
            <div ref={menuRef} className="relative">
              <button
                type="button"
                onClick={() => (onDelete ? setMenuOpen((v) => !v) : onOpen())}
                aria-label={onDelete ? t('billMenu') : t('openBill')}
                aria-haspopup={onDelete ? 'menu' : undefined}
                aria-expanded={onDelete ? menuOpen : undefined}
                title={onDelete ? t('billMenu') : t('openBill')}
                data-testid="bill-menu"
                className="h-10 w-10 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer"
              >
                <MoreVertical className="h-5 w-5" />
              </button>
              {menuOpen && onDelete && (
                <div
                  role="menu"
                  className="absolute right-0 bottom-full mb-1 z-30 w-52 rounded-xl border border-slate-200 bg-white p-1 shadow-lg"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpen();
                    }}
                    className="w-full min-h-11 flex items-center gap-2.5 rounded-lg px-3 text-left text-base font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer"
                  >
                    <Eye className="h-5 w-5 text-slate-500" />
                    {t('openBill')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canDelete}
                    onClick={() => {
                      setMenuOpen(false);
                      onDelete();
                    }}
                    data-testid="bill-delete"
                    className="w-full min-h-11 flex items-center gap-2.5 rounded-lg px-3 text-left text-base font-semibold text-red-600 hover:bg-red-50 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Trash2 className="h-5 w-5" />
                    <span className="min-w-0">
                      {t('deleteBill')}
                      {!canDelete && <span className="block text-xs font-medium text-slate-500">{t('deleteBillWaiting')}</span>}
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}

function SyncBadge({ bill }: { bill: ShopInvoice }) {
  const { t } = useT();
  if (bill.status === 'cancelled') {
    return (
      <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 text-xs font-bold rounded-full bg-slate-100 text-slate-600">
        <XCircle className="h-3.5 w-3.5" />
        {t('cancelled')}
      </span>
    );
  }
  if (bill.syncState === 'pending') {
    return (
      <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 text-xs font-bold rounded-full bg-amber-50 text-amber-800 border border-amber-200">
        <CloudOff className="h-3.5 w-3.5" />
        {t('waitingUpload')}
      </span>
    );
  }
  if (bill.syncState === 'failed') {
    return (
      <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 text-xs font-bold rounded-full bg-red-50 text-red-700 border border-red-200">
        <AlertTriangle className="h-3.5 w-3.5" />
        {t('uploadFailed')}
      </span>
    );
  }
  return null;
}

// --- Bill detail ---

interface BillDetailModalProps {
  bill: ShopInvoice | null;
  userNames: Record<string, string>;
  /** Customer phone for the WhatsApp message. */
  partyPhone?: string;
  /** False for staff: no Share button, they never send anything to customers. */
  canShare?: boolean;
  /** The bill can be changed (owner, and staff for the bills they see here). */
  canEdit: boolean;
  onEdit: (bill: ShopInvoice) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  onClose: () => void;
  /** A payment was received: the bill's new paid amount, for the list. */
  onPaid: (clientId: string, paidAmount: number) => void;
  /** The bilty (transport) was added, changed or taken off. */
  onBilty?: (clientId: string, bilty: SaleBilty | null) => void;
}

export function BillDetailModal({
  bill,
  userNames,
  partyPhone,
  canShare = true,
  canEdit,
  onEdit,
  showToast,
  onClose,
  onPaid,
  onBilty,
}: BillDetailModalProps) {
  const { t } = useT();
  const [full, setFull] = useState<ShopInvoice | null>(null);
  const [problem, setProblem] = useState<FriendlyError | null>(null);
  const [settings, setSettings] = useState<ShopSettings | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [printMessage, setPrintMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [biltyOpen, setBiltyOpen] = useState(false);
  const [payments, setPayments] = useState<BillPayment[]>([]);
  const [versions, setVersions] = useState<BillVersion[]>([]);
  // A payment listed under the bill, whose receipt is open.
  const [pastReceipt, setPastReceipt] = useState<PaymentReceipt | null>(null);

  // Payments received later, shown under the bill.
  const loadPayments = (invoiceId: string | null) => {
    setPayments([]);
    if (!invoiceId) return;
    fetchBillPayments(invoiceId)
      .then(setPayments)
      .catch(() => {});
  };
  useEffect(() => loadPayments(full?.id ?? null), [full?.id]);

  // An edited bill: its earlier versions, as they were.
  useEffect(() => {
    setVersions([]);
    if (!full?.id || (full.version ?? 1) <= 1) return;
    fetchBillVersions(full.id)
      .then(setVersions)
      .catch(() => {});
  }, [full?.id, full?.version]);

  useEffect(() => {
    loadWithCache('settings', fetchShopSettings)
      .then((r) => setSettings(r.data))
      .catch(() => {});
  }, []);

  useEffect(() => setPrintMessage(null), [bill?.clientId]);

  const reprint = async () => {
    if (!full || !settings) return;
    setPreviewOpen(false);
    setPrinting(true);
    const result = await printBill(full, settings);
    setPrinting(false);
    setPrintMessage({ text: [t(printMessageKey(result)), printDetail(result)].filter(Boolean).join(' '), ok: result.ok });
    if (!result.ok) {
      openPrinterHelp({
        result,
        retry: async () => {
          const again = await printBill(full, settings);
          setPrintMessage({ text: [t(printMessageKey(again)), printDetail(again)].filter(Boolean).join(' '), ok: again.ok });
          return again;
        },
      });
    }
  };

  useEffect(() => {
    setFull(null);
    setProblem(null);
    if (!bill) return;
    // Bills still on the phone already carry their lines.
    if (bill.syncState !== 'synced') {
      setFull(bill);
      return;
    }
    let cancelled = false;
    fetchSaleByClientId(bill.clientId)
      .then((result) => {
        if (cancelled) return;
        if (result) setFull(result);
        else setProblem({ message: t('billNotFound'), detail: '' });
      })
      .catch((err) => !cancelled && setProblem(describeDbError(err, t('billNotFound'))));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bill?.clientId, bill?.syncState]);

  return (
    <AppModal
      open={Boolean(bill)}
      onClose={onClose}
      title={(full && billTitle(full)) ?? (bill && billTitle(bill)) ?? t('numberOnUpload')}
      description={bill ? [formatBillDate(bill.billDate), billTimeLabel(bill)].filter(Boolean).join(' · ') : undefined}
      icon={<ReceiptText className="h-5 w-5" />}
    >
      {problem ? (
        <p className="text-base text-red-700">{problem.message}</p>
      ) : !full ? (
        <div className="flex justify-center py-8">
          <Loader2 className="h-8 w-8 animate-spin text-amber-600" />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <ActionButton
              tone="success"
              icon={<Printer className="h-5 w-5" />}
              label={t('print')}
              busy={printing}
              disabled={!settings}
              onClick={reprint}
            />
            <ActionButton
              tone="secondary"
              icon={<Eye className="h-5 w-5" />}
              label={t('printPreview')}
              disabled={!settings}
              onClick={() => setPreviewOpen(true)}
            />
          </div>
          {canShare && (
            <ShareBillButton
              bill={full}
              settings={settings}
              phone={partyPhone}
              showToast={showToast}
              className="w-full"
            />
          )}
          {canEdit && full.billType === 'sale' && full.status === 'active' && (
            <div className="space-y-1.5">
              <ActionButton
                tone="secondary"
                icon={<Pencil className="h-5 w-5" />}
                label={t('editBill')}
                disabled={full.syncState !== 'synced' || !full.id}
                onClick={() => onEdit(full)}
                className="w-full"
              />
              {full.syncState !== 'synced' && <p className="text-sm text-slate-500 text-center">{t('editNeedsUpload')}</p>}
            </div>
          )}
          {printMessage && (
            <p
              role="status"
              className={`rounded-xl px-3 py-2 text-sm font-semibold ${
                printMessage.ok ? 'bg-[#DCFCE7] text-[#166534]' : 'bg-red-50 text-red-700'
              }`}
            >
              {printMessage.text}
            </p>
          )}
          {full.billType === 'sale' && full.status === 'active' && full.total > full.paidAmount && (
            <div className="space-y-1.5">
              <ActionButton
                size="lg"
                icon={<HandCoins className="h-5 w-5" />}
                label={t('receivePayment')}
                disabled={full.syncState !== 'synced' || !full.id}
                onClick={() => setPayOpen(true)}
                className="w-full"
              />
              {full.syncState !== 'synced' && <p className="text-sm text-slate-500 text-center">{t('receivePaymentUploadFirst')}</p>}
            </div>
          )}
          {full.billType === 'sale' && (
            <BiltyCard
              bilty={full.bilty ?? null}
              canChange={full.syncState === 'synced' && Boolean(full.id)}
              onChange={() => setBiltyOpen(true)}
            />
          )}
          <BillDetailBody
            bill={full}
            userNames={userNames}
            payments={payments}
            versions={versions}
            onReceipt={
              full.billType === 'sale' ? (paymentId) => setPastReceipt(pastBillPaymentReceipt(full, payments, paymentId)) : undefined
            }
          />
        </div>
      )}
      <BiltyEditor
        bill={biltyOpen ? full : null}
        onClose={() => setBiltyOpen(false)}
        showToast={showToast}
        onSaved={(bilty) => {
          if (!full) return;
          setBiltyOpen(false);
          setFull({ ...full, bilty });
          onBilty?.(full.clientId, bilty);
        }}
      />
      {full && settings && (
        <ReceiptPreviewModal
          open={previewOpen}
          lines={receiptLinesFor(full, settings)}
          widthMm={settings.printerWidthMm}
          onClose={() => setPreviewOpen(false)}
          onPrint={reprint}
          busy={printing}
        />
      )}
      <ReceivePaymentModal
        bill={payOpen ? full : null}
        settings={settings}
        phone={partyPhone}
        canShare={canShare}
        showToast={showToast}
        onClose={() => setPayOpen(false)}
        onReceived={(paidAmount, received, settled) => {
          if (!full) return;
          setPayOpen(false);
          setFull({ ...full, paidAmount });
          onPaid(full.clientId, paidAmount);
          loadPayments(full.id);
          const left = Math.max(0, full.total - paidAmount);
          showToast(
            received === 0
              ? t('settleSaved', { amount: formatRupees(settled), name: full.partyName || t('cashSale'), left: formatRupees(left) })
              : left > 0
              ? t('paymentSavedLeft', { amount: formatRupees(received), left: formatRupees(left) })
              : t('paymentSavedClear', { amount: formatRupees(received) }),
            'success'
          );
        }}
      />
      <PaymentReceiptSheet
        receipt={pastReceipt}
        settings={settings}
        phone={partyPhone}
        canShare={canShare}
        showToast={showToast}
        onClose={() => setPastReceipt(null)}
      />
    </AppModal>
  );
}

/** The bill's bilty (which transport the goods went by), with a button to add or change it. */
function BiltyCard({ bilty, canChange, onChange }: { bilty: SaleBilty | null; canChange: boolean; onChange: () => void }) {
  const { t } = useT();
  const [photoOpen, setPhotoOpen] = useState(false);
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5" data-testid="bill-bilty">
      <div className="flex items-start gap-3">
        {bilty?.photoUrl ? (
          <button type="button" onClick={() => setPhotoOpen(true)} className="shrink-0 cursor-pointer" aria-label={t('biltySeePhoto')}>
            <img src={bilty.photoUrl} alt="" className="h-14 w-14 rounded-lg object-cover border border-slate-200" />
          </button>
        ) : (
          <span className="h-14 w-14 shrink-0 rounded-lg bg-slate-100 flex items-center justify-center text-slate-400">
            <Truck className="h-6 w-6" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{t('biltyTitle')}</p>
          {bilty ? (
            <>
              <p className="text-base font-bold text-slate-900 break-words">
                {bilty.biltyNo ? t('biltyNoShort', { no: bilty.biltyNo }) : t('biltyNoNumber')}
              </p>
              <p className="text-sm text-slate-600 break-words">
                {[bilty.transportName, bilty.biltyDate ? formatBillDate(bilty.biltyDate) : ''].filter(Boolean).join(' · ')}
              </p>
            </>
          ) : (
            <p className="text-sm text-slate-500">{t('biltyNone')}</p>
          )}
        </div>
      </div>
      <ActionButton
        tone="secondary"
        icon={<Truck className="h-5 w-5" />}
        label={bilty ? t('biltyChange') : t('biltyAdd')}
        disabled={!canChange}
        onClick={onChange}
        className="w-full"
        data-testid="bill-bilty-edit"
      />
      {!canChange && <p className="text-sm text-slate-500 text-center">{t('biltyUploadFirst')}</p>}
      <ImageViewer
        open={photoOpen && Boolean(bilty?.photoUrl)}
        src={bilty?.photoUrl ?? null}
        title={t('biltyPhoto')}
        subtitle={bilty ? biltyText(bilty, t) : undefined}
        downloadName={`Bilty-${bilty?.biltyNo || 'photo'}`}
        onClose={() => setPhotoOpen(false)}
      />
    </div>
  );
}

/** "6 Oct 2026, 4:15 pm" in India time. */
function whenText(timestamp: string): string {
  return `${formatBillDate(istToday(new Date(timestamp)))}, ${formatIstTime(timestamp)}`;
}

function BillDetailBody({
  bill,
  userNames,
  payments,
  versions,
  onReceipt,
}: {
  bill: ShopInvoice;
  userNames: Record<string, string>;
  payments: BillPayment[];
  versions: BillVersion[];
  /** Opens the receipt of a payment listed under the bill (print or send it again). */
  onReceipt?: (paymentId: string) => void;
}) {
  const { t } = useT();
  const udhaar = bill.total - bill.paidAmount;
  const taxOnTop = bill.isGst && !bill.ratesIncludeGst;

  // Rate-wise GST, split the same way the bill was worked out.
  const byRate = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const line of bill.lines) {
    if (line.taxAmount === 0 && line.gstRate === 0) continue;
    const entry = byRate.get(line.gstRate) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    entry.taxable += line.taxableAmount;
    if (bill.isInterstate) entry.igst += line.taxAmount;
    else {
      const sgst = Math.floor(line.taxAmount / 2);
      entry.sgst += sgst;
      entry.cgst += line.taxAmount - sgst;
    }
    byRate.set(line.gstRate, entry);
  }

  return (
    <div className="space-y-5" data-testid="bill-detail">
      {bill.syncState === 'failed' && bill.syncError && (
        <div className="bg-red-50 border border-red-200 text-red-700 p-3.5 text-sm rounded-xl leading-relaxed">
          <p className="font-bold">{t('uploadFailed')}</p>
          <p>{bill.syncError}</p>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        <Tile label={t('total')} value={formatRupees(bill.total)} />
        <Tile label={t('paid')} value={formatRupees(bill.paidAmount)} tone="emerald" />
        <Tile label={t('udhaar')} value={formatRupees(udhaar)} tone={udhaar > 0 ? 'red' : 'default'} />
      </div>

      <div className="space-y-2 text-sm">
        <InfoRow
          label={t('customer')}
          value={
            <span className="inline-flex items-center gap-1.5">
              <UserIcon className="h-4 w-4 text-slate-400" />
              {bill.partyName || t('cashSale')}
            </span>
          }
        />
        {bill.partyGstin && <InfoRow label={t('partyGstin')} value={bill.partyGstin} />}
        <InfoRow
          label={t('paymentType')}
          value={`${t(`pay_${bill.paymentMode}`)}${bill.paidMode ? ` (${t(`pay_${bill.paidMode}`)})` : ''}`}
        />
        <InfoRow label={t('gstBill')} value={bill.isGst ? (bill.isInterstate ? `${t('yes')} · IGST` : t('yes')) : t('no')} />
        {bill.createdBy && userNames[bill.createdBy] && <InfoRow label={t('madeBy')} value={userNames[bill.createdBy]} />}
        {(bill.version ?? 1) > 1 && bill.editedAt && (
          <InfoRow
            label={t('versionLabel')}
            value={
              bill.editedBy && userNames[bill.editedBy]
                ? t('versionChangedBy', { version: bill.version!, when: whenText(bill.editedAt), name: userNames[bill.editedBy] })
                : t('versionChanged', { version: bill.version!, when: whenText(bill.editedAt) })
            }
          />
        )}
      </div>

      {payments.length > 0 && (
        <div data-testid="bill-payments">
          <p className="text-sm font-semibold text-slate-700 mb-2">{t('paymentsReceived')}</p>
          <ul className="divide-y divide-slate-100 border border-emerald-200 rounded-xl overflow-hidden">
            {payments.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2.5 bg-white">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">
                    {formatBillDate(p.paymentDate)} · {formatIstTime(p.createdAt)}
                  </p>
                  <p className="text-sm text-slate-500">
                    {p.mode === 'upi' ? t('pay_upi') : p.mode === 'cash' ? t('pay_cash') : p.mode === 'settled' ? t('pay_settled') : p.mode}
                    {p.createdBy && userNames[p.createdBy] ? ` · ${userNames[p.createdBy]}` : ''}
                  </p>
                </div>
                <span className="shrink-0 flex items-center gap-2">
                  <span className="text-base font-bold text-emerald-700 tabular-nums">{formatRupees(p.amount, true)}</span>
                  {onReceipt && (
                    <button
                      type="button"
                      onClick={() => onReceipt(p.id)}
                      aria-label={t('receiptFor', { amount: formatRupees(p.amount, true) })}
                      data-testid="payment-receipt-open"
                      className="min-h-10 inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-sm font-bold text-emerald-800 cursor-pointer hover:bg-emerald-100"
                    >
                      <ReceiptText className="h-4 w-4" />
                      {t('receiptButton')}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <p className="text-sm font-semibold text-slate-700 mb-2">{t('items')}</p>
        <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden" data-testid="bill-lines">
          {bill.lines.map((line, i) => (
            <li key={i} className="flex items-start justify-between gap-3 px-3 py-2.5 bg-white">
              <div className="min-w-0">
                <p className="text-base font-semibold text-slate-900">{line.itemName}</p>
                <p className="text-sm text-slate-500 tabular-nums">
                  {formatQty(line.qty)} {unitLabel(t, line.unit)} × {formatRupees(line.rate, true)}
                  {bill.isGst && ` · GST ${line.gstRate}%`}
                  {line.hsn && ` · ${t('hsnShort')} ${line.hsn}`}
                </p>
              </div>
              <span className="shrink-0 text-base font-bold text-slate-900 tabular-nums">
                {formatRupees(mulDivRound(line.qty, line.rate, 1000), true)}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-1.5 text-base" data-testid="bill-totals">
        <Row label={t('itemsTotal')} value={formatRupees(bill.itemsTotal, true)} />
        {bill.discount > 0 && (
          <Row
            label={
              bill.discountPercent !== null
                ? `${t('discount')} (${paiseToInput(bill.discountPercent)}%)`
                : t('discount')
            }
            value={`− ${formatRupees(bill.discount, true)}`}
          />
        )}
        {bill.isGst && <Row label={t('taxableValue')} value={formatRupees(bill.subtotal, true)} muted={!taxOnTop} />}
        {bill.isGst &&
          (bill.isInterstate ? (
            <Row label={taxOnTop ? `+ ${t('igst')}` : t('igst')} value={formatRupees(bill.igst, true)} muted={!taxOnTop} />
          ) : (
            <>
              <Row label={taxOnTop ? `+ ${t('cgst')}` : t('cgst')} value={formatRupees(bill.cgst, true)} muted={!taxOnTop} />
              <Row label={taxOnTop ? `+ ${t('sgst')}` : t('sgst')} value={formatRupees(bill.sgst, true)} muted={!taxOnTop} />
            </>
          ))}
        {bill.roundOff !== 0 && (
          <Row
            label={t('roundOff')}
            value={`${bill.roundOff > 0 ? '+' : '−'} ${formatRupees(Math.abs(bill.roundOff), true)}`}
            muted
          />
        )}
        <div className="flex items-center justify-between pt-2 mt-1 border-t border-slate-200">
          <span className="text-lg font-bold text-slate-700">{t('total')}</span>
          <span className="text-3xl font-extrabold text-slate-900 tabular-nums">{formatRupees(bill.total)}</span>
        </div>
        {bill.isGst && bill.ratesIncludeGst && <p className="text-xs text-slate-500">{t('gstIncluded')}</p>}
        {versions.length > 0 && <EarlierVersions versions={versions} userNames={userNames} />}
      </div>

      {byRate.size > 0 && (
        <div>
          <p className="text-sm font-semibold text-slate-700 mb-2">{t('gstBreakup')}</p>
          <div className="border border-slate-200 rounded-xl overflow-hidden text-sm">
            <table className="w-full tabular-nums">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left font-semibold px-3 py-2">GST</th>
                  <th className="text-right font-semibold px-3 py-2">{t('taxableValue')}</th>
                  {bill.isInterstate ? (
                    <th className="text-right font-semibold px-3 py-2">{t('igst')}</th>
                  ) : (
                    <>
                      <th className="text-right font-semibold px-3 py-2">{t('cgst')}</th>
                      <th className="text-right font-semibold px-3 py-2">{t('sgst')}</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {Array.from(byRate.entries())
                  .sort((a, b) => a[0] - b[0])
                  .map(([rate, e]) => (
                    <tr key={rate}>
                      <td className="px-3 py-2 font-semibold">{rate}%</td>
                      <td className="px-3 py-2 text-right">{formatRupees(e.taxable, true)}</td>
                      {bill.isInterstate ? (
                        <td className="px-3 py-2 text-right">{formatRupees(e.igst, true)}</td>
                      ) : (
                        <>
                          <td className="px-3 py-2 text-right">{formatRupees(e.cgst, true)}</td>
                          <td className="px-3 py-2 text-right">{formatRupees(e.sgst, true)}</td>
                        </>
                      )}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Tile({ label, value, tone = 'default' }: { label: string; value: string; tone?: 'default' | 'emerald' | 'red' }) {
  const styles = {
    default: 'bg-slate-50 border-slate-200 text-slate-900',
    emerald: 'bg-[#DCFCE7] border-[#BBF7D0] text-[#166534]',
    red: 'bg-red-50 border-red-200 text-red-700',
  }[tone];
  return (
    <div className={`rounded-xl border px-3 py-2.5 ${styles}`}>
      <p className="text-xs opacity-80">{label}</p>
      <p className="text-lg font-extrabold tabular-nums truncate">{value}</p>
    </div>
  );
}

function Row({ label, value, muted = false }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className={muted ? 'text-slate-500 text-sm' : 'text-slate-700'}>{label}</span>
      <span className={`tabular-nums font-semibold ${muted ? 'text-slate-500 text-sm' : 'text-slate-900'}`}>{value}</span>
    </div>
  );
}

/** An edited bill's earlier versions, newest first; tap one to see its items. */
function EarlierVersions({ versions, userNames }: { versions: BillVersion[]; userNames: Record<string, string> }) {
  const { t } = useT();
  return (
    <div className="pt-4" data-testid="bill-versions">
      <p className="text-sm font-semibold text-slate-700 mb-2">{t('earlierVersions')}</p>
      <div className="space-y-2">
        {versions
          .slice()
          .reverse()
          .map((v) => (
            <details key={v.version} className="group border border-slate-200 rounded-xl bg-slate-50 overflow-hidden">
              <summary className="flex items-center justify-between gap-3 px-3 py-2.5 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-slate-900 tabular-nums">
                    {t('versionRow', { version: v.version, total: formatRupees(v.bill.total) })}
                  </span>
                  <span className="block text-xs text-slate-500">
                    {t('versionReplaced', { when: whenText(v.changedAt) })}
                    {v.changedBy && userNames[v.changedBy] ? ` · ${userNames[v.changedBy]}` : ''}
                  </span>
                </span>
                <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" />
              </summary>
              <ul className="divide-y divide-slate-100 border-t border-slate-200 bg-white">
                {v.bill.lines.map((line, i) => (
                  <li key={i} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="block font-semibold text-slate-900">{line.itemName}</span>
                      <span className="block text-slate-500 tabular-nums">
                        {formatQty(line.qty)} {unitLabel(t, line.unit)} × {formatRupees(line.rate, true)}
                      </span>
                    </span>
                    <span className="shrink-0 font-semibold text-slate-900 tabular-nums">
                      {formatRupees(mulDivRound(line.qty, line.rate, 1000), true)}
                    </span>
                  </li>
                ))}
                <li className="flex items-center justify-between gap-3 px-3 py-2 text-sm font-bold text-slate-900">
                  <span>{t('total')}</span>
                  <span className="tabular-nums">{formatRupees(v.bill.total)}</span>
                </li>
              </ul>
            </details>
          ))}
      </div>
    </div>
  );
}
