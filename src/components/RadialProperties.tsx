import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, MotionConfig } from 'framer-motion';
import {
  AlignCenter, AlignLeft, AlignRight, ArrowLeftRight, ChevronDown, ChevronLeft,
  Diamond, Lock, Music, Palette, RotateCcw, Settings2, Sparkles, Type, X,
} from 'lucide-react';
import { AUDIO_EFFECTS, TEXT_EFFECTS, TRANSITIONS_LIST, VIDEO_EFFECTS } from './ItensAside';
import { AddCard, Empty, RadialShell, clamp, useHoles, type Rect } from './radial';
import { ColorWheel } from './ColorWheel';
import { CENTER, WHEELS, usesHsv, usesWheels, type ColorGrade } from '@/colorGrade';
import { Equalizer, EqualizerReset, IfClipHasSound } from './Equalizer';
import { DEFAULT_MASK, EffectControl, MASK_TYPES_VALUES, useEditableValue } from './PropertiesAside';

// ---------------------------------------------------------------------------
// Propriedades em menu circular: abre com dois cliques em um clip da timeline.
// O menu escolhe a seção, e ela aparece em uma faixa horizontal que anda sozinha
// quando o mouse encosta na borda esquerda ou direita.
// O PropertiesAside continua existindo; os dois editam os mesmos dados.
// ---------------------------------------------------------------------------

type SectionId = 'basic' | 'color' | 'effects' | 'transitions';

interface Props {
  /** Clip aberto e ponto da tela onde foi clicado; null = fechado. */
  target: { clipId: string; x: number } | null;
  onClose: () => void;
  clips: any[];
  assets: any[];
  currentProjectPath: string | null;
  currentTimeRef: React.MutableRefObject<number>;
  setClips: React.Dispatch<React.SetStateAction<any[]>>;
  updateKeyframes: (clip: any, property: any, value: any) => void;
  getInterpolatedValueWithFades: (time: number, clip: any, type: any) => any;
  knowTypeByAssetName: (name: string) => string | null;
  COLOR_MAP: Record<string, string>;
  availableFonts: string[];
  removeEffectFromClip: (clipId: string, effectId: any) => void;
  transitions: any[];
  setTransitions: React.Dispatch<React.SetStateAction<any[]>>;
  /** Aplica o efeito com as mesmas regras de arrastar (tipo de clip e plano PRO). */
  /** Confere no Rust se o plano libera as rodas de cor. */
  canUsePro: () => Promise<boolean>;
  /** Abre a janela dos planos. */
  askForPro: () => void;
  addEffect: (clipId: string, effectId: string, category: 'video' | 'audio' | 'text') => void;
  neighborsOf: (clip: any) => { left: any | null; right: any | null };
  addTransition: (name: string, left: any, right: any) => void;
  lockedTracks: number[];
}

// ── Controles ──────────────────────────────────────────────────────────────

const Card = ({ title, color, width = 168, keyframe, action, children }: {
  title: React.ReactNode; color: string; width?: number; keyframe?: boolean; action?: React.ReactNode; children: React.ReactNode;
}) => (
  <section
    className="shrink-0 h-full flex flex-col rounded-xl border p-3"
    style={{ width, borderColor: `${color}55`, background: `${color}1f` }}
  >
    <header className="flex items-center gap-1.5 mb-3 min-h-4">
      <span className="flex-1 min-w-0 truncate text-[10px] font-black uppercase tracking-wide" title={typeof title === 'string' ? title : undefined}
        style={{ color: `color-mix(in srgb, ${color} 55%, white)` }}>{title}</span>
      {keyframe !== undefined && (
        <Diamond size={10} className="shrink-0" color={keyframe ? '#ef4444' : '#a1a1aa'} fill={keyframe ? '#ef4444' : 'none'} />
      )}
      {action}
    </header>
    <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden custom-scrollbar space-y-3">{children}</div>
  </section>
);

const Label = ({ children }: { children: React.ReactNode }) => (
  <span title={typeof children === 'string' ? children : undefined} className="block truncate text-[9px] font-bold uppercase tracking-tight text-zinc-400">{children}</span>
);

const field = 'w-full bg-[#090909] border border-white/10 rounded px-2 py-1 text-[10px] font-mono text-white outline-none focus:border-white/40';

