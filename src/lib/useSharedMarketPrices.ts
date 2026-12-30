import { useEffect, useState } from 'react';
import { createInitialMarketPriceStore, loadMarketPriceStore, loadMarketPriceStoreFromSupabase } from './marketPrices';
import { isLiveMode } from './supabase';

/** Do not load confidential shared records until administrator access is verified. */
export function useSharedMarketPrices(enabled = true) {
  const [publicStore] = useState(createInitialMarketPriceStore);
  const [store, setStore] = useState(() => enabled ? loadMarketPriceStore() : createInitialMarketPriceStore());
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(isLiveMode && enabled);
  useEffect(() => {
    let active = true;
    setError(null);
    if (!enabled) {
      setStore(createInitialMarketPriceStore());
      setLoading(false);
    } else if (!isLiveMode) {
      setStore(loadMarketPriceStore());
      setLoading(false);
    } else {
      setLoading(true);
      loadMarketPriceStoreFromSupabase().then(next => {
        if (active) setStore(next);
      }).catch((e: unknown) => {
        if (active) {
          setStore(createInitialMarketPriceStore());
          setError(e instanceof Error ? e.message : 'Shared market prices unavailable.');
        }
      }).finally(() => { if (active) setLoading(false); });
    }
    return () => { active = false; };
  }, [enabled]);
  return { store: enabled ? store : publicStore, setStore, error: enabled ? error : null, loading };
}
