import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Bell, BellRing, Copy, Download, Plus, QrCode, Megaphone, Lock, Trash2, CheckCircle2, AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import { supabase, isLiveMode, formatSupabaseError, type PublishedMeal, type FeedbackRow, type AlertRow, type SafetyFlagRow, type Thresholds, type MenuItem } from '@/lib/supabase';
import { computeStats, alertCondition, CATEGORY_LABELS, ACTION_RULES } from '@/lib/feedback';
import { MetricCard, Modal, Toast, useToast, Spinner, EmptyState, Banner } from '@/components/ui';
import { BarChart } from '@/components/charts';
import { fmt1, REPORT_RECIPES } from '@/lib/scoring';

const DEMO_CODE = 'demo-lunch-001';
const MEAL_TYPES = ['breakfast', 'lunch', 'dinner'] as const;

interface Props {
  userId: string;
  goPilot: () => void;
}

/** Administrator portal: publish meals, QR codes, live feedback dashboard,
    alerts and corrective actions. */
export function AdminPortal({ userId, goPilot }: Props) {
  const [meals, setMeals] = useState<PublishedMeal[] | null>(null);
  const [selected, setSelected] = useState<PublishedMeal | null>(null);
  const [qrFor, setQrFor] = useState<PublishedMeal | null>(null);
  const [permanentQr, setPermanentQr] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<PublishedMeal | null>(null);
  const [thresholds, setThresholds] = useState<Thresholds | null>(null);
  const { toast, show } = useToast();

  const loadMeals = async () => {
    const { data, error } = await supabase
      .from('published_meals')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) {
      show(formatSupabaseError(error, 'Could not load published meals.'), 'error');
      setMeals([]);
      return;
    }
    setMeals(data ?? []);
  };

  useEffect(() => {
    loadMeals();
    supabase
      .from('app_settings')
      .select('value')
      .eq('key', 'alert_thresholds')
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) {
          show(formatSupabaseError(error, 'Could not load alert thresholds; using defaults.'), 'error');
          setThresholds({ min_responses: 20, dissatisfied_pct: 30 });
          return;
        }
        if (data?.value) setThresholds({ min_responses: data.value.min_responses, dissatisfied_pct: data.value.dissatisfied_pct });
        else setThresholds({ min_responses: 20, dissatisfied_pct: 30 });
      });
    const mealsChannel = supabase
      .channel('poshanvoice-meals')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'published_meals' }, () => {
        loadMeals();
      })
      .subscribe();
    return () => {
      supabase.removeChannel(mealsChannel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const publish = async (p: {
    meal_type: (typeof MEAL_TYPES)[number];
    title: string;
    items: MenuItem[];
    poshan_score: number | null;
    is_demo: boolean;
  }) => {
    const mealCode = `meal-${p.meal_type}-${Date.now().toString(36)}`;
    const { data, error } = await supabase
      .from('published_meals')
      .insert({
        meal_code: mealCode,
        meal_type: p.meal_type,
        meal_date: new Date().toISOString().slice(0, 10),
        title: p.title,
        items: p.items,
        poshan_score: p.poshan_score,
        is_demo: p.is_demo,
        created_by: userId,
      })
      .select()
      .maybeSingle();
    if (error || !data) {
      show(formatSupabaseError(error, 'Could not publish the menu.'), 'error');
      return;
    }
    show('Menu published. Feedback link is live.');
    setPublishing(false);
    loadMeals();
    setQrFor(data);
  };

  const closeFeedback = async (meal: PublishedMeal) => {
    const { error } = await supabase.from('published_meals').update({ is_open: false }).eq('id', meal.id);
    if (error) {
      show(formatSupabaseError(error, 'Could not close feedback.'), 'error');
      return;
    }
    show('Feedback collection closed for this meal.');
    loadMeals();
    if (selected?.id === meal.id) setSelected({ ...meal, is_open: false });
  };

  const reopenFeedback = async (meal: PublishedMeal) => {
    const { error } = await supabase.from('published_meals').update({ is_open: true }).eq('id', meal.id);
    if (error) {
      show(formatSupabaseError(error, 'Could not reopen feedback.'), 'error');
      return;
    }
    show('Feedback collection reopened.');
    loadMeals();
    if (selected?.id === meal.id) setSelected({ ...meal, is_open: true });
  };

  const deleteMeal = async (meal: PublishedMeal) => {
    const { error } = await supabase.from('published_meals').delete().eq('id', meal.id);
    if (error) {
      show(formatSupabaseError(error, 'Could not delete this published meal.'), 'error');
      return;
    }
    show('Published meal removed.');
    setConfirmDelete(null);
    if (selected?.id === meal.id) setSelected(null);
    loadMeals();
  };

  const permanentUrl = `${window.location.origin}${window.location.pathname}#/feedback`;
  const feedbackUrl = (meal: PublishedMeal) => `${window.location.origin}${window.location.pathname}#/feedback/${meal.meal_code}`;

  const downloadQr = async (meal?: PublishedMeal) => {
    const url = meal ? feedbackUrl(meal) : permanentUrl;
    const canvas = document.createElement('canvas');
    await QRCode.toCanvas(canvas, url, { width: 640, margin: 2, color: { dark: '#1f2a22', light: '#ffffff' } });
    const link = document.createElement('a');
    link.href = canvas.toDataURL('image/png');
    link.download = `poshanvoice-${meal?.meal_code ?? "permanent"}.png`;
    link.click();
  };

  const copyLink = async (meal?: PublishedMeal) => {
    try {
      await navigator.clipboard.writeText(meal ? feedbackUrl(meal) : permanentUrl);
      show('Feedback link copied.');
    } catch {
      show('Could not copy — select the link text instead.', 'error');
    }
  };

  const saveThresholds = async (t: Thresholds) => {
    const { error } = await supabase
      .from('app_settings')
      .update({ value: t, updated_at: new Date().toISOString() })
      .eq('key', 'alert_thresholds');
    if (error) {
      show(formatSupabaseError(error, 'Could not save alert thresholds.'), 'error');
      return;
    }
    setThresholds(t);
    show('Alert thresholds saved.');
  };

  const resetDemo = async () => {
    if (isLiveMode) {
      show('Reset demo responses is disabled in Live Database mode to protect feedback records.', 'info');
      return;
    }
    const { data: demoMeal, error: fetchErr } = await supabase
      .from('published_meals')
      .select('*')
      .eq('meal_code', DEMO_CODE)
      .maybeSingle();
    if (fetchErr) {
      show(formatSupabaseError(fetchErr, 'Could not load demo meal.'), 'error');
      return;
    }
    if (!demoMeal) {
      show('No demo meal to reset. Publish the demo meal first.', 'info');
      return;
    }
    const [fbDel, alDel, flDel] = await Promise.all([
      supabase.from('student_feedback').delete().eq('meal_id', demoMeal.id),
      supabase.from('admin_alerts').delete().eq('meal_id', demoMeal.id),
      supabase.from('safety_flags').delete().eq('meal_id', demoMeal.id),
    ]);
    const err = fbDel.error ?? alDel.error ?? flDel.error;
    if (err) {
      show(formatSupabaseError(err, 'Could not reset demo responses.'), 'error');
      return;
    }
    show('Local demo responses, alerts and safety flags cleared.');
  };

  return (
    <div className="flex flex-col gap-6">
      <section className="pp-hero-forest rounded-3xl p-6 text-white">
        <span className="text-[11px] uppercase tracking-[0.07em] font-bold text-turm-200/95">PoshanVoice</span>
        <h1 className="font-display text-2xl font-extrabold tracking-tight mt-0.5">Real-time feedback &amp; intelligent alerts</h1>
        <p className="text-[13px] opacity-90 mt-1 max-w-2xl">
          Publish a menu, print the QR code, and watch student responses arrive here live from their phones.
        </p>
      </section>

      <div className="flex flex-wrap gap-2">
        <button type="button" className="pp-btn" onClick={() => setPublishing(true)}><Plus size={18} /> Publish a menu</button>
        <button type="button" className="pp-btn-ghost" onClick={() => setPermanentQr(true)}><QrCode size={16} /> Permanent QR code</button>
        <button type="button" className="pp-btn-ghost" onClick={() => copyLink()}><Copy size={16} /> Copy permanent link</button>
        <button
          type="button"
          className="pp-btn-ghost"
          onClick={resetDemo}
          disabled={isLiveMode}
          title={isLiveMode ? 'Resetting demo feedback is disabled in Live Database mode' : 'Clear local demo responses'}
        >
          <RotateCcw size={16} /> Reset demo responses
        </button>
      </div>

      {meals === null ? (
        <Spinner label="Loading published meals…" />
      ) : meals.length === 0 ? (
        <EmptyState
          icon={<Megaphone size={36} />}
          title="No published meals yet"
          body="Publish a breakfast, lunch or dinner menu to generate a scannable QR code and start collecting feedback."
        />
      ) : (
        <section>
          <h2 className="text-xl font-extrabold tracking-tight mb-3">Published meals</h2>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 items-start">
            {meals.map((m) => (
              <MealCard
                key={m.id}
                meal={m}
                onQr={() => setQrFor(m)}
                onCopy={() => copyLink(m)}
                onView={() => setSelected(m)}
                onClose={() => (m.is_open ? closeFeedback(m) : reopenFeedback(m))}
                onDelete={() => setConfirmDelete(m)}
              />
            ))}
          </div>
        </section>
      )}

      {selected && thresholds && (
        <LiveDashboard
          meal={selected}
          thresholds={thresholds}
          onSaveThresholds={saveThresholds}
          goPilot={goPilot}
        />
      )}

      {publishing && (
        <PublishModal
          onClose={() => setPublishing(false)}
          onPublish={publish}
        />
      )}

      {permanentQr && (
        <Modal title="Permanent canteen QR code" onClose={() => setPermanentQr(false)}>
          <QrPanel url={permanentUrl} onDownload={() => downloadQr()} onCopy={() => copyLink()} />
        </Modal>
      )}

      {qrFor && (
        <Modal title="QR code — student feedback" onClose={() => setQrFor(null)}>
          <QrPanel meal={qrFor} url={feedbackUrl(qrFor)} onDownload={() => downloadQr(qrFor)} onCopy={() => copyLink(qrFor)} />
        </Modal>
      )}

      {confirmDelete && (
        <Modal title="Delete published meal?" onClose={() => setConfirmDelete(null)}>
          <p className="text-sm">
            Delete <b>{confirmDelete.title}</b> ({confirmDelete.meal_type})? This also removes all linked feedback, alerts and safety flags from the database.
          </p>
          <div className="flex gap-2 mt-4">
            <button type="button" className="pp-btn-danger" onClick={() => deleteMeal(confirmDelete)}>
              <Trash2 size={15} /> Confirm delete
            </button>
            <button type="button" className="pp-btn-ghost" onClick={() => setConfirmDelete(null)}>Cancel</button>
          </div>
        </Modal>
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}

function MealCard({
  meal, onQr, onCopy, onView, onClose, onDelete,
}: {
  meal: PublishedMeal;
  onQr: () => void;
  onCopy: () => void;
  onView: () => void;
  onClose: () => void;
  onDelete: () => void;
}) {
  const dateStr = new Date(meal.meal_date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return (
    <article className={`pp-card p-4 ${meal.is_open ? 'border-l-4 border-l-leaf-500' : 'opacity-75'}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="pp-eyebrow">{meal.meal_type} · {dateStr}</span>
          <h3 className="font-bold leading-snug">{meal.title}</h3>
          <p className="pp-fine mt-0.5">
            {meal.items.length} item{meal.items.length === 1 ? '' : 's'} · {meal.is_open ? <span className="text-leaf-600 font-bold">Feedback open</span> : <span className="text-clay-500 font-bold">Feedback closed</span>}
            {meal.is_demo && ' · Demo mode'}
          </p>
        </div>
        <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full shrink-0 ${meal.is_open ? 'bg-leaf-100 text-leaf-600' : 'bg-clay-100 text-clay-500'}`}>
          {meal.is_open ? 'OPEN' : 'CLOSED'}
        </span>
      </div>
      <div className="flex flex-wrap gap-2 mt-3">
        <button type="button" className="pp-btn !min-h-[40px] text-xs px-3" onClick={onQr}><QrCode size={15} /> QR code</button>
        <button type="button" className="pp-btn-ghost !min-h-[40px] text-xs px-3" onClick={onCopy}><Copy size={14} /> Copy link</button>
        <button type="button" className="pp-btn-ghost !min-h-[40px] text-xs px-3" onClick={onView}>Live view</button>
        <button type="button" className="pp-btn-ghost !min-h-[40px] text-xs px-3" onClick={onClose}>{meal.is_open ? 'Close feedback' : 'Reopen'}</button>
        <button type="button" className="pp-btn-danger !min-h-[40px] px-3" onClick={onDelete} aria-label="Delete published meal"><Trash2 size={15} /></button>
      </div>
    </article>
  );
}

function QrPanel({ meal, url, onDownload, onCopy }: { meal?: PublishedMeal; url: string; onDownload: () => void; onCopy: () => void }) {
  const canvasRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (canvasRef.current) {
      canvasRef.current.innerHTML = '';
      QRCode.toCanvas(canvasRef.current, url, { width: 240, margin: 2, color: { dark: '#1f2a22', light: '#ffffff' } });
    }
  }, [url]);
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <div ref={canvasRef} className="rounded-xl border border-line p-2 bg-white" aria-label={`QR code linking to ${url}`} />
      <p className="pp-fine">
        {meal ? `Scan to open feedback for this ${meal.meal_type}.` : "Scan to choose breakfast, lunch or dinner. Keep this QR when menus change."} The QR encodes the public feedback link below.
      </p>
      <code className="text-xs bg-sand rounded-lg px-3 py-2 break-all">{url}</code>
      <div className="flex gap-2">
        <button type="button" className="pp-btn" onClick={onDownload}><Download size={16} /> Download PNG</button>
        <button type="button" className="pp-btn-ghost" onClick={onCopy}><Copy size={15} /> Copy link</button>
      </div>
    </div>
  );
}

function PublishModal({ onClose, onPublish }: { onClose: () => void; onPublish: (p: { meal_type: (typeof MEAL_TYPES)[number]; title: string; items: MenuItem[]; poshan_score: number | null; is_demo: boolean }) => void }) {
  const [mealType, setMealType] = useState<(typeof MEAL_TYPES)[number]>('lunch');
  const [title, setTitle] = useState('');
  const [items, setItems] = useState<MenuItem[]>([{ name: '', price: null }]);
  const [score, setScore] = useState<string>('');
  const [isDemo, setIsDemo] = useState(false);
  const valid = items.filter((i) => i.name.trim().length > 0);

  return (
    <Modal title="Publish a menu" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <div>
          <span className="pp-label">Meal type</span>
          <div className="flex gap-2">
            {MEAL_TYPES.map((t) => (
              <button key={t} type="button" className={`pp-chip flex-1 justify-center capitalize ${mealType === t ? 'pp-chip-on' : ''}`} aria-pressed={mealType === t} onClick={() => setMealType(t)}>
                {t}
              </button>
            ))}
          </div>
        </div>
        <label>
          <span className="pp-label">Menu title</span>
          <input className="pp-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Monday lunch — South Indian thali" maxLength={80} />
        </label>

        <div>
          <span className="pp-label">Dishes (name and optional price)</span>
          <div className="flex flex-col gap-2">
            {items.map((it, i) => (
              <div key={i} className="flex gap-2">
                <input
                  className="pp-input"
                  value={it.name}
                  placeholder="Dish name"
                  aria-label={`Dish ${i + 1} name`}
                  onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                />
                <input
                  className="pp-input !w-24"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  placeholder="₹"
                  aria-label={`Dish ${i + 1} price`}
                  value={it.price ?? ''}
                  onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, price: e.target.value === '' ? null : Math.max(0, +e.target.value) } : x)))}
                />
                {items.length > 1 && (
                  <button type="button" className="pp-btn-danger !min-h-[44px] px-3" onClick={() => setItems(items.filter((_, j) => j !== i))} aria-label="Remove dish">
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <button type="button" className="pp-btn-ghost mt-2 !min-h-[38px] text-xs" onClick={() => setItems([...items, { name: '', price: null }])}>
            <Plus size={14} /> Add dish
          </button>
        </div>

        <label>
          <span className="pp-label">Poshan Score of this menu, 0–100 (optional, from the Score Engine)</span>
          <input className="pp-input" type="number" inputMode="decimal" min={0} max={100} step={0.1} value={score} onChange={(e) => setScore(e.target.value)} placeholder="e.g. 38.4" />
        </label>

        <label className="flex items-start gap-2.5 rounded-xl border-[1.5px] border-turm-200 bg-turm-50 p-3 text-sm">
          <input type="checkbox" checked={isDemo} onChange={(e) => setIsDemo(e.target.checked)} className="mt-0.5" />
          <span>
            <b>Demo mode meal.</b>
            <span className="block pp-fine mt-0.5">Label this as demonstration data so simulated responses stay separate from real pilot measurements.</span>
          </span>
        </label>

        <button
          type="button"
          className="pp-btn"
          disabled={!title.trim() || valid.length === 0}
          onClick={() =>
            onPublish({
              meal_type: mealType,
              title: title.trim(),
              items: valid.map((i) => ({ name: i.name.trim().slice(0, 80), price: i.price })),
              poshan_score: score === '' ? null : Math.max(0, Math.min(100, parseFloat(score) || 0)),
              is_demo: isDemo,
            })
          }
        >
          <Megaphone size={17} /> Publish &amp; generate meal ID
        </button>
      </div>
    </Modal>
  );
}

/** Live dashboard for one meal: real-time feedback, alert engine,
    matrix and corrective actions. */
function LiveDashboard({
  meal, thresholds, onSaveThresholds, goPilot,
}: {
  meal: PublishedMeal;
  thresholds: Thresholds;
  onSaveThresholds: (t: Thresholds) => void;
  goPilot: () => void;
}) {
  const [rows, setRows] = useState<FeedbackRow[] | null>(null);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [flags, setFlags] = useState<SafetyFlagRow[]>([]);
  const [editThresholds, setEditThresholds] = useState(false);
  const [draftT, setDraftT] = useState<Thresholds>(thresholds);
  const { toast, show } = useToast();

  useEffect(() => setDraftT(thresholds), [thresholds]);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [fb, al, fl] = await Promise.all([
        supabase.from('student_feedback').select('*').eq('meal_id', meal.id).order('created_at', { ascending: false }).limit(500),
        supabase.from('admin_alerts').select('*').eq('meal_id', meal.id).order('created_at', { ascending: false }),
        supabase.from('safety_flags').select('*').eq('meal_id', meal.id).order('created_at', { ascending: false }),
      ]);
      if (!alive) return;
      if (fb.error) show(formatSupabaseError(fb.error, 'Could not load student feedback.'), 'error');
      else setRows(fb.data ?? []);
      if (al.error) show(formatSupabaseError(al.error, 'Could not load alerts.'), 'error');
      else setAlerts(al.data ?? []);
      if (fl.error) show(formatSupabaseError(fl.error, 'Could not load safety flags.'), 'error');
      else setFlags(fl.data ?? []);
    };
    load();
    // real-time: INSERT, UPDATE and DELETE sync live across devices/tabs
    const channel = supabase
      .channel(`poshanvoice-${meal.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'student_feedback', filter: `meal_id=eq.${meal.id}` }, load)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'student_feedback', filter: `meal_id=eq.${meal.id}` }, load)
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'student_feedback' }, load)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'admin_alerts', filter: `meal_id=eq.${meal.id}` }, load)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'admin_alerts', filter: `meal_id=eq.${meal.id}` }, load)
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'admin_alerts' }, load)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'safety_flags', filter: `meal_id=eq.${meal.id}` }, load)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'safety_flags', filter: `meal_id=eq.${meal.id}` }, load)
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'safety_flags' }, load)
      .subscribe();
    return () => {
      alive = false;
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meal.id]);

  const stats = useMemo(() => computeStats(rows ?? []), [rows]);
  const openAlert = alerts.find((a) => !a.resolved);
  const firing = alertCondition(stats, thresholds);

  const resolveAlert = async (alert: AlertRow) => {
    const { error } = await supabase.from('admin_alerts').update({ resolved: true }).eq('id', alert.id);
    if (error) {
      show(formatSupabaseError(error, 'Could not resolve the alert.'), 'error');
      return;
    }
    show('Alert marked resolved. New alerts can now fire if thresholds are crossed again.');
    const { data, error: reloadErr } = await supabase
      .from('admin_alerts')
      .select('*')
      .eq('meal_id', meal.id)
      .order('created_at', { ascending: false });
    if (reloadErr) {
      show(formatSupabaseError(reloadErr, 'Alert updated, but could not refresh the alert list.'), 'error');
      return;
    }
    if (!data) return;
    setAlerts(data);
  };

  if (rows === null) return <Spinner label="Loading live feedback…" />;

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h2 className="text-xl font-extrabold tracking-tight">
          Live dashboard <span className="text-ink-soft font-semibold text-sm">· {meal.title}</span>
        </h2>
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-leaf-600 bg-leaf-100 rounded-full px-3 py-1">
          <RefreshCw size={13} /> Live — updates automatically
        </span>
      </div>

      {/* Alert banner */}
      {flags.filter((f) => !f.reviewed).length > 0 && (
        <Banner tone="warn">
          <b className="flex items-center gap-1.5"><AlertTriangle size={15} className="text-clay-500" /> Serious food safety concern flagged for human review.</b>
          The system does not verify food safety; it routes the complaint to the canteen team immediately. {flags.filter((f) => !f.reviewed).length} unreviewed.
        </Banner>
      )}
      {openAlert && (
        <div className="rounded-2xl border-[1.5px] border-clay-300 bg-clay-50 p-4 flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-2.5">
            <BellRing size={20} className="text-clay-500 mt-0.5 shrink-0" />
            <div>
              <b className="text-clay-500">Alert active: dissatisfaction {stats.dissatisfiedPct.toFixed(0)}% across {stats.total} responses.</b>
              <p className="pp-fine mt-0.5">Fired at {fmt1(openAlert.dissatisfied_pct)}% with thresholds ≥ {openAlert.threshold_snapshot.min_responses} responses and ≥ {openAlert.threshold_snapshot.dissatisfied_pct}%.</p>
            </div>
          </div>
          <button type="button" className="pp-btn-ghost !min-h-[40px] text-xs" onClick={() => resolveAlert(openAlert)}>Mark resolved</button>
        </div>
      )}

      {/* Metric cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <MetricCard label="Total responses" value={stats.total} icon={<Megaphone size={16} className="text-leaf-400" />} />
        <MetricCard label="Dissatisfied" value={stats.dissatisfied} sub="avg rating below 3 / 5" tone={stats.dissatisfied > 0 ? 'warn' : 'default'} />
        <MetricCard label="Dissatisfaction" value={`${stats.dissatisfiedPct.toFixed(0)}%`} tone={firing ? 'bad' : 'default'} sub={`alert at ≥ ${thresholds.dissatisfied_pct}%`} />
        <MetricCard
          label="Alert status"
          value={openAlert ? 'ACTIVE' : firing ? 'FIRING' : 'Calm'}
          tone={openAlert || firing ? 'bad' : 'good'}
          sub={stats.total < thresholds.min_responses ? `${thresholds.min_responses - stats.total} more responses needed` : `${thresholds.min_responses}+ responses`}
          icon={openAlert || firing ? <BellRing size={16} className="text-clay-400" /> : <Bell size={16} className="text-leaf-400" />}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Category averages */}
        <div className="pp-card p-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h3 className="font-bold">Category ratings (avg / 5)</h3>
            <button type="button" className="pp-btn-ghost !min-h-[36px] text-xs px-3" onClick={() => setEditThresholds(true)}>Alert thresholds</button>
          </div>
          {rows.length === 0 ? (
            <p className="pp-fine mt-3">No responses yet. Share the QR code to start collecting feedback.</p>
          ) : (
            <div className="mt-3">
              <BarChart
                data={Object.entries(stats.avg).map(([k, v]) => ({ label: CATEGORY_LABELS[k] ?? k, value: v, display: v.toFixed(1) }))}
                max={5}
                color="bg-turm-400"
              />
              <p className="pp-fine mt-3">
                Most negatively rated: <b>{stats.lowest.map((l) => CATEGORY_LABELS[l.category] ?? l.category).join(', ')}</b>.
              </p>
            </div>
          )}
        </div>

        {/* Suggestions */}
        <div className="pp-card p-4">
          <h3 className="font-bold">Recent student suggestions</h3>
          {stats.suggestions.length === 0 ? (
            <p className="pp-fine mt-3">No suggestions yet.</p>
          ) : (
            <ul className="mt-3 flex flex-col gap-2">
              {stats.suggestions.map((s, i) => (
                <li key={i} className="bg-[#faf6ea] rounded-xl px-3 py-2 text-sm">
                  “{s.text}”
                  <span className="block pp-fine mt-0.5">avg rating {s.ratings.toFixed(1)} / 5</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Nutrition-acceptance matrix */}
      <MatrixCard meal={meal} stats={stats} goPilot={goPilot} />

      {/* Corrective actions */}
      <ActionsCard meal={meal} openAlert={openAlert ?? null} stats={stats} />

      {/* Threshold editor */}
      {editThresholds && (
        <Modal title="Configure alert thresholds" onClose={() => setEditThresholds(false)}>
          <div className="flex flex-col gap-4">
            <label>
              <span className="pp-label">Minimum valid responses before an alert</span>
              <input className="pp-input" type="number" min={1} max={500} value={draftT.min_responses} onChange={(e) => setDraftT({ ...draftT, min_responses: Math.max(1, Math.round(+e.target.value) || 1) })} />
            </label>
            <label>
              <span className="pp-label">Dissatisfaction percentage that triggers an alert (%)</span>
              <input className="pp-input" type="number" min={1} max={100} value={draftT.dissatisfied_pct} onChange={(e) => setDraftT({ ...draftT, dissatisfied_pct: Math.max(1, Math.min(100, +e.target.value) || 1) })} />
            </label>
            <p className="pp-fine">An alert fires only when BOTH conditions hold, and only when no unresolved alert exists for this meal.</p>
            <button type="button" className="pp-btn" onClick={() => { onSaveThresholds(draftT); setEditThresholds(false); }}>
              <CheckCircle2 size={16} /> Save thresholds
            </button>
          </div>
        </Modal>
      )}

      {/* Safety flags */}
      {flags.length > 0 && (
        <div className="pp-card p-4">
          <h3 className="font-bold flex items-center gap-2"><AlertTriangle size={17} className="text-clay-500" /> Food safety flags (human review required)</h3>
          <ul className="mt-3 flex flex-col gap-2">
            {flags.map((f) => (
              <li key={f.id} className={`rounded-xl px-3 py-2 text-sm border-l-4 ${f.reviewed ? 'border-leaf-500 bg-leaf-50' : 'border-clay-400 bg-clay-50'}`}>
                {f.note || 'Serious food safety concern reported by a student.'}
                <span className="block pp-fine mt-0.5">{new Date(f.created_at).toLocaleString('en-IN')} · {f.reviewed ? 'Reviewed' : 'Awaiting review'}</span>
                {!f.reviewed && (
                  <button
                    type="button"
                    className="pp-btn-ghost !min-h-[34px] text-xs mt-2"
                    onClick={async () => {
                      const { error: updErr } = await supabase.from('safety_flags').update({ reviewed: true }).eq('id', f.id);
                      if (updErr) {
                        show(formatSupabaseError(updErr, 'Could not mark safety flag as reviewed.'), 'error');
                        return;
                      }
                      const { data, error: reloadErr } = await supabase
                        .from('safety_flags')
                        .select('*')
                        .eq('meal_id', meal.id)
                        .order('created_at', { ascending: false });
                      if (reloadErr) {
                        show(formatSupabaseError(reloadErr, 'Flag updated, but could not refresh flags.'), 'error');
                        return;
                      }
                      if (data) setFlags(data);
                    }}
                  >
                    Mark reviewed
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </section>
  );
}

/** Four-quadrant Nutrition-Acceptance Matrix. Nutrition uses the published
    Poshan Score (never modified by popularity); acceptance comes from
    feedback. Uses configurable demo thresholds 60/100 and 70%. */
function MatrixCard({ meal, stats, goPilot }: { meal: PublishedMeal; stats: ReturnType<typeof computeStats>; goPilot: () => void }) {
  const NUTRITION_T = 60;
  const ACCEPT_T = 70;
  const insufficient = stats.total < 5;
  const score = meal.poshan_score ?? 0;
  const highNutrition = score >= NUTRITION_T;
  const highAcceptance = stats.acceptancePct >= ACCEPT_T;

  const quadrant = insufficient
    ? null
    : highNutrition && highAcceptance
      ? { title: 'Retain meal', body: 'High nutrition and high acceptance. Keep this meal on the menu.', tone: 'bg-leaf-50 border-leaf-300 text-leaf-700' }
      : highNutrition
        ? { title: 'Improve taste or preparation', body: 'Strong nutrition, but students are not enjoying it. Work with cooks on seasoning and texture.', tone: 'bg-turm-50 border-turm-300 text-turm-700' }
        : highAcceptance
          ? { title: 'Improve nutritional composition', body: 'Students like it, but the plate falls short on protein, iron or fibre. Try a Recipe Bank swap.', tone: 'bg-turm-50 border-turm-300 text-turm-700' }
          : { title: 'Review or replace meal', body: 'Low nutrition and low acceptance. Replace with a Recipe Bank alternative.', tone: 'bg-clay-50 border-clay-300 text-clay-500' };

  const alternatives = stats.lowest.some((l) => l.category === 'variety' && l.value < 3.5) || (!insufficient && !highAcceptance);

  return (
    <div className="pp-card p-4">
      <h3 className="font-bold">Nutrition–Acceptance Matrix</h3>
      <p className="pp-fine mt-1">Nutrition threshold {NUTRITION_T}/100 (published Poshan Score) · acceptance threshold {ACCEPT_T}% (average rating ≥ 4). Configurable for demonstrations; the Poshan Score formula itself is never changed by popularity.</p>
      {insufficient ? (
        <p className="mt-3 text-sm font-semibold text-ink-soft bg-sand rounded-xl px-3 py-3">Insufficient data — at least 5 responses are needed to place this meal on the matrix.</p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2 text-center text-xs font-bold">
            <div />
            <div className="pp-fine font-bold">High acceptance ≥ {ACCEPT_T}%</div>
            <div className="pp-fine font-bold">Low &lt; {ACCEPT_T}%</div>
            <div />
          </div>
          <div className="grid grid-cols-[auto_1fr_1fr] gap-2 items-stretch text-center text-sm mt-1">
            <div className="flex items-center justify-center" style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>
              <span className="pp-fine font-bold">Nutrition ≥ {NUTRITION_T}</span>
            </div>
            <div className={`rounded-xl border-2 p-3 font-bold ${highNutrition && highAcceptance ? 'ring-4 ring-leaf-200' : ''} bg-leaf-50 border-leaf-200 text-leaf-700`}>
              Retain meal
              {highNutrition && highAcceptance && <span className="block pp-fine text-leaf-600 mt-1">This meal is here</span>}
            </div>
            <div className={`rounded-xl border-2 p-3 font-bold ${highNutrition && !highAcceptance ? 'ring-4 ring-turm-200' : ''} bg-turm-50 border-turm-200 text-turm-700`}>
              Improve taste / prep
              {highNutrition && !highAcceptance && <span className="block pp-fine text-turm-700 mt-1">This meal is here</span>}
            </div>
            <div className="flex items-center justify-center" style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>
              <span className="pp-fine font-bold">Nutrition &lt; {NUTRITION_T}</span>
            </div>
            <div className={`rounded-xl border-2 p-3 font-bold ${!highNutrition && highAcceptance ? 'ring-4 ring-turm-200' : ''} bg-turm-50 border-turm-200 text-turm-700`}>
              Improve composition
              {!highNutrition && highAcceptance && <span className="block pp-fine text-turm-700 mt-1">This meal is here</span>}
            </div>
            <div className={`rounded-xl border-2 p-3 font-bold ${!highNutrition && !highAcceptance ? 'ring-4 ring-clay-200' : ''} bg-clay-50 border-clay-200 text-clay-500`}>
              Review / replace
              {!highNutrition && !highAcceptance && <span className="block pp-fine text-clay-500 mt-1">This meal is here</span>}
            </div>
          </div>
          {quadrant && (
            <div className={`mt-3 rounded-xl border p-3 text-sm ${quadrant.tone}`}>
              <b>{quadrant.title}.</b> {quadrant.body}
              <p className="pp-fine mt-1">Acceptance {stats.acceptancePct.toFixed(0)}% · neutral {stats.neutral} · nutrition {score.toFixed(1)}/100 (modelled).</p>
            </div>
          )}
          {alternatives && (
            <div className="mt-3">
              <p className="pp-fine font-bold mb-1.5">Suggested alternatives from the Community Recipe Bank:</p>
              <ul className="text-sm flex flex-col gap-1">
                {REPORT_RECIPES.map((recipe) => (
                  <li key={recipe.id}>• {recipe.name} — {recipe.role} · Rs {recipe.cost} per plate</li>
                ))}
              </ul>
              <button type="button" className="pp-btn-ghost !min-h-[38px] text-xs mt-2" onClick={goPilot}>
                <Lock size={13} /> Record this in the pilot dashboard
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Rule-based corrective actions with pending / under review / resolved. */
function ActionsCard({ meal, openAlert, stats }: { meal: PublishedMeal; openAlert: AlertRow | null; stats: ReturnType<typeof computeStats> }) {
  const [actions, setActions] = useState<import('@/lib/supabase').ActionRow[] | null>(null);
  const [notes, setNotes] = useState('');
  const { toast, show } = useToast();

  useEffect(() => {
    let alive = true;
    const loadActions = async () => {
      const { data, error } = await supabase
        .from('corrective_actions')
        .select('*')
        .eq('meal_id', meal.id)
        .order('created_at', { ascending: false });
      if (!alive) return;
      if (error) {
        show(formatSupabaseError(error, 'Could not load corrective actions.'), 'error');
        setActions([]);
        return;
      }
      setActions(data ?? []);
    };
    loadActions();
    const channel = supabase
      .channel(`poshanvoice-actions-${meal.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'corrective_actions', filter: `meal_id=eq.${meal.id}` }, loadActions)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'corrective_actions', filter: `meal_id=eq.${meal.id}` }, loadActions)
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'corrective_actions' }, loadActions)
      .subscribe();
    return () => {
      alive = false;
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meal.id]);

  if (actions === null) return null;

  const recommended = stats.lowest.filter((l) => stats.total > 0 && l.value < 3.5);

  const add = async () => {
    if (!notes.trim()) return;
    const { data, error } = await supabase
      .from('corrective_actions')
      .insert({
        meal_id: meal.id,
        alert_id: openAlert?.id ?? null,
        notes: notes.trim().slice(0, 2000),
        action_date: new Date().toISOString().slice(0, 10),
        status: 'pending',
      })
      .select()
      .maybeSingle();
    if (error || !data) {
      show(formatSupabaseError(error, 'Could not record the action.'), 'error');
      return;
    }
    setActions((prev) => (prev ? [data, ...prev.filter((a) => a.id !== data.id)] : [data]));
    setNotes('');
    show('Corrective action recorded.');
  };

  const setStatus = async (id: string, status: 'pending' | 'under_review' | 'resolved') => {
    const { error } = await supabase.from('corrective_actions').update({ status }).eq('id', id);
    if (error) {
      show(formatSupabaseError(error, 'Could not update action status.'), 'error');
      return;
    }
    setActions(actions.map((a) => (a.id === id ? { ...a, status } : a)));
  };

  return (
    <div className="pp-card p-4">
      <h3 className="font-bold">Smart corrective actions</h3>
      {recommended.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1.5">
          {recommended.map((r) => (
            <li key={r.category} className="text-sm bg-turm-50 border border-turm-200 rounded-xl px-3 py-2">
              <b>{CATEGORY_LABELS[r.category] ?? r.category} at {r.value.toFixed(1)}/5:</b> {ACTION_RULES[r.category]}
            </li>
          ))}
        </ul>
      )}
      {stats.total === 0 && (
        <p className="pp-fine mt-2">Recommendations appear once feedback arrives and a category averages below 3.5 / 5.</p>
      )}

      <div className="mt-3 flex gap-2">
        <input className="pp-input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Record an action, e.g. re-trained serving team on portion sizes" maxLength={2000} />
        <button type="button" className="pp-btn shrink-0" disabled={!notes.trim()} onClick={add}>Record</button>
      </div>

      {actions.length > 0 && (
        <ul className="mt-3 flex flex-col gap-2">
          {actions.map((a) => (
            <li key={a.id} className="rounded-xl border border-line px-3 py-2 text-sm">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span>{a.notes}</span>
                <span className="pp-fine shrink-0">{a.action_date}</span>
              </div>
              <div className="flex gap-1.5 mt-2">
                {(['pending', 'under_review', 'resolved'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={`pp-chip !min-h-[34px] text-xs px-3 ${a.status === st ? 'pp-chip-on' : ''}`}
                    aria-pressed={a.status === st}
                    onClick={() => setStatus(a.id, st)}
                  >
                    {st === 'under_review' ? 'Under review' : st.charAt(0).toUpperCase() + st.slice(1)}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {toast && <Toast message={toast.message} tone={toast.tone} />}
    </div>
  );
}
