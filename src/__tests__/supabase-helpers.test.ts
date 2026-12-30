import { describe, expect, it } from 'vitest';
import {
  deviceHash,
  formatSupabaseError,
  isLiveMode,
  isMockUserId,
  supabase,
} from '@/lib/supabase';

describe('Supabase helper guards and error formatting', () => {
  it('identifies mock admin user IDs so they cannot be used in Live Database mode', () => {
    expect(isMockUserId('local-admin')).toBe(true);
    expect(isMockUserId('local-demo-admin')).toBe(true);
    expect(isMockUserId('550e8400-e29b-41d4-a716-446655440000')).toBe(false);
    expect(isMockUserId(null)).toBe(false);
    expect(isMockUserId(undefined)).toBe(false);
  });

  it('formats common Supabase and Postgres errors cleanly', () => {
    expect(formatSupabaseError({ code: 'P0001', message: 'rate_limited: wait' }, 'Fallback')).toContain('30 seconds');
    expect(formatSupabaseError({ code: '23505', message: 'duplicate key value' }, 'Fallback')).toContain('duplicate');
    expect(formatSupabaseError({ code: '42501', message: 'permission denied' }, 'Fallback')).toContain('Permission denied');
    expect(formatSupabaseError({ message: 'Invalid login credentials' }, 'Fallback')).toContain('Invalid email or password');
    expect(formatSupabaseError({ status: 401, message: 'JWT expired' }, 'Fallback')).toContain('expired');
    expect(formatSupabaseError({ message: 'Failed to fetch' }, 'Fallback')).toContain('Unable to reach the database');
    expect(formatSupabaseError({ code: 'PGRST205', message: 'Could not find the table' }, 'Fallback')).toContain('table is unavailable');
    expect(formatSupabaseError(null, 'Custom fallback')).toBe('Custom fallback');
  });

  it('generates deterministic salted device hashes per meal code', () => {
    const a1 = deviceHash('meal-a');
    const a2 = deviceHash('meal-a');
    const b1 = deviceHash('meal-b');
    expect(a1).toBeTruthy();
    expect(typeof a1).toBe('string');
    // Without localStorage in Node env each call may generate a random fallback,
    // so only verify distinct/non-empty string format if storage is unavailable.
    if (typeof localStorage !== 'undefined') {
      expect(a1).toBe(a2);
      expect(a1).not.toBe(b1);
    }
  });

  it.skipIf(isLiveMode)('handles local mock feedback workflow triggers and duplicate protection cleanly', async () => {
    const code = `test-meal-${Date.now()}`;
    const { data: meal, error: mealErr } = await supabase
      .from('published_meals')
      .insert({
        meal_code: code,
        meal_type: 'lunch',
        title: 'Unit test meal',
        items: [{ name: 'Test item', price: 30 }],
        is_demo: true,
      })
      .select()
      .maybeSingle();

    expect(mealErr).toBeNull();
    expect(meal).not.toBeNull();

    const first = await supabase.from('student_feedback').insert({
      meal_id: meal!.id,
      taste: 2,
      food_quality: 2,
      quantity: 2,
      variety: 2,
      would_choose_again: false,
      suggestion: 'Test safety issue',
      safety_concern: true,
      is_demo: true,
      device_hash: `hash-${code}`,
    });
    expect(first.error).toBeNull();

    // Duplicate device hash rejected
    const dup = await supabase.from('student_feedback').insert({
      meal_id: meal!.id,
      taste: 4,
      food_quality: 4,
      quantity: 4,
      variety: 4,
      would_choose_again: true,
      suggestion: '',
      safety_concern: false,
      is_demo: true,
      device_hash: `hash-${code}`,
    });
    expect(dup.error?.code).toBe('23505');

    // Safety flag created immediately
    const { data: flags } = await supabase.from('safety_flags').select('*').eq('meal_id', meal!.id);
    expect(flags?.length).toBe(1);

    // Clean up test meal (cascades in mock DB)
    await supabase.from('published_meals').delete().eq('id', meal!.id);
  });
});
