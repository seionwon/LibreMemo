import { clamp } from './utils.js';
import { t } from './i18n.js';

export const LIGHTBOX_MIN_SCALE = 0.5;
export const LIGHTBOX_MAX_SCALE = 8;

const EXCLUDED_ANCESTORS = '[data-librememo-ui],#librememo-annotation-layer,[data-librememo-id],[data-librememo-toc-sidebar],[data-librememo-native-sidebar],[data-librememo-doc-topbar],#reader-nav,.reader-head,nav,header,a[href],button,input,textarea,select,summary,label,[role="button"],[data-pdf-page],.katex,.katex-display,.MathJax,mjx-container';
const PAGE_WRAPPER_SELECTOR = '.office-page,.office-slide,.djvu-scan,.ebook-fixed-page';
const SVG_GRAPHIC_SELECTOR = 'path,circle,ellipse,rect,polygon,polyline,line,image,text,use,g,foreignObject';
const SAFE_SVG_DROP_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'audio', 'video']);
const URL_ATTRS = new Set(['href', 'xlink:href', 'src', 'action']);
const FIGURE_VAR_NAMES = [
  '--figure-accent', '--figure-accent-2', '--figure-soft', '--figure-paper', '--figure-line', '--figure-warn',
  '--ink', '--paper', '--line', '--muted', '--accent', '--bg', '--surface', '--text',
  '--cp-accent', '--cp-accent-ink', '--cp-accent-soft', '--cp-say', '--cp-say-soft', '--cp-say-tint', '--cp-machine', '--cp-done',
];

let activeController = null;

export function isImageLightboxOpen() {
  return Boolean(activeController?.element?.isConnected);
}

export function closeImageLightbox() {
  activeController?.close?.();
}

const shownSource = img => img.currentSrc || img.getAttribute?.('src') || img.src || '';

/** Identify a zoomable raster image or inline SVG diagram at an event target. */
export function zoomableFigureAt(target) {
  const el = target?.nodeType === 1 ? target : target?.parentElement;
  if (!el || el.closest?.(EXCLUDED_ANCESTORS)) return null;

  const img = el.closest?.('img');
  if (img && !img.closest?.(EXCLUDED_ANCESTORS)) {
    if (img.hasAttribute?.('data-pdf-raster')) return null;
    // The reader shows only pictures the document carries itself. No other address may reach the app's own page.
    if (!/^(?:data:|blob:)/i.test(shownSource(img))) return null;
    if (img.complete === false) return null;
    const natW = Number(img.naturalWidth) || 0, natH = Number(img.naturalHeight) || 0;
    const rect = img.getBoundingClientRect?.() || { width: natW, height: natH };
    if (natW <= 0 || natH <= 0) return null;
    if (rect.width < 24 || rect.height < 24) return null;
    if (Math.max(rect.width, rect.height) < 48 && Math.max(natW, natH) < 64) return null;
    return { kind: 'img', node: img, figure: img.closest?.('figure') || null };
  }

  let svg = el.closest?.('svg');
  if (!svg) return null;
  while (svg.parentElement?.closest?.('svg')) svg = svg.parentElement.closest('svg');
  if (svg.id === 'librememo-annotation-layer' || svg.closest?.(EXCLUDED_ANCESTORS)) return null;
  if (svg.parentElement?.matches?.(PAGE_WRAPPER_SELECTOR)) return null;
  if (svg.querySelector?.('foreignObject [data-office-text]')) return null;
  if (!svg.querySelector?.(SVG_GRAPHIC_SELECTOR)) return null;
  const figure = svg.closest?.('figure') || null;
  const rect = svg.getBoundingClientRect?.() || { width: 0, height: 0 };
  const minW = figure ? 48 : 64;
  const minH = figure ? 36 : 48;
  if (rect.width < minW || rect.height < minH) return null;
  return { kind: 'svg', node: svg, figure };
}

export function clampLightboxPan({ scale, tx, ty, baseWidth, baseHeight, viewWidth, viewHeight }) {
  if (!(scale > 1.001)) return { tx: 0, ty: 0 };
  const maxX = Math.max(0, (baseWidth * scale - viewWidth * 0.72) / 2);
  const maxY = Math.max(0, (baseHeight * scale - viewHeight * 0.72) / 2);
  return {
    tx: clamp(tx, -maxX, maxX),
    ty: clamp(ty, -maxY, maxY),
  };
}

