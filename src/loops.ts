// Loop de clips: as repetições ("clones") sempre vêm do clip original. Nunca são editadas:
// a cada mudança nos clips elas são refeitas aqui, então qualquer edição no original
// aparece em todas, e mexer numa repetição não tem efeito.

export interface ClipLoop {
  /** Até onde repetir, em segundos da timeline; null = até o fim do projeto. */
  until: number | null;
  /**
   * Trechos sem repetição: as apagadas e as que viraram clips de verdade. Contados em
   * repetições (1.5 = metade da segunda), para acompanharem o original se ele mudar.
   */
  skip?: [number, number][];
}

interface LoopClip {
  id: string; trackId: number; start: number; duration: number;
  keyframes?: any; loop?: ClipLoop | null; loopOf?: string;
}

/** Repetições por clip, no máximo: um clip de 0,1 s num projeto longo travaria a timeline. */
export const MAX_CLONES = 1000;
/** Sobra menor que isto não vira clip, em segundos. */
const MIN_PIECE_S = 0.04;

const endOf = (clip: LoopClip) => clip.start + clip.duration;

/** Partes de [from, to] que nenhum dos obstáculos cobre. */
function freeParts(from: number, to: number, busy: [number, number][]): [number, number][] {
  const parts: [number, number][] = [];
  let at = from;
  for (const [start, end] of busy) { // em ordem de início
    if (end <= at) continue;
    if (start >= to) break;
    if (start > at) parts.push([at, start]);
    at = Math.max(at, end);
  }
  if (at < to) parts.push([at, to]);
  return parts.filter(([a, b]) => b - a >= MIN_PIECE_S);
}

/** Fim do projeto sem contar as repetições que o acompanham. */
export const projectEnd = (clips: LoopClip[]) =>
  clips.reduce((end, c) => (c.loopOf ? end : Math.max(end, endOf(c), c.loop?.until ?? 0)), 0);

/** Até onde vai o loop de `source`. Outro loop que começa depois, na mesma faixa, assume dali. */
function loopEnd(source: LoopClip, real: LoopClip[], end: number): number {
  const next = real
    .filter((c) => c.loop && c.id !== source.id && c.trackId === source.trackId && c.start >= endOf(source) - 0.001)
    .reduce((first, c) => Math.min(first, c.start), Infinity);
  return Math.min(source.loop!.until ?? end, next);
}

/**
 * Refaz as repetições. Elas ocupam a faixa do original, dão lugar aos clips de verdade
 * e a última é cortada no tempo pedido. `split` corta um clip em um instante da timeline.
 */
export function syncLoops<T extends LoopClip>(clips: T[], split: (clip: T, at: number) => [T, T]): T[] {
  if (!clips.some((c) => c.loop || c.loopOf)) return clips;
  const real = clips.filter((c) => !c.loopOf);
  const end = projectEnd(real);
  const clones: T[] = [];

  for (const source of real) {
    if (!source.loop || !(source.duration > MIN_PIECE_S)) continue;
    const limit = loopEnd(source, real, end);
    const busy = [
      ...real.filter((c) => c.trackId === source.trackId && c.id !== source.id).map((c): [number, number] => [c.start, endOf(c)]),
      ...(source.loop.skip ?? []).map(([a, b]): [number, number] => [endOf(source) + a * source.duration, endOf(source) + b * source.duration]),
    ].sort((a, b) => a[0] - b[0]);

    for (let n = 0; n < MAX_CLONES; n++) {
      const from = endOf(source) + n * source.duration;
      const to = Math.min(from + source.duration, limit);
      if (to - from < MIN_PIECE_S) break;
      freeParts(from, to, busy).forEach(([a, b], part) => {
        const id = `${source.id}::${n}${part ? `.${part}` : ''}`;
        let piece: T = { ...source, id, start: from, loop: undefined, loopOf: source.id, activeKeyframeView: null };
        if (b < from + source.duration - 0.0001) piece = split(piece, b)[0];
        if (a > from + 0.0001) piece = split(piece, a)[1];
        clones.push({ ...piece, id, loop: undefined, loopOf: source.id, ...(a > from && { keyframes: stableIds(piece.keyframes, id) }) });
      });
    }
  }
  return [...real, ...clones];
}

/** O corte cria keyframes com id sorteado; sem isto cada atualização pareceria uma edição. */
function stableIds(keyframes: any, id: string) {
  if (!keyframes) return keyframes;
  return Object.fromEntries(Object.entries(keyframes).map(([key, list]) =>
    [key, Array.isArray(list) ? list.map((kf, i) => ({ ...kf, id: `${id}-${key}-${i}` })) : list]));
}

/** Quantas repetições este loop teria. Serve para recusar antes de criar demais. */
export function countClones(source: LoopClip, clips: LoopClip[], until: number | null): number {
  const limit = until ?? projectEnd(clips.map((c) => (c.id === source.id ? { ...c, loop: null } : c)));
  return Math.max(0, Math.ceil((limit - endOf(source)) / source.duration - 0.0001));
}

/** Tira do loop o lugar de uma repetição. Com `newId` ("romper parentesco"), ela vira um clip de verdade. */
export function takeClone<T extends LoopClip>(clips: T[], cloneId: string, newId?: string): T[] {
  const clone = clips.find((c) => c.id === cloneId && c.loopOf);
  const source = clone && clips.find((c) => c.id === clone.loopOf && c.loop);
  if (!source) return clips;
  const place = (time: number) => (time - endOf(source)) / source.duration;
  const hole: [number, number] = [place(clone.start), place(endOf(clone))];
  return clips.map((c) => {
    if (c.id === cloneId && newId) return { ...c, id: newId, loopOf: undefined };
    if (c === source) return { ...c, loop: { ...source.loop!, skip: [...(source.loop!.skip ?? []), hole] } };
    return c;
  });
}