/** Só grava ao sair do campo ou com Enter, e só se o número mudou. */
const NumberField = ({ value, onCommit, min, max, digits = 2, className = field, label }: {
  value: number; onCommit: (v: number) => void; min?: number; max?: number; digits?: number; className?: string; label?: string;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = String(Number((Number(value) || 0).toFixed(digits)));
  const commit = () => {
    const v = parseFloat((draft ?? '').replace(',', '.'));
    setDraft(null);
    if (draft !== null && draft !== shown && !Number.isNaN(v)) onCommit(clamp(v, min ?? -Infinity, max ?? Infinity));
  };
  return (
    <input
      type="text" inputMode="decimal" aria-label={label} className={className}
      value={draft ?? shown}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    />
  );
};

const Slider = ({ label, value, onChange, min, max, step, unit = '', color, digits, factor = 1 }: {
  label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number;
  unit?: string; color: string; digits?: number; factor?: number;
}) => {
  const { localValue, setLocalValue } = useEditableValue(Number(value) || 0, onChange);
  const set = (v: number) => { setLocalValue(v); onChange(v); };
  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1">
        <Label>{label}</Label>
        <div className="flex shrink-0 items-center text-[9px] text-zinc-500">
          <NumberField
            label={label} value={localValue * factor} min={min * factor} max={max * factor}
            digits={digits ?? (step < 1 && factor === 1 ? 2 : 0)} onCommit={(v) => set(v / factor)}
            className="w-10 bg-white/5 border border-white/10 rounded px-1 py-0.5 text-right font-mono text-white outline-none focus:border-white/40"
          />
          <span className="w-4 pl-0.5">{unit}</span>
        </div>
      </div>
      <input
        type="range" aria-label={label} min={min} max={max} step={step} value={localValue}
        onChange={(e) => set(parseFloat(e.target.value))}
        className="block w-full cursor-pointer" style={{ accentColor: color }}
      />
    </div>
  );
};

const Toggle = ({ label, checked, onChange, color }: {
  label: string; checked: boolean; onChange: (v: boolean) => void; color: string;
}) => (
  <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="flex w-full items-center justify-between gap-2">
    <Label>{label}</Label>
    <span className="relative h-4 w-8 shrink-0 rounded-full border border-white/10 transition-colors" style={{ background: checked ? color : '#3f3f46' }}>
      <span className={`absolute top-px left-px h-3 w-3 rounded-full bg-white transition-transform ${checked ? 'translate-x-4' : ''}`} />
    </span>
  </button>
);

const NAMED_COLORS: Record<string, string> = {
  white: '#ffffff', black: '#000000', red: '#ff0000', cyan: '#00ffff', blue: '#0000ff',
  green: '#00ff00', yellow: '#ffff00', magenta: '#ff00ff',
};

