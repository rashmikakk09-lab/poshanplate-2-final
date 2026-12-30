import { useEffect, useMemo, useState } from 'react';
import { BarChart3, FlaskConical, Plus, Trash2, Scale, Download } from 'lucide-react';
import { supabase, formatSupabaseError, type MeasurementRow } from '@/lib/supabase';
import { MetricCard, EmptyState, Banner, Toast, useToast } from '@/components/ui';
import { BeforeAfterChart } from '@/components/charts';
import { WasteDemandTracker } from '@/components/WasteDemandTracker';

const MEAL_TYPES = ['breakfast', 'lunch', 'dinner'] as const;

const emptyForm = {
  meal_type: 'lunch' as (typeof MEAL_TYPES)[number],
  meal_date: new Date().toISOString().slice(0, 10),
  period: 'baseline' as 'baseline' | 'post',
  poshan_score: '',
  protein_g: '',
  iron_mg: '',
  fibre_g: '',
  cost_per_plate: '',
  servings_sold: '',
  leftover_kg: '',
  acceptance_pct: '',
  choose_again_pct: '',
  dissatisfied_pct: '',
  notes: '',
};

/** Pilot impact dashboard. Houses both the Round 3 Module 5 Waste & Demand
    Tracker (local dev storage pending migration) and the preserved Supabase
    baseline vs post-improvement pilot study. */
