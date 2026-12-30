import { useMemo } from 'react';

export interface BarDatum {
  label: string;
  value: number;
  display?: string;
}

/** Horizontal bar chart rendered with divs — no chart library needed. */
export function BarChart({ data, max, unit = '', color = 'bg-leaf-500' }: { data: BarDatum[]; max?: number; unit?: string; color?: string }) {
  const maxV = max ?? Math.max(...data.map((d) => d.value), 1);
  return (
    <div className="flex flex-col gap-2.5">
      {data.map((d) => (
        <div key={d.label} className="grid grid-cols-[110px_1fr_64px] sm:grid-cols-[150px_1fr_72px] items-center gap-2">
          <span className="text-xs font-semibold text-ink-soft truncate" title={d.label}>{d.label}</span>
          <div className="h-3.5 rounded-full bg-[#efe9d9] overflow-hidden">
            <div className={`h-full rounded-full transition-all duration-500 ${color}`} style={{ width: `${Math.min(100, (d.value / maxV) * 100)}%` }} />
          </div>
          <span className="text-xs font-bold text-ink text-right tabular-nums">{d.display ?? `${Math.round(d.value)}${unit}`}</span>
        </div>
      ))}
    </div>
  );
}

/** Grouped before/after comparison using paired horizontal bars. */
export function BeforeAfterChart({
  data,
}: {
  data: { label: string; before: number; after: number; unit?: string; higherIsBetter?: boolean }[];
}) {
  return (
    <div className="flex flex-col gap-4">
      {data.map((d) => {
        const maxV = Math.max(d.before, d.after) || 1;
        return (
          <div key={d.label}>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-bold text-ink">{d.label}</span>
            </div>
            <div className="flex flex-col gap-1">
              <div className="grid grid-cols-[64px_1fr_70px] items-center gap-2">
                <span className="text-[11px] font-semibold text-ink-soft text-right">Baseline</span>
                <div className="h-3 rounded-full bg-[#efe9d9] overflow-hidden">
                  <div className="h-full rounded-full bg-[#c9bfa4] transition-all duration-500" style={{ width: `${(d.before / maxV) * 100}%` }} />
                </div>
                <span className="text-[11px] font-bold text-ink-soft tabular-nums">{fmt(d.before)}{d.unit ?? ''}</span>
              </div>
              <div className="grid grid-cols-[64px_1fr_70px] items-center gap-2">
                <span className="text-[11px] font-semibold text-leaf-600 text-right">Post</span>
                <div className="h-3 rounded-full bg-[#efe9d9] overflow-hidden">
                  <div className="h-full rounded-full bg-leaf-500 transition-all duration-500" style={{ width: `${(d.after / maxV) * 100}%` }} />
                </div>
                <span className="text-[11px] font-bold text-leaf-600 tabular-nums">{fmt(d.after)}{d.unit ?? ''}</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** Simple sparkline-style trend line for feedback volume over time. */
export function TrendLine({ points, height = 64 }: { points: { label: string; value: number }[]; height?: number }) {
  const path = useMemo(() => {
    if (points.length < 2) return null;
    const maxV = Math.max(...points.map((p) => p.value), 1);
    const step = 100 / (points.length - 1);
    return points.map((p, i) => `${i * step},${100 - (p.value / maxV) * 90 - 5}`).join(' ');
  }, [points]);
  if (!path) return <p className="pp-fine">Not enough data yet for a trend.</p>;
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ height }} className="w-full" role="img" aria-label="Feedback trend">
      <polyline points={path} fill="none" stroke="#2f6b3f" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
