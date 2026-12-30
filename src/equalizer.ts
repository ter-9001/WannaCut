// Equalizador gráfico do clip (`clip.eq`: ganho em dB de cada faixa, na ordem de EQ_BANDS).
// A preview (Render.tsx) e a exportação (audio_mix.rs) usam estes mesmos valores.

/** Centro de cada faixa, em Hz: uma por oitava. */
export const EQ_BANDS = [31.25, 62.5, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
/** Largura de uma oitava. O mesmo EQ_Q do audio_mix.rs. */
export const EQ_Q = Math.SQRT2;
/** Máximo que cada faixa sobe ou desce, em dB. */
export const EQ_RANGE = 12;
