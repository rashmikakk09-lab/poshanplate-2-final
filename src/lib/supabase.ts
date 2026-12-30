import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);
export const isLiveMode = isSupabaseConfigured;
export const dbMode: 'live' | 'local-demo' = isSupabaseConfigured ? 'live' : 'local-demo';

const MOCK_ADMIN_IDS = new Set(['local-admin', 'local-demo-admin']);
export function isMockUserId(userId: string | null | undefined): boolean {
  return Boolean(userId && MOCK_ADMIN_IDS.has(userId));
}

export function formatSupabaseError(
  error: { code?: string; message?: string; status?: number } | null | undefined,
  fallback: string,
): string {
  if (!error) return fallback;
  const code = String(error.code ?? '');
  const msg = String(error.message ?? '').toLowerCase();

  if (code === 'P0001' || msg.includes('rate_limited')) {
    return 'Too many submissions in a short time. Please wait 30 seconds before trying again.';
  }
  if (code === '23505' || msg.includes('duplicate')) {
    return 'This record already exists (duplicate entry rejected by the database).';
  }
  if (code === '42501' || msg.includes('row-level security') || msg.includes('permission denied')) {
    return 'Permission denied. Please sign in with an authorized administrator account.';
  }
  if (code === 'PGRST301' || error.status === 401 || msg.includes('jwt') || msg.includes('invalid login credentials')) {
    return msg.includes('invalid login credentials')
      ? 'Invalid email or password. Please check your credentials and try again.'
      : 'Your session is missing or expired. Please sign in again.';
  }
  if (msg.includes('email not confirmed')) {
    return 'This account email has not been confirmed in Supabase Auth.';
  }
  if (msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('load failed')) {
    return 'Unable to reach the database right now. Check your connection and try again.';
  }
  if (code === '42P01' || code === 'PGRST205' || msg.includes('could not find the table')) {
    return 'A required database table is unavailable. Contact the project administrator.';
  }
  return error.message ? `${fallback} (${error.message})` : fallback;
}

type MockRow = Record<string, unknown>;
type TableName =
  | 'published_meals'
  | 'student_feedback'
  | 'admin_alerts'
  | 'safety_flags'
  | 'corrective_actions'
  | 'pilot_measurements'
  | 'app_settings';

type ChangeEvent = 'INSERT' | 'UPDATE' | 'DELETE';
type ChangeListener = {
  event: '*' | ChangeEvent;
  table: string;
  filter?: string;
  cb: () => void;
};

type AuthSession = { user: { id: string; email: string } } | null;
type AuthCallback = (event: string, session: AuthSession) => void;

const MOCK_STORAGE_KEY = 'poshanplate2.mock_db';
const MOCK_AUTH_KEY = 'poshanplate2.mock_session';

function createInitialDb(): Record<TableName, MockRow[]> {
  return {
    published_meals: [],
    student_feedback: [],
    admin_alerts: [],
    safety_flags: [],
    corrective_actions: [],
    pilot_measurements: [],
    app_settings: [
      {
        key: 'alert_thresholds',
        value: { min_responses: 20, dissatisfied_pct: 30 },
        updated_at: new Date().toISOString(),
      },
    ],
  };
}

function loadMockDb(): Record<TableName, MockRow[]> {
  try {
    const raw = localStorage.getItem(MOCK_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<TableName, MockRow[]>>;
      const base = createInitialDb();
      return {
        published_meals: Array.isArray(parsed.published_meals) ? parsed.published_meals : base.published_meals,
        student_feedback: Array.isArray(parsed.student_feedback) ? parsed.student_feedback : base.student_feedback,
        admin_alerts: Array.isArray(parsed.admin_alerts) ? parsed.admin_alerts : base.admin_alerts,
        safety_flags: Array.isArray(parsed.safety_flags) ? parsed.safety_flags : base.safety_flags,
        corrective_actions: Array.isArray(parsed.corrective_actions) ? parsed.corrective_actions : base.corrective_actions,
        pilot_measurements: Array.isArray(parsed.pilot_measurements) ? parsed.pilot_measurements : base.pilot_measurements,
        app_settings:
          Array.isArray(parsed.app_settings) && parsed.app_settings.length > 0
            ? parsed.app_settings
            : base.app_settings,
      };
    }
  } catch {
    /* ignore storage errors */
  }
  return createInitialDb();
}

