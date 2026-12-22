import {normalizeReadingLayout} from './reading-layout.js';
import { FORMAT_VERSION, validateAnnotations, validateOutlineEdits, cleanSourceStorage,validPDFPosition, normalizeReadingFontFamily, validThumbnail } from './model.js';
import {validateYouTube} from './youtube.js';
import {videoNotes,videoNotesHTML,VIDEO_NOTES_CSS} from './youtube-notes.js';
import {quietLink,quietNested} from './connection-hints.js';
import {t, locale} from './i18n.js';

export const LAYER_ID = 'librememo-annotation-layer';
// The layer of a box that scrolls by itself, for what is drawn in that box.
export const BOX_LAYER = 'data-librememo-box-layer';
export const DATA_ID = 'librememo-data';
// Sanitization admits only recursively cleaned srcdoc frames. Permit their
// inherited origin, not live external websites; keep each frame sandboxed.
export const LOCAL_CSP = "default-src 'none'; frame-src 'self'; img-src data: blob:; style-src 'unsafe-inline' data:; font-src data:; media-src data:; script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'";
// Executable source belongs ONLY in an opaque-origin runner, never the reader.
export const SCRIPT_CSP = "default-src 'none'; frame-src 'self'; img-src data: blob:; style-src 'unsafe-inline' data:; font-src data:; media-src data: blob:; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; worker-src data: blob:; connect-src data: blob:; form-action 'none'; base-uri 'none'";
export const BOOK_DATA_MISSING = t('이 파일에는 책의 목차 제목만 남아 있고 본문 데이터 또는 실행 코드가 빠져 있습니다. 완전한 원본 HTML 파일을 가져와 주세요. 기존 문서와 주석은 보관함에 유지됩니다.');
// MemoSuite book exports were renamed from memosuite-book-html-v1 to
// book-html-v1 on 2026-10-25; files written under either name must open.
export const BOOK_FORMATS = ['book-html-v1', 'memosuite-book-html-v1'];
const BOOK_PART_RE = /(?:^|[\s[(（])(?:제\s*)?[1-9]\d*\s*부(?=$|[\s·—–\-:.)\]）])|\bpart\s+[1-9]\d*\b/i;
const BOOK_CHAPTER_RE = /(?:^|[\s[(（])(?:제\s*)?[1-9]\d*\s*장(?=$|[\s·—–\-:.)\]）])|\bchapter\s+[1-9]\d*\b/i;
/** Summarize a multi-tier book volume's hierarchy (e.g. "총 6부 24장" or "총 44부 497장 4,455절"). */
export function formatBookVolumeSummary(volume) {
  const sections = Array.isArray(volume?.sections) ? volume.sections : [];
  const total = sections.length;
  if (!total) return '';
  const level0 = new Set(), level1 = new Set(), partLevel1 = new Set();
  for (const section of sections) {
    const chain = String(section?.category || '').split(' › ').map(s => s.trim()).filter(Boolean);
    if (chain[0]) level0.add(chain[0]);
    if (chain[1]) {
      const pair = chain[0] + '\0' + chain[1];
      level1.add(pair);
      if (BOOK_PART_RE.test(chain[0])) partLevel1.add(pair);
    }
  }
  const format = n => Number(n).toLocaleString(locale());
  let parts = 0, chapters = 0;
  for (const name of level0) if (BOOK_PART_RE.test(name)) parts++;
  if (parts > 0) {
    for (const pair of level1) {
      const name = pair.slice(pair.indexOf('\0') + 1);
      if (BOOK_CHAPTER_RE.test(name)) chapters++;
    }
    if (chapters === 0 && partLevel1.size > 0) chapters = partLevel1.size;
  } else {
    for (const name of level0) if (BOOK_CHAPTER_RE.test(name)) chapters++;
  }
  if (parts > 0 && chapters > 0) return t('총 {parts}부 {chapters}장 {sections}절', {parts: format(parts), chapters: format(chapters), sections: format(total)});
  if (parts > 0) return t('총 {parts}부 {chapters}장', {parts: format(parts), chapters: format(total)});
  if (chapters > 0) return t('총 {chapters}장 {sections}절', {chapters: format(chapters), sections: format(total)});
  return t('총 {chapters}장', {chapters: format(total)});
}
const STALE_HELP_EMPTY_RE = /^(?:(?:일치하는|검색된)\s*도움말(?:이|\s*항목이)?\s*없습니다\.?|no\s+matching\s+help(?:\s+topics?)?(?:\s+found)?\.?)$/i;
const STALE_HELP_EMPTY_PREFIX_RE = /^(?:(?:일치하는|검색된)\s*도움말(?:이|\s*항목이)?\s*없습니다\.?|no\s+matching\s+help(?:\s+topics?)?(?:\s+found)?\.?)(\s+[\s\S]+)$/i;
/** Replace legacy Help-manual empty-search wording in standalone book exports with neutral search wording. */
export function normalizeBookSearchEmptyMessage(text) {
  const trimmed = String(text || '').replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  if (STALE_HELP_EMPTY_RE.test(trimmed)) return t('검색 결과가 없습니다.');
  const prefixed = STALE_HELP_EMPTY_PREFIX_RE.exec(trimmed);
  if (prefixed) return t('검색 결과가 없습니다.') + prefixed[1];
  return '';
}
export function inspectBookDocument(doc) {
  const data = doc.getElementById('book-manifest');
  let manifest;
  try { manifest = JSON.parse(data?.textContent || 'null'); } catch { /* Report damaged book data below. */ }
  if (!BOOK_FORMATS.includes(manifest?.format) && !(doc.getElementById('reader-tree') && doc.getElementById('reader-content'))) return null;
  const executable = [...doc.querySelectorAll('script')].some(script =>
    (!script.type || /^(?:module|(?:text|application)\/javascript)$/i.test(script.type)) &&
    (script.getAttribute('src') || script.textContent.trim()));
  const complete = BOOK_FORMATS.includes(manifest?.format) &&
    Array.isArray(manifest.volumes) && manifest.volumes.length > 0 &&
    manifest.volumes.every((volume, index) => Array.isArray(volume?.sections) && volume.sections.length > 0 &&
      doc.getElementById('book-volume-' + index)?.textContent.trim()) && (executable || doc.documentElement.hasAttribute('data-librememo-isolated-runtime'));
  return {complete: !!complete, message: complete ? '' : BOOK_DATA_MISSING};
}

