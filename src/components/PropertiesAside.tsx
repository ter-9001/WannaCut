import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { 
  Diamond, DiamondPlus, Video, Volume2, Type, Settings2, 
  Wind, Layers, ChevronDown, Sparkles, X,
  AlignLeft, AlignCenter, AlignRight, Scissors
} from 'lucide-react';
import { motion, AnimatePresence, number } from 'framer-motion';
import { Equalizer, EqualizerReset, IfClipHasSound } from './Equalizer';
import { TRANSITIONS_LIST } from './ItensAside';
import { EFFECT_VIDEO_INTENSITY } from '@/effectVideos';
import { QuickMenuTip, useQuickMenuTip } from './QuickMenuTip';
import {converterSpeed, reverterSpeed, convertDB, convertZoom} from '@/App'




export const useEditableValue = (interpolatedValue: number, onUpdate: (val: number) => void, type: null | string = null) => {
  const [localValue, setLocalValue] = useState(interpolatedValue);

  useEffect(() => {
    setLocalValue(interpolatedValue);
  }, [interpolatedValue]);

  const handleBlurOrEnter = (e: any) => {
    const val = parseFloat(e.currentTarget.value);
    if (!isNaN(val)) onUpdate(val);
    if (e.key === 'Enter') e.currentTarget.blur();
  };

  return { localValue, setLocalValue, handleBlurOrEnter };
};

// Subcomponent for inputs with Keyframe icon
const PropertyRow = ({ label, children, keyframable = true, activeColor = "#4f46e5", keyframeNow = false }) => (
  <div className="flex flex-col gap-2 mb-4">
    <div className="flex justify-between items-center">
      <label className="text-[10px] font-bold text-zinc-500 uppercase tracking-tighter">{label}</label>
      {keyframable && (
        <button 
          className="transition-colors"
          style={{ color: `${activeColor}80` }}
          onMouseEnter={(e) => (e.currentTarget.style.color = activeColor)}
          onMouseLeave={(e) => (e.currentTarget.style.color = `${activeColor}80`)}
        >
          {keyframeNow ? <DiamondPlus color="red" size={10} /> : <Diamond size={10} />}
        </button>
      )}
    </div>
    {children}
  </div>
);

// Defina a interface das Props para o Typescript (se estiver usando)
interface PropertiesAsideProps {
  selectedClipIds: string[];
  clips: any[];
  assets: any[];
  currentTime: number;
  currentTimeRef: React.MutableRefObject<number>;
  setClips: React.Dispatch<React.SetStateAction<any[]>>;
  updateKeyframes: (clip: any, property: string, value: any) => void;
  getInterpolatedValueWithFades: (
  timeFull: number, 
  clip: any, 
  type: 'opacity' | 'volume' | 'speed' | 'zoom' | 'position' | 'rotation3d'
  ) => any 
  knowTypeByAssetName: (name: string) => string;
  COLOR_MAP: Record<string, string>;
  availableFonts: string [];
  currentProjectPath: string | null;
  removeEffectFromClip: void;
  isRendering: boolean;
  /** O menu circular está aberto. */
  quickMenuOpen: boolean;
  /** Durante o play ou com o navegador na frente, a animação do aviso espera. */
  tipPaused: boolean;
  transitions: any[];
  setTransitions: React.Dispatch<React.SetStateAction<any[]>>;
  neighborsOf: (clip: any) => { left: any | null; right: any | null };
  addTransition: (name: string, left: any, right: any) => void;
  lockedTracks: number[];
}


// ---------------------------------------------------------------------------
// MASK SECTION
// ---------------------------------------------------------------------------

export const MASK_TYPES_VALUES = ['none', 'linear', 'radial', 'rectangle', 'heart', 'star', 'trailer'] as const;
type MaskType = typeof MASK_TYPES_VALUES[number];

export const DEFAULT_MASK = {
  type:         'none' as MaskType,
  x:            0,
  y:            0,
  scaleX:       1,
  scaleY:       1,
  rotation:     0,
  feather:      0,
  cornerRadius: 0,
  invert:       false,
};

const MaskSlider = ({
  label, value, min, max, step = 1, unit = '',
  onChange,
}: {
  label: string; value: number; min: number; max: number; step?: number;
  unit?: string; onChange: (v: number) => void;
}) => (
  <div className="mb-3">
    <div className="flex justify-between items-center mb-1">
      <span className="text-[9px] font-bold text-zinc-500 uppercase tracking-tighter">{label}</span>
      <span className="text-[9px] font-mono text-zinc-300">
        {typeof value === 'number' ? value.toFixed(step < 1 ? 2 : 0) : 0}{unit}
      </span>
    </div>
    <input
      type="range" min={min} max={max} step={step}
      value={value ?? 0}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="w-full cursor-pointer accent-sky-500"
    />
  </div>
);

