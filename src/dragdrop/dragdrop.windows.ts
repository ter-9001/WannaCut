/**
 * Drag and drop — Windows.
 *
 * O WebView2 não entrega dragstart / dragover / drop para arrastos dentro da
 * própria janela quando o Tauri está com dragDropEnabled ligado (ele precisa
 * ficar ligado para soltar arquivos do Explorer, via onDragDropEvent).
 *
 * Mesma ideia do antigo useDragDrop.ts (mousedown + mousemove + mouseup,
 * elementFromPoint e um "fantasma" seguindo o cursor), com uma diferença:
 * em vez de pedir handlers novos, este módulo dispara ele mesmo os eventos
 * dragstart / dragenter / dragover / dragleave / drop / dragend com um
 * DataTransfer próprio. Assim os handlers HTML5 que já existem no App.tsx e
 * no ItensAside.tsx (setData, getData, types, preventDefault, clientX,
 * currentTarget...) funcionam sem nenhuma mudança, igual no Linux.
 *
 * Só entra no build de Windows (alias "#dragdrop" no vite.config.ts).
 */

const DRAG_THRESHOLD = 4; // pixels andados antes do arrasto começar
const GHOST_MAX_W = 260;
const GHOST_MAX_H = 120;

interface Session {
  source: HTMLElement;
  downX: number;
  downY: number;
  offsetX: number;
  offsetY: number;
  started: boolean;
  dt: DataTransfer | null;
  ghost: HTMLElement | null;
  over: Element | null;
  accepted: boolean;
  x: number;
  y: number;
  mods: Modifiers;
  raf: number;
}

interface Modifiers {
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

let installed = false;
let session: Session | null = null;
let cursorStyle: HTMLStyleElement | null = null;

export function installDragDrop(): void {
  if (installed) return;
  installed = true;
  document.addEventListener('mousedown', onMouseDown, true);
}

function modsOf(e: MouseEvent | KeyboardEvent): Modifiers {
  return { ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey };
}

/** O elemento arrastável mais próximo, respeitando draggable="false" no meio do caminho. */
function draggableFrom(target: Element | null): HTMLElement | null {
  const el = target?.closest?.('[draggable]') as HTMLElement | null;
  return el && el.getAttribute('draggable') === 'true' ? el : null;
}

function onMouseDown(e: MouseEvent) {
  if (e.button !== 0 || session) return;
  const target = e.target as Element | null;
  if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  const source = draggableFrom(target);
  if (!source) return;

  // Impede o arrasto nativo do WebView2: ele tomaria o mouse e nunca
  // entregaria o drop. Os onMouseDown do React continuam rodando.
  e.preventDefault();

  const rect = source.getBoundingClientRect();
  session = {
    source,
    downX: e.clientX,
    downY: e.clientY,
    offsetX: Math.min(e.clientX - rect.left, GHOST_MAX_W / 2),
    offsetY: Math.min(e.clientY - rect.top, GHOST_MAX_H / 2),
    started: false,
    dt: null,
    ghost: null,
    over: null,
    accepted: false,
    x: e.clientX,
    y: e.clientY,
    mods: modsOf(e),
    raf: 0,
  };
  window.addEventListener('mousemove', onMouseMove, true);
  window.addEventListener('mouseup', onMouseUp, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('blur', cancel);
}

function fire(type: string, el: Element, s: Session, x: number, y: number): DragEvent {
  const ev = new DragEvent(type, {
    bubbles: true,
    cancelable: type !== 'dragleave' && type !== 'dragend',
    composed: true,
    clientX: x,
    clientY: y,
    screenX: x + window.screenX,
    screenY: y + window.screenY,
    button: 0,
    buttons: type === 'drop' || type === 'dragend' ? 0 : 1,
    dataTransfer: s.dt,
    ...s.mods,
  });
  el.dispatchEvent(ev);
  return ev;
}

function start(s: Session): boolean {
  s.dt = new DataTransfer();
  const ev = fire('dragstart', s.source, s, s.downX, s.downY);
  if (ev.defaultPrevented) return false; // como no nativo: dragstart cancelado não arrasta
  s.started = true;
  s.ghost = makeGhost(s.source);
  document.body.appendChild(s.ghost);
  setCursor('no-drop');
  return true;
}

function makeGhost(source: HTMLElement): HTMLElement {
  const rect = source.getBoundingClientRect();
  const ghost = source.cloneNode(true) as HTMLElement;
  ghost.removeAttribute('id');
  ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  ghost.setAttribute('draggable', 'false');
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, {
    position: 'fixed',
    left: '0px',
    top: '0px',
    margin: '0',
    width: `${Math.min(rect.width, GHOST_MAX_W)}px`,
    height: `${Math.min(rect.height, GHOST_MAX_H)}px`,
    overflow: 'hidden',
    opacity: '0.7',
    pointerEvents: 'none',
    zIndex: '2147483647',
    transition: 'none',
    willChange: 'transform',
  } as Partial<CSSStyleDeclaration>);
  return ghost;
}

function moveGhost(s: Session) {
  if (s.ghost) {
    s.ghost.style.transform = `translate3d(${s.x - s.offsetX}px, ${s.y - s.offsetY}px, 0)`;
  }
}

/** dragenter/dragleave quando o alvo muda, e dragover no alvo atual. */
function dragOver(s: Session) {
  const el = document.elementFromPoint(s.x, s.y);
  if (el !== s.over) {
    if (s.over) fire('dragleave', s.over, s, s.x, s.y);
    if (el) fire('dragenter', el, s, s.x, s.y);
    s.over = el;
  }
  // Um alvo só aceita o drop se o handler dele chamou preventDefault no dragover.
  s.accepted = el ? fire('dragover', el, s, s.x, s.y).defaultPrevented : false;
  setCursor(s.accepted ? 'copy' : 'no-drop');
}

function onMouseMove(e: MouseEvent) {
  const s = session;
  if (!s) return;
  if (e.buttons === 0) { cancel(); return; } // o botão foi solto fora da janela
  s.x = e.clientX;
  s.y = e.clientY;
  s.mods = modsOf(e);

  if (!s.started) {
    if (Math.hypot(s.x - s.downX, s.y - s.downY) < DRAG_THRESHOLD) return;
    if (!start(s)) { cleanup(); return; }
  }
  e.preventDefault();
  moveGhost(s);
  // dragover no máximo uma vez por frame: os handlers da timeline fazem contas.
  if (!s.raf) {
    s.raf = requestAnimationFrame(() => {
      s.raf = 0;
      if (session === s) dragOver(s);
    });
  }
}

function onMouseUp(e: MouseEvent) {
  const s = session;
  if (!s) return;
  if (!s.started) { cleanup(); return; } // foi só um clique
  e.preventDefault();
  s.x = e.clientX;
  s.y = e.clientY;
  s.mods = modsOf(e);
  if (s.raf) { cancelAnimationFrame(s.raf); s.raf = 0; }
  dragOver(s); // confirma o alvo na posição final
  if (s.accepted && s.over) fire('drop', s.over, s, s.x, s.y);
  else if (s.over) fire('dragleave', s.over, s, s.x, s.y);
  fire('dragend', s.source, s, s.x, s.y);
  suppressNextClick();
  cleanup();
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape' && session?.started) {
    e.preventDefault();
    e.stopPropagation();
    cancel();
  }
}

