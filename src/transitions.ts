// As transições acompanham os clips: a posição delas sempre vem do corte atual.

/** Maior vão entre dois clips que ainda conta como encostados, em segundos. */
export const MAX_JUNCTION_GAP = 0.4;

const MIN_SIDE_S = 0.05;

interface JunctionClip { id: string; trackId: number; start: number; duration: number }
interface Junction {
  trackId: number; junctionTime: number; durationLeft: number; durationRight: number;
  clipLeftId: string; clipRightId: string;
}

const fit = (side: number, clip: JunctionClip) => Math.max(MIN_SIDE_S, Math.min(side, clip.duration * 0.5));

/**
 * Leva cada transição para o corte entre os dois clips dela e encurta o lado que não
 * couber (até metade do clip). Sai da lista a que ficou sem um clip, ou com os dois
 * separados ou em faixas diferentes. Devolve a mesma lista se nada mudou.
 */
export function followClips<T extends Junction>(transitions: T[], clips: JunctionClip[]): T[] {
  if (!transitions.length) return transitions;
  const byId = new Map(clips.map((clip) => [clip.id, clip]));
  const next = transitions.flatMap((tr) => {
    const left = byId.get(tr.clipLeftId);
    const right = byId.get(tr.clipRightId);
    if (!left || !right || Number(left.trackId) !== Number(right.trackId)) return [];
    const junctionTime = left.start + left.duration;
    // 0,001: folga para o arredondamento das contas
    if (right.start <= left.start || right.start - junctionTime > MAX_JUNCTION_GAP + 0.001) return [];

    const trackId = Number(left.trackId);
    const durationLeft = fit(tr.durationLeft, left);
    const durationRight = fit(tr.durationRight, right);
    const same = trackId === tr.trackId && junctionTime === tr.junctionTime
      && durationLeft === tr.durationLeft && durationRight === tr.durationRight;
    return [same ? tr : { ...tr, trackId, junctionTime, durationLeft, durationRight }];
  });
  return next.length === transitions.length && next.every((tr, i) => tr === transitions[i]) ? transitions : next;
}

/** Ao dividir um clip, a transição do fim dele passa para o segundo pedaço. */
export const splitTransitions = <T extends Junction>(transitions: T[], clipId: string, secondId: string): T[] =>
  transitions.map((tr) => (tr.clipLeftId === clipId ? { ...tr, clipLeftId: secondId } : tr));