const ColorField = ({ label, value, fallback, onChange, children }: {
  label: string; value?: string; fallback: string; onChange: (v: string) => void; children?: React.ReactNode;
}) => {
  const text = value || fallback;
  const hex = NAMED_COLORS[text.toLowerCase()] ?? text;
  return (
    <div>
      <Label>{label}</Label>
      <div className="mt-1 flex items-center gap-1.5">
        <label className="relative h-6 w-6 shrink-0 cursor-pointer overflow-hidden rounded border border-white/20 checkerboard-bg">
          <span className="block h-full w-full" style={{ backgroundColor: hex }} />
          <input
            type="color" aria-label={label} className="absolute inset-0 cursor-pointer opacity-0"
            value={/^#[0-9a-f]{6}$/i.test(hex) ? hex : '#000000'} onChange={(e) => onChange(e.target.value)}
          />
        </label>
        <input type="text" aria-label={label} className={field} value={text} onChange={(e) => onChange(e.target.value)} />
        {children}
      </div>
    </div>
  );
};

const Select = ({ label, ...props }: React.SelectHTMLAttributes<HTMLSelectElement> & { label: string }) => (
  <div>
    <Label>{label}</Label>
    <div className="relative mt-1">
      <select {...props} aria-label={label} className={`${field} appearance-none pr-6 cursor-pointer`} />
      <ChevronDown size={10} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500" />
    </div>
  </div>
);

// ── Seções (cada propriedade é um cartão da faixa) ─────────────────────────

const BasicCards = ({ clip, kind, color, props }: { clip: any; kind: string; color: string; props: Props }) => {
  const { t } = useTranslation();
  const { setClips, updateKeyframes, getInterpolatedValueWithFades, currentTimeRef, availableFonts } = props;
  const isText = kind === 'text';
  const visual = kind !== 'audio';
  const timed = kind === 'video' || kind === 'audio';

  const now = (prop: string) => getInterpolatedValueWithFades(currentTimeRef.current, clip, prop);
  const number = (prop: string, fallback: number) => { const v = now(prop); return typeof v === 'number' ? v : fallback; };
  const hasKeyframe = (prop: string) => !!clip.keyframes?.[prop]?.some(
    (kf: any) => Math.abs(kf.time - (currentTimeRef.current - clip.start)) <= 0.05,
  );
  const animate = (prop: string) => (v: any) => updateKeyframes(clip, prop, v);
  const patch = (p: any) => setClips((prev) => prev.map((c) => (c.id === clip.id ? { ...c, ...p } : c)));
  const patchIn = (key: string, p: any) =>
    setClips((prev) => prev.map((c) => (c.id === clip.id ? { ...c, [key]: { ...(c[key] || {}), ...p } } : c)));

  const position = (visual && now('position')) || { x: 0, y: 0 };
  const rotation = (visual && now('rotation3d')) || { rot: 0, rot3d: 0 };
  const bg = clip.bg_dimetions || { x: 100, y: 100 };
  const mask = { ...DEFAULT_MASK, ...(clip.mask || {}) };
  const setMask = (p: any) =>
    setClips((prev) => prev.map((c) => (c.id === clip.id ? { ...c, mask: { ...DEFAULT_MASK, ...(c.mask || {}), ...p } } : c)));
  const shaped = !['none', 'linear', 'trailer'].includes(mask.type); // máscaras com posição, tamanho e inversão

  return (
    <>
      {isText && (
        <>
          <Card title={t('properties.text')} color={color} width={210}>
            <textarea
              aria-label={t('properties.text')} value={clip.name} onChange={(e) => patch({ name: e.target.value })}
              className={`${field} h-[178px] resize-none leading-relaxed custom-scrollbar`}
            />
          </Card>
          <Card title={t('properties.typography')} color={color} width={180}>
            <Select label={t('properties.fontFamily')} value={clip.font ?? ''} onChange={(e) => patch({ font: e.target.value })}>
              {availableFonts.map((path) => {
                const name = path.split(/[\\/]/).pop()?.split('.')[0] || 'Font';
                return <option key={path} value={name} className="bg-[#090909] text-white">{name}</option>;
              })}
            </Select>
            <Slider label={t('properties.fontSize')} value={clip.font_size || 40} min={1} max={200} step={1} unit="px" color={color}
              onChange={(v) => patch({ font_size: Math.round(v) })} />
            <div className="grid grid-cols-3 gap-1" role="group" aria-label={t('properties.textAlign')}>
              {([['left', AlignLeft], ['center', AlignCenter], ['right', AlignRight]] as const).map(([value, Icon]) => {
                const active = (clip.text_align || 'left') === value;
                return (
                  <button key={value} type="button" aria-pressed={active} onClick={() => patch({ text_align: value })}
                    className="flex justify-center rounded border py-1.5 transition-colors"
                    style={{ borderColor: active ? color : 'rgba(255,255,255,.1)', color: active ? '#fff' : '#a1a1aa', background: active ? `${color}40` : 'transparent' }}>
                    <Icon size={12} />
                  </button>
                );
              })}
            </div>
          </Card>
          <Card title={t('properties.fontColor')} color={color} width={180}>
            <ColorField label={t('properties.fontColor')} value={clip.font_color} fallback="#ffffff" onChange={(v) => patch({ font_color: v })} />
            <ColorField label={t('properties.textBgColor')} value={clip.font_bgcolor} fallback="transparent" onChange={(v) => patch({ font_bgcolor: v })}>
              <button type="button" title={t('properties.setTransparent')} aria-label={t('properties.setTransparent')}
                onClick={() => patch({ font_bgcolor: 'transparent' })} className="shrink-0 rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white">
                <X size={12} />
              </button>
            </ColorField>
            <div>
              <Label>{t('properties.bgSizeWH')}</Label>
              <div className="mt-1 grid grid-cols-2 gap-1.5">
                {(['x', 'y'] as const).map((axis) => (
                  <NumberField key={axis} label={axis === 'x' ? 'W' : 'H'} value={bg[axis]} min={0} max={4000} digits={0}
                    onCommit={(v) => patch({ bg_dimetions: { ...bg, [axis]: v } })} />
                ))}
              </div>
            </div>
          </Card>
          <Card title={t('properties.strokeShadow')} color={color} width={180}>
            <Slider label={t('properties.strokeWidth')} value={clip.font_stroke?.width ?? 0} min={0} max={20} step={1} unit="px" color={color}
              onChange={(v) => patchIn('font_stroke', { width: v })} />
            <ColorField label={t('properties.strokeColor')} value={clip.font_stroke?.color} fallback="#000000" onChange={(v) => patchIn('font_stroke', { color: v })} />
          </Card>
          <Card title={t('properties.shadowColor')} color={color} width={180}>
            <Slider label={t('properties.shadowIntensity')} value={clip.font_shine?.intensity ?? 0} min={0} max={1} step={0.05} color={color}
              onChange={(v) => patchIn('font_shine', { intensity: v })} />
            <Slider label={t('properties.shadowSize')} value={clip.font_shine?.size ?? 0} min={0} max={60} step={1} unit="px" color={color}
              onChange={(v) => patchIn('font_shine', { size: v })} />
            <ColorField label={t('properties.shadowColor')} value={clip.font_shine?.color} fallback="#ffffff" onChange={(v) => patchIn('font_shine', { color: v })} />
          </Card>
        </>
      )}

      {visual && (
        <>
          <Card title={t('properties.zoom')} color={color} keyframe={hasKeyframe('zoom')}>
            <Slider label={t('properties.zoom')} value={number('zoom', 1)} min={0.1} max={5} step={0.01} unit="x" color={color} onChange={animate('zoom')} />
            <Slider label={t('properties.opacity')} value={number('opacity', 1)} min={0} max={1} step={0.01} factor={100} unit="%" color={color} onChange={animate('opacity')} />
          </Card>
          <Card title={t('properties.mask.position')} color={color} width={130} keyframe={hasKeyframe('position')}>
            {(['x', 'y'] as const).map((axis) => (
              <div key={axis} className="space-y-1">
                <Label>{t(axis === 'x' ? 'properties.positionX' : 'properties.positionY')}</Label>
                <NumberField label={t(axis === 'x' ? 'properties.positionX' : 'properties.positionY')} value={position[axis]} min={-4000} max={4000}
                  onCommit={(v) => updateKeyframes(clip, 'position', { ...position, [axis]: v })} />
              </div>
            ))}
          </Card>
          <Card title={t('properties.rotation')} color={color} width={130} keyframe={hasKeyframe('rotation3d')}>
            {(['rot', 'rot3d'] as const).map((axis) => (
              <div key={axis} className="space-y-1">
                <Label>{t(axis === 'rot' ? 'properties.rotation' : 'properties.rotation3d')}</Label>
                <NumberField label={t(axis === 'rot' ? 'properties.rotation' : 'properties.rotation3d')} value={rotation[axis]}
                  onCommit={(v) => updateKeyframes(clip, 'rotation3d', { ...rotation, [axis]: v })} />
              </div>
            ))}
          </Card>
        </>
      )}

      {timed && (
        <>
          <Card title={t('properties.volume')} color={color} keyframe={hasKeyframe('volume')}>
            <Slider label={t('properties.volume')} value={number('volume', 0)} min={-20} max={20} step={1} digits={1} unit="dB" color={color} onChange={animate('volume')} />
          </Card>
          <IfClipHasSound clip={clip} kind={kind} projectPath={props.currentProjectPath}>
            <Card title={t('properties.equalizer')} color={color} width={310} action={<EqualizerReset value={clip.eq} onReset={() => patch({ eq: undefined })} />}>
              <Equalizer value={clip.eq} onChange={(eq) => patch({ eq })} color={color} />
            </Card>
          </IfClipHasSound>
          <Card title={t('properties.speed')} color={color} keyframe={hasKeyframe('speed')}>
            <Slider label={t('properties.speed')} value={number('speed', 1)} min={0.1} max={10} step={0.01} unit="x" color={color} onChange={animate('speed')} />
            <Toggle label={t('properties.reverse')} checked={clip.reverse === -1} color={color} onChange={(on) => patch({ reverse: on ? -1 : 1 })} />
          </Card>
        </>
      )}

      {visual && (
        <>
          <Card title={t('properties.mask.title')} color={color} width={230}>
            <div className="grid grid-cols-2 gap-1">
              {MASK_TYPES_VALUES.map((type) => {
                const active = mask.type === type;
                return (
                  <button key={type} type="button" aria-pressed={active} onClick={() => setMask({ type })}
                    className="truncate rounded border px-1 py-1.5 text-[9px] font-bold uppercase transition-colors"
                    style={{ borderColor: active ? color : 'rgba(255,255,255,.1)', color: active ? '#fff' : '#a1a1aa', background: active ? `${color}40` : 'transparent' }}>
                    {t(`properties.mask.${type}`)}
                  </button>
                );
              })}
            </div>
          </Card>
          {mask.type !== 'none' && (
            <Card title={t('properties.mask.feather')} color={color}>
              <Slider label={t('properties.mask.feather')} value={mask.feather} min={0} max={100} step={1} color={color} onChange={(v) => setMask({ feather: v })} />
              {mask.type === 'trailer' ? (
                <>
                  <Slider label={t('properties.mask.barSize')} value={clip.mask?.scaleY ?? 0.15} min={0} max={0.45} step={0.01} color={color} onChange={(v) => setMask({ scaleY: v })} />
                  <Label>{t('properties.mask.center')}</Label>
                  <NumberField label={t('properties.mask.center')} value={mask.y} onCommit={(v) => setMask({ y: v })} />
                </>
              ) : (
                <Slider label={t(mask.type === 'linear' ? 'properties.mask.angle' : 'properties.mask.rotation')} value={mask.rotation} min={0} max={360} step={1} unit="°" color={color}
                  onChange={(v) => setMask({ rotation: v })} />
              )}
              {mask.type === 'rectangle' && (
                <Slider label={t('properties.mask.cornerRadius')} value={mask.cornerRadius} min={0} max={100} step={1} unit="%" color={color} onChange={(v) => setMask({ cornerRadius: v })} />
              )}
            </Card>
          )}
          {shaped && (
            <Card title={t('properties.mask.scale')} color={color}>
              {mask.type === 'radial' ? (['scaleX', 'scaleY'] as const).map((axis) => (
                <Slider key={axis} label={t(`properties.mask.${axis}`)} value={mask[axis]} min={0.05} max={3} step={0.01} color={color} onChange={(v) => setMask({ [axis]: v })} />
              )) : (
                <Slider label={t('properties.mask.scale')} value={mask.scaleX} min={0.05} max={3} step={0.01} color={color} onChange={(v) => setMask({ scaleX: v, scaleY: v })} />
              )}
              <div>
                <Label>{t('properties.mask.position')} X / Y</Label>
                <div className="mt-1 grid grid-cols-2 gap-1.5">
                  {(['x', 'y'] as const).map((axis) => (
                    <NumberField key={axis} label={axis.toUpperCase()} value={mask[axis]} onCommit={(v) => setMask({ [axis]: v })} />
                  ))}
                </div>
              </div>
              <Toggle label={t('properties.mask.invertMask')} checked={!!mask.invert} color={color} onChange={(on) => setMask({ invert: on })} />
            </Card>
          )}
          <Card title={t('properties.blendingMode')} color={color} width={150}>
            <Select label={t('properties.blendingMode')} value={clip.blendmode || 'normal'} onChange={(e) => patch({ blendmode: e.target.value })}>
              {['normal', 'screen', 'add', 'multiply', 'overlay'].map((mode) => (
                <option key={mode} value={mode} className="bg-[#090909] text-white">{mode[0].toUpperCase() + mode.slice(1)}</option>
              ))}
            </Select>
          </Card>
        </>
      )}
      <FadeCards clip={clip} kind={kind} color={color} patch={patch} />
    </>
  );
};

const FadeCards = ({ clip, kind, color, patch }: { clip: any; kind: string; color: string; patch: (p: any) => void }) => {
  const { t } = useTranslation();
  const groups = [
    { show: kind !== 'audio', title: 'properties.videoTransitions', fields: [['fadein', 'properties.fadeInS'], ['fadeout', 'properties.fadeOutS']] },
    { show: kind !== 'text', title: 'properties.audioTransitions', fields: [['fadeinAudio', 'properties.fadeInS'], ['fadeoutAudio', 'properties.fadeOutS']] },
  ];
  return (
    <>
      {groups.filter((g) => g.show).map((g) => (
        <Card key={g.title} title={t(g.title)} color={color}>
          {g.fields.map(([key, label]) => (
            <div key={key} className="space-y-1">
              <Label>{t(label)}</Label>
              <NumberField label={t(label)} value={clip[key] || 0} min={0} max={clip.duration} onCommit={(v) => patch({ [key]: v })} />
            </div>
          ))}
        </Card>
      ))}
    </>
  );
};

const HUES = 'linear-gradient(to right, #0ff, #00f, #f0f, #f00, #ff0, #0f0, #0ff)';

const ResetButton = ({ onClick }: { onClick: () => void }) => {
  const { t } = useTranslation();
  const label = t('shortcuts.resetToDefaults');
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick}
      className="shrink-0 rounded-full p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white">
      <RotateCcw size={11} />
    </button>
  );
};

