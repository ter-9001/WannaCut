// Roda dentro das páginas do navegador embutido, em um "mundo" isolado: o site não
// enxerga este código nem consegue mandar mensagens para o app no lugar dele.
// Um clique em uma imagem (ou miniatura do YouTube) abre o menu para colocá-la no projeto.
(() => {
  const LABELS = __LABELS__;
  const MIN_SIZE = 64; // menor que isso é ícone ou botão da página
  let menu = null;
  let passing = false; // o clique repassado à página pela opção "abrir"

  const parse = (url) => { try { return new URL(url, location.href); } catch { return null; } };

  /** Endereço limpo do vídeo, se o link for de um vídeo do YouTube. */
  const youtubeUrl = (href) => {
    let url = href && parse(href);
    if (!url) return null;
    // Resultados do Google às vezes passam por /url?q=
    if (/(^|\.)google\./.test(url.hostname) && url.pathname === '/url') url = parse(url.searchParams.get('q') || url.searchParams.get('url') || '');
    if (!url) return null;
    const host = url.hostname.replace(/^(www|m|music)\./, '');
    let id = null;
    if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      id = url.pathname === '/watch' ? url.searchParams.get('v') : (url.pathname.match(/^\/(?:shorts|live|embed)\/([^/?]+)/) || [])[1];
    }
    return id && /^[\w-]{6,20}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
  };

  const web = (url) => (url && /^https?:/.test(url) ? url : null);
  const isThumb = (url) => /^data:/.test(url) || /^https?:\/\/encrypted-tbn\d*\.gstatic\.com\//.test(url);
  /** Um link de resultado do Google Imagens: traz a imagem original e a página dela. */
  const googleResult = (href) => {
    const url = href && parse(href);
    const image = url && web(url.searchParams.get('imgurl') || url.searchParams.get('mediaurl'));
    return image ? { url: image, source: web(url.searchParams.get('imgrefurl')) } : null;
  };

  /** O Google mostra só miniaturas (encrypted-tbn...): acha a imagem de onde ela veio. */
  const behindThumb = (img) => {
    const src = img.currentSrc || img.src;
    const box = img.getBoundingClientRect();
    const ids = new Set();
    // Imagem ampliada: a original fica sobreposta à miniatura, às vezes ainda carregando
    for (let el = img.parentElement, n = 0; el && n < 4; el = el.parentElement, n++) {
      for (const other of el.querySelectorAll('img')) {
        const r = other.getBoundingClientRect();
        const same = Math.abs(r.left + r.width / 2 - box.left - box.width / 2) < 12 && Math.abs(r.top + r.height / 2 - box.top - box.height / 2) < 12;
        const hidden = !r.width && img.alt && other.alt === img.alt;
        if (other !== img && (same || hidden) && web(other.src) && !isThumb(other.src)) return { url: other.src, source: web(other.closest('a')?.href) };
      }
    }
    for (let el = img, n = 0; el && el !== document.body && n < 12; el = el.parentElement, n++) {
      for (const name of ['docid', 'tbnid']) if (el.dataset?.[name]) ids.add(el.dataset[name]);
      const found = new Map([...el.querySelectorAll('a[href*="imgurl="]')].map((a) => googleResult(a.href)).filter(Boolean).map((r) => [r.url, r]));
      if (found.size === 1) return [...found.values()][0];
      if (found.size > 1) break;
    }
    const mine = (href) => { const q = parse(href)?.searchParams; return q && (ids.has(q.get('docid')) || ids.has(q.get('tbnid'))); };
    for (const a of ids.size ? document.querySelectorAll('a[href*="imgurl="]') : []) if (mine(a.href)) return googleResult(a.href);
    // Os dados da página listam cada miniatura seguida da original: ["mini",a,l],["original",a,l]
    const plain = (text) => text.replace(/\\u([\da-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\x([\da-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\\//g, '/');
    const keys = [...ids].map((id) => `"${id}"`);
    if (/^http/.test(src)) keys.push((src.match(/[?&]q=(tbn:[^&]+)/) || [])[1] || src);
    for (const script of keys.length ? document.scripts : []) {
      if (!script.textContent.includes('encrypted-tbn')) continue;
      const text = plain(script.textContent);
      for (const key of keys) {
        for (let at = text.indexOf(key); at >= 0; at = text.indexOf(key, at + 1)) {
          const m = text.slice(Math.max(0, at - 80), at + 1500).match(/\["https:\/\/encrypted-tbn[^"]*",\d+,\d+\]\s*,\s*\["(https?:\/\/[^"]+)",\d+,\d+/);
          if (m) return { url: m[1], source: null };
        }
      }
    }
    return googleResult(location.href);
  };

  /** Endereços de prévia de sites conhecidos → a versão grande do mesmo arquivo. */
  const enlarge = (href) => {
    const url = parse(href);
    if (!url || !web(url.href)) return href;
    if (/(^|\.)(bing\.com|bing\.net)$/.test(url.hostname) && /^\/th/.test(url.pathname)) {
      const id = url.searchParams.get('id');
      return `${url.origin}${url.pathname}${id ? `?id=${encodeURIComponent(id)}` : ''}`;
    }
    if (url.hostname === 'upload.wikimedia.org') return href.replace(/\/thumb(\/.+)\/[^/]+$/, '$1');
    if (url.hostname === 'i.pinimg.com') return href.replace(/\/\d+x(\d+(_RS)?)?\//, '/originals/');
    if (url.hostname === 'pbs.twimg.com' && url.searchParams.has('name')) { url.searchParams.set('name', 'orig'); return url.href; }
    return href;
  };

  /** A maior versão conhecida da imagem; as buscas mostram só uma miniatura. */
  const fullImage = (img, link) => {
    const result = link && googleResult(link.href);
    if (result) return result;
    try {
      const bing = img.closest('a[m]');
      const media = bing && JSON.parse(bing.getAttribute('m'));
      if (web(media?.murl)) return { url: media.murl, source: web(media.purl) };
    } catch { /* não é o Bing */ }
    const src = parse(img.currentSrc || img.src);
    if (src && isThumb(src.href)) {
      const original = behindThumb(img);
      if (original) return original;
    }
    if (src && /(^|\.)duckduckgo\.com$/.test(src.hostname) && src.searchParams.get('u')) return { url: enlarge(src.searchParams.get('u')) };
    let best = null, size = 0;
    for (const set of [img.srcset, ...[...(img.closest('picture')?.querySelectorAll('source') || [])].map((s) => s.srcset)]) {
      for (const m of (set || '').matchAll(/(\S+)\s+([\d.]+)[wx](?:,|$)/g)) {
        if (+m[2] > size) { size = +m[2]; best = m[1]; }
      }
    }
    const url = best ? parse(best)?.href : src?.href;
    return url ? { url: enlarge(url) } : null;
  };

  /** O que existe no ponto clicado: um vídeo do YouTube, uma imagem ou nada. */
  const pick = (e, right) => {
    const target = e.composedPath()[0];
    if (!(target instanceof Element)) return null;
    // Miniaturas do YouTube: a prévia que toca sob o mouse fica por cima da imagem
    const stack = document.elementsFromPoint(e.clientX, e.clientY).slice(0, 15);
    // (o botão grande de play dessa prévia conta como a imagem; os pequenos, não)
    const over = target.closest('button:not(.ytp-large-play-button), input, [role=button]');
    if (!over && stack.some((el) => /^(IMG|VIDEO)$/.test(el.tagName) && el.getBoundingClientRect().height >= MIN_SIZE)) {
      for (const el of stack) {
        const a = el.closest('a[href]');
        const url = a && youtubeUrl(a.href);
        if (url) return { kind: 'youtube', url, title: (a.title || a.ariaLabel || '').trim() };
      }
    }
    const video = target.closest('video') || (right && target.closest('.html5-video-player'));
    if (video) {
      const url = right && youtubeUrl(location.href);
      return url ? { kind: 'youtube', url, title: document.title } : null;
    }
    const control = target.closest('button, input, select, textarea, [role=button], [contenteditable=true]');
    const img = target instanceof HTMLImageElement ? target
      : document.elementsFromPoint(e.clientX, e.clientY).slice(0, 8).find((el) =>
        // Páginas costumam pôr uma camada transparente por cima da imagem
        el instanceof HTMLImageElement && (el.parentElement.contains(target) || target.closest('a')?.contains(el)));
    if (!img || (control && !control.contains(img))) return null;
    const box = img.getBoundingClientRect();
    if (box.width < MIN_SIZE || box.height < MIN_SIZE) return null;
    const link = target.closest('a[href]') || img.closest('a[href]');
    const title = (img.alt || link?.title || document.title || '').trim();
    const video_url = youtubeUrl(link?.href);
    if (video_url) return { kind: 'youtube', url: video_url, title };
    const full = fullImage(img, link);
    const shown = img.currentSrc || img.src;
    return full ? { kind: 'image', url: full.url, source: full.source, fallback: shown === full.url ? null : shown, title } : null;
  };

  const close = () => { menu?.remove(); menu = null; };

  const show = (item, x, y, target, canOpen) => {
    close();
    menu = document.createElement('div');
    menu.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647';
    const root = menu.attachShadow({ mode: 'closed' });
    // Fundo próprio: visto de fora, um clique nas opções parece ser no `menu`
    const back = document.createElement('div');
    back.style.cssText = 'position:fixed;inset:0';
    back.addEventListener('pointerdown', close);
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;min-width:210px;padding:6px;border-radius:12px;background:#18181b;border:1px solid #3b82f6;box-shadow:0 16px 40px rgba(0,0,0,.6);font:600 13px system-ui,sans-serif;color:#fff;direction:ltr';
    const add = (label, action, strong) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = `display:block;width:100%;padding:9px 12px;border:0;border-radius:8px;background:transparent;color:${strong ? '#fff' : '#a1a1aa'};font:inherit;text-align:start;cursor:pointer`;
      b.onmouseenter = () => { b.style.background = strong ? '#2563eb' : '#27272a'; };
      b.onmouseleave = () => { b.style.background = 'transparent'; };
      b.onclick = (e) => { if (!e.isTrusted) return; close(); action(); };
      box.append(b);
    };
    const send = (at) => window.webkit.messageHandlers.wannacut.postMessage(JSON.stringify({ ...item, at, page: item.source || location.href }));
    add(LABELS.add, () => send(false), true);
    add(LABELS.addAt, () => send(true), true);
    // O clique que o menu tomou da página: seguir o link, ampliar a imagem...
    if (canOpen) add(LABELS.open, () => {
      passing = true;
      try { target.click ? target.click() : target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); } finally { passing = false; }
    }, false);
    root.append(back, box);
    menu.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); close(); });
    document.documentElement.append(menu);
    const r = box.getBoundingClientRect();
    box.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
    box.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
  };

  const intercept = (right) => (e) => {
    if (passing || !e.isTrusted || (menu && e.composedPath().includes(menu))) return;
    if (!right && (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) return;
    const item = pick(e, right);
    if (!item) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    show(item, e.clientX, e.clientY, e.composedPath()[0], !right);
  };

  window.addEventListener('click', intercept(false), true);
  window.addEventListener('contextmenu', intercept(true), true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu) { e.stopImmediatePropagation(); close(); } }, true);
  window.addEventListener('scroll', close, true);
})();
