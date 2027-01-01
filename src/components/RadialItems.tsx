import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, MotionConfig } from 'framer-motion';
import { invoke } from '@tauri-apps/api/core';
import { Check, Copy, Download, Film, Globe, Image as ImageIcon, Loader2, MoreHorizontal, Music, Pause, Play, Scissors, Search, Type, X } from 'lucide-react';
import {
  CloudFontPreviewStyles, formatDuration, getLicenseKind,
  type FreesoundSound, type LicenseFilter, type PexelsItem, type PexelsPhoto, type PexelsVideo,
} from './ItensAside';
import { AddCard, Empty, RadialShell, useHoles } from './radial';
import { BROWSER_BLUE, browserAvailable } from './BrowserPanel';

// ---------------------------------------------------------------------------
// Itens em menu circular: abre com dois cliques em uma área vazia da timeline.
// O item escolhido entra naquele ponto; sons, imagens e fontes da internet são
// baixados antes. O ItensAside continua existindo, com os mesmos dados.
// ---------------------------------------------------------------------------

export interface ItemsTarget {
  /** Faixa clicada; null = área sem faixa, e o item cria uma. */
  trackId: number | null;
  trackType: string | null;
  time: number;
  /** Ponto da tela onde foi clicado. */
  x: number;
  y: number;
}

export type NewItem = { kind: 'media'; name: string } | { kind: 'text'; font: string };

interface Props {
  target: ItemsTarget | null;
  onClose: () => void;
  assets: any[];
  availableFonts: string[];
  pixelsPerSecond: number;
  currentProjectPath: string | null;
  settingsFolder: string | null;
  formatTime: (seconds: number) => string;
  /** Abre a janela de arquivos; devolve os nomes do que entrou no projeto. */
  handleImportFile: () => Promise<string[]>;
  /** Pergunta se o que acabou de entrar vai para a timeline; true = foi. */
  offerToPlace: (names: string[], target: ItemsTarget) => Promise<boolean>;
  loadAssets: () => Promise<void>;
  loadSystemFonts: () => Promise<void>;
  showNotify: (message: string, type: any) => void;
  insertItem: (item: NewItem, target: ItemsTarget) => Promise<void>;
  /** Abre o arquivo no monitor de subclips. */
  openSubclip: (name: string) => void;
  /** Divide a tela com o navegador. */
  openBrowser: () => void;
}

type SectionId = 'media' | 'sound' | 'images' | 'text';

// As cores das abas do ItensAside
const COLORS: Record<SectionId, string> = { media: '#c026d3', sound: '#e11d48', images: '#0284c7', text: '#0e7490' };
const DEFAULT_COLOR = '#7c3aed';

/** Espera uma condição que depende do próximo desenho da tela. */
const until = async (ready: () => boolean, timeout = 3000) => {
  const limit = performance.now() + timeout;
  while (!ready() && performance.now() < limit) await new Promise((r) => setTimeout(r, 30));
};

const fontNameOf = (path: string) => (path.split(/[\\/]/).pop() || '').split('.')[0];

// ── Peças ──────────────────────────────────────────────────────────────────

/** Primeira coluna de cada seção: busca e filtros. */
const Filters = ({ children }: { children: React.ReactNode }) => (
  <div className="flex h-full w-[150px] shrink-0 flex-col gap-2">{children}</div>
);

const SearchField = ({ value, onChange, placeholder, busy }: { value: string; onChange: (v: string) => void; placeholder: string; busy?: boolean }) => {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  return (
    <div className="relative shrink-0">
      {busy ? <Loader2 size={12} className="absolute left-2 top-2.5 animate-spin text-white" /> : <Search size={12} className="absolute left-2 top-2.5 text-zinc-400" />}
      <input ref={input} type="text" value={value} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(e.target.value)}
        className="h-8 w-full select-text rounded-lg border border-white/15 bg-black/40 pl-7 pr-6 text-[11px] text-white outline-none placeholder:text-zinc-400 focus:border-(--clip)" />
      {value && (
        <button type="button" title={t('settings.dismiss')} aria-label={t('settings.dismiss')} onClick={() => { onChange(''); input.current?.focus(); }} className="absolute right-1.5 top-2 text-zinc-400 hover:text-white">
          <X size={14} />
        </button>
      )}
    </div>
  );
};

