
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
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

const RETRY_MS = 3000;
const MAX_RETRIES = 5;

/**
 * Dados da waveform de um arquivo; `null` enquanto carrega, sem picos se falhar.
 * `expectedSeconds`: para arquivos que ainda podem estar sendo gerados (áudio extraído
 * de um vídeo recém-importado). Se vier menos que isso, lê de novo algumas vezes.
 */
function useWaveform(path: string, expectedSeconds = 0): WaveformData | null {
  const [data, setData] = useState<WaveformData | null>(null);
  const expected = useRef(expectedSeconds);
  expected.current = expectedSeconds;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setData(null);

    const load = (retries: number) => {
      const request = loadWaveform(path);
      request
        .catch((err): WaveformData => {
          console.error(err);
          return { peaks: [], peaks_per_second: 1 };
        })
        .then(d => {
          if (cancelled) return;
          setData(d);
          if (retries > 0 && d.peaks.length / d.peaks_per_second < expected.current - 1) {
            timer = setTimeout(() => {
              // Só o primeiro clip descarta: os outros aproveitam a leitura nova
              if (waveformCache.get(path) === request) waveformCache.delete(path);
              load(retries - 1);
            }, RETRY_MS);
          }
        });
    };
    load(MAX_RETRIES);

    return () => { cancelled = true; clearTimeout(timer); };
  }, [path]);
  return data;
}

/** Se o arquivo tem faixa de som; false enquanto não se sabe. */
export const useHasSound = (path: string, expectedSeconds = 0): boolean => !!useWaveform(path, expectedSeconds)?.peaks.length;

const BAR_PX = 3; // 2px de barra + 1px de espaço, em qualquer zoom
const TILE_PX = 4096; // canvas muito largos falham: clips longos usam vários lado a lado
const CLIP_HEIGHT = 52;

/** Maior pico de cada arquivo, para gravações baixas também aparecerem. */
const loudestPeak = new WeakMap<WaveformData, number>();
function getLoudestPeak(data: WaveformData): number {
  let loudest = loudestPeak.get(data);
  if (loudest === undefined) {
    loudest = data.peaks.reduce((max, peak) => Math.max(max, peak), 0);
    loudestPeak.set(data, loudest);
  }
  return loudest;
}

/**
 * Barras do trecho que o clip toca (corte, velocidade e reverse), com a posição em px.
 * Cada barra vale sempre o mesmo tempo e fica presa a um ponto do arquivo: cortar o
 * clip só esconde barras, as que sobram não mudam de forma nem de lugar.
 */
function getClipBars(data: WaveformData, clip: any, pixelsPerSecond: number): { x: number; peak: number }[] {
  const { peaks, peaks_per_second } = data;
  const begin = clip.beginmoment || 0;
  const hasSpeed = clip.keyframes?.speed?.length > 0;
  const offset = -((begin * pixelsPerSecond) % BAR_PX);
  const count = Math.ceil((clip.duration * pixelsPerSecond - offset) / BAR_PX);
  const loudest = getLoudestPeak(data) || 1;

  const values = getBarPeaks(peaks, count, bar => {
    const time = (offset + bar * BAR_PX) / pixelsPerSecond;
    // 1e-6: evita que o arredondamento jogue a borda da barra para o pico vizinho
    return (getAssetTimeAtTimelineTime(hasSpeed ? Math.max(0, time) : time, clip) + begin) * peaks_per_second + 1e-6;
  });
  return values.map((peak, i) => ({ x: offset + i * BAR_PX, peak: peak / loudest }));
}

const Waveform = memo(({ path, color, clip, pixelsPerSecond, mayBeGenerating = false }: {
  path: string;
  color: string;
  clip: any;
  pixelsPerSecond: number;
  mayBeGenerating?: boolean;
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const data = useWaveform(path, mayBeGenerating ? (clip.beginmoment || 0) + clip.duration : 0);
  const width = Math.max(1, Math.ceil(clip.duration * pixelsPerSecond));
  const tiles = Array.from({ length: Math.ceil(width / TILE_PX) }, (_, i) => ({
    left: i * TILE_PX,
    width: Math.min(TILE_PX, width - i * TILE_PX),
  }));

  // Só o que muda o desenho: arrastar o clip na timeline não redesenha.
  useLayoutEffect(() => {
    const bars = data?.peaks.length ? getClipBars(data, clip, pixelsPerSecond) : [];
    containerRef.current?.querySelectorAll('canvas').forEach((canvas, tile) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = color;
      const left = tile * TILE_PX;
      const first = Math.max(0, Math.floor(left / BAR_PX) - 1);
      for (let i = first; i < bars.length && bars[i].x < left + canvas.width; i++) {
        const height = Math.max(1, bars[i].peak * (canvas.height - 4)); // silêncio vira uma linha fina
        ctx.fillRect(bars[i].x - left, (canvas.height - height) / 2, BAR_PX - 1, height);
      }
    });
  }, [data, color, width, pixelsPerSecond, clip.beginmoment, clip.duration, clip.reverse, clip.keyframes?.speed]);

  return (
    <div ref={containerRef} className="relative w-full h-full pointer-events-none">
      {tiles.map(tile => (
        <canvas
          key={tile.left}
          width={tile.width}
          height={CLIP_HEIGHT}
          className="absolute top-0 h-full max-w-none"
          style={{ left: tile.left, width: tile.width }}
        />
      ))}
    </div>
  );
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