export function computeZoomStep({ scale, tx, ty, nextScale, clientX, clientY, centerX, centerY, baseWidth, baseHeight, viewWidth, viewHeight }) {
  const clampedScale = clamp(nextScale, LIGHTBOX_MIN_SCALE, LIGHTBOX_MAX_SCALE);
  const ratio = clampedScale / (scale || 1);
  const dx = clientX - centerX;
  const dy = clientY - centerY;
  const nextTx = dx - (dx - tx) * ratio;
  const nextTy = dy - (dy - ty) * ratio;
  const pan = clampLightboxPan({ scale: clampedScale, tx: nextTx, ty: nextTy, baseWidth, baseHeight, viewWidth, viewHeight });
  return { scale: clampedScale, tx: pan.tx, ty: pan.ty };
}

export function computePinchStep({ startScale, startTx, startTy, startDist, currentDist, startMidX, startMidY, currentMidX, currentMidY, centerX, centerY, baseWidth, baseHeight, viewWidth, viewHeight }) {
  const factor = startDist > 0 ? currentDist / startDist : 1;
  const clampedScale = clamp(startScale * factor, LIGHTBOX_MIN_SCALE, LIGHTBOX_MAX_SCALE);
  const ratio = clampedScale / (startScale || 1);
  const dx0 = startMidX - centerX;
  const dy0 = startMidY - centerY;
  const dx1 = currentMidX - centerX;
  const dy1 = currentMidY - centerY;
  const nextTx = dx1 - (dx0 - startTx) * ratio;
  const nextTy = dy1 - (dy0 - startTy) * ratio;
  const pan = clampLightboxPan({ scale: clampedScale, tx: nextTx, ty: nextTy, baseWidth, baseHeight, viewWidth, viewHeight });
  return { scale: clampedScale, tx: pan.tx, ty: pan.ty };
}

function isOpaqueColor(color) {
  if (!color || color === 'transparent') return false;
  const rgba = /^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/i.exec(color.trim());
  if (rgba) return Number(rgba[1]) > 0.08;
  return true;
}

function resolvedSourceBackground(node) {
  const win = node?.ownerDocument?.defaultView;
  if (!win?.getComputedStyle) return '';
  for (let cur = node; cur && cur.nodeType === 1; cur = cur.parentElement) {
    const bg = win.getComputedStyle(cur).backgroundColor;
    if (isOpaqueColor(bg)) return bg;
  }
  return '';
}

function extractCaption(figure, node) {
  const figcaption = figure?.querySelector?.('figcaption')?.textContent?.replace(/\s+/g, ' ').trim();
  if (figcaption) return figcaption.slice(0, 200);
  const alt = node?.getAttribute?.('alt')?.replace(/\s+/g, ' ').trim();
  if (alt) return alt.slice(0, 200);
  const aria = node?.getAttribute?.('aria-label')?.replace(/\s+/g, ' ').trim();
  if (aria) return aria.slice(0, 200);
  const svgTitle = node?.localName === 'svg' ? node.querySelector?.(':scope > title, title')?.textContent?.replace(/\s+/g, ' ').trim() : '';
  return svgTitle ? svgTitle.slice(0, 200) : '';
}

function svgIntrinsicSize(svg) {
  const vb = svg.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) return { width: vb.width, height: vb.height };
  const wAttr = parseFloat(svg.getAttribute?.('width') || '');
  const hAttr = parseFloat(svg.getAttribute?.('height') || '');
  if (wAttr > 0 && hAttr > 0 && !String(svg.getAttribute('width')).includes('%') && !String(svg.getAttribute('height')).includes('%')) {
    return { width: wAttr, height: hAttr };
  }
  const rect = svg.getBoundingClientRect?.();
  if (rect?.width > 0 && rect?.height > 0) return { width: rect.width, height: rect.height };
  return { width: 640, height: 400 };
}

