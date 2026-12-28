
import { memo, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Music } from 'lucide-react';
import { getAssetTimeAtTimelineTime } from '@/Render/Render';

interface WaveformData {
  peaks: number[];
  peaks_per_second: number;
}

// Um resultado por arquivo, compartilhado por todos os clips que o usam.
const waveformCache = new Map<string, Promise<WaveformData>>();

// Cada cálculo abre um ffmpeg no Rust: limita quantos rodam juntos.
const MAX_CONCURRENT = 2;
let running = 0;
const waiting: (() => void)[] = [];

async function computeWaveform(path: string): Promise<WaveformData> {
  if (running >= MAX_CONCURRENT) await new Promise<void>(resolve => waiting.push(resolve));
  else running++;
  try {
    return await invoke<WaveformData>('get_waveform_data', { path });
  } finally {
    const next = waiting.shift();
    if (next) next(); // passa a vaga adiante
    else running--;
  }
}

function loadWaveform(path: string): Promise<WaveformData> {
  let cached = waveformCache.get(path);
  if (!cached) {
    cached = computeWaveform(path);
    cached.catch(() => waveformCache.delete(path));
    waveformCache.set(path, cached);
  }
  return cached;
}

const BARS = 200;

/** Maior pico dentro de cada barra. `indexAt` diz em que pico cada barra começa. */
function getBarPeaks(peaks: number[], bars: number, indexAt: (bar: number) => number): number[] {
  return Array.from({ length: bars }, (_, bar) => {
    const a = indexAt(bar);
    const b = indexAt(bar + 1);
    const from = Math.max(0, Math.floor(Math.min(a, b)));
    const to = Math.max(from + 1, Math.ceil(Math.max(a, b)));
    let max = 0;
    for (let i = from; i < to && i < peaks.length; i++) max = Math.max(max, peaks[i]);
    return max;
  });
}

/** Picos só do trecho do arquivo que o clip toca (corte, velocidade e reverse). */
function getClipPeaks({ peaks, peaks_per_second }: WaveformData, clip: any): number[] {
  return getBarPeaks(peaks, BARS, bar =>
    (getAssetTimeAtTimelineTime((bar / BARS) * clip.duration, clip) + (clip.beginmoment || 0)) * peaks_per_second);
}

function drawBars(canvas: HTMLCanvasElement, bars: number[], color: string) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = color;
  const barWidth = canvas.width / bars.length;
  bars.forEach((peak, i) => {
    const height = peak * canvas.height;
    const y = (canvas.height - height) / 2;
    ctx.fillRect(i * barWidth, y, barWidth - 1, height);
  });
}

/** Dados da waveform de um arquivo; `null` enquanto carrega, sem picos se falhar. */
function useWaveform(path: string): WaveformData | null {
  const [data, setData] = useState<WaveformData | null>(null);
  useEffect(() => {
    let cancelled = false;
    setData(null);
    loadWaveform(path)
      .then(d => { if (!cancelled) setData(d); })
      .catch(err => {
        console.error(err);
        if (!cancelled) setData({ peaks: [], peaks_per_second: 1 });
      });
    return () => { cancelled = true; };
  }, [path]);
  return data;
}

const Waveform = memo(({ path, color, clip }: { path: string; color: string; clip: any }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const data = useWaveform(path);

  useEffect(() => {
    if (canvasRef.current) drawBars(canvasRef.current, data?.peaks.length ? getClipPeaks(data, clip) : [], color);
  }, [data, color, clip]);

  return <canvas ref={canvasRef} className="w-full h-full opacity-100 pointer-events-none " />;
});

/** Monitor do asset quando ele é áudio: arquivo inteiro, trecho IN/OUT e agulha. */
export const SourceWaveform = ({ path, currentTime, inPoint, outPoint }: {
  path: string;
  currentTime: number;
  inPoint: number;
  outPoint: number;
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const data = useWaveform(path);
  const duration = data ? data.peaks.length / data.peaks_per_second : 0;

  useEffect(() => {
    if (!canvasRef.current || !data?.peaks.length) return;
    drawBars(canvasRef.current, getBarPeaks(data.peaks, BARS, bar => (bar / BARS) * data.peaks.length), '#06b6d4');
  }, [data]);

  const percent = (time: number) => Math.max(0, Math.min(100, (time / duration) * 100));

  return (
    <div className="absolute inset-0 bg-black">
      {duration > 0 ? (
        <>
          <canvas ref={canvasRef} width={1200} height={600} className="absolute inset-0 w-full h-full py-6" />
          {outPoint > inPoint && (
            <div
              className="absolute inset-y-0 bg-indigo-500/30 border-x border-indigo-500/50"
              style={{ left: `${percent(inPoint)}%`, width: `${percent(outPoint) - percent(inPoint)}%` }}
            />
          )}
          <div className="absolute inset-y-0 w-0.5 bg-white" style={{ left: `${percent(currentTime)}%` }} />
        </>
      ) : (
        // Carregando (pulsando) ou arquivo sem som que dê para desenhar
        <div className="absolute inset-0 flex items-center justify-center">
          <Music size={32} className={`text-zinc-700 ${data ? '' : 'animate-pulse'}`} />
        </div>
      )}
    </div>
  );
};

export default Waveform;