/** HSV em todos os planos; as rodas de cor só no Pro (o desenho confere de novo, em Render.tsx). */
const ColorSection = ({ clip, color, props }: { clip: any; color: string; props: Props }) => {
  const { t } = useTranslation();
  const { setClips, canUsePro, askForPro } = props;
  const grade: ColorGrade = clip.colorGrade ?? {};
  const [unlocked, setUnlocked] = useState<boolean | null>(null); // null = conferindo
  useEffect(() => {
    let open = true;
    canUsePro().then((ok) => { if (open) setUnlocked(ok); });
    return () => { open = false; };
  }, []);
  const patch = (change: (g: ColorGrade) => ColorGrade) =>
    setClips((prev) => prev.map((c) => (c.id === clip.id ? { ...c, colorGrade: change(c.colorGrade ?? {}) } : c)));
  const hsv = [
    ['hue', 180, '°', HUES],
    ['saturation', 100, '%', `linear-gradient(to right, #777, ${color})`],
    ['value', 100, '%', 'linear-gradient(to right, #000, #888, #fff)'],
  ] as const;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>section]:h-auto! [&>section]:w-full!">
      <Card title="HSV" color={color}
        action={usesHsv(grade) && <ResetButton onClick={() => patch(({ wheels }) => ({ wheels }))} />}>
        {hsv.map(([key, limit, unit, scale]) => (
          <div key={key}>
            <Slider label={t(`properties.color.${key}`)} value={grade[key] ?? 0} min={-limit} max={limit} step={1} unit={unit} color={color}
              onChange={(v) => patch((g) => ({ ...g, [key]: Math.round(v) }))} />
            <div aria-hidden className="mt-1 h-1 rounded-full" style={{ background: scale }} />
          </div>
        ))}
      </Card>
      <Card title={t('properties.color.wheels')} color={color} action={unlocked && usesWheels(grade)
        ? <ResetButton onClick={() => patch(({ wheels, ...g }) => g)} />
        : <span className="shrink-0 text-[8px] font-black text-amber-400">{t('sidebar.proBadge')}</span>}>
        <div className="relative">
          <div className={`flex gap-2 transition-opacity ${unlocked ? '' : 'pointer-events-none opacity-30'}`} inert={!unlocked}>
            {WHEELS.map((id) => (
              <ColorWheel key={id} label={t(`properties.color.${id}`)} lightLabel={t('properties.color.value')} color={color} disabled={!unlocked}
                value={grade.wheels?.[id] ?? CENTER}
                onChange={(wheel) => patch((g) => ({ ...g, wheels: { ...g.wheels, [id]: wheel } }))} />
            ))}
          </div>
          {unlocked === false && (
            <button type="button" onClick={askForPro}
              className="absolute inset-0 m-auto flex h-9 w-fit items-center gap-2 rounded-full bg-amber-400 px-4 text-[11px] font-black text-black transition-[filter] hover:brightness-110">
              <Lock size={13} /> {t('plan.upgradeToPro')}
            </button>
          )}
        </div>
      </Card>
    </div>
  );
};

