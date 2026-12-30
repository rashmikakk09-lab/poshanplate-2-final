import { watchAdminAuthorization } from '@/lib/adminAuthorization';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  Lock,
  Mic,
  MicOff,
  Play,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ingredientRepository, type IngredientRecord } from '@/lib/ingredients';
import type { Dish, Profile, WeightSet } from '@/lib/scoring';
import { loadSubstitutionStore } from '@/lib/substitutions';
import { loadNutritionDatasetStore } from '@/lib/nutritionDataset';
import { useSharedMarketPrices } from '@/lib/useSharedMarketPrices';
import { applyApprovedServingsToRecipeCards, loadWasteDemandStore } from '@/lib/wasteDemand';
import {
  ASSISTANT_LANGUAGES,
  clampSpeechRate,
  DEFAULT_SPEECH_PITCH,
  DEFAULT_SPEECH_RATE,
  DEFAULT_SPEECH_VOLUME,
  detectSpeechSupport,
  getVoicePreviewText,
  mapSpeechError,
  processAssistantCommand,
  selectBestVoice,
  type AssistantDataLabel,
  type AssistantLang,
  type AssistantResponse,
  type AssistantTabTarget,
  type PendingAssistantAction,
} from '@/lib/voiceAssistant';
import { Modal } from '@/components/ui';

type VoicePhase = 'idle' | 'listening' | 'processing' | 'speaking' | 'error';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

const DATA_BADGE: Record<AssistantDataLabel, string> = {
  Measured: 'bg-leaf-100 text-leaf-700',
  Modelled: 'bg-turm-100 text-turm-700',
  Sample: 'bg-clay-50 text-clay-500 border border-clay-200',
  Mixed: 'bg-turm-50 text-turm-700 border border-turm-200',
  Missing: 'bg-sand text-ink-soft',
  System: 'bg-sand text-ink-soft',
};

/**
 * Round 3 Module 7: Refined PoshanPlate Voice Assistant modal.
 * Separate from PoshanVoice (student QR feedback).
 */
