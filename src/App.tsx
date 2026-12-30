import { watchAdminAuthorization } from '@/lib/adminAuthorization';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { UtensilsCrossed, BookOpen, Megaphone, FlaskConical, FileBarChart2, Info, Bell, BellRing, Play, Home, Database, Package, ArrowLeftRight } from 'lucide-react';
import { ScoreEngine } from '@/pages/ScoreEngine';
import { RecipeBank } from '@/pages/RecipeBank';
import { StudentFeedback, MealSelector } from '@/pages/StudentFeedback';
import { AdminAuth } from '@/pages/AdminAuth';
import { AdminPortal } from '@/pages/AdminPortal';
import { PilotDashboard } from '@/pages/PilotDashboard';
import { MonthlyReport } from '@/pages/MonthlyReport';
import { IngredientsInventory } from '@/pages/IngredientsInventory';
import { SwapsEngine } from '@/pages/SwapsEngine';
import { About } from '@/pages/About';
import { SharedChefPortal } from '@/pages/SharedChefPortal';
import { ChefPortal } from '@/pages/ChefPortal';
import { parseChefHash } from '@/lib/chefVideos';
import { supabase, isLiveMode, formatSupabaseError, type PublishedMeal, type MenuItem } from '@/lib/supabase';
import { Spinner, Banner, Toast, useToast } from '@/components/ui';
import { scoreOf, STARTING_MENU, REPORT_RECIPES, menuScore, fmt1, type Dish } from '@/lib/scoring';

type Tab = 'plan' | 'swaps' | 'ingredients' | 'bank' | 'voice' | 'pilot' | 'report' | 'about';
type Route =
  | { name: 'app'; tab: Tab }
  | { name: 'feedback'; mealCode: string }
  | { name: 'chef'; slug: string }
  | { name: 'chef-share'; token: string };

