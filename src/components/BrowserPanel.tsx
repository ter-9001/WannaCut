import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ArrowLeft, ArrowRight, ClockArrowDown, Download, Globe, Loader2, Menu, Play, Plus, RotateCw, Star, X } from 'lucide-react';

// ---------------------------------------------------------------------------
// Navegador ao lado do preview. A página é desenhada pelo Rust (browser.rs) por
// cima da área reservada aqui; por isso ela precisa sair da frente quando algo do
// app (um menu, uma janela) aparece no mesmo lugar.
// ---------------------------------------------------------------------------

export const BROWSER_BLUE = '#3b82f6';
/** Só a aba atual (e, com RAM sobrando, a anterior) fica carregada; as outras dormem. */
const MAX_TABS = 5;

/** O navegador embutido existe no Linux e no Windows (ver browser.rs). */
export const browserAvailable = /Linux|Windows/.test(navigator.userAgent);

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

/** O endereço completo do que foi digitado, ou null se não parecer um endereço. */
const asUrl = (text: string) => {
  const value = text.trim();
  if (/^https?:\/\/\S+$/i.test(value)) return value;
  return /^[^/\s]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(value) ? `https://${value}` : null;
};

/** O que foi digitado vira um endereço; se não parecer um, vira uma busca. */
export const toAddress = (text: string) => asUrl(text) ?? `https://www.google.com/search?q=${encodeURIComponent(text.trim())}`;

interface Tab {
  id: number;
  /** vazio = página inicial, com os atalhos */
  url: string;
  title: string;
  icon?: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
}
interface Shortcut { url: string; title: string; icon?: string }

const SHORTCUTS_KEY = 'wannacut_browser_shortcuts';
const TABS_KEY = 'wannacut_browser_tabs';
const RESTORE_KEY = 'wannacut_browser_restore';
const DEFAULT_SHORTCUTS: Shortcut[] = [
  { url: 'https://www.google.com/', title: 'Google' },
  { url: 'https://www.youtube.com/', title: 'YouTube' },
];

