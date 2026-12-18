
import { memo, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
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

/** Picos só do trecho do arquivo que o clip toca (corte, velocidade e reverse). */
function getClipPeaks({ peaks, peaks_per_second }: WaveformData, clip: any): number[] {
  const indexAt = (bar: number) =>
    (getAssetTimeAtTimelineTime((bar / BARS) * clip.duration, clip) + (clip.beginmoment || 0)) * peaks_per_second;

  return Array.from({ length: BARS }, (_, bar) => {
    const a = indexAt(bar);
    const b = indexAt(bar + 1);
    const from = Math.max(0, Math.floor(Math.min(a, b)));
    const to = Math.max(from + 1, Math.ceil(Math.max(a, b)));
    let max = 0;
    for (let i = from; i < to && i < peaks.length; i++) max = Math.max(max, peaks[i]);
    return max;
  });
}

const Waveform = memo(({ path, color, clip }: { path: string; color: string; clip: any }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [data, setData] = useState<WaveformData | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    loadWaveform(path)
      .then(d => { if (!cancelled) setData(d); })
      .catch(console.error);
    return () => { cancelled = true; };
  }, [path]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!data || data.peaks.length === 0) return;
    ctx.fillStyle = color;

    const bars = getClipPeaks(data, clip);
    const barWidth = canvas.width / bars.length;
    bars.forEach((peak, i) => {
      const height = peak * canvas.height;
      const y = (canvas.height - height) / 2;
      ctx.fillRect(i * barWidth, y, barWidth - 1, height);
    });
  }, [data, color, clip]);

  return <canvas ref={canvasRef} className="w-full h-full opacity-100 pointer-events-none " />;
});

export default Waveform;
