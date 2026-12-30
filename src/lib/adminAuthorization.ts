import { isLiveMode, isMockUserId, supabase } from '@/lib/supabase';

export type AdminSession = { userId: string; email: string };
type UserIdentity = { id: string; email?: string | null };
export type AdminAuthorizationState = { session: AdminSession | null; error: string | null; loading: boolean };

export async function authorizeAdmin(user: UserIdentity | null | undefined): Promise<AdminAuthorizationState> {
  if (!user) return { session: null, error: null, loading: false };
  if (!isLiveMode) return isMockUserId(user.id)
    ? { session: { userId: user.id, email: user.email ?? '' }, error: null, loading: false }
    : { session: null, error: 'Invalid local demonstration session.', loading: false };
  if (isMockUserId(user.id)) return { session: null, error: 'Invalid live administrator session.', loading: false };
  try {
    const { data, error } = await supabase.rpc('is_admin');
    if (error) return { session: null, error: 'Administrator verification unavailable. The reviewed membership migration must be applied before live administration.', loading: false };
    if (data !== true) return { session: null, error: 'This account is not an authorized canteen administrator.', loading: false };
    return { session: { userId: user.id, email: user.email ?? '' }, error: null, loading: false };
  } catch {
    return { session: null, error: 'Unable to verify administrator membership. Please retry.', loading: false };
  }
}

/** Revalidate on session changes, ignoring stale asynchronous responses. Network calls
 * run outside the auth callback to avoid locking the Supabase auth client. */
export function watchAdminAuthorization(onState: (state: AdminAuthorizationState) => void): () => void {
  let active = true;
  let generation = 0;
  const verify = (user: UserIdentity | null | undefined) => {
    const ticket = ++generation;
    if (!active) return;
    onState({ session: null, loading: Boolean(user), error: null });
    setTimeout(() => {
      if (!active || ticket !== generation) return;
      void authorizeAdmin(user).then(state => {
        if (active && ticket === generation) onState(state);
      });
    }, 0);
  };
  const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => verify(session?.user));
  const initial = generation;
  void supabase.auth.getSession().then(({ data, error }) => {
    if (!active || generation !== initial) return;
    if (error) onState({ session: null, loading: false, error: 'Could not verify sign-in.' });
    else verify(data.session?.user);
  }).catch(() => { if (active && generation === initial) onState({ session: null, loading: false, error: 'Could not reach authentication service.' }); });
  return () => { active = false; generation++; sub.subscription.unsubscribe(); };
}