/** Lista do que dá para adicionar, em colunas, com um botão de voltar no começo. */
const Picker = ({ color, onBack, items, before }: {
  color: string; onBack: () => void; before?: React.ReactNode;
  items: { key: string; label: string; Icon: any; pro?: boolean; active: boolean; onPick: () => void }[];
}) => {
  const { t } = useTranslation();
  return (
    <>
      <button type="button" onClick={onBack} title={t('header.back')} aria-label={t('header.back')}
        className="flex h-full w-9 shrink-0 items-center justify-center rounded-xl border text-white transition-[filter] hover:brightness-150"
        style={{ borderColor: `${color}55`, background: `${color}26` }}>
        <ChevronLeft size={18} />
      </button>
      {before}
      <div className="grid h-full shrink-0 grid-flow-col grid-rows-4 gap-2" style={{ gridAutoColumns: 136 }}>
        {items.map(({ key, label, Icon, pro, active, onPick }) => (
          <button key={key} type="button" onClick={onPick} title={label} aria-pressed={active}
            className="flex min-w-0 items-center gap-2 rounded-lg border px-2.5 text-left text-[10px] font-bold text-zinc-100 transition-[filter] hover:brightness-150"
            style={{ borderColor: active ? color : `${color}55`, background: active ? `${color}66` : `${color}1f` }}>
            <Icon size={14} className="shrink-0" />
            <span className="line-clamp-2 min-w-0 flex-1 break-words">{label}</span>
            {pro && <span className="shrink-0 text-[8px] font-black text-amber-400">{t('sidebar.proBadge')}</span>}
          </button>
        ))}
      </div>
    </>
  );
};

