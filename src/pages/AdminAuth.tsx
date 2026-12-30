import { useEffect, useState, type ReactNode } from 'react';
import { LogIn, LogOut, KeyRound, Database, FlaskConical } from 'lucide-react';
import { supabase, isLiveMode, formatSupabaseError } from '@/lib/supabase';
import { watchAdminAuthorization } from '@/lib/adminAuthorization';
import { Spinner, Banner } from '@/components/ui';

interface Props {
  children: (session: { userId: string; email: string }) => ReactNode;
}

/** Administrator gate: Supabase email/password sign-in. Live users must have explicit administrator membership. */
export function AdminAuth({ children }: Props) {
  const [session, setSession] = useState<{ userId: string; email: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => watchAdminAuthorization(state => {
    setSession(state.session);
    setLoading(state.loading);
    setError(state.error);
  }), []);

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error: authErr } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (authErr) {
      setError(formatSupabaseError(authErr, 'Could not sign in. Check the email and password.'));
      return;
    }
  };

  const signOut = async () => {
    const { error: outErr } = await supabase.auth.signOut();
    if (outErr) {
      setError(formatSupabaseError(outErr, 'Could not sign out. Please try again.'));
    }
  };

  if (loading) return <Spinner label="Checking sign-in…" />;

  if (!session) {
    return (
      <div className="max-w-md mx-auto mt-8">
        <form onSubmit={signIn} className="pp-card overflow-hidden flex flex-col">
          <div className="pp-hero-forest px-6 py-5 text-white flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <span
                className="w-8 h-8 rounded-full shrink-0 ring-2 ring-white/40 shadow-sm"
                aria-hidden="true"
                style={{ background: 'radial-gradient(circle at 50% 50%, #fcf9f2 0 30%, #e0a21b 31% 55%, #2f6b3f 56%)' }}
              />
              <div>
                <h2 className="font-display text-lg font-extrabold tracking-tight text-white flex items-center gap-1.5">
                  <KeyRound size={16} className="text-turm-300" /> Administrator sign-in
                </h2>
                <p className="text-[11px] text-white/80">PoshanPlate 2.0 canteen management</p>
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                isLiveMode ? 'bg-white/15 text-white border border-white/25' : 'bg-turm-400/20 text-turm-100 border border-turm-300/35'
              }`}
            >
              {isLiveMode ? <Database size={12} /> : <FlaskConical size={12} />}
              {isLiveMode ? 'Live Supabase Auth' : 'Local Demo Auth'}
            </span>
          </div>
          <div className="p-6 flex flex-col gap-4">
          {!isLiveMode && (
            <Banner tone="warn">
              <b>Local demo mode.</b> Live Supabase credentials are not configured, so sign-in only unlocks browser-local demo storage and cannot access any live database.
            </Banner>
          )}
          <p className="pp-fine">
            Administrator tools (PoshanVoice and Pilot dashboard) are restricted to authorized canteen accounts. Students do not need an account — they use the QR feedback link.
          </p>
          <label>
            <span className="pp-label">Email</span>
            <input className="pp-input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@alliance.edu.in" />
          </label>
          <label>
            <span className="pp-label">Password</span>
            <input className="pp-input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
          </label>
          {error && <p className="text-xs font-semibold text-clay-500 bg-clay-50 border border-clay-200 rounded-xl px-3 py-2">{error}</p>}
          <button type="submit" className="pp-btn" disabled={busy}>{busy ? 'Signing in…' : isLiveMode ? 'Sign in' : 'Enter local demo mode'}</button>
          <p className="pp-fine">
            {isLiveMode
              ? 'Live administrators require an approved Supabase Auth account and explicit admin_users membership.'
              : 'Mock authentication is strictly isolated to local demo mode and disabled whenever Live Database mode is active.'}
          </p>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
        <p className="pp-fine flex items-center gap-2 flex-wrap">
          <span>Signed in as <b>{session.email}</b></span>
          <span className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full ${isLiveMode ? 'bg-leaf-100 text-leaf-700' : 'bg-turm-100 text-turm-700'}`}>
            {isLiveMode ? 'Live DB' : 'Local demo'}
          </span>
        </p>
        <button type="button" className="pp-btn-ghost !min-h-[38px] text-xs px-3" onClick={signOut}>
          <LogOut size={14} /> Sign out
        </button>
      </div>
      {error && <p className="text-xs font-semibold text-clay-500 bg-clay-50 border border-clay-200 rounded-xl px-3 py-2 mb-4">{error}</p>}
      {children(session)}
    </div>
  );
}

export function SignInIcon() {
  return <LogIn size={16} />;
}
