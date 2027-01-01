// Correção de cor do clip (`clip.colorGrade`): HSV em todos os planos, rodas de cor no Pro.
// O desenho é feito em Render.tsx, com estes mesmos valores na preview e na exportação.

/** Ponto na roda: x e y de -1 a 1 a partir do centro (y para baixo) e luz de -100 a 100. */
export interface Wheel { x: number; y: number; light: number }
export const WHEELS = ['shadows', 'midtones', 'highlights'] as const;
export type WheelId = (typeof WHEELS)[number];

export interface ColorGrade {
  /** Graus, de -180 a 180. */
  hue?: number;
  /** De -100 (preto e branco) a 100 (o dobro). */
  saturation?: number;
  /** De -100 (preto) a 100 (o dobro). */
  value?: number;
  wheels?: Partial<Record<WheelId, Wheel>>;
}

export const CENTER: Wheel = { x: 0, y: 0, light: 0 };

export const usesHsv = (g?: ColorGrade | null) => !!(g && (g.hue || g.saturation || g.value));
export const usesWheels = (g?: ColorGrade | null) =>
  WHEELS.some((id) => { const w = g?.wheels?.[id]; return !!w && !!(w.x || w.y || w.light); });

/** Cor pura de um ângulo da roda: vermelho no topo, no sentido do relógio (como o conic-gradient). */
const hueRgb = (turn: number) =>
  [0, 2 / 3, 1 / 3].map((shift) => Math.min(1, Math.max(0, Math.abs((((turn + shift) % 1) + 1) % 1 * 6 - 3) - 1)));

/** Quanto a roda puxa cada canal: a cor sem mudar a luz, mais a luz. */
const pull = (wheel: Wheel | undefined, colorForce: number, lightForce: number) => {
  const { x, y, light } = wheel ?? CENTER;
  const rgb = hueRgb(Math.atan2(x, -y) / (2 * Math.PI));
  const mean = (rgb[0] + rgb[1] + rgb[2]) / 3;
  const reach = Math.min(1, Math.hypot(x, y));
  return rgb.map((c) => (c - mean) * reach * colorForce + (light / 100) * lightForce);
};

/** Números que a placa de vídeo usa; null quando nada muda. */
export const gradeValues = (g: ColorGrade | null | undefined, wheelsAllowed: boolean) => {
  const wheels = wheelsAllowed && usesWheels(g) ? g!.wheels! : null;
  if (!wheels && !usesHsv(g)) return null;
  return {
    hsv: [(g!.hue ?? 0) / 360, 1 + (g!.saturation ?? 0) / 100, 1 + (g!.value ?? 0) / 100],
    lift: pull(wheels?.shadows, 0.35, 0.3),                                  // soma mais no escuro
    power: pull(wheels?.midtones, 1, 1).map((v) => 2 ** -v),                 // curva do meio
    gain: pull(wheels?.highlights, 0.7, 0.8).map((v) => 2 ** v),             // multiplica: pesa no claro
  };
};