const EffectPicker = ({ clip, kind, color, onBack, addEffect }: { clip: any; kind: string; color: string; onBack: () => void } & Pick<Props, 'addEffect'>) => {
  const { t } = useTranslation();
  const list = (effects: { id: string; pro?: boolean }[], category: 'video' | 'audio' | 'text', Icon: any) => effects.map((e) => ({
    key: `${category}-${e.id}`, label: t(`effects.${category}.${e.id}`), Icon, pro: e.pro,
    active: !!clip.effects?.some((x: any) => x.name === e.id && x.category === category),
    onPick: () => addEffect(clip.id, e.id, category),
  }));
  return (
    <Picker color={color} onBack={onBack} items={[
      ...(kind === 'text' ? list(TEXT_EFFECTS, 'text', Type) : []),
      ...(kind === 'video' || kind === 'image' ? list(VIDEO_EFFECTS, 'video', Sparkles) : []),
      ...(kind === 'video' || kind === 'audio' ? list(AUDIO_EFFECTS, 'audio', Music) : []),
    ]} />
  );
};

const TransitionPicker = ({ clip, color, onBack, onAdded, transitions, neighborsOf, addTransition }: {
  clip: any; color: string; onBack: () => void; onAdded: () => void;
} & Pick<Props, 'transitions' | 'neighborsOf' | 'addTransition'>) => {
  const { t } = useTranslation();
  const { left, right } = neighborsOf(clip);
  const [wanted, setWanted] = useState<'left' | 'right'>('right');
  const side = wanted === 'right' ? (right ? 'right' : 'left') : (left ? 'left' : 'right');
  const pair = side === 'right' ? [clip, right] : [left, clip];
  const current = transitions.find((tr) => tr.clipLeftId === pair[0]?.id && tr.clipRightId === pair[1]?.id);
  if (!left && !right) {
    return <><Picker color={color} onBack={onBack} items={[]} /><Empty icon={<ArrowLeftRight size={26} />}>{t('properties.transitionNeedsNeighbor')}</Empty></>;
  }
  return (
    <Picker
      color={color} onBack={onBack}
      // Com vizinho dos dois lados, escolhe em qual junção a transição entra
      before={left && right && (
        <div className="flex h-full w-[104px] shrink-0 flex-col gap-2">
          {([['left', left], ['right', right]] as const).map(([s, neighbor]) => (
            <button key={s} type="button" aria-pressed={side === s} onClick={() => setWanted(s)} title={neighbor.name}
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 rounded-lg border px-2 text-white transition-[filter] hover:brightness-150"
              style={{ borderColor: side === s ? '#fff' : `${color}55`, background: side === s ? color : `${color}1f` }}>
              <span className="text-lg leading-none">{s === 'left' ? '←' : '→'}</span>
              <span className="max-w-full truncate text-[9px] font-bold">{neighbor.name}</span>
            </button>
          ))}
        </div>
      )}
      items={TRANSITIONS_LIST.map((tr) => ({
        key: tr.id, label: t(`transitions.${tr.id}`), Icon: ArrowLeftRight, active: current?.name === tr.id,
        onPick: () => { addTransition(tr.id, pair[0], pair[1]); onAdded(); },
      }))}
    />
  );
};

