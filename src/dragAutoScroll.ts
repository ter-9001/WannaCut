import { useEffect, useRef, type RefObject } from 'react';

// Arrastar um clip até a borda da timeline rola a timeline, para soltar além do que está na tela.

const EDGE = 70;        // px de cada borda que fazem rolar
const DELAY = 200;      // ms na borda antes de começar: só passar por ela não rola
const MIN_SPEED = 200;  // px por segundo na entrada da zona...
const MAX_SPEED = 1600; // ...e encostado na borda, ou além dela

/** Velocidade (px/s) para o mouse em `x`; negativa rola para a esquerda, 0 fora das bordas. */
export function edgeSpeed(x: number, left: number, right: number): number {
  const speed = (inside: number) => MIN_SPEED + (MAX_SPEED - MIN_SPEED) * Math.min(1, inside / EDGE);
  if (x > right - EDGE) return speed(x - (right - EDGE));
  if (x < left + EDGE) return -speed(left + EDGE - x);
  return 0;
}

/** `headerWidth`: largura da coluna com os nomes das faixas, antes do segundo 0. */
export function useDragAutoScroll(timelineRef: RefObject<HTMLElement | null>, headerWidth: number) {
  const headerRef = useRef(headerWidth);
  headerRef.current = headerWidth;

  useEffect(() => {
    let raf = 0;
    let mouse: { x: number; y: number } | null = null;

    // O mouse parado na borda não gera dragover em todo sistema, então quem rola é um laço próprio.
    const start = () => {
      stop();
      let last = performance.now();
      let since = 0;       // quando entrou na borda
      let direction = 0;
      let rest = 0;        // fração de pixel que o scrollLeft não guarda
      const step = (now: number) => {
        raf = requestAnimationFrame(step);
        const elapsed = Math.min(now - last, 50) / 1000;
        last = now;
        const timeline = timelineRef.current;
        if (!timeline || !mouse) return;
        const box = timeline.getBoundingClientRect();
        const over = mouse.y >= box.top && mouse.y <= box.bottom;
        const speed = over ? edgeSpeed(mouse.x, box.left + headerRef.current, box.right) : 0;
        if (Math.sign(speed) !== direction) { direction = Math.sign(speed); since = now; rest = 0; }
        if (!speed || now - since < DELAY) return;
        rest += speed * elapsed;
        const whole = Math.trunc(rest);
        rest -= whole;
        timeline.scrollLeft += whole;
      };
      raf = requestAnimationFrame(step);
    };
    const stop = () => { cancelAnimationFrame(raf); raf = 0; mouse = null; };
    const move = (e: DragEvent) => { if (raf) mouse = { x: e.clientX, y: e.clientY }; };
    // Segurança, se o sistema não avisar que o arraste acabou
    const released = (e: MouseEvent) => { if (raf && e.buttons === 0) stop(); };

    // Captura: os clips param a propagação do dragover
    window.addEventListener('dragstart', start, true);
    window.addEventListener('dragover', move, true);
    window.addEventListener('drop', stop, true);
    window.addEventListener('dragend', stop, true);
    window.addEventListener('mousemove', released, true);
    return () => {
      stop();
      window.removeEventListener('dragstart', start, true);
      window.removeEventListener('dragover', move, true);
      window.removeEventListener('drop', stop, true);
      window.removeEventListener('dragend', stop, true);
      window.removeEventListener('mousemove', released, true);
    };
  }, [timelineRef]);
}