export function PoshanAssistant({
  onClose,
  menu,
  setMenu,
  profile,
  weights,
  onNavigate,
}: {
  onClose: () => void;
  menu: Dish[];
  setMenu: (next: Dish[]) => void;
  profile: Profile;
  weights: WeightSet;
  onNavigate?: (tab: AssistantTabTarget) => void;
}) {
  const support = useMemo(() => detectSpeechSupport(), []);
  const [lang, setLang] = useState<AssistantLang>('en-IN');
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);

  // Voice selection & tuning
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedVoiceURI, setSelectedVoiceURI] = useState<string>('');
  const [speechRate, setSpeechRate] = useState<number>(DEFAULT_SPEECH_RATE);

  // Transcript & command state (in-memory only — never saved)
  const [interimTranscript, setInterimTranscript] = useState('');
  const [finalTranscript, setFinalTranscript] = useState('');
  const [typedCommand, setTypedCommand] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [response, setResponse] = useState<AssistantResponse | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAssistantAction | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [ingredients, setIngredients] = useState<IngredientRecord[]>([]);

  // Imperative refs preventing duplicate execution, feedback loops, and stale callbacks
  const recRef = useRef<BrowserSpeechRecognition | null>(null);
  const isSpeakingRef = useRef(false);
  const finalSubmittedRef = useRef(false);
  const latestInterimRef = useRef('');
  const utteranceTokenRef = useRef(0);
  const processingTimerRef = useRef<number | null>(null);

  const langCfg = useMemo(
    () => ASSISTANT_LANGUAGES.find((l) => l.code === lang) ?? ASSISTANT_LANGUAGES[0],
    [lang],
  );

  // Keep fresh references to reactive props so SpeechRecognition callbacks never use stale state
  const { store: sharedMarket, error: marketError } = useSharedMarketPrices(isAuthenticated);
  const contextRef = useRef({ menu, profile, weights, isAuthenticated, ingredients, lang, autoSpeak, sharedMarket, marketError });
  contextRef.current = { menu, profile, weights, isAuthenticated, ingredients, lang, autoSpeak, sharedMarket, marketError };

  const activeVoice = useMemo(
    () => selectBestVoice(voices, lang, selectedVoiceURI || null),
    [voices, lang, selectedVoiceURI],
  );
  const activeVoiceRef = useRef<SpeechSynthesisVoice | null>(activeVoice);
  activeVoiceRef.current = activeVoice;
  const speechRateRef = useRef(speechRate);
  speechRateRef.current = speechRate;

  // Load device voices via getVoices() + voiceschanged
  useEffect(() => {
    if (!support.synthesisSupported) return;
    const synth = window.speechSynthesis;
    const loadVoices = () => {
      try {
        const list = synth.getVoices();
        if (list.length > 0) setVoices([...list]);
      } catch {
        /* ignore browser voice enumeration error */
      }
    };
    loadVoices();
    synth.addEventListener?.('voiceschanged', loadVoices);
    return () => {
      synth.removeEventListener?.('voiceschanged', loadVoices);
    };
  }, [support.synthesisSupported]);

  // Respect live admin authentication strictly
  useEffect(() => watchAdminAuthorization(state => setIsAuthenticated(Boolean(state.session))), []);

  // Load local ingredients only when authenticated
  useEffect(() => {
    if (!isAuthenticated) {
      setIngredients([]);
      return;
    }
    let alive = true;
    ingredientRepository
      .list()
      .then((rows) => {
        if (alive) setIngredients(rows);
      })
      .catch(() => {
        if (alive) setIngredients([]);
      });
    return () => {
      alive = false;
    };
  }, [isAuthenticated]);

  const stopRecognition = useCallback((abort = false) => {
    const rec = recRef.current;
    recRef.current = null;
    if (!rec) return;
    rec.onstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      if (abort) rec.abort();
      else rec.stop();
    } catch {
      /* ignore already stopped */
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    utteranceTokenRef.current += 1;
    isSpeakingRef.current = false;
    try {
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    } catch {
      /* ignore */
    }
    setPhase((prev) => (prev === 'speaking' ? 'idle' : prev));
  }, []);

  // Full cleanup on close/unmount
  useEffect(() => {
    return () => {
      if (processingTimerRef.current !== null) {
        window.clearTimeout(processingTimerRef.current);
      }
      stopRecognition(true);
      stopSpeaking();
    };
  }, [stopRecognition, stopSpeaking]);

  // Imperative speech output — never called from a rerendering effect
  const speakText = useCallback(
    (text: string, overrideLang?: AssistantLang) => {
      if (!support.synthesisSupported || !text.trim()) return;

      // Always shut down the microphone BEFORE speaking to prevent echo / self-recognition
      stopRecognition(true);

      // Cancel any prior utterance and invalidate stale callbacks
      const token = utteranceTokenRef.current + 1;
      utteranceTokenRef.current = token;
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* ignore */
      }

      try {
        const utter = new SpeechSynthesisUtterance(text);
        const voice = activeVoiceRef.current;
        if (voice) {
          utter.voice = voice;
          utter.lang = voice.lang || overrideLang || contextRef.current.lang;
        } else {
          utter.lang = overrideLang || contextRef.current.lang;
        }
        utter.rate = clampSpeechRate(speechRateRef.current);
        utter.pitch = DEFAULT_SPEECH_PITCH;
        utter.volume = DEFAULT_SPEECH_VOLUME;

        utter.onstart = () => {
          if (utteranceTokenRef.current !== token) return;
          isSpeakingRef.current = true;
          setPhase('speaking');
        };
        utter.onend = () => {
          if (utteranceTokenRef.current !== token) return;
          isSpeakingRef.current = false;
          setPhase((prev) => (prev === 'speaking' ? 'idle' : prev));
        };
        utter.onerror = () => {
          if (utteranceTokenRef.current !== token) return;
          isSpeakingRef.current = false;
          setPhase((prev) => (prev === 'speaking' ? 'idle' : prev));
        };

        isSpeakingRef.current = true;
        setPhase('speaking');
        window.speechSynthesis.speak(utter);
      } catch {
        isSpeakingRef.current = false;
        setPhase('idle');
      }
    },
    [support.synthesisSupported, stopRecognition],
  );

  // Execute a command once, show response immediately, and speak response if enabled
  const runCommand = useCallback(
    (raw: string) => {
      const clean = raw.trim();
      if (!clean) return;

      // Close active mic so assistant never hears its own reply
      stopRecognition(true);

      setInterimTranscript('');
      setFinalTranscript(clean);
      setStatusMessage(null);
      setPhase('processing');

      const ctx = contextRef.current;
      const subStore = loadSubstitutionStore();
      const wdStore = loadWasteDemandStore();

      const res = processAssistantCommand(clean, {
        menu: ctx.menu,
        profile: ctx.profile,
        weights: ctx.weights,
        isAuthenticated: ctx.isAuthenticated,
        ingredients: ctx.isAuthenticated ? ctx.ingredients : [],
        approvals: ctx.isAuthenticated ? subStore.approvals : [],
        wasteLogs: ctx.isAuthenticated ? wdStore.logs : [],
        forecastPlans: ctx.isAuthenticated ? wdStore.plans : [],
        nutritionStore: ctx.isAuthenticated ? loadNutritionDatasetStore() : null,
        marketStore: ctx.isAuthenticated && !ctx.marketError ? ctx.sharedMarket : null,
        lang: ctx.lang,
      });

      setResponse(res);
      setPendingAction(res.pendingAction ?? null);

      if (processingTimerRef.current !== null) {
        window.clearTimeout(processingTimerRef.current);
      }
      processingTimerRef.current = window.setTimeout(() => {
        if (ctx.autoSpeak && support.synthesisSupported) {
          speakText(res.speechText, ctx.lang);
        } else {
          setPhase('idle');
        }
      }, 60);
    },
    [stopRecognition, speakText, support.synthesisSupported],
  );

  const startListening = () => {
    if (!support.recognitionSupported) {
      setPhase('error');
      setStatusMessage('Speech recognition is not supported in this browser (try Chrome or Edge). You can still use the typed command box below.');
      return;
    }

    // Cancel any ongoing speech before opening microphone
    stopSpeaking();
    stopRecognition(true);

    const w = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return;

    finalSubmittedRef.current = false;
    latestInterimRef.current = '';
    setInterimTranscript('');
    setStatusMessage(null);

    try {
      const rec = new Ctor();
      rec.lang = lang;
      rec.continuous = false; // single-command capture
      rec.interimResults = true; // live transcript while speaking
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        setPhase('listening');
      };

      rec.onresult = (event) => {
        // Ignore any stray audio while assistant is speaking
        if (isSpeakingRef.current || finalSubmittedRef.current) return;

        let interim = '';
        let finalText = '';
        for (let i = 0; i < event.results.length; i++) {
          const result = event.results[i];
          const text = result?.[0]?.transcript ?? '';
          if (result.isFinal) finalText += text + ' ';
          else interim += text;
        }

        const cleanInterim = interim.trim();
        const cleanFinal = finalText.trim();
        latestInterimRef.current = cleanFinal || cleanInterim;
        setInterimTranscript(cleanFinal || cleanInterim);

        // Automatically execute once final transcript arrives — no manual Send required
        if (cleanFinal) {
          finalSubmittedRef.current = true;
          runCommand(cleanFinal);
        }
      };

      rec.onerror = (event) => {
        if (event.error === 'aborted' && finalSubmittedRef.current) return;
        setStatusMessage(mapSpeechError(event.error));
        setPhase(event.error === 'aborted' ? 'idle' : 'error');
        recRef.current = null;
      };

      rec.onend = () => {
        recRef.current = null;
        // Fallback: if browser ended session with interim text only (no isFinal flag), submit it once
        if (!finalSubmittedRef.current && latestInterimRef.current.trim()) {
          finalSubmittedRef.current = true;
          runCommand(latestInterimRef.current);
          return;
        }
        setPhase((prev) => (prev === 'listening' ? 'idle' : prev));
      };

      recRef.current = rec;
      setPhase('listening');
      rec.start();
    } catch {
      recRef.current = null;
      setPhase('error');
      setStatusMessage('Could not start microphone listening. Check permissions or type your command below.');
    }
  };

  const stopListeningOrSpeaking = () => {
    stopRecognition(true);
    stopSpeaking();
    setInterimTranscript('');
    setPhase('idle');
  };

  const confirmPendingAction = () => {
    if (!pendingAction) return;
    let reply: AssistantResponse | null = null;
    if (pendingAction.type === 'add_dish') {
      setMenu([...menu, pendingAction.dish]);
      reply = {
        intent: 'add_dish',
        dataLabel: 'Modelled',
        restricted: false,
        text: `Added "${pendingAction.dish.name}" to your menu.`,
        speechText: `Added ${pendingAction.dish.name} to your menu.`,
      };
    } else if (pendingAction.type === 'remove_dish') {
      setMenu(menu.filter((_, idx) => idx !== pendingAction.dishIndex));
      reply = {
        intent: 'remove_dish',
        dataLabel: 'Modelled',
        restricted: false,
        text: `Removed "${pendingAction.dishName}" from your menu.`,
        speechText: `Removed ${pendingAction.dishName} from your menu.`,
      };
    } else if (pendingAction.type === 'apply_menu_plan') {
      setMenu(pendingAction.nextMenu);
      reply = {
        intent: 'suggest_swap',
        dataLabel: 'Modelled',
        restricted: false,
        text: `Applied swap plan. New modelled Poshan Score: ${pendingAction.nextScore.toFixed(1)} / 100.`,
        speechText: `Applied swap plan. New modelled score is ${Math.round(pendingAction.nextScore)}.`,
      };
    } else if (pendingAction.type === 'save_recipe_servings') {
      applyApprovedServingsToRecipeCards(pendingAction.recipeId, pendingAction.servings);
      reply = {
        intent: 'prepare_servings',
        dataLabel: 'Modelled',
        restricted: false,
        navigateTo: 'bank',
        text: `Saved ${pendingAction.servings} servings for "${pendingAction.recipeName}" in Smart Recipe Cards.`,
        speechText: `Saved ${pendingAction.servings} servings for ${pendingAction.recipeName} in Recipe Cards.`,
      };
    }
    setPendingAction(null);
    if (reply) {
      setResponse(reply);
      if (autoSpeak && support.synthesisSupported) speakText(reply.speechText, lang);
    }
  };

  const cancelPendingAction = () => {
    setPendingAction(null);
    setStatusMessage('Action cancelled — no changes were applied.');
  };

  const handleNavigate = (target: AssistantTabTarget) => {
    stopRecognition(true);
    stopSpeaking();
    onClose();
    if (onNavigate) onNavigate(target);
    else window.location.hash = target === 'plan' ? '#/' : `#/${target}`;
  };

  // Filtered voice options (regional + English fallback first)
  const voiceChoices = useMemo(() => {
    const tPrefix = lang.split('-')[0].toLowerCase();
    const relevant = voices.filter((v) => {
      const vl = v.lang.toLowerCase();
      return vl.startsWith(tPrefix) || vl.startsWith('en');
    });
    return relevant.length > 0 ? relevant : voices;
  }, [voices, lang]);

  const statusLabel =
    phase === 'listening'
      ? `Listening (${langCfg.label})…`
      : phase === 'processing'
        ? 'Processing command…'
        : phase === 'speaking'
          ? 'Speaking response…'
          : support.recognitionSupported
            ? 'Tap microphone to speak'
            : 'Voice input unavailable — use typed box';

  return (
    <Modal title="Poshan Assistant (Voice & Commands)" onClose={onClose}>
      <div className="flex flex-col gap-3.5">
        {/* Language, Voice Settings toggle & Auth status */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5" role="group" aria-label="Voice language">
            {ASSISTANT_LANGUAGES.map((opt) => (
              <button
                key={opt.code}
                type="button"
                onClick={() => {
                  setLang(opt.code);
                  setSelectedVoiceURI(''); // auto-select best voice for new language
                }}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition ${
                  lang === opt.code
                    ? 'bg-leaf-600 text-white border-leaf-600'
                    : 'bg-white text-ink-soft border-line hover:border-leaf-300'
                }`}
              >
                {opt.shortLabel}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            {support.synthesisSupported && (
              <button
                type="button"
                onClick={() => setShowVoiceSettings(!showVoiceSettings)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border transition ${
                  showVoiceSettings ? 'bg-leaf-50 border-leaf-300 text-leaf-700' : 'bg-white border-line text-ink-soft hover:border-leaf-300'
                }`}
                aria-expanded={showVoiceSettings}
              >
                <SlidersHorizontal size={12} /> Voice
              </button>
            )}
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full ${
                isAuthenticated ? 'bg-leaf-100 text-leaf-700' : 'bg-sand text-ink-soft'
              }`}
            >
              <Lock size={11} />
              {isAuthenticated ? 'Admin' : 'Public'}
            </span>
          </div>
        </div>

        {/* Voice output tuning drawer */}
        {showVoiceSettings && support.synthesisSupported && (
          <div className="rounded-xl border border-line/90 bg-warm/80 p-3 flex flex-col gap-2.5 text-xs">
            <label>
              <span className="pp-label !mb-1">Spoken voice (defaults to clearest natural English India voice)</span>
              <select
                className="pp-input !min-h-[38px] !py-1 text-xs"
                value={selectedVoiceURI || activeVoice?.voiceURI || ''}
                onChange={(e) => setSelectedVoiceURI(e.target.value)}
                aria-label="Select spoken voice"
              >
                {voiceChoices.length === 0 ? (
                  <option value="">Default browser voice</option>
                ) : (
                  voiceChoices.map((v) => (
                    <option key={v.voiceURI} value={v.voiceURI}>
                      {v.name} ({v.lang})
                    </option>
                  ))
                )}
              </select>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex-1 min-w-[160px]">
                <span className="pp-label !mb-0.5">Speech rate: {speechRate.toFixed(2)}×</span>
                <input
                  type="range"
                  min={0.7}
                  max={1.3}
                  step={0.05}
                  value={speechRate}
                  onChange={(e) => setSpeechRate(clampSpeechRate(Number(e.target.value)))}
                  className="w-full accent-leaf-600"
                  aria-label="Adjust speech rate"
                />
              </label>

              <button
                type="button"
                onClick={() => speakText(getVoicePreviewText(lang), lang)}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg bg-leaf-600 text-white font-bold text-xs hover:bg-leaf-700 transition shrink-0"
              >
                <Play size={12} /> Preview voice
              </button>
            </div>
            <p className="pp-fine">Pitch 1.0 · Volume 1.0 · Auto-select prefers natural voices available on your device.</p>
          </div>
        )}

        {/* Microphone & Live Status Center */}
        <div className="rounded-2xl bg-warm/80 border border-line/90 p-4 flex flex-col items-center gap-2.5 text-center shadow-[inset_0_1px_0_rgba(255,255,255,0.65)]">
          <button
            type="button"
            onClick={phase === 'listening' || phase === 'speaking' ? stopListeningOrSpeaking : startListening}
            aria-label={phase === 'listening' ? 'Stop listening' : phase === 'speaking' ? 'Stop speaking' : 'Start listening'}
            className={`h-16 w-16 rounded-full flex items-center justify-center shadow-pop transition active:scale-95 ${
              phase === 'listening'
                ? 'bg-clay-500 text-white ring-4 ring-clay-200 animate-pulse'
                : phase === 'speaking'
                  ? 'bg-turm-500 text-white ring-4 ring-turm-200'
                  : phase === 'processing'
                    ? 'bg-leaf-500 text-white'
                    : support.recognitionSupported
                      ? 'bg-leaf-600 text-white hover:bg-leaf-700'
                      : 'bg-sand text-ink-soft'
            }`}
          >
            {phase === 'listening' ? (
              <MicOff size={26} />
            ) : phase === 'speaking' ? (
              <VolumeX size={26} />
            ) : phase === 'processing' ? (
              <Loader2 size={26} className="animate-spin" />
            ) : (
              <Mic size={26} />
            )}
          </button>

          <div className="w-full">
            <p className="text-sm font-bold text-ink" role="status" aria-live="polite">
              {statusLabel}
            </p>
            {phase === 'listening' && interimTranscript && (
              <p className="mt-1.5 rounded-lg bg-white border border-leaf-200 px-3 py-1.5 text-xs font-medium text-ink">
                “{interimTranscript}”
              </p>
            )}
            <p className="pp-fine mt-1">
              Auto-runs when you finish speaking. Audio is never saved by PoshanPlate; browser speech services may process audio remotely.
            </p>
          </div>
        </div>

        {/* Typed-command fallback */}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            runCommand(typedCommand);
            setTypedCommand('');
          }}
        >
          <input
            className="pp-input text-sm"
            value={typedCommand}
            onChange={(e) => setTypedCommand(e.target.value)}
            placeholder={langCfg.placeholder}
            aria-label="Type a command for Poshan Assistant"
          />
          <button type="submit" className="pp-btn px-4 shrink-0" disabled={!typedCommand.trim()} aria-label="Send command">
            <Send size={16} />
          </button>
        </form>

        {/* Status / error banner */}
        {statusMessage && (
          <div className="rounded-xl bg-turm-50 border border-turm-200 px-3 py-2 text-xs text-ink" role="status">
            {statusMessage}
          </div>
        )}

        {/* Final recognised transcript */}
        {finalTranscript && (
          <div className="text-xs text-ink-soft">
            <span className="font-bold text-ink">Command:</span> “{finalTranscript}”
          </div>
        )}

        {/* Response card */}
        {response && (
          <div className={`rounded-2xl border p-4 flex flex-col gap-2.5 ${response.restricted ? 'bg-clay-50/60 border-clay-200' : 'bg-white border-leaf-200'}`}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {response.restricted && <ShieldAlert size={15} className="text-clay-500" />}
                <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${DATA_BADGE[response.dataLabel]}`}>
                  {response.dataLabel}
                </span>
              </div>

              {support.synthesisSupported && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => (phase === 'speaking' ? stopSpeaking() : speakText(response.speechText, lang))}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold bg-sand text-ink-soft hover:text-ink"
                  >
                    {phase === 'speaking' ? <VolumeX size={13} /> : <Volume2 size={13} />}
                    {phase === 'speaking' ? 'Stop' : 'Speak'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAutoSpeak(!autoSpeak)}
                    className={`px-2 py-1 rounded-lg text-[10px] font-bold ${autoSpeak ? 'bg-leaf-100 text-leaf-700' : 'bg-sand text-ink-soft'}`}
                    title="Toggle automatic spoken responses"
                  >
                    Auto {autoSpeak ? 'ON' : 'OFF'}
                  </button>
                </div>
              )}
            </div>

            <p className="text-sm text-ink leading-relaxed">{response.text}</p>

            {response.bullets && response.bullets.length > 0 && (
              <ul className="list-disc pl-4 space-y-0.5 text-xs text-ink-soft">
                {response.bullets.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            )}

            {response.navigateTo && (
              <button
                type="button"
                className="pp-btn-ghost !min-h-[38px] text-xs self-start"
                onClick={() => handleNavigate(response.navigateTo!)}
              >
                Open section <ArrowRight size={14} />
              </button>
            )}
          </div>
        )}

        {/* Confirmation preview for state-changing commands */}
        {pendingAction && (
          <div className="rounded-2xl border-2 border-leaf-500 bg-leaf-50 p-4 flex flex-col gap-2">
            <p className="text-xs font-extrabold uppercase tracking-wide text-leaf-700">Confirmation Required</p>
            <p className="text-sm font-bold text-ink">{pendingAction.title}</p>
            <p className="text-xs text-ink-soft">{pendingAction.summary}</p>
            <ul className="list-disc pl-4 text-xs text-ink-soft space-y-0.5">
              {pendingAction.details.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
            <div className="flex gap-2 mt-1">
              <button type="button" className="pp-btn !min-h-[38px] text-xs" onClick={confirmPendingAction}>
                <CheckCircle2 size={14} /> {pendingAction.confirmLabel}
              </button>
              <button type="button" className="pp-btn-ghost !min-h-[38px] text-xs" onClick={cancelPendingAction}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Example commands */}
        <div>
          <span className="pp-label">Try saying or clicking</span>
          <div className="flex flex-wrap gap-1.5">
            {langCfg.examples.slice(0, 8).map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => runCommand(ex)}
                className="px-2.5 py-1.5 rounded-full text-[11px] font-semibold bg-sand text-ink hover:bg-leaf-100 hover:text-leaf-700 transition"
              >
                {ex}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
