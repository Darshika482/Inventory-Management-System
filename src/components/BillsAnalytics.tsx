import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  Loader2,
  RotateCw,
} from 'lucide-react';
import type { BillPayment, PurchaseBill } from '../types';
import {
  formatRupees,
  formatShare,
  partySlices,
  partyTotals,
  summarizeBills,
  type PartySlice,
  type PartyTotals,
} from '../lib/billStats';
import {
  earliestDate,
  paidByPartyInRange,
  periodTotals,
  presetRange,
  trendRows,
  type DateRange,
  type PeriodKey,
  type SaleEntry,
} from '../lib/periodStats';
import { fetchSales } from '../sales/db';
import { istToday } from '../sales/fy';
import { describeDbError } from '../lib/dbErrors';
import { DateRangePicker, type DateRangeValue } from './DateRangePicker';
import { TrendChart, type TrendSeries } from './TrendChart';

interface BillsAnalyticsProps {
  bills: PurchaseBill[];
  payments: BillPayment[];
  paidMap: Map<string, number>;
  onBack: () => void;
  /** Opens the bills list filtered to one party. */
  onOpenParty: (name: string) => void;
  /** Opens the bills list with a status filter. */
  onOpenStatus: (status: 'due' | 'paid') => void;
}

/**
 * Colours, checked for colour-blind separation. The three trend lines cross
 * each other, so they take the three hues that stay apart in every pair; the
 * party pie takes four others, so no colour means two things on this page.
 * "Others" is a neutral gray: it is the leftovers, not a party of its own.
 */
const LINE_COLORS = { sales: '#257de0', purchases: '#f47230', paid: '#00b894' };
const SLICE_COLORS = ['#6a4ce2', '#f2a600', '#008a17', '#ee7fac'];
const OTHERS_COLOR = '#94a3b8';
const PIE_PARTIES = SLICE_COLORS.length;

const sliceColor = (slice: PartySlice, index: number) =>
  slice.others ? OTHERS_COLOR : SLICE_COLORS[index % SLICE_COLORS.length];

