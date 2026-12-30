import { useEffect, useState, type ReactNode } from 'react';
import { CheckCircle2, AlertTriangle, Info, Loader2, X } from 'lucide-react';
import { scoreBand, fmt1 } from '@/lib/scoring';

export function ScoreDial({ value, size = 84 }: { value: number; size?: number }) {
  const r = size / 2 - 7;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, value));
  const band = scoreBand(v);
  const stroke = band === 'good' ? 'stroke-leaf-500' : band === 'mid' ? 'stroke-turm-400' : 'stroke-clay-400';
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Score ${fmt1(value)} out of 100`} className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={7} className="stroke-line" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        strokeWidth={7}
        strokeLinecap="round"
        className={`${stroke} transition-all duration-500`}
        strokeDasharray={`${(c * v) / 100} ${c}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      <text x="50%" y="52%" textAnchor="middle" dominantBaseline="middle" className="fill-ink font-display font-extrabold pp-tabular" fontSize={size * 0.3}>
        {Math.round(v)}
      </text>
    </svg>
  );
}

export function ScoreDialDark({ value, size = 112 }: { value: number; size?: number }) {
  const r = size / 2 - 7;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, value));
  const band = scoreBand(v);
  const stroke = band === 'good' ? '#9be3ae' : band === 'mid' ? '#ffd36b' : '#ff9d84';
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Score ${fmt1(value)} out of 100`} className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={7} stroke="rgba(255,255,255,0.22)" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        strokeWidth={7}
        strokeLinecap="round"
        stroke={stroke}
        className="transition-all duration-500"
        strokeDasharray={`${(c * v) / 100} ${c}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      <text x="50%" y="52%" textAnchor="middle" dominantBaseline="middle" fill="#fff" fontWeight="800" className="font-display pp-tabular" fontSize={size * 0.3}>
        {Math.round(v)}
      </text>
    </svg>
  );
}

export function NutrientBar({
  label,
  pct,
  unit,
  amount,
  onDark = false,
}: {
  label: string;
  pct: number;
  unit: string;
  amount: number;
  onDark?: boolean;
}) {
  const band = scoreBand(pct);
  const fill = onDark
    ? band === 'good'
      ? 'bg-[#9be3ae]'
      : band === 'mid'
        ? 'bg-[#ffd36b]'
        : 'bg-[#ff9d84]'
    : band === 'good'
      ? 'bg-leaf-500'
      : band === 'mid'
        ? 'bg-turm-400'
        : 'bg-clay-400';
  return (
    <div className="my-2">
      <div className={`flex justify-between gap-2 text-[13px] ${onDark ? 'text-white/90' : 'text-ink-soft'}`}>
        <span className="font-medium">{label}</span>
        <span className="pp-tabular font-semibold">
          {fmt1(amount)} {unit} · {Math.round(pct)}%
        </span>
      </div>
      <div className={`h-2.5 rounded-full overflow-hidden mt-1.5 ${onDark ? 'bg-white/20' : 'bg-[#ebe4d3]'}`}>
        <div className={`h-full rounded-full transition-all duration-500 ${fill}`} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
    </div>
  );
}

export function ConfidenceTag({ label, pct }: { label: string; pct: number }) {
  return <span className="inline-block text-[11px] font-bold px-2 py-0.5 rounded-full bg-turm-100 text-turm-700">{label} data ±{pct}%</span>;
}

export function MetricCard({
  label,
  value,
  sub,
  tone = 'default',
  icon,
}: {
  label: string;
  value: ReactNode;
  sub?: string;
  tone?: 'default' | 'good' | 'warn' | 'bad';
  icon?: ReactNode;
}) {
  const tones = {
    default: 'text-ink',
    good: 'text-leaf-600',
    warn: 'text-turm-700',
    bad: 'text-clay-500',
  };
  return (
    <div className="pp-card-interactive p-4 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="pp-eyebrow">{label}</span>
        {icon}
      </div>
      <span className={`font-display text-2xl font-extrabold tracking-tight pp-tabular ${tones[tone]}`}>{value}</span>
      {sub && <span className="pp-fine">{sub}</span>}
    </div>
  );
}

export function Banner({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' }) {
  return (
    <div
      className={`rounded-xl border px-4 py-2.5 text-[13px] leading-relaxed shadow-[0_1px_4px_rgba(42,36,20,0.03)] backdrop-blur-[2px] ${
        tone === 'warn' ? 'bg-turm-50/92 border-turm-200/90 text-ink' : 'bg-[#fffdf9]/92 border-line/90 text-ink'
      }`}
    >
      {children}
    </div>
  );
}

export function EmptyState({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="pp-card p-8 text-center flex flex-col items-center gap-2">
      <div className="text-leaf-300">{icon}</div>
      <p className="font-bold text-ink">{title}</p>
      <p className="pp-fine max-w-sm">{body}</p>
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-10 text-ink-soft text-sm">
      <Loader2 className="animate-spin" size={18} />
      <span>{label ?? 'Loading…'}</span>
    </div>
  );
}

export function Toast({ message, tone = 'ok' }: { message: string; tone?: 'ok' | 'error' | 'info' }) {
  const Icon = tone === 'ok' ? CheckCircle2 : tone === 'error' ? AlertTriangle : Info;
  const styles =
    tone === 'ok'
      ? 'border-leaf-200 bg-leaf-50 text-leaf-700'
      : tone === 'error'
        ? 'border-clay-200 bg-clay-50 text-clay-500'
        : 'border-line bg-white text-ink';
  return (
    <div className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[80] flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-semibold shadow-pop ${styles}`} role="status">
      <Icon size={18} />
      {message}
    </div>
  );
}

export function useToast() {
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'error' | 'info' } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  return {
    toast,
    show: (message: string, tone: 'ok' | 'error' | 'info' = 'ok') => setToast({ message, tone }),
  };
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-0 sm:p-6" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-ink/45 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative bg-[#fffdf9] border border-line/90 w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl shadow-pop max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-[#fcf9f2]/95 backdrop-blur-sm flex items-center justify-between px-5 py-4 border-b border-line/85 z-10">
          <h3 className="font-display font-bold text-ink">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg text-ink-soft hover:bg-sand transition-colors">
            <X size={18} />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function StarRating({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  return (
    <div className="flex items-center gap-1" role="radiogroup" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={`${label}: ${n} of 5`}
          onClick={() => onChange(n)}
          className={`h-11 w-11 rounded-xl text-xl font-bold border-[1.5px] transition active:scale-95 ${
            value >= n && value > 0
              ? n <= 2
                ? 'border-clay-300 bg-clay-50 text-clay-500'
                : n === 3
                  ? 'border-turm-300 bg-turm-50 text-turm-700'
                  : 'border-leaf-300 bg-leaf-50 text-leaf-600'
              : 'border-line bg-white text-ink-soft/50 hover:border-leaf-200'
          }`}
        >
          {n}
        </button>
      ))}
    </div>
  );
}
