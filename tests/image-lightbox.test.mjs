import test from 'node:test';
import assert from 'node:assert/strict';
import { documentFor, installDOM } from './dom.mjs';
import {
  LIGHTBOX_MIN_SCALE,
  LIGHTBOX_MAX_SCALE,
  zoomableFigureAt,
  clampLightboxPan,
  computeZoomStep,
  computePinchStep,
  openImageLightbox,
  closeImageLightbox,
  isImageLightboxOpen,
} from '../public/src/image-lightbox.js';

function box(node, width, height) {
  node.getBoundingClientRect = () => ({ left: 0, top: 0, width, height, right: width, bottom: height });
  return node;
}

test('zoomableFigureAt accepts content images and diagrams while excluding icons, links, math, annotations and document pages', () => {
  installDOM();
  const doc = documentFor(`<!doctype html><html><body>
    <figure id="fig-img"><img id="photo" src="data:image/png;base64,AAAA" alt="사진"><figcaption>설명</figcaption></figure>
    <article data-librememo-image><img id="standalone" src="data:image/png;base64,BBBB"></article>
    <img id="tiny-icon" src="data:image/png;base64,CCCC">
    <a href="https://example.com"><img id="linked-img" src="data:image/png;base64,DDDD"></a>
    <img id="pdf-raster" data-pdf-raster src="data:image/png;base64,EEEE">
    <figure class="ms-figure" id="fig-svg"><svg id="diagram" viewBox="0 0 400 200"><g><rect id="diagram-rect" width="100" height="50"></rect></g></svg><button class="ms-motion-btn">멈추기</button></figure>
    <svg id="standalone-svg" viewBox="0 0 300 180"><path id="svg-path" d="M0 0 L10 10"></path></svg>
    <svg id="empty-svg" viewBox="0 0 300 180"></svg>
    <svg id="tiny-svg" viewBox="0 0 20 20"><path id="tiny-path" d="M0 0"></path></svg>
    <span class="katex"><svg id="katex-svg" viewBox="0 0 100 100"><path id="katex-path" d="M0 0"></path></svg></span>
    <section class="office-page"><svg id="office-svg" viewBox="0 0 800 1000"><rect id="office-rect" width="800" height="1000"></rect></svg></section>
    <section class="office-slide"><svg id="slide-svg" viewBox="0 0 960 540"><rect id="slide-rect" width="960" height="540"></rect></svg></section>
    <button><svg id="btn-svg" viewBox="0 0 100 100"><rect id="btn-rect" width="100" height="100"></rect></svg></button>
    <svg id="librememo-annotation-layer"><g data-librememo-id="a1"><rect id="ann-rect" width="200" height="100"></rect></g></svg>
  </body></html>`);

  const setImg = (id, natW, natH, rw, rh) => {
    const el = doc.getElementById(id);
    Object.defineProperties(el, {
      complete: { value: true, configurable: true },
      naturalWidth: { value: natW, configurable: true },
      naturalHeight: { value: natH, configurable: true },
    });
    return box(el, rw, rh);
  };

  const photo = setImg('photo', 800, 500, 400, 250);
  const standalone = setImg('standalone', 1600, 1000, 600, 375);
  const tiny = setImg('tiny-icon', 18, 18, 18, 18);
  const linked = setImg('linked-img', 300, 200, 300, 200);
  const pdf = setImg('pdf-raster', 1200, 1600, 800, 1066);

  const diagram = box(doc.getElementById('diagram'), 360, 180);
  const standaloneSvg = box(doc.getElementById('standalone-svg'), 280, 160);
  box(doc.getElementById('empty-svg'), 280, 160);
  box(doc.getElementById('tiny-svg'), 20, 20);
  box(doc.getElementById('katex-svg'), 100, 100);
  box(doc.getElementById('office-svg'), 800, 1000);
  box(doc.getElementById('slide-svg'), 960, 540);
  box(doc.getElementById('btn-svg'), 100, 100);
  box(doc.getElementById('librememo-annotation-layer'), 800, 1000);

  assert.equal(zoomableFigureAt(photo)?.node, photo);
  assert.equal(zoomableFigureAt(photo)?.kind, 'img');
  assert.equal(zoomableFigureAt(standalone)?.node, standalone);
  assert.equal(zoomableFigureAt(doc.getElementById('diagram-rect'))?.node, diagram);
  assert.equal(zoomableFigureAt(doc.getElementById('diagram-rect'))?.kind, 'svg');
  assert.equal(zoomableFigureAt(doc.getElementById('svg-path'))?.node, standaloneSvg);

  assert.equal(zoomableFigureAt(tiny), null);
  assert.equal(zoomableFigureAt(linked), null);
  assert.equal(zoomableFigureAt(pdf), null);
  photo.setAttribute('src', 'https://evil.invalid/photo.png');
  assert.ok(!zoomableFigureAt(photo), 'an address outside the document never reaches the page of the app');
  assert.equal(zoomableFigureAt(doc.getElementById('empty-svg')), null);
  assert.equal(zoomableFigureAt(doc.getElementById('tiny-path')), null);
  assert.equal(zoomableFigureAt(doc.getElementById('katex-path')), null);
  assert.equal(zoomableFigureAt(doc.getElementById('office-rect')), null);
  assert.equal(zoomableFigureAt(doc.getElementById('slide-rect')), null);
  assert.equal(zoomableFigureAt(doc.getElementById('btn-rect')), null);
  assert.equal(zoomableFigureAt(doc.getElementById('ann-rect')), null);
});

