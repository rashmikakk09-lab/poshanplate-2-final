import { useState } from 'react';
import type { CommunityImpact, NutritionImpact, TrajectoryPoint } from '@/lib/monthlyReport';
import type { PeriodAggregate } from '@/lib/wasteDemand';

function ChartEmpty({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-line bg-cream/60 px-4 py-7 text-center text-xs text-ink-soft">
      {text}
    </div>
  );
}

/** 1. Pilot Trajectory Chart (Poshan Score vs Actual Discarded Food Weight kg). */
export function ScoreVsWasteTrajectoryChart({ points }: { points: TrajectoryPoint[] }) {
  const hasAny = points.some((p) => p.measuredPoshanScore !== null || p.discardedFoodKg !== null);
  if (!hasAny) {
    return <ChartEmpty text="Record monthly pilot measurements or waste logs to visualize the trajectory." />;
  }

  const maxScore = Math.max(100, ...points.map((p) => p.measuredPoshanScore ?? 0));
  const maxWaste = Math.max(10, ...points.map((p) => p.discardedFoodKg ?? 0));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-4 text-xs text-ink-soft">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-leaf-600" /> Measured Poshan Score (pts)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-clay-400" /> Actual Food Waste (kg)
        </span>
      </div>

      <div className="flex flex-col gap-2.5" role="img" aria-label="Monthly trajectory comparing measured Poshan Score and actual discarded food weight">
        {points.map((pt) => {
          const scoreW = pt.measuredPoshanScore !== null ? Math.max(3, (pt.measuredPoshanScore / maxScore) * 100) : 0;
          const wasteW = pt.discardedFoodKg !== null ? Math.max(3, (pt.discardedFoodKg / maxWaste) * 100) : 0;
          return (
            <div key={pt.monthKey} className="grid grid-cols-12 items-center gap-2 text-xs">
              <span className="col-span-3 sm:col-span-2 font-semibold text-ink truncate">{pt.label}</span>
              <div className="col-span-9 sm:col-span-10 grid sm:grid-cols-2 gap-2">
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-2.5 rounded-full bg-sand overflow-hidden">
                    <div className="h-full rounded-full bg-leaf-600 transition-all duration-300" style={{ width: `${scoreW}%` }} />
                  </div>
                  <span className="w-16 text-right tabular-nums text-leaf-700 font-semibold">
                    {pt.measuredPoshanScore !== null ? `${pt.measuredPoshanScore.toFixed(1)} pts` : '—'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-2.5 rounded-full bg-sand overflow-hidden">
                    <div className="h-full rounded-full bg-clay-400 transition-all duration-300" style={{ width: `${wasteW}%` }} />
                  </div>
                  <span className="w-16 text-right tabular-nums text-clay-500 font-semibold">
                    {pt.discardedFoodKg !== null ? `${pt.discardedFoodKg.toFixed(1)} kg` : '—'}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 2. Nutrition Baseline vs Post Comparison (Measured when available). */
export function NutritionComparisonChart({ nutrition }: { nutrition: NutritionImpact }) {
  const rows = [
    { label: 'Poshan Score (pts)', before: nutrition.measuredBaselinePoshan, after: nutrition.measuredPostPoshan },
    { label: 'Protein (g/plate)', before: nutrition.measuredBaselineProtein, after: nutrition.measuredPostProtein },
    { label: 'Iron (mg/plate)', before: nutrition.measuredBaselineIron, after: nutrition.measuredPostIron },
    { label: 'Fibre (g/plate)', before: nutrition.measuredBaselineFibre, after: nutrition.measuredPostFibre },
  ].filter((r) => r.before !== null || r.after !== null);

  if (rows.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <ChartEmpty text="Insufficient measured pilot nutrition data in this period. Showing modelled Score Engine menu comparison below." />
        <div className="rounded-xl bg-cream border border-line p-3 text-xs">
          <div className="flex items-center justify-between mb-1">
            <span className="font-semibold text-ink">Starting Menu (modelled baseline)</span>
            <span className="tabular-nums font-bold">{nutrition.modelledBaselineMenuScore.toFixed(1)} pts</span>
          </div>
          <div className="h-2.5 rounded-full bg-sand overflow-hidden mb-2">
            <div className="h-full rounded-full bg-ink-soft/50" style={{ width: `${Math.min(100, nutrition.modelledBaselineMenuScore)}%` }} />
          </div>
          <div className="flex items-center justify-between mb-1">
            <span className="font-semibold text-leaf-700">Current Menu (modelled plan)</span>
            <span className="tabular-nums font-bold text-leaf-700">{nutrition.modelledCurrentMenuScore.toFixed(1)} pts</span>
          </div>
          <div className="h-2.5 rounded-full bg-sand overflow-hidden">
            <div className="h-full rounded-full bg-leaf-600" style={{ width: `${Math.min(100, nutrition.modelledCurrentMenuScore)}%` }} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" role="img" aria-label="Grouped comparison of measured baseline and post-pilot nutritional metrics">
      <div className="flex items-center gap-4 text-xs text-ink-soft">
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-ink-soft/40" /> Baseline</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-leaf-600" /> Post-pilot</span>
      </div>
      {rows.map((r) => {
        const max = Math.max(1, r.before ?? 0, r.after ?? 0);
        const bw = r.before !== null ? Math.max(2, (r.before / max) * 100) : 0;
        const aw = r.after !== null ? Math.max(2, (r.after / max) * 100) : 0;
        return (
          <div key={r.label} className="flex flex-col gap-1 text-xs">
            <div className="flex justify-between gap-2">
              <span className="font-semibold text-ink">{r.label}</span>
              <span className="tabular-nums text-ink-soft">
                {r.before !== null ? r.before.toFixed(1) : '—'} → <b className="text-leaf-700">{r.after !== null ? r.after.toFixed(1) : '—'}</b>
              </span>
            </div>
            <div className="grid gap-1">
              <div className="h-2 rounded-full bg-sand overflow-hidden">
                <div className="h-full rounded-full bg-ink-soft/45" style={{ width: `${bw}%` }} />
              </div>
              <div className="h-2 rounded-full bg-sand overflow-hidden">
                <div className="h-full rounded-full bg-leaf-600" style={{ width: `${aw}%` }} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 3. Daily Demand & Waste Trend (interactive readout). */
export function PeriodWasteDemandChart({ data }: { data: PeriodAggregate[] }) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  if (data.length === 0) {
    return <ChartEmpty text="No waste & demand logs recorded in the selected date range." />;
  }

  const maxCons = Math.max(1, ...data.map((d) => d.servingsConsumed));
  const active = activeIdx !== null ? data[activeIdx] : data[data.length - 1];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-leaf-500" /> Servings consumed
        </span>
        {active && (
          <span className="tabular-nums font-medium text-ink">
            {active.label}: {active.servingsConsumed} consumed · {active.discardedFoodKg.toFixed(2)} kg wasted
          </span>
        )}
      </div>
      <div className="flex items-end gap-1.5 h-36 pt-3 pb-1 overflow-x-auto border-b border-line" role="img" aria-label="Daily servings consumed across the selected reporting period">
        {data.map((d, i) => {
          const pct = Math.max(4, (d.servingsConsumed / maxCons) * 100);
          return (
            <button
              key={d.periodKey}
              type="button"
              onMouseEnter={() => setActiveIdx(i)}
              onFocus={() => setActiveIdx(i)}
              onClick={() => setActiveIdx(i)}
              className={`flex-1 min-w-[24px] h-full flex flex-col justify-end items-center gap-1 rounded-t-md transition ${activeIdx === i ? 'bg-sand/70' : 'hover:bg-sand/40'}`}
            >
              <div className="w-3.5 sm:w-4 rounded-t-sm bg-leaf-500" style={{ height: `${pct}%` }} />
              <span className="text-[10px] text-ink-soft tabular-nums">{d.label.slice(8, 10) || d.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 4. Student Feedback Rating Breakdown (PoshanVoice 1–5 scale). */
export function RatingBreakdownChart({ community }: { community: CommunityImpact }) {
  const rows = [
    { label: 'Taste', val: community.avgTaste },
    { label: 'Food Quality', val: community.avgQuality },
    { label: 'Quantity', val: community.avgQuantity },
    { label: 'Variety', val: community.avgVariety },
  ];
  if (community.responseCount === 0) {
    return <ChartEmpty text="No matching student feedback responses recorded in this period." />;
  }

  return (
    <div className="flex flex-col gap-2.5" role="img" aria-label="Horizontal bars showing average student ratings on a 1 to 5 scale">
      {rows.map((r) => {
        const pct = r.val !== null ? (r.val / 5) * 100 : 0;
        return (
          <div key={r.label} className="flex flex-col gap-1 text-xs">
            <div className="flex justify-between">
              <span className="font-semibold text-ink">{r.label}</span>
              <span className="tabular-nums text-leaf-700 font-bold">{r.val !== null ? `${r.val.toFixed(1)} / 5` : '—'}</span>
            </div>
            <div className="h-2.5 rounded-full bg-sand overflow-hidden">
              <div className="h-full rounded-full bg-turm-400 transition-all duration-300" style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
