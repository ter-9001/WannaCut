// Efeitos que são um vídeo por cima do clip. O arquivo é baixado no primeiro uso.

/** Cor do fundo do vídeo (RGB, 0 a 255) e quanto ampliar o que foge dela. */
export interface Tape { mid: [number, number, number]; gain: number }

// Os VHS são quase só um cinza escuro com falhas fracas. O que é mais claro que o fundo
// clareia o clip e o que é mais escuro escurece: só clareando, sumiam em imagem clara.
export const EFFECT_VIDEOS: { id: string; file: string; tape?: Tape }[] = [
  { id: 'film_grain_dust', file: 'grain_and_dust.mp4' },
  { id: 'vhs_1', file: 'VHS_1.mp4', tape: { mid: [27, 31, 29], gain: 9 } },
  { id: 'vhs_2', file: 'VHS_2.mp4', tape: { mid: [33, 33, 30], gain: 12 } },
  { id: 'vhs_3', file: 'VHS_3.mp4', tape: { mid: [17, 16, 19], gain: 14 } },
  { id: 'vhs_4', file: 'VHS_4.mp4', tape: { mid: [27, 27, 26], gain: 8 } },
  { id: 'vhs_all', file: 'VHS_5.mp4', tape: { mid: [42, 32, 31], gain: 12 } },
];

/** Ao ser colocado, o efeito já aparece, com a força toda. */
export const EFFECT_VIDEO_INTENSITY = 100;
