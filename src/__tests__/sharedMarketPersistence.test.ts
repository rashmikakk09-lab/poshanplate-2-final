import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createInitialMarketPriceStore, importDocaRecordsToSupabase, saveMarketPriceStoreToSupabase, loadMarketPriceStoreFromSupabase } from '@/lib/marketPrices';

type Write = { table: string; rows: Record<string, unknown>[]; options: { onConflict: string; ignoreDuplicates: boolean } };
function clientWithWrites(failTable?: string) {
  const writes: Write[] = [];
  const client = { from(table: string) { return {
    upsert(rows: Record<string, unknown>[], options: Write['options']) {
      writes.push({ table, rows, options });
      return Promise.resolve({ error: table === failTable ? { message: 'Write rejected' } : null });
    },
    select() { return Promise.resolve({ data: [], error: null }); },
  }; } } as unknown as SupabaseClient;
  return { client, writes };
}

describe('shared market persistence against deployed schema', () => {
  it('imports 382 commodities, 382 history rows and six correctly attributed eggs without overwriting existing rows', async () => {
    const { client, writes } = clientWithWrites();
    await importDocaRecordsToSupabase(client);
    expect(writes.map(w => [w.table,w.rows.length])).toEqual([
      ['market_price_records',382], ['market_price_history',382], ['egg_price_records',6],
    ]);
    for (const w of writes) {
      expect(w.options.ignoreDuplicates).toBe(true);
      expect(w.options.onConflict).not.toContain(' ');
      expect(w.rows.every(r => !('id' in r) && !('source_url' in r))).toBe(true);
    }
    expect(writes[2].rows.every(r => r.source_name === 'doca_pms')).toBe(true);
    expect(writes[1].rows.every(r => String(r.record_key).split('::').length === 5)).toBe(true);
  });
  it('does not upload bundled data when only a mapping changes', async () => {
    const {client,writes} = clientWithWrites();
    const prev = createInitialMarketPriceStore();
    const next = {...prev, mappings: prev.mappings.map((m,i) => i === 0 ? {...m,verified:!m.verified} : m)};
    await saveMarketPriceStoreToSupabase(next,client,prev);
    expect(writes.map(w => [w.table,w.rows.length])).toEqual([['commodity_ingredient_mappings',1]]);
    expect(writes[0].rows[0]).not.toHaveProperty('commodity_aliases');
  });
  it('propagates a failed remote write rather than reporting success', async () => {
    const {client} = clientWithWrites('market_price_history');
    await expect(importDocaRecordsToSupabase(client)).rejects.toThrow();
  });
  it('an empty database still shows dated references without automatically writing them', async () => {
    const {client,writes} = clientWithWrites();
    const result = await loadMarketPriceStoreFromSupabase(client);
    expect(result.records).toHaveLength(382);
    expect(result.eggRecords).toHaveLength(6);
    expect(writes).toHaveLength(0);
  });
});
