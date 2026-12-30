import { useState } from 'react';
import type { PeriodAggregate, TrackerMealType, WasteDemandLog } from '@/lib/wasteDemand';
import { computeLogMetrics } from '@/lib/wasteDemand';

function shortDate(key: string): string {
  // YYYY-MM-DD -> MM-DD, keep weekly/monthly keys readable
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return key.slice(5);
  return key;
}

function ChartEmpty({ message }: { message: string }) {
  return (
    <div className="rounded-xl border border-dashed border-line bg-cream/60 px-4 py-8 text-center text-xs text-ink-soft">
      {message}
    </div>
  );
}

/** 1. Prepared vs Consumed servings (paired bars + unserved hover readout). */
export function PreparedVsConsumedChart({ data }: { data: PeriodAggregate[] }) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  if (data.length === 0) {
    return <ChartEmpty message="Log at least one meal to compare servings prepared vs consumed." />;
  }

  const maxVal = Math.max(1, ...data.map((d) => Math.max(d.servingsPrepared, d.servingsConsumed)));
  const active = activeIdx !== null ? data[activeIdx] : data[data.length - 1];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-leaf-200 border border-leaf-400" /> Prepared
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-leaf-600" /> Consumed
          </span>
        </div>
        {active && (
          <span className="tabular-nums font-medium text-ink">
            {active.label}: {active.servingsPrepared} prep · {active.servingsConsumed} consumed · {active.unservedPortions} unserved ({active.unservedRatePct.toFixed(1)}%)
          </span>
        )}
      </div>

      <div
        className="flex items-end gap-2 h-44 pt-4 pb-1 px-1 overflow-x-auto border-b border-line"
        role="img"
        aria-label="Bar chart comparing servings prepared and servings consumed over time"
      >
        {data.map((d, i) => {
          const prepPct = Math.max(3, (d.servingsPrepared / maxVal) * 100);
          const consPct = Math.max(d.servingsConsumed > 0 ? 3 : 0, (d.servingsConsumed / maxVal) * 100);
          const isFocused = activeIdx === i;
          return (
            <button
              key={d.periodKey}
              type="button"
              onMouseEnter={() => setActiveIdx(i)}
              onFocus={() => setActiveIdx(i)}
              onClick={() => setActiveIdx(i)}
              className={`group flex-1 min-w-[36px] h-full flex flex-col justify-end items-center gap-1 rounded-t-lg px-0.5 transition focus:outline-none focus:ring-2 focus:ring-leaf-400 ${isFocused ? 'bg-sand/70' : 'hover:bg-sand/40'}`}
              title={`${d.label}: ${d.servingsPrepared} prepared, ${d.servingsConsumed} consumed, ${d.unservedPortions} unserved`}
            >
              <div className="w-full flex-1 flex items-end justify-center gap-1">
                <div
                  className="w-3 sm:w-3.5 rounded-t-sm bg-leaf-200 border border-leaf-300 transition-all duration-300"
                  style={{ height: `${prepPct}%` }}
                />
                <div
                  className="w-3 sm:w-3.5 rounded-t-sm bg-leaf-600 transition-all duration-300"
                  style={{ height: `${consPct}%` }}
                />
              </div>
              <span className="text-[10px] text-ink-soft tabular-nums whitespace-nowrap">{shortDate(d.label)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 2. Actual discarded food weight (kg) over time — separate from unserved portions. */
export function DiscardedWasteChart({ data }: { data: PeriodAggregate[] }) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  if (data.length === 0) {
    return <ChartEmpty message="No weighed discarded food logs recorded for this filter." />;
  }

  const maxKg = Math.max(0.5, ...data.map((d) => d.discardedFoodKg));
  const active = activeIdx !== null ? data[activeIdx] : data[data.length - 1];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-clay-400" /> Actual discarded food (kg)
        </span>
        {active && (
          <span className="tabular-nums font-medium text-ink">
            {active.label}: {active.discardedFoodKg.toFixed(2)} kg weighed ({active.recordCount} {active.recordCount === 1 ? 'log' : 'logs'})
          </span>
        )}
      </div>

      <div
        className="flex items-end gap-2 h-40 pt-4 pb-1 px-1 overflow-x-auto border-b border-line"
        role="img"
        aria-label="Bar chart showing actual discarded food weight in kilograms over time"
      >
        {data.map((d, i) => {
          const pct = d.discardedFoodKg > 0 ? Math.max(4, (d.discardedFoodKg / maxKg) * 100) : 1.5;
          const isFocused = activeIdx === i;
          return (
            <button
              key={d.periodKey}
              type="button"
              onMouseEnter={() => setActiveIdx(i)}
              onFocus={() => setActiveIdx(i)}
              onClick={() => setActiveIdx(i)}
              className={`flex-1 min-w-[36px] h-full flex flex-col justify-end items-center gap-1 rounded-t-lg px-0.5 transition focus:outline-none focus:ring-2 focus:ring-clay-300 ${isFocused ? 'bg-clay-50/70' : 'hover:bg-sand/40'}`}
              title={`${d.label}: ${d.discardedFoodKg.toFixed(2)} kg discarded`}
            >
              <div className="w-full flex-1 flex flex-col justify-end items-center">
                <span className="text-[10px] font-semibold text-clay-500 tabular-nums mb-0.5">
                  {d.discardedFoodKg > 0 ? d.discardedFoodKg.toFixed(1) : '0'}
                </span>
                <div
                  className="w-5 sm:w-6 rounded-t-sm bg-clay-400 transition-all duration-300"
                  style={{ height: `${pct}%` }}
                />
              </div>
              <span className="text-[10px] text-ink-soft tabular-nums whitespace-nowrap">{shortDate(d.label)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 3. Forecast predictions vs actual consumption (with MAE badge). */
export function ForecastVsActualChart({
  comparisons,
  mae,
}: {
  comparisons: Array<{ date: string; mealType: TrackerMealType; predicted: number; actual: number; absError: number }>;
  mae: number | null;
}) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  if (comparisons.length === 0) {
    return (
      <ChartEmpty message="Approve a forecast plan and record the actual meal log for the same date, meal type, and dish to compare prediction vs actual consumption and calculate MAE." />
    );
  }

  const maxVal = Math.max(1, ...comparisons.map((c) => Math.max(c.predicted, c.actual)));
  const active = activeIdx !== null ? comparisons[activeIdx] : comparisons[comparisons.length - 1];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-turm-400" /> Predicted
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-leaf-600" /> Actual consumed
          </span>
          {mae !== null && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-leaf-50 border border-leaf-200 text-leaf-700 font-bold tabular-nums">
              MAE: {mae.toFixed(1)} servings
            </span>
          )}
        </div>
        {active && (
          <span className="tabular-nums font-medium text-ink">
            {active.date} ({active.mealType}): pred {active.predicted.toFixed(1)} vs actual {active.actual} (|err| {active.absError.toFixed(1)})
          </span>
        )}
      </div>

      <div
        className="flex items-end gap-2 h-40 pt-4 pb-1 px-1 overflow-x-auto border-b border-line"
        role="img"
        aria-label="Bar chart comparing demand forecast predictions against actual servings consumed"
      >
        {comparisons.map((c, i) => {
          const predPct = Math.max(3, (c.predicted / maxVal) * 100);
          const actPct = Math.max(3, (c.actual / maxVal) * 100);
          const isFocused = activeIdx === i;
          return (
            <button
              key={`${c.date}-${c.mealType}-${i}`}
              type="button"
              onMouseEnter={() => setActiveIdx(i)}
              onFocus={() => setActiveIdx(i)}
              onClick={() => setActiveIdx(i)}
              className={`flex-1 min-w-[44px] h-full flex flex-col justify-end items-center gap-1 rounded-t-lg px-0.5 transition focus:outline-none focus:ring-2 focus:ring-turm-400 ${isFocused ? 'bg-turm-50' : 'hover:bg-sand/40'}`}
            >
              <div className="w-full flex-1 flex items-end justify-center gap-1">
                <div className="w-3 rounded-t-sm bg-turm-400 transition-all duration-300" style={{ height: `${predPct}%` }} />
                <div className="w-3 rounded-t-sm bg-leaf-600 transition-all duration-300" style={{ height: `${actPct}%` }} />
              </div>
              <span className="text-[10px] text-ink-soft tabular-nums whitespace-nowrap">{shortDate(c.date)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 4. Meal popularity (average consumed servings per dish). */
export function MealPopularityChart({ logs }: { logs: WasteDemandLog[] }) {
  if (logs.length === 0) {
    return <ChartEmpty message="No meal records available to rank dish popularity." />;
  }

  const map = new Map<string, { name: string; consumed: number; prepared: number; count: number }>();
  for (const r of logs) {
    const key = r.recipeId || r.recipeName;
    const prev = map.get(key) ?? { name: r.recipeName, consumed: 0, prepared: 0, count: 0 };
    prev.consumed += r.servingsConsumed;
    prev.prepared += r.servingsPrepared;
    prev.count += 1;
    map.set(key, prev);
  }

  const ranked = Array.from(map.values())
    .map((x) => ({
      ...x,
      avgConsumed: x.consumed / x.count,
      uptakePct: x.prepared > 0 ? (x.consumed / x.prepared) * 100 : 0,
    }))
    .sort((a, b) => b.avgConsumed - a.avgConsumed)
    .slice(0, 7);

  const maxAvg = Math.max(1, ...ranked.map((x) => x.avgConsumed));

  return (
    <div className="flex flex-col gap-2.5" role="img" aria-label="Horizontal bar chart ranking meal popularity by average servings consumed">
      {ranked.map((item) => {
        const pct = Math.max(4, (item.avgConsumed / maxAvg) * 100);
        return (
          <div key={item.name} className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-ink truncate" title={item.name}>{item.name}</span>
              <span className="text-ink-soft tabular-nums shrink-0">
                {item.avgConsumed.toFixed(1)} avg · {item.uptakePct.toFixed(0)}% uptake ({item.count})
              </span>
            </div>
            <div className="h-2.5 rounded-full bg-sand overflow-hidden">
              <div
                className="h-full rounded-full bg-leaf-500 transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 5. Actual food waste per serving (grams) over time. */
export function WastePerServingChart({ logs }: { logs: WasteDemandLog[] }) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const sorted = [...logs].sort((a, b) => a.date.localeCompare(b.date) || a.mealType.localeCompare(b.mealType));
  if (sorted.length === 0) {
    return <ChartEmpty message="Log weighed discarded food and servings prepared to track waste per serving (g)." />;
  }

  const points = sorted.map((l) => {
    const m = computeLogMetrics(l);
    return {
      key: l.id,
      date: l.date,
      mealType: l.mealType,
      recipeName: l.recipeName,
      wasteG: m.wastePerServingG,
      discardedKg: l.discardedFoodKg,
    };
  });

  const maxG = Math.max(10, ...points.map((p) => p.wasteG));
  const active = activeIdx !== null ? points[activeIdx] : points[points.length - 1];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-turm-500" /> Actual waste (g / serving prepared)
        </span>
        {active && (
          <span className="tabular-nums font-medium text-ink">
            {active.date} · {active.recipeName}: {active.wasteG.toFixed(1)} g/srv ({active.discardedKg.toFixed(2)} kg)
          </span>
        )}
      </div>

      <div
        className="flex items-end gap-2 h-40 pt-4 pb-1 px-1 overflow-x-auto border-b border-line"
        role="img"
        aria-label="Bar chart showing actual food waste in grams per serving prepared"
      >
        {points.map((p, i) => {
          const pct = p.wasteG > 0 ? Math.max(4, (p.wasteG / maxG) * 100) : 1.5;
          const isFocused = activeIdx === i;
          return (
            <button
              key={p.key}
              type="button"
              onMouseEnter={() => setActiveIdx(i)}
              onFocus={() => setActiveIdx(i)}
              onClick={() => setActiveIdx(i)}
              className={`flex-1 min-w-[36px] h-full flex flex-col justify-end items-center gap-1 rounded-t-lg px-0.5 transition focus:outline-none focus:ring-2 focus:ring-turm-400 ${isFocused ? 'bg-turm-50' : 'hover:bg-sand/40'}`}
              title={`${p.date} (${p.recipeName}): ${p.wasteG.toFixed(1)} g/serving`}
            >
              <div className="w-full flex-1 flex flex-col justify-end items-center">
                <span className="text-[10px] font-semibold text-turm-700 tabular-nums mb-0.5">
                  {p.wasteG > 0 ? p.wasteG.toFixed(0) : '0'}
                </span>
                <div
                  className="w-4 sm:w-5 rounded-t-sm bg-turm-500 transition-all duration-300"
                  style={{ height: `${pct}%` }}
                />
              </div>
              <span className="text-[10px] text-ink-soft tabular-nums whitespace-nowrap">{shortDate(p.date)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