const MaskSection = ({ clip, setClips, activeHex }: { clip: any; setClips: any; activeHex: string }) => {
  const { t } = useTranslation();
  const mask = clip.mask || DEFAULT_MASK;
  const maskType: MaskType = mask.type || 'none';

  const MASK_TYPES = [
    { value: 'none',      label: t('properties.mask.none')      },
    { value: 'linear',    label: t('properties.mask.linear')    },
    { value: 'radial',    label: t('properties.mask.radial')    },
    { value: 'rectangle', label: t('properties.mask.rectangle') },
    { value: 'heart',     label: t('properties.mask.heart')     },
    { value: 'star',      label: t('properties.mask.star')      },
    { value: 'trailer',   label: t('properties.mask.trailer')   },
  ];

  const update = (patch: Partial<typeof DEFAULT_MASK>) =>
    setClips((prev: any[]) =>
      prev.map(c => c.id === clip.id ? { ...c, mask: { ...DEFAULT_MASK, ...mask, ...patch } } : c)
    );

  const hasPosition   = maskType !== 'none' && maskType !== 'linear' && maskType !== 'trailer';
  const hasScaleXY    = maskType === 'radial';
  const hasScale      = maskType !== 'none' && maskType !== 'linear' && !hasScaleXY && maskType !== 'trailer';
  const hasCorner     = maskType === 'rectangle';
  const hasFeather    = maskType !== 'none';
  const hasInvert     = maskType !== 'none' && maskType !== 'linear' && maskType !== 'trailer';
  const hasAngle      = maskType === 'linear';
  const hasRotation   = maskType !== 'none' && maskType !== 'linear' && maskType !== 'trailer';
  const hasTrailer    = maskType === 'trailer';

  return (
    <section className="mb-6 p-3 bg-white/5 rounded-lg border border-white/5">
      {/* Header */}
      <div className="flex items-center gap-2 mb-4" style={{ color: '#38bdf8' }}>
        <Scissors size={12} />
        <span className="text-[9px] font-bold uppercase tracking-widest">{t('properties.mask.title')}</span>
      </div>

      {/* Type selector grid */}
      <div className="grid grid-cols-3 gap-1 mb-4">
        {MASK_TYPES.map(({ value, label }) => {
          const active = maskType === value;
          return (
            <button
              key={value}
              onClick={() => update({ type: value as MaskType })}
              className="py-1.5 rounded text-[9px] font-bold uppercase tracking-tight transition-all border"
              style={{
                borderColor: active ? '#38bdf8' : 'rgba(255,255,255,0.07)',
                background:  active ? 'rgba(56,189,248,0.15)' : 'rgba(255,255,255,0.03)',
                color:       active ? '#38bdf8' : '#71717a',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {maskType !== 'none' && (
        <div>
          {hasAngle && (
            <MaskSlider label={t('properties.mask.angle')} value={mask.rotation ?? 0} min={0} max={360} unit="°"
              onChange={(v) => update({ rotation: v })} />
          )}

          {hasPosition && (
            <div className="grid grid-cols-2 gap-2 mb-3">
              {(['x', 'y'] as const).map((axis) => (
                <div key={axis}>
                  <span className="text-[9px] font-bold text-zinc-500 uppercase tracking-tighter block mb-1">
                    {t('properties.mask.position')} {axis.toUpperCase()}
                  </span>
                  <input
                    type="number"
                    className="w-full bg-white/5 border border-white/5 rounded px-2 py-1 text-[10px] text-white outline-none focus:border-white/20"
                    value={mask[axis] ?? 0}
                    onChange={(e) => update({ [axis]: parseFloat(e.target.value) || 0 })}
                  />
                </div>
              ))}
            </div>
          )}

          {hasScaleXY && (
            <>
              <MaskSlider label={t('properties.mask.scaleX')} value={mask.scaleX ?? 1} min={0.05} max={3} step={0.01}
                onChange={(v) => update({ scaleX: v })} />
              <MaskSlider label={t('properties.mask.scaleY')} value={mask.scaleY ?? 1} min={0.05} max={3} step={0.01}
                onChange={(v) => update({ scaleY: v })} />
            </>
          )}

          {hasScale && (
            <MaskSlider label={t('properties.mask.scale')} value={mask.scaleX ?? 1} min={0.05} max={3} step={0.01}
              onChange={(v) => update({ scaleX: v, scaleY: v })} />
          )}

          {hasRotation && (
            <MaskSlider label={t('properties.mask.rotation')} value={mask.rotation ?? 0} min={0} max={360} unit="°"
              onChange={(v) => update({ rotation: v })} />
          )}

          {hasCorner && (
            <MaskSlider label={t('properties.mask.cornerRadius')} value={mask.cornerRadius ?? 0} min={0} max={100} unit="%"
              onChange={(v) => update({ cornerRadius: v })} />
          )}

          {hasFeather && (
            <MaskSlider label={t('properties.mask.feather')} value={mask.feather ?? 0} min={0} max={100}
              onChange={(v) => update({ feather: v })} />
          )}

          {hasTrailer && (
            <>
              <MaskSlider
                label={t('properties.mask.barSize')}
                value={mask.scaleY ?? 0.15}
                min={0} max={0.45} step={0.01}
                onChange={(v) => update({ scaleY: v })}
              />
              <div className="mb-3">
                <div className="flex justify-between items-center mb-1">
                  <span className="text-[9px] font-bold text-zinc-500 uppercase tracking-tighter">{t('properties.mask.center')}</span>
                  <span className="text-[9px] font-mono text-zinc-300">{(mask.y ?? 0).toFixed(0)}px</span>
                </div>
                <input
                  type="number"
                  className="w-full bg-white/5 border border-white/5 rounded px-2 py-1 text-[10px] text-white outline-none focus:border-white/20"
                  value={mask.y ?? 0}
                  onChange={(e) => update({ y: parseFloat(e.target.value) || 0 })}
                />
                <p className="text-[9px] text-zinc-600 mt-1 italic">{t('properties.mask.viewOnlyKeyframes')}</p>
              </div>
            </>
          )}

          {hasInvert && (
            <div className="flex items-center justify-between mt-3 pt-3 border-t border-white/5">
              <span className="text-[9px] font-bold text-zinc-500 uppercase tracking-tighter">{t('properties.mask.invertMask')}</span>
              <label className="relative flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={!!mask.invert}
                  onChange={(e) => update({ invert: e.target.checked })}
                />
                <div
                  className="w-8 h-4 rounded-full transition-colors duration-200 border border-white/10"
                  style={{ background: mask.invert ? '#38bdf8' : '#3f3f46' }}
                />
                <div className={`absolute top-0.5 w-3 h-3 bg-white rounded-full shadow transition-transform duration-200 ${mask.invert ? 'translate-x-4 left-0.5' : 'left-0.5'}`} />
              </label>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

// ---------------------------------------------------------------------------
// BASIC SECTION
// ---------------------------------------------------------------------------

const BasicSection = ({ clip, isVideo, isText, isAudio, isImage, activeHex, posXState, posYState, zoomState, isZoomKNow, updateKeyframes, selectedClip, availableFonts, 
  fontSizeState, setClips, resolveColor, bgDimXState, bgDimYState, COLOR_PALETTE, opacState, isOpacityKNow, rot2dState, rot3dState, volumeState, isVolumeKNow,
  speedState, isSpeedKNow, isPositionKNow, currentProjectPath, eqOpen, setEqOpen
}) => {
  const { t } = useTranslation();
  return (
  <div className="space-y-4">
    <div className="flex-1 overflow-y-auto custom-scrollbar p-4 space-y-6">
        {/* SECTION: BASIC */}
        <section>
          <div className="flex items-center gap-2 mb-4" style={{ color: activeHex }}>
            <Settings2 size={12} />
            <span className="text-[10px] font-black uppercase tracking-widest">{t('properties.basic')}</span>
          </div>

          {isText && (
            <PropertyRow label={t('properties.text')} keyframable={false}>
              <div className="flex items-center gap-2 w-full">
                <textarea 
                  className="flex-1 bg-[#090909] border border-white/10 rounded px-2 py-1 text-[10px] text-white outline-none font-mono min-h-[50px] resize-y custom-scrollbar leading-relaxed"
                  value={clip.name}
                  onChange={(e) => 
                    setClips(prev => 
                      prev.map(c => c.id === selectedClip.id ? { ...c, name: e.target.value } : c)
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.stopPropagation(); 
                    }
                  }}
                  rows={3}
                />
              </div>
            </PropertyRow>
          )}

          {(isVideo || isText || isImage) && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <PropertyRow label={t('properties.positionX')} activeColor={activeHex} keyframeNow={isPositionKNow}>
                  <input 
                    type="number" 
                    min="-4000"
                    max="4000"
                    value={posXState.localValue}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '-' || val === '') {
                        posXState.setLocalValue(val as any);
                      } else {
                        const parsed = parseFloat(val);
                        if (!isNaN(parsed)) {
                          posXState.setLocalValue(parsed);
                        }
                      }
                    }}
                    onBlur={posXState.handleBlurOrEnter}
                    onKeyDown={(e) => e.key === 'Enter' && posXState.handleBlurOrEnter(e)}
                    className="w-full bg-white/5 border border-white/5 rounded px-2 py-1 text-[10px] text-white outline-none focus:border-white/20 transition-all" 
                  />
                </PropertyRow>

                <PropertyRow label={t('properties.positionY')} activeColor={activeHex} keyframeNow={isPositionKNow}>
                  <input 
                    type="number" 
                    min="-4000"
                    max="4000"
                    value={posYState.localValue}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '-' || val === '') {
                        posYState.setLocalValue(val as any);
                      } else {
                        const parsed = parseFloat(val);
                        if (!isNaN(parsed)) {
                          posYState.setLocalValue(parsed);
                        }
                      }
                    }}
                    onBlur={posYState.handleBlurOrEnter}
                    onKeyDown={(e) => e.key === 'Enter' && posYState.handleBlurOrEnter(e)}
                    className="w-full bg-white/5 border border-white/5 rounded px-2 py-1 text-[10px] text-white outline-none focus:border-white/20 transition-all" 
                  />
                </PropertyRow>
              </div>
             
              <PropertyRow 
                label={
                  <div className="flex justify-between items-center w-full pr-2">
                    <span className="text-zinc-500">{t('properties.zoom')}</span>
                    <div className="flex items-center bg-white/5 border border-white/10 rounded px-1 w-16">
                      <input 
                        type="number" 
                        step="0.01" 
                        className="w-full bg-transparent text-[9px] font-mono text-white outline-none pr-1 py-0.5"
                        style={{ color: activeHex }}
                        value={zoomState.localValue.toFixed(2)}
                        onChange={(e) => zoomState.setLocalValue(parseFloat(e.target.value))}
                        onBlur={zoomState.handleBlurOrEnter}
                        onKeyDown={(e) => e.key === 'Enter' && zoomState.handleBlurOrEnter(e)}
                      />
                      <span className="text-[8px] text-zinc-500 pr-1">x</span>
                    </div>
                  </div>
                } 
                activeColor={activeHex}
                keyframeNow={isZoomKNow}
              >
                <input 
                  type="range" min="0.1" max="5" step="0.01" className="w-full cursor-pointer"
                  value={zoomState.localValue}
                  style={{ accentColor: activeHex }} 
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    zoomState.setLocalValue(v);
                    updateKeyframes(selectedClip, 'zoom', v);
                  }}
                />
              </PropertyRow>
            </>
          )}

          {isText && (
            <section className="mb-6 p-3 bg-white/5 rounded-lg border border-white/5">
              <div className="flex items-center gap-2 mb-4 text-amber-500">
                <Type size={12} />
                <span className="text-[9px] font-bold uppercase tracking-widest">{t('properties.typography')}</span>
              </div>

              <PropertyRow label={t('properties.fontFamily')} keyframable={false}>
                <div className="relative w-full group">
                  <select 
                    className="w-full appearance-none border border-white/10 rounded px-2 py-1 text-[10px] text-white outline-none"
                    value={selectedClip.font}
                    onChange={(e) => setClips(prev => prev.map(c => c.id === selectedClip.id ? {...c, font: e.target.value} : c))}
                  >
                    {availableFonts.map(a =>
                      <option key={a} value={a.split(/[\\/]/).pop()?.split('.')[0] || "Font"} className="bg-[#090909] text-white">
                        {a.split(/[\\/]/).pop()?.split('.')[0] || "Font"}
                      </option>
                    )}
                  </select>
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-zinc-500 group-hover:text-zinc-300 transition-colors">
                    <ChevronDown size={10} strokeWidth={3} />
                  </div>
                </div>
              </PropertyRow>

              <PropertyRow 
                label={
                  <div className="flex justify-between items-center w-full pr-2">
                    <span>{t('properties.fontSize')}</span>
                    <div className="flex items-center bg-white/5 border border-white/10 rounded px-1.5 py-0.5">
                      <input 
                        type="number" 
                        className="w-10 bg-transparent text-[9px] font-mono text-white outline-none"
                        value={Math.round(fontSizeState.localValue)}
                        onChange={(e) => fontSizeState.setLocalValue(parseFloat(e.target.value))}
                        onBlur={fontSizeState.handleBlurOrEnter}
                        onKeyDown={(e) => e.key === 'Enter' && fontSizeState.handleBlurOrEnter(e)}
                      />
                      <span className="text-[8px] ml-0.5 text-zinc-500">px</span>
                    </div>
                  </div>
                } 
                keyframable={false}
              >
                <input 
                  type="range" 
                  min="1" 
                  max="200" 
                  className="w-full accent-amber-500 cursor-pointer"
                  value={fontSizeState.localValue}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    fontSizeState.setLocalValue(v);
                    setClips(prev => prev.map(c => 
                      c.id === selectedClip.id ? { ...c, font_size: v } : c
                    ));
                  }}
                />
              </PropertyRow>

              <PropertyRow label={t('properties.textAlign')} keyframable={false}>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    { value: 'left',   icon: <AlignLeft   size={12} /> },
                    { value: 'center', icon: <AlignCenter size={12} /> },
                    { value: 'right',  icon: <AlignRight  size={12} /> },
                  ] as const).map(({ value, icon }) => {
                    const active = (selectedClip.text_align || 'left') === value;
                    return (
                      <button
                        key={value}
                        onClick={() =>
                          setClips((prev: any[]) =>
                            prev.map(c =>
                              c.id === selectedClip.id ? { ...c, text_align: value } : c
                            )
                          )
                        }
                        className="flex items-center justify-center py-1.5 rounded border transition-all"
                        style={{
                          borderColor: active ? '#f59e0b' : 'rgba(255,255,255,0.07)',
                          background:  active ? 'rgba(245,158,11,0.15)' : 'rgba(255,255,255,0.03)',
                          color:       active ? '#f59e0b' : '#71717a',
                        }}
                        title={value.charAt(0).toUpperCase() + value.slice(1)}
                      >
                        {icon}
                      </button>
                    );
                  })}
                </div>
              </PropertyRow>

              <PropertyRow label={t('properties.fontColor')} keyframable={false}>
                <div className="flex items-center gap-2">
                  <div className="relative w-6 h-6 rounded border border-white/10 overflow-hidden cursor-pointer">
                    <div className="w-full h-full" style={{ backgroundColor: resolveColor(selectedClip.font_color) }} />
                    <input 
                      type="color"
                      className="absolute inset-0 opacity-0 cursor-pointer"
                      value={resolveColor(selectedClip.font_color).startsWith('#') ? resolveColor(selectedClip.font_color) : '#ffffff'}
                      onChange={(e) => setClips(prev => prev.map(c => c.id === selectedClip.id ? { ...c, font_color: e.target.value } : c))}
                    />
                  </div>
                  <input 
                    list="color-options"
                    type="text"
                    className="flex-1 bg-[#090909] border border-white/10 rounded px-2 py-1 text-[10px] text-white outline-none font-mono"
                    value={selectedClip.font_color || ''}
                    onChange={(e) => setClips(prev => prev.map(c => c.id === selectedClip.id ? { ...c, font_color: e.target.value } : c))}
                  />
                </div>
              </PropertyRow>

              <PropertyRow label={t('properties.textBgColor')} keyframable={false}>
                <div className="flex items-center gap-2">
                  <div className="relative w-6 h-6 rounded border border-white/10 overflow-hidden cursor-pointer checkerboard-bg group">
                    <div 
                      className="w-full h-full transition-colors" 
                      style={{ backgroundColor: resolveColor(selectedClip.font_bgcolor) }} 
                    />
                    <input 
                      type="color"
                      className="absolute inset-0 opacity-0 cursor-pointer"
                      disabled={selectedClip.font_bgcolor === 'transparent'}
                      value={resolveColor(selectedClip.font_bgcolor).startsWith('#') ? resolveColor(selectedClip.font_bgcolor) : '#000000'}
                      onChange={(e) => setClips(prev => prev.map(c => c.id === selectedClip.id ? { ...c, font_bgcolor: e.target.value } : c))}
                    />
                  </div>
                  <div className="flex-1 relative flex items-center gap-1">
                    <input 
                      list="color-options"
                      type="text"
                      className="flex-1 bg-[#090909] border border-white/10 rounded px-2 py-1 text-[10px] text-white outline-none font-mono"
                      placeholder="transparent, #hex, name..."
                      value={selectedClip.font_bgcolor || 'transparent'}
                      onChange={(e) => setClips(prev => prev.map(c => c.id === selectedClip.id ? { ...c, font_bgcolor: e.target.value } : c))}
                    />
                    <button 
                      onClick={() => setClips(prev => prev.map(c => c.id === selectedClip.id ? { ...c, font_bgcolor: 'transparent' } : c))}
                      className="p-1 hover:bg-white/10 rounded text-zinc-500 hover:text-white transition-colors"
                      title={t('properties.setTransparent')}
                    >
                      <Wind size={12} />
                    </button>
                  </div>
                </div>
              </PropertyRow>

              <datalist id="color-options">
                {Object.keys(COLOR_PALETTE).map(name => (
                  <option key={name} value={name} />
                ))}
              </datalist>

              <div className="mt-4 border-t border-white/5 pt-4">
                <PropertyRow label={t('properties.bgSizeWH')} keyframable={false}>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex items-center bg-white/5 border border-white/10 rounded px-2">
                      <span className="text-[8px] text-zinc-600 font-bold mr-2 uppercase">W</span>
                      <input type="number" className="bg-transparent w-full py-1 text-[10px] text-white outline-none font-mono text-right"
                        value={Math.round(bgDimXState.localValue)}
                        onChange={(e) => bgDimXState.setLocalValue(parseFloat(e.target.value))}
                        onBlur={bgDimXState.handleBlurOrEnter}
                        min="0"
                        max="4000"
                      />
                    </div>
                    <div className="flex items-center bg-white/5 border border-white/10 rounded px-2">
                      <span className="text-[8px] text-zinc-600 font-bold mr-2 uppercase">H</span>
                      <input type="number" className="bg-transparent w-full py-1 text-[10px] text-white outline-none font-mono text-right"
                        value={Math.round(bgDimYState.localValue)}
                        min="0"
                        max="4000"
                        onChange={(e) => bgDimYState.setLocalValue(parseFloat(e.target.value))}
                        onBlur={bgDimYState.handleBlurOrEnter}
                      />
                    </div>
                  </div>
                </PropertyRow>
              </div>
            </section>
          )}

          {/* STROKE & SHADOW */}
          {isText && (
            <section className="mb-6 p-3 bg-white/5 rounded-lg border border-white/5">
              <div className="flex items-center gap-2 mb-4 text-amber-500">
                <Layers size={12} />
                <span className="text-[9px] font-bold uppercase tracking-widest">{t('properties.strokeShadow')}</span>
              </div>

              {/* Stroke */}
              <PropertyRow
                label={
                  <div className="flex justify-between items-center w-full pr-2">
                    <span>{t('properties.strokeWidth')}</span>
                    <div className="flex items-center bg-white/5 border border-white/10 rounded px-1.5 py-0.5">
                      <input
                        type="number"
                        className="w-10 bg-transparent text-[9px] font-mono text-white outline-none"
                        value={Math.round(selectedClip.font_stroke?.width ?? 0)}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          setClips(prev => prev.map(c =>
                            c.id === selectedClip.id ? { ...c, font_stroke: { ...(c.font_stroke || {}), width: v } } : c
                          ));
                        }}
                      />
                      <span className="text-[8px] ml-0.5 text-zinc-500">px</span>
                    </div>
                  </div>
                }
                keyframable={false}
              >
                <input
                  type="range"
                  min="0"
                  max="20"
                  step="1"
                  className="w-full accent-amber-500 cursor-pointer"
                  value={selectedClip.font_stroke?.width ?? 0}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setClips(prev => prev.map(c =>
                      c.id === selectedClip.id ? { ...c, font_stroke: { ...(c.font_stroke || {}), width: v } } : c
                    ));
                  }}
                />
              </PropertyRow>

              <PropertyRow label={t('properties.strokeColor')} keyframable={false}>
                <div className="flex items-center gap-2">
                  <div className="relative w-6 h-6 rounded border border-white/10 overflow-hidden cursor-pointer">
                    <div className="w-full h-full" style={{ backgroundColor: selectedClip.font_stroke?.color || '#000000' }} />
                    <input
                      type="color"
                      className="absolute inset-0 opacity-0 cursor-pointer"
                      value={selectedClip.font_stroke?.color || '#000000'}
                      onChange={(e) => setClips(prev => prev.map(c =>
                        c.id === selectedClip.id ? { ...c, font_stroke: { ...(c.font_stroke || {}), color: e.target.value } } : c
                      ))}
                    />
                  </div>
                  <input
                    list="color-options"
                    type="text"
                    className="flex-1 bg-[#090909] border border-white/10 rounded px-2 py-1 text-[10px] text-white outline-none font-mono"
                    value={selectedClip.font_stroke?.color || '#000000'}
                    onChange={(e) => setClips(prev => prev.map(c =>
                      c.id === selectedClip.id ? { ...c, font_stroke: { ...(c.font_stroke || {}), color: e.target.value } } : c
                    ))}
                  />
                </div>
              </PropertyRow>

              {/* Shadow */}
              <div className="mt-4 border-t border-white/5 pt-4">
                <PropertyRow
                  label={
                    <div className="flex justify-between items-center w-full pr-2">
                      <span>{t('properties.shadowIntensity')}</span>
                      <div className="flex items-center bg-white/5 border border-white/10 rounded px-1.5 py-0.5">
                        <input
                          type="number"
                          step="0.05"
                          className="w-10 bg-transparent text-[9px] font-mono text-white outline-none"
                          value={(selectedClip.font_shine?.intensity ?? 0).toFixed(2)}
                          onChange={(e) => {
                            const v = Math.max(0, Math.min(1, Number(e.target.value) || 0));
                            setClips(prev => prev.map(c =>
                              c.id === selectedClip.id ? { ...c, font_shine: { ...(c.font_shine || {}), intensity: v } } : c
                            ));
                          }}
                        />
                      </div>
                    </div>
                  }
                  keyframable={false}
                >
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    className="w-full accent-amber-500 cursor-pointer"
                    value={selectedClip.font_shine?.intensity ?? 0}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setClips(prev => prev.map(c =>
                        c.id === selectedClip.id ? { ...c, font_shine: { ...(c.font_shine || {}), intensity: v } } : c
                      ));
                    }}
                  />
                </PropertyRow>

                <PropertyRow
                  label={
                    <div className="flex justify-between items-center w-full pr-2">
                      <span>{t('properties.shadowSize')}</span>
                      <div className="flex items-center bg-white/5 border border-white/10 rounded px-1.5 py-0.5">
                        <input
                          type="number"
                          className="w-10 bg-transparent text-[9px] font-mono text-white outline-none"
                          value={Math.round(selectedClip.font_shine?.size ?? 0)}
                          onChange={(e) => {
                            const v = Math.max(0, Number(e.target.value) || 0);
                            setClips(prev => prev.map(c =>
                              c.id === selectedClip.id ? { ...c, font_shine: { ...(c.font_shine || {}), size: v } } : c
                            ));
                          }}
                        />
                        <span className="text-[8px] ml-0.5 text-zinc-500">px</span>
                      </div>
                    </div>
                  }
                  keyframable={false}
                >
                  <input
                    type="range"
                    min="0"
                    max="60"
                    step="1"
                    className="w-full accent-amber-500 cursor-pointer"
                    value={selectedClip.font_shine?.size ?? 0}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setClips(prev => prev.map(c =>
                        c.id === selectedClip.id ? { ...c, font_shine: { ...(c.font_shine || {}), size: v } } : c
                      ));
                    }}
                  />
                </PropertyRow>

                <PropertyRow label={t('properties.shadowColor')} keyframable={false}>
                  <div className="flex items-center gap-2">
                    <div className="relative w-6 h-6 rounded border border-white/10 overflow-hidden cursor-pointer">
                      <div className="w-full h-full" style={{ backgroundColor: selectedClip.font_shine?.color || '#ffffff' }} />
                      <input
                        type="color"
                        className="absolute inset-0 opacity-0 cursor-pointer"
                        value={selectedClip.font_shine?.color || '#ffffff'}
                        onChange={(e) => setClips(prev => prev.map(c =>
                          c.id === selectedClip.id ? { ...c, font_shine: { ...(c.font_shine || {}), color: e.target.value } } : c
                        ))}
                      />
                    </div>
                    <input
                      list="color-options"
                      type="text"
                      className="flex-1 bg-[#090909] border border-white/10 rounded px-2 py-1 text-[10px] text-white outline-none font-mono"
                      value={selectedClip.font_shine?.color || '#ffffff'}
                      onChange={(e) => setClips(prev => prev.map(c =>
                        c.id === selectedClip.id ? { ...c, font_shine: { ...(c.font_shine || {}), color: e.target.value } } : c
                      ))}
                    />
                  </div>
                </PropertyRow>
              </div>
            </section>
          )}

          {/* VOLUME */}
          {(!isImage && !isText) && (
            <PropertyRow 
              label={
                <div className="flex justify-between items-center w-full pr-2">
                  <span>{t('properties.volume')}</span>
                  <div className="flex items-center bg-white/5 border border-white/10 rounded px-1 w-20">
                    <input 
                      type="number" 
                      className="w-full bg-transparent text-[9px] font-mono text-white text-center outline-none pr-1"
                      style={{ color: activeHex }}
                      value={Math.round(volumeState.localValue * 100)/100 || 0}
                      onChange={(e) => volumeState.setLocalValue(parseFloat(e.target.value))}
                      onBlur={volumeState.handleBlurOrEnter}
                      onKeyDown={(e) => e.key === 'Enter' && volumeState.handleBlurOrEnter(e)}
                    />
                    <span className="text-[8px] ml-0.5 text-zinc-500"> DB</span>
                  </div>
                </div>
              }
              activeColor={activeHex}
              keyframeNow={isVolumeKNow}
            >
              <input 
                type="range" min="-20" max="20" step="1" className="w-full cursor-pointer"
                value={volumeState.localValue || 0}
                style={{ accentColor: activeHex }} 
                onChange={(e) => {
                  const v = e.target.value;
                  volumeState.setLocalValue(v);
                  updateKeyframes(selectedClip, 'volume', v);
                }}
              />
            </PropertyRow>
          )}

          {/* EQUALIZER */}
          <IfClipHasSound clip={selectedClip} kind={isAudio ? 'audio' : isVideo ? 'video' : ''} projectPath={currentProjectPath}>
            <section className="mb-4 bg-white/5 rounded-lg border border-white/5">
              <div className="flex items-center pr-2">
                <button type="button" aria-expanded={eqOpen} onClick={() => setEqOpen(!eqOpen)}
                  className="flex flex-1 items-center gap-2 p-3 text-zinc-500 transition-colors hover:text-zinc-300">
                  <ChevronDown size={12} className={`transition-transform duration-200 ${eqOpen ? 'rotate-180' : ''}`} />
                  <span className="text-[10px] font-bold uppercase tracking-tighter">{t('properties.equalizer')}</span>
                  {/* Fechado, a bolinha avisa que este clip está equalizado */}
                  {!eqOpen && selectedClip.eq?.some((db: number) => db !== 0) && (
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: activeHex }} />
                  )}
                </button>
                {eqOpen && (
                  <EqualizerReset value={selectedClip.eq}
                    onReset={() => setClips(prev => prev.map(c => c.id === selectedClip.id ? { ...c, eq: undefined } : c))} />
                )}
              </div>
              {eqOpen && (
                <div className="px-3 pb-3">
                  <Equalizer value={selectedClip.eq} color={activeHex}
                    onChange={(eq) => setClips(prev => prev.map(c => c.id === selectedClip.id ? { ...c, eq } : c))} />
                </div>
              )}
            </section>
          </IfClipHasSound>

          {/* OPACITY */}
          {(isVideo || isText || isImage) && (
            <PropertyRow 
              label={
                <div className="flex justify-between items-center w-full pr-2">
                  <span>{t('properties.opacity')}</span>
                  <div className="relative flex items-center">
                    <input 
                      type="number" 
                      className="w-10 bg-white/5 border border-white/10 rounded px-1 py-0.5 text-[9px] font-mono text-right outline-none focus:border-white/20 transition-colors"
                      style={{ color: activeHex }}
                      value={Math.round(opacState.localValue * 100)}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        opacState.setLocalValue(v / 100);
                      }}
                      onBlur={(e) => {
                        const v = parseFloat(e.currentTarget.value) / 100;
                        updateKeyframes(selectedClip, 'opacity', v);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const v = parseFloat(e.currentTarget.value) / 100;
                          updateKeyframes(selectedClip, 'opacity', v);
                          e.currentTarget.blur();
                        }
                      }}
                    />
                    <span className="text-[8px] ml-0.5 opacity-50">%</span>
                  </div>
                </div>
              } 
              activeColor={activeHex} 
              keyframeNow={isOpacityKNow}
            >
              <div className="flex items-center gap-3">
                <input 
                  type="range" 
                  min="0" 
                  max="1" 
                  step="0.01" 
                  className="flex-1 accent-indigo-600"
                  value={opacState.localValue}
                  style={{ accentColor: activeHex }} 
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    opacState.setLocalValue(v);
                    updateKeyframes(selectedClip, 'opacity', v);
                  }}
                />
              </div>
            </PropertyRow>
          )}
          
          {/* SPEED */}
          {(!isText && !isImage) && (
            <PropertyRow
              label={t('properties.speed')}
              activeColor={activeHex}
              keyframable={true}
              keyframeNow={isSpeedKNow}
            >
              <div className="flex items-center gap-3">
                <Wind size={12} className="text-sky-400 shrink-0" color={activeHex} />
                <input
                  type="range"
                  min={0.1}
                  max={10}
                  step={0.01}
                  value={speedState.localValue}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    speedState.setLocalValue(v);
                    updateKeyframes(selectedClip, 'speed', v);
                  }}
                  className="flex-1 accent-indigo-600"
                  style={{ accentColor: activeHex }} 
                />
                <div className="flex items-center bg-white/5 border border-white/10 rounded px-1 w-16">
                  <input
                    type="number"
                    min={0.1}
                    max={10}
                    step={0.01}
                    value={speedState.localValue.toFixed(2)}
                    style={{ color: activeHex }} 
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (!isNaN(val)) speedState.setLocalValue(Math.max(0.1, Math.min(10, val)));
                    }}
                    onBlur={speedState.handleBlurOrEnter}
                    onKeyDown={(e) => e.key === 'Enter' && speedState.handleBlurOrEnter(e)}
                    className="w-full bg-transparent text-[9px] font-mono text-white outline-none pr-1 py-0.5"
                  />
                  <span className="text-[9px] text-zinc-500"> X </span>
                </div>
              </div>
            </PropertyRow>
          )}

          {/* REVERSE */}
          <div className="flex items-center justify-between px-1 mt-1">
            <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">{t('properties.reverse')}</span>
            <label className="relative flex items-center gap-2 cursor-pointer select-none">
              <div className="relative">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={selectedClip?.reverse === -1}
                  onChange={(e) => {
                    setClips(prev =>
                      prev.map(c =>
                        c.id === selectedClip.id
                          ? { ...c, reverse: e.target.checked ? -1 : 1 }
                          : c
                      )
                    );
                  }}
                />
                <div
                  className="w-8 h-4 rounded-full transition-colors duration-200 peer-checked:bg-indigo-600 bg-zinc-700 border border-white/10"
                  style={{ ...(selectedClip?.reverse === -1 ? { backgroundColor: activeHex } : {}) }}
                />
                <div className="absolute top-0.5 left-0.5 w-3 h-3 bg-white rounded-full shadow transition-transform duration-200 peer-checked:translate-x-4" />
              </div>
              <span
                className="text-[9px] font-black uppercase tracking-widest transition-colors"
                style={{ color: selectedClip?.reverse === -1 ? activeHex : undefined }}
              >
                {selectedClip?.reverse === -1 ? t('properties.on') : t('properties.off')}
              </span>
            </label>
          </div>

          {/* ROTATION */}
          {(isVideo || isText || isImage) && (
            <div className="grid grid-cols-2 gap-2 mt-2">
              <PropertyRow label={t('properties.rotation')} activeColor={activeHex}>
                <input 
                  type="number" 
                  className="bg-white/5 border border-white/5 rounded px-2 py-1 text-[10px] text-white outline-none focus:border-white/20 transition-all w-full"
                  value={rot2dState.localValue}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '-' || val === '') {
                      rot2dState.setLocalValue(val as any);
                    } else {
                      const parsed = parseFloat(val);
                      if (!isNaN(parsed)) {
                        rot2dState.setLocalValue(parsed);
                      }
                    }
                  }}
                  onBlur={rot2dState.handleBlurOrEnter}
                  onKeyDown={(e) => e.key === 'Enter' && rot2dState.handleBlurOrEnter(e)}
                />
              </PropertyRow>

              <PropertyRow label={t('properties.rotation3d')} activeColor={activeHex}>
                <input 
                  type="number" 
                  className="bg-white/5 border border-white/5 rounded px-2 py-1 text-[10px] text-white outline-none focus:border-white/20 transition-all w-full"
                  value={rot3dState.localValue}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '-' || val === '') {
                      rot3dState.setLocalValue(val as any);
                    } else {
                      const parsed = parseFloat(val);
                      if (!isNaN(parsed)) {
                        rot3dState.setLocalValue(parsed);
                      }
                    }
                  }}
                  onBlur={rot3dState.handleBlurOrEnter}
                  onKeyDown={(e) => e.key === 'Enter' && rot3dState.handleBlurOrEnter(e)}
                />
              </PropertyRow>
            </div>
          )}
        </section>

        {/* SECTION: MASK */}
        {(isVideo || isImage || isText) && (
          <MaskSection clip={selectedClip} setClips={setClips} activeHex={activeHex} />
        )}

        {/* SECTION: VIDEO FADES */}
        {!isAudio && (
          <section className="mb-8 p-3 bg-white/5 rounded-lg border border-white/5">
            <div className="flex items-center gap-2 mb-3 text-zinc-400">
              <Wind size={12} />
              <span className="text-[9px] font-bold uppercase tracking-widest">{t('properties.videoTransitions')}</span>
            </div>
            <div className="grid grid-cols-2 gap-4 mb-6">
              <div className="p-2 bg-white/5 rounded border border-white/5">
                <label className="text-[8px] text-zinc-500 uppercase block mb-1">{t('properties.videoFadeIn')}</label>
                <div className="flex items-center bg-[#090909] border border-white/10 rounded px-2 py-1 focus-within:border-emerald-500/50 transition-colors">
                  <input 
                    type="number" step="0.1" className="w-full bg-transparent text-[10px] text-white outline-none"
                    value={selectedClip.fadein || 0}
                    onChange={(e) => setClips(prev => prev.map(c => c.id === selectedClip.id ? {...c, fadein: parseFloat(e.target.value)} : c))}
                  />
                </div>
              </div>
              <div className="p-2 bg-white/5 rounded border border-white/5">
                <label className="text-[8px] text-zinc-500 uppercase block mb-1">{t('properties.videoFadeOut')}</label>
                <div className="flex items-center bg-[#090909] border border-white/10 rounded px-2 py-1 focus-within:border-emerald-500/50 transition-colors">
                  <input 
                    type="number" step="0.1" className="w-full bg-transparent text-[10px] text-white outline-none"
                    value={selectedClip.fadeout || 0}
                    onChange={(e) => setClips(prev => prev.map(c => c.id === selectedClip.id ? {...c, fadeout: parseFloat(e.target.value)} : c))}
                  />
                </div>
              </div>
            </div>
          </section>
        )}

        {/* SECTION: AUDIO FADES */}
        {!isText && (
          <section className="mb-8 p-3 bg-white/5 rounded-lg border border-white/5">
            <div className="flex items-center gap-2 mb-3 text-zinc-400">
              <Wind size={12} />
              <span className="text-[9px] font-bold uppercase tracking-widest">{t('properties.audioTransitions')}</span>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-[8px] text-zinc-500 uppercase font-bold tracking-tight">{t('properties.fadeInS')}</label>
                <div className="flex items-center bg-[#090909] border border-white/10 rounded px-2 py-1 focus-within:border-emerald-500/50 transition-colors">
                  <input 
                    type="number" 
                    step="0.1" 
                    min="0"
                    className="w-full bg-transparent text-[10px] text-white outline-none" 
                    value={selectedClip.fadeinAudio || 0}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      setClips(prev => prev.map(c => 
                        c.id === selectedClip.id ? { ...c, fadeinAudio: val } : c
                      ));
                    }}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-[8px] text-zinc-500 uppercase font-bold tracking-tight">{t('properties.fadeOutS')}</label>
                <div className="flex items-center bg-[#090909] border border-white/10 rounded px-2 py-1 focus-within:border-emerald-500/50 transition-colors">
                  <input 
                    type="number" 
                    step="0.1" 
                    min="0"
                    className="w-full bg-transparent text-[10px] text-white outline-none"
                    value={selectedClip.fadeoutAudio || 0}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value) || 0;
                      setClips(prev => prev.map(c => 
                        c.id === selectedClip.id ? { ...c, fadeoutAudio: val } : c
                      ));
                    }}
                  />
                </div>
              </div>
            </div>
          </section>
        )}

        {/* SECTION: BLEND MODE */}
        {(isVideo || isText || isImage) && (
          <section className="mt-4 pt-4 border-t border-white/5">
            <PropertyRow label={t('properties.blendingMode')} keyframable={false}>
              <div className="relative w-full group">
                <select 
                  className="appearance-none w-full bg-white/5 border border-white/10 rounded px-2 py-1.5 text-[10px] text-zinc-200 outline-none focus:border-indigo-500/50 focus:bg-white/10 transition-all cursor-pointer pr-8"
                  value={selectedClip.blendmode || 'normal'}
                  onChange={(e) => setClips(prev => prev.map(c => c.id === selectedClip.id ? {...c, blendmode: e.target.value} : c))}
                >
                  <option value="normal"   className="bg-[#090909] text-white">Normal</option>
                  <option value="screen"   className="bg-[#090909] text-white">Screen</option>
                  <option value="add"      className="bg-[#090909] text-white">Add</option>
                  <option value="multiply" className="bg-[#090909] text-white">Multiply</option>
                  <option value="overlay"  className="bg-[#090909] text-white">Overlay</option>
                </select>
                <div className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-zinc-500 group-hover:text-zinc-300 transition-colors">
                  <ChevronDown size={10} strokeWidth={3} />
                </div>
              </div>
            </PropertyRow>

            <div className="opacity-40 pointer-events-none">
              <PropertyRow label={t('properties.maskBeta')} keyframable={false}>
                <div className="h-20 border-2 border-dashed border-white/10 rounded flex flex-col items-center justify-center gap-1">
                  <Layers size={16} />
                  <span className="text-[8px] uppercase font-bold">{t('properties.dropMaskHere')}</span>
                </div>
              </PropertyRow>
            </div>
          </section>
        )}
      </div>
    <p className="text-[10px] text-zinc-500 uppercase font-bold px-4">{t('properties.transformCompositing')}</p>
  </div>
  );
};

