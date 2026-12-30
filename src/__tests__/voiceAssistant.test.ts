import { describe, expect, it } from 'vitest';
import {
  clampSpeechRate,
  DEFAULT_SPEECH_PITCH,
  DEFAULT_SPEECH_RATE,
  DEFAULT_SPEECH_VOLUME,
  detectIntent,
  getVoicePreviewText,
  mapSpeechError,
  processAssistantCommand,
  selectBestVoice,
  type AssistantContext,
  type VoiceLike,
} from '@/lib/voiceAssistant';
import { createSampleIngredients } from '@/lib/ingredients';
import { loadMarketPriceStore } from '@/lib/marketPrices';
import { menuScore, STARTING_MENU } from '@/lib/scoring';
import type { WasteDemandLog } from '@/lib/wasteDemand';

function makeCtx(overrides: Partial<AssistantContext> = {}): AssistantContext {
  return {
    menu: [...STARTING_MENU],
    profile: 'mixed',
    weights: 'equal',
    isAuthenticated: false,
    ingredients: createSampleIngredients(),
    approvals: [],
    wasteLogs: [],
    forecastPlans: [],
    lang: 'en-IN',
    ...overrides,
  };
}

describe('Module 7: PoshanPlate Voice Assistant', () => {
  it('detects English, Kannada, and Hindi intents and synonyms accurately', () => {
    expect(detectIntent('Show my current Poshan Score')).toBe('get_score');
    expect(detectIntent('ಪೋಷಣ್ ಸ್ಕೋರ್ ತೋರಿಸಿ')).toBe('get_score');
    expect(detectIntent('मेरा पोषण स्कोर दिखाओ')).toBe('get_score');

    expect(detectIntent('Show protein, iron and fibre information')).toBe('get_nutrients');
    expect(detectIntent('What is the cost of this meal?')).toBe('get_meal_cost');
    expect(detectIntent('Add dosa to the menu')).toBe('add_dish');
    expect(detectIntent('Remove fried rice')).toBe('remove_dish');
    expect(detectIntent('Suggest a healthier alternative')).toBe('suggest_swap');
    expect(detectIntent('Show expensive ingredients')).toBe('expensive_ingredients');
    expect(detectIntent('Which ingredients are low in stock?')).toBe('low_stock');
    expect(detectIntent('What is the price of toor dal?')).toBe('ingredient_price');
    expect(detectIntent('Prepare food for 200 students')).toBe('prepare_servings');
    expect(detectIntent('Open recipes')).toBe('navigate');
    expect(detectIntent('Open swaps')).toBe('navigate');
    expect(detectIntent('Show waste and demand tracker')).toBe('waste_summary');
    expect(detectIntent('Show monthly report')).toBe('monthly_report');
    expect(detectIntent('Tell me a joke about space')).toBe('unknown');
  });

  it('retrieves real modelled score, nutrient averages, and meal cost from Score Engine', () => {
    const ctx = makeCtx();
    const expectedScore = menuScore(ctx.menu, ctx.profile, ctx.weights);

    const scoreRes = processAssistantCommand('Show my current Poshan Score', ctx);
    expect(scoreRes.intent).toBe('get_score');
    expect(scoreRes.dataLabel).toBe('Modelled');
    expect(scoreRes.restricted).toBe(false);
    expect(scoreRes.text).toContain(expectedScore.toFixed(1));

    const nutrRes = processAssistantCommand('Show protein, iron and fibre information', ctx);
    expect(nutrRes.intent).toBe('get_nutrients');
    expect(nutrRes.dataLabel).toBe('Modelled');
    expect(nutrRes.text).toContain('Protein');
    expect(nutrRes.text).toContain('Iron');
    expect(nutrRes.text).toContain('Fibre');

    const costRes = processAssistantCommand('What is the cost of this meal?', ctx);
    expect(costRes.intent).toBe('get_meal_cost');
    expect(costRes.text).toContain('Rs');
  });

  it('strictly blocks unauthenticated users from restricted inventory, price, waste, and report data', () => {
    const unauth = makeCtx({ isAuthenticated: false });
    const cmds = [
      'Show expensive ingredients',
      'Which ingredients are low in stock?',
      'What is the price of toor dal?',
      'Show waste and demand tracker',
      'Show monthly report',
    ];
    for (const cmd of cmds) {
      const res = processAssistantCommand(cmd, unauth);
      expect(res.restricted).toBe(true);
      expect(res.text.toLowerCase()).toContain('administrator sign-in');
      expect(res.text).not.toContain('Rs ');
      expect(res.text).not.toContain('kg');
    }
  });

  it('returns ingredient prices, low stock, and expensive items with honest Sample label for authenticated admins', () => {
    const auth = makeCtx({ isAuthenticated: true });

    const priceRes = processAssistantCommand('What is the price of toor dal?', auth);
    expect(priceRes.restricted).toBe(false);
    expect(priceRes.dataLabel).toBe('Sample');
    expect(priceRes.text.toLowerCase()).toContain('toor dal');
    expect(priceRes.text).toContain('Rs ');

    const lowRes = processAssistantCommand('Which ingredients are low in stock?', auth);
    expect(lowRes.restricted).toBe(false);
    expect(lowRes.bullets?.length ?? 0).toBeGreaterThanOrEqual(1);

    const expRes = processAssistantCommand('Show expensive ingredients', auth);
    expect(expRes.restricted).toBe(false);
    expect(expRes.bullets?.length ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('requires confirmation preview before adding/removing dishes, applying swaps, or saving scaled servings', () => {
    const ctx = makeCtx({ isAuthenticated: false });

    const addRes = processAssistantCommand('Add ragi dosa to the menu', ctx);
    expect(addRes.pendingAction?.type).toBe('add_dish');

    const remRes = processAssistantCommand('Remove fried rice', ctx);
    expect(remRes.pendingAction?.type).toBe('remove_dish');

    const scaleRes = processAssistantCommand('Prepare food for 200 students', ctx);
    expect(scaleRes.pendingAction?.type).toBe('save_recipe_servings');
    expect(scaleRes.text).toContain('200 servings');
    // Unauthenticated users must NOT receive purchase prices or stock counts
    expect(scaleRes.bullets?.join(' ') ?? '').not.toContain('stock');
  });

  it('reports actual waste figures and missing states honestly without inventing data', () => {
    const emptyAuth = makeCtx({ isAuthenticated: true, wasteLogs: [] });
    const missingWaste = processAssistantCommand('Show waste and demand tracker', emptyAuth);
    expect(missingWaste.dataLabel).toBe('Missing');
    expect(missingWaste.text.toLowerCase()).toContain('no actual pilot waste logs');

    const actualLog: WasteDemandLog = {
      id: 'w1',
      date: new Date().toISOString().slice(0, 10),
      mealType: 'lunch',
      recipeId: 'ragimudde',
      recipeName: 'Ragi mudde + horse gram saaru',
      servingsPrepared: 120,
      servingsConsumed: 105,
      discardedFoodKg: 2.2,
      estimatedCostPerServing: 45,
      attendanceCount: 120,
      eventNote: '',
      notes: '',
      source: 'actual',
      createdAt: '',
      updatedAt: '',
    };
    const withWaste = makeCtx({ isAuthenticated: true, wasteLogs: [actualLog] });
    const wasteRes = processAssistantCommand('Show waste and demand tracker', withWaste);
    expect(wasteRes.dataLabel).toBe('Measured');
    expect(wasteRes.text).toContain('2.2 kg');

    const repRes = processAssistantCommand('Show monthly report', withWaste);
    expect(repRes.dataLabel).toBe('Measured');
    expect(repRes.text).toContain('2.2 kg');
  });

  it('handles unknown commands and Web Speech error codes gracefully', () => {
    const unknown = processAssistantCommand('fly me to the moon', makeCtx());
    expect(unknown.intent).toBe('unknown');
    expect(unknown.text).toContain('did not understand');

    expect(mapSpeechError('not-allowed').toLowerCase()).toContain('denied');
    expect(mapSpeechError('audio-capture').toLowerCase()).toContain('microphone');
    expect(mapSpeechError('no-speech').toLowerCase()).toContain('no speech');
    expect(mapSpeechError('network').toLowerCase()).toContain('reach');
  });

  it('selects the most natural English (India) voice, honors user override, clamps rate, and provides preview text', () => {
    expect(DEFAULT_SPEECH_RATE).toBe(0.95);
    expect(DEFAULT_SPEECH_PITCH).toBe(1.0);
    expect(DEFAULT_SPEECH_VOLUME).toBe(1.0);

    expect(clampSpeechRate(0.2)).toBe(0.7);
    expect(clampSpeechRate(2.0)).toBe(1.3);
    expect(clampSpeechRate(0.95)).toBe(0.95);
    expect(clampSpeechRate(NaN)).toBe(0.95);

    const voices: VoiceLike[] = [
      { name: 'eSpeak en-IN', lang: 'en-IN', voiceURI: 'espeak-in', localService: true },
      { name: 'Microsoft Neerja Online (Natural)', lang: 'en-IN', voiceURI: 'ms-neerja', localService: false },
      { name: 'Samantha', lang: 'en-US', voiceURI: 'samantha-us', localService: true },
      { name: 'Google हिन्दी', lang: 'hi-IN', voiceURI: 'g-hi', localService: false },
    ];

    // Prefers natural en-IN voice over robotic eSpeak en-IN and en-US
    expect(selectBestVoice(voices, 'en-IN')?.voiceURI).toBe('ms-neerja');
    // Prefers Hindi voice when Hindi is selected
    expect(selectBestVoice(voices, 'hi-IN')?.voiceURI).toBe('g-hi');
    // Falls back to best natural English India voice when Kannada voice is unavailable
    expect(selectBestVoice(voices, 'kn-IN')?.voiceURI).toBe('ms-neerja');
    // Honors explicit user override
    expect(selectBestVoice(voices, 'en-IN', 'samantha-us')?.voiceURI).toBe('samantha-us');

    expect(getVoicePreviewText('en-IN')).toContain('Poshan Assistant');
    expect(getVoicePreviewText('hi-IN').length).toBeGreaterThan(5);
    expect(getVoicePreviewText('kn-IN').length).toBeGreaterThan(5);
  });

  it('connects dated DoCA market trends, egg prices, and canteen purchase priority to Voice Assistant cleanly', () => {
    expect(detectIntent('Show market price trends')).toBe('market_trend');

    const marketStore = loadMarketPriceStore(null);

    // Unauthenticated requests MUST be blocked from market_trend
    const blocked = processAssistantCommand('Show market price trends', makeCtx({ isAuthenticated: false, marketStore }));
    expect(blocked.restricted).toBe(true);
    expect(blocked.text.toLowerCase()).toContain('administrator sign-in');

    // Authenticated market overview clearly labels Dated Govt Ref (not live) and reports wholesale/retail/egg figures
    const authCtx = makeCtx({ isAuthenticated: true, marketStore });
    const trendRes = processAssistantCommand('Show market price trends', authCtx);
    expect(trendRes.restricted).toBe(false);
    expect(trendRes.intent).toBe('market_trend');
    expect(trendRes.text).toContain('Dated Govt Ref');
    expect(trendRes.text).toContain('wholesale');
    expect(trendRes.text).toContain('retail');
    expect(trendRes.bullets?.some((b) => b.includes('Eggs:'))).toBe(true);

    // Toor dal price with marketStore shows separated Govt Wholesale & Retail bullets + priority canteen purchase
    const dalRes = processAssistantCommand('What is the price of toor dal?', authCtx);
    expect(dalRes.restricted).toBe(false);
    expect(dalRes.bullets?.some((b) => b.includes('Govt Wholesale Ref:') && b.includes('100 Kg'))).toBe(true);
    expect(dalRes.bullets?.some((b) => b.includes('Govt Retail Ref:') && b.includes('1 Kg'))).toBe(true);

    // Egg rate lookup returns 6 dated points & Dated Govt Ref label
    const eggRes = processAssistantCommand('What is the price of eggs?', authCtx);
    expect(eggRes.restricted).toBe(false);
    expect(eggRes.text).toContain('Dated Govt Ref');
    expect(eggRes.bullets).toHaveLength(6);

    // Scaled preparation with marketStore displays batch & per-plate estimate for admins
    const prepRes = processAssistantCommand('Prepare rice sambar for 200 students', authCtx);
    expect(prepRes.intent).toBe('prepare_servings');
    expect(prepRes.text).toContain('200 servings');
    expect(prepRes.bullets?.length ?? 0).toBeGreaterThanOrEqual(2);
  });
});
