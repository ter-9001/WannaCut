import React, { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { EQ_BANDS, EQ_RANGE } from '@/equalizer';
import { useHasSound } from './Waveform';

const bandLabel = (hz: number) => (hz >= 1000 ? `${hz / 1000}k` : String(Math.floor(hz)));
const signed = (db: number) => (db > 0 ? `+${db}` : String(db));
const isFlat = (eq?: number[]) => !eq?.some((db) => db !== 0);

const KEY_STEPS: Record<string, number> = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 3, PageDown: -3 };

/** Uma coluna por faixa de frequência: arrastar muda o volume dela, dois cliques zeram. */
export const Equalizer = ({ value, onChange, color }: {
  value?: number[]; onChange: (eq: number[]) => void; color: string;
}) => {
  const { t } = useTranslation();
  const pressY = useRef(0);
  const gains = EQ_BANDS.map((_, i) => value?.[i] ?? 0);
  const set = (band: number, db: number) => {
    const next = Math.max(-EQ_RANGE, Math.min(EQ_RANGE, Math.round(db)));
    if (next !== gains[band]) onChange(gains.map((g, i) => (i === band ? next : g)));
  };
  const setFromPointer = (band: number, e: React.PointerEvent<HTMLDivElement>) => {
    const { top, height } = e.currentTarget.querySelector('[data-track]')!.getBoundingClientRect();
    set(band, EQ_RANGE - ((e.clientY - top) / height) * 2 * EQ_RANGE);
  };
  const line = gains.map((db, i) => `${i + 0.5},${EQ_RANGE - db}`).join(' ');

  return (
    // As frequências vão sempre da esquerda para a direita, também em árabe, persa e urdu.
    <div dir="ltr" className="relative grid select-none" style={{ gridTemplateColumns: `repeat(${EQ_BANDS.length}, minmax(0, 1fr))` }}>
      <svg aria-hidden viewBox={`0 0 ${EQ_BANDS.length} ${2 * EQ_RANGE}`} preserveAspectRatio="none"
        className="pointer-events-none absolute inset-x-0 top-6 h-[120px] w-full overflow-visible">
        <line x1={0} x2={EQ_BANDS.length} y1={EQ_RANGE} y2={EQ_RANGE} stroke="rgba(255,255,255,.2)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
        <polygon points={`0.5,${EQ_RANGE} ${line} ${EQ_BANDS.length - 0.5},${EQ_RANGE}`} fill={color} opacity={0.25} />
        <polyline points={line} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {EQ_BANDS.map((hz, i) => (
        <div
          key={hz} role="slider" tabIndex={0} aria-orientation="vertical" aria-label={`${t('properties.equalizer')} ${bandLabel(hz)}Hz`}
          aria-valuemin={-EQ_RANGE} aria-valuemax={EQ_RANGE} aria-valuenow={gains[i]} aria-valuetext={`${signed(gains[i])} dB`}
          title={`${bandLabel(hz)}Hz: ${signed(gains[i])} dB`}
          className="group flex cursor-ns-resize touch-none flex-col items-center rounded outline-none hover:bg-white/5 focus-visible:bg-white/10"
          onPointerDown={(e) => { if (e.button !== 0) return; pressY.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); setFromPointer(i, e); }}
          onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setFromPointer(i, e); }}
          // Clicar e logo em seguida arrastar também conta como dois cliques: aí não zera.
          onDoubleClick={(e) => { if (Math.abs(e.clientY - pressY.current) < 4) set(i, 0); }}
          onKeyDown={(e) => {
            const step = KEY_STEPS[e.key];
            if (!step || e.ctrlKey || e.altKey || e.metaKey) return;
            e.preventDefault();
            e.stopPropagation(); // as setas também são atalhos da timeline
            set(i, gains[i] + step);
          }}
        >
          <span className={`h-4 text-[8px] font-mono leading-4 ${gains[i] ? 'text-white' : 'text-zinc-500'}`}>{signed(gains[i])}</span>
          <span data-track className="relative my-2 h-[120px] w-[3px] rounded-full bg-white/10">
            <span className="absolute left-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 bg-white transition-transform group-hover:scale-125"
              style={{ top: `${((EQ_RANGE - gains[i]) / (2 * EQ_RANGE)) * 100}%`, borderColor: color }} />
          </span>
          <span className="h-4 text-[8px] font-mono leading-4 text-zinc-400">{bandLabel(hz)}</span>
        </div>
      ))}
    </div>
  );
};

/** Volta todas as faixas para 0 dB; só aparece quando alguma está fora disso. */
export const EqualizerReset = ({ value, onReset }: { value?: number[]; onReset: () => void }) => {
  const { t } = useTranslation();
  if (isFlat(value)) return null;
  const label = t('shortcuts.resetToDefaults');
  return (
    <button type="button" title={label} aria-label={label} onClick={onReset}
      className="shrink-0 rounded-full p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white">
      <RotateCcw size={11} />
    </button>
  );
};

const SoundOnly = ({ path, seconds, children }: { path: string; seconds: number; children: React.ReactNode }) =>
  (useHasSound(path, seconds) ? <>{children}</> : null);

/** Mostra o conteúdo só se o clip tem som: nem vídeo sem áudio, nem clip mudo (ou com o áudio separado). */
export const IfClipHasSound = ({ clip, kind, projectPath, children }: {
  clip: any; kind: string; projectPath: string | null; children: React.ReactNode;
}) => {
  if (!projectPath || clip.mute || (kind !== 'audio' && kind !== 'video')) return null;
  const path = kind === 'audio'
    ? `${projectPath}/videos/${clip.name}`
    : `${projectPath}/extracted_audios/${clip.name.split('.').slice(0, -1).join('.')}.mp3`;
  // No vídeo o áudio ainda pode estar sendo extraído.
  return <SoundOnly path={path} seconds={kind === 'video' ? (clip.beginmoment || 0) + clip.duration : 0}>{children}</SoundOnly>;
};