const Chips = <T extends string>({ options, isOn, onPick }: { options: { id: T; label: string; title?: string }[]; isOn: (id: T) => boolean; onPick: (id: T) => void }) => (
  <div className="flex shrink-0 flex-wrap gap-1">
    {options.map(({ id, label, title }) => (
      <button key={id} type="button" aria-pressed={isOn(id)} title={title ?? label} onClick={() => onPick(id)}
        className={`h-6 min-w-0 flex-auto truncate rounded-md border px-1.5 text-[9px] font-bold uppercase text-white transition-colors ${isOn(id) ? 'border-(--clip) bg-(--clip)' : 'border-white/15 bg-white/5 hover:bg-white/15'}`}>
        {label}
      </button>
    ))}
  </div>
);

/** Colunas de cartões; `rows` por coluna. */
const Grid = ({ rows, width, children }: { rows: number; width: number; children: React.ReactNode }) => (
  <div className="grid h-full shrink-0 grid-flow-col gap-2" style={{ gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`, gridAutoColumns: width }}>{children}</div>
);

/** Cartão clicável; `extra` são botões por cima dele. */
const ItemCard = ({ title, onPick, busy, disabled, extra, children }: {
  title: string; onPick: () => void; busy: boolean; disabled: boolean; extra?: React.ReactNode; children: React.ReactNode;
}) => (
  <div className={`group relative min-w-0 overflow-hidden rounded-lg border border-white/15 bg-black/40 transition-colors hover:border-(--clip) ${disabled && !busy ? 'opacity-40' : ''}`}>
    <button type="button" title={title} disabled={disabled} onClick={onPick} className="absolute inset-0 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white">
      {children}
    </button>
    {extra}
    {busy && <span className="absolute inset-0 flex items-center justify-center bg-black/70"><Loader2 size={20} className="animate-spin text-white" /></span>}
  </div>
);

const Caption = ({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) => (
  <span className="absolute inset-x-0 bottom-0 flex items-end gap-1 bg-gradient-to-t from-black/90 to-transparent px-1.5 pb-1 pt-4 text-[9px] font-semibold text-white">
    <span className="min-w-0 flex-1 truncate">{children}</span>
    {right && <span className="shrink-0 font-mono text-[8px] text-zinc-300">{right}</span>}
  </span>
);

/** Sem a chave da API não há busca: mostra como conseguir uma e o campo para colar. */
const KeyForm = ({ service, onSave }: { service: 'freesound' | 'pexels'; onSave: (key: string) => Promise<void> }) => {
  const { t } = useTranslation();
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => { if (!key.trim() || saving) return; setSaving(true); await onSave(key.trim()); setSaving(false); };
  return (
    <>
      <div className="flex h-full w-[172px] shrink-0 flex-col gap-2 rounded-xl border border-white/15 bg-white/5 p-3">
        <p className="text-[10px] font-black uppercase text-white">{t(service === 'freesound' ? 'sidebar.apiKeyFreesound' : 'sidebar.apiKeyPexels')}</p>
        <p className="text-[10px] leading-snug text-zinc-300">{t(`sidebar.${service}NeedKey`)}</p>
        <input type="password" autoComplete="off" value={key} placeholder={t('sidebar.pasteKeyHere')} aria-label={t('sidebar.pasteKeyHere')}
          onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') save(); }}
          className="mt-auto h-8 w-full select-text rounded-lg border border-white/15 bg-black/40 px-2 text-[11px] text-white outline-none placeholder:text-zinc-400 focus:border-(--clip)" />
        <button type="button" disabled={!key.trim() || saving} onClick={save} className="h-8 shrink-0 rounded-lg bg-(--clip) text-[10px] font-black uppercase text-white disabled:opacity-40">
          {t('sidebar.save')}
        </button>
      </div>
      <ol className="custom-scrollbar h-full w-[178px] shrink-0 list-inside list-decimal space-y-2 overflow-y-auto rounded-xl border border-white/15 bg-white/5 p-3 text-[10px] leading-snug text-zinc-200">
        {(t(`sidebar.${service}Steps`, { returnObjects: true }) as string[]).slice(0, -1).map((step) => <li key={step} className="break-words">{step}</li>)}
      </ol>
    </>
  );
};

/** Chave da API guardada na pasta de configurações; undefined = ainda lendo. */
const useApiKey = (service: 'freesound' | 'pexels', settingsFolder: string | null, onError: (e: unknown) => void) => {
  const [key, setKey] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!settingsFolder) { setKey(null); return; }
    invoke<string | null>(`read_${service}_api_key`, { settingsFolder }).then((k) => setKey(k || null)).catch(() => setKey(null));
  }, [service, settingsFolder]);
  const save = async (apiKey: string) => {
    try { await invoke(`save_${service}_api_key`, { settingsFolder, apiKey }); setKey(apiKey); } catch (e) { onError(e); }
  };
  return [key, save] as const;
};

/** Busca 600 ms depois da última tecla e descarta respostas atrasadas. */
const useSearch = <T,>(query: string, deps: unknown[], search: (q: string) => Promise<T[]>, onError: (e: unknown) => void) => {
  const [state, setState] = useState<{ results: T[]; loading: boolean; done: boolean }>({ results: [], loading: false, done: false });
  useEffect(() => {
    const q = query.trim();
    if (!q) { setState({ results: [], loading: false, done: false }); return; }
    let current = true;
    setState((s) => ({ ...s, loading: true }));
    const timer = setTimeout(() => {
      search(q)
        .then((results) => { if (current) setState({ results, loading: false, done: true }); })
        .catch((e) => { if (current) { setState({ results: [], loading: false, done: true }); onError(e); } });
    }, 600);
    return () => { current = false; clearTimeout(timer); };
  }, [query, ...deps]);
  return state;
};

// ── Seções ─────────────────────────────────────────────────────────────────

interface SectionProps {
  props: Props;
  target: ItemsTarget;
  /** Item que está sendo colocado; os outros esperam. */
  busy: string | null;
  /** Prepara o item (baixa, se preciso) e o coloca na timeline. */
  place: (key: string, prepare: () => Promise<NewItem>) => void;
  onError: (e: unknown) => void;
  close: () => void;
}

const MediaSection = ({ props, target, busy, place, close }: SectionProps) => {
  const { t } = useTranslation();
  const { assets, formatTime } = props;
  const [query, setQuery] = useState('');
  // Já começa com o que cabe na faixa clicada; o resto iria para uma faixa nova.
  const [types, setTypes] = useState<string[]>(target.trackType === 'audio' ? ['audio'] : target.trackType === 'video' ? ['video', 'image'] : []);
  // Cartão com o menu dos três pontinhos aberto; um clique fora fecha.
  const [menu, setMenu] = useState<string | null>(null);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (e: PointerEvent) => { if (!(e.target as Element).closest?.('[data-item-menu]')) setMenu(null); };
    window.addEventListener('pointerdown', dismiss, true);
    return () => window.removeEventListener('pointerdown', dismiss, true);
  }, [menu]);
  const known = useRef(new Set(assets.map((a) => a.name)));
  const importFiles = async () => {
    const names = await props.handleImportFile();
    if (names.length && await props.offerToPlace(names, target)) close();
  };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = assets.filter((a) => a.name.toLowerCase().includes(q) && (!types.length || types.includes(a.type)));
    // O que foi importado com o menu aberto aparece primeiro.
    return [...list.filter((a) => !known.current.has(a.name)), ...list.filter((a) => known.current.has(a.name))];
  }, [assets, query, types]);

  return (
    <>
      <Filters>
        <SearchField value={query} onChange={setQuery} placeholder={t('sidebar.searchAssets')} />
        <Chips
          options={[{ id: 'image', label: t('sidebar.images') }, { id: 'video', label: t('sidebar.video') }, { id: 'audio', label: t('sidebar.audio') }]}
          isOn={(id) => types.includes(id)} onPick={(id) => setTypes((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]))}
        />
        <div className="flex min-h-0 flex-1"><AddCard wide label={t('sidebar.importMedia')} color={COLORS.media} onClick={importFiles} /></div>
      </Filters>
      {shown.length === 0 ? <Empty icon={<Film size={26} />}>{t('sidebar.noResultsFound')}</Empty> : (
        <Grid rows={2} width={136}>
          {shown.map((a) => (
            <ItemCard key={a.path} title={a.name} busy={busy === a.path} disabled={!!busy} onPick={() => place(a.path, async () => ({ kind: 'media', name: a.name }))}
              extra={
                <span data-item-menu className="absolute right-1 top-1 flex flex-col items-end gap-1">
                  <button type="button" disabled={!!busy} title={t('sidebar.options')} aria-label={t('sidebar.options')} aria-haspopup="menu" aria-expanded={menu === a.path}
                    onClick={() => setMenu((m) => (m === a.path ? null : a.path))}
                    className={`flex h-6 w-6 items-center justify-center rounded-md text-white hover:bg-(--clip) ${menu === a.path ? 'bg-(--clip)' : 'bg-black/60'}`}>
                    <MoreHorizontal size={14} />
                  </button>
                  {menu === a.path && (
                    <span role="menu" className="rounded-lg border border-white/15 bg-zinc-900 p-1 shadow-2xl">
                      <button type="button" role="menuitem" onClick={() => { close(); props.openSubclip(a.name); }}
                        className="flex items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-[11px] text-white hover:bg-(--clip)">
                        <Scissors size={12} />{t('timeline.subclip')}
                      </button>
                    </span>
                  )}
                </span>
              }>
              {a.type === 'audio' ? <Music size={26} className="absolute inset-0 m-auto text-zinc-400" />
                : a.thumbnailUrl ? <img src={a.thumbnailUrl} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
                : <Loader2 size={18} className="absolute inset-0 m-auto animate-spin text-zinc-500" />}
              <Caption right={a.type !== 'image' && a.duration ? formatTime(a.duration) : undefined}>{a.name}</Caption>
            </ItemCard>
          ))}
        </Grid>
      )}
    </>
  );
};

const SoundSection = ({ props, busy, place, onError }: SectionProps) => {
  const { t } = useTranslation();
  const [apiKey, saveKey] = useApiKey('freesound', props.settingsFolder, onError);
  const [query, setQuery] = useState('');
  const [license, setLicense] = useState<LicenseFilter>('cc0');
  const [playing, setPlaying] = useState<number | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const { results, loading, done } = useSearch<FreesoundSound>(query, [license, apiKey],
    (q) => invoke('search_freesound', { query: q, licenseFilter: license, apiKey }), onError);

  const stop = () => { audio.current?.pause(); audio.current = null; setPlaying(null); };
  useEffect(() => () => { audio.current?.pause(); }, []);

  if (apiKey === undefined) return null;
  if (!apiKey) return <KeyForm service="freesound" onSave={saveKey} />;

  const urlOf = (s: FreesoundSound) => s.previews['preview-hq-mp3'] || s.previews['preview-lq-mp3'];
  const listen = (s: FreesoundSound) => {
    const wasPlaying = playing === s.id;
    stop();
    if (wasPlaying) return;
    const player = new Audio(urlOf(s));
    audio.current = player;
    setPlaying(s.id);
    player.onended = () => { if (audio.current === player) stop(); };
    player.play().catch(() => { if (audio.current === player) stop(); });
  };
  const copyCredit = async (s: FreesoundSound) => {
    try {
      await navigator.clipboard.writeText(`"${s.name}" by ${s.username} — Freesound.org (${s.license})`);
      setCopied(s.id);
    } catch (e) { onError(e); }
  };

  return (
    <>
      <Filters>
        <SearchField value={query} onChange={setQuery} placeholder={t('sidebar.searchSounds')} busy={loading} />
        <Chips
          options={[
            { id: 'cc0', label: 'CC0', title: t('aside.licenseCC0tip') },
            { id: 'ccby', label: 'CC BY', title: t('aside.licenseCCBYtip') },
            { id: 'ccnc', label: 'CC NC', title: t('aside.licenseCCNCtip') },
          ]}
          isOn={(id) => license === id} onPick={setLicense}
        />
        <p className="mt-auto text-[9px] text-zinc-400">{t('sidebar.poweredByFreesound')}</p>
      </Filters>
      {results.length === 0 ? (
        <Empty icon={<Music size={26} />}>{loading ? t('sidebar.searchingLabel') : done ? t('sidebar.noResultsFound') : t('sidebar.searchRoyaltyFreeSounds')}</Empty>
      ) : (
        <Grid rows={4} width={190}>
          {results.filter(urlOf).map((s) => (
            <ItemCard
              key={s.id} title={s.name} busy={busy === `sound-${s.id}`} disabled={!!busy}
              onPick={() => { stop(); place(`sound-${s.id}`, async () => ({
                kind: 'media',
                name: await invoke<string>('download_freesound', { soundId: s.id, soundName: s.name, previewUrl: urlOf(s), projectPath: props.currentProjectPath }),
              })); }}
              extra={<>
                <span className="absolute inset-y-0 left-1.5 flex items-center">
                  <button type="button" onClick={() => listen(s)} aria-label={s.name} aria-pressed={playing === s.id}
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-(--clip) text-white hover:brightness-125">
                    {playing === s.id ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
                  </button>
                </span>
                {getLicenseKind(s.license) !== 'cc0' && (
                  <button type="button" title={t('sidebar.copyAuthorCredit')} aria-label={t('sidebar.copyAuthorCredit')} onClick={() => copyCredit(s)}
                    className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md bg-white/10 text-white hover:bg-white/25">
                    {copied === s.id ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                )}
              </>}
            >
              <span className={`flex h-full flex-col justify-center pl-12 ${getLicenseKind(s.license) === 'cc0' ? 'pr-2' : 'pr-9'}`}>
                <span className="truncate text-[10px] font-bold text-white">{s.name}</span>
                <span className="font-mono text-[9px] text-zinc-400">{formatDuration(s.duration)}</span>
              </span>
            </ItemCard>
          ))}
        </Grid>
      )}
    </>
  );
};

const videoFileOf = (v: PexelsVideo) => {
  const files = v.video_files.filter((f) => f.link && f.quality !== 'hls');
  return files.find((f) => f.quality === 'hd') || files.find((f) => f.quality === 'sd') || files[0];
};

const ImagesSection = ({ props, busy, place, onError }: SectionProps) => {
  const { t } = useTranslation();
  const [apiKey, saveKey] = useApiKey('pexels', props.settingsFolder, onError);
  const [query, setQuery] = useState('');
  const [media, setMedia] = useState<'image' | 'video' | 'both'>('image');
  const [orientation, setOrientation] = useState<'landscape' | 'portrait' | 'square' | 'all'>('landscape');
  const { results, loading, done } = useSearch<PexelsItem>(query, [media, orientation, apiKey], async (q) => {
    const args = { query: q, orientation: orientation === 'all' ? '' : orientation, apiKey };
    const [photos, videos] = await Promise.all([
      media === 'video' ? [] : invoke<PexelsPhoto[]>('search_pexels', args),
      media === 'image' ? [] : invoke<PexelsVideo[]>('search_pexels_videos', args),
    ]);
    // Alterna foto e vídeo
    return Array.from({ length: Math.max(photos.length, videos.length) }).flatMap((_, i): PexelsItem[] => [
      ...(photos[i] ? [{ kind: 'photo' as const, data: photos[i] }] : []),
      ...(videos[i] && videoFileOf(videos[i]) ? [{ kind: 'video' as const, data: videos[i] }] : []),
    ]);
  }, onError);

  if (apiKey === undefined) return null;
  if (!apiKey) return <KeyForm service="pexels" onSave={saveKey} />;

  const download = async (item: PexelsItem): Promise<NewItem> => ({
    kind: 'media',
    name: item.kind === 'photo'
      ? await invoke<string>('download_pexels', { photoId: item.data.id, photoUrl: item.data.src.large2x || item.data.src.large, alt: item.data.alt, projectPath: props.currentProjectPath })
      : await invoke<string>('download_pexels_video', { videoId: item.data.id, videoUrl: videoFileOf(item.data).link, author: item.data.user.name, projectPath: props.currentProjectPath }),
  });

  return (
    <>
      <Filters>
        <SearchField value={query} onChange={setQuery} placeholder={t('sidebar.searchImagesVideos')} busy={loading} />
        <Chips options={(['image', 'video', 'both'] as const).map((id) => ({ id, label: t(`sidebar.mediaType.${id}`) }))} isOn={(id) => media === id} onPick={setMedia} />
        <Chips
          options={([['landscape', 'wide'], ['portrait', 'portrait'], ['square', 'square'], ['all', 'all']] as const).map(([id, key]) => ({ id, label: t(`sidebar.orientation.${key}`) }))}
          isOn={(id) => orientation === id} onPick={setOrientation}
        />
        <p className="mt-auto text-[9px] text-zinc-400">{t('sidebar.poweredByPexels')}</p>
      </Filters>
      {results.length === 0 ? (
        <Empty icon={<ImageIcon size={26} />}>{loading ? t('sidebar.searchingLabel') : done ? t('sidebar.noResultsFound') : t('sidebar.searchRoyaltyFreeImages')}</Empty>
      ) : (
        <Grid rows={2} width={150}>
          {results.map((item) => {
            const key = `${item.kind}-${item.data.id}`;
            const author = item.kind === 'photo' ? item.data.photographer : item.data.user.name;
            return (
              <ItemCard key={key} title={(item.kind === 'photo' && item.data.alt) || author} busy={busy === key} disabled={!!busy} onPick={() => place(key, () => download(item))}>
                <img src={item.kind === 'photo' ? item.data.src.medium : item.data.video_pictures[0]?.picture || item.data.image || ''} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
                {item.kind === 'video' && <Play size={18} fill="currentColor" className="absolute inset-0 m-auto text-white drop-shadow" />}
                <Caption right={item.kind === 'video' ? formatDuration(item.data.duration) : undefined}>{author}</Caption>
              </ItemCard>
            );
          })}
        </Grid>
      )}
    </>
  );
};

const TextSection = ({ props, busy, place }: SectionProps) => {
  const { t } = useTranslation();
  const { availableFonts, settingsFolder, loadSystemFonts } = props;
  const [cloud, setCloud] = useState<any[] | null>(null);
  useEffect(() => {
    // Sem internet, ficam só as fontes já baixadas.
    invoke<any>('fetch_cloud_fonts').then((d) => setCloud(d.fonts ?? [])).catch(() => setCloud([]));
  }, []);
  const missing = (cloud ?? []).filter((f) => !availableFonts.some((path) => path.includes(f.file)));

  const download = async (font: any): Promise<NewItem> => {
    const name = fontNameOf(font.file);
    await invoke('download_font_file', { id: font.id, path: `${settingsFolder}/fonts/${font.file}`, settingsFolder });
    await loadSystemFonts();
    // O texto só é desenhado certo com a fonte já carregada.
    await until(() => [...document.fonts].some((f) => f.family.replace(/["']/g, '') === name && f.status === 'loaded'));
    return { kind: 'text', font: name };
  };

  if (!availableFonts.length && cloud && !cloud.length) return <Empty icon={<Type size={26} />}>{t('sidebar.noFonts')}</Empty>;
  return (
    <>
      <CloudFontPreviewStyles fonts={missing} />
      <Grid rows={4} width={164}>
        {availableFonts.map((path) => {
          const name = fontNameOf(path);
          return (
            <ItemCard key={path} title={name} busy={busy === path} disabled={!!busy} onPick={() => place(path, async () => ({ kind: 'text', font: name }))}>
              <span className="flex h-full items-center px-3"><span className="truncate text-[16px] leading-normal text-white" style={{ fontFamily: `"${name}"` }}>{name.replace(/_/g, ' ')}</span></span>
            </ItemCard>
          );
        })}
        {missing.map((font) => {
          const name = fontNameOf(font.file);
          return (
            <ItemCard key={`cloud-${font.id}`} title={name} busy={busy === `cloud-${font.id}`} disabled={!!busy} onPick={() => place(`cloud-${font.id}`, () => download(font))}>
              <span className="flex h-full items-center gap-2 px-3">
                <span className="min-w-0 flex-1 truncate text-[16px] leading-normal text-zinc-300" style={{ fontFamily: `'${name}_preview', sans-serif` }}>{name.replace(/_/g, ' ')}</span>
                {font.plan !== 'free' && <span className="shrink-0 text-[8px] font-black uppercase text-amber-400">{font.plan}</span>}
                <Download size={12} className="shrink-0 text-zinc-300" />
              </span>
            </ItemCard>
          );
        })}
      </Grid>
    </>
  );
};

// ── Tela ───────────────────────────────────────────────────────────────────

const Overlay = (props: Props & { target: ItemsTarget }) => {
  const { target, pixelsPerSecond, formatTime } = props;
  const { t } = useTranslation();
  const [section, setSection] = useState<SectionId | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const holes = useHoles(target.trackId === null ? null : `[data-track-area="${target.trackId}"]`);
  const color = section ? COLORS[section] : DEFAULT_COLOR;

  // Um download demora: ao terminar, vale o estado atual, e não o do clique.
  const latest = useRef(props);
  latest.current = props;
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  const close = () => { open.current = false; props.onClose(); };

  const onError = (e: unknown) => latest.current.showNotify(e instanceof Error ? e.message : String(e), 'error');

  const place = async (key: string, prepare: () => Promise<NewItem>) => {
    if (busy) return;
    setBusy(key);
    try {
      const item = await prepare();
      if (item.kind === 'media' && !latest.current.assets.some((a) => a.name === item.name)) {
        await latest.current.loadAssets();
        await until(() => !open.current || latest.current.assets.some((a) => a.name === item.name));
      }
      // Fechou o menu durante o download: o item fica só na biblioteca.
      if (!open.current) return;
      await latest.current.insertItem(item, target);
      close();
    } catch (e) {
      onError(e);
      setBusy(null);
    }
  };

  const options = [
    { id: 'media', label: t('sidebar.tabs.Media'), Icon: Film },
    { id: 'sound', label: t('sidebar.audio'), Icon: Music },
    { id: 'images', label: t('sidebar.images'), Icon: ImageIcon },
    { id: 'text', label: t('sidebar.tabs.Text'), Icon: Type },
    ...(browserAvailable ? [{ id: 'browser', label: t('browser.title'), Icon: Globe, iconColor: BROWSER_BLUE }] : []),
  ];

  const row = holes.target;
  const trackLeft = row && document.querySelector(`[data-track-area="${target.trackId}"]`)?.getBoundingClientRect().left;
  const x = typeof trackLeft === 'number' ? trackLeft + target.time * pixelsPerSecond : target.x;
  const area = row ?? { top: target.y - 24, bottom: target.y + 24 };
  const sectionProps = { props, target, busy, place, onError, close };

  return (
    <RadialShell
      title={t('sidebar.importMedia')} color={color} x={x} anchor={area} size={holes} sharp={row ? [row] : []}
      options={options} section={section} onSection={(id: SectionId | 'browser') => {
        if (busy) return;
        if (id === 'browser') { close(); props.openBrowser(); } else setSection(id);
      }} onClose={close} panelKey={String(section)}
      marker={
        // Onde o item vai entrar
        <div aria-hidden className="absolute w-0.5 -translate-x-1/2 transition-colors" style={{ left: x, top: area.top, height: area.bottom - area.top, background: color, boxShadow: `0 0 10px ${color}` }}>
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full px-2 py-1 font-mono text-[10px] font-bold text-white transition-colors" style={{ background: color }}>
            {formatTime(target.time)}
          </span>
        </div>
      }
    >
      {section === 'media' && <MediaSection {...sectionProps} />}
      {section === 'sound' && <SoundSection {...sectionProps} />}
      {section === 'images' && <ImagesSection {...sectionProps} />}
      {section === 'text' && <TextSection {...sectionProps} />}
    </RadialShell>
  );
};

export const RadialItems = (props: Props) => createPortal(
  <MotionConfig reducedMotion="user">
    <AnimatePresence>
      {props.target && <Overlay key={`${props.target.trackId}-${props.target.time}`} {...props} target={props.target} />}
    </AnimatePresence>
  </MotionConfig>,
  document.body,
);
