import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';

// ---------------------------------------------------------------------------
// Peças dos menus circulares da timeline (propriedades do clip e itens):
// o anel, a faixa que anda pelas bordas e o fundo desfocado.
// ---------------------------------------------------------------------------

export interface Rect { left: number; top: number; right: number; bottom: number }
export interface RingOption { id: string; label: string; Icon: any; iconColor?: string }

const RING = 240;            // diâmetro do menu
const RING_SMALL = 0.6;      // escala dele ao lado da faixa
const PANEL_W = 390;
const PANEL_H = 262;
const PANEL_TALL = 466;       // seção que cresce com o mouse dentro
const GAP = 14;
const EDGE = 48;             // largura da borda que faz a faixa andar
const SPRING = { type: 'spring', stiffness: 170, damping: 20 } as const;

export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), v));

// ── Área nítida ────────────────────────────────────────────────────────────

/** Parte do elemento que aparece na tela, descontando o que a rolagem esconde. */
const visibleRect = (el: Element | null): Rect | null => {
  if (!el) return null;
  const { left, top, right, bottom } = el.getBoundingClientRect();
  const r = { left, top, right, bottom };
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(p);
    const b = p.getBoundingClientRect();
    if (overflowX !== 'visible') { r.left = Math.max(r.left, b.left); r.right = Math.min(r.right, b.right); }
    if (overflowY !== 'visible') { r.top = Math.max(r.top, b.top); r.bottom = Math.min(r.bottom, b.bottom); }
  }
  return r.right > r.left && r.bottom > r.top ? r : null;
};

/** Cobre a tela com faixas, deixando de fora os retângulos nítidos (um acima do outro). */
const blurPanes = (holes: Rect[]): Rect[] => {
  const W = window.innerWidth, H = window.innerHeight;
  const panes: Rect[] = [];
  let y = 0;
  for (const h of [...holes].sort((a, b) => a.top - b.top)) {
    const top = Math.max(y, h.top);
    panes.push({ left: 0, top: y, right: W, bottom: top });
    panes.push({ left: 0, top, right: h.left, bottom: h.bottom });
    panes.push({ left: h.right, top, right: W, bottom: h.bottom });
    y = Math.max(y, h.bottom);
  }
  panes.push({ left: 0, top: y, right: W, bottom: H });
  return panes.filter((p) => p.right > p.left && p.bottom > p.top);
};