function parseRoute(): Route {
  const h = window.location.hash;
  const shared = h.match(/^#\/chef-share\/([^/]+)$/);
  if (shared) return { name: 'chef-share', token: shared[1] };
  const chef = parseChefHash(h);
  if (chef.isChefRoute) return { name: 'chef', slug: chef.slug };
  if (h === '#/feedback' || h === '#/feedback/') return { name: 'feedback', mealCode: '' };
  const m = h.match(/^#\/feedback\/(.+)$/);
  if (m) return { name: 'feedback', mealCode: decodeURIComponent(m[1]) };
  const t = h.replace(/^#\/?/, '') as Tab;
  if (['plan', 'swaps', 'ingredients', 'bank', 'voice', 'pilot', 'report', 'about'].includes(t)) return { name: 'app', tab: t };
  return { name: 'app', tab: 'plan' };
}

export default function App() {
  const [route, setRoute] = useState<Route>(parseRoute);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (route.name === 'chef-share') return <SharedChefPortal key={route.token} token={route.token} />;

  if (route.name === 'chef') {
    return <ChefPortal slug={route.slug} />;
  }

  if (route.name === 'feedback') {
    return (
      <div className="pp-wallpaper-mobile">
        <div className="max-w-2xl mx-auto px-4 pb-10">
          {route.mealCode ? <StudentFeedback key={route.mealCode} mealCode={route.mealCode} /> : <MealSelector />}
          <a href="#/" className="pp-fine block text-center mt-6 underline decoration-line underline-offset-2 hover:text-leaf-700 transition-colors">Powered by PoshanPlate — Team ThinkMates</a>
        </div>
      </div>
    );
  }

  return <Shell tab={route.tab} setTab={(t) => (window.location.hash = t === 'plan' ? '#/' : `#/${t}`)} />;
}

function Shell({ tab, setTab }: { tab: Tab; setTab: (t: Tab) => void }) {
  /* The Score Engine state lives here so it survives tab switches,
     mirroring the original prototype's behaviour. */
  const [menu, setMenu] = useState<Dish[]>(() => {
    try {
      const saved = localStorage.getItem('poshanplate2.menu');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { /* fall through to defaults */ }
    return [...STARTING_MENU];
  });
  const [profile, setProfile] = useState<'mixed' | 'men' | 'women'>('mixed');
  const [weights, setWeights] = useState<'equal' | 'iron'>('equal');
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [alertCount, setAlertCount] = useState(0);
  const [alertError, setAlertError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const { toast, show } = useToast();

  useEffect(() => {
    try {
      localStorage.setItem('poshanplate2.menu', JSON.stringify(menu));
    } catch { /* private mode: ignore */ }
  }, [menu]);

  const seedDemo = useCallback(async () => {
    if (isLiveMode) {
      show('Demo seeding is disabled in Live Database mode to protect real records.', 'info');
      return;
    }
    setSeeding(true);
    try {
      let meal: PublishedMeal | null = null;
      const { data: existing, error: fetchErr } = await supabase
        .from('published_meals')
        .select('*')
        .eq('meal_code', 'demo-lunch-001')
        .maybeSingle();
      if (fetchErr) {
        show(formatSupabaseError(fetchErr, 'Could not check for existing demo meal.'), 'error');
        return;
      }
      meal = existing ?? null;
      if (!meal) {
        const demoIds = new Set(['dosa', 'sambar', 'friedrice']);
        const items: MenuItem[] = STARTING_MENU
          .filter((d) => demoIds.has(d.id))
          .map((d) => ({ name: d.name, price: d.cost }));
        const { data: created, error: createErr } = await supabase
          .from('published_meals')
          .insert({
            meal_code: 'demo-lunch-001',
            meal_type: 'lunch',
            meal_date: new Date().toISOString().slice(0, 10),
            title: 'Demo lunch — canteen thali',
            items,
            poshan_score: menuScore(STARTING_MENU, 'mixed', 'equal'),
            is_demo: true,
          })
          .select()
          .maybeSingle();
        if (createErr || !created) {
          show(formatSupabaseError(createErr, 'Could not create the demo meal.'), 'error');
          return;
        }
        meal = created;
      }
      if (!meal) return;
      const { count, error: countErr } = await supabase
        .from('student_feedback')
        .select('id', { count: 'exact', head: true })
        .eq('meal_id', meal.id);
      if (countErr) {
        show(formatSupabaseError(countErr, 'Could not check existing demo feedback.'), 'error');
        return;
      }
      if ((count ?? 0) > 0) {
        show('Local demo lunch already has seeded feedback.', 'info');
        return;
      }
      const rows = Array.from({ length: 19 }, (_, i) => {
        const dissatisfied = i < 5;
        const base = dissatisfied ? 1 : 4;
        const jitter = (n: number) => Math.min(5, Math.max(1, base + ((i * 7 + n * 3) % 2 === 0 ? 0 : 1)));
        return {
          meal_id: meal.id,
          taste: jitter(1),
          food_quality: jitter(2),
          quantity: jitter(3),
          variety: jitter(4),
          would_choose_again: !dissatisfied,
          suggestion: i === 5 ? 'Could we get ragi dosa more often?' : '',
          safety_concern: false,
          is_demo: true,
          device_hash: `demo-seed-${1000 + i}`,
        };
      });
      const { error: insertErr } = await supabase.from('student_feedback').insert(rows);
      if (insertErr) {
        show(formatSupabaseError(insertErr, 'Could not seed demo feedback.'), 'error');
        return;
      }
      show('Local demo meal created with 19 simulated responses.', 'ok');
    } finally {
      setSeeding(false);
    }
  }, [show]);

  // count active alerts for the notification bell, reacting to auth changes
  useEffect(() => {
    let alive = true;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    const teardown = () => {
      if (channel) {
        supabase.removeChannel(channel);
        channel = null;
      }
    };

    const load = async () => {
      const [alRes, flRes] = await Promise.all([
        supabase.from('admin_alerts').select('id, resolved').limit(200),
        supabase.from('safety_flags').select('id, reviewed').limit(200),
      ]);
      if (!alive) return;
      if (alRes.error || flRes.error) {
        setAlertError(formatSupabaseError(alRes.error ?? flRes.error, 'Could not refresh alerts.'));
        return;
      }
      setAlertError(null);
      const open =
        (alRes.data ?? []).filter((a) => !a.resolved).length +
        (flRes.data ?? []).filter((f) => !f.reviewed).length;
      setAlertCount(open);
    };

    const syncForUser = (authorized: boolean) => {
      teardown();
      if (!authorized) {
        setAlertCount(0);
        setAlertError(null);
        return;
      }
      load();
      channel = supabase
        .channel('poshanvoice-bell')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'admin_alerts' }, load)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'safety_flags' }, load)
        .subscribe();
    };

    const stopAuth = watchAdminAuthorization(state => { if (alive) syncForUser(Boolean(state.session)); });

    return () => {
      alive = false;
      teardown();
      stopAuth();
    };
  }, []);

  const modelled = useMemo(() => {
    const from = STARTING_MENU[0];
    const to = REPORT_RECIPES[0];
    return { from, to, fromScore: scoreOf(from, 'mixed', 'equal'), toScore: scoreOf(to, 'mixed', 'equal') };
  }, []);

  const tabs: [Tab, string, typeof UtensilsCrossed][] = [
    ['plan', 'Plan', UtensilsCrossed],
    ['swaps', 'Swaps', ArrowLeftRight],
    ['ingredients', 'Ingredients', Package],
    ['bank', 'Recipes', BookOpen],
    ['voice', 'PoshanVoice', Megaphone],
    ['pilot', 'Pilot', FlaskConical],
    ['report', 'Report', FileBarChart2],
    ['about', 'About', Info],
  ];

  if (seeding) return <div className="pp-wallpaper flex items-center justify-center"><Spinner label="Preparing local demo mode…" /></div>;

  return (
    <div className="pp-wallpaper">
      <header className="sticky top-0 z-50 bg-[#fcf9f2]/88 backdrop-blur-md border-b border-line/80 shadow-[0_2px_14px_rgba(31,42,34,0.045)]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center justify-between h-15 py-2.5 gap-3">
          <a href="#/" className="flex items-center gap-2.5 shrink-0 group" aria-label="PoshanPlate home">
            <span
              className="w-7 h-7 rounded-full shadow-[0_2px_6px_rgba(47,107,63,0.22)] ring-2 ring-white/80 transition-transform duration-200 group-hover:scale-105"
              style={{ background: 'radial-gradient(circle at 50% 50%, #fbf7ee 0 30%, #e0a21b 31% 55%, #2f6b3f 56%)' }}
            />
            <span className="font-display text-lg font-extrabold tracking-tight text-leaf-700">PoshanPlate <span className="text-turm-500">2.0</span></span>
          </a>
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full ${
                isLiveMode ? 'bg-leaf-100 text-leaf-700' : 'bg-turm-100 text-turm-700'
              }`}
              title={isLiveMode ? 'Supabase configured for authentication and feedback; newer operations use separate storage' : 'Running with local browser storage only'}
            >
              {isLiveMode ? <Database size={12} /> : <FlaskConical size={12} />}
              {isLiveMode ? 'Supabase configured' : 'Local demo'}
            </span>
            <button
              type="button"
              className="pp-btn-ghost !min-h-[38px] !px-3 text-xs"
              onClick={seedDemo}
              disabled={isLiveMode}
              title={isLiveMode ? 'Demo seeding is disabled in Live Database mode' : 'Seed simulated local demo lunch and responses'}
            >
              <Play size={14} /> Demo
            </button>
            <button
              type="button"
              className="relative p-2.5 rounded-xl text-ink-soft hover:bg-sand transition"
              aria-label={alertCount > 0 ? `${alertCount} open alerts` : 'No open alerts'}
              onClick={() => setAlertsOpen(!alertsOpen)}
            >
              {alertCount > 0 ? <BellRing size={20} className="text-clay-500" /> : <Bell size={20} />}
              {alertCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] rounded-full bg-clay-500 text-white text-[10px] font-bold grid place-items-center px-1">
                  {alertCount}
                </span>
              )}
            </button>
          </div>
        </div>
        <nav className="max-w-7xl mx-auto px-4 sm:px-6 pb-2.5 pt-0.5 flex gap-1.5 overflow-x-auto" aria-label="Sections">
          {tabs.map(([t, label, Icon]) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              aria-current={tab === t}
              className={`flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl text-[13px] font-bold whitespace-nowrap transition-[background-color,color,box-shadow,transform] duration-150 ${
                tab === t
                  ? 'bg-leaf-600 text-white shadow-[0_3px_10px_rgba(47,107,63,0.28)]'
                  : 'text-ink-soft hover:text-leaf-700 hover:bg-white/80'
              }`}
            >
              <Icon size={15} /> {label}
            </button>
          ))}
        </nav>
      </header>

      {alertsOpen && (
        <div className="fixed inset-0 z-[60]" onClick={() => setAlertsOpen(false)}>
          <div className="absolute top-16 right-4 bg-[#fffdf9]/98 backdrop-blur-md rounded-2xl shadow-pop border border-line p-4 w-80" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-sm flex items-center gap-2"><Bell size={15} className="text-leaf-600" /> Notifications</h3>
            {alertError ? (
              <p className="text-xs text-clay-500 mt-2">{alertError}</p>
            ) : alertCount === 0 ? (
              <p className="pp-fine mt-2">No open alerts or unreviewed safety flags. Sign in under PoshanVoice to monitor live feedback alerts.</p>
            ) : (
              <p className="text-sm mt-2">
                <b>{alertCount}</b> open item{alertCount === 1 ? '' : 's'} need attention — dissatisfaction alerts or unreviewed food safety flags. Open the PoshanVoice tab for details.
              </p>
            )}
          </div>
        </div>
      )}

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
        {!isLiveMode && (
          <div className="mb-3">
            <Banner tone="warn">
              <b>Local Demo Mode (offline storage).</b> Live Supabase credentials are not configured, so database actions are stored only in this browser and will not sync to phones or live records.
            </Banner>
          </div>
        )}
        <Banner>
          <b>Modelled figures, clearly labelled.</b> Dish values, costs and climate indices are illustrative estimates, not measured results. The pilot has not been conducted. Demo mode data is separate from real pilot measurements.
        </Banner>

        <div className="mt-6">
          {tab === 'plan' && <ScoreEngine menu={menu} setMenu={setMenu} profile={profile} setProfile={setProfile} weights={weights} setWeights={setWeights} onNavigate={setTab} />}
          {tab === 'swaps' && (
            <AdminAuth>
              {({ email }) => (
                <SwapsEngine
                  menu={menu}
                  profile={profile}
                  setProfile={setProfile}
                  weights={weights}
                  setWeights={setWeights}
                  userEmail={email}
                />
              )}
            </AdminAuth>
          )}
          {tab === 'ingredients' && (
            <AdminAuth>
              {() => <IngredientsInventory />}
            </AdminAuth>
          )}
          {tab === 'bank' && <RecipeBank profile={profile} weights={weights} />}
          {tab === 'voice' && (
            <AdminAuth>
              {({ userId }) => <AdminPortal userId={userId} goPilot={() => setTab('pilot')} />}
            </AdminAuth>
          )}
          {tab === 'pilot' && (
            <AdminAuth>
              {({ email }) => <PilotDashboard userEmail={email} />}
            </AdminAuth>
          )}
          {tab === 'report' && (
            <AdminAuth>
              {() => <MonthlyReport menu={menu} profile={profile} weights={weights} />}
            </AdminAuth>
          )}
          {tab === 'about' && <About />}
        </div>
      </main>
      {toast && <Toast message={toast.message} tone={toast.tone} />}

      {tab === 'plan' && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6 pb-6">
          <div className="pp-card p-5">
            <h3 className="font-bold">Modelled dish comparison from the report</h3>
            <p className="pp-fine mt-1">Modelled nutritional estimates from the team's report — not measured pilot results.</p>
            <div className="grid gap-3 sm:grid-cols-2 mt-3">
              <div className="rounded-xl bg-clay-50 border border-clay-200 p-3">
                <b className="text-sm">{modelled.from.name}</b>
                <p className="pp-fine mt-1">Protein {modelled.from.protein} g · Iron {modelled.from.iron} mg · Fibre {modelled.from.fibre} g · Rs {modelled.from.cost}</p>
                <p className="text-sm font-bold text-clay-500 mt-1">Poshan Score v3: {fmt1(modelled.fromScore)}</p>
              </div>
              <div className="rounded-xl bg-leaf-50 border border-leaf-200 p-3">
                <b className="text-sm">{modelled.to.name}</b>
                <p className="pp-fine mt-1">Protein {modelled.to.protein} g · Iron {modelled.to.iron} mg · Fibre {modelled.to.fibre} g · Rs {modelled.to.cost}</p>
                <p className="text-sm font-bold text-leaf-600 mt-1">Poshan Score v3: {fmt1(modelled.toScore)}</p>
              </div>
            </div>
          </div>
        </section>
      )}

      <footer className="border-t border-line/80 bg-[#fcf9f2]/82 backdrop-blur-sm mt-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 flex flex-wrap items-center justify-between gap-3">
          <p className="pp-fine">Team ThinkMates · Alliance University · Poshan Score v3 · Not medical advice</p>
          <a href="#/" className="pp-fine underline decoration-line underline-offset-2 hover:text-leaf-700 flex items-center gap-1 transition-colors"><Home size={13} /> Back to top</a>
        </div>
      </footer>
    </div>
  );
}
