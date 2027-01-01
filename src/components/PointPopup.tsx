import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';

// Pergunta pequena que abre onde o mouse está. Esc ou um clique fora fecham.

export interface PopupOption { label: string; hint?: string; Icon: any; onPick: () => void; primary?: boolean; danger?: boolean }

const MARGIN = 8;

export const PointPopup = ({ x, y, title, detail, options, onClose }: {
  x: number; y: number; title: string; detail?: string; options: PopupOption[]; onClose: () => void;
}) => {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const el = box.current!;
    el.style.left = `${Math.max(MARGIN, Math.min(x, window.innerWidth - el.offsetWidth - MARGIN))}px`;
    el.style.top = `${Math.max(MARGIN, Math.min(y, window.innerHeight - el.offsetHeight - MARGIN))}px`;
    el.querySelector<HTMLButtonElement>('[data-primary]')?.focus({ preventScroll: true });
  }, [x, y, options.length]);

  useEffect(() => {
    // Captura: com a pergunta aberta, as teclas não são atalhos do editor.
    const key = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); close.current(); }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return createPortal(
    <div data-point-popup className="fixed inset-0 z-[900]" onMouseDown={(e) => { stop(e); if (e.target === e.currentTarget) onClose(); }}
      onClick={stop} onDoubleClick={stop} onContextMenu={(e) => { e.preventDefault(); stop(e); }}>
      <motion.div
        ref={box} role="dialog" aria-label={title}
        initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.14, ease: 'easeOut' }}
        className="fixed w-72 origin-top-left rounded-2xl border border-white/15 bg-zinc-900/90 p-2 text-white shadow-[0_20px_60px_rgba(0,0,0,.6)] backdrop-blur-xl"
      >
        <div className="px-2 pb-2 pt-1">
          <p className="text-[12px] font-bold leading-snug">{title}</p>
          {detail && <p className="mt-0.5 truncate text-[10px] text-zinc-400" title={detail}>{detail}</p>}
        </div>
        <div className="flex flex-col gap-1">
          {options.map(({ label, hint, Icon, onPick, primary, danger }) => (
            <button key={label} type="button" data-primary={primary || undefined} onClick={onPick}
              className={`flex items-center gap-3 rounded-xl px-3 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white/70 ${
                primary ? 'bg-violet-600 hover:bg-violet-500' : danger ? 'text-red-400 hover:bg-red-600 hover:text-white' : 'bg-white/5 hover:bg-white/15'}`}>
              <Icon size={15} className="shrink-0 opacity-80" />
              <span className="min-w-0">
                <span className="block text-[11px] font-bold">{label}</span>
                {hint && <span className={`block text-[10px] leading-snug ${primary ? 'text-violet-100' : 'text-zinc-400'}`}>{hint}</span>}
              </span>
            </button>
          ))}
        </div>
      </motion.div>
    </div>,
    document.body,
  );
};