function createMockSupabaseClient(): SupabaseClient {
  console.warn(
    '[PoshanPlate] Live Supabase environment variables are not set — running in isolated Local Demo mode (localStorage only).',
  );

  const db = loadMockDb();
  const listeners = new Set<ChangeListener>();
  const authSubscribers = new Set<AuthCallback>();

  let currentSession: AuthSession = (() => {
    try {
      const raw = localStorage.getItem(MOCK_AUTH_KEY);
      return raw ? (JSON.parse(raw) as AuthSession) : null;
    } catch {
      return null;
    }
  })();

  const persist = () => {
    try {
      localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(db));
    } catch {
      /* ignore storage errors */
    }
  };

  const notify = (table: TableName, event: ChangeEvent, row: MockRow) => {
    for (const listener of listeners) {
      if (listener.table !== table) continue;
      if (listener.event !== '*' && listener.event !== event) continue;
      if (listener.filter) {
        const eqIdx = listener.filter.indexOf('=eq.');
        if (eqIdx > 0) {
          const col = listener.filter.slice(0, eqIdx);
          const val = listener.filter.slice(eqIdx + 4);
          if (String(row[col]) !== val) continue;
        }
      }
      listener.cb();
    }
  };

  const makeId = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `mock-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  const today = () => new Date().toISOString().slice(0, 10);

  const applyDefaults = (table: TableName, input: MockRow): MockRow => {
    const now = new Date().toISOString();
    switch (table) {
      case 'published_meals':
        return {
          id: makeId(),
          meal_date: today(),
          title: 'Published menu',
          items: [],
          poshan_score: null,
          is_open: true,
          is_demo: false,
          created_at: now,
          ...input,
        };
      case 'student_feedback':
        return {
          id: makeId(),
          suggestion: '',
          safety_concern: false,
          is_demo: false,
          created_at: now,
          ...input,
        };
      case 'admin_alerts':
        return {
          id: makeId(),
          kind: 'dissatisfaction',
          threshold_snapshot: {},
          resolved: false,
          is_demo: false,
          created_at: now,
          ...input,
        };
      case 'safety_flags':
        return {
          id: makeId(),
          feedback_id: null,
          note: '',
          reviewed: false,
          is_demo: false,
          created_at: now,
          ...input,
        };
      case 'corrective_actions':
        return {
          id: makeId(),
          meal_id: null,
          alert_id: null,
          action_date: today(),
          status: 'pending',
          created_at: now,
          ...input,
        };
      case 'pilot_measurements':
        return {
          id: makeId(),
          meal_id: null,
          period: 'post',
          poshan_score: null,
          protein_g: null,
          iron_mg: null,
          fibre_g: null,
          cost_per_plate: null,
          servings_sold: null,
          leftover_kg: null,
          acceptance_pct: null,
          choose_again_pct: null,
          dissatisfied_pct: null,
          notes: '',
          created_at: now,
          ...input,
        };
      case 'app_settings':
        return { updated_at: now, ...input };
    }
  };

  const runFeedbackTriggers = (row: MockRow) => {
    const mealId = String(row.meal_id);
    const meal = db.published_meals.find((m) => String(m.id) === mealId);
    const isDemo = Boolean(meal?.is_demo ?? row.is_demo);

    if (row.safety_concern) {
      const suggestion = String(row.suggestion ?? '').trim();
      const flag = applyDefaults('safety_flags', {
        meal_id: mealId,
        feedback_id: row.id,
        note: suggestion || 'Serious food safety concern reported by a student.',
        is_demo: isDemo,
      });
      db.safety_flags.push(flag);
      notify('safety_flags', 'INSERT', flag);
    }

    const setting = db.app_settings.find((s) => s.key === 'alert_thresholds');
    const val = (setting?.value as { min_responses?: number; dissatisfied_pct?: number } | undefined) ?? {};
    const minResponses = Number(val.min_responses ?? 20);
    const minPct = Number(val.dissatisfied_pct ?? 30);

    const mealFeedback = db.student_feedback.filter((f) => String(f.meal_id) === mealId);
    const total = mealFeedback.length;
    if (total === 0) return;

    const dissatisfied = mealFeedback.filter(
      (f) => Number(f.taste) + Number(f.food_quality) + Number(f.quantity) + Number(f.variety) < 12,
    ).length;
    const pct = (dissatisfied * 100) / total;

    if (total >= minResponses && pct >= minPct) {
      const hasOpen = db.admin_alerts.some((a) => String(a.meal_id) === mealId && !a.resolved);
      if (!hasOpen) {
        const alert = applyDefaults('admin_alerts', {
          meal_id: mealId,
          total_responses: total,
          dissatisfied_count: dissatisfied,
          dissatisfied_pct: pct,
          threshold_snapshot: { min_responses: minResponses, dissatisfied_pct: minPct },
          is_demo: isDemo,
        });
        db.admin_alerts.push(alert);
        notify('admin_alerts', 'INSERT', alert);
      }
    }
  };

  type QueryResult = {
    data: MockRow[] | MockRow | null;
    count?: number | null;
    error: { code?: string; message: string } | null;
  };

  const makeQuery = (table: TableName) => {
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: MockRow[] | MockRow | null = null;
    let returnRows = false;
    let single = false;
    let headOnly = false;
    let wantCount = false;
    let limitN: number | null = null;
    const filters: Array<[string, unknown]> = [];
    const orders: Array<[string, boolean]> = [];

    const matches = (row: MockRow) => filters.every(([col, val]) => row[col] === val);

    const sortRows = (rows: MockRow[]) => {
      if (orders.length === 0) return rows;
      return [...rows].sort((a, b) => {
        for (const [col, asc] of orders) {
          const av = a[col];
          const bv = b[col];
          if (av === bv) continue;
          if (av == null) return asc ? 1 : -1;
          if (bv == null) return asc ? -1 : 1;
          const cmp = String(av).localeCompare(String(bv), undefined, { numeric: true });
          if (cmp !== 0) return asc ? cmp : -cmp;
        }
        return 0;
      });
    };

    const execute = (): QueryResult => {
      if (!(table in db)) {
        return { data: single ? null : [], error: null };
      }

      if (op === 'insert') {
        const items = Array.isArray(payload) ? payload : payload ? [payload] : [];
        const inserted: MockRow[] = [];

        for (const raw of items) {
          if (table === 'student_feedback') {
            const meal = db.published_meals.find((m) => m.id === raw.meal_id);
            if (!meal || !meal.is_open) {
              return {
                data: null,
                error: { code: '42501', message: 'row-level security policy violation' },
              };
            }
            const dup = db.student_feedback.some(
              (f) => f.meal_id === raw.meal_id && f.device_hash === raw.device_hash,
            );
            if (dup) {
              return {
                data: null,
                error: { code: '23505', message: 'duplicate key value violates unique constraint' },
              };
            }
          }
          if (table === 'published_meals' && db.published_meals.some((m) => m.meal_code === raw.meal_code)) {
            return {
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint' },
            };
          }

          const row = applyDefaults(table, raw);
          db[table].push(row);
          inserted.push(row);
          notify(table, 'INSERT', row);
          if (table === 'student_feedback') runFeedbackTriggers(row);
        }

        persist();
        if (!returnRows) return { data: null, error: null };
        return { data: single ? (inserted[0] ?? null) : inserted, error: null };
      }

      if (op === 'update') {
        const patch = (payload ?? {}) as MockRow;
        const updated: MockRow[] = [];
        for (let i = 0; i < db[table].length; i++) {
          if (matches(db[table][i])) {
            const next = { ...db[table][i], ...patch };
            db[table][i] = next;
            updated.push(next);
            notify(table, 'UPDATE', next);
          }
        }
        persist();
        if (!returnRows) return { data: null, error: null };
        return { data: single ? (updated[0] ?? null) : updated, error: null };
      }

      if (op === 'delete') {
        const kept: MockRow[] = [];
        const removed: MockRow[] = [];
        for (const row of db[table]) {
          if (matches(row)) removed.push(row);
          else kept.push(row);
        }
        db[table] = kept;
        for (const row of removed) {
          if (table === 'published_meals') {
            db.student_feedback = db.student_feedback.filter((f) => f.meal_id !== row.id);
            db.admin_alerts = db.admin_alerts.filter((a) => a.meal_id !== row.id);
            db.safety_flags = db.safety_flags.filter((f) => f.meal_id !== row.id);
          }
          notify(table, 'DELETE', row);
        }
        persist();
        if (!returnRows) return { data: null, error: null };
        return { data: single ? (removed[0] ?? null) : removed, error: null };
      }

      const matched = sortRows(db[table].filter(matches));
      const count = wantCount ? matched.length : undefined;
      const sliced = limitN !== null ? matched.slice(0, limitN) : matched;
      if (headOnly) return { data: null, count: count ?? null, error: null };
      return {
        data: single ? (sliced[0] ?? null) : sliced,
        ...(wantCount ? { count: count ?? null } : {}),
        error: null,
      };
    };

    const builder = {
      select(_cols?: string, opts?: { count?: string; head?: boolean }) {
        if (op === 'select') {
          if (opts?.count) wantCount = true;
          if (opts?.head) headOnly = true;
        } else {
          returnRows = true;
        }
        return builder;
      },
      insert(rows: MockRow | MockRow[]) {
        op = 'insert';
        payload = rows;
        return builder;
      },
      update(patch: MockRow) {
        op = 'update';
        payload = patch;
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push([col, val]);
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orders.push([col, opts?.ascending !== false]);
        return builder;
      },
      limit(n: number) {
        limitN = n;
        return builder;
      },
      maybeSingle() {
        single = true;
        return Promise.resolve(execute());
      },
      single() {
        single = true;
        return Promise.resolve(execute());
      },
      then<TResult1 = QueryResult, TResult2 = never>(
        onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        return Promise.resolve(execute()).then(onfulfilled, onrejected);
      },
      catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null) {
        return Promise.resolve(execute()).catch(onrejected);
      },
      finally(onfinally?: (() => void) | null) {
        return Promise.resolve(execute()).finally(onfinally);
      },
    };

    return builder;
  };

  const mock = {
    from: (table: TableName) => makeQuery(table),
    channel: () => {
      const channelListeners: ChangeListener[] = [];
      const ch = {
        _listeners: channelListeners,
        on(
          _type: string,
          cfg: { event?: '*' | ChangeEvent; schema?: string; table: string; filter?: string },
          cb: () => void,
        ) {
          channelListeners.push({
            event: cfg.event ?? '*',
            table: cfg.table,
            filter: cfg.filter,
            cb,
          });
          return ch;
        },
        subscribe() {
          for (const l of channelListeners) listeners.add(l);
          return ch;
        },
      };
      return ch;
    },
    removeChannel: (ch: { _listeners?: ChangeListener[] }) => {
      if (ch?._listeners) {
        for (const l of ch._listeners) listeners.delete(l);
      }
      return Promise.resolve('ok');
    },
    auth: {
      async getSession() {
        return { data: { session: currentSession }, error: null };
      },
      onAuthStateChange(cb: AuthCallback) {
        authSubscribers.add(cb);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                authSubscribers.delete(cb);
              },
            },
          },
        };
      },
      async signInWithPassword({ email }: { email: string; password: string }) {
        if (isSupabaseConfigured) {
          return {
            data: { session: null, user: null },
            error: { code: '42501', message: 'Mock authentication is disabled in Live Database mode.' },
          };
        }
        currentSession = { user: { id: 'local-demo-admin', email } };
        try {
          localStorage.setItem(MOCK_AUTH_KEY, JSON.stringify(currentSession));
        } catch {
          /* ignore */
        }
        for (const cb of authSubscribers) cb('SIGNED_IN', currentSession);
        return { data: { session: currentSession, user: currentSession.user }, error: null };
      },
      async signOut() {
        currentSession = null;
        try {
          localStorage.removeItem(MOCK_AUTH_KEY);
        } catch {
          /* ignore */
        }
        for (const cb of authSubscribers) cb('SIGNED_OUT', null);
        return { error: null };
      },
    },
  };

  return mock as unknown as SupabaseClient;
}

export const supabase: SupabaseClient = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!)
  : createMockSupabaseClient();


export interface MenuItem {
  name: string;
  price: number | null;
}

export interface PublishedMeal {
  id: string;
  meal_code: string;
  meal_type: 'breakfast' | 'lunch' | 'dinner';
  meal_date: string;
  title: string;
  items: MenuItem[];
  poshan_score: number | null;
  is_open: boolean;
  is_demo: boolean;
  created_at: string;
}

export interface FeedbackRow {
  id: string;
  meal_id: string;
  taste: number;
  food_quality: number;
  quantity: number;
  variety: number;
  would_choose_again: boolean;
  suggestion: string;
  safety_concern: boolean;
  is_demo: boolean;
  created_at: string;
}

export interface AlertRow {
  id: string;
  meal_id: string;
  kind: 'dissatisfaction';
  total_responses: number;
  dissatisfied_count: number;
  dissatisfied_pct: number;
  threshold_snapshot: { min_responses: number; dissatisfied_pct: number };
  resolved: boolean;
  is_demo: boolean;
  created_at: string;
}

export interface SafetyFlagRow {
  id: string;
  meal_id: string;
  feedback_id: string | null;
  note: string;
  reviewed: boolean;
  is_demo: boolean;
  created_at: string;
}

export interface ActionRow {
  id: string;
  meal_id: string | null;
  alert_id: string | null;
  notes: string;
  action_date: string;
  status: 'pending' | 'under_review' | 'resolved';
  created_at: string;
}

export interface MeasurementRow {
  id: string;
  meal_type: 'breakfast' | 'lunch' | 'dinner';
  meal_date: string;
  period: 'baseline' | 'post';
  poshan_score: number | null;
  protein_g: number | null;
  iron_mg: number | null;
  fibre_g: number | null;
  cost_per_plate: number | null;
  servings_sold: number | null;
  leftover_kg: number | null;
  acceptance_pct: number | null;
  choose_again_pct: number | null;
  dissatisfied_pct: number | null;
  notes: string;
}

export interface Thresholds {
  min_responses: number;
  dissatisfied_pct: number;
}

/* Anonymous device fingerprint, salted per meal, for duplicate protection.
   This is best-effort only: clearing browser storage or switching devices
   produces a new hash. Nothing identifying is stored. */
export function deviceHash(mealCode: string): string {
  let raw = '';
  try {
    const KEY = 'poshanvoice.device';
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(KEY, id);
    }
    raw = id;
  } catch {
    raw = `${Math.random()}-${Date.now()}`;
  }
  const salt = `poshanvoice:${mealCode}`;
  return hashString(`${raw}:${salt}`).toString(16);
}

function hashString(s: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