const XML_NAME = /^[\p{L}_][\p{L}\p{N}\p{M}_.\u00B7-]*$/u;
/** Remove what a figure must not carry along, and what would make it invalid as an SVG file of its own. */
function cleanSvg(svg) {
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    const tag = (el.localName || '').toLowerCase();
    if (el !== svg && (SAFE_SVG_DROP_TAGS.has(tag) || !XML_NAME.test(tag))) { el.remove(); continue; }
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase(), value = attr.value.trim();
      const safeURL = value.startsWith('#') || /^data:image\/(?!svg\+xml)/i.test(value) || /^blob:/i.test(value);
      // A name with a prefix is valid only together with its namespace (xlink:href, xml:space).
      const writable = attr.namespaceURI ? true : XML_NAME.test(attr.name);
      if (name.startsWith('on') || name.startsWith('data-librememo-') || !writable || URL_ATTRS.has(name) && !safeURL) el.removeAttributeNode(attr);
    }
  }
  const walker = svg.ownerDocument.createTreeWalker(svg, 128), comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const comment of comments) comment.remove();
}

/** The colours and the font that the figure gets from the page around it. */
function applyThemeStyles(sourceSvg, svg) {
  const computed = sourceSvg.ownerDocument?.defaultView?.getComputedStyle?.(sourceSvg);
  if (!computed) return;
  if (computed.color) svg.style.color = computed.color;
  if (computed.fontFamily) svg.style.fontFamily = computed.fontFamily;
  const vars = new Set(FIGURE_VAR_NAMES);
  for (const match of (sourceSvg.outerHTML || '').matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) vars.add(match[1]);
  for (const name of vars) {
    const value = computed.getPropertyValue(name).trim();
    if (value) svg.style.setProperty(name, value);
  }
}

/**
 * An inline figure as an image file. The figure comes from the opened document, so it must never become part of this
 * page: its styles would apply to the whole app, its addresses would load, and its element names could stand in for the
 * app's own. Inside an <img> it can do none of that. A data: address keeps it out of the app's origin even when the
 * picture is opened in a tab of its own.
 */
function svgImageAddress(sourceSvg) {
  const svg = new DOMParser().parseFromString('<body></body>', 'text/html').importNode(sourceSvg, true);   // A page that loads nothing.
  cleanSvg(svg);
  const { width, height } = svgIntrinsicSize(sourceSvg);
  if (!svg.getAttribute('viewBox') && width > 0 && height > 0) svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  applyThemeStyles(sourceSvg, svg);
  for (const [name, value] of [['width', '100%'], ['height', '100%'], ['max-width', 'none'], ['max-height', 'none'], ['display', 'block']]) svg.style.setProperty(name, value);
  // XML allows no other control characters and no half of a surrogate pair.
  const file = new XMLSerializer().serializeToString(svg).replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '');
  return { src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(file), width, height };
}

function fitBaseSize(intrinsicWidth, intrinsicHeight, viewWidth, viewHeight, kind) {
  const maxW = Math.max(160, viewWidth * 0.92);
  const maxH = Math.max(160, viewHeight * 0.84);
  const aspect = intrinsicWidth > 0 && intrinsicHeight > 0 ? intrinsicWidth / intrinsicHeight : 1.5;
  let w = intrinsicWidth || maxW;
  let h = intrinsicHeight || maxH;
  // Give vector diagrams generous initial readability while staying inside the viewport.
  if (kind === 'svg') {
    const targetW = Math.min(maxW, Math.max(w * 1.35, Math.min(maxW, 960)));
    w = targetW;
    h = w / aspect;
  }
  if (w > maxW) { w = maxW; h = w / aspect; }
  if (h > maxH) { h = maxH; w = h * aspect; }
  return { width: Math.max(64, Math.round(w)), height: Math.max(48, Math.round(h)) };
}