const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'month', label: 'This month' },
  { key: 'all', label: 'All time' },
  { key: 'custom', label: 'Custom dates' },
];

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS_SHORT[m - 1]} ${y}`;
}

/** "Since the beginning" for sales, so all-time asks the server for everything. */
const FIRST_DAY = '2000-01-01';

type SalesState =
  | { status: 'loading' }
  | { status: 'ready'; entries: SaleEntry[] }
  | { status: 'error'; message: string };

/** Sale bills for the range, fetched again whenever the range changes. */
function useSales(range: DateRange | null, today: string) {
  const from = range?.from ?? FIRST_DAY;
  const to = range?.to ?? today;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<SalesState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    fetchSales({ from, to })
      .then((rows) => {
        if (cancelled) return;
        setState({
          status: 'ready',
          entries: rows
            .filter((r) => r.status === 'active' && r.billType === 'sale')
            .map((r) => ({ date: r.billDate, total: r.total, received: r.paidAmount })),
        });
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Loading sales for analytics failed:', err);
        setState({ status: 'error', message: describeDbError(err, 'Sales could not be loaded').message });
      });
    return () => {
      cancelled = true;
    };
  }, [from, to, attempt]);

  return { state, retry: () => setAttempt((n) => n + 1) };
}

export function BillsAnalytics({ bills, payments, paidMap, onBack, onOpenParty, onOpenStatus }: BillsAnalyticsProps) {
  const today = useMemo(() => istToday(), []);
  const [period, setPeriod] = useState<PeriodKey>('30d');
  const [custom, setCustom] = useState<DateRangeValue>(() => presetRange('30d', today) as DateRange);

  const range: DateRange | null =
    period === 'custom'
      ? custom.from && custom.to
        ? { from: custom.from, to: custom.to }
        : null
      : presetRange(period, today);

  const { state: salesState, retry: retrySales } = useSales(range, today);
  const sales = salesState.status === 'ready' ? salesState.entries : [];

  const totals = useMemo(() => summarizeBills(bills, paidMap), [bills, paidMap]);
  const inPeriod = useMemo(() => periodTotals(range, sales, bills, payments), [range?.from, range?.to, sales, bills, payments]); // eslint-disable-line react-hooks/exhaustive-deps

  // "All time" draws from the first day anything happened.
  const chartRange = useMemo<DateRange>(
    () => range ?? { from: earliestDate(sales, bills, payments) ?? today, to: today },
    [range?.from, range?.to, sales, bills, payments, today] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const trend = useMemo(() => trendRows(chartRange, sales, bills, payments), [chartRange, sales, bills, payments]);

  const [metric, setMetric] = useState<'paid' | 'left'>('paid');
  const pieParties = useMemo<PartyTotals[]>(() => {
    if (metric === 'left') return partyTotals(bills, paidMap);
    return paidByPartyInRange(range, bills, payments).map((p) => ({
      name: p.name,
      billed: 0,
      paid: p.paid,
      left: 0,
      billCount: 0,
      dueCount: 0,
    }));
  }, [metric, bills, paidMap, payments, range?.from, range?.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const { slices, total } = useMemo(() => partySlices(pieParties, metric, PIE_PARTIES), [pieParties, metric]);

  const periodLabel = range
    ? range.from === range.to
      ? shortDate(range.from)
      : `${shortDate(range.from)} – ${shortDate(range.to)}`
    : 'All time';

  const salesLoading = salesState.status === 'loading';
  const salesFailed = salesState.status === 'error';
  const series: TrendSeries[] = [
    ...(salesState.status === 'ready'
      ? [{ key: 'sales', label: 'Sales', color: LINE_COLORS.sales, values: trend.rows.map((r) => r.sales) }]
      : []),
    { key: 'purchases', label: 'Bought', color: LINE_COLORS.purchases, values: trend.rows.map((r) => r.purchases) },
    { key: 'paid', label: 'Paid to parties', color: LINE_COLORS.paid, values: trend.rows.map((r) => r.paid) },
  ];
  const anyActivity = trend.rows.some((r) => r.sales || r.purchases || r.paid);
  const bucketName = trend.bucket === 'day' ? 'Day-wise' : trend.bucket === 'week' ? 'Week-wise' : 'Month-wise';

  return (
    <div className="flex-1 overflow-y-auto bg-[#F8FAFC] p-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-6 md:p-8 font-sans text-slate-900">
      <div className="mx-auto max-w-3xl space-y-4 sm:space-y-5">
        {/* Header */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to bills"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-bold leading-tight">Analytics</h1>
            <p className="text-sm text-slate-500">Sales, purchases and payments</p>
          </div>
        </div>

        {/* Period: one row of choices, everything below follows it */}
        <div className="space-y-2">
          <div className="-mx-3 flex gap-1.5 overflow-x-auto px-3 pb-0.5 sm:mx-0 sm:flex-wrap sm:px-0" role="tablist" aria-label="Period">
            {PERIODS.map(({ key, label }) => {
              const selected = period === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setPeriod(key)}
                  className={`shrink-0 px-3.5 py-2 text-sm rounded-full border font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                    selected
                      ? 'bg-[#0F172A] border-[#0F172A] text-white'
                      : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          {period === 'custom' && (
            <DateRangePicker value={custom} onChange={setCustom} disableFuture placeholder="Pick the dates" />
          )}
        </div>

        {/* Money in and out during the period */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-bold text-slate-500">In this period</h2>
            <p className="truncate text-xs font-medium text-slate-500">{periodLabel}</p>
          </div>

          {/* Each row is also the chart's legend: the line swatch matches its line. */}
          <dl className="mt-3 divide-y divide-slate-100">
            <PeriodRow
              color={LINE_COLORS.sales}
              label="Sales"
              value={salesLoading ? null : salesFailed ? '—' : formatRupees(inPeriod.sales)}
              detail={
                salesFailed ? (
                  <span className="inline-flex flex-wrap items-center gap-x-2 text-red-600">
                    {salesState.message}
                    <button
                      type="button"
                      onClick={retrySales}
                      className="inline-flex items-center gap-1 font-semibold text-slate-700 underline underline-offset-2 cursor-pointer"
                    >
                      <RotateCw className="h-3 w-3" />
                      Try again
                    </button>
                  </span>
                ) : salesLoading ? (
                  'Loading sales…'
                ) : (
                  <>
                    {inPeriod.salesCount} {inPeriod.salesCount === 1 ? 'bill' : 'bills'} · Received {formatRupees(Math.round(inPeriod.salesReceived))}
                    {inPeriod.salesDue > 0 && (
                      <span className="block font-semibold text-red-700">
                        Udhaar {formatRupees(Math.round(inPeriod.salesDue))} still to come
                      </span>
                    )}
                  </>
                )
              }
            />
            <PeriodRow
              color={LINE_COLORS.purchases}
              label="Bought from parties"
              value={formatRupees(inPeriod.purchases)}
              detail={`${inPeriod.purchaseCount} party ${inPeriod.purchaseCount === 1 ? 'bill' : 'bills'}`}
            />
            <PeriodRow
              color={LINE_COLORS.paid}
              label="Paid to parties"
              value={formatRupees(inPeriod.paid)}
              detail={`${inPeriod.paymentCount} ${inPeriod.paymentCount === 1 ? 'payment' : 'payments'}`}
            />
          </dl>

          <div className="mt-4 border-t border-slate-100 pt-4">
            {!anyActivity ? (
              <p className="rounded-xl bg-slate-50 p-6 text-center text-sm text-slate-500">
                {salesLoading ? 'Loading…' : 'Nothing sold, bought or paid in this period.'}
              </p>
            ) : (
              <TrendChart labels={trend.rows.map((r) => r.label)} series={series} />
            )}
          </div>

          {anyActivity && <Breakdown title={bucketName} rows={trend.rows} showSales={salesState.status === 'ready'} />}
        </section>

        {/* Party-wise split */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-500">Party-wise</h2>
              <p className="text-xs text-slate-400">{metric === 'paid' ? `Paid · ${periodLabel}` : 'Left to pay · as of today'}</p>
            </div>
            <div className="flex rounded-lg bg-slate-100 p-0.5" role="tablist" aria-label="Show by party">
              {(
                [
                  { key: 'paid' as const, label: 'Paid' },
                  { key: 'left' as const, label: 'Left to pay' },
                ]
              ).map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={metric === key}
                  onClick={() => setMetric(key)}
                  className={`px-3 py-1.5 text-sm rounded-md font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                    metric === key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {slices.length === 0 ? (
            <div className="mt-4 rounded-xl bg-slate-50 p-6 text-center text-sm text-slate-500">
              {metric === 'paid' ? 'Nothing paid to any party in this period.' : 'Nothing left to pay. Every bill is paid.'}
            </div>
          ) : (
            <PartyPie
              key={`${metric}|${periodLabel}`}
              slices={slices}
              total={total}
              centerLabel={metric === 'paid' ? 'Total paid' : 'Total left'}
              onOpenParty={onOpenParty}
            />
          )}
        </section>

        {/* Where all party bills stand today — not tied to the period */}
        {totals.billCount > 0 && (
          <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-sm font-bold text-slate-500">All party bills</h2>
              <p className="text-xs font-medium text-slate-500">As of today</p>
            </div>
            <div className="mt-3 flex items-center gap-4 sm:gap-6">
              <ProgressRing share={totals.paidShare} />
              <dl className="min-w-0 flex-1 space-y-2.5">
                <Figure label="Total bill amount" value={formatRupees(totals.billed)} />
                <Figure label="Paid" value={formatRupees(totals.paid)} tone="emerald" />
                <Figure label="Left to pay" value={formatRupees(totals.left)} tone={totals.left > 0 ? 'red' : 'default'} />
              </dl>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2 border-t border-slate-100 pt-4">
              <CountTile
                icon={<Clock3 className="h-3.5 w-3.5" />}
                count={totals.dueCount}
                label="Payment left"
                hint={totals.partCount > 0 ? `${totals.partCount} part paid` : undefined}
                tone="red"
                onClick={() => onOpenStatus('due')}
              />
              <CountTile
                icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                count={totals.paidCount}
                label="Fully paid"
                tone="emerald"
                onClick={() => onOpenStatus('paid')}
              />
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

/* ---------- Period rows and breakdown ---------- */

function PeriodRow({
  color,
  label,
  value,
  detail,
}: {
  color: string;
  label: string;
  /** null while loading. */
  value: string | null;
  detail: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
      <span className="mt-2 h-1 w-4 shrink-0 rounded-full" style={{ background: color }} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="truncate text-sm font-semibold text-slate-700">{label}</dt>
          <dd className="shrink-0 text-base font-bold tabular-nums text-slate-900">
            {value ?? <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
          </dd>
        </div>
        <p className="mt-0.5 text-xs text-slate-500">{detail}</p>
      </div>
    </div>
  );
}

const BREAKDOWN_ROWS = 6;

/** The chart's numbers as a list, newest first, leaving out empty days. */
function Breakdown({
  title,
  rows,
  showSales,
}: {
  title: string;
  rows: { start: string; label: string; sales: number; purchases: number; paid: number }[];
  showSales: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const active = rows.filter((r) => r.sales || r.purchases || r.paid).reverse();
  const shown = expanded ? active : active.slice(0, BREAKDOWN_ROWS);
  const whole = (n: number) => (n ? formatRupees(Math.round(n)) : '—');
  const cols = showSales ? 'grid-cols-[minmax(0,1.1fr)_repeat(3,minmax(0,1fr))]' : 'grid-cols-[minmax(0,1.1fr)_repeat(2,minmax(0,1fr))]';

  return (
    <div className="mt-4 border-t border-slate-100 pt-4">
      <h3 className="text-sm font-bold text-slate-500">{title}</h3>
      <div className={`mt-2 grid ${cols} text-xs`}>
        <span className="py-1.5 text-slate-400" />
        {showSales && <span className="py-1.5 pl-2 text-right font-semibold text-slate-500">Sales</span>}
        <span className="py-1.5 pl-2 text-right font-semibold text-slate-500">Bought</span>
        <span className="py-1.5 pl-2 text-right font-semibold text-slate-500">Paid</span>
        {shown.map((r) => (
          <div key={r.start} className="contents">
            <span className="truncate border-t border-slate-100 py-2 font-medium text-slate-700">{r.label.replace('Week of ', 'Wk ')}</span>
            {showSales && <span className="truncate border-t border-slate-100 py-2 pl-2 text-right tabular-nums text-slate-900">{whole(r.sales)}</span>}
            <span className="truncate border-t border-slate-100 py-2 pl-2 text-right tabular-nums text-slate-900">{whole(r.purchases)}</span>
            <span className="truncate border-t border-slate-100 py-2 pl-2 text-right tabular-nums text-slate-900">{whole(r.paid)}</span>
          </div>
        ))}
      </div>
      {active.length > BREAKDOWN_ROWS && (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
        >
          {expanded ? 'Show less' : `Show all ${active.length}`}
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </button>
      )}
    </div>
  );
}


/* ---------- Overall progress ring ---------- */

function ProgressRing({ share }: { share: number }) {
  const size = 120;
  const stroke = 12;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const filled = Math.max(0, Math.min(1, share)) * c;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={`${formatShare(share)} of the total bill amount is paid`}
      >
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#d1fae5" strokeWidth={stroke} />
        {filled > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="#059669"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${filled} ${c}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-bold leading-none text-slate-900">{formatShare(share)}</span>
        <span className="mt-1 text-xs font-medium text-slate-500">paid</span>
      </div>
    </div>
  );
}

const figureTones = {
  default: 'text-slate-900',
  emerald: 'text-emerald-700',
  red: 'text-red-700',
};

function Figure({ label, value, tone = 'default' }: { label: string; value: string; tone?: keyof typeof figureTones }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={`truncate text-base font-bold ${figureTones[tone]}`}>{value}</dd>
    </div>
  );
}

function CountTile({
  icon,
  count,
  label,
  hint,
  tone,
  onClick,
}: {
  icon: ReactNode;
  count: number;
  label: string;
  hint?: string;
  tone: 'red' | 'emerald';
  onClick: () => void;
}) {
  const iconTone = tone === 'red' ? 'text-red-600' : 'text-emerald-600';
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-w-0 rounded-xl border border-slate-200 p-3 text-left hover:border-slate-300 hover:bg-slate-50 cursor-pointer transition-colors"
    >
      <span className="flex items-center justify-between gap-2">
        <span className="text-lg font-bold leading-tight text-slate-900">
          {count} <span className="text-sm font-semibold text-slate-500">{count === 1 ? 'bill' : 'bills'}</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
      </span>
      <span className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-slate-600">
        <span className={`shrink-0 ${iconTone}`}>{icon}</span>
        <span className="truncate">{label}</span>
      </span>
      {hint && <span className="mt-0.5 block truncate text-xs text-slate-400">{hint}</span>}
    </button>
  );
}

/* ---------- Party donut + legend ---------- */

function arcPath(cx: number, cy: number, r: number, start: number, end: number): string {
  const x0 = cx + r * Math.sin(start);
  const y0 = cy - r * Math.cos(start);
  const x1 = cx + r * Math.sin(end);
  const y1 = cy - r * Math.cos(end);
  const large = end - start > Math.PI ? 1 : 0;
  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

function PartyPie({
  slices,
  total,
  centerLabel,
  onOpenParty,
}: {
  slices: PartySlice[];
  total: number;
  centerLabel: string;
  onOpenParty: (name: string) => void;
}) {
  const [active, setActive] = useState<number | null>(null);
  const [othersOpen, setOthersOpen] = useState(false);

  const size = 200;
  const stroke = 26;
  const r = (size - stroke) / 2;
  const cx = size / 2;
  // 2px of white between slices, measured along the ring.
  const gap = slices.length > 1 ? 2 / r : 0;

  let angle = 0;
  const arcs = slices.map((slice, i) => {
    const sweep = slice.share * Math.PI * 2;
    const start = angle;
    angle += sweep;
    return { slice, i, start: start + gap / 2, end: start + sweep - gap / 2 };
  });

  const shown = active !== null ? slices[active] : null;

  return (
    <div className="mt-4 flex flex-col items-center gap-5 sm:flex-row sm:items-start sm:gap-8">
      <div className="relative shrink-0" style={{ width: size, height: size }} onPointerLeave={() => setActive(null)}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${centerLabel} ${formatRupees(total)}, split by party`}>
          {slices.length === 1 ? (
            <circle
              cx={cx}
              cy={cx}
              r={r}
              fill="none"
              stroke={sliceColor(slices[0], 0)}
              strokeWidth={stroke}
              onPointerEnter={() => setActive(0)}
              onClick={() => setActive(active === 0 ? null : 0)}
              className="cursor-pointer"
            />
          ) : (
            arcs.map(({ slice, i, start, end }) =>
              end > start ? (
                <path
                  key={slice.others ? '__others' : slice.name}
                  d={arcPath(cx, cx, r, start, end)}
                  fill="none"
                  stroke={sliceColor(slice, i)}
                  strokeWidth={active === i ? stroke + 6 : stroke}
                  opacity={active === null || active === i ? 1 : 0.35}
                  onPointerEnter={() => setActive(i)}
                  onClick={() => setActive(active === i ? null : i)}
                  className="cursor-pointer transition-[opacity,stroke-width] duration-150"
                />
              ) : null
            )
          )}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-10 text-center">
          <span className="w-full truncate text-xs font-medium text-slate-500">{shown ? shown.name : centerLabel}</span>
          <span className="mt-0.5 text-lg font-bold leading-tight text-slate-900">
            {formatRupees(shown ? shown.amount : total)}
          </span>
          {shown && <span className="text-xs font-semibold text-slate-500">{formatShare(shown.share)}</span>}
        </div>
      </div>

      {/* Legend: every figure is here as text, so the colours are never the only clue. */}
      <ul className="w-full min-w-0 flex-1 divide-y divide-slate-100">
        {slices.map((slice, i) => {
          const isActive = active === i;
          const rowClass = `flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left cursor-pointer transition-colors ${
            isActive ? 'bg-slate-50' : 'hover:bg-slate-50'
          }`;
          const content = (
            <>
              <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: sliceColor(slice, i) }} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-slate-900">
                  {slice.others ? `Others (${slice.others.length} parties)` : slice.name}
                </span>
                <span className="block text-xs text-slate-500">{formatShare(slice.share)}</span>
              </span>
              <span className="shrink-0 text-sm font-bold tabular-nums text-slate-900">{formatRupees(slice.amount)}</span>
              {slice.others ? (
                <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${othersOpen ? 'rotate-180' : ''}`} />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
              )}
            </>
          );
          return (
            <li key={slice.others ? '__others' : slice.name} onPointerEnter={() => setActive(i)} onPointerLeave={() => setActive(null)}>
              {slice.others ? (
                <>
                  <button type="button" className={rowClass} aria-expanded={othersOpen} onClick={() => setOthersOpen((o) => !o)}>
                    {content}
                  </button>
                  {othersOpen && (
                    <ul className="mb-2 ml-6 border-l border-slate-200 pl-2">
                      {slice.others.map((p) => (
                        <li key={p.name}>
                          <button
                            type="button"
                            onClick={() => onOpenParty(p.name)}
                            className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-slate-50 cursor-pointer"
                          >
                            <span className="min-w-0 flex-1 truncate text-sm text-slate-700">{p.name}</span>
                            <span className="shrink-0 text-xs text-slate-500">{formatShare(p.share)}</span>
                            <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-900">{formatRupees(p.amount)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <button type="button" className={rowClass} onClick={() => onOpenParty(slice.name)} title={`See bills of ${slice.name}`}>
                  {content}
                </button>
              )}
            </li>
          );
        })}
        <li className="px-2 pt-2.5 text-xs text-slate-400">Tap a party to see its bills.</li>
      </ul>
    </div>
  );
}
