import React, { useRef } from 'react';
import { CENTER, type Wheel } from '@/colorGrade';

const STEP: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** Roda de cor: arrastar o ponto escolhe a cor e a força, dois cliques voltam ao centro. */
export const ColorWheel = ({ label, lightLabel, value = CENTER, onChange, color, disabled }: {
  label: string; lightLabel: string; value?: Wheel; onChange: (wheel: Wheel) => void; color: string; disabled?: boolean;
}) => {
  const press = useRef({ x: 0, y: 0 });
  const move = (x: number, y: number) => {
    const reach = Math.max(1, Math.hypot(x, y));
    onChange({ ...value, x: x / reach, y: y / reach });
  };
  const fromPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    move(((e.clientX - r.left) / r.width) * 2 - 1, ((e.clientY - r.top) / r.height) * 2 - 1);
  };
  const changed = !!(value.x || value.y || value.light);

  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-2">
      <span title={label} className={`max-w-full truncate text-[9px] font-bold uppercase tracking-tight ${changed ? 'text-white' : 'text-zinc-400'}`}>{label}</span>
      <div
        data-color-wheel role="group" aria-label={label} tabIndex={disabled ? -1 : 0}
        className="relative h-[92px] w-[92px] shrink-0 cursor-crosshair touch-none rounded-full border border-white/25 outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        style={{ background: 'radial-gradient(circle, #77777c 0%, transparent 72%), conic-gradient(#f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)' }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          press.current = { x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
          fromPointer(e);
        }}
        onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) fromPointer(e); }}
        // Clicar e logo em seguida arrastar também conta como dois cliques: aí não zera.
        onDoubleClick={(e) => { if (Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) < 4) onChange({ ...value, x: 0, y: 0 }); }}
        onKeyDown={(e) => {
          const step = STEP[e.key];
          if (!step || e.ctrlKey || e.altKey || e.metaKey) return;
          e.preventDefault();
          e.stopPropagation(); // as setas também são atalhos da timeline
          move(value.x + step[0] * 0.05, value.y + step[1] * 0.05);
        }}
      >
        <span className="pointer-events-none absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/50" />
        <span className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-black/40 shadow"
          style={{ left: `${(value.x + 1) * 50}%`, top: `${(value.y + 1) * 50}%` }} />
      </div>
      <input
        type="range" min={-100} max={100} step={1} value={value.light} disabled={disabled}
        aria-label={`${label}: ${lightLabel}`} title={`${lightLabel}: ${value.light}`}
        onChange={(e) => onChange({ ...value, light: Number(e.target.value) })}
        onDoubleClick={() => onChange({ ...value, light: 0 })}
        className="block w-[92px] cursor-pointer" style={{ accentColor: color }}
      />
    </div>
  );
};