// O EffectControl é do painel antigo e vem roxo; aqui ele usa a cor do clip.
const CLIP_COLORED = [
  '[&_input[type=range]]:appearance-auto! [&_input[type=range]]:h-auto! [&_input[type=range]]:bg-transparent!',
  '[&_input[type=range]]:[accent-color:var(--clip)]! [&_span]:text-white! [&_label]:text-zinc-300! [&_.bg-violet-600]:bg-(--clip)!',
].join(' ');

const EffectCards = ({ clip, color, setClips, removeEffectFromClip }: { clip: any; color: string } & Pick<Props, 'setClips' | 'removeEffectFromClip'>) => {
  const { t } = useTranslation();
  if (!clip.effects?.length) return null; // o cartão de adicionar ocupa a faixa toda
  const update = (instanceId: string, params: any) =>
    setClips((prev) => prev.map((c) => (c.id !== clip.id ? c : {
      ...c, effects: c.effects.map((e: any) => (e.instanceId === instanceId ? { ...e, ...params } : e)),
    })));
  return clip.effects.map((effect: any, i: number) => {
    const name = t(`effects.${effect.category.toLowerCase()}.${effect.name.toLowerCase()}`);
    return (
      <Card
        key={effect.instanceId || i} title={name} width={190}
        color={color}
        action={(
          <button type="button" title={t('deleteAsset.delete')} aria-label={`${t('deleteAsset.delete')}: ${name}`} onClick={() => removeEffectFromClip(clip.id, effect.id)}
            className="shrink-0 rounded-full p-1 text-zinc-400 transition-colors hover:bg-red-500/20 hover:text-red-400">
            <X size={12} />
          </button>
        )}
      >
        <div className={`-mt-3 ${CLIP_COLORED}`}><EffectControl effect={effect} onUpdate={(params: any) => update(effect.instanceId, params)} /></div>
      </Card>
    );
  });
};

const TransitionCards = ({ clip, color, clips, transitions, setTransitions }: { clip: any; color: string } & Pick<Props, 'clips' | 'transitions' | 'setTransitions'>) => {
  const { t } = useTranslation();
  const own = transitions.filter((tr) => tr.clipLeftId === clip.id || tr.clipRightId === clip.id);
  if (!own.length) return <Empty icon={<ArrowLeftRight size={26} />}>{t('properties.noTransitionsOnClip')}</Empty>;
  // Mesmo limite de arrastar na timeline: até metade de cada clip.
  const half = (id: string) => (clips.find((c) => c.id === id)?.duration ?? 20) * 0.5;
  return own.map((tr) => (
    <Card
      key={tr.id} title={t(`transitions.${tr.name}`)} width={200} color={color}
      action={(
        <button type="button" title={t('timeline.removeTransition')} aria-label={t('timeline.removeTransition')}
          onClick={() => setTransitions((prev) => prev.filter((x) => x.id !== tr.id))}
          className="shrink-0 rounded-full p-1 text-zinc-400 transition-colors hover:bg-red-500/20 hover:text-red-400">
          <X size={12} />
        </button>
      )}
    >
      {([['durationLeft', tr.clipLeftId, '←'], ['durationRight', tr.clipRightId, '→']] as const).map(([key, id, arrow]) => (
        <Slider key={key} label={`${arrow} ${clips.find((c) => c.id === id)?.name ?? ''}`} value={tr[key]} min={0.05} max={Math.max(0.05, half(id))} step={0.01} unit="s" color={color}
          onChange={(v) => setTransitions((prev) => prev.map((x) => (x.id === tr.id ? { ...x, [key]: v } : x)))} />
      ))}
    </Card>
  ));
};