/** Acompanha a posição do elemento (clip ou faixa) e do preview enquanto o menu está aberto (zoom, rolagem). */
export const useHoles = (selector: string | null) => {
  const read = () => ({
    target: visibleRect(selector ? document.querySelector(selector) : null),
    preview: visibleRect(document.querySelector('[data-preview-area]')),
    w: window.innerWidth,
    h: window.innerHeight,
  });
  const [holes, setHoles] = useState(read);
  useEffect(() => {
    let frame = 0;
    let last = '';
    const tick = () => {
      const next = read();
      const key = JSON.stringify(next);
      if (key !== last) { last = key; setHoles(next); }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [selector]);
  return holes;
};

// ── Faixa ──────────────────────────────────────────────────────────────────

export const Empty = ({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) => (
  <div className="flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-white/15 px-6 text-center text-zinc-400">
    {icon}
    <p className="text-[10px] font-bold uppercase tracking-wider">{children}</p>
  </div>
);

/** Primeiro cartão das abas Efeitos e Transições: abre a lista do que dá para adicionar. */
export const AddCard = ({ label, color, onClick, wide }: { label: string; color: string; onClick: () => void; wide: boolean }) => (
  <button type="button" onClick={onClick} title={label}
    className={`group flex h-full ${wide ? 'flex-1' : 'w-[84px] shrink-0'} flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-2 text-white transition-[filter] hover:brightness-150`}
    style={{ borderColor: color, background: `${color}26` }}>
    <span className="flex h-11 w-11 items-center justify-center rounded-full transition-transform duration-300 group-hover:rotate-90" style={{ background: color }}>
      <Plus size={22} />
    </span>
    <span className="line-clamp-3 max-w-full break-words text-center text-[9px] font-bold uppercase">{label}</span>
  </button>
);

/** Encostar o mouse na borda anda a faixa; quanto mais perto da ponta, mais rápido. */
export const EdgeStrip = ({ children, startAtEnd = false }: { children: React.ReactNode; startAtEnd?: boolean }) => {
  const strip = useRef<HTMLDivElement>(null);
  // Depois de adicionar algo, a faixa já abre mostrando o cartão novo.
  useLayoutEffect(() => { if (startAtEnd && strip.current) strip.current.scrollLeft = strip.current.scrollWidth; }, []);
  const speed = useRef(0); // px por segundo
  const [more, setMore] = useState({ left: false, right: false });

  useEffect(() => {
    let frame = 0;
    let before = performance.now();
    let position = 0; // scrollLeft arredonda; a posição exata fica aqui
    const tick = (time: number) => {
      const el = strip.current;
      const dt = Math.min(0.05, (time - before) / 1000);
      before = time;
      if (el) {
        if (Math.abs(position - el.scrollLeft) > 1.5) position = el.scrollLeft;
        const max = el.scrollWidth - el.clientWidth;
        if (speed.current) {
          position = clamp(position + speed.current * dt, 0, max);
          el.scrollLeft = position;
        }
        const left = el.scrollLeft > 1, right = el.scrollLeft < max - 1;
        setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  const onMouseMove = (e: React.MouseEvent) => {
    const { left, right } = e.currentTarget.getBoundingClientRect();
    const l = 1 - (e.clientX - left) / EDGE, r = 1 - (right - e.clientX) / EDGE;
    // Com o botão apertado a pessoa está arrastando um controle: a faixa não anda.
    speed.current = e.buttons ? 0 : l > 0 ? -(120 + 520 * l) : r > 0 ? 120 + 520 * r : 0;
  };
  const stop = () => { speed.current = 0; };

  return (
    <div className="relative h-full" onMouseMove={onMouseMove} onMouseLeave={stop} onMouseDown={stop}
      onWheel={(e) => { if (strip.current && !e.altKey) strip.current.scrollLeft += e.deltaY + e.deltaX; }}>
      <div ref={strip} className="flex h-full gap-2 overflow-hidden px-3 py-3">{children}</div>
      {(['left', 'right'] as const).map((side) => (
        <div key={side} aria-hidden
          className={`pointer-events-none absolute inset-y-0 flex w-12 items-center text-white transition-opacity duration-200 ${more[side] ? 'opacity-100' : 'opacity-0'} ${
            side === 'left' ? 'left-0 justify-start bg-gradient-to-r' : 'right-0 justify-end bg-gradient-to-l'} from-(--panel) to-transparent`}>
          {side === 'left' ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
        </div>
      ))}
    </div>
  );
};

// ── Menu circular ──────────────────────────────────────────────────────────

export const polar = (r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return [RING / 2 + r * Math.cos(a), RING / 2 + r * Math.sin(a)];
};

export const wedge = (from: number, to: number, inner = 44, outer = 108) => {
  // O vão entre as fatias tem a mesma largura por dentro e por fora.
  const pad = (r: number) => (3 / r) * (180 / Math.PI);
  const [a, b, c, d] = [polar(outer, from + pad(outer)), polar(outer, to - pad(outer)), polar(inner, to - pad(inner)), polar(inner, from + pad(inner))];
  const large = to - from > 180 ? 1 : 0;
  return `M${a} A${outer} ${outer} 0 ${large} 1 ${b} L${c} A${inner} ${inner} 0 ${large} 0 ${d}Z`;
};

const Ring = ({ options, active, color, onPick, onClose, small }: {
  options: RingOption[];
  active: string | null; color: string; onPick: (id: string) => void; onClose: () => void; small: boolean;
}) => {
  const { t } = useTranslation();
  const [hover, setHover] = useState<string | null>(null);
  const size = 360 / options.length;
  return (
    <motion.div
      className="absolute inset-0"
      initial={{ rotate: -220, scale: 0.2, opacity: 0 }}
      animate={{ rotate: 0, scale: 1, opacity: 1 }}
      exit={{ rotate: 140, scale: 0.2, opacity: 0, transition: { duration: 0.22, ease: 'easeIn' } }}
      transition={SPRING}
    >
      {/* Aro externo, girando devagar */}
      <motion.svg aria-hidden viewBox={`0 0 ${RING} ${RING}`} className="pointer-events-none absolute inset-0"
        animate={{ rotate: 360 }} transition={{ duration: 24, repeat: Infinity, ease: 'linear' }}>
        <circle cx={RING / 2} cy={RING / 2} r={115} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeDasharray="60 22 4 22" />
      </motion.svg>

      <svg viewBox={`0 0 ${RING} ${RING}`} className="absolute inset-0" aria-hidden>
        {options.map(({ id }, i) => {
          const from = -90 - size / 2 + i * size;
          const on = active === id, over = hover === id;
          return (
            <path key={id} d={wedge(from, from + size)} className="cursor-pointer transition-colors duration-150"
              fill={on ? color : over ? `${color}99` : 'rgba(20,20,24,.94)'} stroke="rgba(255,255,255,.14)"
              onMouseEnter={() => setHover(id)} onMouseLeave={() => setHover(null)} onClick={() => onPick(id)} />
          );
        })}
      </svg>

      {options.map(({ id, label, Icon, iconColor }, i) => {
        const [x, y] = polar(77, -90 + i * size);
        return (
          // Gira ao contrário do menu, para o texto ficar sempre em pé.
          <motion.button
            key={id} type="button" aria-pressed={active === id} title={label}
            className="pointer-events-none absolute flex w-[92px] flex-col items-center gap-1.5 text-white outline-none focus-visible:underline"
            style={{ left: x - 46, top: y, y: '-50%' }}
            initial={{ rotate: 220 }} animate={{ rotate: 0 }} transition={SPRING}
            onFocus={() => setHover(id)} onBlur={() => setHover(null)} onClick={() => onPick(id)}
          >
            <Icon size={small ? 30 : 20} color={iconColor} />
            {small ? <span className="sr-only">{label}</span>
              : <span className="max-w-full truncate text-[10px] font-black uppercase tracking-tight">{label}</span>}
          </motion.button>
        );
      })}

      <button type="button" onClick={onClose} title={t('settings.dismiss')} aria-label={t('settings.dismiss')}
        className="absolute left-1/2 top-1/2 flex h-[72px] w-[72px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-zinc-900 text-zinc-300 transition-colors hover:bg-red-600 hover:text-white">
        <X size={small ? 32 : 24} />
      </button>
    </motion.div>
  );
};

// ── Tela ───────────────────────────────────────────────────────────────────

/** Fundo desfocado, menu circular e a faixa da seção aberta. */
export const RadialShell = ({ title, color, x, anchor, sharp, size, options, section, onSection, onClose, onBack, panelKey, startAtEnd, tall, marker, children }: {
  title: string; color: string;
  /** Ponto clicado na tela: o menu abre centrado nele. */
  x: number;
  /** O menu fica embaixo deste retângulo se couber; senão, em cima. Nunca por cima dele. */
  anchor: { top: number; bottom: number };
  /** O que continua nítido. */
  sharp: Rect[];
  size: { w: number; h: number };
  options: RingOption[];
  section: string | null; onSection: (id: any) => void;
  onClose: () => void;
  /** Esc volta um passo em vez de fechar, quando existe. */
  onBack?: () => void;
  /** A faixa cresce enquanto o mouse está nela. */
  tall?: boolean;
  panelKey: string; startAtEnd?: boolean; marker?: React.ReactNode; children: React.ReactNode;
}) => {
  const root = useRef<HTMLDivElement>(null);
  const { w: W, h: H } = size;

  // Tira o foco da timeline e o devolve ao fechar.
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    root.current?.focus({ preventScroll: true });
    return () => before?.focus?.({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('[data-point-popup]')) { e.stopPropagation(); (onBack ?? onClose)(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, onBack]);

  const panel = useRef<HTMLDivElement>(null);
  const [inside, setInside] = useState(false);
  useEffect(() => {
    if (!tall) { setInside(false); return; }
    // Com o botão apertado a pessoa está arrastando um controle: sair da faixa não a encolhe.
    const onMove = (e: PointerEvent) => { if (!e.buttons) setInside(!!panel.current?.contains(e.target as Node)); };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [tall]);

  const below = H - anchor.bottom >= RING + GAP * 2;
  const placeY = (height: number) => clamp(below ? anchor.bottom + GAP : anchor.top - GAP - height, GAP, H - height - GAP);

  const smallRing = RING * RING_SMALL;
  const groupW = smallRing + GAP + PANEL_W;
  const groupX = clamp(x - groupW / 2, GAP, W - groupW - GAP);
  const panelY = placeY(PANEL_H);
  // Cresce para longe do clip, sem sair de debaixo do mouse.
  const panelH = tall && inside ? Math.min(PANEL_TALL, H - GAP * 2) : PANEL_H;
  const panelTop = clamp(below ? panelY : panelY + PANEL_H - panelH, GAP, H - panelH - GAP);
  const ring = section
    ? { x: groupX + smallRing / 2 - RING / 2, y: panelY + PANEL_H / 2 - RING / 2, scale: RING_SMALL }
    : { x: clamp(x - RING / 2, GAP, W - RING - GAP), y: placeY(RING), scale: 1 };

  // Painel na cor do tema, escurecida para o texto branco continuar legível
  const theme = { '--clip': color, '--panel': `color-mix(in srgb, ${color} 18%, #0b0b0d)` } as React.CSSProperties;

  return (
    <div ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
      className="fixed inset-0 z-[490] select-none outline-none" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
      <motion.div className="absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
        {blurPanes(sharp).map((p, i) => (
          <div key={i} className="absolute bg-black/45 backdrop-blur-[6px]"
            style={{ left: p.left, top: p.top, width: p.right - p.left, height: p.bottom - p.top }} />
        ))}
        {marker}
      </motion.div>

      <motion.div className="absolute left-0 top-0" style={{ width: RING, height: RING }} onClick={(e) => e.stopPropagation()}
        initial={ring} animate={ring} transition={{ type: 'spring', stiffness: 260, damping: 28 }}>
        <Ring options={options} active={section} color={color} onPick={onSection} onClose={onClose} small={!!section} />
      </motion.div>

      <AnimatePresence>
        {section && (
          <motion.div
            key="panel" ref={panel} data-radial-panel onClick={(e) => e.stopPropagation()}
            className="absolute overflow-hidden rounded-2xl border bg-(--panel) shadow-2xl"
            style={{ ...theme, borderColor: `${color}99`, left: groupX + smallRing + GAP, width: PANEL_W }}
            initial={{ opacity: 0, x: -40, scaleX: 0.7, top: panelTop, height: panelH }} animate={{ opacity: 1, x: 0, scaleX: 1, top: panelTop, height: panelH }} exit={{ opacity: 0, x: -40, scaleX: 0.7 }}
            transition={{ type: 'spring', stiffness: 260, damping: 28 }}
          >
            {/* A chave recomeça a faixa do início ao trocar de seção */}
            <EdgeStrip key={panelKey} startAtEnd={startAtEnd}>{children}</EdgeStrip>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