const load = <T,>(key: string, fallback: T): T => {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback; } catch { return fallback; }
};
const save = (key: string, value: unknown) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sem espaço: fica só nesta sessão */ }
};
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
const samePage = (a: string, b: string) => a.replace(/#.*$/, '').replace(/\/$/, '') === b.replace(/#.*$/, '').replace(/\/$/, '');

let lastId = 0;
const newTab = (url = '', title = '', icon?: string): Tab => ({ id: ++lastId, url, title, icon, loading: false, canBack: false, canForward: false });

/** As abas com que o navegador abre, conforme a escolha do usuário. */
const firstTabs = () => {
  const saved = load<{ tabs: Shortcut[]; active: number } | null>(TABS_KEY, null);
  if (load(RESTORE_KEY, false) && saved?.tabs?.length) {
    const tabs = saved.tabs.slice(0, MAX_TABS).map((tab) => newTab(tab.url, tab.title, tab.icon));
    return { tabs, active: (tabs[saved.active] ?? tabs[0]).id };
  }
  const tab = newTab();
  return { tabs: [tab], active: tab.id };
};

/** Ícone do site; antes da primeira visita, a inicial dele. */
const SiteIcon = ({ url, icon, size }: { url: string; icon?: string; size: number }) => {
  if (icon) return <img src={icon} alt="" width={size} height={size} draggable={false} className="shrink-0 rounded-sm" />;
  const name = host(url);
  if (!name) return <Globe size={size} className="shrink-0 text-blue-500" />;
  const youtube = name === 'youtube.com';
  const hue = [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);
  return (
    <span aria-hidden className="flex shrink-0 items-center justify-center rounded font-black uppercase text-white"
      style={{ width: size, height: size, fontSize: size * 0.6, background: youtube ? '#dc2626' : name === 'google.com' ? '#2563eb' : `hsl(${hue} 55% 42%)` }}>
      {youtube ? <Play size={size * 0.6} fill="currentColor" /> : name[0]}
    </span>
  );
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
  const input = useRef<HTMLInputElement>(null);
  const [{ tabs, active }, setTabs] = useState(firstTabs);
  const [shortcuts, setShortcuts] = useState<Shortcut[]>(() => load(SHORTCUTS_KEY, DEFAULT_SHORTCUTS));
  const [restore, setRestore] = useState<boolean>(() => load(RESTORE_KEY, false));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newShortcut, setNewShortcut] = useState<string | null>(null);
  // null = mostra o endereço da página
  const [typed, setTyped] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const page = tabs.find((tab) => tab.id === active) ?? tabs[0];
  const starred = shortcuts.some((s) => samePage(s.url, page.url));

  // ── Conversa com o Rust ────────────────────────────────────────────────────
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const opened = useRef(false);
  // Um pedido por vez: a troca rápida de abas não pode chegar fora de ordem
  const call = (command: string, args: () => Record<string, unknown>) => {
    queue.current = queue.current.then(() => invoke(command, args())).catch((e) => console.warn(command, e));
    return queue.current;
  };
  const read = () => {
    const el = area.current;
    if (!el) return { x: 0, y: 0, width: 0, height: 0, visible: false };
    const r = el.getBoundingClientRect();
    // Algo do app por cima (menu circular, janela, menu de contexto)?
    const covered = [0.03, 0.25, 0.5, 0.75, 0.97].some((x) => [0.03, 0.35, 0.65, 0.97].some((y) => {
      const top = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y);
      return top && !el.contains(top);
    }));
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), visible: !covered };
  };
  const show = (tab: number, url: string, open: boolean) => {
    if (!url && !opened.current) return; // página inicial: nada a carregar ainda
    opened.current = true;
    const labels = { add: t('browser.addToProject'), addAt: t('ytDownload.addAtCurrentTime'), open: t('browser.open') };
    queue.current = queue.current
      .then(() => invoke('browser_show', { tab, url, load: open, bounds: read(), labels }))
      .then(() => setFailed(null), (e) => setFailed(String(e)));
  };

  // ── Abas ───────────────────────────────────────────────────────────────────
  const change = (id: number, values: Partial<Tab>) =>
    setTabs((s) => ({ ...s, tabs: s.tabs.map((tab) => (tab.id === id ? { ...tab, ...values } : tab)) }));

  const navigate = (url: string) => {
    setTyped(null);
    change(page.id, { url, title: host(url), loading: true, icon: host(url) === host(page.url) ? page.icon : undefined });
    show(page.id, url, true);
  };
  const select = (tab: Tab) => {
    setTyped(null);
    if (tab.id === active) return;
    setTabs((s) => ({ ...s, active: tab.id }));
    show(tab.id, tab.url, false);
  };
  const openTab = (url = '', background = false) => {
    // No limite, o link abre na aba atual
    if (tabs.length >= MAX_TABS) { if (url) navigate(url); return; }
    const tab = newTab(url, host(url));
    setTabs((s) => ({ tabs: [...s.tabs, tab], active: background ? s.active : tab.id }));
    if (background) return; // só carrega quando for aberta
    setTyped(null);
    show(tab.id, url, false);
  };
  const closeTab = (id: number) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    let rest = tabs.filter((tab) => tab.id !== id);
    if (!rest.length) rest = [newTab()];
    if (opened.current) call('browser_close_tab', () => ({ tab: id }));
    const next = id === active ? rest[Math.min(index, rest.length - 1)] : null;
    setTabs({ tabs: rest, active: next?.id ?? active });
    if (next) { setTyped(null); show(next.id, next.url, false); }
  };
  const step = (by: number) => {
    const index = tabs.findIndex((tab) => tab.id === active);
    select(tabs[(index + by + tabs.length) % tabs.length]);
  };
  const go = (action: string) => call('browser_action', () => ({ action }));

  // ── Atalhos ────────────────────────────────────────────────────────────────
  const addShortcut = (shortcut: Shortcut) =>
    setShortcuts((list) => (list.some((s) => samePage(s.url, shortcut.url)) ? list : [...list, shortcut]));
  const removeShortcut = (url: string) => setShortcuts((list) => list.filter((s) => !samePage(s.url, url)));
  const starPage = () => { if (page.url) addShortcut({ url: page.url, title: page.title || host(page.url), icon: page.icon }); };

  useEffect(() => save(SHORTCUTS_KEY, shortcuts), [shortcuts]);
  useEffect(() => {
    save(RESTORE_KEY, restore);
    if (!restore) { localStorage.removeItem(TABS_KEY); return; }
    const kept = tabs.filter((tab) => tab.url);
    save(TABS_KEY, { tabs: kept.map(({ url, title, icon }) => ({ url, title, icon })), active: Math.max(0, kept.findIndex((tab) => tab.id === active)) });
  }, [restore, tabs, active]);

  const onKey = (name: string) => {
    if (name === 'star') starPage();
    else if (name === 'new') openTab();
    else if (name === 'close') closeTab(active);
    else if (name === 'address') input.current?.focus();
    else if (name === 'reload') go('reload');
    else if (name === 'next') step(1);
    else if (name === 'previous') step(-1);
  };

  // Página inicial: o teclado fica no navegador, e não nos atalhos do editor
  const blank = !page.url;
  useEffect(() => {
    if (!blank) return;
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [blank, active]);

  // Os avisos do Rust sempre usam a versão atual destas funções
  const now = useRef({ onAdd, onKey, openTab });
  now.current = { onAdd, onKey, openTab };

  // Abre com o painel e fecha com ele; enquanto isso, segue a posição da área.
  useEffect(() => {
    let alive = true;
    let frame = 0;
    let last = '';
    const follow = () => {
      if (!alive) return;
      const bounds = opened.current ? read() : null;
      // A escala entra porque muda o tamanho real da área (ex.: outro monitor)
      const key = JSON.stringify(bounds) + devicePixelRatio;
      if (bounds && key !== last) {
        last = key;
        invoke('browser_bounds', { bounds }).catch(() => {});
      }
      frame = requestAnimationFrame(follow);
    };
    // O StrictMode monta duas vezes: espera para não abrir e fechar em seguida
    const timer = setTimeout(() => { if (page.url) show(page.id, page.url, false); }, 50);
    frame = requestAnimationFrame(follow);

    const stops = [
      listen<Omit<Tab, 'id' | 'icon'> & { tab: number }>('browser-state', ({ payload: { tab: id, ...state } }) => {
        if (!state.url || state.url === 'about:blank') return;
        setFailed(null);
        setTabs((s) => ({ ...s, tabs: s.tabs.map((tab) => (tab.id !== id ? tab : {
          ...tab, ...state,
          title: state.title || (samePage(tab.url, state.url) ? tab.title : host(state.url)),
          icon: host(tab.url) === host(state.url) ? tab.icon : undefined,
        })) }));
      }),
      listen<{ tab: number; url: string; icon: string }>('browser-icon', ({ payload }) => {
        change(payload.tab, { icon: payload.icon });
        setShortcuts((list) => (list.some((s) => host(s.url) === host(payload.url) && s.icon !== payload.icon)
          ? list.map((s) => (host(s.url) === host(payload.url) ? { ...s, icon: payload.icon } : s)) : list));
      }),
      listen<BrowserItem>('browser-add', ({ payload }) => now.current.onAdd(payload)),
      listen<{ url: string; background: boolean }>('browser-tab', ({ payload }) => now.current.openTab(payload.url, payload.background)),
      // No Windows o motor começa depois que o browser_show já respondeu
      listen<string>('browser-failed', ({ payload }) => setFailed(payload)),
      listen<string>('browser-key', ({ payload }) => now.current.onKey(payload)),
    ];

    return () => {
      alive = false;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      stops.forEach((stop) => stop.then((off) => off()));
      if (opened.current) { opened.current = false; go('close'); }
    };
  }, []);

  const video = youtubeVideo(page.url);
  const addVideo = (at: boolean) => { if (video) onAdd({ kind: 'youtube', url: video, title: '', page: page.url, at }); };
  const newAddress = newShortcut === null ? null : asUrl(newShortcut);

  const shortcutForm = newShortcut !== null && (
    <form className="flex h-9 shrink-0 items-center gap-1 border-b border-white/5 px-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!newAddress) return;
        addShortcut({ url: newAddress, title: host(newAddress) });
        setNewShortcut(null);
      }}>
      <input autoFocus type="text" value={newShortcut} spellCheck={false} autoComplete="off" placeholder="https://" aria-label={t('browser.addShortcut')}
        onChange={(e) => setNewShortcut(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setNewShortcut(null); }}
        className="h-7 min-w-0 flex-1 select-text rounded-lg border border-white/10 bg-black/50 px-3 text-xs text-zinc-200 outline-none focus:border-blue-500" />
      <button type="submit" disabled={!newAddress} className="h-7 shrink-0 rounded-lg bg-blue-600 px-3 text-[11px] font-bold text-white hover:bg-blue-500 disabled:opacity-30">{t('browser.addShortcut')}</button>
      <ToolButton label={t('settings.cancel')} onClick={() => setNewShortcut(null)}><X size={14} /></ToolButton>
    </form>
  );

  return (
    <section data-keep-selection aria-label={t('browser.title')} style={{ width }}
      onKeyDown={(e) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
        const name = e.key === 'Tab' ? (e.shiftKey ? 'previous' : 'next')
          : ({ d: 'star', t: 'new', w: 'close', l: 'address', r: 'reload' } as Record<string, string>)[e.key.toLowerCase()];
        if (!name) return;
        e.preventDefault();
        e.stopPropagation();
        onKey(name);
      }}
      className="relative flex h-full shrink-0 flex-col border-r border-white/5 bg-[#0c0c0f]">
      {/* Abas */}
      <div role="tablist" className="flex h-9 shrink-0 items-end gap-1 bg-black/40 px-2 pt-1">
        {tabs.map((tab) => (
          <div key={tab.id} role="tab" aria-selected={tab.id === active} tabIndex={0} title={tab.title || t('browser.newTab')}
            onClick={() => select(tab)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) select(tab); }}
            onAuxClick={(e) => { if (e.button === 1) closeTab(tab.id); }}
            className={`group flex h-8 min-w-0 max-w-[180px] flex-1 cursor-pointer items-center gap-1.5 rounded-t-lg px-2 text-[11px] outline-none focus-visible:ring-1 focus-visible:ring-blue-500 ${tab.id === active ? 'bg-[#1c1c21] text-white' : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200'}`}>
            {tab.loading && tab.id === active ? <Loader2 size={13} className="shrink-0 animate-spin text-blue-400" /> : <SiteIcon url={tab.url} icon={tab.icon} size={13} />}
            <span className="min-w-0 flex-1 truncate">{tab.title || t('browser.newTab')}</span>
            <button type="button" title={t('browser.closeTab')} aria-label={t('browser.closeTab')} onClick={(e) => { e.stopPropagation(); closeTab(tab.id); }}
              className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-white/15 hover:text-white"><X size={11} /></button>
          </div>
        ))}
        <ToolButton label={`${t('browser.newTab')} (${tabs.length}/${MAX_TABS})`} disabled={tabs.length >= MAX_TABS} onClick={() => openTab()}><Plus size={15} /></ToolButton>
      </div>

      <form className="flex h-11 shrink-0 items-center gap-1 border-b border-white/5 bg-[#1c1c21] px-2"
        onSubmit={(e) => {
          e.preventDefault();
          const text = typed ?? page.url;
          if (!text.trim()) return;
          input.current?.blur();
          navigate(toAddress(text));
        }}>
        <ToolButton label={t('header.back')} disabled={!page.canBack} onClick={() => go('back')}><ArrowLeft size={16} /></ToolButton>
        <ToolButton label={t('browser.forward')} disabled={!page.canForward} onClick={() => go('forward')}><ArrowRight size={16} /></ToolButton>
        <ToolButton label={t('browser.reload')} disabled={!page.url} onClick={() => go('reload')}><RotateCw size={14} /></ToolButton>
        <div className="relative min-w-0 flex-1">
          <input ref={input} type="text" value={typed ?? page.url} spellCheck={false} autoComplete="off" placeholder={t('browser.search')} aria-label={t('browser.search')}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={() => setTyped(null)}
            onChange={(e) => setTyped(e.target.value)}
            className="h-[30px] w-full select-text rounded-full border border-white/10 bg-black/50 pl-4 pr-9 text-xs text-zinc-200 outline-none placeholder:text-zinc-500 focus:border-blue-500" />
          {page.url && (
            <button type="button" aria-pressed={starred} title={`${t(starred ? 'browser.removeShortcut' : 'browser.addShortcut')} (Ctrl+D)`} aria-label={t(starred ? 'browser.removeShortcut' : 'browser.addShortcut')}
              onClick={() => (starred ? removeShortcut(page.url) : starPage())}
              className={`absolute right-1.5 top-1 rounded-full p-1 hover:bg-white/10 ${starred ? 'text-blue-400' : 'text-zinc-500 hover:text-white'}`}>
              <Star size={14} fill={starred ? 'currentColor' : 'none'} />
            </button>
          )}
        </div>
        {video && (
          <>
            <button type="button" title={t('browser.addToProject')} aria-label={t('browser.addToProject')} onClick={() => addVideo(false)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-500"><Download size={15} /></button>
            <button type="button" title={t('ytDownload.addAtCurrentTime')} aria-label={t('ytDownload.addAtCurrentTime')} onClick={() => addVideo(true)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-500"><ClockArrowDown size={15} /></button>
          </>
        )}
        <ToolButton label={t('header.settings')} onClick={() => setSettingsOpen(!settingsOpen)}><Menu size={16} /></ToolButton>
        <ToolButton label={t('settings.dismiss')} onClick={onClose}><X size={16} /></ToolButton>
      </form>

      {/* Configurações: empurram a página para baixo, que não pode ficar sob nada do app */}
      {settingsOpen && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-white/5 bg-[#141418] px-3 py-2">
          <span className="text-[11px] text-zinc-400">{t('browser.onOpen')}</span>
          <div role="radiogroup" aria-label={t('browser.onOpen')} className="flex rounded-lg bg-black/50 p-0.5">
            {[false, true].map((value) => (
              <button key={String(value)} type="button" role="radio" aria-checked={restore === value} onClick={() => setRestore(value)}
                className={`rounded-md px-3 py-1 text-[11px] font-bold ${restore === value ? 'bg-blue-600 text-white' : 'text-zinc-400 hover:text-white'}`}>
                {t(value ? 'browser.previousTabs' : 'browser.newTab')}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Atalhos (na página inicial eles aparecem grandes) */}
      {page.url && (
        <div className="flex h-8 shrink-0 items-center gap-1 overflow-x-auto border-b border-white/5 px-2 [scrollbar-width:none]">
          {shortcuts.map((s) => (
            <button key={s.url} type="button" title={s.url} onClick={() => navigate(s.url)} onAuxClick={(e) => { if (e.button === 1) openTab(s.url, true); }}
              className="flex h-6 max-w-[130px] shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] text-zinc-300 hover:bg-white/10 hover:text-white">
              <SiteIcon url={s.url} icon={s.icon} size={13} /><span className="truncate">{s.title}</span>
            </button>
          ))}
          <button type="button" title={t('browser.addShortcut')} aria-label={t('browser.addShortcut')} onClick={() => setNewShortcut('')}
            className="shrink-0 rounded-md p-1 text-zinc-500 hover:bg-white/10 hover:text-white"><Plus size={13} /></button>
        </div>
      )}
      {shortcutForm}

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

      <div ref={area} data-browser-area className="mr-1 flex min-h-0 flex-1 items-center justify-center overflow-y-auto bg-[#111114] text-zinc-600">
        {failed ? <p className="px-6 text-center text-xs text-red-400">{failed}</p> : page.url ? <Globe size={40} /> : (
          <div className="flex max-w-[520px] flex-wrap justify-center gap-3 p-6">
            {shortcuts.map((s) => (
              <div key={s.url} className="group relative">
                <button type="button" title={s.url} onClick={() => navigate(s.url)}
                  className="flex h-24 w-24 flex-col items-center justify-center gap-2 rounded-2xl bg-white/5 px-2 text-[11px] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white">
                  <SiteIcon url={s.url} icon={s.icon} size={32} /><span className="w-full truncate text-center">{s.title}</span>
                </button>
                <button type="button" title={t('browser.removeShortcut')} aria-label={t('browser.removeShortcut')} onClick={() => removeShortcut(s.url)}
                  className="absolute right-1 top-1 rounded-full bg-black/60 p-1 text-zinc-300 opacity-0 hover:text-white focus-visible:opacity-100 group-hover:opacity-100"><X size={11} /></button>
              </div>
            ))}
            <button type="button" onClick={() => setNewShortcut('')}
              className="flex h-24 w-24 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/15 px-2 text-[11px] text-zinc-500 transition-colors hover:border-blue-500 hover:text-white">
              <Plus size={24} /><span className="w-full truncate text-center">{t('browser.addShortcut')}</span>
            </button>
          </div>
        )}
      </div>

      <div onMouseDown={(e) => { e.preventDefault(); onResizeStart(); }}
        className="absolute -right-1 top-0 z-[60] h-full w-2 cursor-col-resize transition-colors hover:bg-blue-500/40" />
    </section>
  );
};