// A live book DOM contains only the current section, and its renderer releases
// image payloads after decoding them. Export the immutable source bytes instead.
// Only the small head is read; the book's compressed bodies/images stay Blobs.
export async function serializeBookSource(source, metadata) {
  if (!(source instanceof Blob)) throw new Error(t('보관한 책 원본을 찾지 못했습니다.'));
  const decoder = new TextDecoder('utf-8', {ignoreBOM:true});
  let header = '', read = 0, end = -1;
  while (read < source.size && end < 0) {
    const next = Math.min(source.size, read + 65536);
    header += decoder.decode(await source.slice(read, next).arrayBuffer(), {stream: next < source.size});
    read = next;
    end = header.search(/<\/head\s*>|<body\b/i);
    if (end < 0 && read >= 16 * 1024 * 1024) throw new Error(t('책 원본의 HTML 헤더를 읽지 못했습니다. 완전한 원본 파일을 가져와 주세요.'));
  }
  if (end < 0) throw new Error(t('책 원본의 HTML 헤더가 손상되었습니다. 완전한 원본 파일을 가져와 주세요.'));
  const encoder = new TextEncoder(), parts = [];
  let offset = 0;
  const head = header.slice(0, end);
  // LibreMemo metadata is always an inert JSON script in the head. Keep every
  // other source byte, including nonce attributes, styles and book payloads.
  for (const match of head.matchAll(/<script\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>[\s\S]*?<\/script\s*>/gi)) {
    const tag = new DOMParser().parseFromString('<html><head>' + match[0] + '</head><body></body></html>', 'text/html').querySelector('script');
    if (tag?.id !== DATA_ID) continue;
    const start = encoder.encode(head.slice(0, match.index)).length;
    const finish = start + encoder.encode(match[0]).length;
    parts.push(source.slice(offset, start)); offset = finish;
  }
  const boundary = encoder.encode(head).length;
  parts.push(source.slice(offset, boundary));
  if (metadata) {
    const doc = new DOMParser().parseFromString('<html><head></head><body></body></html>', 'text/html');
    parts.push(metadataElement(doc, metadata).outerHTML);
  }
  parts.push(source.slice(boundary));
  return new Blob(parts, {type:'text/html;charset=utf-8'});
}
export function cleanAnnotations(doc) {
  doc.querySelectorAll('[data-librememo-video-notes],#librememo-video-notes-style').forEach(node=>node.remove());
  doc.getElementById(LAYER_ID)?.remove();
  doc.querySelectorAll('['+BOX_LAYER+']').forEach(layer=>layer.remove());
  doc.querySelectorAll('[data-librememo-layer-box]').forEach(box=>box.removeAttribute('data-librememo-layer-box'));
  doc.getElementById(DATA_ID)?.remove();
  doc.getElementById('librememo-annotation-style')?.remove();
  // The YouTube pane's cue marker and its style live only in the open reader.
  doc.getElementById('librememo-youtube-style')?.remove();
  doc.querySelectorAll('[data-librememo-yt-now]').forEach(element => element.removeAttribute('data-librememo-yt-now'));
  // Older LibreMemo builds temporarily added a control and a collapsed-state
  // attribute to the document's own table of contents.  Those editor-only
  // artifacts must never hide the source document's sidebar after reopening.
  doc.getElementById('librememo-toc-toggle-style')?.remove();
  doc.querySelectorAll('[data-librememo-toc-toggle]').forEach(element => element.remove());
  doc.querySelectorAll('[data-librememo-toc-collapsed]').forEach(element => element.removeAttribute('data-librememo-toc-collapsed'));
  let unwrapped = false;
  for (const selector of ['[data-librememo-mark]', '[data-librememo-search]']) {
    for (const mark of [...doc.querySelectorAll(selector)].reverse()) { mark.replaceWith(...mark.childNodes); unwrapped = true; }
  }
  // Normalization walks the entire tree. It is needed only after unwrapping
  // marks, not when opening an unannotated book containing millions of nodes.
  if (unwrapped) doc.body?.normalize();
}
// Move the original buttons between their two slots, preserving handlers and intervening content.
export function orderSourceFontButtons(bar, first, last) {
  if (!first || !last || first.contains(last) || last.contains(first)) return false;
  if (bar.querySelector('[data-librememo-font-larger],[data-librememo-font-smaller]') !== last) return false;
  const slot = last.ownerDocument.createComment('');
  last.replaceWith(slot);
  first.replaceWith(last);
  slot.replaceWith(first);
  return true;
}
export function restoreSourceReadingControls(root) {
  for (const orig of root.querySelectorAll('[data-librememo-font-original]')) {
    const button = orig.parentElement;
    if (button) button.replaceChildren(...orig.childNodes);
  }
  for (const node of root.querySelectorAll('[data-librememo-reading-controls],[data-librememo-reading-font],[data-librememo-font-reset],[data-librememo-font-glyph]')) node.remove();
  for (const bar of root.querySelectorAll('[data-librememo-font-swapped]')) {
    const larger = bar.querySelector('[data-librememo-font-larger]'), smaller = bar.querySelector('[data-librememo-font-smaller]');
    orderSourceFontButtons(bar, smaller, larger);
    bar.removeAttribute('data-librememo-font-swapped');
  }
}
// Styles and parts that the reader puts into an open document. No copy has them.
export const READER_STYLES = '#librememo-ui-font-style,#librememo-toc-toggle-style,#librememo-sidebar-style,#librememo-toc-resize-style,#librememo-doc-sidebar-style,#librememo-reading-controls-style,#librememo-reading-font-style,#librememo-source-font-style,#librememo-reading-theme-style';
export const READER_PARTS = '[data-librememo-book-search-slot],[data-librememo-doc-sidebar-ui],[data-librememo-toc-toggle],[data-librememo-toc-resizer],[data-librememo-toc-edit],[data-librememo-toc-count-label],[data-outline-edit-input]';
function clearReaderArtifacts(root) {
  // The reader inserts controls and layout overrides alongside the source.
  // Remove its UI only when opening or exporting, so it survives annotation redraws.
  restoreSourceReadingControls(root);
  for(const node of root.querySelectorAll?.(READER_STYLES+',[data-librememo-tts-paint],[data-librememo-ui="video-notes"]')||[])node.remove();
  // Buttons that a video only has in the frame of listening-frame.js.
  for(const video of root.querySelectorAll?.('[data-librememo-controls]')||[]){video.removeAttribute('controls');video.removeAttribute('data-librememo-controls');}
  for(const button of root.querySelectorAll?.('[data-librememo-source-max],[data-librememo-source-min],[data-librememo-font-smaller],[data-librememo-font-larger]')||[]){
    if(button.hasAttribute('data-librememo-source-max'))button.toggleAttribute('disabled',button.getAttribute('data-librememo-source-max')==='true');
    if(button.hasAttribute('data-librememo-source-min'))button.toggleAttribute('disabled',button.getAttribute('data-librememo-source-min')==='true');
    button.removeAttribute('data-librememo-source-max');
    button.removeAttribute('data-librememo-source-min');
    button.removeAttribute('data-librememo-font-smaller');
    button.removeAttribute('data-librememo-font-larger');
  }
  for(const group of root.querySelectorAll?.('[data-librememo-reading-controls-group]')||[]){
    group.removeAttribute('data-librememo-reading-controls-group');group.style?.removeProperty('--librememo-controls-shift');
    if(group.hasAttribute('style')&&!group.getAttribute('style')?.trim())group.removeAttribute('style');
  }
  // Restore relocated native search controls before removing the editor panel.
  for(const node of root.querySelectorAll?.('[data-librememo-book-search-original]')||[])node.removeAttribute('data-librememo-book-search-original');
  for(const part of root.querySelectorAll?.('[data-librememo-book-search-part]')||[]){
    const key=part.getAttribute('data-librememo-book-search-part'),slot=[...root.querySelectorAll('[data-librememo-book-search-slot]')].find(node=>node.getAttribute('data-librememo-book-search-slot')===key);
    if(slot)slot.replaceWith(part);else part.closest('[data-librememo-native-sidebar]')?.append(part);
    part.removeAttribute('data-librememo-book-search-part');
  }
  for(const node of root.querySelectorAll?.(READER_PARTS)||[])node.remove();
  for(const orig of root.querySelectorAll?.('[data-librememo-toc-original]')||[]){
    const target=orig.previousElementSibling;
    if(target?.hasAttribute?.('data-librememo-toc-edited'))target.replaceChildren(...orig.childNodes);
    orig.remove();
  }
  for(const edited of root.querySelectorAll?.('[data-librememo-toc-edited]')||[])edited.removeAttribute('data-librememo-toc-edited');
  for(const label of root.querySelectorAll?.('[data-librememo-toc-count-label]')||[])label.remove();
  for(const raw of root.querySelectorAll?.('[data-librememo-toc-count-raw]')||[])raw.replaceWith(...raw.childNodes);
  for(const count of root.querySelectorAll?.('[data-librememo-toc-count]')||[])count.removeAttribute('data-librememo-toc-count');
  for(const label of root.querySelectorAll?.('[data-librememo-book-search-empty-label]')||[])label.remove();
  for(const raw of root.querySelectorAll?.('[data-librememo-book-search-empty-raw]')||[])raw.replaceWith(...raw.childNodes);
  for(const empty of root.querySelectorAll?.('[data-librememo-book-search-empty]')||[])empty.removeAttribute('data-librememo-book-search-empty');
  for(const group of root.querySelectorAll?.('[data-librememo-book-search-open]')||[]){group.toggleAttribute('open',group.getAttribute('data-librememo-book-search-open')==='true');group.removeAttribute('data-librememo-book-search-open');}
  for(const title of root.querySelectorAll?.('[data-librememo-redundant-toc-title]')||[])title.removeAttribute('data-librememo-redundant-toc-title');
  for(const warning of root.querySelectorAll?.('[data-librememo-security-warning]')||[])warning.removeAttribute('data-librememo-security-warning');
  for(const sidebar of root.querySelectorAll?.('[data-librememo-native-sidebar],[data-librememo-sidebar-view]')||[]){sidebar.removeAttribute('data-librememo-native-sidebar');sidebar.removeAttribute('data-librememo-sidebar-view');}
  const nodes = [root, ...(root.querySelectorAll?.('[data-librememo-toc-active],[data-librememo-toc-main],[data-librememo-toc-collapsed],[data-librememo-sidebar-folded],[data-librememo-sidebar-grid],[data-librememo-sidebar-grid-item],[data-librememo-sidebar-flex],[data-librememo-toc-sidebar],[data-librememo-toc-item],[data-librememo-toc-strip],[data-librememo-toc-item-strip],[data-librememo-toc-resizer-bound],[data-librememo-toc-resizer-bound-left],[data-librememo-toc-resizing],[data-librememo-topbar-active],[data-librememo-doc-topbar],[data-librememo-doc-topbar-item],[data-librememo-topbar-grid],[data-librememo-topbar-pad],[data-librememo-topbar-offset],[data-librememo-theme],[data-librememo-scroll-host],[data-librememo-unsnapped],[style*="--librememo-toc-grid-columns"],[style*="--librememo-toc-width"],[style*="--librememo-topbar-grid-rows"]') || [])];
  for (const element of nodes) {
    if (!element?.removeAttribute) continue;
    element.removeAttribute('data-librememo-compact-ui');element.removeAttribute('data-librememo-sidebar-open');for(const name of ['--librememo-reader-ui-scale','--librememo-reader-ui-width','--librememo-reader-ui-left','--librememo-reader-sidebar-left'])element.style?.removeProperty(name);
    if (element.hasAttribute?.('data-librememo-toc-resizer-bound-left')) {
      const prevLeft = element.getAttribute('data-librememo-toc-resizer-bound-left');
      if (prevLeft) element.style?.setProperty('left', prevLeft);
      else element.style?.removeProperty('left');
    }
    for (const attr of ['data-librememo-toc-active','data-librememo-toc-main','data-librememo-toc-collapsed','data-librememo-sidebar-folded','data-librememo-sidebar-grid','data-librememo-sidebar-grid-item','data-librememo-sidebar-flex','data-librememo-toc-sidebar','data-librememo-toc-item','data-librememo-toc-strip','data-librememo-toc-item-strip','data-librememo-toc-resizer-bound','data-librememo-toc-resizer-bound-left','data-librememo-toc-resizing','data-librememo-topbar-active','data-librememo-doc-topbar','data-librememo-doc-topbar-item','data-librememo-topbar-grid','data-librememo-topbar-pad','data-librememo-topbar-offset','data-librememo-theme','data-librememo-scroll-host','data-librememo-unsnapped']) element.removeAttribute(attr);
    const inline = element.getAttribute('style') || '';
    if (/--librememo-(?:toc-(?:grid-columns|width)|topbar-grid-rows)\s*:/i.test(inline)) {
      element.style?.removeProperty('--librememo-toc-grid-columns');
      element.style?.removeProperty('--librememo-toc-width');
      element.style?.removeProperty('--librememo-topbar-grid-rows');
    }
    if (element.hasAttribute?.('style') && !element.getAttribute('style')?.trim()) element.removeAttribute('style');
  }
}
/** Only a saved, otherwise empty frame shell may become the reading document. */
export function savedMainFrame(doc) {
  if(!doc?.body)return null;
  const hidden=node=>node.hasAttribute('hidden')||node.getAttribute('aria-hidden')==='true'||/display\s*:\s*none|visibility\s*:\s*hidden/.test(node.getAttribute('style')||'')||['width','height'].some(key=>node.hasAttribute(key)&&/^0(?:px)?$/.test(node.getAttribute(key)));
  const frames=[...doc.body.querySelectorAll('iframe')].filter(node=>!hidden(node));
  if(frames.length!==1||!frames[0].getAttribute('srcdoc'))return null;
  const frame=frames[0],stack=[...doc.body.childNodes];let count=0;
  while(stack.length){const node=stack.pop();if(++count>2048)return null;
    if(node===frame||node.nodeType!==1&&node.nodeType!==3)continue;
    if(node.nodeType===3){if(node.textContent.trim())return null;continue;}
    if(hidden(node)||node.hasAttribute('data-librememo-ui')||['script','style','noscript','template','meta','link'].includes(node.localName))continue;
    if(['iframe','img','svg','canvas','video','audio','object','embed','input','textarea','select'].includes(node.localName))return null;
    stack.push(...node.childNodes);
  }
  return frame;
}
const sanitizeDropTags=new Set(['object','embed','frame','frameset','base']);
const sanitizeDropAttrs=new Set(['autofocus','ping','formaction']);
const sanitizeUrlAttrs=new Set(['href','src','xlink:href','action']);
const anchorSkipTags=new Set(['style','meta','link','template']);
function* sanitizeTree(root, source, depth = 0, allowScripts = false, preserveData = false) {
  const mainFrame=savedMainFrame(root);
  for (const element of root.querySelectorAll('*')) {
    yield;
    const tag = element.localName;
    if ((!allowScripts && tag === 'script' && !(preserveData&&/^(?:application\/json|application\/octet-stream)$/.test(element.type))) || sanitizeDropTags.has(tag)) { element.remove(); continue; }
    if (tag === 'iframe') {
      const html=element.getAttribute('srcdoc');
      if(!html||depth>=3){element.remove();continue;}
      const nested=new DOMParser().parseFromString(html,'text/html'),main=element===mainFrame;yield* sanitizeTree(nested,source,depth+1,main?false:allowScripts,preserveData);
      element.setAttribute('srcdoc',quietNested(nested.documentElement.outerHTML,depth+1));element.setAttribute('sandbox',main?'allow-same-origin':allowScripts?'allow-scripts':'');element.removeAttribute('src');element.removeAttribute('allow');
    }
    if (tag === 'meta' && /^(refresh|content-security-policy|x-dns-prefetch-control)$/i.test(element.getAttribute('http-equiv') || '')) { element.remove(); continue; }
    if (tag === 'link') quietLink(element);
    const attrs = element.attributes;
    for (let i = attrs.length - 1; i >= 0; i--) {
      const attr = attrs[i], name = attr.name;
      if (name === 'contenteditable' || (!allowScripts && /^on/i.test(name)) || sanitizeDropAttrs.has(name) || (name === 'srcdoc' && tag !== 'iframe')) { element.removeAttribute(name); continue; }
      if (sanitizeUrlAttrs.has(name)) {
        const raw = attr.value, value = raw.trim().replace(/[\u0000-\u0020]/g, '');
        if ((!allowScripts && /^javascript:/i.test(value) || /^vbscript:/i.test(value)) || /^(?:data:text\/html|data:image\/svg\+xml)/i.test(value) && !['img','image'].includes(tag)) element.removeAttribute(name);
        else if (tag === 'a' && name === 'href' && !value.startsWith('#') && source && !(allowScripts && /^javascript:/i.test(value))) {
          try { const resolved = new URL(raw, source); if (['http:','https:','mailto:','tel:'].includes(resolved.protocol)) element.setAttribute('href', resolved.href); else element.removeAttribute('href'); } catch { element.removeAttribute('href'); }
        }
      }
    }
    if (tag === 'form') { element.removeAttribute('action'); if (!allowScripts) element.setAttribute('inert', ''); }
    if (tag === 'template' && element.content) yield* sanitizeTree(element.content, source, depth,allowScripts,preserveData);
  }
}
/** Runtime messages are hostile HTML, not executable instructions or app metadata. */
export function sanitizeRuntimeHTML(html) {
  const doc=new DOMParser().parseFromString(html,'text/html'),work=sanitizeTree(doc,'',0,false,true);
  while(!work.next().done){}
  doc.querySelectorAll('#librememo-data').forEach(node=>node.remove());
  // Scriptless sandbox + form-action CSP already prohibit submission. The
  // display controls must remain focusable so input can reach the opaque book.
  doc.querySelectorAll('form').forEach(node=>node.removeAttribute('inert'));
  return doc;
}
export function parseHTML(html, defaults = {}, options = {}) {
  const work = prepareHTML(html, defaults, options);
  let step; do { step = work.next(); } while (!step.done);
  return step.value;
}
export async function prepareLoadedHTML(doc, defaults = {}, isCancelled = () => false, {serialize = true, freshAnnotations = false} = {}) {
  const work = prepareHTML(null, defaults, {document:doc,includeMetadata:true,allowScripts:defaults.execution?.allowScripts,serialize,freshAnnotations});
  try {
    for (;;) {
      if (isCancelled()) throw new DOMException(t('문서 열기가 취소되었습니다.'),'AbortError');
      const start = performance.now();
      for (let count=0;count<65536;count++) {
        const step=work.next();if(step.done)return step.value;
        if((count&511)===511&&performance.now()-start>=12)break;
      }
      // Yield between bounded batches so the app stays responsive while opening.
      await new Promise(resolve=>setTimeout(resolve,0));
    }
  } finally { work.return(); }
}
function* prepareHTML(html, defaults, {includeMetadata = false, document: loadedDocument = null, allowScripts = undefined, serialize = true, freshAnnotations = false} = {}) {
  if (!loadedDocument && (typeof html !== 'string' || !html.trim())) throw new Error(t('HTML 파일이 비어 있습니다.'));
  const doc = loadedDocument || new DOMParser().parseFromString(html, 'text/html');
  let embedded = {};
  const data = doc.getElementById(DATA_ID);
  if (data) {
    try { embedded = JSON.parse(data.textContent); } catch { throw new Error(t('LibreMemo 주석 데이터가 손상되었습니다. 원본 파일을 확인해주세요.')); }
    if (embedded.version !== FORMAT_VERSION) throw new Error(t('이 파일의 LibreMemo 버전을 지원하지 않습니다.'));
    embedded.annotations = validateAnnotations(embedded.annotations);
    if (embedded.outlineEdits !== undefined) embedded.outlineEdits = validateOutlineEdits(embedded.outlineEdits);
  }
  let source = embedded.source || defaults.source || '';
  try { const url=new URL(source); source=['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:''; } catch { source=''; }
  allowScripts = (allowScripts ?? defaults.execution?.allowScripts ?? embedded.execution?.allowScripts ?? false) === true;
  const book = inspectBookDocument(doc);
  if (book?.complete && !allowScripts) throw new Error(t('이 책은 화면 캡처로 보관하면 본문과 목차가 사라집니다. 완전한 원본 HTML 파일을 가져와 주세요.'));
  const mayHaveArtifacts = typeof html !== 'string' || html.includes('librememo-');
  if (mayHaveArtifacts) {
    clearReaderArtifacts(doc);
    cleanAnnotations(doc);
  }
  yield* sanitizeTree(doc, source,0,allowScripts);
  for(const meta of doc.head.querySelectorAll('meta[charset],meta[http-equiv]'))if(meta.hasAttribute('charset')||/^content-type$/i.test(meta.getAttribute('http-equiv')))meta.remove();
  const charset=doc.createElement('meta');charset.setAttribute('charset','utf-8');doc.head.prepend(charset);
  const csp = doc.createElement('meta'); csp.httpEquiv = 'Content-Security-Policy';
  csp.content = allowScripts ? SCRIPT_CSP : LOCAL_CSP;
  doc.head.prepend(csp);
  let n = 0;
  // Exported files can already contain targets created by the document's
  // scripts. Renumbering them disconnects their saved relative coordinates.
  const reservedAnchors = new Set();
  if (mayHaveArtifacts && doc.body.querySelector('[data-librememo-anchor]')) {
    for (const element of doc.body.querySelectorAll('[data-librememo-anchor]')) {
      yield;
      const key = element.getAttribute('data-librememo-anchor');
      if (/^(?:n|js)\d+$/.test(key)) reservedAnchors.add(key);
    }
  }
  doc.body.setAttribute('data-librememo-anchor', 'body');
  if (reservedAnchors.size === 0) {
    for (const element of doc.body.querySelectorAll('*')) {
      yield;
      if (anchorSkipTags.has(element.localName)) continue;
      element.setAttribute('data-librememo-anchor', 'n' + n++);
    }
  } else {
    const assignedAnchors = new Set(['body']);
    for (const element of doc.body.querySelectorAll('*')) {
      yield;
      if (anchorSkipTags.has(element.localName)) continue;
      const key = element.getAttribute('data-librememo-anchor');
      if (reservedAnchors.has(key) && !assignedAnchors.has(key)) assignedAnchors.add(key);
      else {
        while (reservedAnchors.has('n' + n)) n++;
        const next = 'n' + n++;
        element.setAttribute('data-librememo-anchor', next);assignedAnchors.add(next);
      }
    }
  }
  const viewport = embedded.viewport || defaults.viewport || {width: 1100, height: 800};
  const view=embedded.view||{};
  const bookmarks=Array.isArray(embedded.bookmarks)?embedded.bookmarks.filter(b=>b&&typeof b.id==='string'&&typeof b.title==='string'&&Number.isFinite(b.top)&&Number.isFinite(b.left)).slice(0,10000):[];
  const outlineEdits=freshAnnotations?[]:embedded.outlineEdits||[];
  const metadata = {
    version: FORMAT_VERSION, title: String(embedded.title || doc.title || defaults.title || t('HTML 문서')).slice(0,1000),
    source, capturedAt: embedded.capturedAt || Date.now(), viewport: {width: Math.min(4096, Math.max(320, Number(viewport.width) || 1100)), height: Number(viewport.height) || 800},
    execution:{allowScripts:!!allowScripts}, annotations: freshAnnotations?[]:embedded.annotations || [], view: {scrollTop:Math.max(0,Number(view.scrollTop)||0),scrollLeft:Math.max(0,Number(view.scrollLeft)||0),zoom:Number.isFinite(view.zoom)?Math.min(8,Math.max(.2,view.zoom)):null,autoFit:view.autoFit==null?!Number.isFinite(view.zoom):view.autoFit!==false,...(Number.isFinite(view.tocWidth)?{tocWidth:Math.min(640,Math.max(8,Math.round(Number(view.tocWidth))))}:{})}, bookmarks:freshAnnotations?[]:bookmarks,
    ...(outlineEdits.length?{outlineEdits}:{}),
    warnings: [...new Set([...(Array.isArray(embedded.warnings) ? embedded.warnings : defaults.warnings || []), ...(book && !book.complete ? [BOOK_DATA_MISSING] : [])])].filter(w=>typeof w==='string').slice(0,5000),
  };
  if(view.sourceStorage)metadata.view.sourceStorage=cleanSourceStorage(view.sourceStorage);
  if(Number.isFinite(view.fontScale))metadata.view.fontScale=Math.min(3.2,Math.max(.6,view.fontScale));
  if(Number.isInteger(view.sourceFontSteps)&&view.sourceFontSteps!==0&&view.sourceFontSteps>=-5&&view.sourceFontSteps<=3)metadata.view.sourceFontSteps=view.sourceFontSteps;
  const fontFamily=normalizeReadingFontFamily(view.fontFamily);
  if(fontFamily&&fontFamily!=='default')metadata.view.fontFamily=fontFamily;
  if(['system','light','dark','sepia'].includes(view.readingTheme))metadata.view.readingTheme=view.readingTheme;
  if(view.layout)metadata.view.layout=normalizeReadingLayout(view.layout);
  if(validPDFPosition(view.pdfPosition))metadata.view.pdfPosition={page:view.pdfPosition.page,y:view.pdfPosition.y};
  if(Number.isFinite(view.mediaTime)&&view.mediaTime>=0&&view.mediaTime<360000)metadata.view.mediaTime=Math.round(view.mediaTime*10)/10;
  const youtube=validateYouTube(embedded.youtube);if(youtube)metadata.youtube=youtube;
  if(embedded.thumbnail&&validThumbnail(embedded.thumbnail))metadata.thumbnail=embedded.thumbnail;
  if(bookmarks.some(mark=>mark.pdfPosition!=null&&!validPDFPosition(mark.pdfPosition)))throw Error(t('PDF 북마크 위치가 손상되었습니다.'));
  if(bookmarks.some(mark=>mark.pdfQuoteOffset!=null&&(!Number.isFinite(mark.pdfQuoteOffset)||Math.abs(mark.pdfQuoteOffset)>1)))throw Error(t('PDF 북마크의 본문 위치가 손상되었습니다.'));
  // Fixed slide canvases can become wider than the viewport at A+; native
  // scrolling keeps their right edge reachable and survives HTML export.
  const nativeScroll = !!allowScripts || !!loadedDocument || !!doc.querySelector('article[data-office-slides],article[data-office-pages],article[data-ebook]') || html.length >= 4 * 1024 * 1024 || n >= 20000;
  // Native-scrolling local documents retain their own viewport rules. This is
  // required for document-owned sticky navigation and sidebars to keep the
  // same layout they have when opened directly in Chrome.
  if (!nativeScroll) {
    const freezeCSS=css=>css.replace(/(?<![\w.-])(-?\d*\.?\d+)(dvh|svh|lvh|vh)\b/g,(_,amount)=>`${Number(amount)*metadata.viewport.height/100}px`);
    for(const style of doc.querySelectorAll('style')){yield;style.textContent=freezeCSS(style.textContent);}
    for(const element of doc.querySelectorAll('[style]')){yield;element.setAttribute('style',freezeCSS(element.getAttribute('style')));}
  }
  if (includeMetadata) doc.head.append(metadataElement(doc, metadata));
  return {html: serialize ? '<!doctype html>\n' + doc.documentElement.outerHTML : null, metadata,
    nativeScroll};
}
function metadataElement(doc, metadata) {
  const script = doc.createElement('script'); script.id = DATA_ID; script.type = 'application/json';
  script.textContent = JSON.stringify({...metadata, version: FORMAT_VERSION, modifiedAt: Date.now()}).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return script;
}
export function serializeHTML(doc, metadata) {
  const book = inspectBookDocument(doc);
  if (book && !book.complete) throw new Error(BOOK_DATA_MISSING);
  const clone = doc.documentElement.cloneNode(true);
  clone.querySelector('#' + DATA_ID)?.remove();
  for (const mark of [...clone.querySelectorAll('[data-librememo-search]')].reverse()) mark.replaceWith(...mark.childNodes);
  clone.querySelectorAll('[data-librememo-preview], [data-librememo-selected], [data-librememo-hit]').forEach(element => element.remove());
  clone.removeAttribute('data-librememo-paged');clone.querySelector('#librememo-page-top')?.remove();clone.querySelector('#librememo-page-bottom')?.remove();
  clone.removeAttribute('data-librememo-picking');clone.removeAttribute('data-librememo-moving');clone.removeAttribute('data-librememo-text-marking');clone.querySelectorAll('[data-librememo-drag-source]').forEach(node=>node.removeAttribute('data-librememo-drag-source'));
  for(const layer of clone.querySelectorAll('#'+LAYER_ID+',['+BOX_LAYER+']')){
    layer.style.removeProperty('--librememo-hit-padding');
    // The rule that gives this box a position is one of the reader's own and stays behind. Without it the strokes would leave the box.
    if(layer.parentNode.hasAttribute('data-librememo-scroll-host'))layer.parentNode.setAttribute('data-librememo-layer-box','');
  }
  // Reader-only sidebar controls and their grid/flex overrides must never
  // alter the source document's own TOC after it is saved and reopened.
  clearReaderArtifacts(clone);
  // Interactive editor-only styles should never change the standalone file.
  clone.querySelector('#librememo-editor-style')?.remove();
  clone.querySelector('head').append(metadataElement(doc, metadata));
  clone.querySelectorAll('[data-librememo-video-notes],#librememo-video-notes-style').forEach(node=>node.remove());
  if(videoNotes(metadata).length){
    const style=doc.createElement('style');style.id='librememo-video-notes-style';style.textContent=VIDEO_NOTES_CSS;clone.querySelector('head').append(style);
    const holder=doc.createElement('div');holder.innerHTML=videoNotesHTML(metadata);clone.querySelector('body').append(holder.firstElementChild);
  }
  return '<!doctype html>\n' + clone.outerHTML;
}
export function serializeCleanHTML(doc) {
  const book = inspectBookDocument(doc);
  if (book && !book.complete) throw new Error(BOOK_DATA_MISSING);
  const cleanDoc = new DOMParser().parseFromString('<html><head></head><body></body></html>', 'text/html');
  cleanDoc.replaceChild(cleanDoc.importNode(doc.documentElement, true), cleanDoc.documentElement);
  const root = cleanDoc.documentElement;
  root.removeAttribute('data-librememo-paged');
  root.removeAttribute('data-librememo-picking');
  root.removeAttribute('data-librememo-moving');
  root.removeAttribute('data-librememo-text-marking');
  cleanDoc.getElementById('librememo-page-top')?.remove();
  cleanDoc.getElementById('librememo-page-bottom')?.remove();
  cleanDoc.getElementById('librememo-editor-style')?.remove();
  cleanDoc.querySelectorAll('[data-librememo-preview], [data-librememo-selected], [data-librememo-hit]').forEach(element => element.remove());
  cleanDoc.querySelectorAll('[data-librememo-drag-source]').forEach(node => node.removeAttribute('data-librememo-drag-source'));
  clearReaderArtifacts(root);
  cleanAnnotations(cleanDoc);
  cleanDoc.querySelectorAll('[data-librememo-anchor]').forEach(node => node.removeAttribute('data-librememo-anchor'));
  return '<!doctype html>\n' + root.outerHTML;
}
function textWalker(doc,root) {
  const hasSvg = root?.localName === 'svg' || !!root?.querySelector?.('svg');
  let lastParent = null, lastAccepted = false;
  return doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.textContent) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent === lastParent) return lastAccepted ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      lastParent = parent;
      lastAccepted = !parent.closest('script,style,noscript,textarea,template,[data-librememo-ui]') && (!hasSvg || !parent.closest('svg') || !!parent.closest('foreignObject [data-office-text]'));
      return lastAccepted ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
}
export function textIndex(doc,root=doc.body) {
  const nodes=[],parts=[],walker=textWalker(doc,root);let length=0;
  while(walker.nextNode()){const node=walker.currentNode,value=node.textContent;nodes.push({node,start:length,end:length+value.length});parts.push(value);length+=value.length;}
  return {nodes,text:parts.join('')};
}
export async function textIndexAsync(doc,root=doc.body,cancelled=()=>false) {
  const nodes=[],parts=[],walker=textWalker(doc,root);let length=0,count=0,start=performance.now();
  while(walker.nextNode()){
    const node=walker.currentNode,value=node.textContent;nodes.push({node,start:length,end:length+value.length});parts.push(value);length+=value.length;
    if((++count&511)===0&&performance.now()-start>=12){await new Promise(resolve=>setTimeout(resolve,0));if(cancelled())return null;start=performance.now();}
  }
  return cancelled()?null:{nodes,text:parts.join('')};
}
export function rangeFromOffsets(doc, start, end, index = textIndex(doc)) {
  let lo=0,hi=index.nodes.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(index.nodes[mid].end<=start)lo=mid+1;else hi=mid;}
  const first=index.nodes[lo];lo=0;hi=index.nodes.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(index.nodes[mid].start<end)lo=mid+1;else hi=mid;}
  const last=index.nodes[lo-1];
  if (!first || !last || start < 0 || end > index.text.length || end <= start) return null;
  const range = doc.createRange(); range.setStart(first.node, start - first.start); range.setEnd(last.node, end - last.start); return range;
}
export function sentenceOffsets(text,offset,language) {
  if(!text.trim()||!Number.isInteger(offset)||offset<0||offset>=text.length)return null;
  const normalized=text.replace(/[\t\r\n]/g,' ');let start=0,end=text.length;
  try{
    const segments=new Intl.Segmenter(language||undefined,{granularity:'sentence'}).segment(normalized);
    for(const part of segments)if(offset>=part.index&&offset<part.index+part.segment.length){start=part.index;end=start+part.segment.length;break;}
  }catch{
    // Older engines still select complete punctuation-delimited sentences.
    const pattern=/[^.!?。！？\u2029]+(?:[.!?。！？]+["'”’»」』】）)]*)?|[.!?。！？]+/gu;
    for(const part of normalized.matchAll(pattern))if(offset>=part.index&&offset<part.index+part[0].length){start=part.index;end=start+part[0].length;break;}
  }
  while(start<end&&/\s/u.test(text[start]))start++;
  while(end>start&&/\s/u.test(text[end-1]))end--;
  return end>start?{start,end}:null;
}
// Lookups belong to this exact text snapshot. Splitting a node updates them in
// wrapOffsets; source edits produce a new index through SearchIndexCache.
const selectionOffsets=new WeakMap();
export function selectionAnchor(doc, range, index = textIndex(doc)) {
  let start; let end;
  if(range.startContainer?.nodeType===3&&range.endContainer?.nodeType===3){
    let offsets=selectionOffsets.get(index);
    if(!offsets){offsets=new WeakMap(index.nodes.map(item=>[item.node,item]));selectionOffsets.set(index,offsets);}
    const first=offsets.get(range.startContainer),last=offsets.get(range.endContainer);
    if(first&&last){start=first.start+range.startOffset;end=last.start+range.endOffset;}
  }
  // Compare boundary points instead of Range.toString: CSS-hidden and excluded
  // nodes must use the same indexing policy as later annotation restoration.
  if(start===undefined)for (const n of index.nodes) {
    if (!range.intersectsNode(n.node)) continue;
    const from = range.startContainer === n.node ? range.startOffset : 0;
    const to = range.endContainer === n.node ? range.endOffset : n.node.length;
    if (to > from) { if (start === undefined) start = n.start + from; end = n.start + to; }
  }
  if (start === undefined || end <= start) return null;
  return {start, end, quote: index.text.slice(start, end), prefix: index.text.slice(Math.max(0, start - 40), start), suffix: index.text.slice(end, end + 40)};
}
// The section a packed book (book-html-v1) is showing, or '' for ordinary pages.
export const currentSection = doc => doc?.getElementById?.('reader-content')?.dataset?.section || '';
// Drawings are stored relative to an element. Its text identifies it again after reloads and
// in later editions of the same book.
export function drawingTargetQuote(doc, element) {
  if (element === doc.body || element === doc.documentElement) return '';
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = '', count = 0;
  while (count++ < 1000 && text.length < 320 && walker.nextNode()) {
    if (!walker.currentNode.parentElement?.closest('script,style,svg,template,[data-librememo-ui]')) text += walker.currentNode.textContent.slice(0, 320 - text.length);
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 160);
}
export function describeDrawingTarget(doc, element) {
  const root = element.parentElement?.closest('[id]') || doc.body;
  const path = [];let node = element;
  while (node !== root && node?.parentElement && path.length < 64) {
    path.unshift([...node.parentElement.children].indexOf(node));node = node.parentElement;
  }
  return {tag:element.localName,id:element.id || '',rootId:root.id || '',path:node === root ? path : [],
    quote:drawingTargetQuote(doc, element),section:element.closest('#reader-content')?.dataset.section || ''};
}
const BOOKMARK_BLOCKS = 'h1,h2,h3,h4,h5,h6,p,pre,blockquote,li,td,th,figcaption,div,section,article,dt,dd';
export function bookmarkAnchorTarget(mark) {
  const target=mark?.anchorTarget;
  return target && BOOKMARK_BLOCKS.split(',').includes(target.tag) &&
    typeof target.quote==='string' && target.quote.length>0 && target.quote.length<=160 &&
    typeof target.id==='string' && typeof target.rootId==='string' &&
    (target.section==null||typeof target.section==='string') &&
    Array.isArray(target.path) && target.path.length<=64 && target.path.every(n=>Number.isInteger(n)&&n>=0) ? target : null;
}
// Save the text beside a bookmark without scrolling the reader or loading other chapters.
// Batch geometry once when older coordinate-only bookmarks are prepared for a new edition.
export function captureBookmarkAnchors(doc, marks, origin) {
  const section=currentSection(doc),root=doc.getElementById('reader-content')||doc.body;
  const needs=mark=>!bookmarkAnchorTarget(mark)&&(mark.section||'')===section;
  if(!marks.some(needs))return structuredClone(marks);
  const blocks=[...root.querySelectorAll(BOOKMARK_BLOCKS)].filter(node=>!node.closest('nav,header,footer,[data-librememo-ui]')&&!node.querySelector(BOOKMARK_BLOCKS))
    .map(node=>({node,rect:node.getBoundingClientRect?.()})).filter(({rect})=>rect?.height>0&&rect?.width>0&&Number.isFinite(rect.top))
    .map(({node,rect})=>({node,top:rect.top-origin.top,height:rect.height})).sort((a,b)=>a.top-b.top||b.height-a.height);
  return marks.map(mark=>{
    const next=structuredClone(mark);if(!needs(mark)||!blocks.length)return next;
    let lo=0,hi=blocks.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(blocks[mid].top<=mark.top)lo=mid+1;else hi=mid;}
    const before=blocks[lo-1],block=before&&before.top+before.height>mark.top?before:blocks[lo]||before;
    const target=describeDrawingTarget(doc,block.node);if(!target.quote)return next;
    next.anchorTarget=target;next.anchorOffset=Math.max(0,Math.min(1,(mark.top-block.top)/block.height));
    return next;
  });
}
export function resolveTextAnchor(index, anchor) {
  if (index.text.slice(anchor.start, anchor.end) === anchor.quote) return {start: anchor.start, end: anchor.end};
  let found = index.text.indexOf(anchor.quote);
  while (found !== -1) {
    if ((!anchor.prefix || index.text.slice(Math.max(0, found - anchor.prefix.length), found) === anchor.prefix) && (!anchor.suffix || index.text.slice(found + anchor.quote.length, found + anchor.quote.length + anchor.suffix.length) === anchor.suffix)) return {start: found, end: found + anchor.quote.length};
    found = index.text.indexOf(anchor.quote, found + 1);
  }
  return null;
}
export function wrapOffsets(doc, start, end, attributes, style = '', index = textIndex(doc)) {
  // Keep a shared text index valid as ranges split nodes. Restoring N highlights
  // must not walk and concatenate the entire book twice for every highlight.
  let lo=0,hi=index.nodes.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(index.nodes[mid].end<=start)lo=mid+1;else hi=mid;}
  const matches=[],marks=[];
  for(let i=lo;i<index.nodes.length && index.nodes[i].start<end;i++)matches.push({item:index.nodes[i],i});
  for(const {item,i} of matches.reverse()){
    const from=Math.max(0,start-item.start),to=Math.min(item.node.length,end-item.start);
    const suffix=to<item.node.length?item.node.splitText(to):null;
    const selected=from>0?item.node.splitText(from):item.node;
    const mark=doc.createElement('span');for(const [name,value] of Object.entries(attributes))mark.setAttribute(name,value);
    mark.style.cssText=style;selected.replaceWith(mark);mark.append(selected);
    marks.push(mark);
    const parts=[];
    if(from>0)parts.push({node:item.node,start:item.start,end:item.start+from});
    parts.push({node:selected,start:item.start+from,end:item.start+to});
    if(suffix)parts.push({node:suffix,start:item.start+to,end:item.end});
    index.nodes.splice(i,1,...parts);
    const offsets=selectionOffsets.get(index);if(offsets)for(const part of parts)offsets.set(part.node,part);
  }
  return marks;
}
