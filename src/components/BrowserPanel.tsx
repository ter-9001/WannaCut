import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ArrowLeft, ArrowRight, ClockArrowDown, Download, Globe, Loader2, RotateCw, X } from 'lucide-react';

// ---------------------------------------------------------------------------
// Navegador ao lado do preview. A página é desenhada pelo Rust (browser.rs) por
// cima da área reservada aqui; por isso ela precisa sair da frente quando algo do
// app (um menu, uma janela) aparece no mesmo lugar.
// ---------------------------------------------------------------------------

export const BROWSER_BLUE = '#3b82f6';
const HOME = 'https://www.google.com/';

/** Por enquanto o navegador embutido só existe no Linux (ver browser.rs). */
export const browserAvailable = navigator.userAgent.includes('Linux');

/** Escolha feita no menu que abre ao clicar em uma imagem da página. */
export interface BrowserItem {
  kind: 'image' | 'youtube';
  url: string;
  fallback?: string | null;
  title: string;
  page: string;
  /** true = também entra na timeline, no tempo da agulha */
  at: boolean;
}

const youtubeVideo = (address: string) => {
  try {
    const url = new URL(address);
    if (!/^(www\.|m\.|music\.)?youtube\.com$/.test(url.hostname)) return null;
    const id = url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.match(/^\/(?:shorts|live)\/([^/]+)/)?.[1];
    return id && /^[\w-]{6,20}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
  } catch { return null; }
};

