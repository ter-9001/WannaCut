import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { listen } from '@tauri-apps/api/event';
import { CloudOff, Download } from 'lucide-react';
import { EFFECT_VIDEOS } from '@/effectVideos';

// Aviso sobre o preview enquanto o vídeo de um efeito (VHS, poeira) é baixado.

interface Status { name: string; state: 'downloading' | 'preparing' | 'done' | 'failed'; percent: number | null }

const FAILED_MS = 6000;

export const EffectDownloads = () => {
  const { t } = useTranslation();
  const [items, setItems] = useState<Status[]>([]);

  useEffect(() => {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const remove = (name: string) => setItems((list) => list.filter((i) => i.name !== name));
    const unlisten = listen<Status>('effect-download', ({ payload }) => {
      clearTimeout(timers.get(payload.name));
      if (payload.state === 'done') { remove(payload.name); return; }
      if (payload.state === 'failed') timers.set(payload.name, setTimeout(() => remove(payload.name), FAILED_MS));
      setItems((list) => (list.some((i) => i.name === payload.name)
        ? list.map((i) => (i.name === payload.name ? payload : i))
        : [...list, payload]));
    });
    return () => { unlisten.then((stop) => stop()); timers.forEach(clearTimeout); };
  }, []);

  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 top-3 z-20 flex flex-col items-center gap-2 px-3">
      <AnimatePresence>
        {items.map(({ name, state, percent }) => {
          const failed = state === 'failed';
          const Icon = failed ? CloudOff : Download;
          const effect = EFFECT_VIDEOS.find((e) => e.file === name);
          const label = effect ? t(`effects.video.${effect.id}`) : name;
          const text = t(failed ? 'effects.downloadFailed' : state === 'preparing' ? 'effects.preparing' : 'effects.downloading');
          return (
            <motion.div
              key={name} initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}
              className="w-60 max-w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-white shadow-2xl backdrop-blur-sm"
            >
              <div className="flex items-center gap-2">
                <Icon size={14} className={`shrink-0 ${failed ? 'text-red-400' : 'animate-pulse text-purple-300'}`} />
                <span className="min-w-0 flex-1 text-[10px] font-bold leading-tight">
                  {text}
                  <span className="block truncate text-[9px] font-medium text-zinc-300">{label}</span>
                </span>
                {state === 'downloading' && percent !== null && <span className="font-mono text-[12px] font-bold text-purple-200">{percent}%</span>}
              </div>
              {!failed && (
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/15">
                  <div className={`h-full rounded-full bg-purple-400 transition-[width] duration-200 ${state === 'preparing' ? 'animate-pulse' : ''}`}
                    style={{ width: `${state === 'preparing' ? 100 : percent ?? 0}%` }} />
                </div>
              )}
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
};