export function openImageLightbox(targetFigure, { ownerDoc = document, onClose } = {}) {
  if (!targetFigure?.node || !ownerDoc?.body) return null;
  closeImageLightbox();

  const win = ownerDoc.defaultView || globalThis;
  const { kind, node, figure } = targetFigure;
  const prevFocus = ownerDoc.activeElement;

  const overlay = ownerDoc.createElement('div');
  overlay.className = 'image-lightbox';
  overlay.setAttribute('data-image-lightbox', '');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', t('그림 확대 보기'));
  overlay.tabIndex = -1;

  const stage = ownerDoc.createElement('div');
  stage.className = 'image-lightbox-stage';
  stage.setAttribute('data-lightbox-stage', '');

  const surface = ownerDoc.createElement('div');
  surface.className = 'image-lightbox-surface';
  surface.setAttribute('data-lightbox-surface', '');
  surface.setAttribute('data-kind', kind);

  let intrinsicWidth = 640, intrinsicHeight = 400, src = '';
  const captionText = extractCaption(figure, node);
  if (kind === 'img') {
    src = shownSource(node);
    intrinsicWidth = Number(node.naturalWidth) || Math.round(node.getBoundingClientRect?.().width || 640);
    intrinsicHeight = Number(node.naturalHeight) || Math.round(node.getBoundingClientRect?.().height || 400);
  } else ({ src, width: intrinsicWidth, height: intrinsicHeight } = svgImageAddress(node));
  const img = ownerDoc.createElement('img');
  img.src = src;
  img.alt = kind === 'img' ? node.getAttribute?.('alt') || '' : captionText;
  img.draggable = false;
  img.decoding = 'async';
  img.className = 'image-lightbox-media';
  if (kind === 'svg' || /^data:image\/svg\+xml/i.test(src)) {
    surface.style.background = resolvedSourceBackground(node) || '#ffffff';
    surface.setAttribute('data-paper', '');
  }
  surface.append(img);

  stage.append(surface);

  const hud = ownerDoc.createElement('div');
  hud.className = 'image-lightbox-hud';
  hud.setAttribute('data-lightbox-hud', '');
  const zoomReadout = ownerDoc.createElement('span');
  zoomReadout.className = 'image-lightbox-zoom';
  zoomReadout.setAttribute('data-lightbox-zoom', '');
  zoomReadout.setAttribute('aria-live', 'polite');
  hud.append(zoomReadout);

  if (captionText) {
    const caption = ownerDoc.createElement('span');
    caption.className = 'image-lightbox-caption';
    caption.setAttribute('data-lightbox-caption', '');
    caption.textContent = captionText;
    hud.append(caption);
  }

  overlay.append(stage, hud);

  const state = { scale: 1, tx: 0, ty: 0, baseWidth: 320, baseHeight: 200 };
  const viewportMetrics = () => {
    const rect = overlay.getBoundingClientRect?.();
    const width = rect?.width > 0 ? rect.width : (win.innerWidth || 1280);
    const height = rect?.height > 0 ? rect.height : (win.innerHeight || 800);
    return {
      width,
      height,
      centerX: (rect?.left || 0) + width / 2,
      centerY: (rect?.top || 0) + height / 2,
    };
  };

  const render = () => {
    surface.style.width = state.baseWidth + 'px';
    surface.style.height = state.baseHeight + 'px';
    surface.style.transform = `translate3d(${state.tx.toFixed(2)}px, ${state.ty.toFixed(2)}px, 0) scale(${state.scale.toFixed(4)})`;
    zoomReadout.textContent = `${Math.round(state.scale * 100)}%`;
    overlay.setAttribute('data-zoomed', state.scale > 1.01 ? 'true' : 'false');
    overlay.dataset.scale = state.scale.toFixed(3);
  };

  const layout = () => {
    const vp = viewportMetrics();
    const fit = fitBaseSize(intrinsicWidth, intrinsicHeight, vp.width, vp.height, kind);
    state.baseWidth = fit.width;
    state.baseHeight = fit.height;
    const pan = clampLightboxPan({ scale: state.scale, tx: state.tx, ty: state.ty, baseWidth: state.baseWidth, baseHeight: state.baseHeight, viewWidth: vp.width, viewHeight: vp.height });
    state.tx = pan.tx;
    state.ty = pan.ty;
    render();
  };

  const zoomTo = (nextScale, clientX, clientY) => {
    const vp = viewportMetrics();
    const x = Number.isFinite(clientX) ? clientX : vp.centerX;
    const y = Number.isFinite(clientY) ? clientY : vp.centerY;
    const next = computeZoomStep({
      scale: state.scale, tx: state.tx, ty: state.ty, nextScale,
      clientX: x, clientY: y, centerX: vp.centerX, centerY: vp.centerY,
      baseWidth: state.baseWidth, baseHeight: state.baseHeight, viewWidth: vp.width, viewHeight: vp.height,
    });
    state.scale = next.scale;
    state.tx = next.tx;
    state.ty = next.ty;
    render();
  };

  let closed = false;
  let pointerDrag = null;
  let pinch = null;
  let suppressClick = false;
  const activeTouches = new Map();

  const onWheel = event => {
    event.preventDefault();
    event.stopPropagation();
    const scaleUnit = event.deltaMode === 1 ? 28 : event.deltaMode === 2 ? 240 : 1;
    const rawDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    const dy = clamp(rawDelta * scaleUnit, -240, 240);
    if (!dy) return;
    const factor = Math.exp(-dy * (event.ctrlKey ? 0.01 : 0.0022));
    zoomTo(state.scale * factor, event.clientX, event.clientY);
  };

  const onPointerDown = event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.pointerType === 'touch') {
      activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (activeTouches.size >= 2) {
        pointerDrag = null;
        suppressClick = true;
        const pts = [...activeTouches.values()];
        pinch = {
          startScale: state.scale, startTx: state.tx, startTy: state.ty,
          startDist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1,
          startMidX: (pts[0].x + pts[1].x) / 2,
          startMidY: (pts[0].y + pts[1].y) / 2,
        };
        return;
      }
    }
    suppressClick = false;
    pointerDrag = {
      pointerId: event.pointerId,
      startX: event.clientX, startY: event.clientY,
      startTx: state.tx, startTy: state.ty,
      moved: false,
    };
    try { overlay.setPointerCapture?.(event.pointerId); } catch { /* synthetic events may not support capture */ }
  };

  const onPointerMove = event => {
    if (event.pointerType === 'touch' && activeTouches.has(event.pointerId)) {
      activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (activeTouches.size >= 2 && pinch) {
        const pts = [...activeTouches.values()];
        const currentDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        const vp = viewportMetrics();
        const next = computePinchStep({
          ...pinch,
          currentDist,
          currentMidX: (pts[0].x + pts[1].x) / 2,
          currentMidY: (pts[0].y + pts[1].y) / 2,
          centerX: vp.centerX, centerY: vp.centerY,
          baseWidth: state.baseWidth, baseHeight: state.baseHeight, viewWidth: vp.width, viewHeight: vp.height,
        });
        state.scale = next.scale;
        state.tx = next.tx;
        state.ty = next.ty;
        render();
        return;
      }
    }
    if (!pointerDrag || pointerDrag.pointerId !== event.pointerId) return;
    const dx = event.clientX - pointerDrag.startX;
    const dy = event.clientY - pointerDrag.startY;
    if (!pointerDrag.moved && Math.hypot(dx, dy) > 6) {
      pointerDrag.moved = true;
      suppressClick = true;
    }
    if (pointerDrag.moved && state.scale > 1.01) {
      const vp = viewportMetrics();
      const pan = clampLightboxPan({
        scale: state.scale,
        tx: pointerDrag.startTx + dx,
        ty: pointerDrag.startTy + dy,
        baseWidth: state.baseWidth, baseHeight: state.baseHeight,
        viewWidth: vp.width, viewHeight: vp.height,
      });
      state.tx = pan.tx;
      state.ty = pan.ty;
      overlay.classList.add('is-panning');
      render();
    }
  };

  const finishPointer = event => {
    if (event.pointerType === 'touch') {
      activeTouches.delete(event.pointerId);
      if (activeTouches.size < 2) pinch = null;
    }
    if (pointerDrag?.pointerId === event.pointerId) {
      pointerDrag = null;
      overlay.classList.remove('is-panning');
    }
    try { overlay.releasePointerCapture?.(event.pointerId); } catch { /* ignore */ }
  };

  // Fallback Touch Events for browsers/tests dispatching TouchEvent directly (e.g. Safari/CDP touch pinch).
  let touchPinch = null;
  let touchMoved = false;
  const onTouchStart = event => {
    if (event.touches.length >= 2) {
      event.preventDefault();
      touchMoved = true;
      suppressClick = true;
      const a = event.touches[0], b = event.touches[1];
      touchPinch = {
        startScale: state.scale, startTx: state.tx, startTy: state.ty,
        startDist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1,
        startMidX: (a.clientX + b.clientX) / 2,
        startMidY: (a.clientY + b.clientY) / 2,
      };
    } else if (event.touches.length === 1) {
      touchPinch = null;
      touchMoved = false;
      suppressClick = false;
    }
  };
  const onTouchMove = event => {
    if (event.touches.length >= 2 && touchPinch) {
      event.preventDefault();
      touchMoved = true;
      suppressClick = true;
      if (pinch) return;
      const a = event.touches[0], b = event.touches[1];
      const currentDist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1;
      const vp = viewportMetrics();
      const next = computePinchStep({
        ...touchPinch,
        currentDist,
        currentMidX: (a.clientX + b.clientX) / 2,
        currentMidY: (a.clientY + b.clientY) / 2,
        centerX: vp.centerX, centerY: vp.centerY,
        baseWidth: state.baseWidth, baseHeight: state.baseHeight, viewWidth: vp.width, viewHeight: vp.height,
      });
      state.scale = next.scale;
      state.tx = next.tx;
      state.ty = next.ty;
      render();
    }
  };
  const onTouchEnd = event => {
    if (event.touches.length < 2) touchPinch = null;
    if (event.touches.length === 0 && touchMoved) {
      suppressClick = true;
      touchMoved = false;
    }
  };

  const onClick = event => {
    event.preventDefault();
    event.stopPropagation();
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    close();
  };

  const onKeyDown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      event.stopPropagation();
      zoomTo(state.scale * 1.25);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      event.stopPropagation();
      zoomTo(state.scale / 1.25);
    } else if (event.key === '0') {
      event.preventDefault();
      event.stopPropagation();
      state.scale = 1;
      state.tx = 0;
      state.ty = 0;
      render();
    }
  };

  const onResize = () => layout();

  const close = () => {
    if (closed) return;
    closed = true;
    overlay.removeEventListener('wheel', onWheel);
    overlay.removeEventListener('pointerdown', onPointerDown);
    overlay.removeEventListener('pointermove', onPointerMove);
    overlay.removeEventListener('pointerup', finishPointer);
    overlay.removeEventListener('pointercancel', finishPointer);
    overlay.removeEventListener('touchstart', onTouchStart);
    overlay.removeEventListener('touchmove', onTouchMove);
    overlay.removeEventListener('touchend', onTouchEnd);
    overlay.removeEventListener('touchcancel', onTouchEnd);
    overlay.removeEventListener('click', onClick);
    win.removeEventListener('keydown', onKeyDown, true);
    win.removeEventListener('resize', onResize);
    overlay.remove();
    if (activeController === controller) activeController = null;
    try { if (prevFocus?.isConnected) prevFocus.focus?.({ preventScroll: true }); } catch { /* ignore */ }
    onClose?.();
  };

  overlay.addEventListener('wheel', onWheel, { passive: false });
  overlay.addEventListener('pointerdown', onPointerDown);
  overlay.addEventListener('pointermove', onPointerMove);
  overlay.addEventListener('pointerup', finishPointer);
  overlay.addEventListener('pointercancel', finishPointer);
  overlay.addEventListener('touchstart', onTouchStart, { passive: false });
  overlay.addEventListener('touchmove', onTouchMove, { passive: false });
  overlay.addEventListener('touchend', onTouchEnd);
  overlay.addEventListener('touchcancel', onTouchEnd);
  overlay.addEventListener('click', onClick);
  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('resize', onResize);

  const controller = { close, element: overlay, state, zoomTo };
  activeController = controller;
  ownerDoc.body.append(overlay);
  layout();
  try { overlay.focus?.({ preventScroll: true }); } catch { /* ignore */ }
  return controller;
}