// ── Faixa horizontal ───────────────────────────────────────────────────────

// ── Tela ───────────────────────────────────────────────────────────────────

const Overlay = (props: Props & { target: NonNullable<Props['target']>; clip: any; kind: string }) => {
  const { target, clip, kind, onClose, COLOR_MAP } = props;
  const { t } = useTranslation();
  const [section, setSection] = useState<SectionId | null>(null);
  const [adding, setAdding] = useState(false);
  const [justAdded, setJustAdded] = useState(false);
  const openSection = (id: SectionId) => { setSection(id); setAdding(false); setJustAdded(false); };
  const startAdding = () => { setAdding(true); setJustAdded(false); };
  const added = () => { setAdding(false); setJustAdded(true); };

  // O efeito pode ser recusado (plano, repetido): só volta para a lista quando ele entra de fato.
  const effectCount = clip.effects?.length ?? 0;
  const lastCount = useRef(effectCount);
  useEffect(() => {
    if (effectCount > lastCount.current && adding && section === 'effects') added();
    lastCount.current = effectCount;
  }, [effectCount]);

  const holes = useHoles(`[data-clip-id="${CSS.escape(clip.id)}"]`);
  const color = COLOR_MAP[clip.color] || '#7c3aed';

  const options = [
    { id: 'basic' as const, label: t('properties.basic'), Icon: Settings2 },
    ...(kind === 'audio' ? [] : [{ id: 'color' as const, label: t('properties.color.title'), Icon: Palette }]),
    { id: 'effects' as const, label: t('properties.effects'), Icon: Sparkles },
    ...(kind === 'text' ? [] : [{ id: 'transitions' as const, label: t('properties.transitions'), Icon: ArrowLeftRight }]),
  ];

  const clipRect = holes.target ?? { left: holes.w / 2, right: holes.w / 2, top: holes.h / 2, bottom: holes.h / 2 };
  const hasTransitions = props.transitions.some((tr) => tr.clipLeftId === clip.id || tr.clipRightId === clip.id);
  const canAddTransition = kind !== 'audio' && !props.lockedTracks.includes(Number(clip.trackId));

  return (
    <RadialShell
      title={clip.name} color={color} x={target.x} anchor={clipRect} size={holes}
      // Ao editar, o preview também fica nítido, para ver o resultado.
      sharp={[holes.target, section ? holes.preview : null].filter(Boolean) as Rect[]}
      options={options} section={section} onSection={openSection} onClose={onClose}
      onBack={adding ? () => setAdding(false) : undefined}
      tall={section === 'color'} panelKey={`${section}-${adding}`} startAtEnd={justAdded}
    >
        {section === 'basic' && <BasicCards clip={clip} kind={kind} color={color} props={props} />}
        {section === 'color' && <ColorSection clip={clip} color={color} props={props} />}
        {section === 'effects' && adding && <EffectPicker clip={clip} kind={kind} color={color} onBack={() => setAdding(false)} addEffect={props.addEffect} />}
        {section === 'effects' && !adding && <AddCard label={t('properties.addEffect')} color={color} onClick={startAdding} wide={!effectCount} />}
        {section === 'effects' && !adding && <EffectCards clip={clip} color={color} setClips={props.setClips} removeEffectFromClip={props.removeEffectFromClip} />}
        {section === 'transitions' && adding && (
          <TransitionPicker clip={clip} color={color} onBack={() => setAdding(false)} onAdded={added}
            transitions={props.transitions} neighborsOf={props.neighborsOf} addTransition={props.addTransition} />
        )}
        {section === 'transitions' && !adding && canAddTransition && <AddCard label={t('properties.addTransition')} color={color} onClick={startAdding} wide={!hasTransitions} />}
        {section === 'transitions' && !adding && (hasTransitions || !canAddTransition) && <TransitionCards clip={clip} color={color} clips={props.clips} transitions={props.transitions} setTransitions={props.setTransitions} />}
    </RadialShell>
  );
};

export const RadialProperties = (props: Props) => {
  const { target, clips, assets, knowTypeByAssetName, onClose } = props;
  const clip = target && clips.find((c) => c.id === target.clipId);
  const kind = clip && (clip.type || assets.find((a) => a.name === clip.name)?.type || knowTypeByAssetName(clip.name));

  // O clip pode sumir com o menu aberto (Delete, desfazer).
  useEffect(() => { if (target && !clip) onClose(); }, [target, clip, onClose]);

  return createPortal(
    <MotionConfig reducedMotion="user">
      <AnimatePresence>
        {target && clip && <Overlay key={target.clipId} {...props} target={target} clip={clip} kind={kind} />}
      </AnimatePresence>
    </MotionConfig>,
    document.body,
  );
};