test('zoom and pinch math pin the focal point, clamp scale bounds, and recenter at <= 100%', () => {
  const base = { scale: 1, tx: 0, ty: 0, centerX: 500, centerY: 400, baseWidth: 800, baseHeight: 500, viewWidth: 1000, viewHeight: 800 };
  const zoomed = computeZoomStep({ ...base, nextScale: 2, clientX: 600, clientY: 450 });
  assert.equal(zoomed.scale, 2);
  // Point (dx=100, dy=50) stays pinned: 2*100 + tx = 100 => tx = -100
  assert.equal(zoomed.tx, -100);
  assert.equal(zoomed.ty, -50);

  const clampedMax = computeZoomStep({ ...base, nextScale: 50, clientX: 500, clientY: 400 });
  assert.equal(clampedMax.scale, LIGHTBOX_MAX_SCALE);

  const clampedMin = computeZoomStep({ ...base, nextScale: 0.1, clientX: 500, clientY: 400 });
  assert.equal(clampedMin.scale, LIGHTBOX_MIN_SCALE);
  assert.deepEqual({ tx: clampedMin.tx, ty: clampedMin.ty }, { tx: 0, ty: 0 });

  const pinched = computePinchStep({
    startScale: 1, startTx: 0, startTy: 0, startDist: 100, currentDist: 250,
    startMidX: 500, startMidY: 400, currentMidX: 530, currentMidY: 420,
    centerX: 500, centerY: 400, baseWidth: 800, baseHeight: 500, viewWidth: 1000, viewHeight: 800,
  });
  assert.equal(pinched.scale, 2.5);
  assert.equal(pinched.tx, 30);
  assert.equal(pinched.ty, 20);

  assert.deepEqual(clampLightboxPan({ scale: 1, tx: 120, ty: -80, baseWidth: 800, baseHeight: 500, viewWidth: 1000, viewHeight: 800 }), { tx: 0, ty: 0 });
});

