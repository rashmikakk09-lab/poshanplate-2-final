import { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, UtensilsCrossed, ShieldCheck } from 'lucide-react';
import { supabase, deviceHash, formatSupabaseError, type PublishedMeal } from '@/lib/supabase';
import { StarRating, Spinner, EmptyState, Toast, useToast } from '@/components/ui';

interface Props {
  mealCode: string;
}

/** Public, anonymous student feedback portal. Read-only access to the
    published meal; inserts validated server-side by RLS. */
export function StudentFeedback({ mealCode }: Props) {
  const [meal, setMeal] = useState<PublishedMeal | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ratings, setRatings] = useState({ taste: 0, food_quality: 0, quantity: 0, variety: 0 });
  const [again, setAgain] = useState<boolean | null>(null);
  const [suggestion, setSuggestion] = useState('');
  const [safety, setSafety] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [dupError, setDupError] = useState(false);
  const { toast, show } = useToast();

  useEffect(() => {
    let alive = true;
    (async () => {
      const { data, error } = await supabase
        .from('published_meals')
        .select('*')
        .eq('meal_code', mealCode)
        .maybeSingle();
      if (!alive) return;
      if (error) {
        setLoadError(formatSupabaseError(error, 'Could not load this meal menu.'));
        setState('error');
        return;
      }
      if (!data) {
        setLoadError(null);
        setState('error');
        return;
      }
      setMeal(data);
      setState('ready');
    })();
    return () => {
      alive = false;
    };
  }, [mealCode]);

  const allRated = Object.values(ratings).every((v) => v >= 1 && v <= 5);
  const canSubmit = allRated && again !== null && !submitting && !submitted;

  const submit = async () => {
    if (!meal || !canSubmit) return;
    setSubmitting(true);
    setDupError(false);
    const { error } = await supabase.from('student_feedback').insert({
      meal_id: meal.id,
      taste: ratings.taste,
      food_quality: ratings.food_quality,
      quantity: ratings.quantity,
      variety: ratings.variety,
      would_choose_again: again,
      suggestion: suggestion.trim().slice(0, 1000),
      safety_concern: safety,
      is_demo: meal.is_demo,
      device_hash: deviceHash(meal.meal_code),
    });
    setSubmitting(false);
    if (error) {
      if (error.code === '23505' || error.message.includes('duplicate')) {
        setDupError(true);
      } else if (error.code === '42501' || error.message.includes('row-level security')) {
        show('Feedback is closed for this meal.', 'error');
      } else {
        show(formatSupabaseError(error, 'Could not submit feedback. Please try again.'), 'error');
      }
      return;
    }
    setSubmitted(true);
  };

  if (state === 'loading') return <div className="py-10"><Spinner label="Loading menu…" /></div>;

  if (state === 'error' || !meal) {
    return (
      <div className="max-w-md mx-auto py-10">
        <EmptyState
          icon={<AlertTriangle size={36} />}
          title={loadError ? 'Could not load menu' : 'Menu not found'}
          body={loadError ?? 'This feedback link does not match a published meal. Ask the canteen administrator for the current QR code.'}
        />
      </div>
    );
  }

  if (!meal.is_open) {
    return (
      <div className="max-w-md mx-auto py-10">
        <EmptyState
          icon={<ShieldCheck size={36} />}
          title="Feedback closed"
          body="Thank you. Feedback collection for this meal has been closed by the administrator."
        />
      </div>
    );
  }

  if (submitted) {
    return (
      <div className="max-w-md mx-auto">
        <div className="pp-card p-8 text-center mt-6">
          <CheckCircle2 size={56} className="text-leaf-500 mx-auto" />
          <h2 className="text-xl font-extrabold mt-3">Thank you!</h2>
          <p className="text-sm text-ink-soft mt-1">
            Your feedback was recorded anonymously. It helps the canteen team improve the next meal.
          </p>
          <p className="pp-fine mt-4">
            PoshanVoice never collects your name, phone number or any health information.
          </p>
        </div>
      </div>
    );
  }

  const dateStr = new Date(meal.meal_date + 'T00:00:00').toLocaleDateString('en-IN', {
    weekday: 'short', day: 'numeric', month: 'short',
  });

  return (
    <div className="max-w-md mx-auto pb-28">
      <div className="pp-hero-forest rounded-3xl p-5 text-white mt-4">
        <span className="text-[11px] uppercase tracking-[0.07em] font-bold text-turm-200/95">PoshanVoice</span>
        <h1 className="font-display text-2xl font-extrabold leading-tight mt-0.5">Your Plate. Your Voice.</h1>
        <p className="text-[13px] opacity-90 mt-1">
          {meal.meal_type.charAt(0).toUpperCase() + meal.meal_type.slice(1)} · {dateStr}
        </p>
      </div>

      <div className="pp-card p-4 mt-4">
        <span className="pp-eyebrow flex items-center gap-1.5"><UtensilsCrossed size={13} /> Published menu</span>
        <p className="font-bold mt-1">{meal.title}</p>
        <ul className="mt-2 flex flex-col gap-1">
          {meal.items.map((it, i) => (
            <li key={i} className="flex justify-between text-sm border-b border-line/60 pb-1 last:border-0">
              <span>{it.name}</span>
              {it.price != null && <span className="font-semibold text-ink-soft">₹{it.price}</span>}
            </li>
          ))}
        </ul>
        {meal.poshan_score != null && (
          <p className="pp-fine mt-2">Poshan Score (modelled): {meal.poshan_score.toFixed(1)} / 100</p>
        )}
      </div>

      <div className="pp-card p-4 mt-4 flex flex-col gap-5">
        <RatingBlock label="Taste" value={ratings.taste} onChange={(v) => setRatings({ ...ratings, taste: v })} />
        <RatingBlock label="Food quality" value={ratings.food_quality} onChange={(v) => setRatings({ ...ratings, food_quality: v })} />
        <RatingBlock label="Quantity" value={ratings.quantity} onChange={(v) => setRatings({ ...ratings, quantity: v })} />
        <RatingBlock label="Menu variety" value={ratings.variety} onChange={(v) => setRatings({ ...ratings, variety: v })} />

        <div>
          <span className="pp-label">Would you choose this meal again?</span>
          <div className="flex gap-2">
            <button type="button" className={`pp-chip flex-1 justify-center ${again === true ? 'pp-chip-on' : ''}`} aria-pressed={again === true} onClick={() => setAgain(true)}>Yes</button>
            <button type="button" className={`pp-chip flex-1 justify-center ${again === false ? 'pp-chip-on' : ''}`} aria-pressed={again === false} onClick={() => setAgain(false)}>No</button>
          </div>
        </div>

        <label>
          <span className="pp-label">Suggestion (optional)</span>
          <textarea className="pp-input" rows={3} maxLength={1000} value={suggestion} placeholder="What would make this meal better?" onChange={(e) => setSuggestion(e.target.value)} />
        </label>

        <label className="flex items-start gap-2.5 rounded-xl border-[1.5px] border-clay-200 bg-clay-50 p-3 text-sm">
          <input type="checkbox" checked={safety} onChange={(e) => setSafety(e.target.checked)} className="mt-0.5" />
          <span>
            <b className="text-clay-500">Report a serious food safety concern.</b>
            <span className="block pp-fine mt-0.5">This flags the meal for immediate human review by the canteen team.</span>
          </span>
        </label>

        {dupError && (
          <p className="text-xs font-semibold text-turm-700 bg-turm-50 border border-turm-200 rounded-xl px-3 py-2">
            This device has already submitted feedback for this meal. One response per device, per meal.
          </p>
        )}

        <button type="button" className="pp-btn w-full" disabled={!canSubmit} onClick={submit}>
          {submitting ? 'Submitting…' : 'Submit feedback'}
        </button>
        {!allRated || again === null ? (
          <p className="pp-fine text-center">Rate all four categories and answer the choose-again question to submit.</p>
        ) : (
          <p className="pp-fine text-center">
            Voluntary and anonymous. Duplicate prevention is per device and best-effort: clearing your browser storage or using another device allows another response. No name, ID or health data is collected.
          </p>
        )}
      </div>

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}