/** Termina sem drop (Esc, janela perdeu o foco, botão solto fora da janela). */
function cancel() {
  const s = session;
  if (!s) return;
  if (s.started) {
    if (s.over) fire('dragleave', s.over, s, s.x, s.y);
    fire('dragend', s.source, s, s.x, s.y);
  }
  cleanup();
}

/**
 * No arrasto nativo não existe "click" depois do drop. Com mouse events o
 * navegador dispararia um, e o onClick do clip (selecionar, criar keyframe)
 * rodaria sozinho. Engole só esse click.
 */
function suppressNextClick() {
  const stop = () => {
    window.removeEventListener('click', swallow, true);
    window.removeEventListener('mousedown', stop, true);
  };
  const swallow = (ev: MouseEvent) => {
    ev.stopPropagation();
    ev.preventDefault();
    stop();
  };
  window.addEventListener('click', swallow, true);
  // O click (se vier) chega logo após o mouseup. Depois disso, ou num novo
  // clique, para de engolir.
  window.addEventListener('mousedown', stop, true);
  setTimeout(stop, 0);
}

function setCursor(cursor: string | null) {
  if (!cursor) {
    cursorStyle?.remove();
    cursorStyle = null;
    return;
  }
  if (!cursorStyle) {
    cursorStyle = document.createElement('style');
    document.head.appendChild(cursorStyle);
  }
  cursorStyle.textContent = `* { cursor: ${cursor} !important; }`;
}

function cleanup() {
  const s = session;
  session = null;
  window.removeEventListener('mousemove', onMouseMove, true);
  window.removeEventListener('mouseup', onMouseUp, true);
  window.removeEventListener('keydown', onKeyDown, true);
  window.removeEventListener('blur', cancel);
  if (s?.raf) cancelAnimationFrame(s.raf);
  s?.ghost?.remove();
  setCursor(null);
}