test('openImageLightbox handles wheel zoom, touch pinch, drag pan, SVG sanitization, keyboard and click-to-close', () => {
  installDOM();
  const appDoc = documentFor('<!doctype html><html><body><div id="app"></div></body></html>');
  const srcDoc = documentFor('<!doctype html><html><body><figure><svg id="diag" viewBox="0 0 400 200" onclick="evil()" @click="evil()" inkscape:label="x"><!-- note -- --><script>bad()</script><rdf:RDF></rdf:RDF><rect width="400" height="200" fill="var(--figure-paper)"></rect><image href="https://evil.invalid/x.png" width="10" height="10"></image></svg><figcaption>시스템 흐름도</figcaption></figure></body></html>');
  const diag = box(srcDoc.getElementById('diag'), 400, 200);
  srcDoc.defaultView.getComputedStyle = () => ({
    color: 'rgb(20, 30, 40)',
    fontFamily: 'sans-serif',
    backgroundColor: 'rgb(255, 255, 255)',
    getPropertyValue: name => name === '--figure-paper' ? '#f8fafc' : '',
  });

  let closedCount = 0;
  const ctl = openImageLightbox({ kind: 'svg', node: diag, figure: diag.closest('figure') }, { ownerDoc: appDoc, onClose: () => closedCount++ });
  assert.equal(isImageLightboxOpen(), true);
  assert.equal(ctl.element.querySelector('[data-lightbox-zoom]').textContent, '100%');
  assert.equal(ctl.element.querySelector('[data-lightbox-caption]').textContent, '시스템 흐름도');
  assert.equal(ctl.element.querySelector('[data-lightbox-hint],.image-lightbox-hint'), null);

  // The figure is an image file of its own: no element, style or address of the document joins the app's page.
  assert.ok(!ctl.element.querySelector('svg,script,rect,[href]'));
  const image = ctl.element.querySelector('[data-lightbox-surface] > img.image-lightbox-media');
  assert.match(image.getAttribute('src'), /^data:image\/svg\+xml;charset=utf-8,/);
  assert.equal(image.getAttribute('alt'), '시스템 흐름도');
  const file = decodeURIComponent(image.getAttribute('src').split(',').slice(1).join(','));
  assert.match(file, /^<svg[^>]*viewBox="0 0 400 200"/);
  assert.match(file, /<rect/);
  assert.doesNotMatch(file, /script|onclick|@click|inkscape|rdf|<!--|evil/i);
  // It carries the theme of the page it came from; the app's own elements do not.
  assert.match(file, /--figure-paper:\s*#f8fafc/);
  assert.match(file, /color:\s*rgb\(20, 30, 40\)/);
  assert.ok(!ctl.element.querySelector('[data-lightbox-surface]').style.getPropertyValue('--figure-paper'));

  // Wheel scroll up zooms in; wheel scroll down zooms out.
  const wheelUp = new appDoc.defaultView.Event('wheel', { bubbles: true, cancelable: true });
  Object.assign(wheelUp, { deltaY: -120, deltaX: 0, deltaMode: 0, clientX: 640, clientY: 400, ctrlKey: false });
  ctl.element.dispatchEvent(wheelUp);
  assert.ok(ctl.state.scale > 1.2, `expected zoom in, got ${ctl.state.scale}`);

  const zoomedScale = ctl.state.scale;
  const wheelDown = new appDoc.defaultView.Event('wheel', { bubbles: true, cancelable: true });
  Object.assign(wheelDown, { deltaY: 240, deltaX: 0, deltaMode: 0, clientX: 640, clientY: 400, ctrlKey: false });
  ctl.element.dispatchEvent(wheelDown);
  assert.ok(ctl.state.scale < zoomedScale, 'wheel down zooms out');

  // Two-finger pinch zooms in and suppresses a trailing click from closing.
  const ts = new appDoc.defaultView.Event('touchstart', { bubbles: true, cancelable: true });
  Object.defineProperty(ts, 'touches', { value: [{ clientX: 500, clientY: 400 }, { clientX: 600, clientY: 400 }] });
  ctl.element.dispatchEvent(ts);
  const tm = new appDoc.defaultView.Event('touchmove', { bubbles: true, cancelable: true });
  Object.defineProperty(tm, 'touches', { value: [{ clientX: 400, clientY: 400 }, { clientX: 700, clientY: 400 }] });
  ctl.element.dispatchEvent(tm);
  assert.ok(ctl.state.scale > 2.2, `expected pinch zoom in, got ${ctl.state.scale}`);
  const te = new appDoc.defaultView.Event('touchend', { bubbles: true, cancelable: true });
  Object.defineProperty(te, 'touches', { value: [] });
  ctl.element.dispatchEvent(te);
  // Trailing click right after pinch does not close.
  ctl.element.dispatchEvent(new appDoc.defaultView.Event('click', { bubbles: true, cancelable: true }));
  assert.equal(isImageLightboxOpen(), true);

  // Fresh click closes immediately.
  ctl.element.dispatchEvent(new appDoc.defaultView.Event('click', { bubbles: true, cancelable: true }));
  assert.equal(isImageLightboxOpen(), false);
  assert.equal(closedCount, 1);
  assert.equal(appDoc.querySelector('[data-image-lightbox]'), null);

  // Escape also closes cleanly.
  const ctl2 = openImageLightbox({ kind: 'svg', node: diag, figure: diag.closest('figure') }, { ownerDoc: appDoc });
  assert.equal(isImageLightboxOpen(), true);
  const esc = new appDoc.defaultView.Event('keydown', { bubbles: true, cancelable: true });
  esc.key = 'Escape';
  appDoc.defaultView.dispatchEvent(esc);
  assert.equal(isImageLightboxOpen(), false);
  closeImageLightbox();
});