function RatingBlock({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div>
      <span className="pp-label">{label}</span>
      <StarRating label={label} value={value} onChange={onChange} />
    </div>
  );
}


/** Permanent canteen link. Latest published menu per type wins, even if closed. */
export function MealSelector() {
  const types = ['breakfast', 'lunch', 'dinner'] as const;
  const [menus, setMenus] = useState<PublishedMeal[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<PublishedMeal['meal_type'] | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let alive = true;
    setStatus('loading');
    setLoadError(null);
    Promise.all((['breakfast', 'lunch', 'dinner'] as const).map(async (type) => {
      const { data, error } = await supabase.from('published_meals').select('*')
        .eq('meal_type', type).order('created_at', { ascending: false })
        .order('id', { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return data as PublishedMeal | null;
    })).then((rows) => {
      if (!alive) return;
      setMenus(rows.filter((row): row is PublishedMeal => row !== null));
      setStatus('ready');
    }).catch((err: unknown) => {
      if (!alive) return;
      const e = err as { code?: string; message?: string; status?: number } | null;
      setLoadError(formatSupabaseError(e, 'Could not load menus. Please refresh and try again.'));
      setStatus('error');
    });
    return () => { alive = false; };
  }, [revision]);
  const active = menus.find(m => m.meal_type === selected);
  return <div className="max-w-md mx-auto mt-4">
    <div className="pp-card p-4">
      <h1 className="text-xl font-extrabold">PoshanVoice — Student feedback</h1>
      <p className="text-sm text-ink-soft mt-1">Choose the meal you had.</p>
      <div className="flex flex-wrap gap-2 mt-3">
        {types.map(type => <button key={type} type="button" aria-pressed={selected === type}
          className={`pp-chip flex-1 justify-center capitalize ${selected === type ? 'pp-chip-on' : ''}`}
          onClick={() => setSelected(type)}>{type}</button>)}
      </div>
      <button type="button" className="pp-btn-ghost mt-3" onClick={() => setRevision(v => v + 1)}>Refresh menus</button>
    </div>
    {status === 'loading' ? <Spinner label="Loading menus…" /> : status === 'error' ?
      <p className="pp-card p-4 mt-3 text-sm text-clay-500">{loadError ?? 'Could not load menus. Please refresh and try again.'}</p> : !selected ? null :
      !active || !active.is_open ? <p className="pp-card p-4 mt-3">Feedback is currently unavailable for {selected}.</p> :
      <><p className="pp-fine mt-3">{active.is_demo ? 'Demonstration menu' : 'Published menu'}</p><StudentFeedback key={active.meal_code} mealCode={active.meal_code} /></>}
  </div>;
}
