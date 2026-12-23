/**
 * Drag and drop — Linux e macOS.
 *
 * O WebKit já entrega dragstart / dragover / drop normalmente, então os
 * handlers HTML5 do App.tsx e do ItensAside.tsx funcionam sem ajuda.
 * Nada a instalar aqui.
 *
 * A versão para Windows fica em dragdrop.windows.ts. O vite.config.ts escolhe
 * qual dos dois arquivos entra no build (alias "#dragdrop").
 */
export function installDragDrop(): void {}
