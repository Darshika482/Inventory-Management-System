import { useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, Clock3, PieChart } from 'lucide-react';
import type { PurchaseBill } from '../types';
import {
  formatRupees,
  formatShare,
  partySlices,
  partyTotals,
  summarizeBills,
  type PartySlice,
} from '../lib/billStats';

interface BillsAnalyticsProps {
  bills: PurchaseBill[];
  paidMap: Map<string, number>;
  onBack: () => void;
  /** Opens the bills list filtered to one party. */
  onOpenParty: (name: string) => void;
  /** Opens the bills list with a status filter. */
  onOpenStatus: (status: 'due' | 'paid') => void;
}

/**
 * Party colours, in a fixed order checked for colour-blind separation.
 * "Others" is a neutral gray: it is the leftovers, not a party of its own.
 */
const SLICE_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac'];
const OTHERS_COLOR = '#94a3b8';

const sliceColor = (slice: PartySlice, index: number) =>
  slice.others ? OTHERS_COLOR : SLICE_COLORS[index % SLICE_COLORS.length];

export function BillsAnalytics({ bills, paidMap, onBack, onOpenParty, onOpenStatus }: BillsAnalyticsProps) {
  const totals = useMemo(() => summarizeBills(bills, paidMap), [bills, paidMap]);
  const parties = useMemo(() => partyTotals(bills, paidMap), [bills, paidMap]);
  const [metric, setMetric] = useState<'paid' | 'left'>('paid');
  const { slices, total } = useMemo(() => partySlices(parties, metric), [parties, metric]);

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
            <h1 className="text-lg font-bold leading-tight">Payment analytics</h1>
            <p className="text-sm text-slate-500">
              {parties.length} {parties.length === 1 ? 'party' : 'parties'} · {totals.billCount}{' '}
              {totals.billCount === 1 ? 'bill' : 'bills'}
            </p>
          </div>
        </div>

        {totals.billCount === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
            <PieChart className="mx-auto h-10 w-10 text-slate-300" />
            <p className="mt-3 text-base font-semibold text-slate-700">No bills yet</p>
            <p className="mt-1 text-sm text-slate-500">Add a party bill to see your totals here.</p>
          </div>
        ) : (
          <>
            {/* Overall: how much of everything billed is paid */}
            <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs">
              <h2 className="text-sm font-bold text-slate-500">All bills</h2>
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

            {/* Party-wise split */}
            <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-bold text-slate-500">Party-wise</h2>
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
                  {metric === 'paid' ? 'Nothing paid to any party yet.' : 'Nothing left to pay. Every bill is paid.'}
                </div>
              ) : (
                <PartyPie
                  key={metric}
                  slices={slices}
                  total={total}
                  centerLabel={metric === 'paid' ? 'Total paid' : 'Total left'}
                  onOpenParty={onOpenParty}
                />
              )}
            </section>
          </>
        )}
      </div>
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