// ---------------------------------------------------------------------------
// EFFECTS SECTION
// ---------------------------------------------------------------------------

export const EffectControl = ({ effect, onUpdate }) => {
  const { t } = useTranslation();

  const renderSlider = (label: string, attr: string, min: number, max: number, step: number, unset = (min + max) / 2) => (
    <div className="mt-3 space-y-1.5">
      <div className="flex justify-between items-center px-1">
        <label className="text-[9px] text-zinc-500 uppercase font-black tracking-widest">{label}</label>
        <span className="text-[10px] text-violet-400 font-mono font-bold">
          {typeof effect[attr] === 'number' ? effect[attr].toFixed(step < 1 ? 2 : 0) : '0'}
        </span>
      </div>
      <input 
        type="range" 
        min={min} 
        max={max} 
        step={step}
        value={effect[attr] ?? unset}
        onChange={(e) => onUpdate({ [attr]: parseFloat(e.target.value) })}
        className="w-full h-1.5 bg-black/40 rounded-lg appearance-none cursor-pointer accent-violet-500 hover:accent-violet-400 transition-all"
      />
    </div>
  );

  const renderToggle = (label: string, attr: string) => (
    <div className="mt-3 flex items-center justify-between bg-white/5 p-2 rounded-md border border-white/5">
      <label className="text-[9px] text-zinc-400 uppercase font-black tracking-widest">{label}</label>
      <button
        onClick={() => onUpdate({ [attr]: !effect[attr] })}
        className={`w-8 h-4 rounded-full transition-colors relative ${effect[attr] ? 'bg-violet-600' : 'bg-zinc-700'}`}
      >
        <div className={`absolute top-1 w-2 h-2 bg-white rounded-full transition-all ${effect[attr] ? 'left-5' : 'left-1'}`} />
      </button>
    </div>
  );

  const renderColor = (label: string, attr: string, fallback: string) => (
    <div className="mt-3 space-y-1.5">
      <label className="text-[9px] text-zinc-500 uppercase font-black tracking-widest px-1 block">{label}</label>
      <div className="flex items-center gap-2">
        <div className="relative w-6 h-6 rounded border border-white/10 overflow-hidden cursor-pointer">
          <div className="w-full h-full" style={{ backgroundColor: effect[attr] || fallback }} />
          <input
            type="color"
            className="absolute inset-0 opacity-0 cursor-pointer"
            value={effect[attr] || fallback}
            onChange={(e) => onUpdate({ [attr]: e.target.value })}
          />
        </div>
        <input
          type="text"
          className="flex-1 bg-[#090909] border border-white/10 rounded px-2 py-1 text-[10px] text-white outline-none font-mono"
          value={effect[attr] || fallback}
          onChange={(e) => onUpdate({ [attr]: e.target.value })}
        />
      </div>
    </div>
  );

  switch (effect.name) {
    case 'typewrite':
    case 'pop_in':
    case 'glitch_text':
      return renderSlider(t('properties.effects_.revealDuration'), 'duration', 0.1, 5, 0.1);
    case 'neon':
    case 'glow':
      // PRO/Ultimate. A validação de acesso não acontece aqui — esse card só
      // deveria existir em clip.effects se o drop já passou pelo gate do
      // Rust (App.tsx → hasPlanAccess), e o desenho de verdade é
      // regatado de novo no render (Render.tsx), então ajustar esses
      // sliders não desbloqueia nada por si só.
      return (
        <>
          {renderSlider(t('properties.effects_.glowSize'), 'size', 0, 40, 1)}
          {renderSlider(t('properties.effects_.glowIntensity'), 'intensity', 0, 1, 0.05)}
          {renderColor(t('properties.effects_.glowColor'), 'color', effect.name === 'neon' ? '#ff2bd6' : '#ffffff')}
        </>
      );
    case 'camera_shake':
      return (
        <>
          {renderSlider(t('properties.effects_.verticalIntensity'), 'vIntensity', 0, 50, 1, 0)}
          {renderSlider(t('properties.effects_.horizontalIntensity'), 'hIntensity', 0, 50, 1, 0)}
          {renderSlider(t('properties.effects_.frequency'), 'frequency', 0, 50, 1, 0)}
        </>
      );
    case 'chromatic_aberration':
    case 'blur':
    case 'glitch_rgb':
    case 'glitch_flash':
    case 'film_grain':
    case 'rain':
    case 'smoke_fog':
      return renderSlider(t('properties.effects_.intensity'), 'intensity', 0, 100, 1);
    case 'film_grain_dust':
    case 'vhs_1':
    case 'vhs_2':
    case 'vhs_3':
    case 'vhs_4':
    case 'vhs_all':
      return renderSlider(t('properties.effects_.intensity'), 'intensity', 0, 100, 1, EFFECT_VIDEO_INTENSITY);
    case 'microphone':
    case 'alien':
      return renderToggle(t('properties.effects_.effectActive'), 'active');
    case 'pitch':
      return renderSlider(t('properties.effects_.pitch'), 'intensity', -24, 24, 1);
    default:
      return (
        <div className="mt-2 text-[8px] text-zinc-600 uppercase italic">
          {t('properties.effects_.noParams')}
        </div>
      );
  }
};