/** O que foi digitado vira um endereço; se não parecer um, vira uma busca. */
export const toAddress = (text: string) => {
  const value = text.trim();
  if (/^https?:\/\//i.test(value)) return value;
  if (!/\s/.test(value) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(value)) return `https://${value}`;
  return `https://www.google.com/search?q=${encodeURIComponent(value)}`;
};

interface Props {
  width: number;
  onResizeStart: () => void;
  onClose: () => void;
  onAdd: (item: BrowserItem) => void;
  /** Downloads pedidos aqui: quantos faltam e o andamento do atual (null = sem porcentagem). */
  pending: number;
  progress: number | null;
}

const ToolButton = ({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) => (
  <button type="button" title={label} aria-label={label} disabled={disabled} onClick={onClick}
    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-300 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent">
    {children}
  </button>
);

export const BrowserPanel = ({ width, onResizeStart, onClose, onAdd, pending, progress }: Props) => {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState({ url: HOME, loading: true, canBack: false, canForward: false });
  const [address, setAddress] = useState('');
  const editing = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  const add = useRef(onAdd);
  add.current = onAdd;

  // Abre com o painel e fecha com ele; enquanto isso, segue a posição da área.
  useEffect(() => {
    let alive = true;
    let frame = 0;
    let last = '';
    let opened = false;

    const read = () => {
      const el = area.current;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      // Algo do app por cima (menu circular, janela, menu de contexto)?
      const covered = [0.03, 0.25, 0.5, 0.75, 0.97].some((x) => [0.03, 0.35, 0.65, 0.97].some((y) => {
        const top = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y);
        return top && !el.contains(top);
      }));
      return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), visible: !covered };
    };
    const follow = () => {
      if (!alive) return;
      const bounds = opened ? read() : null;
      const key = JSON.stringify(bounds);
      if (bounds && key !== last) {
        last = key;
        invoke('browser_bounds', { bounds }).catch(() => {});
      }
      frame = requestAnimationFrame(follow);
    };

    // O StrictMode monta duas vezes: espera para não abrir e fechar em seguida
    const timer = setTimeout(() => {
      const labels = { add: t('browser.addToProject'), addAt: t('ytDownload.addAtCurrentTime'), open: t('browser.open') };
      invoke('browser_open', { url: HOME, bounds: read(), labels })
        .then(() => {
          opened = true;
          if (!alive) invoke('browser_action', { action: 'close' }).catch(() => {});
        })
        .catch((e) => { if (alive) setFailed(String(e)); });
    }, 50);
    frame = requestAnimationFrame(follow);

    const state = listen<typeof page>('browser-state', ({ payload }) => {
      setPage(payload);
      if (!editing.current) setAddress(payload.url);
    });
    const item = listen<BrowserItem>('browser-add', ({ payload }) => add.current(payload));

    return () => {
      alive = false;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      state.then((stop) => stop());
      item.then((stop) => stop());
      if (opened) invoke('browser_action', { action: 'close' }).catch(() => {});
    };
  }, []);

  const go = (action: string) => invoke('browser_action', { action }).catch(() => {});
  const video = youtubeVideo(page.url);
  const addVideo = (at: boolean) => { if (video) onAdd({ kind: 'youtube', url: video, title: '', page: page.url, at }); };

  return (
    <section data-keep-selection aria-label={t('browser.title')} style={{ width }}
      className="relative flex h-full shrink-0 flex-col border-r border-white/5 bg-[#0c0c0f]">
      <form className="flex h-11 shrink-0 items-center gap-1 border-b border-white/5 px-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!address.trim()) return;
          editing.current = false;
          invoke('browser_navigate', { url: toAddress(address) }).catch(() => {});
        }}>
        <ToolButton label={t('header.back')} disabled={!page.canBack} onClick={() => go('back')}><ArrowLeft size={16} /></ToolButton>
        <ToolButton label={t('browser.forward')} disabled={!page.canForward} onClick={() => go('forward')}><ArrowRight size={16} /></ToolButton>
        <ToolButton label={t('browser.reload')} onClick={() => go('reload')}><RotateCw size={14} /></ToolButton>
        <div className="relative min-w-0 flex-1">
          {page.loading
            ? <Loader2 size={14} className="absolute left-2.5 top-2 animate-spin text-blue-400" />
            : <Globe size={14} className="absolute left-2.5 top-2 text-blue-500" />}
          <input type="text" value={address} spellCheck={false} autoComplete="off" placeholder={t('browser.search')} aria-label={t('browser.search')}
            onFocus={(e) => { editing.current = true; e.currentTarget.select(); }}
            onBlur={() => { editing.current = false; setAddress(page.url); }}
            onChange={(e) => setAddress(e.target.value)}
            className="h-[30px] w-full select-text rounded-full border border-white/10 bg-black/50 pl-8 pr-3 text-xs text-zinc-200 outline-none placeholder:text-zinc-500 focus:border-blue-500" />
        </div>
        {video && (
          <>
            <button type="button" title={t('browser.addToProject')} aria-label={t('browser.addToProject')} onClick={() => addVideo(false)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-500"><Download size={15} /></button>
            <button type="button" title={t('ytDownload.addAtCurrentTime')} aria-label={t('ytDownload.addAtCurrentTime')} onClick={() => addVideo(true)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-500"><ClockArrowDown size={15} /></button>
          </>
        )}
        <ToolButton label={t('settings.dismiss')} onClick={onClose}><X size={16} /></ToolButton>
      </form>

      {/* Andamento do que foi escolhido na página */}
      {pending > 0 && (
        <div role="status" className="flex h-7 shrink-0 items-center gap-2 bg-blue-600/15 px-3 text-[10px] font-bold text-blue-300">
          <Loader2 size={12} className="animate-spin" />
          <span>{t('ytDownload.downloading')}{progress !== null ? ` ${progress}%` : ''}{pending > 1 ? ` (${pending})` : ''}</span>
          <span className="h-1 flex-1 overflow-hidden rounded-full bg-white/10">
            <span className="block h-full bg-blue-500 transition-[width]" style={{ width: `${progress ?? 0}%` }} />
          </span>
        </div>
      )}

      <div ref={area} data-browser-area className="mr-1 flex min-h-0 flex-1 items-center justify-center bg-[#111114] text-zinc-600">
        {failed ? <p className="px-6 text-center text-xs text-red-400">{failed}</p> : <Globe size={40} />}
      </div>

      <div onMouseDown={(e) => { e.preventDefault(); onResizeStart(); }}
        className="absolute -right-1 top-0 z-[60] h-full w-2 cursor-col-resize transition-colors hover:bg-blue-500/40" />
    </section>
  );
};
