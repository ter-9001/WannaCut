import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeftRight, MousePointer2, Settings2, Sparkles, X } from 'lucide-react';
import { polar, wedge } from './radial';

// Aviso no topo do painel antigo: dois cliques no clip abrem o menu circular.
// As animações (tip-*) ficam no index.css.

const DONE_KEY = 'wannacut_tip_quick_menu';
const REPEAT_MS = 20 * 60 * 1000;
const PLAY_MS = 3 * 4000; // três voltas da animação, que dura 4 s

/**
 * Quando a animação deve tocar: ao abrir o projeto, a cada 20 minutos e sempre que o vídeo
 * é pausado (`paused`: o play está rodando e a animação espera). Se a hora chegar
 * sem o painel na tela, ela espera. `used`: a pessoa abriu o menu, então o aviso já ensinou.
 */
export const useQuickMenuTip = (used: boolean, paused: boolean) => {
  const [done, setDone] = useState(() => localStorage.getItem(DONE_KEY) === '1');
  const [due, setDue] = useState(true);
  const dismiss = useCallback(() => { localStorage.setItem(DONE_KEY, '1'); setDone(true); }, []);
  const played = useCallback(() => setDue(false), []);
  useEffect(() => { if (used) dismiss(); }, [used, dismiss]);
  useEffect(() => { if (!paused) setDue(true); }, [paused]);
  useEffect(() => {
    if (done) return;
    const timer = setInterval(() => setDue(true), REPEAT_MS);
    return () => clearInterval(timer);
  }, [done]);
  return { visible: !done, due, played, dismiss };
};

const SLICES = [Settings2, Sparkles, ArrowLeftRight];

const Scene = ({ color, name }: { color: string; name: string }) => (
  <div aria-hidden dir="ltr" className="relative mx-auto mt-2 h-[100px] w-[190px]">
    <svg viewBox="0 0 240 240" className="tip-ring absolute left-1/2 top-0 -ml-[34px] h-[68px] w-[68px]">
      {SLICES.map((Icon, i) => {
        const [x, y] = polar(77, -90 + i * 120);
        return (
          <g key={i}>
            <path d={wedge(-150 + i * 120, -30 + i * 120)} fill={i === 0 ? color : 'rgb(39,39,42)'} stroke="rgba(255,255,255,.2)" />
            <Icon x={x - 21} y={y - 21} size={42} color="#fff" />
          </g>
        );
      })}
      <circle cx={120} cy={120} r={36} fill="#18181b" stroke="rgba(255,255,255,.2)" />
      <X x={102} y={102} size={36} color="#d4d4d8" />
    </svg>
    <div className="tip-clip absolute inset-x-0 bottom-0 flex h-6 items-center rounded-md border border-white/25 px-2" style={{ background: color }}>
      <span className="max-w-[70px] truncate text-[8px] font-black uppercase italic text-white">{name}</span>
    </div>
    <span className="tip-ripple tip-ripple-1 absolute bottom-0 left-1/2 -ml-3 h-6 w-6 rounded-full border-2 border-white" />
    <span className="tip-ripple tip-ripple-2 absolute bottom-0 left-1/2 -ml-3 h-6 w-6 rounded-full border-2 border-white" />
    <MousePointer2 size={16} fill="#fff" color="#000" className="tip-cursor absolute bottom-[-4px] left-1/2" />
  </div>
);

export const QuickMenuTip = ({ color, clipName, play, onPlayed, onDismiss }: {
  color: string; clipName: string; play: boolean; onPlayed: () => void; onDismiss: () => void;
}) => {
  const { t } = useTranslation();
  useEffect(() => {
    if (!play) return;
    const timer = setTimeout(onPlayed, PLAY_MS);
    return () => clearTimeout(timer);
  }, [play, onPlayed]);

  return (
    <div role="note" className="shrink-0 border-b px-3 py-2" style={{ borderColor: `${color}55`, background: `${color}1f` }}>
      <div className="flex items-center gap-2">
        <MousePointer2 size={12} className="shrink-0" style={{ color }} />
        <p className="min-w-0 flex-1 text-[10px] font-bold leading-snug text-zinc-200">{t('properties.quickMenuTip')}</p>
        <button type="button" title={t('settings.dismiss')} aria-label={t('settings.dismiss')} onClick={onDismiss}
          className="shrink-0 rounded-full p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white">
          <X size={12} />
        </button>
      </div>
      {play && <Scene color={color} name={clipName} />}
    </div>
  );
};