const EffectsSection = ({ clip, setClips, removeEffectFromClip }) => {
  const { t } = useTranslation();

  const updateEffectParams = (instanceId: string, newParams: any) => {
    setClips((prev: any[]) => prev.map(c => {
      if (c.id !== clip.id) return c;
      return {
        ...c,
        effects: c.effects.map((eff: any) => 
          eff.instanceId === instanceId ? { ...eff, ...newParams } : eff
        )
      };
    }));
  };

  return (
    <div className="p-4 space-y-4 select-none">
      <div className="flex items-center justify-between">
        <h3 className="text-[10px] font-black uppercase tracking-[0.2em] text-purple-500">
          {t('properties.appliedEffects')}
        </h3>
        <div className="px-2 py-0.5 bg-purple-500/10 border border-purple-500/20 rounded text-[9px] font-bold text-purple-400">
          {clip.effects?.length || 0}
        </div>
      </div>

      <div className="space-y-3">
        {clip.effects && clip.effects.length > 0 ? (
          clip.effects.map((eff, index) => (
            <motion.div 
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              key={eff.instanceId || index} 
              className="bg-zinc-900/80 border border-white/5 rounded-xl p-4 shadow-xl"
            >
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className={`p-2 rounded-lg ${eff.category === 'audio' ? 'bg-fuchsia-500/20' : eff.category === 'text' ? 'bg-cyan-500/20' : 'bg-purple-500/20'}`}>
                    {eff.category === 'text'
                      ? <Type size={14} className="text-cyan-400" />
                      : <Sparkles size={14} className={eff.category === 'audio' ? 'text-fuchsia-400' : 'text-purple-400'} />}
                  </div>
                  <div>
                    <h4 className="text-[11px] font-black text-white  tracking-tighter">
                      {t(`effects.${eff.category.toLowerCase()}.${eff.name.toLowerCase()}`)}
                    </h4>
                    <span className="text-[8px] text-zinc-500 uppercase font-bold tracking-widest">
                      {eff.category === 'audio' ? t('properties.effects_.audio') : eff.category === 'text' ? t('properties.effects_.text') : t('properties.effects_.video')}
                    </span>
                  </div>
                </div>
                <button 
                  onClick={() => removeEffectFromClip(clip.id, eff.id)}
                  className="p-2 text-zinc-600 hover:text-red-500 hover:bg-red-500/10 rounded-full transition-all active:scale-90"
                >
                  <X size={14} />
                </button>
              </div>

              <div className="pt-2 border-t border-white/5">
                <EffectControl 
                  effect={eff} 
                  onUpdate={(params) => updateEffectParams(eff.instanceId, params)} 
                />
              </div>
            </motion.div>
          ))
        ) : (
          <div className="py-20 flex flex-col items-center justify-center border-2 border-dashed border-white/5 rounded-2xl opacity-30">
            <Sparkles size={32} className="text-zinc-500 mb-3" />
            <p className="text-[9px] font-black uppercase tracking-widest text-zinc-400">
              {t('properties.dragEffectOnClip')}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// TRANSITIONS SECTION
// ---------------------------------------------------------------------------

type TransitionsProps = Pick<PropertiesAsideProps, 'clips' | 'transitions' | 'setTransitions' | 'neighborsOf' | 'addTransition' | 'lockedTracks'>;

const TransitionSelect = ({ value, label, onChange }: { value: string; label: string; onChange: (name: string) => void }) => {
  const { t } = useTranslation();
  return (
    <div className="relative flex-1 min-w-0">
      <select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}
        className="appearance-none w-full bg-white/5 border border-white/10 rounded px-2 py-1.5 pr-6 text-[10px] text-zinc-200 outline-none focus:border-white/30 cursor-pointer">
        {!value && <option value="" className="bg-[#090909] text-white">{label}</option>}
        {TRANSITIONS_LIST.map(({ id }) => (
          <option key={id} value={id} className="bg-[#090909] text-white">{t(`transitions.${id}`)}</option>
        ))}
      </select>
      <ChevronDown size={10} className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-zinc-500" />
    </div>
  );
};

const TransitionsSection = ({ clip, isAudio, activeHex, clips, transitions, setTransitions, neighborsOf, addTransition, lockedTracks }:
  TransitionsProps & { clip: any; isAudio: boolean; activeHex: string }) => {
  const { t } = useTranslation();
  const own = transitions.filter((tr) => tr.clipLeftId === clip.id || tr.clipRightId === clip.id);
  const change = (id: string, patch: any) => setTransitions((prev) => prev.map((tr) => (tr.id === id ? { ...tr, ...patch } : tr)));
  const byId = (id: string) => clips.find((c) => c.id === id);

  // Junções deste clip que ainda não têm transição
  const canAdd = !isAudio && !lockedTracks.includes(Number(clip.trackId));
  const { left, right } = neighborsOf(clip);
  const free = !canAdd ? [] : [
    { arrow: '←', neighbor: left, pair: [left, clip] },
    { arrow: '→', neighbor: right, pair: [clip, right] },
  ].filter(({ neighbor, pair }) => neighbor && !own.some((tr) => tr.clipLeftId === pair[0].id && tr.clipRightId === pair[1].id));

  return (
    <div className="p-4 space-y-4">
      <h3 className="text-[10px] font-black uppercase tracking-widest" style={{ color: activeHex }}>{t('properties.transitionSettings')}</h3>

      {own.map((tr) => (
        <section key={tr.id} className="p-3 bg-white/5 rounded-lg border border-white/5">
          <div className="flex items-center gap-2 mb-3">
            <TransitionSelect value={tr.name} label={t('properties.transitions')} onChange={(name) => change(tr.id, { name })} />
            <button type="button" title={t('timeline.removeTransition')} aria-label={t('timeline.removeTransition')}
              onClick={() => setTransitions((prev) => prev.filter((x) => x.id !== tr.id))}
              className="shrink-0 rounded-full p-1 text-zinc-400 transition-colors hover:bg-red-500/20 hover:text-red-400">
              <X size={12} />
            </button>
          </div>
          {/* Mesmo limite de arrastar na timeline: até metade de cada clip */}
          {([['durationLeft', tr.clipLeftId, '←'], ['durationRight', tr.clipRightId, '→']] as const).map(([key, id, arrow]) => (
            <div key={key} className="mb-2">
              <div className="flex justify-between gap-2 mb-1 text-[9px]">
                <span className="truncate text-zinc-500">{arrow} {byId(id)?.name}</span>
                <span className="shrink-0 font-mono text-zinc-300">{Number(tr[key]).toFixed(2)}s</span>
              </div>
              <input type="range" aria-label={`${arrow} ${byId(id)?.name ?? ''}`} min={0.05} max={Math.max(0.05, (byId(id)?.duration ?? 20) * 0.5)} step={0.01}
                value={tr[key]} onChange={(e) => change(tr.id, { [key]: parseFloat(e.target.value) })}
                className="w-full cursor-pointer" style={{ accentColor: activeHex }} />
            </div>
          ))}
        </section>
      ))}

      {free.map(({ arrow, neighbor, pair }) => (
        <section key={arrow} className="p-3 rounded-lg border border-dashed border-white/10">
          <p className="truncate mb-2 text-[9px] text-zinc-500">{arrow} {neighbor.name}</p>
          <TransitionSelect value="" label={t('properties.addTransition')} onChange={(name) => addTransition(name, pair[0], pair[1])} />
        </section>
      ))}

      {!own.length && !free.length && (
        <div className="py-10 px-3 text-center border-2 border-dashed border-white/5 rounded-xl">
          <p className="text-[10px] text-zinc-600 uppercase font-bold">
            {t(canAdd ? 'properties.transitionNeedsNeighbor' : 'properties.noTransitionsOnClip')}
          </p>
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// MAIN COMPONENT
// ---------------------------------------------------------------------------

export const PropertiesAside = ({
  selectedClipIds,
  clips,
  assets,
  currentTime,
  currentTimeRef,
  setClips,
  updateKeyframes,
  getInterpolatedValueWithFades,
  knowTypeByAssetName,
  COLOR_MAP,
  availableFonts,
  removeEffectFromClip,
  isRendering,
  currentProjectPath,
  quickMenuOpen,
  tipPaused,
  ...transitionProps
}: PropertiesAsideProps) => {

  const { t } = useTranslation();

  const COLOR_PALETTE: Record<string, string> = {
    transparent: "transparent",
    white: "#ffffff",
    black: "#000000",
    red: "#ff0000",
    cyan: "#00ffff",
    blue: "#0000ff",
    green: "#00ff00",
    yellow: "#ffff00",
    magenta: "#ff00ff"
  };

  const resolveColor = (input: string): string => {
    if (!input || input.toLowerCase() === 'transparent') return 'transparent';
    const lowerInput = input.toLowerCase();
    return COLOR_PALETTE[lowerInput] || (input.startsWith('#') ? input : '#ffffff');
  };

  // ── Derivar clip SEM early return ainda ──
  const _valid = !!selectedClipIds && selectedClipIds.length === 1;
  const foundClip = _valid ? clips.find(c => c.id === selectedClipIds[0]) : null;
  const assetnow  = foundClip ? assets.find(a => a.name === foundClip.name) : null;
  const selectedClip = foundClip ? {
    ...foundClip,
    path: assetnow?.path,
    type: foundClip.type ? foundClip.type : knowTypeByAssetName(foundClip.name)
  } : null;

  const activeHex = selectedClip ? (COLOR_MAP[selectedClip.color] || '#4f46e5') : '#4f46e5';

  const VIDEO_EXTENSIONS = ['.mp4', '.mkv', '.mov', '.avi', '.webm', '.m4v'];
  const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a'];
  const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp'];

  const hasExtension = (path: string, extensions: string[]) => 
    path ? extensions.some(ext => path.toLowerCase().endsWith(ext)) : false;

  const isVideo = selectedClip ? (selectedClip.type === "video" || hasExtension(selectedClip.path, VIDEO_EXTENSIONS)) : false;
  const isAudio = selectedClip ? (selectedClip.type === "audio" || hasExtension(selectedClip.path, AUDIO_EXTENSIONS)) : false;
  const isImage = selectedClip ? (selectedClip.type === "image" || hasExtension(selectedClip.path, IMAGE_EXTENSIONS)) : false;
  const isText  = selectedClip ? selectedClip.type === "text" : false;

  const checkKeyframeNow = (prop: string) => {
    if (!selectedClip) return false;
    const times = selectedClip.keyframes?.[prop]?.map((kf: any) => kf.time) || null;
    return times?.some((kfTime: number) => 
      Math.abs(kfTime - (currentTimeRef.current - selectedClip.start)) <= 0.05
    ) || false;
  };

  const isZoomKNow     = checkKeyframeNow('zoom');
  const isVolumeKNow   = checkKeyframeNow('volume');
  const isOpacityKNow  = checkKeyframeNow('opacity');
  const isSpeedKNow    = checkKeyframeNow('speed');
  const isPositionKNow = checkKeyframeNow('position');

  const opacity    = selectedClip ? getInterpolatedValueWithFades(currentTimeRef.current, selectedClip, 'opacity') : 1;
  const zoom       = selectedClip ? getInterpolatedValueWithFades(currentTimeRef.current, selectedClip, 'zoom') : 1;
  const volume     = selectedClip ? getInterpolatedValueWithFades(currentTimeRef.current, selectedClip, 'volume') : 0;
  const speedRaw   = selectedClip ? getInterpolatedValueWithFades(currentTimeRef.current, selectedClip, 'speed') : 1;
  const speedValue = typeof speedRaw === 'number' ? speedRaw : 1.0;
  const position   = (selectedClip ? getInterpolatedValueWithFades(currentTimeRef.current, selectedClip, 'position') : null) || { x: 0, y: 0 };
  const rotation3d = (selectedClip ? getInterpolatedValueWithFades(currentTimeRef.current, selectedClip, 'rotation3d') : null) || { rot: 0, rot3d: 0 };

  // ── TODOS OS HOOKS — chamados incondicionalmente ──
  const opacState    = useEditableValue(opacity, (v) => selectedClip && updateKeyframes(selectedClip, 'opacity', v));
  const zoomState    = useEditableValue(zoom, (v) => selectedClip && updateKeyframes(selectedClip, 'zoom', v), 'zoom');
  const volumeState  = useEditableValue(volume, (v) => selectedClip && updateKeyframes(selectedClip, 'volume', v), 'volume');
  const speedState   = useEditableValue(speedValue, (v) => {
    if (!selectedClip) return;
    const clamped = Math.max(0.1, Math.min(10, v));
    updateKeyframes(selectedClip, 'speed', clamped);
  }, 'speed');
  const posXState    = useEditableValue(position.x, (v) => selectedClip && updateKeyframes(selectedClip, 'position', { ...position, x: v }));
  const posYState    = useEditableValue(position.y, (v) => selectedClip && updateKeyframes(selectedClip, 'position', { ...position, y: v }));
  const rot2dState   = useEditableValue(rotation3d.rot, (v) => selectedClip && updateKeyframes(selectedClip, 'rotation3d', { ...rotation3d, rot: v }));
  const rot3dState   = useEditableValue(rotation3d.rot3d, (v) => selectedClip && updateKeyframes(selectedClip, 'rotation3d', { ...rotation3d, rot3d: v }));
  const fontSizeState = useEditableValue(selectedClip?.font_size || 40, (v) => {
    if (!selectedClip) return;
    setClips(prev => prev.map(c => 
      c.id === selectedClip.id ? { ...c, font_size: Math.round(v) } : c
    ));
  });
  const bgDim       = selectedClip?.bg_dimetions || { x: 100, y: 100 };
  const bgDimXState = useEditableValue(bgDim.x, (v) => 
    selectedClip && setClips(prev => prev.map(c => c.id === selectedClip.id ? { ...c, bg_dimetions: { ...bgDim, x: v } } : c))
  );
  const bgDimYState = useEditableValue(bgDim.y, (v) => 
    selectedClip && setClips(prev => prev.map(c => c.id === selectedClip.id ? { ...c, bg_dimetions: { ...bgDim, y: v } } : c))
  );

  const [activeTab, setActiveTab] = useState<'basic' | 'effects' | 'transitions'>('basic');

  // Aqui, e não na seção, para continuar aberto ao trocar de clip ou de aba
  const [eqOpen, setEqOpen] = useState(false);
  const tip = useQuickMenuTip(quickMenuOpen, tipPaused);

  // ── Early returns DEPOIS de todos os hooks ──
  if (!_valid || !foundClip) return null;
  if (!selectedClip!.path && selectedClip!.type !== 'text') return null;

  // Texto não tem transições (cortes de trilha), mas agora tem seus próprios
  // efeitos de revelação (typewrite / pop-in / glitch), então ganha a aba
  // "effects" também.
  const tabs = !isText ? [
    { id: 'basic',       label: t('properties.basic') },
    { id: 'effects',     label: t('properties.effects') },
    { id: 'transitions', label: t('properties.transitions') },
  ] : [
    { id: 'basic',   label: t('properties.basic') },
    { id: 'effects', label: t('properties.effects') },
  ];

  return (
    <aside data-keep-selection className={`flex flex-col h-full bg-[#090909] border-l border-white/10 overflow-hidden 
    ${isRendering ? 'opacity-40 pointer-events-none select-none' : ''}`} style={{ width: 300 }}>
      
      {tip.visible && (
        <QuickMenuTip color={activeHex} clipName={selectedClip!.name} play={tip.due && !tipPaused && !isRendering}
          onPlayed={tip.played} onDismiss={tip.dismiss} />
      )}

      {/* HEADER NAV HORIZONTAL */}
      <div className="flex items-center px-2 pt-4 border-b border-white/5">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as any)}
            className="relative px-4 py-2 text-[11px] font-black uppercase tracking-tighter transition-colors"
          >
            <span className={activeTab === tab.id ? "text-white" : "text-zinc-500 hover:text-zinc-300"}>
              {tab.label}
            </span>
            {activeTab === tab.id && (
              <motion.div 
                layoutId="activeTabUnderline"
                className="absolute bottom-0 left-0 right-0 h-[2px] bg-violet-500"
              />
            )}
          </button>
        ))}
      </div>

      {/* CONTENT AREA */}
      <div className="flex-1 overflow-y-auto custom-scrollbar">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, x: 10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -10 }}
            transition={{ duration: 0.15 }}
          >
            {activeTab === 'basic' && (
              <BasicSection 
                clip={selectedClip}
                isVideo={isVideo}
                isText={isText}
                isImage={isImage}
                isAudio={isAudio}
                activeHex={activeHex}
                posXState={posXState}
                posYState={posYState}
                zoomState={zoomState}
                isZoomKNow={isZoomKNow}
                updateKeyframes={updateKeyframes}
                selectedClip={selectedClip}
                availableFonts={availableFonts}
                fontSizeState={fontSizeState}
                setClips={setClips}
                resolveColor={resolveColor}
                bgDimXState={bgDimXState}
                bgDimYState={bgDimYState}
                COLOR_PALETTE={COLOR_PALETTE}
                opacState={opacState}
                isOpacityKNow={isOpacityKNow}
                rot2dState={rot2dState}
                rot3dState={rot3dState}
                volumeState={volumeState}
                isVolumeKNow={isVolumeKNow}
                speedState={speedState}
                isSpeedKNow={isSpeedKNow}
                isPositionKNow={isPositionKNow}
                currentProjectPath={currentProjectPath}
                eqOpen={eqOpen}
                setEqOpen={setEqOpen}
              />
            )}
            {activeTab === 'effects' && (
              <EffectsSection 
                clip={selectedClip} 
                removeEffectFromClip={removeEffectFromClip}
                setClips={setClips}
              />
            )}
            {activeTab === 'transitions' && <TransitionsSection {...transitionProps} clips={clips} clip={selectedClip} isAudio={isAudio} activeHex={activeHex} />}
          </motion.div>
        </AnimatePresence>
      </div>

    </aside>
  );
};