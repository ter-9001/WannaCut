// Só no Windows (no Linux o WebKit já avisa o app): botão do meio ou Ctrl em um link abre
// uma aba sem sair da página atual. Roda junto com o browser_inject.js.
(() => {
  const SEND = __SEND__;
  const open = (e) => {
    if (!e.isTrusted || e.defaultPrevented) return;
    if (e.type === 'click' ? e.button !== 0 || !e.ctrlKey || e.altKey : e.button !== 1) return;
    const link = e.composedPath().find((el) => el instanceof HTMLAnchorElement && el.href);
    if (!link || !/^https?:/.test(link.href)) return;
    e.preventDefault();
    SEND(JSON.stringify({ open: link.href }));
  };
  window.addEventListener('click', open);
  window.addEventListener('auxclick', open);
})();