export function PilotDashboard({ userEmail }: { userEmail?: string | null }) {
  const [view, setView] = useState<'tracker' | 'pilot'>('tracker');
  const [rows, setRows] = useState<MeasurementRow[] | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [mealFilter, setMealFilter] = useState<'all' | (typeof MEAL_TYPES)[number]>('all');
  const [showForm, setShowForm] = useState(false);
  const { toast, show } = useToast();

  const load = async () => {
    const { data, error } = await supabase
      .from('pilot_measurements')
      .select('*')
      .order('meal_date', { ascending: true })
      .limit(500);
    if (error) {
      show(formatSupabaseError(error, 'Could not load pilot measurements.'), 'error');
      setRows([]);
      return;
    }
    setRows(data ?? []);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(
    () => (rows ?? []).filter((r) => mealFilter === 'all' || r.meal_type === mealFilter),
    [rows, mealFilter],
  );

  const summarise = (period: 'baseline' | 'post') => {
    const subset = filtered.filter((r) => r.period === period);
    const mean = (pick: (r: MeasurementRow) => number | null) => {
      const vals = subset.map(pick).filter((v): v is number => v !== null);
      return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    };
    return {
      count: subset.length,
      poshan: mean((r) => r.poshan_score),
      protein: mean((r) => r.protein_g),
      iron: mean((r) => r.iron_mg),
      fibre: mean((r) => r.fibre_g),
      cost: mean((r) => r.cost_per_plate),
      acceptance: mean((r) => r.acceptance_pct),
      again: mean((r) => r.choose_again_pct),
      dissatisfied: mean((r) => r.dissatisfied_pct),
      servings: subset.reduce((a, r) => a + (r.servings_sold ?? 0), 0),
      waste: mean((r) => {
        if (r.leftover_kg === null || !r.servings_sold || r.servings_sold === 0) return null;
        return (r.leftover_kg * 1000) / r.servings_sold; // grams per serving
      }),
    };
  };

  const before = summarise('baseline');
  const after = summarise('post');

  const submit = async () => {
    const num = (s: string) => (s === '' ? null : Math.max(0, parseFloat(s) || 0));
    const { error } = await supabase.from('pilot_measurements').insert({
      meal_type: form.meal_type,
      meal_date: form.meal_date,
      period: form.period,
      poshan_score: num(form.poshan_score),
      protein_g: num(form.protein_g),
      iron_mg: num(form.iron_mg),
      fibre_g: num(form.fibre_g),
      cost_per_plate: num(form.cost_per_plate),
      servings_sold: form.servings_sold === '' ? null : Math.round(+form.servings_sold),
      leftover_kg: num(form.leftover_kg),
      acceptance_pct: num(form.acceptance_pct),
      choose_again_pct: num(form.choose_again_pct),
      dissatisfied_pct: num(form.dissatisfied_pct),
      notes: form.notes.trim().slice(0, 500),
    });
    if (error) {
      show(formatSupabaseError(error, 'Could not save the measurement.'), 'error');
      return;
    }
    show('Measurement saved.');
    setForm(emptyForm);
    setShowForm(false);
    load();
  };

  const remove = async (id: string) => {
    const { error } = await supabase.from('pilot_measurements').delete().eq('id', id);
    if (error) {
      show(formatSupabaseError(error, 'Could not delete the measurement.'), 'error');
      return;
    }
    show('Measurement removed.');
    load();
  };

  const exportCsv = () => {
    if (!rows || rows.length === 0) return;
    const header = ['date', 'meal_type', 'period', 'poshan_score', 'protein_g', 'iron_mg', 'fibre_g', 'cost_per_plate', 'servings_sold', 'leftover_kg', 'acceptance_pct', 'choose_again_pct', 'dissatisfied_pct', 'notes'];
    const lines = rows.map((r) =>
      [r.meal_date, r.meal_type, r.period, r.poshan_score ?? '', r.protein_g ?? '', r.iron_mg ?? '', r.fibre_g ?? '', r.cost_per_plate ?? '', r.servings_sold ?? '', r.leftover_kg ?? '', r.acceptance_pct ?? '', r.choose_again_pct ?? '', r.dissatisfied_pct ?? '', `"${r.notes.replace(/"/g, '""')}"`].join(','),
    );
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'poshanplate-pilot-measurements.csv';
    link.click();
  };

  const chartData = [
    { label: 'Poshan Score', before: before.poshan, after: after.poshan },
    { label: 'Protein (g)', before: before.protein, after: after.protein, unit: 'g' },
    { label: 'Iron (mg)', before: before.iron, after: after.iron, unit: 'mg' },
    { label: 'Fibre (g)', before: before.fibre, after: after.fibre, unit: 'g' },
    { label: 'Cost (Rs)', before: before.cost, after: after.cost },
    { label: 'Acceptance (%)', before: before.acceptance, after: after.acceptance, unit: '%' },
    { label: 'Choose again (%)', before: before.again, after: after.again, unit: '%' },
    { label: 'Dissatisfaction (%)', before: before.dissatisfied, after: after.dissatisfied, unit: '%' },
    { label: 'Servings sold', before: before.servings, after: after.servings },
    { label: 'Waste (g/serving)', before: before.waste, after: after.waste, unit: 'g' },
  ].filter((d) => d.before !== null || d.after !== null);

  return (
    <div className="flex flex-col gap-6">
      <section className="pp-hero-forest rounded-3xl p-6 text-white">
        <span className="text-[11px] uppercase tracking-[0.07em] font-bold text-turm-200/95 flex items-center gap-1.5"><FlaskConical size={14} /> Pilot &amp; Operations</span>
        <h1 className="font-display text-2xl font-extrabold tracking-tight mt-0.5">Pilot impact dashboard</h1>
        <p className="text-[13px] opacity-90 mt-1 max-w-2xl">
          Track daily servings, unserved portions, actual weighed food waste, and transparent demand forecasts — alongside the existing baseline vs post-improvement pilot study.
        </p>
        <div className="flex flex-wrap gap-2 mt-4">
          <button
            type="button"
            onClick={() => setView('tracker')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-[background-color,color,box-shadow] duration-150 ${view === 'tracker' ? 'bg-[#fcf9f2] text-leaf-800 shadow-sm' : 'bg-white/15 text-white hover:bg-white/25'}`}
          >
            <BarChart3 size={15} /> Waste &amp; Demand Tracker
          </button>
          <button
            type="button"
            onClick={() => setView('pilot')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-[background-color,color,box-shadow] duration-150 ${view === 'pilot' ? 'bg-[#fcf9f2] text-leaf-800 shadow-sm' : 'bg-white/15 text-white hover:bg-white/25'}`}
          >
            <FlaskConical size={15} /> Baseline vs Post (Pilot Study)
          </button>
        </div>
      </section>

      {view === 'tracker' ? (
        <WasteDemandTracker userEmail={userEmail} />
      ) : (
        <>
          <Banner>
            <b>Not measured yet.</b> All figures here are manually entered records for the proposed pilot. Nothing on this page is a measured result — empty charts simply mean no measurement has been recorded.
          </Banner>

          <div className="flex flex-wrap gap-2 items-center">
            <div className="flex gap-2">
              <button type="button" className={`pp-chip ${mealFilter === 'all' ? 'pp-chip-on' : ''}`} onClick={() => setMealFilter('all')}>All meals</button>
              {MEAL_TYPES.map((t) => (
            <button key={t} type="button" className={`pp-chip capitalize ${mealFilter === t ? 'pp-chip-on' : ''}`} onClick={() => setMealFilter(t)}>{t}</button>
          ))}
        </div>
        <div className="flex gap-2 ml-auto">
          <button type="button" className="pp-btn-ghost !min-h-[44px]" onClick={exportCsv} disabled={!rows || rows.length === 0}><Download size={16} /> Export CSV</button>
          <button type="button" className="pp-btn" onClick={() => setShowForm(!showForm)}><Plus size={17} /> {showForm ? 'Hide form' : 'Add measurement'}</button>
        </div>
      </div>

      {showForm && (
        <div className="pp-card p-5">
          <h3 className="font-bold mb-3 flex items-center gap-2"><Scale size={17} className="text-leaf-600" /> Record a measurement</h3>
          <div className="grid gap-3 sm:grid-cols-4">
            <label>
              <span className="pp-label">Meal type</span>
              <select className="pp-input" value={form.meal_type} onChange={(e) => setForm({ ...form, meal_type: e.target.value as (typeof MEAL_TYPES)[number] })}>
                {MEAL_TYPES.map((t) => <option key={t} value={t} className="capitalize">{t}</option>)}
              </select>
            </label>
            <label>
              <span className="pp-label">Date</span>
              <input className="pp-input" type="date" value={form.meal_date} onChange={(e) => setForm({ ...form, meal_date: e.target.value })} />
            </label>
            <label className="sm:col-span-2">
              <span className="pp-label">Period</span>
              <div className="flex gap-2">
                <button type="button" className={`pp-chip flex-1 justify-center ${form.period === 'baseline' ? 'pp-chip-on' : ''}`} onClick={() => setForm({ ...form, period: 'baseline' })}>Baseline</button>
                <button type="button" className={`pp-chip flex-1 justify-center ${form.period === 'post' ? 'pp-chip-on' : ''}`} onClick={() => setForm({ ...form, period: 'post' })}>Post-improvement</button>
              </div>
            </label>
            <Num label="Poshan Score" value={form.poshan_score} on={(v) => setForm({ ...form, poshan_score: v })} />
            <Num label="Protein g/plate" value={form.protein_g} on={(v) => setForm({ ...form, protein_g: v })} />
            <Num label="Iron mg/plate" value={form.iron_mg} on={(v) => setForm({ ...form, iron_mg: v })} />
            <Num label="Fibre g/plate" value={form.fibre_g} on={(v) => setForm({ ...form, fibre_g: v })} />
            <Num label="Cost Rs/plate" value={form.cost_per_plate} on={(v) => setForm({ ...form, cost_per_plate: v })} />
            <Num label="Servings sold" value={form.servings_sold} step={1} on={(v) => setForm({ ...form, servings_sold: v })} />
            <Num label="Leftovers weighed (kg)" value={form.leftover_kg} on={(v) => setForm({ ...form, leftover_kg: v })} />
            <Num label="Acceptance %" value={form.acceptance_pct} on={(v) => setForm({ ...form, acceptance_pct: v })} />
            <Num label="Choose again %" value={form.choose_again_pct} on={(v) => setForm({ ...form, choose_again_pct: v })} />
            <Num label="Dissatisfaction %" value={form.dissatisfied_pct} on={(v) => setForm({ ...form, dissatisfied_pct: v })} />
            <label className="sm:col-span-4">
              <span className="pp-label">Notes (optional)</span>
              <input className="pp-input" value={form.notes} maxLength={500} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="e.g. ragi dosa swap week 2, weighed after lunch service" />
            </label>
          </div>
          <p className="pp-fine mt-3">Food waste per serving is calculated as total weighed leftovers ÷ number of servings.</p>
          <button type="button" className="pp-btn mt-3" onClick={submit}>Save measurement</button>
        </div>
      )}

      {rows === null ? null : filtered.length === 0 ? (
        <EmptyState
          icon={<FlaskConical size={36} />}
          title="No measurements recorded"
          body="Add baseline measurements when the pilot begins. The proposed pilot has not been conducted, so this dashboard starts empty by design."
        />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <MetricCard label="Baseline records" value={before.count} sub={`${mealFilter === 'all' ? 'all meals' : mealFilter}`} />
            <MetricCard label="Post-improvement records" value={after.count} />
            <MetricCard label="Servings recorded" value={before.servings + after.servings} sub="across both periods" />
            <MetricCard
              label="Waste per serving"
              value={after.waste !== null ? `${after.waste.toFixed(0)} g` : '—'}
              sub={before.waste !== null ? `baseline ${before.waste.toFixed(0)} g` : 'no baseline yet'}
            />
          </div>

          <div className="pp-card p-5">
            <h3 className="font-bold mb-4">Baseline vs post-improvement (averages)</h3>
            {chartData.length === 0 ? (
              <p className="pp-fine">Enter at least one measurement to see the comparison.</p>
            ) : (
              <BeforeAfterChart
                data={chartData.map((d) => ({
                  label: d.label,
                  before: d.before ?? 0,
                  after: d.after ?? 0,
                  unit: d.unit,
                }))}
              />
            )}
          </div>

          <div className="pp-card p-5 overflow-x-auto">
            <h3 className="font-bold mb-3">All measurements</h3>
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-left text-xs text-ink-soft border-b border-line">
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Meal</th>
                  <th className="py-2 pr-3">Period</th>
                  <th className="py-2 pr-3">Poshan</th>
                  <th className="py-2 pr-3">Waste/serving</th>
                  <th className="py-2 pr-3">Servings</th>
                  <th className="py-2 pr-3">Notes</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.id} className="border-b border-line/60">
                    <td className="py-1.5 pr-3 whitespace-nowrap">{r.meal_date}</td>
                    <td className="py-1.5 pr-3 capitalize">{r.meal_type}</td>
                    <td className="py-1.5 pr-3">
                      <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${r.period === 'baseline' ? 'bg-sand text-ink-soft' : 'bg-leaf-100 text-leaf-600'}`}>
                        {r.period === 'baseline' ? 'Baseline' : 'Post'}
                      </span>
                    </td>
                    <td className="py-1.5 pr-3 tabular-nums">{r.poshan_score?.toFixed(1) ?? '—'}</td>
                    <td className="py-1.5 pr-3 tabular-nums">
                      {r.leftover_kg !== null && r.servings_sold ? `${(((r.leftover_kg * 1000) / r.servings_sold)).toFixed(0)} g` : '—'}
                    </td>
                    <td className="py-1.5 pr-3 tabular-nums">{r.servings_sold ?? '—'}</td>
                    <td className="py-1.5 pr-3 pp-fine max-w-[240px] truncate" title={r.notes}>{r.notes || '—'}</td>
                    <td className="py-1.5">
                      <button type="button" className="pp-btn-danger !min-h-[34px] px-2.5" onClick={() => remove(r.id)} aria-label="Delete measurement">
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
        </>
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}

function Num({ label, value, on, step = 0.1 }: { label: string; value: string; on: (v: string) => void; step?: number }) {
  return (
    <label>
      <span className="pp-label">{label}</span>
      <input className="pp-input" type="number" inputMode="decimal" min={0} step={step} value={value} onChange={(e) => on(e.target.value)} placeholder="—" />
    </label>
  );
}
