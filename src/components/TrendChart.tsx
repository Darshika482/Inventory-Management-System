import { useEffect, useRef, useState } from 'react';
import { formatRupees } from '../lib/billStats';
import { formatCompactRupees } from '../lib/periodStats';

export interface TrendSeries {
  key: string;
  label: string;
  color: string;
  values: number[];
}

interface TrendChartProps {
  labels: string[];
  series: TrendSeries[];
  height?: number;
}

/** Rounds the top of the scale up to 1, 2 or 5 × a power of ten, so gridlines land on plain numbers. */
function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 5, 10].find((m) => m * power >= value) ?? 10;
  return step * power;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * A plain line chart: one thin line per series over the same rupee scale,
 * with a crosshair and a tooltip for the day / week / month under the finger.
 */
export function TrendChart({ labels, series, height = 190 }: TrendChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);

  const left = 48;
  const right = 10;
  const top = 10;
  const bottom = 24;
  const plotW = Math.max(0, width - left - right);
  const plotH = height - top - bottom;
  const count = labels.length;

  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const x = (i: number) => left + (count <= 1 ? plotW / 2 : (i / (count - 1)) * plotW);
  const y = (v: number) => top + plotH - (v / max) * plotH;
  const ticks = [0, max / 2, max];

  // First, middle and last labels: enough to place the line in time without crowding.
  const labelIdx = count <= 2 ? labels.map((_, i) => i) : [0, Math.floor((count - 1) / 2), count - 1];

  const pick = (clientX: number) => {
    const el = ref.current;
    if (!el || count === 0) return;
    const px = clientX - el.getBoundingClientRect().left;
    const i = count <= 1 ? 0 : Math.round(((px - left) / plotW) * (count - 1));
    setActive(Math.max(0, Math.min(count - 1, i)));
  };

  const tipLeft = active !== null ? Math.min(Math.max(x(active), 104), Math.max(104, width - 104)) : 0;

  return (
    <div
      ref={ref}
      className="relative w-full select-none touch-pan-y"
      style={{ height }}
      onPointerMove={(e) => pick(e.clientX)}
      onPointerDown={(e) => pick(e.clientX)}
      onPointerLeave={() => setActive(null)}
    >
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={`Trend of ${series.map((s) => s.label).join(', ')}`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} stroke="#e2e8f0" strokeWidth={1} />
              <text x={left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="#64748b">
                {formatCompactRupees(t)}
              </text>
            </g>
          ))}
          {labelIdx.map((i) => (
            <text
              key={i}
              x={x(i)}
              y={height - 6}
              fontSize={11}
              fill="#64748b"
              textAnchor={count <= 1 ? 'middle' : i === 0 ? 'start' : i === count - 1 ? 'end' : 'middle'}
            >
              {labels[i].replace('Week of ', '')}
            </text>
          ))}

          {series.map((s) =>
            count <= 1 ? (
              <circle key={s.key} cx={x(0)} cy={y(s.values[0] ?? 0)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />
            ) : (
              <path
                key={s.key}
                d={s.values.map((v, i) => `${i ? 'L' : 'M'} ${x(i)} ${y(v)}`).join(' ')}
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )
          )}

          {active !== null && (
            <g>
              <line x1={x(active)} x2={x(active)} y1={top} y2={top + plotH} stroke="#94a3b8" strokeWidth={1} />
              {series.map((s) => (
                <circle key={s.key} cx={x(active)} cy={y(s.values[active] ?? 0)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
      )}

      {active !== null && (
        <div
          className="pointer-events-none absolute top-0 z-10 w-52 -translate-x-1/2 -translate-y-[calc(100%+6px)] rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-lg"
          style={{ left: tipLeft }}
        >
          <p className="text-xs font-bold text-slate-900">{labels[active]}</p>
          {series.map((s) => (
            <p key={s.key} className="mt-1 flex items-center gap-1.5 text-xs text-slate-600">
              <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden />
              <span className="flex-1 truncate">{s.label}</span>
              <span className="font-bold tabular-nums text-slate-900">{formatRupees(s.values[active] ?? 0)}</span>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
