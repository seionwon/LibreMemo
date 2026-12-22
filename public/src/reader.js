import { t } from './i18n.js';
import {applyUIFontStyle} from './ui-fonts.js';
import { createReadAloud } from './read-aloud.js';
import {isVideoNote} from './youtube-notes.js';
import {clock, cueTimes} from './youtube.js';
import { PdfReader } from './pdf-reader.js';
import {bookmarkTextAnchor,captureBookmarkLocations,findBookmarkText} from './bookmark-location.js';
import { SearchIndexCache } from './search-index.js';
import {addBookSearchField} from './book-search-field.js';
import { IsolatedRuntime,needsIsolatedRuntime,linkAddress,pressedLink } from './isolated-runtime.js';
import { hideHints, showSource, quietNested, NO_LOOKUPS } from './connection-hints.js';
import { needsListeningFrame, moveToListeningFrame } from './listening-frame.js';
import { clamp, uid, icon, sidebarWidthAction, isSecurityWarning, parentOf } from './utils.js';
import { moveBy, letGo, UNSNAPPED_STYLE } from './scroll-steps.js';
import { History, TEXT_TOOLS, DRAW_TOOLS, FILL_TOOLS, READING_FONTS, READING_FONT_FAMILIES, MONO_READING_FONTS, normalizeReadingFontFamily } from './model.js';
import { DEFAULT_PREFERENCES } from './preferences.js';
import { loadHangulFonts } from './hangul-fonts.js';
import { textLook, textLines, validTextStyle } from './text-style.js';
import { DEFAULT_READING_LAYOUT, ReadingPager, normalizeReadingLayout, pageNumbers, readingLayoutCss, PAGE_BOTTOM, PAGE_TOP } from './reading-layout.js';
import { normalizeSettings, presetFit, SETTING_LABELS } from './viewer-presets.js';
import { closeReadingLayoutPanel, closeEbookNote, openEbookNote, ebookNoteTarget, syncAutoScrollBar, toggleReadingLayoutPanel } from './reading-layout-panel.js';
import { zoomableFigureAt, openImageLightbox, closeImageLightbox } from './image-lightbox.js';
import { LAYER_ID, BOX_LAYER, READER_STYLES, READER_PARTS, LOCAL_CSP, BOOK_FORMATS, formatBookVolumeSummary, normalizeBookSearchEmptyMessage, parseHTML, savedMainFrame, prepareLoadedHTML, cleanAnnotations, textIndex, selectionAnchor, resolveTextAnchor, wrapOffsets, rangeFromOffsets, sentenceOffsets, serializeHTML, serializeCleanHTML, inspectBookDocument, drawingTargetQuote, describeDrawingTarget, currentSection, bookmarkAnchorTarget, orderSourceFontButtons } from './document.js';

const NS = 'http://www.w3.org/2000/svg';
// The main drawing layer, and those of the boxes that scroll by themselves.
const LAYERS = `#${LAYER_ID},[${BOX_LAYER}]`, LAYER_STYLE = 'position:absolute;top:0;left:0;z-index:2147483000;pointer-events:none;overflow:visible;';
const TOC_WIDTH_KEY = 'librememo-doc-toc-width-v1', TOC_EXPANDED_WIDTH_KEY = 'librememo-doc-toc-expanded-width-v1', TOC_MIN = 8, TOC_STRIP_SNAP = 48, TOC_MAX = 640, TOC_DEFAULT = 260;
const svg = (doc, tag, attrs = {}) => { const node = doc.createElementNS(NS, tag); for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value)); return node; };
function penPath(points) {
  const coords = point => point.x.toFixed(2)+','+point.y.toFixed(2);
  const first = coords(points[0]);
  // A move alone paints nothing. Round caps paint a dot on a zero-length segment.
  return points.length === 1 ? 'M'+first+' L'+first : points.map((point,i)=>(i?'L':'M')+coords(point)).join(' ');
}
export class Reader {
  constructor(host, parsed, callbacks) {
    this.host = host; this.metadata = parsed.metadata; this.callbacks = callbacks; this.history = new History(this.metadata.annotations);
    this.tool = 'select'; this.color = DEFAULT_PREFERENCES.annotation.color; this.highlightColor = DEFAULT_PREFERENCES.annotation.highlightColor; this.width = 3; this.opacity = .35; this.rectFill = false; this.penTTL = 0; this.zoom = 1;
    this.nativeScroll = !!parsed.nativeScroll;
    this.selection = null; this.selectedId = null; this.linkHistory = []; this.searchResults = []; this.searchPosition = -1; this.autoFit = this.metadata.view.autoFit !== false;
    this.middleScroll = null; this.tocResize = null; this.tocDrag = null;
    this.preparing = true;
    this.viewport = document.createElement('div'); this.viewport.className = 'reader-viewport';
    this.viewport.setAttribute('aria-busy', 'true');
    this.viewport.classList.toggle('reader-native-scroll', this.nativeScroll);
    this.sizer = document.createElement('div'); this.sizer.className = 'reader-sizer';
    this.frame = document.createElement('iframe'); this.frame.className = 'document-frame'; this.frame.title = this.metadata.title;
    // Keep streamed source, saved overlays and intermediate coordinates off-screen
    // while preserving the iframe's layout and the document's own scripts.
    this.frame.style.visibility = 'hidden'; this.frame.style.pointerEvents = 'none';
    this.frame.setAttribute('aria-hidden', 'true');
    // Local documents explicitly enable scripts; captures retain static mode.
    // Forms, popups and top-level navigation remain sandboxed.
    // Safari cannot hear a press in this frame. There the finished page moves on to another one (listening-frame.js).
    const deafFrame = needsListeningFrame();
    this.frame.setAttribute('sandbox', 'allow-same-origin'); this.frame.referrerPolicy = 'no-referrer';
    this.naturalWidth = this.metadata.viewport.width; this.frame.style.height = '100%'; this.frame.style.width = this.naturalWidth + 'px';
    this.sizer.append(this.frame); this.viewport.append(this.sizer); host.append(this.viewport);
    this.loading = document.createElement('div'); this.loading.className = 'reader-loading';
    this.loading.setAttribute('role', 'status'); this.loading.textContent = t('문서를 준비하는 중…'); host.append(this.loading);
    if (this.nativeScroll) this.applyZoom();
    this.ready = new Promise((resolve, reject) => {
      let covered = false;
      const opened = async () => {
        try {
          this.doc = this.frame.contentDocument;
          if (!this.doc?.body) throw new Error(t('HTML 문서를 표시하지 못했습니다.'));
          showSource(this.doc, covered);
          if(parsed.pdfSource){
            // The page of a PDF is the app's own, and the PDF is drawn into it afterwards.
            if(deafFrame){await this.listenInOwnFrame();if(this.disposed){resolve(this);return;}}
            this.pdf=new PdfReader(this,parsed.pdfSource);await this.pdf.open();
            if(this.disposed){resolve(this);return;}
            this.naturalWidth=this.metadata.viewport.width;this.frame.style.width=this.naturalWidth+'px';
          }
          this.sourceFontExtraSteps=clamp(Math.round(Number(this.metadata?.view?.sourceFontSteps)||0),-5,3);
          this.sourceFontAtMax=this.sourceFontExtraSteps>0;
          this.sourceFontAtMin=this.sourceFontExtraSteps<0;
          if(this.metadata.execution?.allowScripts&&needsIsolatedRuntime(this.doc)){
            this.runtime=new IsolatedRuntime({host:this.host,doc:this.doc,source:parsed.file||new Blob([parsed.html],{type:'text/html;charset=utf-8'}),storage:this.metadata.view.sourceStorage,onStorage:entries=>{this.metadata.view.sourceStorage=entries;(this.callbacks.onSourceSettings||this.callbacks.onPosition)?.();},onNavigate:hash=>{void this.navigateSourceHash(hash);},onScroll:target=>this.navigateSourceTarget(target),onPatch:()=>this.onRuntimePatch(),onError:error=>this.callbacks.onError?.(error)});
            await this.runtime.start();
          }
          await this.adoptSavedMainFrame();
          this.bookIntegrity = inspectBookDocument(this.doc);
          await this.waitForBookContent();
          if (this.disposed) { resolve(this); return; }
          const needsPrepare = Boolean(parsed.file || !this.doc.body.hasAttribute('data-librememo-anchor')), moves = deafFrame && !this.pdf;
          if (!moves) this.bind({deferDynamicObserver: needsPrepare});
          if (needsPrepare) {
            // Let the app paint its loading state before preparation. Reuse the
            // streamed DOM instead of decoding and copying the entire book.
            if (parsed.file) {
              await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
              if (this.disposed) { resolve(this); return; }
            }
            const blockNavigation = event => {
              if (event.type !== 'click' && event.key !== 'Enter') return;
              const target = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
              if (this.linkAt(event) || target?.closest?.('form')) event.preventDefault();
            };
            this.doc.addEventListener('click',blockNavigation,true);this.doc.addEventListener('keydown',blockNavigation,true);
            const prepared = await prepareLoadedHTML(this.doc, this.metadata, () => this.disposed, {serialize:false,freshAnnotations:!!parsed.freshAnnotations});
            this.doc.removeEventListener('click',blockNavigation,true);this.doc.removeEventListener('keydown',blockNavigation,true);
            const openingScroll = {top:this.doc.defaultView.scrollY,left:this.doc.defaultView.scrollX};
            this.metadata = parsed.savedMetadata ? {...prepared.metadata,...parsed.metadata} : prepared.metadata; this.history = new History(this.metadata.annotations);
            if(this.runtime)this.metadata.view.sourceStorage=this.runtime.storage;
            this.sourceFontExtraSteps=clamp(Math.round(Number(this.metadata?.view?.sourceFontSteps)||0),-5,3);
            if(this.sourceFontExtraSteps>0)this.sourceFontAtMax=true;
            else if(this.sourceFontExtraSteps<0)this.sourceFontAtMin=true;
            this.autoFit = this.metadata.view.autoFit !== false;
            this.initialHTML = prepared.html;
            this.naturalWidth = this.metadata.viewport.width;
            this.frame.style.width = this.naturalWidth + 'px';
            this.openingScroll = openingScroll;
          }
          if (moves) { await this.listenInOwnFrame(); if (this.disposed) { resolve(this); return; } }
          this.bind();
          if (this.doc.querySelector('article[data-rhwp]')) await loadHangulFonts(this.doc);
          if (this.disposed) { resolve(this); return; }
          applyUIFontStyle(this.doc,this.callbacks?.uiFontStyle?.() || '');
          this.applyDefaultViewerPreset();
          this.applyReadingFont();
          this.applyReadingTheme();
          this.applyReadingLayout();
          this.zoom = clamp(this.autoFit ? this.fitZoom() : (this.metadata.view.zoom || this.fitZoom()), .2, 8); this.applyZoom();
          if (this.doc.fonts?.status === 'loading') await this.doc.fonts.ready;
          if (this.disposed) { resolve(this); return; }
          this.initialBookSection=currentSection(this.doc);
          this.preparing = false; this.measure(); this.render();
          await new Promise(done => requestAnimationFrame(done));
          if (this.disposed) { resolve(this); return; }
          this.restoreOpeningPosition();
          this.measure(); this.renderDrawingLayer();
          // Scroll restoration and source ResizeObservers settle before the
          // first visible frame, so annotations do not flash at the page top.
          await new Promise(done => requestAnimationFrame(done));
          if (this.disposed) { resolve(this); return; }
          this.measure(); this.renderDrawingLayer();
          this.applyOutlineEdits();
          this.setupDocumentSidebar();
          this.setupReadingControls();
          this.frame.style.visibility = 'visible'; this.frame.style.pointerEvents = '';
          this.frame.removeAttribute('aria-hidden'); this.viewport.setAttribute('aria-busy', 'false');this.loading.remove();
          this.callbacks.onView?.(); resolve(this);
        } catch (error) { reject(error); }
      };
      const prefix = '<!doctype html><head>'+NO_LOOKUPS+'<meta http-equiv="Content-Security-Policy" content="'+LOCAL_CSP+'">';
      const load = source => {
        this.frame.addEventListener('load', opened, {once:true});
        if (this.nativeScroll) {
          this.documentURL = URL.createObjectURL(new Blob([prefix,source],{type:'text/html;charset=utf-8'}));
          this.frame.src = this.documentURL;
        } else this.frame.srcdoc = prefix+source;
      };
      // Before the parser sees the source: some links would contact other servers at once, whatever the policy above says.
      if (parsed.file) hideHints(parsed.file,{closedRoots:deafFrame}).then(source => {
        if (this.disposed) { resolve(this); return; }
        covered = source !== parsed.file; load(source);
      }).catch(reject);
      else { const source = hideHints(parsed.html,{closedRoots:deafFrame}); covered = source !== parsed.html; load(source); }
    });
  }
  // Only for a browser that does not deliver events from the scriptless frame. What the source brought has been run and
  // cleaned in that frame by now. If this browser would run a script in the new frame, the page stays where it is.
  async listenInOwnFrame() {
    const from=this.doc,closing=new AbortController();this.cancelFrameOpen=()=>closing.abort();
    const moved=await moveToListeningFrame({frame:this.frame,doc:from,policy:LOCAL_CSP,asFile:this.nativeScroll,signal:closing.signal});
    this.cancelFrameOpen=null;if(!moved)return;
    if(this.documentURL)URL.revokeObjectURL(this.documentURL);
    this.documentURL=moved.address||null;this.frame=moved.frame;this.doc=moved.doc;
    if(this.runtime?.doc===from)this.runtime.follow(moved.doc);
  }
  async adoptSavedMainFrame() {
    for(let depth=0;depth<3;depth++){
      const frame=savedMainFrame(this.doc);if(!frame)return;
      // Legacy saved copies used an opaque subframe. Sanitize it before giving
      // the app DOM access; never grant scripts and same-origin together.
      // Read once more, too, when it may have a closed shadow root and this browser needs a look into it (listening-frame.js).
      const tokens=(frame.getAttribute('sandbox')||'').split(/\s+/),html=frame.getAttribute('srcdoc'),deaf=needsListeningFrame();
      const reload=!tokens.includes('allow-same-origin')||tokens.includes('allow-scripts')||deaf&&/shadowrootmode/i.test(html||'');
      let covered=false;
      const before=reload?frame.contentDocument:null,ready=()=>{const doc=frame.contentDocument;return doc?.body&&doc!==before&&doc.URL==='about:srcdoc'&&doc.readyState==='complete';};
      if(reload||!ready())await new Promise((resolve,reject)=>{
        // A browser that does not deliver events from the outer page does not announce the load of this frame either.
        const look=deaf?setInterval(()=>loaded(),40):0;
        let timer;const finish=error=>{clearTimeout(timer);clearInterval(look);frame.removeEventListener('load',loaded);this.cancelFrameOpen=null;error?reject(error):resolve();};
        const loaded=()=>{if(ready())finish();};this.cancelFrameOpen=()=>finish(new DOMException(t('문서 열기가 취소되었습니다.'),'AbortError'));
        frame.addEventListener('load',loaded);timer=setTimeout(()=>finish(Error(t('저장된 본문 프레임을 열지 못했습니다.'))),15000);
        frame.loading='eager';
        if(reload){
          const quiet=quietNested(parseHTML(html,{source:this.metadata.source},{allowScripts:false,includeMetadata:true}).html),source=deaf?hideHints(quiet,{closedRoots:true}):quiet;
          covered=source!==quiet;frame.setAttribute('sandbox','allow-same-origin');frame.removeAttribute('src');frame.setAttribute('srcdoc',source);
        }
        else if(ready())finish();
      });
      for(const node of [this.doc.documentElement,this.doc.body])for(const [key,value] of Object.entries({margin:'0',padding:'0',width:'100%',height:'100%',overflow:'hidden'}))node.style.setProperty(key,value,'important');
      for(const [key,value] of Object.entries({position:'fixed',inset:'0',width:'100%',height:'100%',border:'0',margin:'0',padding:'0',display:'block'}))frame.style.setProperty(key,value,'important');
      this.doc=frame.contentDocument;this.nativeScroll=true;if(covered)showSource(this.doc,true);
    }
  }
  waitForBookContent() {
    if (!this.bookIntegrity?.complete) return Promise.resolve();
    const content = this.doc.getElementById('reader-content');
    if (!content) return Promise.resolve();
    // An exported "ready" flag can outlive the DOM that a book script is
    // rebuilding. It is not proof that the first section actually exists.
    const ready = () => content.childElementCount > 0 &&
      this.doc.documentElement.dataset.readerReady !== 'false' && !this.doc.getElementById('reader-status')?.textContent.trim();
    if (ready()) return Promise.resolve();
    // Packed books finish their first section after the iframe load event.
    // Assigning anchors before that point makes IDs depend on decode timing.
    return new Promise((resolve, reject) => {
      const finish = error => { observer.disconnect();clearTimeout(timer);this.cancelOpeningWait=null;error ? reject(error) : resolve(); };
      const observer = new this.doc.defaultView.MutationObserver(() => { if (this.disposed || ready()) finish(); });
      const timer = setTimeout(() => finish(new Error(t('책 본문 준비를 완료하지 못했습니다. 다시 열어 주세요.'))), 30000);
      this.cancelOpeningWait = () => finish();
      observer.observe(this.doc.documentElement,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['data-reader-ready']});
      if (this.disposed || ready()) finish();
    });
  }
  baseEditorStyle() {
    return 'article[data-office-slides]>.office-slide>h2,article[data-office-pages]>.office-page>h2{display:none!important}html[data-librememo-drawing] #librememo-annotation-layer,html[data-librememo-drawing] #librememo-annotation-layer *,html[data-librememo-drawing] [data-librememo-box-layer] *{pointer-events:none!important}html[data-librememo-picking] [data-librememo-mark],html[data-librememo-picking] [data-librememo-mark] *{cursor:pointer!important}html[data-librememo-picking] [data-librememo-hit]{pointer-events:stroke!important;cursor:pointer!important}html[data-librememo-picking="select"] #librememo-annotation-layer,html[data-librememo-picking="select"] [data-librememo-id],html[data-librememo-picking="select"] [data-librememo-hit]{touch-action:none!important}html[data-librememo-picking="select"] :is(figure img,figure svg,article[data-librememo-image]>img,#reader-content img,#reader-content svg):not([data-pdf-raster]):not([data-librememo-ui]){cursor:zoom-in}html[data-librememo-picking="select"] :is(a[href],button,.katex,.MathJax,mjx-container,[data-librememo-ui],[data-pdf-page]) :is(img,svg){cursor:inherit}[data-librememo-preview],[data-librememo-preview] *{pointer-events:none!important}[data-librememo-drag-source]{opacity:.25!important;pointer-events:none!important}html[data-librememo-moving],html[data-librememo-moving][data-librememo-picking] *{cursor:grabbing!important;user-select:none!important;-webkit-user-select:none!important}' + this.layoutEditorStyle() + this.textMarkingStyle() + this.readerUIScaleStyle();
  }
  readerUIScaleStyle(){
    return `[data-librememo-doc-topbar]{zoom:var(--librememo-reader-ui-scale,1);width:var(--librememo-reader-ui-width,100%)!important;translate:var(--librememo-reader-ui-left,0px) 0px;overflow-x:auto!important;scrollbar-width:none;white-space:nowrap}
      [data-librememo-native-sidebar],[data-librememo-toc-resizer],[data-librememo-toc-resizer-bound]{translate:var(--librememo-reader-sidebar-left,0px) 0px}
      :where([data-librememo-native-sidebar]){position:relative}
      [data-librememo-native-sidebar]{z-index:6!important}
      [data-librememo-toc-main]{isolation:isolate}
      [data-librememo-doc-topbar].reader-head{flex-wrap:nowrap!important;overflow-x:auto!important;scrollbar-width:none;min-width:0!important}
      [data-librememo-compact-ui] [data-librememo-doc-topbar].reader-head{gap:3.2px!important;padding-left:4.8px!important;padding-right:4.8px!important}
      [data-librememo-compact-ui] [data-librememo-doc-topbar].reader-head button:not([data-action=speak]):not([data-action=zoom]){padding-left:7.2px!important;padding-right:7.2px!important}
      [data-librememo-compact-ui] [data-librememo-doc-topbar].reader-head .reader-title{min-width:48px!important}
      [data-librememo-compact-ui] [data-librememo-doc-topbar].reader-head .reader-position{display:none!important}
      [data-librememo-compact-ui] [data-librememo-doc-topbar].reader-head #reader-menu{display:inline-flex!important}
      [data-librememo-compact-ui] [data-librememo-sidebar-grid]{grid-template-columns:minmax(0,1fr)!important}
      [data-librememo-compact-ui] #reader-nav[data-librememo-native-sidebar]{position:fixed!important;left:0!important;top:calc(var(--lm-reader-row,24px) * var(--librememo-reader-ui-scale,1))!important;bottom:0!important;z-index:6;display:none!important}
      [data-librememo-compact-ui]:not([data-librememo-topbar-active]) #reader-nav[data-librememo-native-sidebar]{top:0!important}
      [data-librememo-compact-ui] body.toc-open #reader-nav[data-librememo-native-sidebar],html[data-librememo-compact-ui][data-librememo-sidebar-open] #reader-nav[data-librememo-native-sidebar]{display:block!important}
      [data-librememo-compact-ui] #reader-shade{display:none!important}
      /* Phones shrink the 1100px page to fit; subtitle text grows back to a readable size and rewraps. */
      [data-librememo-compact-ui] .office-subtitles{font-size:calc(min(var(--librememo-reader-ui-scale,1),3) * .92em)!important}
      [data-librememo-doc-topbar-item]{height:calc(var(--lm-reader-row,24px) * var(--librememo-reader-ui-scale,1))!important;min-height:calc(var(--lm-reader-row,24px) * var(--librememo-reader-ui-scale,1))!important;max-height:calc(var(--lm-reader-row,24px) * var(--librememo-reader-ui-scale,1))!important}
      [data-librememo-topbar-grid]{grid-template-rows:calc(var(--lm-reader-row,24px) * var(--librememo-reader-ui-scale,1)) minmax(0,1fr)!important}
      [data-librememo-topbar-pad]{padding-top:calc(var(--lm-reader-row,24px) * var(--librememo-reader-ui-scale,1))!important}
      [data-librememo-topbar-offset]{top:calc(var(--lm-reader-row,24px) * var(--librememo-reader-ui-scale,1))!important}
      [data-librememo-doc-sidebar-ui],[data-librememo-native-sidebar] #reader-tree,[data-librememo-native-sidebar]>details,[data-librememo-native-sidebar]>a{zoom:var(--librememo-reader-ui-scale,1)}
      [data-librememo-doc-sidebar-ui] #reader-tree{zoom:1}
      [data-librememo-toc-resizer],[data-librememo-toc-resizer-bound]{width:calc(10px * var(--librememo-reader-ui-scale,1))!important;min-width:0!important}
      [data-librememo-toc-strip],[data-librememo-toc-item-strip]{width:calc(8px * var(--librememo-reader-ui-scale,1))!important;min-width:calc(8px * var(--librememo-reader-ui-scale,1))!important;max-width:calc(8px * var(--librememo-reader-ui-scale,1))!important;flex-basis:calc(8px * var(--librememo-reader-ui-scale,1))!important}
      [data-librememo-toc-strip] [data-librememo-toc-resizer],[data-librememo-toc-strip] [data-librememo-toc-resizer-bound]{width:calc(8px * var(--librememo-reader-ui-scale,1))!important}
      [data-librememo-toc-resizer]::before,[data-librememo-toc-resizer-bound]::before{display:none!important}
      [data-librememo-toc-resizer]::after,[data-librememo-toc-resizer-bound]::after{content:'';position:absolute;top:0;bottom:0;right:0;width:calc(2px * var(--librememo-reader-ui-scale,1));background:transparent}
      [data-librememo-toc-resizer]:hover::after,[data-librememo-toc-resizer-bound]:hover::after,[data-librememo-toc-resizer]:focus-visible::after,[data-librememo-toc-resizer-bound]:focus-visible::after{background:var(--green,#64748b)}
      [data-outline-edit-input]{width:100%;min-width:0;box-sizing:border-box;padding:2px 6px;border-radius:4px;border:1px solid var(--green,#334155);background:var(--surface,#fff);color:var(--text,#202633);font:inherit;line-height:1.4;outline:none}@supports(-webkit-touch-callout:none){@media(max-device-width:500px){[data-outline-edit-input]{font-size:max(16px,1em)}}}`;
  }
  sidebarUnit(){return this.callbacks?.sidebarWidth?this.uiScale||1:1;}
  textMarkingStyle() {
    // Touch and pen mark text directly; mouse keeps native text selection.
    return 'html[data-librememo-text-marking] body{touch-action:none!important}';
  }
  layoutEditorStyle() {
    // Keep the source book's responsive #reader-menu visibility; forcing flex
    // makes this drawer button reappear on desktop, where it has no effect.
    // Where a document asks for smooth scrolling, a second step of the reader would stop the first one at its beginning: the reading
    // place was not found again, and the way back led nowhere.
    return `${this.nativeScroll ? '*{scroll-behavior:auto!important}' : 'html{overflow:hidden!important;height:auto!important;min-height:0!important;scroll-behavior:auto!important}body{touch-action:pan-x pan-y;height:auto!important;min-height:0!important}'}html[data-librememo-drawing] *{cursor:crosshair!important;user-select:none!important;touch-action:none!important}html[data-librememo-drawing] aside,html[data-librememo-drawing] aside *,html[data-librememo-drawing] nav,html[data-librememo-drawing] nav *,html[data-librememo-drawing] header,html[data-librememo-drawing] header *,html[data-librememo-drawing] .toc,html[data-librememo-drawing] .toc *,html[data-librememo-drawing] #toc,html[data-librememo-drawing] #toc *,html[data-librememo-drawing] [data-librememo-toc-sidebar],html[data-librememo-drawing] [data-librememo-toc-sidebar] *,html[data-librememo-drawing] [data-librememo-doc-topbar],html[data-librememo-drawing] [data-librememo-doc-topbar] *{cursor:auto!important;touch-action:auto!important}html[data-librememo-drawing] aside a,html[data-librememo-drawing] aside button,html[data-librememo-drawing] aside summary,html[data-librememo-drawing] nav a,html[data-librememo-drawing] nav button,html[data-librememo-drawing] nav summary,html[data-librememo-drawing] .toc a,html[data-librememo-drawing] .toc button,html[data-librememo-drawing] .toc summary,html[data-librememo-drawing] #toc a,html[data-librememo-drawing] #toc button,html[data-librememo-drawing] #toc summary,html[data-librememo-drawing] [data-librememo-toc-sidebar] a,html[data-librememo-drawing] [data-librememo-toc-sidebar] button,html[data-librememo-drawing] [data-librememo-toc-sidebar] summary,html[data-librememo-drawing] [data-librememo-doc-topbar] button,html[data-librememo-drawing] [data-librememo-doc-topbar] select{cursor:pointer!important}[data-librememo-scroll-host]{position:relative!important}html[data-librememo-toc-resizing],html[data-librememo-toc-resizing] body{cursor:col-resize!important;user-select:none!important;-webkit-user-select:none!important}[data-librememo-sidebar-grid]{grid-template-columns:var(--librememo-toc-grid-columns)!important;transition:none!important}[data-librememo-toc-sidebar],[data-librememo-toc-item],[data-librememo-sidebar-flex]{width:var(--librememo-toc-width)!important;min-width:var(--librememo-toc-width)!important;max-width:var(--librememo-toc-width)!important;box-sizing:border-box!important;transition:none!important}[data-librememo-sidebar-flex]{flex:0 0 var(--librememo-toc-width)!important}[data-librememo-toc-sidebar]{overflow-x:hidden!important}[data-librememo-toc-item-strip]{width:8px!important;min-width:8px!important;max-width:8px!important;flex:0 0 8px!important;padding-left:0!important;padding-right:0!important;overflow:hidden!important;box-sizing:border-box!important}[data-librememo-toc-strip]{width:8px!important;min-width:8px!important;max-width:8px!important;flex:0 0 8px!important;padding-left:0!important;padding-right:0!important;overflow:hidden!important;box-sizing:border-box!important;cursor:col-resize!important;user-select:none!important;pointer-events:auto!important}[data-librememo-toc-strip]>:not([data-librememo-toc-resizer]):not([data-librememo-toc-resizer-bound]){opacity:0!important;visibility:hidden!important;pointer-events:none!important}[data-librememo-toc-strip] [data-librememo-toc-resizer],[data-librememo-toc-strip] [data-librememo-toc-resizer-bound]{left:0!important;width:8px!important;min-width:8px!important;opacity:1!important;visibility:visible!important;pointer-events:auto!important}[data-librememo-toc-resizer],[data-librememo-toc-resizer-bound]{cursor:col-resize!important;touch-action:none!important;user-select:none!important;-webkit-user-select:none!important;transition:none!important}[data-librememo-topbar-grid]{grid-template-rows:var(--librememo-topbar-grid-rows)!important}[data-librememo-topbar-pad]{padding-top:var(--lm-reader-row,24px)!important}[data-librememo-topbar-offset]{top:var(--lm-reader-row,24px)!important}[data-librememo-doc-topbar],[data-librememo-doc-topbar-item]{height:var(--lm-reader-row,24px)!important;min-height:var(--lm-reader-row,24px)!important;max-height:var(--lm-reader-row,24px)!important;padding-top:0!important;padding-bottom:0!important;margin-top:0!important;margin-bottom:0!important;box-sizing:border-box!important;align-items:center!important}[data-librememo-doc-topbar] *{padding-top:0!important;padding-bottom:0!important;margin-top:0!important;margin-bottom:0!important;min-height:0!important;box-sizing:border-box!important}[data-librememo-doc-topbar]>div,[data-librememo-doc-topbar]>nav{height:100%!important;max-height:var(--lm-reader-row,24px)!important;align-items:center!important}[data-librememo-doc-topbar] h1,[data-librememo-doc-topbar] h2,[data-librememo-doc-topbar] h3,[data-librememo-doc-topbar] strong,[data-librememo-doc-topbar] [class*="title"]{font-size:calc(13 * var(--lm-font-reader,1px))!important;line-height:calc(22 * var(--lm-font-reader,1px))!important;white-space:nowrap!important}[data-librememo-doc-topbar] button,[data-librememo-doc-topbar] [role="button"],[data-librememo-doc-topbar] input{height:var(--lm-reader-control,20px)!important;min-height:var(--lm-reader-control,20px)!important;max-height:var(--lm-reader-control,20px)!important;padding-top:0!important;padding-bottom:0!important;font-size:calc(12 * var(--lm-font-reader,1px))!important;line-height:calc(18 * var(--lm-font-reader,1px))!important;border-radius:4px!important;align-items:center!important;justify-content:center!important}[data-librememo-doc-topbar] select{height:var(--lm-reader-control,20px)!important;min-height:var(--lm-reader-control,20px)!important;max-height:var(--lm-reader-control,20px)!important;padding-top:0!important;padding-bottom:0!important;font-size:calc(12 * var(--lm-font-reader,1px))!important;line-height:calc(18 * var(--lm-font-reader,1px))!important;border-radius:4px!important}[data-librememo-doc-topbar] button:not(#reader-menu),[data-librememo-doc-topbar] [role="button"]:not(#reader-menu),[data-librememo-doc-topbar] input:not(#reader-menu){display:inline-flex!important}[data-librememo-doc-topbar] svg{width:14px!important;height:14px!important}`;
  }
  setupEditorTocVars(customVars = this.tocCustomVars, defaultWidth = this.tocDefaultWidth || TOC_DEFAULT) {
    const editorStyle = this.doc?.getElementById('librememo-editor-style');
    if (!editorStyle) return;
    if (customVars) this.tocCustomVars = customVars;
    const names = this.tocCustomVars?.length ? this.tocCustomVars : ['--toc-width', '--sidebar-width', '--nav-width'];
    const mapVars = names.map(name => `${name}:var(--librememo-toc-width)!important`).join(';');
    const freezeVars = [...names, '--librememo-toc-width'].map(name => `${name}:${defaultWidth}px!important`).join(';');
    const topNames = this.topbarCustomVars?.length ? this.topbarCustomVars : ['--header-height', '--topbar-height', '--header-h', '--topbar-h', '--navbar-height', '--toolbar-height'];
    const topVars = topNames.map(name => `${name}:var(--lm-reader-row,24px)!important`).join(';');
    editorStyle.textContent = this.baseEditorStyle() + `html[data-librememo-toc-active],html[data-librememo-toc-active] body,[data-librememo-sidebar-grid],[data-librememo-toc-sidebar],[data-librememo-toc-item],[data-librememo-toc-resizer-bound]{${mapVars}}html[data-librememo-toc-resizing] [data-librememo-toc-main]>:not([role="separator"]):not([data-librememo-toc-resizer-bound]){${freezeVars}}html[data-librememo-topbar-active],html[data-librememo-topbar-active] body,[data-librememo-doc-topbar],[data-librememo-doc-topbar-item]{${topVars}}`;
  }
  isTocSubContainerVisible(container, trigger = null, item = null) {
    if (!container) return false;
    if (container.hidden || container.getAttribute?.('aria-hidden') === 'true') return false;
    const inlineDisplay = container.style?.display;
    if (inlineDisplay === 'none' || container.style?.visibility === 'hidden' || container.style?.maxHeight === '0px' || container.style?.maxHeight === '0') return false;
    const cs = this.doc?.defaultView?.getComputedStyle?.(container);
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.maxHeight === '0px')) return false;
    const nodes = [container, trigger, item, container.previousElementSibling].filter(Boolean);
    for (const n of nodes) {
      if (n.classList?.contains('collapsed') || n.classList?.contains('closed') || n.classList?.contains('hidden') || n.classList?.contains('is-collapsed')) return false;
      if (n.getAttribute?.('aria-expanded') === 'false' || n.dataset?.open === 'false' || n.dataset?.expanded === 'false') return false;
    }
    for (const n of nodes) {
      if (n.classList?.contains('open') || n.classList?.contains('expanded') || n.classList?.contains('is-open')) return true;
      if (n.getAttribute?.('aria-expanded') === 'true' || n.dataset?.open === 'true' || n.dataset?.expanded === 'true') return true;
    }
    const headerNode = container.previousElementSibling || trigger;
    if (headerNode && !headerNode.contains?.(container) && !inlineDisplay) {
      const text = (headerNode.textContent || '').trim();
      if (/[▶▸]/.test(text) && !/[▼▾]/.test(text)) return false;
    }
    return true;
  }
  findTocSubContainer(target) {
    const el = target?.nodeType === 1 ? target : target?.parentElement;
    if (!el || el.closest?.('[data-librememo-ui]') || !this.isInsideTocOrTopbar(el) || this.topbarNode?.contains?.(el)) return null;
    if (el.closest?.('summary')) return null;
    const subSelector = 'ul, ol, [role="group"], .toc-children, .toc-sub, .toc-items, .toc-list, .sub-toc, .sub-list, .submenu, .tree-children, .children, .nav-children, .chapter-items, .section-items, [data-toc-children], [data-children]';
    const itemSelector = 'li, [role="treeitem"], .toc-item, .toc-group, .toc-section, .toc-node, .nav-item, .nav-group, .tree-node, .tree-item, [data-toc-group], [data-toc-item]';
    const triggerSelector = 'button, a, [role="button"], [aria-expanded], [aria-controls], [data-target], [data-toggle], .toc-header, .toc-title, .toc-toggle, .toc-cat, .group-header, .section-header, .folder';
    const item = el.closest?.(itemSelector);
    const trigger = el.closest?.(triggerSelector);
    for (const node of [trigger, el, item]) {
      if (!node?.getAttribute) continue;
      const ref = node.getAttribute('aria-controls') || node.getAttribute('data-target') || node.getAttribute('data-controls') || node.dataset?.target || node.dataset?.controls;
      if (ref) {
        const cleanId = ref.replace(/^#/, '');
        const controlled = this.doc.getElementById(cleanId) || (ref.startsWith('#') || ref.startsWith('.') ? this.doc.querySelector(ref) : null);
        if (controlled && controlled !== el && !controlled.contains?.(el) && this.isInsideTocOrTopbar(controlled)) return controlled;
      }
    }
    const link = el.closest?.('a[href]');
    if (link) {
      const href = (link.getAttribute('href') || '').trim();
      if (href.startsWith('#') && href.length > 1) {
        let id; try { id = decodeURIComponent(href.slice(1)); } catch { id = href.slice(1); }
        const hashTarget = id ? this.doc.getElementById(id) : null;
        if (hashTarget && hashTarget !== el && !hashTarget.contains?.(el) && this.isInsideTocOrTopbar(hashTarget) && hashTarget.matches?.('ul, ol, div, section, [role="group"]')) {
          return hashTarget;
        }
      }
    }
    if (item) {
      for (const child of item.children || []) {
        if (child === el || child.contains?.(el)) continue;
        if (child.matches?.(subSelector) || ((child.localName === 'div' || child.localName === 'section') && child.querySelector?.('a[href], button, [data-page], [data-target], li'))) {
          return child;
        }
      }
    }
    const row = trigger || el.closest?.('div, p, h1, h2, h3, h4, h5, h6, li, a, button');
    for (const start of [row, trigger, el]) {
      if (!start) continue;
      let cur = start;
      for (let depth = 0; depth < 2 && cur && this.isInsideTocOrTopbar(cur); depth++) {
        if (cur === this.tocResize?.sidebar || cur.hasAttribute?.('data-librememo-toc-sidebar')) break;
        const next = cur.nextElementSibling;
        if (next && next !== el && !next.contains?.(el)) {
          const tag = next.localName || '';
          const curText = (cur.textContent || '').trim();
          const nextText = (next.textContent || '').trim();
          if (
            next.matches?.(subSelector) ||
            ((tag === 'div' || tag === 'section') && (
              !this.isTocSubContainerVisible(next, cur, item) ||
              next.classList?.contains('open') ||
              next.classList?.contains('expanded') ||
              next.classList?.contains('collapsed') ||
              next.classList?.contains('closed') ||
              (/[▶▸▼▾]/.test(curText) && !/^[▶▸▼▾]/.test(nextText) && next.querySelector?.('a, button, div, span, li'))
            ))
          ) {
            return next;
          }
        }
        if (cur === item || /^(?:li|ul|ol|nav|aside)$/i.test(cur.localName || '')) break;
        cur = cur.parentElement;
      }
    }
    return null;
  }
  captureTocClickState(target) {
    const el = target?.nodeType === 1 ? target : target?.parentElement;
    if (!el) return null;
    const summary = el.closest?.('summary');
    const details = summary ? (summary.parentElement?.localName === 'details' ? summary.parentElement : summary.closest?.('details')) : null;
    const container = details ? null : this.findTocSubContainer(el);
    return {
      details,
      detailsOpen: details ? Boolean(details.open || details.hasAttribute?.('open')) : null,
      container,
      containerVisible: container ? this.isTocSubContainerVisible(container, el) : null
    };
  }
  toggleTocSubContainer(target, container, forceOpen) {
    if (!container) return false;
    const el = target?.nodeType === 1 ? target : target?.parentElement;
    const item = el?.closest?.('li, [role="treeitem"], .toc-item, .toc-group, .toc-section, .toc-node, .nav-item, .nav-group, .tree-node, .tree-item, [data-toc-group], [data-toc-item]') || container.parentElement;
    const trigger = el?.closest?.('button, a, [role="button"], [aria-expanded], [aria-controls], [data-target], [data-toggle], .toc-header, .toc-title, .toc-toggle, .toc-cat, .group-header, .section-header, .folder, div, p, h1, h2, h3, h4, h5, h6') || el;
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : !this.isTocSubContainerVisible(container, trigger, item);
    if (shouldOpen) {
      container.hidden = false;
      container.removeAttribute?.('hidden');
      if (container.hasAttribute?.('aria-hidden')) container.setAttribute('aria-hidden', 'false');
      container.classList?.remove('collapsed', 'closed', 'hidden', 'is-collapsed');
      container.classList?.add('open', 'expanded', 'is-open');
      container.style?.setProperty?.('display', 'block', 'important');
      const cs = this.doc?.defaultView?.getComputedStyle?.(container);
      if (cs?.visibility === 'hidden' || container.style?.visibility === 'hidden') container.style?.setProperty?.('visibility', 'visible', 'important');
      if (cs?.maxHeight === '0px' || container.style?.maxHeight === '0px' || container.style?.maxHeight === '0') container.style?.setProperty?.('max-height', 'none', 'important');
      if (cs?.opacity === '0' || container.style?.opacity === '0') container.style?.setProperty?.('opacity', '1', 'important');
    } else {
      container.hidden = true;
      if (container.hasAttribute?.('aria-hidden')) container.setAttribute('aria-hidden', 'true');
      container.classList?.remove('open', 'expanded', 'is-open', 'active');
      container.classList?.add('collapsed', 'closed');
      container.style?.setProperty?.('display', 'none', 'important');
    }
    const headerNode = (container.previousElementSibling && !container.previousElementSibling.contains?.(container)) ? container.previousElementSibling : trigger;
    for (const node of [trigger, headerNode, item]) {
      if (!node || node === container || node === this.tocResize?.sidebar) continue;
      if (node.hasAttribute?.('aria-expanded') || node === trigger || node === headerNode) {
        node.setAttribute?.('aria-expanded', shouldOpen ? 'true' : 'false');
      }
      if (node.dataset && ('open' in node.dataset || 'expanded' in node.dataset || node === trigger || node === headerNode)) {
        node.dataset.open = shouldOpen ? 'true' : 'false';
      }
      node.classList?.toggle('open', shouldOpen);
      node.classList?.toggle('expanded', shouldOpen);
      node.classList?.toggle('is-open', shouldOpen);
      node.classList?.toggle('collapsed', !shouldOpen);
      node.classList?.toggle('closed', !shouldOpen);
    }
    if (headerNode && !headerNode.contains?.(container)) {
      const stack = [...(headerNode.childNodes || [])];
      while (stack.length) {
        const node = stack.shift();
        if (node.nodeType === 3) {
          const val = node.nodeValue || '';
          if (shouldOpen && /[▶▸]/.test(val)) {
            node.nodeValue = val.replace(/▶/g, '▼').replace(/▸/g, '▾');
            break;
          } else if (!shouldOpen && /[▼▾]/.test(val)) {
            node.nodeValue = val.replace(/▼/g, '▶').replace(/▾/g, '▸');
            break;
          }
        } else if (node.childNodes?.length && node !== container) {
          stack.unshift(...node.childNodes);
        }
      }
    }
    return true;
  }
  startDynamicObserver() {
    if (!this.metadata?.execution?.allowScripts || this.dynamicObserver) return;
    this.dynamicAnchor = 0;
    this.dynamicRoots = new Set([this.doc.body]);
    const MO = this.doc.defaultView?.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
    if (MO) {
      this.dynamicObserver = new MO(records => {
        if (this.tocDrag) return;
        const editor = node => (node.nodeType===3?node.parentElement:node)?.closest?.('#'+LAYER_ID+',#librememo-annotation-style,#librememo-editor-style,[data-librememo-ui],[data-librememo-mark],[data-librememo-search]');
        let changed=false;
        for(const record of records){
          if(editor(record.target))continue;
          const nodes=record.type==='characterData'?[record.target]:[...record.addedNodes,...record.removedNodes];
          if(nodes.some(node=>!editor(node))){
            changed=true;
            this.dynamicRoots.add(record.target.nodeType===1?record.target:record.target.parentElement);
          }
        }
        if(changed)this.scheduleDynamicRefresh();
      });
      this.observeDynamicDocument();
      this.scheduleDynamicRefresh();
    }
  }
  startFontObserver() {
    // PDF page boxes and their explicit scale are owned by PdfReader. Watching
    // raster publication as source font edits can cancel an annotation drag.
    if(this.pdf)return;
    if (this.fontObserver) return;
    const win = this.doc.defaultView;
    if (!win?.MutationObserver || !win.requestAnimationFrame) return;
    // A source reader can change a root CSS variable while its fixed-size
    // body/scroller never resizes. Coalesce those changes without rescanning text.
    const rootStyle=()=>String(this.doc.documentElement.getAttribute('style')||'').replace(/--librememo-reader-(?:ui-(?:scale|width|left)|sidebar-left)\s*:[^;]*;?/gi,'').trim();this.fontRootStyle=rootStyle();
    this.fontObserver = new win.MutationObserver(records => {
      if (this.disposed || this.preparing || this.tocDrag || this.fontFrame || !this.metadata.annotations.some(a => a.type === 'pen')) return;
      if (!records.some(record => {
        if(record.target===this.doc.documentElement&&record.attributeName==='style'){const value=rootStyle();if(value===this.fontRootStyle)return false;this.fontRootStyle=value;}
        return !record.target.closest?.('#'+LAYER_ID+',#librememo-editor-style,#librememo-annotation-style,[data-librememo-ui],[data-librememo-mark],[data-librememo-search]');
      })) return;
      this.fontFrame = win.requestAnimationFrame(() => {
        this.fontFrame = null;
        if (this.disposed || this.host?.hidden || this.tocDrag) return;
        this.measure(); this.renderDrawingLayer();
      });
    });
    this.fontObserver.observe(this.doc.documentElement, {subtree:true,attributes:true,attributeFilter:['style','class']});
  }
  bind({deferDynamicObserver = false} = {}) {
    let editorStyle = this.doc.getElementById('librememo-editor-style');
    if (!editorStyle) {
      editorStyle = this.doc.createElement('style');
      editorStyle.id = 'librememo-editor-style';
      editorStyle.textContent = this.baseEditorStyle();
      (this.doc.head || this.doc.documentElement).append(editorStyle);
    }
    this.doc.documentElement.toggleAttribute('data-librememo-text-marking',TEXT_TOOLS.includes(this.tool));
    this.setupDocumentTocResize();
    if (this.bound) {
      if (!deferDynamicObserver) this.startDynamicObserver();
      return;
    }
    this.bound = true;
    // Clipboard/drop events inside the document iframe do not bubble to the app.
    this.doc.addEventListener('paste',event=>this.callbacks.onPaste?.(event));
    this.doc.addEventListener('dragover',event=>{if([...event.dataTransfer?.types||[]].includes('Files'))event.preventDefault();});
    this.doc.addEventListener('drop',event=>this.callbacks.onDrop?.(event));
    this.startFontObserver();
    this.watchForInnerPane();
    this.doc.addEventListener('wheel', event => { if(this.pager?.wheel(event))return; this.forwardWheel(event); }, {capture:true,passive:false});
    this.doc.addEventListener('touchstart', event => this.pager?.touchStart(event), {capture:true,passive:true});
    this.doc.addEventListener('touchend', event => this.pager?.touchEnd(event), {capture:true,passive:true});
    this.doc.addEventListener('click', event => this.pager?.click(event));
    this.doc.addEventListener('touchstart', event => { this.dismissMobileSidebar(event, event.touches?.[0]?.target || event.target); this.startTouchScroll(event); }, {capture:true,passive:false});
    this.doc.addEventListener('touchmove', event => this.moveTouchScroll(event), {capture:true,passive:false});
    this.doc.addEventListener('touchend', event => this.endTouchScroll(event), true);
    this.doc.addEventListener('touchcancel', event => this.endTouchScroll(event), true);
    this.doc.addEventListener('pointerdown', event => { const activeEdit=this.doc.activeElement; if(activeEdit?.matches?.('[data-outline-edit-input]')&&!activeEdit.contains(event.target))activeEdit.blur(); if(this.startTocResize(event))return; if(this.startMiddleScroll(event))return;this.stopMiddleScroll();this.callbacks.onSelectionDismiss?.(); this.dismissMobileSidebar(event); this.pointerDown(event); }, true);
    this.doc.addEventListener('mousedown', event => { if(this.startTocResize(event))return;this.selectSentenceAtClick(event); }, true);
    this.doc.addEventListener('dragstart', event => { if(this.annotationDrag||this.tocDrag||this.isTocResizeTarget(event))event.preventDefault(); }, true);
    this.doc.addEventListener('pointermove', event => { if(this.tocDrag)return; if(this.moveMiddleScroll(event))return;this.pointerMove(event); }, true);
    this.doc.addEventListener('pointerup', event => { if(this.tocDrag)return; if(this.endMiddleScroll(event))return;this.pointerUp(event); }, true);
    this.doc.addEventListener('pointercancel', event => this.pointerCancel(event), true);
    // Touch starts with implicit capture on the mark. Moving capture to the
    // document root also releases that mark; only losing our own capture cancels.
    this.doc.addEventListener('lostpointercapture', event => {
      if(event.target!==this.doc.documentElement)return;
      if(this.gesture?.pointerId===event.pointerId&&event.target.hasPointerCapture?.(event.pointerId))return;
      this.pointerCancel(event);
    });
    this.doc.defaultView?.addEventListener?.('blur',()=>{this.cancelTextMarkGesture();this.cancelAnnotationDrag();this.cancelDrawingGesture();});
    this.doc.addEventListener('auxclick', event => {if(event.button===1&&!event.target.closest?.('a,button,input,textarea,select,[contenteditable]'))event.preventDefault();}, true);
    this.doc.addEventListener('selectionchange', () => this.captureTextSelection());
    this.doc.addEventListener('keydown', event => {if(event.target?.closest?.('[data-outline-edit-input]'))return;if(event.key==='Escape'&&this.textMarkGesture){this.cancelTextMarkGesture();event.preventDefault();event.stopPropagation();return;}if(event.key==='Escape'&&this.annotationDrag){this.cancelAnnotationDrag();event.preventDefault();event.stopPropagation();return;}if(this.handleTocKeydown(event))return; if(event.key==='Escape'&&this.middleScroll){this.stopMiddleScroll();event.preventDefault();return;}this.callbacks.onKey?.(event);}, true);
    this.doc.addEventListener('dblclick', event => {if(this.handleTocDblClick(event))return; this.focusDocument(event);}, true);
    this.viewport.addEventListener('dblclick', event => this.focusDocument(event));
    // Touch browsers do not reliably turn a double tap into dblclick.
    for (const root of [this.doc, this.viewport]) {
      root.addEventListener('touchstart', event => this.trackFocusTap(event, 'start'), {capture:true,passive:true});
      root.addEventListener('touchmove', event => this.trackFocusTap(event, 'move'), {capture:true,passive:true});
      root.addEventListener('touchend', event => this.trackFocusTap(event, 'end'), {capture:true,passive:false});
      root.addEventListener('touchcancel', () => {this.focusTap = null; this.lastFocusTap = null;}, {capture:true,passive:true});
    }
    this.viewport.addEventListener('scroll',()=>this.updateReadingControls(),{passive:true});
    // Whatever a press sets off, the frame of the document stays where it is. The listeners below take care of every link that
    // they can see, but a closed shadow tree and the copies that <use> makes hide theirs.
    const navigation = this.doc.defaultView?.navigation;
    navigation?.addEventListener('navigate', event => { if (!event.destination.sameDocument) event.preventDefault(); });
    this.doc.addEventListener('pointerdown', event => { this.pressStart = event.pointerType === 'touch' ? null : {x: event.screenX, y: event.screenY}; }, true);
    this.doc.addEventListener('click', event => {
      if(this.showEbookNote(event))return;
      if(this.suppressAnnotationClick&&event.detail!==0&&performance.now()<this.suppressAnnotationClick){this.suppressAnnotationClick=0;event.preventDefault();event.stopImmediatePropagation();return;}
      const target = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
      if(target?.closest?.('[data-outline-edit-input]')){event.stopPropagation();return;}
      this.lastTocClickState = this.captureTocClickState(target);
      if (this.tocResizeJustEnded || this.isTocResizerNode(target)) { this.tocResizeJustEnded = false; event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.(); return; }
      const annotationId = this.annotationIdAt(target);
      if (annotationId && this.tool === 'select') { event.preventDefault(); event.stopPropagation(); this.selectedId = annotationId; this.callbacks.onSelect?.(this.selectedId); return; }
      const link = this.linkAt(event);this.pressedAt = target;
      // Dragging over the words of a link marks them, and at the end of it the browser reports a click. Nobody pressed the link.
      if (link && event.detail !== 0 && this.pressStart && Math.hypot(event.screenX - this.pressStart.x, event.screenY - this.pressStart.y) >= 4 && (this.tool !== 'select' || String(this.doc.getSelection?.() || '').trim())) { event.preventDefault(); event.stopImmediatePropagation(); return; }
      // A picture in a link is part of the link.
      if (!link && this.tool === 'select' && !event.defaultPrevented && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !String(this.doc.getSelection?.() || '').trim()) {
        const figure = zoomableFigureAt(target);
        if (figure) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation?.();
          openImageLightbox(figure, { ownerDoc: this.host?.ownerDocument || this.doc });
          return;
        }
      }
      if (this.tocStrip) {
        const btn = target?.closest?.('button,[role="button"]');
        if (btn && !this.tocResize?.sidebar?.contains?.(btn)) {
          const info = `${btn.id || ''} ${typeof btn.className === 'string' ? btn.className : ''} ${btn.getAttribute?.('title') || ''} ${btn.getAttribute?.('aria-label') || ''} ${btn.getAttribute?.('aria-controls') || ''} ${btn.textContent || ''}`;
          if (/목차|차례|\btoc\b|sidebar|사이드바/i.test(info)) {
            this.applyTocWidth(Math.max(TOC_STRIP_SNAP*this.sidebarUnit(), this.tocExpandedWidth || this.tocDefaultWidth || TOC_DEFAULT), {persist: true, snapStrip: true});
            this.syncAfterTocResize();
          }
        }
      }
      if (!link) return;
      const href = linkAddress(link);
      if (!href || href.startsWith('#') || (this.metadata.execution?.allowScripts && /^javascript:/i.test(href))) return;
      event.preventDefault();
      if (this.tool !== 'select' && !this.isInsideTocOrTopbar(target)) return;
      let hash = '';
      if (this.metadata.source) { try { const current = new URL(this.metadata.source); const dest = new URL(href); if (current.origin === dest.origin && current.pathname === dest.pathname && current.search === dest.search) hash = dest.hash; } catch { /* non-web links aren't opened by the app */ } }
      if (hash && hash.length > 1) this.jumpToHash(hash);
      else if (/^https?:/i.test(href)) this.callbacks.onLink?.(href);
    }, true);
    this.doc.addEventListener('click', event => {
      const stateBefore = this.lastTocClickState;
      this.lastTocClickState = null;
      const pagePrevented = event.defaultPrevented;
      const target = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
      if (!target) return;
      const summary = target.closest?.('summary');
      const details = summary ? (summary.parentElement?.localName === 'details' ? summary.parentElement : summary.closest?.('details')) : null;
      const link = this.linkAt(event);
      const href = link ? linkAddress(link) : '';
      // No address may be followed by the browser. An empty one means the page itself, and in a web archive or in pasted text
      // even "#part" means the page of the app. A copy made by <use> hides its link, and Safari does not ask before it follows
      // an empty address in one (an older Safari never asks), so such a press sets off nothing there.
      if (link || target.localName === 'use' && (!navigation || needsListeningFrame()) && !target.closest('label,button,summary')) event.preventDefault();
      const container = details ? null : ((stateBefore?.container?.isConnected ? stateBefore.container : null) || this.findTocSubContainer(target));
      if (link && !target.closest?.('[data-librememo-ui]') && href.startsWith('#') && !pagePrevented) {
        // A link in a shadow tree lies where the element with that tree lies, which is the target here.
        const inBar = this.isInsideTocOrTopbar(target);
        if (href === '#' ? this.leadsUp(target) : container == null || this.hashTarget(href) !== container) { if (this.tool === 'select' || inBar) this.jumpToHash(href); }
      }
      if (details && summary && !target.closest?.('input,select,textarea')) {
        const isOpenNow = Boolean(details.open || details.hasAttribute?.('open'));
        const wasOpen = stateBefore?.details === details ? stateBefore.detailsOpen : isOpenNow;
        if (isOpenNow === wasOpen && (!pagePrevented || (this.runtime && this.isInsideTocOrTopbar(summary)))) {
          event.preventDefault();
          const nextOpen = !wasOpen;
          details.open = nextOpen;
          details.toggleAttribute?.('open', nextOpen);
        } else {
          event.preventDefault();
          details.open = isOpenNow;
          details.toggleAttribute?.('open', isOpenNow);
        }
        if (details.open) {
          for (const child of details.children || []) {
            if (child !== summary && !this.isTocSubContainerVisible(child, summary, details)) {
              this.toggleTocSubContainer(summary, child, true);
            }
          }
        }
        return;
      }
      if (container) {
        const wasVisible = stateBefore && stateBefore.container === container ? stateBefore.containerVisible : this.isTocSubContainerVisible(container, target);
        const nowVisible = this.isTocSubContainerVisible(container, target);
        if (nowVisible === wasVisible) {
          this.toggleTocSubContainer(target, container, !wasVisible);
        }
      }
    }, false);
    (this.nativeScroll ? this.doc : this.viewport).addEventListener('scroll', event => {
      const target = event?.target;
      if (this.nativeScroll && target?.nodeType === 1 && target !== this.scrollHostEl && target !== this.doc.documentElement && !this.isInsideTocOrTopbar(target) && !/^(?:pre|code|table|ul|ol|nav|aside)$/i.test(target.localName || '') && target.scrollTop > 0 && (!this.scrollHostEl || target === this.doc.body || target.contains?.(this.scrollHostEl)) && (target === this.doc.body || target.clientWidth >= 160 && target.clientHeight >= 100 && this.leadsPage(target))) {
        this.scrollHostEl = target; this.renderDrawingLayer();
      }
      // A table that moves sideways has no layer of its own, which would cut off a circle around its last row. The strokes on it
      // are laid on their cells again instead.
      const inside = target?.nodeType === 1 && !this.layingAgain && target !== this.layer?.parentNode && !this.boxLayers?.has(target) ? this.metadata.annotations.filter(a => target.contains(this.laidDrawings?.get(a)?.element || null)) : [];
      if (inside.length) {
        this.layingAgain = true;
        this.doc.defaultView.requestAnimationFrame(() => {this.layingAgain = false; if (!this.gesture && !this.annotationDrag) this.renderDrawingLayer(new Set(inside));});
      }
      this.pager?.scrolled();this.scheduleReadingProgress();
      clearTimeout(this.positionTimer);
      this.positionTimer = setTimeout(() => {
        this.positionTimer = 0;
        if (this.disposed) return;
        this.rememberPosition(); this.callbacks.onView?.();
      }, 250);
    }, {capture:true, passive:true});
    this.observedSizes = new WeakMap();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(entries => {
        if (this.disposed || this.host?.hidden || this.tocDrag) return;
        let changed = false;
        for (const entry of entries) {
          const rect = entry?.contentRect;
          const size = rect && [Math.round(rect.width), Math.round(rect.height)].join(':');
          if (size && size !== this.observedSizes.get(entry.target)) {
            this.observedSizes.set(entry.target, size);
            changed = true;
          }
        }
        if (!changed) return;
        this.measure(); this.renderDrawingLayer();
      });
      this.resizeObserver.observe(this.doc.body);
      this.hostObserver = new ResizeObserver(() => {
        if(this.disposed || this.host?.hidden)return;
        const size=[this.viewport.clientWidth,this.viewport.clientHeight].join(':');
        if(size===this.hostSize)return;
        this.hostSize=size;
        this.resizeViewport();
      });
      if (this.viewport instanceof Element) this.hostObserver.observe(this.viewport);
    }
    this.doc.fonts?.ready?.then?.(() => { if (!this.disposed && !this.tocDrag) { this.measure(); this.renderDrawingLayer(); } });
    if (!deferDynamicObserver) this.startDynamicObserver();
  }
  storage() {
    try { return this.host?.ownerDocument?.defaultView?.localStorage || (typeof localStorage !== 'undefined' ? localStorage : null); } catch { return null; }
  }
  maxTocWidth() {
    if (this.tocDrag && Number.isFinite(this.tocDrag.maxWidth)) return this.tocDrag.maxWidth;
    if(this.callbacks?.sidebarMaxWidth)return this.callbacks.sidebarMaxWidth()*this.sidebarUnit();
    const docWidth = this.doc?.documentElement?.clientWidth || this.naturalWidth || 1100;
    return Math.max(8,Math.min(this.callbacks?.sidebarMaxWidth?.()||TOC_MAX,Math.max(120, Math.min(TOC_MAX, docWidth - 180))));
  }
  clampTocWidth(value, snapStrip = true) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return this.tocDefaultWidth || TOC_DEFAULT;
    const unit=this.sidebarUnit();
    if (numeric <= 24*unit || (snapStrip && numeric < TOC_STRIP_SNAP*unit)) return TOC_MIN*unit;
    return Math.max(TOC_MIN*unit, Math.min(this.maxTocWidth(), Math.round(numeric/unit)*unit));
  }
  gridTrackTokens(value) {
    const tokens = []; let current = '', depth = 0;
    for (const ch of String(value || '').trim()) {
      if (ch === '(') { depth++; current += ch; }
      else if (ch === ')') { depth = Math.max(0, depth - 1); current += ch; }
      else if (/\s/.test(ch) && depth === 0) { if (current) { tokens.push(current); current = ''; } }
      else current += ch;
    }
    if (current) tokens.push(current);
    return tokens.length >= 2 && !tokens.includes('none') ? tokens : [];
  }
  gridTracks(value) {
    const values = String(value || '').trim().split(/\s+/).filter(Boolean);
    if (values.length < 2 || values.some(v => !/^\d+(?:\.\d+)?px$/i.test(v))) return [];
    return values.map(v => Number.parseFloat(v));
  }
  gridTrackIndex(parent, item, tracks, layout) {
    const box = parent?.getBoundingClientRect?.(), cell = item?.getBoundingClientRect?.();
    if (!box?.width || !cell?.width) return -1;
    const left = box.left + (Number.parseFloat(layout.borderLeftWidth) || 0) + (Number.parseFloat(layout.paddingLeft) || 0);
    const right = (box.right ?? box.left + box.width) - (Number.parseFloat(layout.borderRightWidth) || 0) - (Number.parseFloat(layout.paddingRight) || 0);
    const gap = Number.parseFloat(layout.columnGap || layout.gap) || 0, x = cell.left + cell.width / 2;
    const rtl = String(layout.direction || '').toLowerCase() === 'rtl';
    let cursor = rtl ? right : left;
    for (let index = 0; index < tracks.length; index++) {
      const start = rtl ? cursor - tracks[index] : cursor, end = rtl ? cursor : cursor + tracks[index];
      if (x >= start - 2 && x <= end + 2) return index;
      cursor = rtl ? start - gap : end + gap;
    }
    return -1;
  }
  gridItem(parent, node) {
    for (let item = node; item && item !== parent; item = parentOf(item)) if (parentOf(item) === parent) return item;
    return null;
  }
  documentMainTrack(parent, sidebarItem, tracks, layout, resizerItem = null) {
    const candidates = [];
    for (const item of parent.children || []) {
      if (!item || item === sidebarItem || item === resizerItem || sidebarItem.contains?.(item) || item.contains?.(sidebarItem)) continue;
      const index = this.gridTrackIndex(parent, item, tracks, layout);
      if (index < 0) continue;
      const box = item.getBoundingClientRect?.() || {width: 0, height: 0};
      const isMainEl = item.matches?.('main,[role="main"]') || !!item.querySelector?.('main,[role="main"]');
      const isContentEl = !isMainEl && (item.matches?.('article,#main,#content,.page,.content') || !!item.querySelector?.('article,#main,#content'));
      const main = isMainEl ? 3 : isContentEl ? 2 : 1;
      candidates.push({index, score: main * 1e9 + Math.max(0, box.width) * Math.max(0, box.height)});
    }
    if (candidates.length) return candidates.sort((a, b) => b.score - a.score)[0].index;
    return -1;
  }
  detectTocCSSVariables() {
    const vars = new Set(['--toc-width', '--sidebar-width', '--nav-width', '--toc-w', '--sidebar-w']);
    for (const style of this.doc?.querySelectorAll?.('style') || []) {
      if (style.id?.startsWith('librememo-')) continue;
      const css = style.textContent || '';
      for (const match of css.matchAll(/--([a-z0-9_-]*(?:toc|sidebar|nav|aside)[a-z0-9_-]*(?:width|size|w|col)[a-z0-9_-]*)/gi)) vars.add('--' + match[1]);
      for (const match of css.matchAll(/grid-template-columns\s*:\s*var\(\s*(--[a-z0-9_-]+)/gi)) vars.add(match[1]);
    }
    return [...vars];
  }
  findDocumentTocParts() {
    if (!this.doc?.body) return null;
    const named = '.toc,#toc,.table-of-contents,#table-of-contents,.book-toc,#book-toc,.reader-toc,[data-toc],.toc-sidebar,#toc-sidebar,.toc-panel,#toc-panel,.toc-pane,#toc-pane'+(this.doc.querySelector('#reader-main,#reader-content')?',#reader-nav':'');
    const label = value => /목차|차례|table of contents|\btoc\b|contents/i.test(String(value || ''));
    const isMain = node => !!node?.closest?.('main,article,[role="main"]');
    const nodeName = node => `${node?.id || ''} ${typeof node?.className === 'string' ? node.className : ''} ${node?.getAttribute?.('role') || ''} ${node?.getAttribute?.('data-toc') || ''} ${node?.getAttribute?.('title') || ''} ${node?.getAttribute?.('aria-label') || ''}`;
    const isResizerNode = node => {
      if (!node || node.nodeType !== 1 || ['hr', 'main', 'article'].includes(node.localName)) return false;
      if (node.getAttribute('aria-orientation') === 'horizontal') return false;
      const info = nodeName(node);
      if (/목차\s*폭|사이드바\s*폭|toc[-_\s]*resiz|sidebar[-_\s]*resiz|resizer|splitter|sash/i.test(info)) return true;
      return node.getAttribute('role') === 'separator';
    };
    const explicitResizers = [...this.doc.querySelectorAll('[role="separator"],[title*="목차"],[aria-label*="목차"],[title*="사이드바"],[aria-label*="사이드바"],.toc-resizer,#toc-resizer,.sidebar-resizer,#sidebar-resizer,[class*="resiz"],[id*="resiz"],[class*="split"],[id*="split"],[data-toc-resizer]')].filter(node => !isMain(node) && isResizerNode(node));
    const navigation = node => !!node?.querySelector?.('a[href],ol,ul,li,details,summary,button,[role="list"],[role="tree"],input[type="search"],input[placeholder*="검색"]');
    const namedNode = node => node?.matches?.(named) || /(?:^|[\s_-])(toc|contents?|목차)(?:$|[\s_-])/i.test(nodeName(node));
    const titled = node => {
      if (!node) return false;
      if (label(node.getAttribute?.('aria-label')) || label(node.getAttribute?.('data-title')) || label(node.getAttribute?.('title'))) return true;
      return [...(node.querySelectorAll?.('h1,h2,h3,h4,h5,h6,header,strong,div,span,[role="heading"],[data-toc-title],[data-title]') || [])].some(h => (h.childNodes?.length <= 3 && label(h.textContent)) || label(h.getAttribute?.('aria-label')));
    };
    let sidebar = null, resizer = null;
    for (const candidate of explicitResizers) {
      const ancestor = candidate.parentElement?.closest?.(named + ',aside,nav,[role="navigation"],[role="complementary"],#sidebar,.sidebar');
      if (ancestor && !isMain(ancestor) && !ancestor.querySelector?.('main,[role="main"],article,#main,#content') && (namedNode(ancestor) || titled(ancestor) || navigation(ancestor))) {
        sidebar = ancestor; resizer = candidate; break;
      }
      const prev = candidate.previousElementSibling;
      if (prev && !isMain(prev) && (namedNode(prev) || titled(prev) || navigation(prev))) {
        const inner = !namedNode(prev) && !['aside', 'nav'].includes(prev.localName) && prev.children?.length === 1 && (namedNode(prev.firstElementChild) || titled(prev.firstElementChild)) ? prev.firstElementChild : prev;
        sidebar = inner; resizer = candidate; break;
      }
    }
    if (!sidebar) {
      const candidates = [...this.doc.querySelectorAll(named + ',aside,nav,[role="navigation"],[role="complementary"],#sidebar,.sidebar')];
      sidebar = candidates.find(node => !isMain(node) && !isResizerNode(node) && navigation(node) && (namedNode(node) || titled(node))) || null;
    }
    if (!sidebar) {
      const headings = [...this.doc.querySelectorAll('h1,h2,h3,h4,h5,h6,header,strong,div,span,[role="heading"],[data-toc-title],[data-title],[aria-label]')].filter(node => {
        const text = (node.childNodes?.length <= 3 ? node.textContent : '') || '';
        return /^\s*(?:목차|차례|table of contents|contents)\s*$/i.test(text) || label(node.getAttribute?.('aria-label')) || label(node.getAttribute?.('data-title'));
      });
      for (const heading of headings) {
        for (let node = heading.parentElement, depth = 0; node && node !== this.doc.body && depth < 6; node = node.parentElement, depth++) {
          if (isMain(node) || node.querySelector?.('main,[role="main"]')) break;
          if (explicitResizers.some(r => node.contains(r) && r !== node && !heading.parentElement?.contains(r) && node.children.length >= 2)) break;
          if (navigation(node) && (namedNode(node) || ['aside', 'nav', 'section'].includes(node.localName) || node.parentElement === this.doc.body || node.nextElementSibling)) {
            sidebar = node; break;
          }
        }
        if (sidebar) break;
      }
    }
    if (!sidebar) return null;
    if (!resizer) {
      const internal = explicitResizers.find(r => sidebar.contains(r));
      if (internal) resizer = internal;
      else {
        for (let item = sidebar, depth = 0; item && item !== this.doc.body && depth < 4; item = item.parentElement, depth++) {
          const next = item.nextElementSibling;
          if (next && isResizerNode(next)) { resizer = next; break; }
        }
      }
    }
    return {sidebar, resizer};
  }
  analyzeTocLayout(sidebar, resizer) {
    let layoutParent = null, layoutKind = 'block', sidebarItem = sidebar, resizerItem = null, mainItem = null;
    let initialTokens = [], sidebarTrackIndex = -1, mainTrackIndex = -1;
    for (let item = sidebar, depth = 0; item?.parentElement && item !== this.doc.body && depth < 10; item = item.parentElement, depth++) {
      if (item.matches?.('main,[role="main"],article,#main,#content') || item.querySelector?.('main,[role="main"],article,#main,#content')) break;
      if (resizer && item !== sidebar && item.contains(resizer) && !sidebar.contains(resizer)) break;
      const parent = item.parentElement;
      const style = this.doc.defaultView?.getComputedStyle?.(parent);
      const display = style?.display || '';
      if (/grid/.test(display)) {
        const tokens = this.gridTrackTokens(style.gridTemplateColumns);
        if (tokens.length >= 2) {
          layoutParent = parent; layoutKind = 'grid'; sidebarItem = item;
          resizerItem = resizer ? this.gridItem(parent, resizer) : null;
          if (resizerItem === sidebarItem) resizerItem = null;
          initialTokens = tokens;
          const numericTracks = this.gridTracks(style.gridTemplateColumns);
          const rtl = String(style.direction || '').toLowerCase() === 'rtl';
          if (numericTracks.length === tokens.length) {
            sidebarTrackIndex = this.gridTrackIndex(parent, sidebarItem, numericTracks, style);
            mainTrackIndex = this.documentMainTrack(parent, sidebarItem, numericTracks, style, resizerItem);
          }
          if (sidebarTrackIndex < 0) sidebarTrackIndex = rtl ? tokens.length - 1 : 0;
          if (mainTrackIndex < 0 || mainTrackIndex === sidebarTrackIndex) mainTrackIndex = rtl ? 0 : tokens.length - 1;
          mainItem = [...parent.children].find(c => c !== sidebarItem && c !== resizerItem) || null;
          break;
        }
      }
      if (/flex/.test(display) && !/^column/i.test(style.flexDirection || '') && !layoutParent && parent.children.length >= 2) {
        layoutParent = parent; layoutKind = 'flex'; sidebarItem = item;
        resizerItem = resizer ? this.gridItem(parent, resizer) : null;
        if (resizerItem === sidebarItem) resizerItem = null;
        mainItem = [...parent.children].find(c => c !== sidebarItem && c !== resizerItem) || null;
        break;
      }
    }
    const chain = [];
    for (let node = sidebar; node && node !== layoutParent && node !== this.doc.body; node = parentOf(node)) {
      chain.push(node);
      if (node === sidebarItem) break;
    }
    const rawMain = [...this.doc.querySelectorAll('main,[role="main"]')].filter(node => node !== sidebar && node !== sidebarItem && !node.contains(sidebar) && !sidebar.contains(node) && (!resizer || !node.contains(resizer)));
    const mainNodes = rawMain.length ? rawMain : (mainItem && (!resizer || !mainItem.contains(resizer)) ? [mainItem] : []);
    const sRect = (sidebarItem || sidebar).getBoundingClientRect?.();
    const rRect = resizer?.getBoundingClientRect?.();
    const resizerFollowsRightEdge = !!(resizer && sRect?.width > 0 && rRect && Math.abs((rRect.left + rRect.width / 2) - sRect.right) <= 24);
    const resizerEdgeOffset = resizerFollowsRightEdge ? Math.round(rRect.left - sRect.right) : 0;
    const rectWidth = sRect?.width || sidebar.getBoundingClientRect?.().width || 0;
    const styleWidth = Number.parseFloat(this.doc.defaultView?.getComputedStyle?.(sidebarItem)?.width) || Number.parseFloat(this.doc.defaultView?.getComputedStyle?.(sidebar)?.width) || (sidebarTrackIndex >= 0 ? Number.parseFloat(initialTokens[sidebarTrackIndex]) : 0) || 0;
    const defaultWidth = Math.round(rectWidth >= 48 ? rectWidth : styleWidth >= 48 ? styleWidth : TOC_DEFAULT);
    const customVars = this.detectTocCSSVariables();
    return {sidebar, resizer, layoutParent, layoutKind, sidebarItem, resizerItem, mainItem, chain, mainNodes, resizerFollowsRightEdge, resizerEdgeOffset, resizerLeftChecked: false, syncResizerLeft: false, initialTokens, sidebarTrackIndex, mainTrackIndex, defaultWidth, customVars};
  }
  detectTopbarCSSVariables() {
    const vars = new Set(['--header-height', '--topbar-height', '--header-h', '--topbar-h', '--navbar-height', '--toolbar-height', '--top-height', '--bar-height']);
    for (const style of this.doc?.querySelectorAll?.('style') || []) {
      if (style.id?.startsWith('librememo-')) continue;
      const css = style.textContent || '';
      for (const match of css.matchAll(/--([a-z0-9_-]*(?:header|topbar|top-bar|navbar|nav-bar|appbar|toolbar|banner)[a-z0-9_-]*(?:height|size|h|offset)[a-z0-9_-]*)/gi)) vars.add('--' + match[1]);
      for (const match of css.matchAll(/calc\(\s*100(?:d|s|l)?vh\s*-\s*var\(\s*(--[a-z0-9_-]+)/gi)) {
        if (!/(?:width|left|right|toc-w|sidebar-w|librememo)/i.test(match[1])) vars.add(match[1]);
      }
      for (const match of css.matchAll(/\btop\s*:\s*var\(\s*(--[a-z0-9_-]+)/gi)) {
        if (!/(?:width|left|right|toc-w|sidebar-w|librememo)/i.test(match[1])) vars.add(match[1]);
      }
    }
    return [...vars];
  }
  findDocumentTopbar() {
    if (!this.doc?.body) return null;
    const sidebar = this.tocResize?.sidebar || null;
    const sidebarItem = this.tocResize?.sidebarItem || sidebar;
    const layoutParent = this.tocResize?.layoutParent || null;
    const isMainOrToc = node => {
      if (!node || node.nodeType !== 1) return true;
      if (node.closest?.('main,article,[role="main"],#' + LAYER_ID + ',[data-librememo-ui]')) return true;
      if (node.querySelector?.('main,article,[role="main"]')) return true;
      if (sidebar && (node === sidebar || node === sidebarItem || sidebar.contains(node) || node.contains(sidebar))) return true;
      return false;
    };
    const explicitTopbar = '.topbar,#topbar,.top-bar,#top-bar,.book-header,#book-header,.reader-header,#reader-header,.doc-header,#doc-header,.app-header,#app-header,.navbar,#navbar,.nav-bar,#nav-bar,.toolbar,#toolbar,[role="toolbar"]';
    const hasControls = node => [...node.querySelectorAll('button,select,[role="button"],input[type="range"]')].some(control=>{
      if(control.closest('[data-librememo-ui]'))return false;
      if(control.hasAttribute('data-librememo-font-larger')||control.hasAttribute('data-librememo-font-smaller'))return true;
      const label=(control.textContent||'').trim(),description=[control.id,control.title,control.getAttribute('aria-label')].join(' ');
      return /^A\s*[+−–-]$/i.test(label)||/reader-(?:back|previous|next|smaller|larger|theme)|(?:이전|다음)\s*(?:절|장|쪽)|(?:글자|글씨|폰트)\s*(?:크게|작게)|화면\s*모드|font.?size|reading.?theme/i.test(description);
    });
    const isBarGeometry = node => {
      const rect = node.getBoundingClientRect?.();
      if (!rect || (rect.width === 0 && rect.height === 0)) return true;
      const scale=this.uiScale?this.zoom:1;return rect.height > 0 && rect.height*scale <= 110 && rect.top*scale <= 48;
    };
    const candidates = [
      ...this.doc.querySelectorAll(explicitTopbar + ',header,[role="banner"],.header,#header'),
      layoutParent?.previousElementSibling,
      sidebarItem?.previousElementSibling,
      this.doc.body.firstElementChild,
      this.doc.body.firstElementChild?.firstElementChild,
    ].filter(Boolean);
    const seen = new Set();
    for (const node of candidates) {
      if (seen.has(node)) continue;
      seen.add(node);
      if (isMainOrToc(node) || !isBarGeometry(node)) continue;
      const style=this.doc.defaultView?.getComputedStyle?.(node);
      if(node.closest('[hidden],[aria-hidden="true"]')||style?.display==='none'||style?.visibility==='hidden')continue;
      // A page header, site navigation or search form is content, not a reader.
      // Only an actual reading toolbar can replace the complete common row.
      if (hasControls(node)) return node;
    }
    return null;
  }
  setupDocumentTopbar() {
    if (this.disposed || !this.doc?.body) return null;
    const topbar = this.findDocumentTopbar();
    if (!topbar) { this.topbarNode = null; return null; }
    this.topbarNode = topbar;
    const cs = el => this.doc.defaultView?.getComputedStyle?.(el);
    const initialHeight = Math.round(topbar.getBoundingClientRect?.().height || Number.parseFloat(cs(topbar)?.height) || 0);
    this.topbarCustomVars = this.detectTopbarCSSVariables();
    this.doc.documentElement.setAttribute('data-librememo-topbar-active', '');
    topbar.setAttribute('data-librememo-doc-topbar', '');
    this.viewport?.style?.setProperty?.('padding-top', '0px');
    const topbarItem = topbar.parentElement && topbar.parentElement !== this.doc.body && topbar.parentElement.children?.length === 1 ? topbar.parentElement : topbar;
    if (topbarItem !== topbar) topbarItem.setAttribute('data-librememo-doc-topbar-item', '');
    const rowParent = topbarItem.parentElement;
    if (rowParent && rowParent.children?.length >= 2 && rowParent.firstElementChild === topbarItem) {
      const parentStyle = cs(rowParent);
      if (/grid/.test(parentStyle?.display || '')) {
        const rowTokens = this.gridTrackTokens(parentStyle.gridTemplateRows);
        if (rowTokens.length === 2) {
          rowParent.setAttribute('data-librememo-topbar-grid', '');
          rowParent.style?.setProperty?.('--librememo-topbar-grid-rows', 'var(--lm-reader-row,24px) minmax(0,1fr)');
        }
      }
    }
    this.setupEditorTocVars();
    if (initialHeight > 28) {
      const nearInitial = value => Math.abs((Number.parseFloat(value) || 0) - initialHeight) <= 4;
      for (const padTarget of [this.doc.body, this.tocResize?.layoutParent, rowParent].filter(Boolean)) {
        if (nearInitial(cs(padTarget)?.paddingTop)) padTarget.setAttribute('data-librememo-topbar-pad', '');
      }
      for (const offsetTarget of [this.tocResize?.layoutParent, this.tocResize?.sidebarItem, this.tocResize?.sidebar, this.tocResize?.resizer].filter(Boolean)) {
        const st = cs(offsetTarget);
        if (/^(?:fixed|sticky|absolute)$/i.test(st?.position || '') && nearInitial(st?.top)) offsetTarget.setAttribute('data-librememo-topbar-offset', '');
      }
    }
    return topbar;
  }
  setupReadingControls() {
    if(this.disposed||this.preparing||!this.host?.ownerDocument)return;
    applyUIFontStyle(this.doc,this.callbacks?.uiFontStyle?.() || '');
    const topbar=this.findDocumentTopbar();
    if(topbar&&topbar!==this.topbarNode)this.setupDocumentTopbar();
    if(!topbar)this.topbarNode=null;
    // Imported HTML supplies content and layout, never a second TTS engine.
    const target=topbar?(topbar.querySelector('.controls,.toolbar-actions,.reader-actions')||topbar):this.host;
    const doc=target.ownerDocument;
    this.readingHeadingNodes=null;
    if(topbar)for(const id of ['librememo-reading-font-style','librememo-reading-theme-style'])this.doc.getElementById(id)?.remove();
    if(!this.readingControls||this.readingControls.ownerDocument!==doc){
      this.readingControls?.remove();this.speechControls?.remove();this.fontControl?.remove();
      const group=label=>{
        const node=doc.createElement('div');node.className='librememo-reading-controls';
        node.style.position='relative';node.style.zIndex='1';
        node.setAttribute('data-librememo-ui','');node.setAttribute('data-librememo-reading-controls','');
        node.setAttribute('role','toolbar');node.setAttribute('aria-label',label);return node;
      };
      const button=(action,label,text,run)=>{
        const node=doc.createElement('button');node.type='button';node.dataset.action=action;node.title=label;node.setAttribute('aria-label',label);node.textContent=text;
        node.onpointerdown=event=>{if(event.pointerType==='mouse')event.preventDefault();};
        node.onclick=()=>run?run():this.callbacks.onReadingAction?.(action,node);return node;
      };
      const font=doc.createElement('select');font.setAttribute('aria-label',t('글꼴'));font.title=t('글꼴 종류');font.dataset.readingFont='';font.setAttribute('data-librememo-ui','');font.setAttribute('data-librememo-reading-font','');
      for(const [value,label] of READING_FONTS){const option=doc.createElement('option');option.value=value;option.textContent=label;font.append(option);}
      font.onchange=()=>this.setReadingFontFamily(font.value);
      this.fontControl=font;
      const controls=group(t('읽기 도구'));
      this.zoomControl=button('zoom',t('확대 / 축소'),'');this.zoomControl.setAttribute('aria-haspopup','dialog');
      this.speechControl=button('speak',t('소리내어 읽기 (TTS 툴바)'),'');this.speechControl.innerHTML=icon('speaker',14);
      this.speechControls=group(t('소리내어 읽기'));this.speechControls.append(this.speechControl);
      controls.append(this.zoomControl);
      this.plainReadingButtons=null;
      if(!topbar){
        // Copy the book's reader-head structure; source HTML keeps its own bar.
        controls.classList.add('reader-head','librememo-source-toolbar');
        controls.style.removeProperty('position');
        const menu=button('toggle-sidebar',t('목차'),'☰',()=>{this.callbacks.onReadingAction?.('toggle-sidebar',menu);this.updateReadingControls();});menu.setAttribute('aria-controls','sidebar');
        const title=doc.createElement('span');title.className='reader-title';title.textContent=this.metadata.title||this.doc.title;title.title=title.textContent;
        const back=button('reading-back',t('뒤로'),'↶',()=>this.back());
        const previous=button('previous-heading',t('이전 절'),'‹',()=>this.moveReadingHeading(-1));
        const next=button('next-heading',t('다음 절'),'›',()=>this.moveReadingHeading(1));
        const position=doc.createElement('span');position.className='reader-position';position.setAttribute('aria-label',t('현재 제목 위치'));
        const larger=button('font-larger',t('글씨 크게'),'+',()=>this.setReadingFontScale(this.readingFontScale()*1.1));
        const reset=button('font-reset',t('글씨 기본 크기'),'A',()=>this.resetReadingFontSize());
        const smaller=button('font-smaller',t('글씨 작게'),'−',()=>this.setReadingFontScale(this.readingFontScale()/1.1));
        const layout=button('reading-layout',t('보기 설정 · 저장한 설정, 여백, 쪽 넘김'),'▤',()=>toggleReadingLayoutPanel(this,layout));layout.setAttribute('aria-haspopup','dialog');
        const progress=doc.createElement('span');progress.className='reader-position reader-progress';progress.setAttribute('aria-label',t('읽은 위치'));
        const theme=doc.createElement('select');theme.setAttribute('aria-label',t('화면 모드'));theme.dataset.readingTheme='';
        for(const [value,label] of [['system',t('시스템')],['light',t('밝게')],['sepia',t('세피아')],['dark',t('어둡게')]]){const option=doc.createElement('option');option.value=value;option.textContent=label;theme.append(option);}
        theme.onchange=()=>this.setReadingTheme(theme.value);
        this.plainReadingButtons={menu,title,back,previous,next,position,larger,reset,smaller,theme,font,layout,progress};
        controls.replaceChildren(menu,title,back,previous,next,position,progress,this.speechControl,larger,reset,smaller,theme,font,layout,this.zoomControl);
      }
      this.readingControls=controls;
    }
    if(topbar){
      if(!doc.getElementById('librememo-reading-controls-style')){
        const style=doc.createElement('style');style.id='librememo-reading-controls-style';style.textContent=this.readingControlsStyle();doc.head.append(style);
      }
      if(this.readingControls.parentElement!==target)target.append(this.readingControls);
      const sourceFontSelect=[...topbar.querySelectorAll('select[data-reading-font],#reader-font')].find(node=>!node.closest('[data-librememo-ui]'));
      if(!sourceFontSelect&&this.fontControl&&(this.fontControl.parentElement!==target||this.fontControl.nextSibling!==this.readingControls)){
        target.insertBefore(this.fontControl,this.readingControls);
      }
      // Keep the speaker before the font group, including books with nested controls.
      const firstFont=this.setupSourceFontControls(topbar)?.larger||[...topbar.querySelectorAll('button,[role="button"]')].find(node=>!node.closest('[data-librememo-ui]')&&(
        node.hasAttribute('data-librememo-font-larger')||/^A[−–-]$/i.test(node.textContent.replace(/\s+/g,''))||/^(?:글자|글씨|폰트)\s*(?:작게|줄이기|축소)$/.test(node.getAttribute('aria-label')||node.title||'')
      ));
      const parent=firstFont?.parentElement||target;
      const before=firstFont||[...target.children].find(node=>!node.hasAttribute('data-librememo-reading-controls')&&!node.hasAttribute('data-librememo-reading-font'))||this.fontControl||this.readingControls;
      if(this.speechControls.parentElement!==parent||this.speechControls.nextSibling!==before)parent.insertBefore(this.speechControls,before);
      this.setupSourceThemeControls(topbar);
      this.applySourceReadingFont();
    }else{
      this.doc?.getElementById?.('librememo-source-font-style')?.remove();
      this.doc?.documentElement?.removeAttribute?.('data-librememo-theme');
      this.applyReadingFont();
      this.applyReadingTheme();
      if(this.readingControls.parentElement!==this.host)this.host.prepend(this.readingControls);
    }
    const group=topbar&&target!==topbar?target:null;
    if(this.readingControlsGroup!==group){
      this.readingControlsGroup?.removeAttribute('data-librememo-reading-controls-group');this.readingControlsGroup?.style.removeProperty('--librememo-controls-shift');
      this.readingControlsGroup=group;group?.setAttribute('data-librememo-reading-controls-group','');
    }
    this.host.classList.toggle('reader-controls-row',!topbar);
    this.updateReadingControls();
  }
  readingControlsStyle() {
    const backLightIcon="url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%231f2328' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4.5 14.5a8 8 0 0 1 15 0'/%3E%3Cpath d='M4.5 9.5v5h5'/%3E%3C/svg%3E\")";
    const backDarkIcon="url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23e8eaf0' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4.5 14.5a8 8 0 0 1 15 0'/%3E%3Cpath d='M4.5 9.5v5h5'/%3E%3C/svg%3E\")";
    const sunIcon="url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%231f2328' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='4'/%3E%3Cpath d='M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41'/%3E%3C/svg%3E\")";
    const moonIcon="url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23e8eaf0' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'/%3E%3C/svg%3E\")";
    return `[data-librememo-doc-topbar]{--reader-back-icon:${backLightIcon};--reader-theme-icon:${sunIcon}}@media(prefers-color-scheme:dark){:root:not([data-theme=light]):not([data-librememo-theme=light]) [data-librememo-doc-topbar]:not([data-theme=light]):not([data-librememo-theme=light]){--reader-back-icon:${backDarkIcon};--reader-theme-icon:${moonIcon}}}:root[data-theme=dark]:not([data-librememo-theme=light]) [data-librememo-doc-topbar]:not([data-librememo-theme=light]),:root[data-librememo-theme=dark] [data-librememo-doc-topbar],[data-librememo-doc-topbar][data-theme=dark]:not([data-librememo-theme=light]),[data-librememo-doc-topbar][data-librememo-theme=dark]{--reader-back-icon:${backDarkIcon};--reader-theme-icon:${moonIcon}}:root[data-librememo-theme=dark]:root,[data-librememo-doc-topbar][data-librememo-theme=dark]{color-scheme:dark;--paper:#14161b;--panel:#1b1e25;--ink:#e8eaf0;--muted:#a5adbc;--line:#383e4a}:root[data-librememo-theme=light]:root,[data-librememo-doc-topbar][data-librememo-theme=light]{color-scheme:light;--paper:#fff;--panel:#f6f8fa;--ink:#1f2328;--muted:#57606a;--line:#e5e7eb}[data-librememo-doc-topbar] #reader-back,[data-librememo-doc-topbar] #back,[data-librememo-doc-topbar] [data-action=reading-back],[data-librememo-doc-topbar] #reader-back:hover,[data-librememo-doc-topbar] #back:hover,[data-librememo-doc-topbar] [data-action=reading-back]:hover{background-image:var(--reader-back-icon)!important;background-repeat:no-repeat!important;background-position:center!important;background-size:13px 13px!important;color:transparent!important}[data-librememo-reading-controls-group]{translate:var(--librememo-controls-shift,0px) 0px!important}[data-librememo-reading-controls]{display:inline-flex!important;align-items:center!important;gap:3px!important;flex:0 0 auto!important;vertical-align:middle!important;margin-inline-start:4px!important}[data-librememo-reading-controls] button{box-sizing:border-box!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;font:500 calc(12 * var(--lm-font-reader,1px))/calc(18 * var(--lm-font-reader,1px)) system-ui!important;letter-spacing:0!important;white-space:nowrap!important;width:auto!important;min-width:40px!important;height:var(--lm-reader-control,20px)!important;padding:0 5px!important;border:1px solid currentColor!important;border-radius:4px!important;background:transparent!important;color:inherit!important;cursor:pointer!important}[data-librememo-reading-controls] [data-action=speak]{width:24px!important;min-width:24px!important;padding:0!important}[data-librememo-reading-controls] svg{display:block!important;width:14px!important;height:14px!important;pointer-events:none!important}[data-librememo-reading-controls] button:hover{background:#80808020!important}[data-librememo-reading-controls] button:focus-visible{outline:2px solid currentColor!important;outline-offset:1px!important}[data-librememo-reading-controls] [hidden]{display:none!important}[data-librememo-reading-font],[data-librememo-doc-topbar] select#reader-font,[data-librememo-doc-topbar] select[data-reading-font]{box-sizing:border-box;flex:0 0 auto;display:block;margin:0;min-width:0;width:var(--lm-reader-font-width,58px)!important;max-width:var(--lm-reader-font-width,58px)!important;height:var(--lm-reader-control,20px);min-height:var(--lm-reader-control,20px);max-height:var(--lm-reader-control,20px);padding:0;border:1px solid var(--line,var(--reader-line,#e5e7eb));border-radius:4px;background:var(--paper,var(--reader-paper,#fff));color:inherit;white-space:nowrap;font:400 calc(12 * var(--lm-font-reader,1px))/calc(18 * var(--lm-font-reader,1px)) 'Apple SD Gothic Neo',-apple-system,BlinkMacSystemFont,'Noto Sans KR','Malgun Gothic',sans-serif;letter-spacing:normal;box-shadow:none;appearance:auto;background-image:none;cursor:default}[data-librememo-reading-font]:disabled,[data-librememo-doc-topbar] select#reader-font:disabled,[data-librememo-doc-topbar] select[data-reading-font]:disabled{opacity:.4;cursor:default;color:inherit;background:var(--paper,var(--reader-paper,#fff));border-color:var(--line,var(--reader-line,#e5e7eb))}[data-librememo-doc-topbar] #reader-larger,[data-librememo-doc-topbar] [data-librememo-font-larger]{position:relative;padding-left:5px!important;padding-right:5px!important;border-radius:4px 0 0 4px!important}[data-librememo-doc-topbar] [data-librememo-font-original],[data-librememo-font-original]{display:none!important}[data-librememo-doc-topbar] [data-librememo-font-glyph],[data-librememo-font-glyph]{pointer-events:none!important}[data-librememo-doc-topbar] button[data-librememo-font-reset],[data-librememo-font-reset]{position:relative;box-sizing:border-box;flex:0 0 auto;margin:0;margin-inline-start:-5.8px!important;min-width:0;width:auto;padding:0 5px!important;border:1px solid var(--line,var(--reader-line,#e5e7eb));border-radius:0!important;background:var(--paper,var(--reader-paper,#fff));color:inherit;white-space:nowrap;font:400 calc(12 * var(--lm-font-reader,1px))/calc(18 * var(--lm-font-reader,1px)) 'Apple SD Gothic Neo',-apple-system,BlinkMacSystemFont,'Noto Sans KR','Malgun Gothic',sans-serif;letter-spacing:normal;box-shadow:none;cursor:pointer}[data-librememo-doc-topbar] button[data-librememo-font-reset]:disabled,[data-librememo-font-reset]:disabled{opacity:.4;cursor:default}[data-librememo-doc-topbar] #reader-smaller,[data-librememo-doc-topbar] [data-librememo-font-smaller]{position:relative;margin-inline-start:-5.8px!important;padding-left:5px!important;padding-right:5px!important;border-radius:0 4px 4px 0!important}[data-librememo-compact-ui] [data-librememo-doc-topbar] [data-librememo-font-reset],[data-librememo-compact-ui] [data-librememo-doc-topbar] #reader-smaller,[data-librememo-compact-ui] [data-librememo-doc-topbar] [data-librememo-font-smaller]{margin-inline-start:-4.2px!important}[data-librememo-compact-ui] [data-librememo-doc-topbar] #reader-larger,[data-librememo-compact-ui] [data-librememo-doc-topbar] [data-librememo-font-larger],[data-librememo-compact-ui] [data-librememo-doc-topbar] [data-librememo-font-reset],[data-librememo-compact-ui] [data-librememo-doc-topbar] #reader-smaller,[data-librememo-compact-ui] [data-librememo-doc-topbar] [data-librememo-font-smaller]{padding-left:5px!important;padding-right:5px!important}[data-librememo-doc-topbar] select#reader-theme,[data-librememo-doc-topbar] select[data-reading-theme]{appearance:none!important;width:24px!important;min-width:24px!important;max-width:24px!important;height:var(--lm-reader-control,20px)!important;min-height:var(--lm-reader-control,20px)!important;max-height:var(--lm-reader-control,20px)!important;padding:0!important;border:1px solid var(--line,var(--reader-line,#e5e7eb))!important;border-radius:4px!important;background-color:var(--paper,var(--reader-paper,#fff))!important;background-image:var(--reader-theme-icon)!important;background-repeat:no-repeat!important;background-position:center!important;background-size:14px 14px!important;color:transparent!important;font-size:0px!important;line-height:calc(18 * var(--lm-font-reader,1px))!important;cursor:pointer!important}[data-librememo-doc-topbar] select#reader-theme option,[data-librememo-doc-topbar] select[data-reading-theme] option{font-size:calc(12 * var(--lm-font-reader,1px));color:var(--ink,var(--reader-ink,#1f2328));background-color:var(--paper,var(--reader-paper,#fff))}`;
  }
  positionReadingUI(view,frame){
    if(!this.uiScale||!view.width||!frame.width)return;
    const root=this.doc.documentElement.style,pan=view.left-frame.left,scale=frame.width/this.frame.offsetWidth;
    for(const [name,value]of [['--librememo-reader-ui-width',view.width+'px'],['--librememo-reader-ui-left',pan+'px'],['--librememo-reader-sidebar-left',pan/scale+'px']])if(root.getPropertyValue(name)!==value)root.setProperty(name,value);
  }
  // Reflowable books only: fixed pages and comics already are their own pages.
  supportsReadingLayout() { return !this.pdf&&!!this.doc?.querySelector?.('article[data-ebook]:not([data-ebook-layout="fixed"]) .ebook-section:not(.ebook-comic-page)'); }
  readingLayout() { return normalizeReadingLayout(this.metadata?.view?.layout,normalizeReadingLayout(this.callbacks?.readingLayoutDefault?.(),DEFAULT_READING_LAYOUT)); }
  applyReadingLayout() {
    if(!this.supportsReadingLayout())return;
    this.pager||=new ReadingPager(this);this.onAutoScrollChange||=()=>syncAutoScrollBar(this);this.fitReadingWidth();
    let style=this.doc.getElementById('librememo-reading-layout-style');
    if(!style){style=this.doc.createElement('style');style.id='librememo-reading-layout-style';style.setAttribute('data-librememo-ui','');this.doc.head.append(style);}
    const layout=this.readingLayout(),css=readingLayoutCss(layout);if(style.textContent!==css)style.textContent=css;
    if(layout.flow==='paged')this.doc.documentElement.setAttribute('data-librememo-paged','');else this.pager.clear();
  }
  // A reflowable book takes the pane's real width at 100%; shrinking a fixed
  // 1100px frame would make the text unreadable on a phone.
  fitReadingWidth() {
    if(!this.autoFit||!this.nativeScroll||!this.supportsReadingLayout())return false;
    const width=Math.max(320,this.viewport.clientWidth||this.naturalWidth);
    if(width===this.naturalWidth)return false;
    this.naturalWidth=width;this.frame.style.width=width+'px';return true;
  }
  // Reflow runs the same anchor path as a font-size change, so the reader stays
  // on the same sentence and marks, pen strokes and bookmarks follow the text.
  setReadingLayout(patch) {
    if(this.disposed||this.preparing||!this.supportsReadingLayout())return false;
    const anchor=this.captureReadingAnchor();
    this.metadata.view.layout=normalizeReadingLayout({...this.readingLayout(),...patch});
    this.applyReadingLayout();this.measure();this.restoreReadingAnchor(anchor);this.pager.history=[];this.pager.render({snap:true});this.renderDrawingLayer();this.readAloud?.refreshPaint?.();
    if(!this.rememberPosition())this.callbacks.onPosition?.();
    this.updateReadingControls();this.callbacks.onView?.();return true;
  }
  viewerCapabilities() {
    const own=!!(this.topbarNode?.isConnected||this.findDocumentTopbar?.());
    return {layout:this.supportsReadingLayout(),fontScale:!own&&(!!this.pdf||this.supportsReadingFontFamily()),fontFamily:!own&&this.supportsReadingFontFamily(),theme:!own};
  }
  viewerGroup() {
    if(this.pdf)return 'pdf';
    if(this.supportsReadingLayout())return 'ebook';
    return this.supportsReadingFontFamily()?'document':'image';
  }
  viewerSettings(keys=Object.keys(SETTING_LABELS)) {
    const caps=this.viewerCapabilities(),all={layout:this.readingLayout(),fontScale:this.readingFontScale(),fontFamily:this.readingFontFamily(),theme:this.readingTheme()};
    return normalizeSettings(Object.fromEntries(keys.filter(key=>caps[key]).map(key=>[key,all[key]])));
  }
  /** Applies what this document supports; the rest is reported, never forced. */
  applyViewerPreset(settings) {
    const {applied,skipped}=presetFit(settings,this.viewerCapabilities());
    this.viewerUndo=this.viewerSettings();
    for(const key of applied){
      if(key==='layout')this.setReadingLayout(settings.layout);
      else if(key==='fontScale')this.setReadingFontScale(settings.fontScale);
      else if(key==='fontFamily')this.setReadingFontFamily(settings.fontFamily);
      else if(key==='theme')this.setReadingTheme(settings.theme);
    }
    return {applied,skipped};
  }
  undoViewerPreset() {
    const previous=this.viewerUndo;if(!previous)return false;
    this.applyViewerPreset(previous);this.viewerUndo=null;return true;
  }
  // First opening only, so a later choice in this document is never overridden.
  applyDefaultViewerPreset() {
    const view=this.metadata?.view;if(!view||view.layout||Number(view.scrollTop)>0||this.findDocumentTopbar?.())return;
    const id=this.callbacks?.viewerDefaults?.()?.[this.viewerGroup()],preset=this.callbacks?.viewerPresets?.()?.find(item=>item.id===id);if(!preset)return;
    const {settings}=preset,{applied}=presetFit(settings,this.viewerCapabilities());
    if(applied.includes('layout'))view.layout=settings.layout;
    if(applied.includes('fontScale'))view.fontScale=settings.fontScale;
    if(applied.includes('fontFamily')&&settings.fontFamily!=='default')view.fontFamily=settings.fontFamily;
    if(applied.includes('theme'))view.readingTheme=settings.theme;
  }
  goToReadingPercent(percent) {
    if(!this.supportsReadingLayout())return false;
    const win=this.doc.defaultView,height=Math.max(0,(this.pager?.contentBottom()??0)+win.scrollY-win.innerHeight);
    this.keepPlace();
    if(this.pager)this.pager.history=[];win.scrollTo(win.scrollX,height*Math.min(100,Math.max(0,percent))/100);this.updateReadingControls();return true;
  }
  readingPercent() {
    const win=this.doc.defaultView,height=Math.max(1,(this.pager?.contentBottom()??0)+win.scrollY-win.innerHeight);
    return Math.min(100,Math.round(win.scrollY/height*100));
  }
  // A rough figure for planning, at a typical silent-reading pace.
  readingMinutesLeft() {
    this.bookCharacters??=this.doc.querySelector('article[data-ebook]')?.textContent.length||0;
    return Math.ceil(this.bookCharacters*(1-this.readingPercent()/100)/900);
  }
  bookInfo() {
    const data=this.doc.querySelector('article[data-ebook]')?.dataset||{};
    return [[t('저자'),data.bookAuthor],[t('출판사'),data.bookPublisher],[t('언어'),data.bookLanguage],[t('출간'),data.bookPublished],[t('소개'),data.bookDescription]].filter(([,value])=>value);
  }
  saveReadingLayoutDefault() { this.callbacks.onReadingLayoutDefault?.(this.readingLayout()); }
  scheduleReadingProgress() {
    if(!this.plainReadingButtons?.progress||!this.supportsReadingLayout()||this.progressFrame)return;
    this.progressFrame=requestAnimationFrame(()=>{this.progressFrame=0;if(!this.disposed)this.updateReadingProgress();});
  }
  updateReadingProgress() {
    const node=this.plainReadingButtons?.progress;if(!node)return;
    const supported=this.supportsReadingLayout();node.hidden=!supported;
    if(!supported)return;
    const win=this.doc.defaultView,paged=this.readingLayout().flow==='paged',bottom=this.pager?.contentBottom?.()??0,height=win.innerHeight,top=win.scrollY;
    const {page,pages,percent}=pageNumbers({top,contentHeight:bottom+top,pageHeight:paged?height-PAGE_TOP-PAGE_BOTTOM:height});
    const text=paged?t('{page} / {pages}쪽 · {percent}%',{page,pages,percent}):percent+'%';if(node.textContent!==text)node.textContent=text;
  }
  handleReadingKey(event) {
    if(!this.supportsReadingLayout())return false;
    const paged=this.readingLayout().flow==='paged',key=event.key,forward=key==='PageDown'||key===' '&&!event.shiftKey||paged&&(key==='ArrowRight'||key==='ArrowDown'),backward=key==='PageUp'||key===' '&&event.shiftKey||paged&&(key==='ArrowLeft'||key==='ArrowUp');
    if(key==='Home'||key==='End'){const win=this.doc.defaultView;if(paged)this.pager.history=[];win.scrollTo(win.scrollX,key==='Home'?0:Math.max(0,(this.pager?.contentBottom()??0)+win.scrollY-win.innerHeight));return true;}
    if(!forward&&!backward)return false;
    this.pager?.pauseAuto();
    if(paged){if(forward)this.pager.next();else this.pager.previous();return true;}
    const win=this.doc.defaultView;win.scrollTo(win.scrollX,win.scrollY+(forward?1:-1)*win.innerHeight*.9);return true;
  }
  showEbookNote(event) {
    if(!this.supportsReadingLayout()||event.defaultPrevented||this.tool!=='select')return false;
    const target=ebookNoteTarget(this.doc,event.target);if(!target)return false;
    event.preventDefault();event.stopPropagation();event.stopImmediatePropagation?.();
    openEbookNote(this,target);return true;
  }
  updateReadingControls() {
    if(this.zoomControl){const text=Math.round(this.zoom*100)+'%';if(this.zoomControl.textContent!==text)this.zoomControl.textContent=text;}
    if(this.fontControl){
      const canFont=this.supportsReadingFontFamily(),family=canFont?this.readingFontFamily():'default';
      this.fontControl.disabled=!canFont;
      if(this.fontControl.value!==family){
        for(const option of this.fontControl.querySelectorAll('option'))if(option.value!==family&&option.selected)option.selected=false;
        for(const option of this.fontControl.querySelectorAll('option'))if(option.value===family)option.selected=true;
      }
      const fontLabel=READING_FONTS.find(([value])=>value===family)?.[1]||t('기본');
      this.fontControl.title=t('글꼴 종류: {name}',{name:fontLabel});
    }
    if(this.topbarNode?.isConnected)this.syncSourceThemeControls();
    if(this.plainReadingButtons){
      const {menu,back,previous,next,position,smaller,reset,larger,theme}=this.plainReadingButtons,{nodes,current}=this.readingHeadingState();
      const sidebar=this.host.ownerDocument.getElementById('sidebar');menu.setAttribute('aria-expanded',String(sidebar?.hidden===false&&sidebar.annotationReader===this));
      this.updateReadingProgress();back.disabled=!this.linkHistory?.length;const location=(nodes.length?current+1:0)+' / '+nodes.length;if(position.textContent!==location)position.textContent=location;
      previous.disabled=current<=0;next.disabled=current>=nodes.length-1;
      const scale=this.readingFontScale();smaller.disabled=scale<=.6;if(reset)reset.disabled=Math.abs(scale-1)<.001;larger.disabled=scale>=3.2;
      if(theme.value!==this.readingTheme()){
        for(const option of theme.querySelectorAll('option'))if(option.value!==this.readingTheme()&&option.selected)option.selected=false;
        for(const option of theme.querySelectorAll('option'))if(option.value===this.readingTheme())option.selected=true;
      }
      theme.title=t('화면 모드: {name}',{name:{system:t('시스템'),light:t('밝게'),dark:t('어둡게')}[this.readingTheme()]||t('시스템')});
      this.readingControls.dataset.theme=this.resolvedReadingTheme();
    }
    if(this.uiScale&&this.tocResize?.sidebar?.isConnected&&this.readingControls?.ownerDocument!==this.doc&&this.frame?.getBoundingClientRect&&this.viewport?.getBoundingClientRect)this.positionReadingUI(this.viewport.getBoundingClientRect(),this.frame.getBoundingClientRect());
    if(!this.readingControls||this.readingControls.ownerDocument!==this.doc||!this.frame?.getBoundingClientRect||!this.viewport?.getBoundingClientRect)return;
    // Move a source action group together when it fits. Pinning just zoom can
    // put it over the book's previous/next buttons after horizontal panning.
    const view=this.viewport.getBoundingClientRect(),frame=this.frame.getBoundingClientRect();if(!view.width||!frame.width)return;
    const scale=frame.width/this.frame.offsetWidth,group=this.readingControlsGroup?.isConnected?this.readingControlsGroup:null;
    if(this.uiScale){
      this.positionReadingUI(view,frame);
      if(!group){this.readingControls.style.removeProperty('--librememo-controls-shift');this.readingControls.style.removeProperty('transform');return;}
    }
    const grouped=!!group;
    const controls=grouped?group:this.readingControls;
    if(grouped){this.readingControls.style.removeProperty('--librememo-controls-shift');this.readingControls.style.removeProperty('transform');}
    else group?.style.removeProperty('--librememo-controls-shift');
    const rect=controls.getBoundingClientRect?.();if(!rect?.width)return;
    const unit=this.uiScale||1,previous=(Number.parseFloat(controls.style.getPropertyValue('--librememo-controls-shift'))||0)*unit;
    const min=(view.left+2-frame.left)/scale-rect.left+previous,max=(view.right-2-frame.left)/scale-rect.right+previous;
    // A group wider than the viewport keeps its normal horizontal pan. Moving
    // only its zoom button would cover source controls inside that same group.
    const shift=grouped&&rect.width*scale>view.width-4?0:Math.max(min,Math.min(0,max)),value=(shift/unit).toFixed(2)+'px';
    if(controls.style.getPropertyValue('--librememo-controls-shift')!==value)controls.style.setProperty('--librememo-controls-shift',value);
    if(!grouped)this.readingControls.style.transform='translateX(var(--librememo-controls-shift))';
  }
  readingHeadingState() {
    if(this.pdf)return this.pdf.headingState();
    if(!this.readingHeadingNodes){
      this.readingHeadingNodes=this.outline().filter(item=>!this.isInsideTocOrTopbar(item.node)).map(item=>item.node);
      this.readingHeadingIndices=new Map(this.readingHeadingNodes.map((node,index)=>[node,index]));
    }
    const nodes=this.readingHeadingNodes,cursor=this.readingHeadingCursor;
    if(!nodes.length)return {nodes,current:-1};
    // A short last section may not scroll all the way to the top. Keep the
    // explicitly chosen heading until the reader actually scrolls elsewhere.
    if(cursor&&Math.abs(cursor.top-this.scrollTop)<2&&this.readingHeadingIndices.has(cursor.node))return {nodes,current:this.readingHeadingIndices.get(cursor.node)};
    // Search the live geometry rather than measuring every heading on scroll.
    const top=this.scrollTop/this.zoom+24,origin=this.layerOrigin().top;let lo=0,hi=nodes.length-1,current=0;
    while(lo<=hi){const mid=(lo+hi)>>1;if(nodes[mid].getBoundingClientRect().top-origin<=top){current=mid;lo=mid+1;}else hi=mid-1;}
    return {nodes,current};
  }
  moveReadingHeading(direction) {
    if(this.pdf){const {nodes,current}=this.pdf.headingState();const node=nodes[current+direction];if(node)void this.pdf.navigateNode(node).catch(error=>this.callbacks.onError?.(error));return !!node;}
    const {nodes,current}=this.readingHeadingState(),index=current+direction,target=nodes[index];
    if(!target||index<0)return false;
    this.cancelAnnotationJump?.();this.annotationJumpGeneration=(this.annotationJumpGeneration||0)+1;
    this.keepPlace({heading:this.readingHeadingCursor?.node});
    this.jump(target,{align:'start'});
    this.readingHeadingCursor={node:target,top:this.scrollTop};
    this.rememberPosition();this.updateReadingControls();this.callbacks.onView?.();return true;
  }
  readingFontScale() { return !this.layingCopy&&Number.isFinite(this.metadata.view?.fontScale)?clamp(this.metadata.view.fontScale,.6,3.2):1; }
  supportsReadingFontFamily() {
    if(this.pdf||!this.doc?.body)return false;
    if(this.doc.querySelector('article[data-librememo-image]'))return false;
    if(this.doc.querySelector('.ebook-comic-page')&&!this.doc.querySelector('.ebook-section:not(.ebook-comic-page)'))return false;
    if(this.doc.querySelector('article[data-office-pages][data-djvu]')&&!this.doc.querySelector('.office-plain'))return false;
    return true;
  }
  readingFontFamily() {
    const value=normalizeReadingFontFamily(this.metadata?.view?.fontFamily);
    return value&&Object.hasOwn(READING_FONT_FAMILIES,value)?value:'default';
  }
  readingFontFamilyCss(forSourceTopbar=false) {
    if(!this.supportsReadingFontFamily())return '';
    const family=this.readingFontFamily(),stack=READING_FONT_FAMILIES[family];
    if(!stack)return '';
    const codeExcl=MONO_READING_FONTS.has(family)?'':':not(pre):not(code):not(kbd):not(samp):not(var)';
    const commonExcl=`${codeExcl}:not(math):not(math *):not(.katex):not(.katex *):not([class*="icon"]):not([class*="fa-"]):not([data-librememo-ui]):not([data-librememo-ui] *)`;
    if(forSourceTopbar){
      const roots=['#reader-content','main:not([data-librememo-ui])','article:not([data-librememo-ui])','.reader-content','.book-content'];
      const selectors=roots.flatMap(r=>[r,`${r} ${commonExcl}`]).join(',');
      return `:root,body{--read-font:${stack}!important;--font-body:${stack}!important;--reader-font-family:${stack}!important}${selectors}{font-family:${stack}!important}`;
    }
    return `:root,body{--font-sans:${stack}!important;--font-body:${stack}!important;--reader-font:${stack}!important}body,body ${commonExcl}{font-family:${stack}!important}`;
  }
  setReadingFontFamily(value) {
    const next=normalizeReadingFontFamily(value);
    if(!next||this.disposed||this.preparing||!this.supportsReadingFontFamily()||next===this.readingFontFamily())return false;
    this.cancelAnnotationDrag?.();
    const readingAnchor=this.captureReadingAnchor?.();
    if(next==='default')delete this.metadata.view.fontFamily;
    else this.metadata.view.fontFamily=next;
    if(this.topbarNode?.isConnected)this.applySourceReadingFont();
    else this.applyReadingFont();
    this.measure?.();this.restoreReadingAnchor?.(readingAnchor);this.renderDrawingLayer?.();this.readAloud?.refreshPaint?.();
    if(!this.rememberPosition?.())this.callbacks?.onPosition?.();
    this.updateReadingControls?.();this.callbacks?.onView?.();
    return true;
  }
  readingTheme() { return ['system','light','dark','sepia'].includes(this.metadata.view?.readingTheme)?this.metadata.view.readingTheme:'system'; }
  ensureReadingThemeQuery() {
    if(!this.readingThemeQuery){
      const win=this.host?.ownerDocument?.defaultView||this.doc?.defaultView;
      this.readingThemeQuery=win?.matchMedia?.('(prefers-color-scheme: dark)')||null;
      this.readingThemeChange=()=>{
        if(!this.topbarNode?.isConnected&&this.readingTheme()==='system')this.applyReadingTheme();
        this.syncSourceThemeControls();
        this.updateReadingControls();
      };
      this.readingThemeQuery?.addEventListener?.('change',this.readingThemeChange);
    }
    return this.readingThemeQuery;
  }
  systemReadingTheme() {
    const docQ=this.doc?.defaultView?.matchMedia?.('(prefers-color-scheme: dark)');
    const q=this.ensureReadingThemeQuery();
    if(typeof q?.matches==='boolean')return (q.matches||docQ?.matches)?'dark':'light';
    if(typeof docQ?.matches==='boolean')return docQ.matches?'dark':'light';
    return this.host?.ownerDocument?.documentElement?.dataset?.theme==='dark'?'dark':'light';
  }
  resolvedReadingTheme(value=this.readingTheme()) { return value==='system'?this.systemReadingTheme():(value==='dark'?'dark':'light'); }
  applyReadingTheme() {
    if(!this.doc?.body||this.topbarNode?.isConnected||this.findDocumentTopbar())return;
    this.ensureReadingThemeQuery();
    const dark=this.resolvedReadingTheme()==='dark';
    const light=['#fff','#f6f8fa','#1f2328','#57606a','#e5e7eb','#f2f4f7','#d0d7de','#d8dee4','#255c9e','#faf6eb'];
    const colors=this.readingTheme()==='sepia'?['#f4ecd8','#ece2c8','#3b3024','#6b5b48','#dccfb4','#e8dcc0','#bfae8c','#cdbfa0','#7a4a1e','#efe3c4']:dark?['#14161b','#1b1e25','#e8eaf0','#a5adbc','#383e4a','#252a34','#626d7d','#48536a','#8bb9f0','#30291c']:light;
    let style=this.doc.getElementById('librememo-reading-theme-style');
    if(!style){style=this.doc.createElement('style');style.id='librememo-reading-theme-style';style.setAttribute('data-librememo-ui','');this.doc.head.append(style);}
    const names=['paper','panel','ink','muted','line','inline-code','quote-line','table-line','link','notice'];
    const set=list=>names.map((name,index)=>'--librememo-reader-'+name+':'+list[index]+';').join('');
    // A page of a book with a fixed layout is a white sheet in every theme
    const css=':root{color-scheme:'+(dark?'dark':'light')+';'+set(colors)+'}.ebook-fixed-page{color-scheme:light;'+set(light)+'color:var(--librememo-reader-ink)}html,body{background-color:var(--librememo-reader-'+(this.pdf?'panel':'paper')+');color:var(--librememo-reader-ink)}';
    if(style.textContent!==css)style.textContent=css;
  }
  setReadingTheme(value) {
    if(!['system','light','dark','sepia'].includes(value)||this.disposed||this.preparing||this.topbarNode?.isConnected||value===this.readingTheme())return false;
    this.metadata.view.readingTheme=value;this.applyReadingTheme();this.callbacks.onPosition?.();this.updateReadingControls();this.callbacks.onView?.();return true;
  }
  findSourceThemeControl(topbar=this.topbarNode) {
    if(!topbar?.isConnected)return null;
    return [...topbar.querySelectorAll('select#reader-theme,select[data-reading-theme]')].find(node=>!node.closest('[data-librememo-ui]'))||null;
  }
  setupSourceThemeControls(topbar=this.topbarNode) {
    const select=this.findSourceThemeControl(topbar);
    if(!select||!this.doc)return;
    this.ensureReadingThemeQuery();
    this.sourceThemeBoundSelects ||= new WeakSet();
    if(!this.sourceThemeBoundSelects.has(select)){
      this.sourceThemeBoundSelects.add(select);
      const onChange=()=>{
        this.sourceThemeExplicit=true;
        this.syncSourceThemeControls(topbar);
      };
      select.addEventListener('change',onChange);
      select.addEventListener('input',onChange);
    }
    this.syncSourceThemeControls(topbar);
  }
  syncSourceThemeControls(topbar=this.topbarNode) {
    if(!topbar?.isConnected||!this.doc?.documentElement)return;
    const root=this.doc.documentElement,select=this.findSourceThemeControl(topbar);
    if(!select){
      const raw=topbar.getAttribute('data-theme')||root.getAttribute('data-theme');
      if(raw==='dark'||raw==='light')topbar.setAttribute('data-librememo-theme',raw);
      else topbar.removeAttribute('data-librememo-theme');
      return;
    }
    const rootTheme=root.getAttribute('data-theme')||topbar.getAttribute('data-theme');
    const rawValue=select.value;
    const mode=this.sourceThemeExplicit
      ?(['system','light','dark'].includes(rawValue)?rawValue:'system')
      :(['light','dark'].includes(rawValue)?rawValue:(rootTheme==='dark'&&!select.querySelector('option[value="system"][selected]')?'dark':'system'));
    const resolved=this.resolvedReadingTheme(mode);
    root.setAttribute('data-librememo-theme',resolved);
    topbar.setAttribute('data-librememo-theme',resolved);
    const label={system:t('시스템'),light:t('밝게'),dark:t('어둡게')}[mode]||t('시스템');
    const title=t('화면 모드: {name}',{name:label});if(select.title!==title)select.title=title;
  }
  findSourceFontControls(topbar=this.topbarNode) {
    if(!topbar?.isConnected)return null;
    const buttons=[...topbar.querySelectorAll('button,[role="button"]')].filter(node=>!node.closest('[data-librememo-ui]'));
    const smaller=buttons.find(node=>node.hasAttribute('data-librememo-font-smaller')||node.id==='reader-smaller'||/^A[−–-]$/i.test(node.textContent.replace(/\s+/g,''))||/^(?:글자|글씨|폰트)\s*(?:작게|줄이기|축소)$/.test(node.getAttribute('aria-label')||node.title||''));
    const larger=buttons.find(node=>node.hasAttribute('data-librememo-font-larger')||node.id==='reader-larger'||/^A\+$/i.test(node.textContent.replace(/\s+/g,''))||/^(?:글자|글씨|폰트)\s*(?:크게|키우기|확대)$/.test(node.getAttribute('aria-label')||node.title||''));
    if(!smaller||!larger||smaller.contains(larger)||larger.contains(smaller))return null;
    const reset=topbar.querySelector('[data-librememo-font-reset]')||buttons.find(node=>node.id==='reader-font-reset'||node.dataset?.action==='font-reset'||/^A$/i.test(node.textContent.replace(/\s+/g,''))||/^(?:글자|글씨|폰트)\s*(?:기본|원래|초기화|리셋)/.test(node.getAttribute('aria-label')||node.title||''));
    return {smaller,reset,larger};
  }
  parseCssFontSizePx(value,rootPx=16) {
    if(typeof value!=='string')return NaN;
    const m=/^\s*(\d*\.?\d+)\s*(px|rem|em|%|pt)?\s*$/i.exec(value.trim());
    if(!m)return NaN;
    const n=Number.parseFloat(m[1]),unit=(m[2]||'px').toLowerCase();
    if(!Number.isFinite(n)||n<=0)return NaN;
    if(unit==='rem'||unit==='em')return n*rootPx;
    if(unit==='%')return (n/100)*rootPx;
    if(unit==='pt')return n*(96/72);
    return n<4&&!m[2]?n*rootPx:n;
  }
  rawSourceFontSize() {
    if(!this.doc?.body)return 18;
    const style=this.doc.getElementById('librememo-source-font-style'),prev=style?.textContent;
    if(style)style.textContent='';
    try{
      const rootComputed=Number.parseFloat(this.doc.defaultView?.getComputedStyle?.(this.doc.documentElement)?.fontSize);
      const rootPx=Number.isFinite(rootComputed)&&rootComputed>=4&&rootComputed<=500?rootComputed:16;
      const target=this.doc.querySelector('#reader-content,main:not([data-librememo-ui]),article:not([data-librememo-ui]),.reader-content,.book-content')||this.doc.body;
      const rawStyle=[this.doc.documentElement?.getAttribute?.('style'),this.doc.body?.getAttribute?.('style'),target?.getAttribute?.('style')].filter(Boolean).join(';');
      const varMatch=/--(?:read|font|reader-font)-size\s*:\s*([^;]+)/i.exec(rawStyle)||/\bfont-size\s*:\s*([^;]+)/i.exec(rawStyle);
      const inlineVar=this.doc.documentElement?.style?.getPropertyValue?.('--read-size')||this.doc.body?.style?.getPropertyValue?.('--read-size')||this.doc.documentElement?.style?.getPropertyValue?.('--font-size')||this.doc.body?.style?.getPropertyValue?.('--font-size')||this.doc.documentElement?.style?.getPropertyValue?.('--reader-font-size')||this.doc.body?.style?.getPropertyValue?.('--reader-font-size')||varMatch?.[1];
      const size=this.parseCssFontSizePx(inlineVar,rootPx)||this.parseCssFontSizePx(target?.style?.fontSize,rootPx)||this.parseCssFontSizePx(this.doc.body?.style?.fontSize,rootPx)||this.parseCssFontSizePx(this.doc.documentElement?.style?.fontSize,rootPx)||Number.parseFloat(this.doc.defaultView?.getComputedStyle?.(target)?.fontSize)||Number.parseFloat(this.doc.defaultView?.getComputedStyle?.(this.doc.body)?.fontSize)||18;
      return Number.isFinite(size)&&size>=4&&size<=500?size:18;
    }finally{
      if(style&&prev!=null)style.textContent=prev;
    }
  }
  defaultSourceFontSize() {
    if(!this.doc?.body)return 18;
    const rootComputed=Number.parseFloat(this.doc.defaultView?.getComputedStyle?.(this.doc.documentElement)?.fontSize);
    const rootPx=Number.isFinite(rootComputed)&&rootComputed>=4&&rootComputed<=500?rootComputed:16;
    for(const sheet of this.doc.querySelectorAll('style:not([data-librememo-ui])')){
      const m=/--(?:read|font|reader-font)-size\s*:\s*([^;}\s]+)/i.exec(sheet.textContent||'');
      const px=this.parseCssFontSizePx(m?.[1],rootPx);
      if(Number.isFinite(px)&&px>=4&&px<=500)return px;
    }
    return this.rawSourceFontSize();
  }
  applySourceReadingFont() {
    if(!this.doc?.body)return;
    const steps=clamp(Math.round(Number(this.sourceFontExtraSteps??this.metadata?.view?.sourceFontSteps)||0),-5,3);
    this.sourceFontExtraSteps=steps;
    const resetSize=Number.isFinite(this.sourceFontResetSize)&&Math.abs(this.rawSourceFontSize()-this.sourceFontResetSize)>=.05?this.sourceFontResetSize:null;
    if(!resetSize)this.sourceFontResetSize=null;
    const familyCss=this.topbarNode?.isConnected?this.readingFontFamilyCss(true):'';
    if(!this.topbarNode?.isConnected||(!steps&&!resetSize&&!familyCss)){
      this.doc.getElementById('librememo-source-font-style')?.remove();
      return;
    }
    let css='';
    if(steps||resetSize){
      const base=resetSize||(this.sourceBaseFontSize=this.rawSourceFontSize()),px=(base*Math.pow(1.1,steps)).toFixed(3)+'px';
      css+=`:root,body{--read-size:${px}!important;--font-size:${px}!important;--reader-font-size:${px}!important}#reader-content,main:not([data-librememo-ui]),article:not([data-librememo-ui]),.reader-content,.book-content{font-size:${px}!important}`;
    }
    css+=familyCss;
    let style=this.doc.getElementById('librememo-source-font-style');
    if(!style){style=this.doc.createElement('style');style.id='librememo-source-font-style';style.setAttribute('data-librememo-ui','');(this.doc.head||this.doc.documentElement).append(style);}
    if(style.textContent!==css)style.textContent=css;
  }
  setSourceFontGlyph(button, glyph) {
    if(!button||!this.doc)return;
    const children=[...button.children];
    const orig=children.find(node=>node.hasAttribute('data-librememo-font-original'));
    const shown=children.find(node=>node.hasAttribute('data-librememo-font-glyph'));
    if(orig&&shown&&button.childNodes.length===2){if(shown.textContent!==glyph)shown.textContent=glyph;return;}
    if(!orig&&!shown&&button.textContent.trim()===glyph)return;
    const saved=this.doc.createElement('span');
    saved.setAttribute('data-librememo-font-original','');
    saved.hidden=true;
    for(const child of [...button.childNodes]){
      if(child.nodeType===1&&child.hasAttribute('data-librememo-font-glyph'))child.remove();
      else if(child.nodeType===1&&child.hasAttribute('data-librememo-font-original'))saved.append(...child.childNodes);
      else saved.append(child);
    }
    const label=this.doc.createElement('span');
    label.setAttribute('data-librememo-ui','');
    label.setAttribute('data-librememo-font-glyph','');
    label.textContent=glyph;
    button.replaceChildren(saved,label);
  }
  syncSourceFontControls(controls=this.findSourceFontControls()) {
    if(!controls)return;
    const {smaller,reset,larger}=controls,steps=clamp(Math.round(Number(this.sourceFontExtraSteps??this.metadata?.view?.sourceFontSteps)||0),-5,3);
    this.sourceFontExtraSteps=steps;
    this.setSourceFontGlyph(larger,'+');
    this.setSourceFontGlyph(smaller,'−');
    if(reset?.hasAttribute?.('data-librememo-font-reset')&&larger.nextElementSibling!==reset)larger.after(reset);
    if(larger.disabled&&!larger.hasAttribute('data-librememo-source-max')){
      larger.setAttribute('data-librememo-source-max','true');
      this.sourceFontAtMax=true;
    }else if(larger.getAttribute('data-librememo-source-max')==='true'){
      this.sourceFontAtMax=true;
    }
    if(smaller.disabled&&!smaller.hasAttribute('data-librememo-source-min')){
      smaller.setAttribute('data-librememo-source-min','true');
      this.sourceFontAtMin=true;
    }else if(smaller.getAttribute('data-librememo-source-min')==='true'){
      this.sourceFontAtMin=true;
    }
    if(steps>0){
      if(!larger.hasAttribute('data-librememo-source-max'))larger.setAttribute('data-librememo-source-max','false');
      larger.disabled=steps>=3;
      if(smaller.disabled)smaller.disabled=false;
    }else if(steps<0){
      if(!smaller.hasAttribute('data-librememo-source-min'))smaller.setAttribute('data-librememo-source-min','false');
      smaller.disabled=steps<=-5;
      if(larger.disabled)larger.disabled=false;
    }else{
      if(this.sourceFontAtMax&&larger.disabled)larger.disabled=false;
      if(this.sourceFontAtMin&&smaller.disabled)smaller.disabled=false;
    }
    if(reset){
      const raw=this.rawSourceFontSize(),base=this.initialSourceFontSize??=this.defaultSourceFontSize();
      reset.disabled=steps===0&&(!!this.sourceFontResetSize||Math.abs(raw-base)<.05);
    }
  }
  resetReadingFontSize() {
    if(this.disposed||this.preparing)return false;
    if(!this.topbarNode?.isConnected)return this.setReadingFontScale(1);
    const controls=this.findSourceFontControls();if(!controls)return false;
    clearTimeout(this.sourceFontTimer);this.sourceFontTimer=0;this.pendingSourceFontBefore=null;this.pendingSmallerBefore=null;
    const base=this.initialSourceFontSize??=this.defaultSourceFontSize(),steps=clamp(Math.round(Number(this.sourceFontExtraSteps??this.metadata?.view?.sourceFontSteps)||0),-5,3);
    if(steps===0&&(this.sourceFontResetSize||Math.abs(this.rawSourceFontSize()-base)<.05))return false;
    this.cancelAnnotationDrag?.();
    const readingAnchor=this.pendingReadingAnchor||this.captureReadingAnchor?.();this.pendingReadingAnchor=null;
    this.sourceFontExtraSteps=0;this.sourceFontAtMax=false;this.sourceFontAtMin=false;this.sourceFontResetSize=null;
    if(this.metadata?.view)delete this.metadata.view.sourceFontSteps;
    controls.larger.removeAttribute('data-librememo-source-max');controls.smaller.removeAttribute('data-librememo-source-min');
    controls.larger.disabled=false;controls.smaller.disabled=false;
    if(!this.runtime&&Math.abs(this.rawSourceFontSize()-base)>=.05){
      this.suppressSourceFontIntercept=true;
      try{
        for(let i=0;i<24;i++){
          const now=this.rawSourceFontSize();if(Math.abs(now-base)<.05)break;
          const btn=now>base?controls.smaller:controls.larger;if(!btn||btn.disabled)break;
          btn.dispatchEvent(new (this.doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
          const next=this.rawSourceFontSize();
          if(Math.abs(next-now)<.01||(now>base&&next<base-.05)||(now<base&&next>base+.05))break;
        }
      }finally{this.suppressSourceFontIntercept=false;}
    }else if(this.runtime&&Math.abs(this.rawSourceFontSize()-base)>=.05){
      this.runtime.resetFontSize?.(controls.smaller,controls.larger,base);
    }
    const after=this.rawSourceFontSize();this.lastSourceFontSize=after;
    if(Math.abs(after-base)>=.05)this.sourceFontResetSize=base;
    this.applySourceReadingFont();this.syncSourceFontControls(controls);
    this.measure?.();this.restoreReadingAnchor?.(readingAnchor);this.renderDrawingLayer?.();this.readAloud?.refreshPaint?.();
    if(!this.rememberPosition?.())this.callbacks?.onPosition?.();
    this.updateReadingControls?.();this.callbacks?.onView?.();
    return true;
  }
  stepSourceFont(delta) {
    const controls=this.findSourceFontControls();if(!controls)return false;
    const prev=clamp(Math.round(Number(this.sourceFontExtraSteps??this.metadata?.view?.sourceFontSteps)||0),-5,3);
    const next=clamp(prev+delta,-5,3);
    if(next===prev)return false;
    this.cancelAnnotationDrag?.();
    const readingAnchor=this.pendingReadingAnchor||this.captureReadingAnchor?.();this.pendingReadingAnchor=null;
    this.sourceFontExtraSteps=next;
    if(next>0){
      this.sourceFontAtMax=true;
      if(this.metadata?.view)this.metadata.view.sourceFontSteps=next;
    }else if(next<0){
      this.sourceFontAtMin=true;
      if(this.metadata?.view)this.metadata.view.sourceFontSteps=next;
    }else if(this.metadata?.view){
      delete this.metadata.view.sourceFontSteps;
    }
    this.applySourceReadingFont();
    this.syncSourceFontControls(controls);
    this.measure?.();this.restoreReadingAnchor?.(readingAnchor);this.renderDrawingLayer?.();this.readAloud?.refreshPaint?.();
    if(!this.rememberPosition?.())this.callbacks?.onPosition?.();
    this.updateReadingControls?.();this.callbacks?.onView?.();
    return true;
  }
  finishSourceFontCheck(before) {
    const controls=this.findSourceFontControls();if(!controls)return;
    const after=this.rawSourceFontSize();
    this.lastSourceFontSize=after;
    if(after>before+.05){
      this.sourceFontAtMin=false;
      controls.smaller.removeAttribute('data-librememo-source-min');
      if(controls.smaller.disabled)controls.smaller.disabled=false;
    }
    if(controls.larger.disabled||controls.larger.getAttribute('data-librememo-source-max')==='true'){
      controls.larger.setAttribute('data-librememo-source-max','true');
      this.sourceFontAtMax=true;
      if(after<=before+.05&&(this.sourceFontExtraSteps||0)===0){this.stepSourceFont(1);return;}
      this.syncSourceFontControls(controls);
    }else if(after<=before+.05&&(this.sourceFontExtraSteps||0)===0){
      this.sourceFontAtMax=true;
      this.stepSourceFont(1);
      return;
    }
    this.syncSourceFontControls(controls);
    if(this.pendingReadingAnchor&&Math.abs(after-before)>.05){
      const anchor=this.pendingReadingAnchor;this.pendingReadingAnchor=null;
      this.measure?.();this.restoreReadingAnchor?.(anchor);this.renderDrawingLayer?.();
      if(!this.rememberPosition?.())this.callbacks?.onPosition?.();
    }else this.pendingReadingAnchor=null;
  }
  finishSourceSmallerCheck(before) {
    const controls=this.findSourceFontControls();if(!controls)return;
    const after=this.rawSourceFontSize();
    this.lastSourceFontSize=after;
    if(after<before-.05){
      this.sourceFontAtMax=false;
      controls.larger.removeAttribute('data-librememo-source-max');
      if(controls.larger.disabled)controls.larger.disabled=false;
    }
    if(controls.smaller.disabled||controls.smaller.getAttribute('data-librememo-source-min')==='true'){
      controls.smaller.setAttribute('data-librememo-source-min','true');
      this.sourceFontAtMin=true;
      if(after>=before-.05&&(this.sourceFontExtraSteps||0)===0){this.stepSourceFont(-1);return;}
      this.syncSourceFontControls(controls);
    }else if(after>=before-.05&&(this.sourceFontExtraSteps||0)===0){
      this.sourceFontAtMin=true;
      this.stepSourceFont(-1);
      return;
    }
    this.syncSourceFontControls(controls);
    if(this.pendingReadingAnchor&&Math.abs(after-before)>.05){
      const anchor=this.pendingReadingAnchor;this.pendingReadingAnchor=null;
      this.measure?.();this.restoreReadingAnchor?.(anchor);this.renderDrawingLayer?.();
      if(!this.rememberPosition?.())this.callbacks?.onPosition?.();
    }else this.pendingReadingAnchor=null;
  }
  onRuntimePatch() {
    this.applyBookVolumeSummaries();
    this.normalizeDocumentBookSearchEmptyText();
    this.syncSourceThemeControls();
    const controls=this.findSourceFontControls();if(!controls)return;
    if(this.pendingSourceFontBefore!=null){
      const before=this.pendingSourceFontBefore;
      clearTimeout(this.sourceFontTimer);this.sourceFontTimer=0;this.pendingSourceFontBefore=null;
      this.finishSourceFontCheck(before);
    }else if(this.pendingSmallerBefore!=null){
      const before=this.pendingSmallerBefore;
      clearTimeout(this.sourceFontTimer);this.sourceFontTimer=0;this.pendingSmallerBefore=null;
      this.finishSourceSmallerCheck(before);
    }else{
      const after=this.rawSourceFontSize();
      if(this.pendingReadingAnchor&&this.lastSourceFontSize!=null&&Math.abs(after-this.lastSourceFontSize)>.05){
        const anchor=this.pendingReadingAnchor;this.pendingReadingAnchor=null;
        this.measure?.();this.restoreReadingAnchor?.(anchor);this.renderDrawingLayer?.();
        if(!this.rememberPosition?.())this.callbacks?.onPosition?.();
      }
      this.lastSourceFontSize=after;
    }
    if((this.sourceFontExtraSteps||0)!==0||this.sourceFontResetSize||this.readingFontFamily()!=='default')this.applySourceReadingFont();
    this.syncSourceFontControls(controls);
  }
  setupSourceFontControls(topbar=this.topbarNode) {
    const controls=this.findSourceFontControls(topbar);if(!controls||!this.doc)return;
    if(this.sourceFontExtraSteps===undefined){
      this.sourceFontExtraSteps=clamp(Math.round(Number(this.metadata?.view?.sourceFontSteps)||0),-5,3);
      if(this.sourceFontExtraSteps>0)this.sourceFontAtMax=true;
      else if(this.sourceFontExtraSteps<0)this.sourceFontAtMin=true;
    }
    const raw=this.rawSourceFontSize();
    this.initialSourceFontSize??=this.defaultSourceFontSize();
    this.lastSourceFontSize=raw;
    controls.smaller.setAttribute('data-librememo-font-smaller','');
    controls.larger.setAttribute('data-librememo-font-larger','');
    this.setSourceFontGlyph(controls.larger,'+');
    this.setSourceFontGlyph(controls.smaller,'−');
    if(orderSourceFontButtons(topbar,controls.larger,controls.smaller)){
      topbar.setAttribute('data-librememo-font-swapped','');
    }
    if(!controls.reset){
      const reset=this.doc.createElement('button');
      reset.type='button';reset.dataset.action='font-reset';reset.setAttribute('data-librememo-ui','');reset.setAttribute('data-librememo-font-reset','');
      reset.title=t('글씨 기본 크기');reset.setAttribute('aria-label',t('글씨 기본 크기'));reset.textContent='A';
      controls.reset=reset;
    }
    const handleSmaller=event=>{
      if(this.suppressSourceFontIntercept||event._librememoSourceFontHandled)return;event._librememoSourceFontHandled=true;
      const current=this.findSourceFontControls();if(!current)return;
      clearTimeout(this.sourceFontTimer);this.sourceFontTimer=0;this.pendingSourceFontBefore=null;this.pendingSmallerBefore=null;
      if((this.sourceFontExtraSteps||0)<=-5){
        event.preventDefault();event.stopImmediatePropagation();
        current.smaller.disabled=true;
        return;
      }
      this.pendingReadingAnchor=this.captureReadingAnchor?.();
      if((this.sourceFontExtraSteps||0)!==0||this.sourceFontAtMin||this.sourceFontResetSize){
        event.preventDefault();
        if(!this.runtime||(this.sourceFontExtraSteps||0)>0||this.sourceFontResetSize)event.stopImmediatePropagation();
        this.stepSourceFont(-1);
        return;
      }
      this.sourceFontAtMax=false;
      current.larger.removeAttribute('data-librememo-source-max');
      this.pendingSmallerBefore=this.rawSourceFontSize();
      if(this.runtime){
        this.sourceFontTimer=setTimeout(()=>{
          this.sourceFontTimer=0;
          if(this.disposed||this.pendingSmallerBefore==null)return;
          const before=this.pendingSmallerBefore;this.pendingSmallerBefore=null;
          this.finishSourceSmallerCheck(before);
        },250);
      }
    };
    const handleReset=event=>{
      if(this.suppressSourceFontIntercept||event._librememoSourceFontHandled)return;event._librememoSourceFontHandled=true;
      event.preventDefault();event.stopImmediatePropagation();
      this.resetReadingFontSize();
    };
    const handleLarger=event=>{
      if(this.suppressSourceFontIntercept||event._librememoSourceFontHandled)return;event._librememoSourceFontHandled=true;
      const current=this.findSourceFontControls();if(!current)return;
      clearTimeout(this.sourceFontTimer);this.sourceFontTimer=0;this.pendingSourceFontBefore=null;this.pendingSmallerBefore=null;
      if((this.sourceFontExtraSteps||0)>=3){
        event.preventDefault();event.stopImmediatePropagation();
        current.larger.disabled=true;
        return;
      }
      this.pendingReadingAnchor=this.captureReadingAnchor?.();
      if((this.sourceFontExtraSteps||0)!==0||this.sourceFontAtMax||this.sourceFontResetSize){
        event.preventDefault();
        if(!this.runtime||(this.sourceFontExtraSteps||0)<0||this.sourceFontResetSize)event.stopImmediatePropagation();
        this.stepSourceFont(1);
        return;
      }
      this.sourceFontAtMin=false;
      current.smaller.removeAttribute('data-librememo-source-min');
      this.pendingSourceFontBefore=this.rawSourceFontSize();
      if(this.runtime){
        this.sourceFontTimer=setTimeout(()=>{
          this.sourceFontTimer=0;
          if(this.disposed||this.pendingSourceFontBefore==null)return;
          const before=this.pendingSourceFontBefore;this.pendingSourceFontBefore=null;
          this.finishSourceFontCheck(before);
        },250);
      }
    };
    this.sourceFontBoundButtons ||= new WeakSet();
    if(!this.sourceFontBoundButtons.has(controls.smaller)){this.sourceFontBoundButtons.add(controls.smaller);controls.smaller.addEventListener('click',handleSmaller,true);}
    if(controls.reset&&!this.sourceFontBoundButtons.has(controls.reset)){this.sourceFontBoundButtons.add(controls.reset);controls.reset.addEventListener('click',handleReset,true);}
    if(!this.sourceFontBoundButtons.has(controls.larger)){this.sourceFontBoundButtons.add(controls.larger);controls.larger.addEventListener('click',handleLarger,true);}
    if(this.sourceFontBoundDoc!==this.doc){
      this.sourceFontBoundDoc=this.doc;
      this.doc.addEventListener('click',event=>{
        const current=this.findSourceFontControls();if(!current)return;
        const target=event.target?.nodeType===1?event.target:event.target?.parentElement;
        const button=target?.closest?.('button,[role="button"]');
        if(button===current.smaller)handleSmaller(event);
        else if(button===current.reset)handleReset(event);
        else if(button===current.larger)handleLarger(event);
      },true);
      this.doc.addEventListener('click',()=>{
        if(!this.runtime){
          if(this.pendingSourceFontBefore!=null){
            const before=this.pendingSourceFontBefore;this.pendingSourceFontBefore=null;
            this.finishSourceFontCheck(before);
          }else if(this.pendingSmallerBefore!=null){
            const before=this.pendingSmallerBefore;this.pendingSmallerBefore=null;
            this.finishSourceSmallerCheck(before);
          }
        }
      },false);
    }
    if((this.sourceFontExtraSteps||0)!==0||this.sourceFontResetSize||this.readingFontFamily()!=='default')this.applySourceReadingFont();
    this.syncSourceFontControls(controls);
    return controls;
  }
  readingScrollMetrics() {
    const zoom=this.zoom||1;
    const origin=typeof this.layerOrigin==='function'?this.layerOrigin():{left:0,top:0,scrollHost:null};
    const scrollHost=origin.scrollHost;
    const top=(this.scrollTop||0)/zoom;
    const left=(this.scrollLeft||0)/zoom;
    let viewHeight=(this.viewport?.clientHeight||800)/zoom;
    let viewWidth=(this.viewport?.clientWidth||1000)/zoom;
    let scrollHeight=this.naturalHeight||0;
    let scrollWidth=this.naturalWidth||0;
    if(this.nativeScroll){
      if(scrollHost){
        viewHeight=scrollHost.clientHeight||viewHeight;
        viewWidth=scrollHost.clientWidth||viewWidth;
        scrollHeight=scrollHost.scrollHeight||scrollHeight;
        scrollWidth=scrollHost.scrollWidth||scrollWidth;
      }else{
        const de=this.doc?.documentElement,body=this.doc?.body;
        viewHeight=de?.clientHeight||viewHeight;
        viewWidth=de?.clientWidth||viewWidth;
        scrollHeight=Math.max(body?.scrollHeight||0,de?.scrollHeight||0,scrollHeight);
        scrollWidth=Math.max(body?.scrollWidth||0,de?.scrollWidth||0,scrollWidth);
      }
    }
    return {
      zoom,origin,scrollHost,top,left,
      viewHeight:Math.max(1,viewHeight),
      viewWidth:Math.max(1,viewWidth),
      maxScrollY:Math.max(0,scrollHeight-viewHeight),
      maxScrollX:Math.max(0,scrollWidth-viewWidth),
    };
  }
  captureReadingAnchor() {
    if(this.pdf||!this.doc?.body||this.host?.hidden||this.disposed||typeof this.layerOrigin!=='function')return null;
    try{
      const m=this.readingScrollMetrics();
      const headingCursorNode=this.readingHeadingCursor?.node?.isConnected&&Math.abs((this.readingHeadingCursor.top||0)-(this.scrollTop||0))<2?this.readingHeadingCursor.node:null;
      if(m.top<=2&&m.left<=2)return {atStart:true,top:m.top,left:m.left,headingCursorNode};
      const focalOffset=Math.min(44,Math.max(24,m.viewHeight*.12));
      const focalOffsetX=Math.min(48,Math.max(24,m.viewWidth*.1));
      const focalY=m.top+focalOffset,focalX=m.left+focalOffsetX;
      const ratioY=m.maxScrollY>0?clamp(m.top/m.maxScrollY,0,1):0;
      const ratioX=m.maxScrollX>0?clamp(m.left/m.maxScrollX,0,1):0;
      if(typeof this.doc.querySelector!=='function')return {ratioY,ratioX,top:m.top,left:m.left,focalOffset,focalOffsetX,headingCursorNode};
      const root=m.scrollHost||this.doc.getElementById?.('reader-content')||this.doc.querySelector?.('article[data-ebook],article[data-office-slides],article[data-office-pages],article[data-librememo-image],.office-word,.office-subtitles')||this.doc.querySelector?.('main,[role="main"],article')||this.doc.body;
      const skipNode=el=>!el||el.nodeType!==1||el.id===LAYER_ID||el.hasAttribute?.('data-librememo-ui')||/^(?:script|style|link|meta|template|noscript|nav|aside)$/i.test(el.localName||'')||this.isInsideTocOrTopbar?.(el);
      const pickChild=parent=>{
        let list;try{list=parent?.children;}catch{return null;}
        const len=list?.length||0;if(!len)return null;
        let start=0,end=len-1;
        if(len>32){
          let lo=0,hi=len-1;
          while(lo<=hi){
            const mid=(lo+hi)>>1,r=list[mid]?.getBoundingClientRect?.();
            if(r&&(r.width>0||r.height>0)&&(r.bottom-m.origin.top)<focalY)lo=mid+1;
            else hi=mid-1;
          }
          start=Math.max(0,lo-6);end=Math.min(len-1,lo+8);
        }
        let best=null,bestDist=Infinity;
        for(let i=start;i<=end;i++){
          const child=list[i];if(skipNode(child))continue;
          const r=child.getBoundingClientRect?.();
          if(!r||r.width<=0||r.height<=0){
            if(len<=8&&child.children?.length){const inner=pickChild(child);if(inner)return inner;}
            continue;
          }
          const top=r.top-m.origin.top,bottom=top+r.height;
          const dist=focalY<top?top-focalY:focalY>bottom?focalY-bottom:0;
          if(dist<bestDist||(dist===0&&bestDist===0&&top<=focalY+4)){best=child;bestDist=dist;}
        }
        return best;
      };
      let cur=root;
      for(let depth=0;depth<10&&cur;depth++){
        if(cur.matches?.('.office-slide,.office-page,[data-djvu-page],.ebook-fixed-page,.ebook-comic-page,article[data-librememo-image],p,h1,h2,h3,h4,h5,h6,pre,.subtitle-cue,tr'))break;
        const next=pickChild(cur);
        if(!next)break;
        cur=next;
      }
      const rect=cur?.getBoundingClientRect?.();
      if(!cur||!rect||rect.width<=0||rect.height<=0)return {ratioY,ratioX,top:m.top,left:m.left,focalOffset,focalOffsetX,headingCursorNode};
      const docTop=rect.top-m.origin.top,docLeft=rect.left-m.origin.left;
      const offsetRatioY=clamp((focalY-docTop)/Math.max(1,rect.height),0,1);
      const offsetRatioX=clamp((focalX-docLeft)/Math.max(1,rect.width),0,1);
      let textPin=null;
      if(!this.fixedPageContainer?.(cur)&&cur.localName!=='tr'&&typeof this.penTextIndex==='function'){
        const index=this.penTextIndex(cur);
        if(index&&index.text.length>0){
          let lo=0,hi=index.text.length;
          while(hi-lo>16){
            const mid=(lo+hi)>>1;
            const r=rangeFromOffsets(this.doc,lo,mid,index)?.getBoundingClientRect?.();
            if(r&&r.width>0&&r.height>0&&(r.bottom-m.origin.top)<focalY)lo=mid;
            else hi=mid;
          }
          let bestAt=-1,bestFinish=-1,bestDist=Infinity,bestRect=null;
          for(let at=Math.max(0,lo-4);at<Math.min(index.text.length,hi+8);at++){
            if(/\s|[\uDC00-\uDFFF]/u.test(index.text[at]))continue;
            const finish=at+(index.text.codePointAt(at)>0xffff?2:1);
            const r=rangeFromOffsets(this.doc,at,finish,index)?.getBoundingClientRect?.();
            if(!r||r.width<=0||r.height<=0)continue;
            const t=r.top-m.origin.top,b=t+r.height;
            const dy=focalY<t?t-focalY:focalY>b?focalY-b:0;
            const l=r.left-m.origin.left,rt=l+r.width;
            const dx=focalX<l?l-focalX:focalX>rt?focalX-rt:0;
            const d=dy*1000+dx;
            if(d<bestDist){bestDist=d;bestAt=at;bestFinish=finish;bestRect=r;}
          }
          if(bestRect){
            textPin={
              index,
              start:bestAt,
              end:bestFinish,
              lineOffsetRatio:clamp((focalY-(bestRect.top-m.origin.top))/Math.max(1,bestRect.height),-2,3),
            };
          }
        }
      }
      return {node:cur,offsetRatioY,offsetRatioX,textPin,ratioY,ratioX,top:m.top,left:m.left,focalOffset,focalOffsetX,headingCursorNode};
    }catch{return null;}
  }
  restoreReadingAnchor(anchor) {
    if(!anchor||this.pdf||!this.doc?.body||this.host?.hidden||this.disposed||typeof this.layerOrigin!=='function')return;
    try{
      const m=this.readingScrollMetrics();
      if(anchor.atStart){
        if(anchor.top<=2)this.scrollTop=anchor.top*m.zoom;
        if(anchor.left<=2)this.scrollLeft=anchor.left*m.zoom;
        if(anchor.headingCursorNode?.isConnected)this.readingHeadingCursor={node:anchor.headingCursorNode,top:this.scrollTop};
        return;
      }
      let targetDocY=null,targetDocX=null;
      if(anchor.textPin?.index){
        const r=rangeFromOffsets(this.doc,anchor.textPin.start,anchor.textPin.end,anchor.textPin.index)?.getBoundingClientRect?.();
        if(r&&r.width>0&&r.height>0){
          targetDocY=(r.top-m.origin.top)+anchor.textPin.lineOffsetRatio*r.height;
        }
      }
      if(targetDocY===null&&anchor.node?.isConnected){
        const r=anchor.node.getBoundingClientRect?.();
        if(r&&r.width>0&&r.height>0){
          targetDocY=(r.top-m.origin.top)+anchor.offsetRatioY*r.height;
          if(anchor.left>2&&(this.fixedPageContainer?.(anchor.node)||anchor.node.closest?.('.office-sheet'))){
            targetDocX=(r.left-m.origin.left)+anchor.offsetRatioX*r.width;
          }
        }
      }
      if(targetDocY!==null&&Number.isFinite(targetDocY)){
        this.scrollTop=Math.max(0,(targetDocY-anchor.focalOffset)*m.zoom);
      }else if(m.maxScrollY>0&&Number.isFinite(anchor.ratioY)){
        this.scrollTop=Math.max(0,anchor.ratioY*m.maxScrollY*m.zoom);
      }
      if(anchor.left>2){
        if(targetDocX!==null&&Number.isFinite(targetDocX)){
          this.scrollLeft=Math.max(0,(targetDocX-anchor.focalOffsetX)*m.zoom);
        }else if(m.maxScrollX>0&&Number.isFinite(anchor.ratioX)){
          this.scrollLeft=Math.max(0,anchor.ratioX*m.maxScrollX*m.zoom);
        }
      }
      if(anchor.headingCursorNode?.isConnected)this.readingHeadingCursor={node:anchor.headingCursorNode,top:this.scrollTop};
    }catch{/* Ignore layout measurement errors in detached or mocked views. */}
  }
  applyReadingFont() {
    if(this.pdf){this.pdf.applyFont();return;}
    if(!this.doc?.body||this.topbarNode?.isConnected||this.findDocumentTopbar())return;
    const scale=this.readingFontScale(),familyCss=this.readingFontFamilyCss(false);
    if(scale===1&&!this.readingFontSize&&!familyCss){
      this.doc.getElementById('librememo-reading-font-style')?.remove();
      return;
    }
    let scaleCss='';
    if(scale!==1||this.readingFontSize){
      this.readingFontSize ||= Number.parseFloat(this.doc.defaultView?.getComputedStyle?.(this.doc.body)?.fontSize)||18;
      scaleCss='html,body{font-size:'+(this.readingFontSize*scale).toFixed(3)+'px!important}main[data-tts-root]{padding:24px}@media(max-width:480px){main[data-tts-root]{padding:12px}}.office-word,.office-subtitles,article[data-ebook]:not([data-ebook-layout="fixed"]) .ebook-section:not(.ebook-comic-page){max-width:960px}article[data-ebook]:not([data-ebook-layout="fixed"]) .ebook-section{font-size:1rem!important}article[data-office-slides]>.office-slide,article[data-office-pages]>.office-page,article[data-ebook]>.office-page,article[data-ebook]>.ebook-comic-page{max-width:'+(scale*100)+'%}'+(this.doc.querySelector('article[data-librememo-image]')?'article[data-librememo-image]{width:'+((this.metadata.viewport?.width||this.naturalWidth||1100)*scale)+'px;max-width:none}':'');
    }
    let style=this.doc.getElementById('librememo-reading-font-style');
    if(!style){style=this.doc.createElement('style');style.id='librememo-reading-font-style';style.setAttribute('data-librememo-ui','');this.doc.head.append(style);}
    const css=scaleCss+familyCss;if(style.textContent!==css)style.textContent=css;
  }
  setReadingFontScale(value) {
    if(!Number.isFinite(value)||this.disposed||this.preparing||this.topbarNode?.isConnected)return false;
    const raw=clamp(value,.6,3.2),step=Math.round(Math.log(raw)/Math.log(1.1)),pow=Math.pow(1.1,step);
    const scale=raw>=3.1944?3.2:(Math.abs(step)<=12&&Math.abs(raw-pow)<.0015?(step===0?1:Math.round(pow*10000)/10000):Math.round(raw*10000)/10000);
    if(scale===this.readingFontScale())return false;
    this.cancelAnnotationDrag();if(this.pdf)this.autoFit=false;
    const readingAnchor=this.captureReadingAnchor();
    this.metadata.view.fontScale=scale;this.applyReadingFont();
    this.measure();this.restoreReadingAnchor(readingAnchor);this.renderDrawingLayer();this.readAloud?.refreshPaint?.();
    // Font scale was already applied to view above; unchanged scroll offsets
    // must still notify the document writer about that setting change.
    if(!this.rememberPosition())this.callbacks.onPosition?.();this.updateReadingControls();this.callbacks.onView?.();return true;
  }
  ensureDocumentTocResize() {
    if (this.disposed || !this.doc?.body) return null;
    if (this.tocResize?.sidebar?.isConnected && (!this.tocResize.resizer || this.tocResize.resizer.isConnected)) {
      if (!this.documentSidebarUI?.isConnected) this.setupDocumentSidebar();
      if (!this.topbarNode?.isConnected) this.setupDocumentTopbar();
      return this.tocResize;
    }
    if (this.tocChecked && !this.tocResize) return null;
    return this.setupDocumentTocResize();
  }
  setupDocumentTocResize() {
    if (this.disposed || !this.doc?.body) return null;
    this.tocChecked = true;
    this.tocApplied = false;
    const parts = this.findDocumentTocParts();
    if (!parts) { this.tocResize = null; this.setupDocumentTopbar(); return null; }
    const info = this.analyzeTocLayout(parts.sidebar, parts.resizer);
    this.tocResize = info;
    this.tocDefaultWidth = info.defaultWidth;
    this.setupEditorTocVars(info.customVars, info.defaultWidth);
    if (info.resizer) {
      info.resizer.setAttribute('data-librememo-toc-resizer-bound', '');
      info.resizer.setAttribute('aria-valuemin', String(TOC_MIN));
      info.resizer.setAttribute('aria-valuemax', String(Math.round(this.maxTocWidth()/this.sidebarUnit())));
    }
    const store = this.storage();
    let savedExpanded = null, savedWidth = null;
    try { savedExpanded = store?.getItem(TOC_EXPANDED_WIDTH_KEY); savedWidth = store?.getItem(TOC_WIDTH_KEY); } catch { /* ignore */ }
    const unit=this.sidebarUnit(),parsedExpanded = savedExpanded !== null && savedExpanded !== '' ? Number(savedExpanded)*unit : NaN;
    this.tocExpandedWidth = Number.isFinite(parsedExpanded) && parsedExpanded >= TOC_STRIP_SNAP*unit ? this.clampTocWidth(parsedExpanded, true) : this.callbacks?.sidebarWidth?300*unit:info.defaultWidth;
    const sharedWidth=this.callbacks?.sidebarWidth?.();
    const initialSaved = Number.isFinite(sharedWidth)?sharedWidth*this.sidebarUnit():savedWidth !== null && savedWidth !== '' ? Number(savedWidth) : Number.isFinite(this.metadata?.view?.tocWidth) ? Number(this.metadata.view.tocWidth) : null;
    if (initialSaved !== null && Number.isFinite(initialSaved)) {
      this.applyTocWidth(initialSaved, {persist: false, snapStrip: true});
    } else {
      this.tocWidth = info.defaultWidth;
      this.tocStrip = false;
      if (info.resizer) info.resizer.setAttribute('aria-valuenow', String(this.tocWidth));
    }
    this.setupDocumentTopbar();
    this.setupDocumentSidebar();
    return info;
  }
  setupDocumentSidebar() {
    const sidebar=this.tocResize?.sidebar;
    if(this.preparing||this.disposed||!sidebar?.isConnected)return;
    this.applyOutlineEdits();
    this.applyBookVolumeSummaries();
    this.syncTocSecurityWarnings();
    if(!this.callbacks?.onSidebarView)return;
    if(this.documentSidebarUI?.isConnected&&sidebar.contains(this.documentSidebarUI))return;
    const panel=this.doc.createElement('section');panel.setAttribute('data-librememo-ui','');panel.setAttribute('data-librememo-doc-sidebar-ui','');
    // Keep the source TOC in place; the native search is parked separately below.
    // Exported books use .nav-head > strong, not necessarily a heading tag.
    // Do not mistake a chapter named "목차" or an editor tab for this label.
    const title=[...sidebar.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"],.nav-head > strong')].find(node=>node.textContent.trim()==='목차'&&!node.closest('[data-librememo-ui],#reader-tree,details,summary,a,button'));
    title?.setAttribute('data-librememo-redundant-toc-title','');
    sidebar.setAttribute('data-librememo-native-sidebar','');sidebar.prepend(panel);this.documentSidebarUI=panel;
    panel.addEventListener('click',event=>{if(!event.target.closest('[data-librememo-book-search]'))event.stopPropagation();});
    this.setupDocumentBookSearch();
    this.showDocumentSidebarView(this.documentSidebarMode||'outline');
    if(!this.initialTocCollapsed){this.initialTocCollapsed=true;this.collapseDocumentToc();}
  }
  applyBookVolumeSummaries(){
    if(!this.doc||this.disposed)return;
    const tree=this.doc.getElementById('reader-tree');if(!tree)return;
    const manifestNode=this.doc.getElementById('book-manifest');if(!manifestNode?.textContent)return;
    let manifest;try{manifest=JSON.parse(manifestNode.textContent);}catch{return;}
    if(!BOOK_FORMATS.includes(manifest?.format)||!Array.isArray(manifest.volumes)||!manifest.volumes.length)return;
    const groups=[...tree.children].filter(node=>node.localName==='details'&&node.classList?.contains('toc-volume'));
    if(!groups.length||groups.length!==manifest.volumes.length)return;
    groups.forEach((group,index)=>{
      const volume=manifest.volumes[index];
      const summary=[...group.children].find(node=>node.localName==='summary');
      if(!summary||summary.hasAttribute('data-librememo-toc-edited'))return;
      const badge=[...summary.children].find(node=>node.localName==='small');
      if(!badge||badge.closest('[data-librememo-ui]'))return;
      const formatted=formatBookVolumeSummary(volume);if(!formatted)return;
      const expectedRaw=String(Array.isArray(volume?.sections)?volume.sections.length:'');
      const existingRaw=[...badge.children].find(node=>node.hasAttribute?.('data-librememo-toc-count-raw'));
      const existingLabel=[...badge.children].find(node=>node.hasAttribute?.('data-librememo-toc-count-label'));
      if(existingRaw&&existingLabel){
        if(existingLabel.textContent!==formatted)existingLabel.textContent=formatted;
        if(!badge.hasAttribute('data-librememo-toc-count'))badge.setAttribute('data-librememo-toc-count','');
        return;
      }
      const rawText=String(badge.textContent||'').trim();
      if(!/^\d+$/.test(rawText)||(expectedRaw&&rawText!==expectedRaw))return;
      const raw=this.doc.createElement('span');
      raw.setAttribute('data-librememo-toc-count-raw','');raw.hidden=true;raw.setAttribute('aria-hidden','true');
      raw.append(...badge.childNodes);
      const label=this.doc.createElement('span');
      label.setAttribute('data-librememo-ui','');label.setAttribute('data-librememo-toc-count-label','');
      label.textContent=formatted;
      badge.setAttribute('data-librememo-toc-count','');
      badge.replaceChildren(raw,label);
    });
  }
  syncTocSecurityWarnings(){
    const sidebar=this.tocResize?.sidebar;if(!sidebar?.isConnected)return;
    // Mark the smallest warning containers, preserving source nodes, links and
    // text offsets. Never turn an entire branch or the sidebar into an alert.
    const containsWarning=new WeakSet();
    for(const node of [...sidebar.querySelectorAll('*')].reverse()){
      if(node.closest('script,style,noscript,template,[data-librememo-ui]'))continue;
      const descendant=[...node.children].some(child=>containsWarning.has(child));
      const warning=!descendant&&isSecurityWarning(node.textContent);
      node.toggleAttribute('data-librememo-security-warning',warning);
      if(warning||descendant)containsWarning.add(node);
    }
  }
  showDocumentSidebarView(mode,{reveal=true}={}) {
    if(!['outline','search','annotations','bookmarks'].includes(mode)||!this.documentSidebarUI?.isConnected)return;
    const sidebar=this.tocResize.sidebar,previous=this.documentSidebarMode||'outline';
    this.setupDocumentBookSearch();
    const search=this.documentBookSearchHost;
    // Park the live source controls outside the region about to be re-rendered.
    if(search){search.hidden=true;this.documentSidebarUI.append(search);}
    if(mode!=='outline'&&this.tocStrip){
      this.applyTocWidth(Math.max(TOC_STRIP_SNAP*this.sidebarUnit(),this.tocExpandedWidth||this.tocDefaultWidth||TOC_DEFAULT),{persist:true,snapStrip:true});
      this.syncAfterTocResize();
    }
    if(previous==='outline'&&mode!=='outline')this.documentTocScrollTop=sidebar.scrollTop;
    this.documentSidebarMode=mode;sidebar.setAttribute('data-librememo-sidebar-view',mode);
    this.callbacks.onSidebarView(mode,this.documentSidebarUI,this);
    if(search){if(mode==='search'){this.documentSidebarUI.querySelector('.sidebar-content').prepend(search);search.hidden=false;}else this.documentSidebarUI.append(search);}
    this.syncDocumentBookSearchResults();
    if(mode==='outline'){this.applyOutlineEdits();this.applyBookVolumeSummaries();this.syncTocSecurityWarnings();}
    if(reveal&&!this.tocStrip)this.setDocumentSidebarDrawer(true);
    if(mode==='outline'&&Number.isFinite(this.documentTocScrollTop))sidebar.scrollTop=this.documentTocScrollTop;
    else if(mode!==previous)sidebar.scrollTop=0;
  }
  refreshDocumentSidebar() {
    this.callbacks.onSidebarCounts?.(this.documentSidebarUI,this);
    if(['annotations','bookmarks'].includes(this.documentSidebarMode))this.showDocumentSidebarView(this.documentSidebarMode,{reveal:false});
  }
  setDocumentSidebarDrawer(open){
    if(this.tocResize?.sidebar?.id!=='reader-nav')return;
    if(!this.doc.documentElement.hasAttribute('data-librememo-compact-ui')&&this.doc.defaultView?.getComputedStyle?.(this.tocResize.sidebar)?.position!=='fixed')return;
    this.doc.body.classList.toggle('toc-open',open);
    this.doc.getElementById('reader-menu')?.setAttribute('aria-expanded',String(open));
    this.runtime?.setSidebar?.(!!open);
  }
  toggleDocumentSidebar(open){
    if(!this.documentSidebarUI?.isConnected)return;
    if(open==null)open=this.doc.documentElement.hasAttribute('data-librememo-compact-ui')?!this.doc.documentElement.hasAttribute('data-librememo-sidebar-open')&&!this.doc.body.classList.contains('toc-open'):this.tocStrip;
    if(this.doc.documentElement.hasAttribute('data-librememo-compact-ui'))this.doc.documentElement.toggleAttribute('data-librememo-sidebar-open',open);
    const unit=this.sidebarUnit();this.applyTocWidth(open?Math.max(TOC_STRIP_SNAP*unit,this.tocExpandedWidth||300*unit):TOC_MIN*unit,{persist:false,snapStrip:true});
    if(open)this.showDocumentSidebarView(this.documentSidebarMode||'outline');
    else {this.doc.getElementById('reader-close')?.click();this.setDocumentSidebarDrawer(false);}
    this.syncAfterTocResize();this.updateReadingControls();this.callbacks.onView?.();
  }
  collapseDocumentToc() {
    this.outlineAllCollapsed=true;
    this.outlineTreeOpen?.clear();
    const panel=this.host?.ownerDocument?.getElementById('sidebar');
    if(panel?.annotationReader===this)for(const group of panel.querySelectorAll('[data-outline-group]')){group.open=false;group.removeAttribute('open');}
    const sidebar=this.tocResize?.sidebar;
    if(this.preparing||this.disposed||!sidebar?.isConnected)return;
    // Keep source nodes/listeners and the app panel; only fold source TOC branches.
    for(const group of sidebar.querySelectorAll('details')){
      if(group.closest('[data-librememo-ui]'))continue;
      group.open=false;group.removeAttribute('open');
      this.runtime?.setDetailsOpen?.(group,false);
    }
    const folded=new Set();
    for(const trigger of sidebar.querySelectorAll('[aria-expanded],[aria-controls],[data-target],[data-controls],[data-toggle],.toc-header,.toc-title,.toc-toggle,.toc-cat,.group-header,.section-header,.folder')){
      let container;try{container=this.findTocSubContainer(trigger);}catch{continue;}
      if(!container||container===sidebar||container.closest('[data-librememo-ui]')||(this.documentSidebarUI&&container.contains(this.documentSidebarUI))||folded.has(container))continue;
      folded.add(container);this.toggleTocSubContainer(trigger,container,false);
    }
  }
  setupDocumentBookSearch() {
    const sidebar=this.tocResize?.sidebar;if(this.documentBookSearchHost||!sidebar)return;
    const input=[...sidebar.querySelectorAll('input')].find(node=>!node.closest('[data-librememo-ui]')&&/책\s*전체\s*검색/.test((node.getAttribute('placeholder')||'')+' '+(node.getAttribute('aria-label')||'')));
    if(!input)return;
    let unit=input;
    for(let parent=input.parentElement;parent&&parent!==sidebar;parent=parentOf(parent)){
      const search=parent.matches('form,label,[role="search"]')||/search|find/i.test((parent.id||'')+' '+(parent.className||''));
      if(parent.querySelector('#reader-tree,[data-librememo-doc-sidebar-ui]')||(!search&&parent.querySelector('details,summary,h1,h2,h3,.nav-head')))break;
      if(search)unit=parent;
    }
    const parts=[unit];
    for(let sibling=unit.nextElementSibling;sibling&&/search|find/i.test((sibling.id||'')+' '+(sibling.className||''))&&!sibling.matches('#reader-tree')&&!sibling.querySelector('#reader-tree');sibling=sibling.nextElementSibling)parts.push(sibling);
    const host=this.doc.createElement('div');host.setAttribute('data-librememo-book-search','');host.className='sidebar-book-search';host.setAttribute('role','group');host.setAttribute('aria-label',t('책 전체 검색'));host.hidden=true;
    parts.forEach((node,index)=>{
      const key=String(index),slot=this.doc.createElement('span');slot.setAttribute('data-librememo-book-search-slot',key);slot.hidden=true;
      // Source UI text used to contribute to body offsets. Keep its original
      // text (not scripts/styles) in the hidden slot so existing anchors do not shift.
      slot.textContent=textIndex(this.doc,node).text;
      node.before(slot);node.setAttribute('data-librememo-book-search-part',key);host.append(node);
    });
    // Keep the source field as the committed value. Its listeners (including
    // delegated or delayed listeners in the isolated book) never see drafts.
    input.setAttribute('data-librememo-book-search-original','');
    const controls=Array.from(host.querySelectorAll('button,input[type=button],input[type=submit],input[type=reset]'));
    const reset=controls.find(node=>node.type==='reset'||/clear|reset|지우기|초기화/i.test([node.id,node.name,node.title,node.textContent,node.value].join(' ')));
    const submit=controls.find(node=>node!==reset&&(node.type==='submit'||/^(?:검색|찾기|search|find)$/i.test((node.textContent||node.value||'').trim())));
    for(const control of [reset,submit])control?.setAttribute('data-librememo-book-search-original','');
    const publish=(value,action)=>{
      input.value=value;
      input.dispatchEvent(new this.doc.defaultView.Event('input',{bubbles:true}));
      action?.click();
    };
    addBookSearchField(host,{
      id:'librememo-native-book-query',clearId:'librememo-native-book-clear',draft:input.value,submitted:input.value,
      onSubmit:value=>publish(value,submit),
      onClear:()=>{
        if(!input.value)return;
        if(reset){input.value='';reset.click();this.syncDocumentBookSearchResults();}
        else publish('');
      }
    });
    this.documentBookSearchHost=host;
    this.documentBookSearchInput=input;
    // Packed readers render their actual search results in the original TOC.
    // Keep that live tree (including its handlers), not just the count beside
    // the input. It is returned to its original position for the outline view.
    const tree=sidebar.querySelector('#reader-tree');
    if(tree&&!host.contains(tree)){
      this.documentBookSearchTree=tree;
      const results=this.doc.createElement('section');results.className='sidebar-book-results';results.setAttribute('aria-label',t('책 전체 검색 결과'));results.hidden=true;
      const hint=this.doc.createElement('p');hint.className='sidebar-book-search-hint';hint.textContent=t('검색 결과를 누르면 해당 장의 검색어로 이동합니다.');
      const navigation=this.doc.createElement('div');navigation.className='search-navigation';
      const status=this.doc.createElement('span');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
      navigation.append(status);
      for(const [direction,label,name] of [[-1,t('이 장의 이전 검색어'),'back'],[1,t('이 장의 다음 검색어'),'forward']]){
        const button=this.doc.createElement('button');button.type='button';button.className='icon-button';button.setAttribute('data-book-search-step',String(direction));button.setAttribute('aria-label',label);button.title=label;button.innerHTML=icon(name,14);button.disabled=true;
        button.onclick=()=>this.stepDocumentBookSearch(direction);navigation.append(button);
      }
      results.append(hint,navigation);host.append(results);this.documentBookSearchResults=results;this.documentBookSearchStatus=status;
      host.addEventListener('click',event=>{
        const target=event.target.closest?.('a[href],button[data-section],button[data-key]');
        if(!target||!tree.contains(target)||!input.value.trim())return;
        const section=this.documentBookSearchSection(target);if(!section)return;
        event.preventDefault();void this.jumpDocumentBookSearch(section,input.value.trim());
      },true);
    }
    const observed=[...(this.documentBookSearchTree?[this.documentBookSearchTree]:[]),...parts.filter(part=>part.localName!=='input')];
    if(observed.length&&this.doc.defaultView?.MutationObserver){
      const observer=new this.doc.defaultView.MutationObserver(()=>{this.syncDocumentBookSearchResults();this.normalizeDocumentBookSearchEmptyText();});
      for(const target of observed)observer.observe(target,{subtree:true,childList:true,characterData:true});
      this.documentBookSearchObserver=observer;
    }
    host.addEventListener('input',event=>{if(event.target===input){this.syncDocumentBookSearchResults();this.normalizeDocumentBookSearchEmptyText();}});
    host.addEventListener('click',()=>{this.syncDocumentBookSearchResults();this.normalizeDocumentBookSearchEmptyText();});
    this.normalizeDocumentBookSearchEmptyText();
  }
  normalizeDocumentBookSearchEmptyText() {
    if(!this.doc||this.disposed)return;
    const roots=[];
    if(this.documentBookSearchHost?.isConnected){
      for(const part of this.documentBookSearchHost.querySelectorAll('[data-librememo-book-search-part]')){
        if(part.localName!=='input')roots.push(part);
      }
    }
    if(this.documentBookSearchTree?.isConnected&&!roots.includes(this.documentBookSearchTree))roots.push(this.documentBookSearchTree);
    if(!roots.length)return;
    const skip='a,button,summary,input,textarea,select,script,style,noscript,template,[data-librememo-ui],[data-librememo-book-search-slot],[data-librememo-book-search-empty-raw]';
    const makePair=(nodes,replacement)=>{
      const raw=this.doc.createElement('span');
      raw.setAttribute('data-librememo-book-search-empty-raw','');raw.hidden=true;raw.setAttribute('aria-hidden','true');
      raw.append(...nodes);
      const label=this.doc.createElement('span');
      label.setAttribute('data-librememo-ui','');label.setAttribute('data-librememo-book-search-empty-label','');
      label.textContent=replacement;
      return [raw,label];
    };
    const visit=el=>{
      if(!el||el.nodeType!==1||el.matches?.(skip))return;
      const children=[...el.children];
      const existingRaw=children.find(node=>node.hasAttribute?.('data-librememo-book-search-empty-raw'));
      const existingLabel=children.find(node=>node.hasAttribute?.('data-librememo-book-search-empty-label'));
      if(existingRaw&&existingLabel){
        const replacement=normalizeBookSearchEmptyMessage(existingRaw.textContent);
        if(!replacement){
          existingLabel.remove();existingRaw.replaceWith(...existingRaw.childNodes);
          el.removeAttribute('data-librememo-book-search-empty');
        }else{
          if(existingLabel.textContent!==replacement)existingLabel.textContent=replacement;
          if(!el.hasAttribute('data-librememo-book-search-empty'))el.setAttribute('data-librememo-book-search-empty','');
        }
        for(const child of children)if(child!==existingRaw&&child!==existingLabel)visit(child);
        return;
      }
      if(el.hasAttribute('data-librememo-book-search-empty'))el.removeAttribute('data-librememo-book-search-empty');
      if(children.length){
        for(const child of children)visit(child);
        for(const node of [...el.childNodes]){
          if(node.nodeType!==3)continue;
          const replacement=normalizeBookSearchEmptyMessage(node.nodeValue);
          if(!replacement)continue;
          const [raw,label]=makePair([node.cloneNode(false)],replacement);
          el.setAttribute('data-librememo-book-search-empty','');
          node.replaceWith(raw,label);
        }
        return;
      }
      const replacement=normalizeBookSearchEmptyMessage(el.textContent);
      if(!replacement)return;
      const [raw,label]=makePair([...el.childNodes],replacement);
      el.setAttribute('data-librememo-book-search-empty','');
      el.replaceChildren(raw,label);
    };
    for(const root of roots)visit(root);
  }
  documentBookSearchSection(node) {
    let key=node.dataset.section||node.dataset.key||'',href=node.getAttribute('href')||'';
    if(href.startsWith('#')){try{key=decodeURIComponent(href.slice(1));}catch{return '';}}
    return this.annotationBookPaths().has(key)?key:'';
  }
  syncDocumentBookSearchResults() {
    const tree=this.documentBookSearchTree,results=this.documentBookSearchResults;if(!tree||!results)return;
    const query=this.documentBookSearchInput.value.trim(),active=this.documentSidebarMode==='search'&&!!query;
    if(query!==this.documentBookSearchQuery){
      this.documentBookSearchQuery=query;this.bookSearchJumpGeneration=(this.bookSearchJumpGeneration||0)+1;this.cancelBookSearchJump?.();this.bookSearchHit=null;this.clearDocumentBookSearchHighlight();
      this.documentBookSearchStatus.textContent='';
    }
    if(active&&!results.contains(tree)){
      const slot=this.doc.createElement('span');slot.hidden=true;slot.setAttribute('data-librememo-book-search-slot','results');slot.textContent=textIndex(this.doc,tree).text;
      tree.before(slot);tree.setAttribute('data-librememo-book-search-part','results');results.insertBefore(tree,results.lastElementChild);this.documentBookSearchTreeSlot=slot;
    }else if(!active&&this.documentBookSearchTreeSlot){
      this.documentBookSearchTreeSlot.replaceWith(tree);tree.removeAttribute('data-librememo-book-search-part');this.documentBookSearchTreeSlot=null;
      for(const [group,wasOpen] of this.documentBookSearchGroups||[])if(group.isConnected){group.toggleAttribute('open',wasOpen);group.removeAttribute('data-librememo-book-search-open');}
      this.documentBookSearchGroups=new Map();this.bookSearchJumpGeneration=(this.bookSearchJumpGeneration||0)+1;this.cancelBookSearchJump?.();
    }
    results.hidden=!active;
    if(active){
      this.documentBookSearchGroups ||= new Map();
      for(const group of this.documentBookSearchGroups.keys())if(!group.isConnected)this.documentBookSearchGroups.delete(group);
      for(const group of tree.querySelectorAll('details'))if(!this.documentBookSearchGroups.has(group)){const wasOpen=group.hasAttribute('open');this.documentBookSearchGroups.set(group,wasOpen);group.setAttribute('data-librememo-book-search-open',String(wasOpen));group.setAttribute('open','');}
    }else this.applyBookVolumeSummaries();
    this.normalizeDocumentBookSearchEmptyText();
    for(const button of results.querySelectorAll('[data-book-search-step]'))button.disabled=!this.bookSearchHit||this.bookSearchHit.count<2||this.bookSearchHit.section!==currentSection(this.doc);
  }
  clearDocumentBookSearchHighlight() {
    this.doc.defaultView.CSS?.highlights?.delete('librememo-book-search');
    const clear=()=>{
      this.bookSearchMarks ||= [...this.doc.querySelectorAll('[data-librememo-book-search-hit]')];
      for(const mark of this.bookSearchMarks)if(mark.isConnected)mark.replaceWith(...mark.childNodes);
      this.bookSearchMarks=[];
    };
    if(this.searchIndexCache)this.searchIndexCache.mutate(null,clear,false);else clear();
  }
  stepDocumentBookSearch(direction=0,{move=true}={}) {
    this.clearDocumentBookSearchHighlight();
    const hit=this.bookSearchHit,content=this.doc.getElementById('reader-content');
    if(!hit||hit.query!==this.documentBookSearchInput?.value.trim()||!content)return false;
    if(hit.section!==currentSection(this.doc)){this.documentBookSearchStatus.textContent=t('다른 검색 결과를 선택하세요.');this.syncDocumentBookSearchResults();return false;}
    const {index,results:matches}=this.searchCache().query(hit.query,content);
    hit.count=matches.length;
    if(!matches.length){this.documentBookSearchStatus.textContent=t('이 장의 제목·검색 정보는 일치하지만 본문에서 검색어를 찾지 못했습니다.');for(const button of this.documentBookSearchResults.querySelectorAll('[data-book-search-step]'))button.disabled=true;return false;}
    hit.position=(hit.position+direction+matches.length)%matches.length;
    const match=matches[hit.position],range=rangeFromOffsets(this.doc,match.start,match.end,index);if(!range)return false;
    const win=this.doc.defaultView;
    if(win.CSS?.highlights&&win.Highlight)win.CSS.highlights.set('librememo-book-search',new win.Highlight(range));
    else this.bookSearchMarks=this.searchCache().mutate(index,()=>wrapOffsets(this.doc,match.start,match.end,{'data-librememo-search':'','data-librememo-book-search-hit':''},'background:#f0a85b80;outline:2px solid #df9057;border-radius:2px;color:inherit',index));
    if(move)this.showTarget(range);
    this.documentBookSearchStatus.textContent=t('이 장에서 {position} / {total}',{position:hit.position+1,total:matches.length+(matches.length===3000?'+':'')});
    for(const button of this.documentBookSearchResults.querySelectorAll('[data-book-search-step]'))button.disabled=matches.length<2;
    return true;
  }
  async jumpDocumentBookSearch(section,query) {
    this.syncDocumentBookSearchResults();
    this.cancelBookSearchJump?.();const generation=this.bookSearchJumpGeneration=(this.bookSearchJumpGeneration||0)+1;
    if(!query||!this.annotationBookPaths().has(section))return false;
    this.bookSearchHit=null;this.syncDocumentBookSearchResults();this.documentBookSearchStatus.textContent=t('검색어가 있는 장을 여는 중…');
    try{
      if(currentSection(this.doc)!==section){
        const loaded=await new Promise(resolve=>{
          let settled=false;
          const finish=value=>{if(settled)return;settled=true;observer.disconnect();clearTimeout(timer);this.cancelBookSearchJump=null;resolve(value);};
          const ready=()=>currentSection(this.doc)===section&&!this.doc.getElementById('reader-status')?.textContent.trim();
          const observer=new this.doc.defaultView.MutationObserver(()=>{if(ready())finish(true);});
          const timer=setTimeout(()=>finish(false),15000);this.cancelBookSearchJump=()=>finish(false);
          observer.observe(this.doc.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['data-section']});
          try{this.doc.defaultView.location.hash=encodeURIComponent(section);if(ready())finish(true);}catch{finish(false);}
        });
        if(this.disposed||generation!==this.bookSearchJumpGeneration||this.documentSidebarMode!=='search'||query!==this.documentBookSearchInput.value.trim())return false;
        if(!loaded)throw new Error(t('검색 결과의 장을 불러오지 못했습니다. 결과를 다시 선택해 주세요.'));
        this.dynamicRoots?.add(this.doc.getElementById('reader-content'));await this.refreshDynamicDocument();
      }
      if(this.disposed||generation!==this.bookSearchJumpGeneration||this.documentSidebarMode!=='search'||query!==this.documentBookSearchInput.value.trim())return false;
      this.bookSearchHit={section,query,position:0};this.render();this.measure();
      const found=this.stepDocumentBookSearch();if(!found)this.jump(this.doc.getElementById('reader-content'));
      this.callbacks.onView?.();return true;
    }catch(error){if(!this.disposed&&generation===this.bookSearchJumpGeneration){this.documentBookSearchStatus.textContent=error.message;this.callbacks.onError?.(error);}return false;}
  }
  applyTocWidth(value, {persist = false, snapStrip = true} = {}) {
    const info = this.tocResize?.sidebar?.isConnected ? this.tocResize : this.ensureDocumentTocResize();
    if (!info?.sidebar?.isConnected) return TOC_DEFAULT;
    const width = this.clampTocWidth(value, snapStrip);
    const unit=this.sidebarUnit(),strip = width < TOC_STRIP_SNAP*unit;
    if (!strip && (persist || width >= 96*unit)) {
      this.tocExpandedWidth = width;
      if (persist) { try { this.storage()?.setItem(TOC_EXPANDED_WIDTH_KEY, String(width/unit)); } catch { /* ignore */ } }
    }
    if (!persist && this.tocApplied && width === this.tocWidth && strip === this.tocStrip) return width;
    const prevStrip = !!this.tocStrip;
    if (strip && !prevStrip) {
      this.documentSidebarUI?.cancelOutlineRename?.();
      this.tocScrollTop = info.sidebar.scrollTop || 0;
    }
    this.tocWidth = width;
    this.tocResizedWidth = width;
    this.tocStrip = strip;
    const {sidebar, sidebarItem, resizer, layoutParent, layoutKind, chain, mainNodes, initialTokens, sidebarTrackIndex, mainTrackIndex} = info;
    if (!this.tocApplied) {
      this.tocApplied = true;
      this.doc.documentElement.setAttribute('data-librememo-toc-active', '');
      sidebar.setAttribute('data-librememo-toc-sidebar', '');
      for (const node of chain || []) if (node !== sidebar) node.setAttribute('data-librememo-toc-item', '');
      for (const node of mainNodes || []) node.setAttribute('data-librememo-toc-main', '');
      if (layoutKind === 'grid' && layoutParent && initialTokens.length >= 2 && sidebarTrackIndex >= 0) layoutParent.setAttribute('data-librememo-sidebar-grid', '');
      else if (layoutKind === 'flex' && sidebarItem) sidebarItem.setAttribute('data-librememo-sidebar-flex', '');
      if (resizer) resizer.setAttribute('data-librememo-toc-resizer-bound', '');
    }
    const px = width + 'px';
    this.doc.documentElement.style?.setProperty?.('--librememo-toc-width', px);
    this.doc.body.style?.setProperty?.('--librememo-toc-width', px);
    if (layoutParent) layoutParent.style?.setProperty?.('--librememo-toc-width', px);
    for (const node of chain || [sidebar]) node.style?.setProperty?.('--librememo-toc-width', px);
    if (resizer) resizer.style?.setProperty?.('--librememo-toc-width', px);
    if (sidebarItem && sidebarItem !== sidebar && (strip !== prevStrip || persist)) {
      for (const node of chain || []) if (node !== sidebar) node.toggleAttribute('data-librememo-toc-item-strip', strip);
    }
    if (strip !== prevStrip || persist || sidebar.hasAttribute('data-librememo-toc-strip') !== strip) {
      sidebar.toggleAttribute('data-librememo-toc-strip', strip);
      sidebar.toggleAttribute('data-librememo-toc-collapsed', strip);
    }
    if (layoutKind === 'grid' && layoutParent && initialTokens.length >= 2 && sidebarTrackIndex >= 0) {
      const columns = initialTokens.map((token, idx) => idx === sidebarTrackIndex ? px : idx === mainTrackIndex ? 'minmax(0,1fr)' : token).join(' ');
      layoutParent.style?.setProperty?.('--librememo-toc-grid-columns', columns);
    }
    if (resizer && info.resizerFollowsRightEdge) {
      if (!info.resizerLeftChecked && Math.abs(width - info.defaultWidth) >= 2) {
        info.resizerLeftChecked = true;
        const sNow = (sidebarItem || sidebar).getBoundingClientRect?.();
        const rNow = resizer.getBoundingClientRect?.();
        if (sNow?.width > 0 && rNow && Math.abs((rNow.left + rNow.width / 2) - sNow.right) > 6) {
          info.syncResizerLeft = true;
          if (!resizer.hasAttribute('data-librememo-toc-resizer-bound-left')) {
            resizer.setAttribute('data-librememo-toc-resizer-bound-left', resizer.style?.getPropertyValue?.('left') || '');
          }
        }
      }
      if (info.syncResizerLeft) {
        const baseLeft = this.tocDrag ? this.tocDrag.sidebarLeft : ((sidebarItem || sidebar).getBoundingClientRect?.().left || 0);
        resizer.style?.setProperty?.('left', (baseLeft + width + info.resizerEdgeOffset) + 'px', 'important');
      }
    }
    if (!strip && prevStrip && this.tocScrollTop != null) info.sidebar.scrollTop = this.tocScrollTop;
    if (persist) {
      if (resizer) resizer.setAttribute('aria-valuenow', String(Math.round(width/unit)));
      try { this.storage()?.setItem(TOC_WIDTH_KEY, String(width/unit)); } catch { /* ignore */ }
      this.callbacks.onPreferenceChange?.();
      if (this.metadata?.view) this.metadata.view.tocWidth = width/unit;
      this.callbacks.onSidebarWidth?.(clamp((Number(value)||width)/unit,8,TOC_MAX));
    }
    return width;
  }
  syncAfterTocResize() {
    if (!this.nativeScroll) this.measure();
    if (this.metadata?.annotations?.some(a => !TEXT_TOOLS.includes(a.type))) this.renderDrawingLayer();
  }
  resetTocWidth() {
    const info = this.ensureDocumentTocResize();
    if (!info?.sidebar?.isConnected) return;
    const target = this.callbacks?.sidebarWidth?300*this.sidebarUnit():this.tocDefaultWidth || info.defaultWidth || TOC_DEFAULT;
    this.applyTocWidth(target, {persist: true, snapStrip: true});
    this.syncAfterTocResize();
  }
  eventDocX(event) {
    const point = event?.touches?.[0] || event?.changedTouches?.[0] || event;
    if (!point || !Number.isFinite(point.clientX)) return NaN;
    const hostDoc = this.host?.ownerDocument;
    const fromHost = hostDoc && hostDoc !== this.doc && (event.view === hostDoc.defaultView || event.target?.ownerDocument === hostDoc);
    if (fromHost) {
      const rect = this.tocDrag?.frameRect || this.frame?.getBoundingClientRect?.();
      if (rect) return (point.clientX - rect.left) / (this.zoom || 1);
    }
    return point.clientX;
  }
  isInsideTocSidebar(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return false;
    const sidebar = this.tocResize?.sidebar;
    const sidebarItem = this.tocResize?.sidebarItem;
    if (sidebar && (el === sidebar || sidebar.contains?.(el) || (sidebarItem && (el === sidebarItem || sidebarItem.contains?.(el))))) return true;
    return !!el.closest?.('[data-librememo-toc-sidebar],[data-librememo-toc-item],[data-librememo-native-sidebar],[data-librememo-doc-sidebar-ui],aside,nav,[role="navigation"],.toc,#toc,.sidebar,#sidebar');
  }
  isInsideTocOrTopbar(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return false;
    if (this.isInsideTocSidebar(el)) return true;
    if (this.topbarNode && (el === this.topbarNode || this.topbarNode.contains?.(el))) return true;
    return !!el.closest?.('[data-librememo-doc-topbar],[data-librememo-doc-topbar-item]');
  }
  isMobileSidebarInteraction(event) {
    const win = this.host?.ownerDocument?.defaultView || this.doc?.defaultView;
    const width = win?.innerWidth || this.viewport?.clientWidth || 0;
    if (width > 760) return false;
    if (width > 0) return true;
    return !!this.doc?.documentElement?.hasAttribute?.('data-librememo-compact-ui');
  }
  isBodyTouchTarget(node, event = null) {
    if (this.disposed || this.preparing || this.tocDrag) return false;
    if (event && this.isTocResizeTarget(event)) return false;
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el || this.isInsideTocOrTopbar(el) || this.isTocResizerNode(el)) return false;
    if (el.closest?.('#reader-menu,[data-action="toggle-sidebar"],[aria-controls="reader-nav"],[aria-controls="sidebar"],.reader-head,.topbar,#topbar,.top-bar,#top-bar,[data-librememo-ui],[data-librememo-reading-controls]')) return false;
    return true;
  }
  documentSidebarOpen() {
    if (!this.documentSidebarUI?.isConnected) return false;
    const compact = this.doc?.documentElement?.hasAttribute?.('data-librememo-compact-ui');
    const drawerOpen = this.doc?.documentElement?.hasAttribute?.('data-librememo-sidebar-open') || this.doc?.body?.classList?.contains?.('toc-open');
    return compact ? (this.tocResize?.sidebar?.id === 'reader-nav' ? drawerOpen : !this.tocStrip || drawerOpen) : !this.tocStrip;
  }
  dismissMobileSidebar(event, target = event?.target) {
    if (!this.isMobileSidebarInteraction(event) || !this.isBodyTouchTarget(target, event)) return false;
    let dismissed = false;
    if (this.callbacks.onDismissSidebar?.()) dismissed = true;
    if (this.documentSidebarUI?.isConnected) {
      if (this.documentSidebarOpen()) {
        this.toggleDocumentSidebar(false);
        dismissed = true;
      }
    } else if (this.tocResize?.sidebar?.isConnected && (!this.tocStrip || this.doc?.body?.classList?.contains?.('toc-open'))) {
      this.doc?.getElementById?.('reader-close')?.click();
      this.setDocumentSidebarDrawer(false);
      this.applyTocWidth(TOC_MIN * this.sidebarUnit(), {persist: false, snapStrip: true});
      this.syncAfterTocResize();
      dismissed = true;
    }
    return dismissed;
  }
  isInteractiveControl(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return false;
    if (this.isInsideTocOrTopbar(el)) return true;
    return !!el.closest?.('summary,button,[role="button"],input,select,textarea,label,[data-librememo-toc-resizer],[data-librememo-toc-resizer-bound]');
  }
  isTocResizerNode(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return false;
    const resizer = this.tocResize?.resizer;
    if (resizer && (el === resizer || resizer.contains?.(el))) return true;
    return !!el.closest?.('[data-librememo-toc-resizer],[data-librememo-toc-resizer-bound],.toc-resizer,#toc-resizer,[title*="목차 폭"],[aria-label*="목차 폭"]');
  }
  isTocResizeTarget(event) {
    const info = this.ensureDocumentTocResize();
    if (!info?.sidebar?.isConnected) return false;
    const {sidebar, sidebarItem} = info;
    const rawTarget = event?.touches?.[0]?.target || event?.target;
    const target = rawTarget?.nodeType === 1 ? rawTarget : rawTarget?.parentElement;
    if (this.isTocResizerNode(target)) return true;
    const isStrip = sidebar.hasAttribute('data-librememo-toc-strip');
    if (isStrip && target && (target === sidebar || sidebar.contains?.(target) || (sidebarItem && (target === sidebarItem || sidebarItem.contains?.(target))))) return true;
    if (!isStrip && target && target !== sidebar && target !== sidebarItem) return false;
    const rect = (sidebarItem || sidebar).getBoundingClientRect?.();
    const clientX = this.eventDocX(event);
    const clientY = (event?.touches?.[0] || event?.changedTouches?.[0] || event)?.clientY;
    return !!(rect && rect.width > 0 && Number.isFinite(clientX) && clientX >= rect.right - 10 && clientX <= rect.right + 12 && (!rect.height || clientY == null || (clientY >= rect.top - 4 && clientY <= rect.bottom + 4)));
  }
  startTocResize(event) {
    if (this.disposed || (event.button != null && event.button !== 0)) return false;
    if (!this.isTocResizeTarget(event)) return false;
    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();
    if (this.tocDrag) return true;
    const info = this.tocResize,unit=this.sidebarUnit();
    const {sidebar, sidebarItem, resizer} = info;
    try { resizer?.focus?.({preventScroll: true}); } catch { /* ignore */ }
    const boxNode = sidebarItem || sidebar;
    const rect = boxNode.getBoundingClientRect?.();
    const sidebarLeft = rect?.left || 0;
    const maxWidth = this.maxTocWidth();
    const frameRect = this.host?.ownerDocument !== this.doc ? this.frame?.getBoundingClientRect?.() : null;
    const initialWidth = Number.isFinite(this.tocWidth) ? this.tocWidth : (rect?.width >= TOC_MIN ? Math.round(rect.width) : info.defaultWidth);
    const clientX = this.eventDocX(event);
    const startX = Number.isFinite(clientX) ? clientX : sidebarLeft + initialWidth;
    const offset = Math.abs(startX - (sidebarLeft + initialWidth)) <= 24 ? startX - (sidebarLeft + initialWidth) : 0;
    const captureTarget = resizer || sidebar;
    const usePointer = event.pointerId != null;
    const state = {pointerId: event.pointerId, usePointer, startX, sidebarLeft, maxWidth, frameRect, initialWidth, offset, moved: false, expandedDuringDrag: false, target: captureTarget};
    this.tocDrag = state;
    this.doc.documentElement.setAttribute('data-librememo-toc-resizing', '');
    try { if (usePointer) captureTarget?.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    const hostDoc = this.host?.ownerDocument, hostWin = hostDoc?.defaultView, docWin = this.doc.defaultView || this.doc;
    const targets = [docWin, hostWin && hostWin !== docWin ? hostWin : null].filter(Boolean);
    const cleanup = () => {
      this.tocDrag = null;
      this.doc?.documentElement?.removeAttribute('data-librememo-toc-resizing');
      try { if (usePointer) state.target?.releasePointerCapture?.(state.pointerId); } catch { /* ignore */ }
      for (const t of targets) {
        if (usePointer) {
          t.removeEventListener?.('pointermove', move, true);
          t.removeEventListener?.('pointerup', end, true);
          t.removeEventListener?.('pointercancel', cancel, true);
        } else {
          t.removeEventListener?.('mousemove', move, true);
          t.removeEventListener?.('mouseup', end, true);
        }
      }
    };
    const move = e => {
      if (this.tocDrag !== state) return;
      if (usePointer && e.pointerId != null && e.pointerId !== state.pointerId) return;
      if (state.moved && e.buttons === 0) { end(e); return; }
      const x = this.eventDocX(e);
      const currentX = Number.isFinite(x) ? x : state.startX;
      if (Math.abs(currentX - state.startX) >= (state.initialWidth <= TOC_MIN*unit ? 6 : 1)) state.moved = true;
      if (!state.moved) return;
      e.preventDefault?.();
      const nextW = this.applyTocWidth(currentX - state.sidebarLeft - state.offset, {persist: false, snapStrip: false});
      if (nextW >= TOC_STRIP_SNAP*unit) state.expandedDuringDrag = true;
    };
    const end = e => {
      if (this.tocDrag !== state) return;
      if (usePointer && e?.pointerId != null && e.pointerId !== state.pointerId) return;
      cleanup();
      this.tocResizeJustEnded = true;
      setTimeout(() => { this.tocResizeJustEnded = false; }, 0);
      if (!state.moved) {
        if (state.initialWidth <= TOC_MIN*unit) {
          const restored = Math.max(TOC_STRIP_SNAP*unit, this.tocExpandedWidth || this.tocDefaultWidth || TOC_DEFAULT);
          this.applyTocWidth(restored, {persist: true, snapStrip: true});
          this.syncAfterTocResize();
        }
        return;
      }
      let next = this.tocWidth;
      if (state.initialWidth <= TOC_MIN*unit && next < TOC_STRIP_SNAP*unit && !state.expandedDuringDrag) {
        next = Math.max(TOC_STRIP_SNAP*unit, this.tocExpandedWidth || this.tocDefaultWidth || TOC_DEFAULT);
      }
      this.applyTocWidth(next, {persist: true, snapStrip: true});
      this.syncAfterTocResize();
    };
    const cancel = e => {
      if (this.tocDrag !== state) return;
      if (usePointer && e?.pointerId != null && e.pointerId !== state.pointerId) return;
      cleanup();
      if (state.moved) {
        this.applyTocWidth(this.tocWidth, {persist: true, snapStrip: true});
        this.syncAfterTocResize();
      }
    };
    for (const t of targets) {
      if (usePointer) {
        t.addEventListener?.('pointermove', move, true);
        t.addEventListener?.('pointerup', end, true);
        t.addEventListener?.('pointercancel', cancel, true);
      } else {
        t.addEventListener?.('mousemove', move, true);
        t.addEventListener?.('mouseup', end, true);
      }
    }
    return true;
  }
  handleTocDblClick(event) {
    if (this.isTocResizeTarget(event)) {
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      this.resetTocWidth();
      return true;
    }
    return false;
  }
  findTocEditableNode(target) {
    const hit = target?.nodeType === 1 ? target : target?.parentElement;
    const el = hit?.closest?.('[data-librememo-toc-edit]')?.parentElement || hit;
    const sidebar = this.tocResize?.sidebar;
    if (!el || !sidebar?.isConnected || !sidebar.contains(el)) return null;
    if (el.closest?.('[data-librememo-ui],[data-librememo-toc-resizer],[data-librememo-toc-resizer-bound],#reader-close,[data-librememo-redundant-toc-title],input,textarea,select')) return null;
    if (this.documentSidebarMode && this.documentSidebarMode !== 'outline') return null;
    const item = el.closest?.('a[href],summary,button,[role="button"],[role="treeitem"],[data-section],[data-key],.toc-header,.toc-title,.toc-cat,.group-header,.section-header,li');
    if (!item || !sidebar.contains(item) || item.closest?.('[data-librememo-ui]') || item.id === 'reader-close') return null;
    if (item.localName === 'li' && item.querySelector?.('a,summary,button,ul,ol,details')) return null;
    return this.originalTocNodeTitle(item) ? item : null;
  }
  tocEditableNodes() {
    const sidebar = this.tocResize?.sidebar;
    if (!sidebar?.isConnected) return [];
    return [...sidebar.querySelectorAll('a[href],summary,button,[role="button"],[role="treeitem"],[data-section],[data-key],.toc-header,.toc-title,.toc-cat,.group-header,.section-header,li')].filter(node =>
      !node.closest?.('[data-librememo-ui],[data-librememo-toc-resizer],[data-librememo-toc-resizer-bound],#reader-close,[data-librememo-redundant-toc-title]') &&
      node.id !== 'reader-close' &&
      (node.localName !== 'li' || !node.querySelector?.('a,summary,button,ul,ol,details')) &&
      this.originalTocNodeTitle(node)
    );
  }
  originalTocNodeTitle(node) {
    if (!node) return '';
    const orig = node.nextElementSibling?.hasAttribute?.('data-librememo-toc-original') ? node.nextElementSibling : null;
    const target = orig || node;
    if (target.querySelector?.('[data-librememo-ui]')) {
      const clone = target.cloneNode(true);
      for (const ui of clone.querySelectorAll('[data-librememo-ui]')) ui.remove();
      return String(clone.textContent || '').replace(/\s+/g, ' ').trim();
    }
    return String(target.textContent || '').replace(/\s+/g, ' ').trim();
  }
  tocNodeBookPath(node) {
    const sidebar = this.tocResize?.sidebar;
    if (!node || !sidebar?.contains?.(node)) return [];
    const path = [];
    for (let d = node.closest?.('details'); d && sidebar.contains(d); d = d.parentElement?.closest?.('details')) {
      const s = d.querySelector(':scope > summary');
      if (s && s !== node) {
        const t = this.originalTocNodeTitle(s);
        if (t) path.unshift(t);
      }
    }
    const self = this.originalTocNodeTitle(node);
    if (self) path.push(self);
    return path;
  }
  setTocNodeDisplayTitle(node, title) {
    if (!node?.isConnected || node.querySelector?.('[data-outline-edit-input]')) return;
    const origSibling = node.nextElementSibling?.hasAttribute?.('data-librememo-toc-original') ? node.nextElementSibling : null;
    const original = this.originalTocNodeTitle(node);
    if (!title || title === original) {
      if (origSibling) {
        node.replaceChildren(...origSibling.childNodes);
        origSibling.remove();
      }
      node.removeAttribute('data-librememo-toc-edited');
      return;
    }
    if (!origSibling) {
      const holder = this.doc.createElement('span');
      holder.setAttribute('data-librememo-toc-original', '');
      holder.hidden = true;
      holder.append(...node.childNodes);
      node.after(holder);
    }
    const edit = this.doc.createElement('span');
    edit.setAttribute('data-librememo-ui', '');
    edit.setAttribute('data-librememo-toc-edit', '');
    edit.textContent = title;
    node.replaceChildren(edit);
    node.setAttribute('data-librememo-toc-edited', '');
  }
  async startTocNodeEdit(node) {
    if (!node?.isConnected || node.querySelector?.('[data-outline-edit-input]')) return false;
    const originalTitle = this.originalTocNodeTitle(node);
    const currentText = (() => {
      if (!node.querySelector?.('[data-librememo-toc-count-raw]')) return String(node.textContent || '');
      const clone = node.cloneNode(true);
      for (const raw of clone.querySelectorAll('[data-librememo-toc-count-raw]')) raw.remove();
      for (const label of clone.querySelectorAll('[data-librememo-toc-count-label]')) label.before(' ');
      return String(clone.textContent || '');
    })();
    const currentTitle = currentText.replace(/\s+/g, ' ').trim() || originalTitle;
    if (typeof this.callbacks?.requestOutlineTitle === 'function') {
      const next = await this.callbacks.requestOutlineTitle({node, title: currentTitle, originalTitle, sourceKind: 'toc'}, this);
      if (typeof next === 'string' && next.trim()) this.editTocSidebarNode(node, next);
      return true;
    }
    const wasEdited = node.hasAttribute('data-librememo-toc-edited');
    const origSibling = node.nextElementSibling?.hasAttribute?.('data-librememo-toc-original') ? node.nextElementSibling : null;
    if (!origSibling) {
      const holder = this.doc.createElement('span');
      holder.setAttribute('data-librememo-toc-original', '');
      holder.hidden = true;
      holder.append(...node.childNodes);
      node.after(holder);
    }
    const input = this.doc.createElement('input');
    input.type = 'text';
    input.className = 'outline-edit-input';
    input.setAttribute('data-librememo-ui', '');
    input.setAttribute('data-outline-edit-input', '');
    input.setAttribute('aria-label', t('목차 제목 수정'));
    input.value = currentTitle;
    node.replaceChildren(input);
    node.setAttribute('data-librememo-toc-edited', '');
    let done = false;
    const finish = commit => {
      if (done) return;
      done = true;
      const next = commit ? input.value.replace(/\s+/g, ' ').trim() : currentTitle;
      input.removeAttribute('data-outline-edit-input');
      if (commit && next && next !== currentTitle) {
        this.editTocSidebarNode(node, next);
      } else {
        this.setTocNodeDisplayTitle(node, wasEdited ? currentTitle : originalTitle);
      }
    };
    for (const type of ['click', 'dblclick', 'pointerdown', 'mousedown']) {
      input.addEventListener(type, e => e.stopPropagation());
    }
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true), {once: true});
    input.focus();
    input.select?.();
    return true;
  }
  handleTocKeydown(event) {
    if (!this.isTocResizerNode(event.target)) return false;
    const info = this.ensureDocumentTocResize();
    if (!info?.sidebar?.isConnected) return false;
    const current = Number.isFinite(this.tocWidth) ? this.tocWidth : info.defaultWidth;
    const unit=this.sidebarUnit(),next=sidebarWidthAction(event.key,current/unit,{max:this.maxTocWidth()/unit,defaultWidth:this.callbacks?.sidebarWidth?300:this.tocDefaultWidth||info.defaultWidth||TOC_DEFAULT,expanded:(this.tocExpandedWidth||300*unit)/unit,shiftKey:event.shiftKey});
    if(next!==null){
      event.preventDefault();event.stopPropagation();event.stopImmediatePropagation?.();
      this.applyTocWidth(next*unit,{persist:true,snapStrip:false});this.syncAfterTocResize();return true;
    }
    return false;
  }
  forwardWheel(event) {
    // The iframe is a separate event tree.  Move its actual scroll owner
    // directly so a wheel keeps working even when the source HTML cancels its
    // own wheel event or uses a custom root scroller.
    if (event.ctrlKey) return;
    const scale=event.deltaMode===1?16:event.deltaMode===2?this.viewport.clientHeight:1;
    const left=event.deltaX*scale,top=event.deltaY*scale,{timeStamp:at,clientX:x,clientY:y}=event,last=this.wheelFrom;
    // One movement stays with what it began on, as in a browser. Otherwise every box that comes under the pointer while the page
    // moves would catch it.
    const target=last?.target.isConnected&&at-last.at<300&&Math.hypot(x-last.x,y-last.y)<8?last.target:event.target;
    this.wheelFrom={target,at,x,y};
    this.scrollDocumentBy(target,left,top);
    event.preventDefault();
  }
  scrollDocumentBy(target,left,top,{touch=false}={}) {
    for(let node=target;node?.nodeType===1;node=parentOf(node)){
      if (node===this.doc.documentElement) break;
      if (node===this.doc.body && this.doc.scrollingElement===this.doc.documentElement) {
        const htmlStyle=this.doc.defaultView.getComputedStyle(this.doc.documentElement);
        if (!/hidden|clip/i.test(htmlStyle.overflowY) && this.doc.documentElement.scrollHeight>this.doc.documentElement.clientHeight+1) continue;
      }
      const style=this.doc.defaultView.getComputedStyle(node);
      const vertical=/auto|scroll|overlay/.test(style.overflowY)&&node.scrollHeight>node.clientHeight+1;
      const horizontal=/auto|scroll|overlay/.test(style.overflowX)&&node.scrollWidth>node.clientWidth+1;
      // Preserve normal scroll chaining. At the end of an inner panel, pass
      // the wheel on to the document root instead of swallowing it there.
      const canVertical=vertical&&(top<0&&node.scrollTop>0||top>0&&node.scrollTop<node.scrollHeight-node.clientHeight-1);
      const canHorizontal=horizontal&&(left<0&&node.scrollLeft>0||left>0&&node.scrollLeft<node.scrollWidth-node.clientWidth-1);
      if (canVertical || canHorizontal) {
        moveBy(node,left,top,touch);
        // A finger hardly ever moves straight down. What a wide table takes of that sideways does not hold back the page.
        if (canVertical || Math.abs(left) >= Math.abs(top)) return;
        left=0;
      }
    }
    if(this.nativeScroll) {
      // Beside the main box the page goes first, as in a browser. Where it stands still, the main box moves.
      const host=this.findAnnotationScrollHost(),page=host&&this.pageScroller(),at=page?.element.scrollTop;
      const root=host&&!(page.range>1&&(top<0&&at>0||top>0&&at<page.range-1))?host:this.doc.scrollingElement||this.doc.documentElement||this.doc.body;
      moveBy(root,left,top,touch);
    } else moveBy(this.viewport,left*(touch?this.zoom:1),top*(touch?this.zoom:1));
  }
  pointerCancel(event) {
    const id=event.pointerId;
    if(this.textMarkGesture?.pointerId===id)this.cancelTextMarkGesture();
    if(this.annotationDrag?.pointerId===id)this.cancelAnnotationDrag();
    if(this.middleScroll?.pointerId===id)this.stopMiddleScroll();
    if(this.gesture?.pointerId===id)this.cancelDrawingGesture();
    if(this.touchErase?.pointerId===id)this.touchErase=null;
  }
  cancelDrawingGesture() {
    if(!this.gesture)return;
    const gesture=this.gesture;this.gesture=null;
    this.preview?.remove();this.preview=null;
    try{gesture?.target?.releasePointerCapture?.(gesture.pointerId);}catch{/* A cancelled pointer may already have released capture. */}
  }
  touchScrollPoints(touches) {
    // In a static reader, scrolling its parent also moves the iframe beneath
    // the fingers. Include that offset so our own scroll cannot cancel the next delta.
    const bounds=this.frame?.getBoundingClientRect?.(),scale=this.zoom||1;
    return touches.map(t=>({id:t.identifier,x:t.clientX+(bounds?.left||0)/scale,y:t.clientY+(bounds?.top||0)/scale}));
  }
  startTouchScroll(event) {
    if(this.gesture?.pointerType==='pen'){
      if(event.cancelable)event.preventDefault();
      return;
    }
    if(event.touches.length<2&&!this.touchScroll){if(this.textMarkGesture&&event.cancelable)event.preventDefault();return;}
    this.touchErase=null;
    if(!this.touchScroll){
      // touch-action is fixed when a gesture begins. Cancelling a pen stroke
      // cannot restore native panning halfway through that gesture.
      const target=event.touches[0]?.target||event.target;
      const manual=!this.nativeScroll||TEXT_TOOLS.includes(this.tool)||DRAW_TOOLS.includes(this.tool)||['note','text'].includes(this.tool)||!!this.annotationDrag||[event.target,...event.touches].some(t=>(t.target||t).closest?.(LAYERS+',[data-librememo-id],[data-librememo-hit]'));
      this.touchScroll={target,manual};
      this.cancelTextMarkGesture();this.cancelAnnotationDrag();this.cancelDrawingGesture();this.stopMiddleScroll();
      this.callbacks.onSelectionDismiss?.();
    }
    const touches=[...event.touches].slice(0,2);
    this.touchScroll.points=touches.length===2?this.touchScrollPoints(touches):null;
    this.suppressAnnotationClick=performance.now()+500;
    if(this.touchScroll.manual&&event.cancelable)event.preventDefault();
  }
  moveTouchScroll(event) {
    const state=this.touchScroll;if(!state)return;
    if(state.manual){
      if(event.cancelable)event.preventDefault();
      event.stopPropagation();
      const previous=state.points,touches=[...event.touches];
      const matching=previous?.map(p=>touches.find(t=>t.identifier===p.id));
      if(matching?.every(Boolean)){
        const next=this.touchScrollPoints(matching);
        const left=previous.reduce((sum,p,i)=>sum+p.x-next[i].x,0)/2,top=previous.reduce((sum,p,i)=>sum+p.y-next[i].y,0)/2;
        this.scrollDocumentBy(state.target,left,top,{touch:true});
        state.points=next;
      }
    }
    this.suppressAnnotationClick=performance.now()+500;
  }
  endTouchScroll(event) {
    if(!this.touchScroll)return;
    this.suppressAnnotationClick=performance.now()+500;this.annotationDragEndedAt=performance.now();
    if(event.touches.length===0){this.touchScroll=null;letGo();}
    else this.startTouchScroll(event);
  }
  startMiddleScroll(event) {
    if (event.button!==1) return false;
    if (event.target.closest?.('a,button,input,textarea,select,[contenteditable]')) return false;
    event.preventDefault();
    if (this.middleScroll) {this.stopMiddleScroll();return true;}
    const state={pointerId:event.pointerId,x:event.clientX,y:event.clientY,dx:0,dy:0,moved:false,frame:0,target:event.target};
    this.middleScroll=state;
    event.target.setPointerCapture?.(event.pointerId);
    const tick=()=>{
      if (this.middleScroll!==state || this.disposed) return;
      const speed=value=>Math.abs(value)<8?0:Math.sign(value)*Math.min(48,(Math.abs(value)-8)/4);
      const left=speed(state.dx),top=speed(state.dy);
      if (left||top) {
        if(this.nativeScroll)moveBy(this.findAnnotationScrollHost()||this.doc.scrollingElement||this.doc.documentElement,left/this.zoom,top/this.zoom);
        else moveBy(this.viewport,left,top);
      }
      state.frame=this.doc.defaultView.requestAnimationFrame(tick);
    };
    state.frame=this.doc.defaultView.requestAnimationFrame(tick);
    return true;
  }
  moveMiddleScroll(event) {
    const state=this.middleScroll;
    if(!state || event.pointerId!==state.pointerId)return false;
    event.preventDefault?.();
    state.dx=event.clientX-state.x;state.dy=event.clientY-state.y;
    if(Math.abs(state.dx)>8 || Math.abs(state.dy)>8)state.moved=true;
    return true;
  }
  endMiddleScroll(event) {
    const state=this.middleScroll;
    if(!state || event.button!==1 || event.pointerId!==state.pointerId)return false;
    event.preventDefault();
    // Press-and-drag stops on release; a plain middle click latches until the
    // next click or Escape, matching the familiar browser auto-scroll gesture.
    if(state.moved)this.stopMiddleScroll();
    return true;
  }
  stopMiddleScroll() {
    if(!this.middleScroll)return;
    this.doc?.defaultView?.cancelAnimationFrame(this.middleScroll.frame);
    this.middleScroll.target?.releasePointerCapture?.(this.middleScroll.pointerId);
    this.middleScroll=null;
  }
  observeDynamicDocument() {
    if (!this.disposed) this.dynamicObserver?.observe(this.doc.documentElement,{childList:true,subtree:true,characterData:true});
  }
  scheduleDynamicRefresh() {
    if (this.disposed) return;
    this.dynamicDirty = true;
    clearTimeout(this.dynamicTimer);
    if(this.host?.hidden)return;
    this.dynamicTimer = setTimeout(() => this.refreshDynamicDocument().catch(error=>this.callbacks.onError?.(error)),400);
  }
  async refreshDynamicDocument() {
    // Navigation must await an existing restoration job, not mistake "already
    // running" for "finished" on the first import of a large exported book.
    if(this.dynamicTask)return this.dynamicTask;
    this.dynamicTask=this.refreshDynamicDocumentNow();
    try{return await this.dynamicTask;}finally{this.dynamicTask=null;}
  }
  async refreshDynamicDocumentNow() {
    if (this.disposed || this.host?.hidden || this.dynamicRunning) return;
    if (this.tocDrag) { this.scheduleDynamicRefresh(); return; }
    this.dynamicRunning = true;this.dynamicDirty = false;
    try {
      this.setupReadingControls();
      const body = this.doc.body;if (!body) return;
      body.setAttribute('data-librememo-anchor','body');
      let count=0,added=0,mainAdded=0,start=performance.now();
      const roots=[...(this.dynamicRoots || [body])].filter(root=>root?.isConnected);
      this.dynamicRoots?.clear();
      // A clock or a small generated paragraph must not rescan a 50,000-page book.
      const rootSet=new Set(roots);
      const unique=roots.filter(root=>{for(let parent=parentOf(root);parent;parent=parentOf(parent))if(rootSet.has(parent))return false;return true;});
      // Reserve IDs supplied by scripts before assigning any new IDs, including
      // when an already anchored paragraph arrives after the initial load.
      for (const root of unique) {
        for (const element of [root,...root.querySelectorAll('[data-librememo-anchor^="js"]')]) {
          const key = element.getAttribute('data-librememo-anchor');
          const index = /^js\d+$/.test(key) ? Number(key.slice(2)) : -1;
          if (Number.isSafeInteger(index) && index >= this.dynamicAnchor) this.dynamicAnchor = index + 1;
          if((++count&255)===0&&performance.now()-start>=10){await new Promise(resolve=>setTimeout(resolve,0));if(this.disposed)return;start=performance.now();}
        }
      }
      for(const root of unique){
        const inChrome = this.isInsideTocOrTopbar(root);
        const descendants = root.hasAttribute?.('data-librememo-anchor')
          ? root.querySelectorAll(':not([data-librememo-anchor])')
          : root.querySelectorAll('*');
        for(const element of [root,...descendants]){
          if (!element.closest('#'+LAYER_ID+', [data-librememo-ui], [data-librememo-mark], [data-librememo-search]') && !['script','style','meta','link','template'].includes(element.localName) && !element.hasAttribute('data-librememo-anchor')) {
            element.setAttribute('data-librememo-anchor','js'+this.dynamicAnchor++);
            added++;
            if (!inChrome && !this.isInsideTocOrTopbar(element)) mainAdded++;
          }
          if((++count&255)===0&&performance.now()-start>=10){await new Promise(resolve=>setTimeout(resolve,0));if(this.disposed)return;start=performance.now();}
        }
      }
      this.tocChecked = false;
      this.cachedOutline = null;
      this.ensureDocumentTocResize();
      const sidebar=this.tocResize?.sidebar;
      if(sidebar&&unique.some(root=>sidebar.contains(root)||root.contains(sidebar)))this.syncTocSecurityWarnings();
      if (added > 0) {
        this.initialHTML = null;
        this.measure();
        if (mainAdded > 0) this.render();
        this.callbacks.onView?.();
      }
      // Generated content may restore its own saved anchors, with no new IDs
      // to assign. Retry pending drawings without rebuilding all text marks.
      if (mainAdded === 0) this.renderDrawingLayer();
    } finally {
      this.dynamicRunning = false;
      if (this.dynamicDirty && !this.disposed) this.scheduleDynamicRefresh();
    }
  }
  textAtClick(event) {
    const doc=this.doc,target=event.target?.nodeType===1?event.target:event.target?.parentElement;
    if(!doc||target?.ownerDocument!==doc||!Number.isFinite(event.clientX)||!Number.isFinite(event.clientY))return null;
    const {clientX:x,clientY:y}=event;let node,offset;
    try{
      const caret=doc.caretPositionFromPoint?.(x,y),range=caret?null:doc.caretRangeFromPoint?.(x,y);
      node=caret?.offsetNode||range?.startContainer;offset=caret?.offset??range?.startOffset;
    }catch{/* Missing hit-testing must not turn a word selection into fullscreen. */}
    if(!node){return target.matches?.('p,span,strong,em,b,i,u,small,h1,h2,h3,h4,h5,h6,li,td,th,pre,code')?{unknown:true}:null;}
    if(node.nodeType!==3||!node.textContent.trim()||(node.parentElement?.closest('script,style,noscript,textarea,template,[data-librememo-ui]')||node.parentElement?.closest('svg')&&!node.parentElement?.closest('foreignObject [data-office-text]')))return null;
    const range=doc.createRange();
    for(const at of [offset,offset-1]){
      if(at<0||at>=node.textContent.length)continue;
      range.setStart(node,at);range.setEnd(node,at+1);
      if(!range.getClientRects)return {unknown:true};
      for(const rect of range.getClientRects())if(rect.width>0&&rect.height>0&&x>=rect.left-.5&&x<=rect.right+.5&&y>=rect.top&&y<=rect.bottom)return {node,offset:at};
    }
    return null;
  }
  sentenceIndex(point) {
    const doc=this.doc,block=element=>!!element&&(element.matches('p,h1,h2,h3,h4,h5,h6,li,dt,dd,blockquote,figcaption,td,th,caption,pre')||/^(block|flow-root|list-item|table-cell|flex|grid)$/.test(doc.defaultView?.getComputedStyle?.(element)?.display||''));
    let root=point.node.parentElement;while(root!==doc.body&&parentOf(root)&&!block(root))root=parentOf(root);
    let first=point.node;while(parentOf(first)!==root)first=parentOf(first);
    let last=first;while(first.previousSibling&&!(first.previousSibling.nodeType===1&&block(first.previousSibling)))first=first.previousSibling;
    while(last.nextSibling&&!(last.nextSibling.nodeType===1&&block(last.nextSibling)))last=last.nextSibling;
    const index={text:'',nodes:[]};
    const collect=node=>{
      if(node.nodeType===3){const start=index.text.length;index.text+=node.textContent;index.nodes.push({node,start,end:index.text.length});return;}
      if(node.nodeType!==1||node.matches('script,style,noscript,svg,textarea,template,[data-librememo-ui],[hidden],[aria-hidden="true"]'))return;
      const style=doc.defaultView?.getComputedStyle?.(node);if(style?.display==='none'||style?.visibility==='hidden')return;
      if(block(node)){index.text+='\u2029';return;} // Do not join separate block descendants into one sentence.
      if(node.localName==='br'){index.text+='\n';return;}
      for(const child of node.childNodes)collect(child);
    };
    for(let node=first;node;node=node.nextSibling){collect(node);if(node===last)break;}
    return index;
  }
  selectSentenceAtClick(event) {
    if(this.disposed||event.button!==0||event.detail!==3||this.tool!=='select'||this.isInsideTocOrTopbar(event.target)||event.target.closest?.('a,button,input,textarea,select,[contenteditable],[data-librememo-id]'))return false;
    const point=this.textAtClick(event);if(!point?.node)return false;
    const index=this.sentenceIndex(point),entry=index.nodes.find(item=>item.node===point.node);if(!entry)return false;
    const bounds=sentenceOffsets(index.text,entry.start+point.offset,this.doc.documentElement.lang||undefined);if(!bounds)return false;
    const range=rangeFromOffsets(this.doc,bounds.start,bounds.end,index),selection=this.doc.getSelection();if(!range||!selection)return false;
    event.preventDefault();selection.removeAllRanges();selection.addRange(range);return true;
  }
  trackFocusTap(event, phase) {
    if (this.disposed) return;
    if (phase === 'start') {
      const touch = event.touches?.[0];
      if (event.touches?.length !== 1 || !touch) {this.focusTap = null; this.lastFocusTap = null; return;}
      this.focusTap = {x:touch.clientX, y:touch.clientY, at:performance.now(), target:event.target, root:event.currentTarget};
      return;
    }
    const tap = this.focusTap, touch = event.changedTouches?.[0];
    if (!tap || !touch) return;
    if (Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) > 12) {this.focusTap = null; this.lastFocusTap = null; return;}
    if (phase !== 'end') return;
    this.focusTap = null;
    const now = performance.now(), last = this.lastFocusTap;
    if (now - tap.at > 400) {this.lastFocusTap = null; return;}
    if (!last || last.root !== tap.root || now - last.at > 350 || Math.hypot(touch.clientX - last.x, touch.clientY - last.y) > 30) {
      this.lastFocusTap = {x:touch.clientX, y:touch.clientY, at:now, root:tap.root};
      return;
    }
    this.lastFocusTap = null;
    if (this.tool !== 'select') return;
    const toggled = this.focusDocument({type:'doubletap', target:tap.target, clientX:touch.clientX, clientY:touch.clientY, button:0, preventDefault:() => {if (event.cancelable) event.preventDefault();}});
    if (toggled) this.focusTapToggledAt = now;
  }
  focusDocument(event) {
    if(this.tool==='pen')return false;
    // A double tap already toggled; ignore the browser's own dblclick for it.
    if(event.type==='dblclick'&&performance.now()-(this.focusTapToggledAt||-Infinity)<700)return false;
    if(this.annotationDrag||performance.now()-(this.annotationDragEndedAt||-Infinity)<500)return;
    if (this.disposed || event.button != null && event.button !== 0) return;
    if (this.isInsideTocSidebar(event.target)) return;
    if (event.target.closest?.('a,button,input,textarea,select,img,svg,canvas,video,audio,object,embed,iframe,[role="img"],[contenteditable],[data-librememo-id],[role="separator"],[data-librememo-toc-resizer],[data-librememo-toc-resizer-bound],[data-librememo-toc-strip]')||this.textAtClick(event)) return;
    event.preventDefault();
    this.callbacks.onDocumentFocus?.();
    return true;
  }
  measure() {
    if (this.host?.hidden || !this.doc) return;
    this.pager?.schedule();
    const body = this.doc.body;
    if (this.nativeScroll) {
      // Keep the browsing viewport small. Expanding an iframe to a whole book
      // makes Chrome lay out/paint all its pages and can exceed CSS height limits.
      this.naturalHeight = Math.max(body.scrollHeight, this.doc.documentElement.scrollHeight, 200);
      this.applyZoom(); return;
    }
    // The iframe's own viewport height must not feed back into scrollHeight.
    // Body geometry and descendant bottoms capture both normal and positioned content.
    let height = Math.max(body.offsetHeight + body.offsetTop, body.getBoundingClientRect().bottom, 200);
    for (const child of body.children) if (child.id !== LAYER_ID) height = Math.max(height, child.getBoundingClientRect().bottom + this.doc.defaultView.scrollY);
    this.naturalHeight = Math.ceil(height + 24);
    this.frame.style.height = this.naturalHeight + 'px'; this.applyZoom();
  }
  setFocusLayout(focused) {
    if (this.disposed) return;
    if (focused) {
      if (!this.focusLayout) {
        // Full screen shows only the document; a book's own sidebar returns on exit.
        this.focusLayout = {zoom:this.zoom,autoFit:this.autoFit,sidebar:this.documentSidebarOpen()};
        if (this.focusLayout.sidebar) this.toggleDocumentSidebar(false);
      }
      this.setZoom(this.fitZoom(),true);
    } else if (this.focusLayout) {
      const previous=this.focusLayout;this.focusLayout=null;
      if (previous.sidebar && !this.documentSidebarOpen()) this.toggleDocumentSidebar(true);
      this.setZoom(previous.zoom,previous.autoFit);
    }
    this.measure();
  }
  restoreOpeningPosition() {
    if(this.pdf){const position=this.metadata.view.pdfPosition;if(position)this.pdf.seek(position.page,position.y,false);return;}
    // Saved offsets include the old display zoom. A sidebar or a different
    // window width must not turn them into a different place in the document.
    const view=this.metadata.view,savedZoom=Number(view.zoom)>0?Number(view.zoom):this.zoom;
    this.scrollTop=(this.openingScroll?.top || (Number(view.scrollTop)||0)/savedZoom)*this.zoom;
    this.scrollLeft=(this.openingScroll?.left || (Number(view.scrollLeft)||0)/savedZoom)*this.zoom;
  }
  resizeViewport() {
    if(this.host?.hidden || this.disposed)return;
    const top=this.scrollTop/this.zoom,left=this.scrollLeft/this.zoom;
    const reflowAnchor=!this.preparing&&this.autoFit&&this.supportsReadingLayout()?this.captureReadingAnchor():null,reflowed=!!reflowAnchor&&this.fitReadingWidth();
    if(this.autoFit)this.zoom=this.fitZoom();
    if(this.nativeScroll || this.autoFit)this.applyZoom();
    if(reflowed){this.measure();this.restoreReadingAnchor(reflowAnchor);}else{this.scrollTop=top*this.zoom;this.scrollLeft=left*this.zoom;}
    if(!this.preparing&&this.layer?.isConnected)this.renderDrawingLayer();
  }
  fitZoom() { const focused=!!this.host.closest('.reader-focus'); return clamp(this.viewport.clientWidth / this.naturalWidth, .2, focused ? 8 : 2); }
  applyZoom() {
    const set=(style,key,value)=>{if(style[key]!==value)style[key]=value;};
    const pinnedSourceUI=this.nativeScroll&&(this.topbarNode?.isConnected||this.tocResize?.sidebar?.isConnected);
    if(pinnedSourceUI)set(this.frame.style,'width',Math.max(this.naturalWidth,this.viewport.clientWidth/this.zoom)+'px');
    if(this.nativeScroll)set(this.frame.style,'height',Math.max(200,this.viewport.clientHeight/this.zoom)+'px');
    set(this.frame.style,'transform',`scale(${this.zoom})`);
    set(this.sizer.style,'width',Math.max(this.naturalWidth*this.zoom,pinnedSourceUI?this.viewport.clientWidth:0)+'px');
    set(this.sizer.style,'height',(this.nativeScroll?Math.max(200*this.zoom,this.viewport.clientHeight):(this.naturalHeight||800)*this.zoom)+'px');
    if(this.doc?.documentElement){
      const previous=this.uiScale||1;this.uiScale=1/this.zoom;
      if(this.doc.documentElement.style?.getPropertyValue('--librememo-reader-ui-scale')!==String(this.uiScale))this.doc.documentElement.style?.setProperty('--librememo-reader-ui-scale',String(this.uiScale));
      const compact=(this.host?.ownerDocument?.defaultView?.innerWidth||this.viewport.clientWidth)<=760,enteringCompact=compact&&!this.doc.documentElement.hasAttribute?.('data-librememo-compact-ui');
      this.doc.documentElement.toggleAttribute?.('data-librememo-compact-ui',compact);
      if(enteringCompact&&this.documentSidebarUI?.isConnected&&!this.tocStrip)this.setDocumentSidebarDrawer(true);
      if(this.callbacks?.sidebarWidth&&this.tocResize?.sidebar?.isConnected){
        if(Number.isFinite(this.tocExpandedWidth))this.tocExpandedWidth*=this.uiScale/previous;
        this.applyTocWidth((this.tocStrip?8:this.callbacks.sidebarWidth())*this.uiScale,{persist:false,snapStrip:false});
        const resizer=this.tocResize.resizer;if(resizer){resizer.setAttribute('aria-valuemax',String(Math.round(this.maxTocWidth()/this.uiScale)));resizer.setAttribute('aria-valuenow',String(Math.round(this.tocWidth/this.uiScale)));}
        if(this.topbarNode?.isConnected&&this.doc.defaultView?.getComputedStyle?.(this.tocResize.sidebar)?.position==='fixed')this.tocResize.sidebar.setAttribute('data-librememo-topbar-offset','');
      }
    }
    this.syncAnnotationPicking();
    this.updateReadingControls();
    this.readAloud?.refreshPaint?.();
    this.pdf?.schedule();
  }
  rootScrollTop() { return this.doc?.defaultView?.scrollY || this.doc?.scrollingElement?.scrollTop || this.doc?.documentElement?.scrollTop || 0; }
  rootScrollLeft() { return this.doc?.defaultView?.scrollX || this.doc?.scrollingElement?.scrollLeft || this.doc?.documentElement?.scrollLeft || 0; }
  overflowOf(el, axis = 'Y') {
    const style = el && (this.doc.defaultView?.getComputedStyle?.(el) || el.style);
    return style?.['overflow' + axis] || style?.getPropertyValue?.('overflow-' + axis.toLowerCase()) || style?.overflow || style?.getPropertyValue?.('overflow') || '';
  }
  // What moves the whole page and how far: the window, or a body that scrolls in its place. Without a doctype the body stands for
  // the window. A page that is not allowed to scroll at all is `locked`, unless the reader itself turns it page by page.
  pageScroller() {
    const {documentElement:html, body} = this.doc, win = this.doc.defaultView, root = this.doc.scrollingElement || html;
    const outer = html.hasAttribute?.('data-librememo-paged') ? '' : this.overflowOf(html), inner = this.overflowOf(body), still = value => /hidden|clip/i.test(value), moves = value => /auto|scroll|overlay/i.test(value);
    const filled = el => el.scrollHeight > el.clientHeight + 1, moved = (win?.scrollY || 0) > 0;
    const bodyMoves = root !== body && (still(outer) || !filled(root) && !moved) && (moves(inner) && (filled(body) || body.scrollTop > 0) || body.scrollTop > 0 && !moved);
    const element = bodyMoves ? body : root, held = still(outer) || still(inner) && !moves(outer);
    return {element, bodyMoves, locked:still(outer) || still(inner), range:held && !bodyMoves ? 0 : Math.max(0, element.scrollHeight - element.clientHeight) || 0, width:element.clientWidth || win?.innerWidth || 0, height:element.clientHeight || win?.innerHeight || 0};
  }
  isMostOfPage(pane, page = this.pageScroller()) {
    const r = pane.getBoundingClientRect?.();
    return !(r?.width > 0 && r.height > 0 && page.height > 0) || r.height >= (page.height + page.range) * .4 && r.width >= page.width * .3;
  }
  // A box is the main one where the page stands still. Where the page scrolls too, the box has to be most of it and hold more to
  // read: a log, a table or a list in the middle of a text is not where the text is read.
  leadsPage(pane, page = this.pageScroller()) {
    return page.range <= 1 || pane.scrollHeight - pane.clientHeight >= page.range && this.isMostOfPage(pane, page);
  }
  isScrollPane(node, unfilled = false) {
    if (!node || node.nodeType !== 1 || node === this.doc.body || node === this.doc.documentElement) return false;
    if (node.id === LAYER_ID || node.hasAttribute?.('data-librememo-ui') || /^(?:aside|nav|header|footer|pre|code|table|ul|ol|dl|details|figure|blockquote)$/i.test(node.localName || '')) return false;
    const st = this.doc.defaultView?.getComputedStyle?.(node) || node.style, prop = name => st?.[name] || st?.getPropertyValue?.(name) || '';
    if (!st || !/auto|scroll|overlay/i.test(st.overflowY || prop('overflow-y') || prop('overflow'))) return false;
    if (prop('display') === 'none' || prop('visibility') === 'hidden') return false;
    if (this.isInsideTocOrTopbar(node)) return false;
    if (this.tocResize?.sidebar && (node.contains?.(this.tocResize.sidebar) || (this.tocResize.sidebarItem && node.contains?.(this.tocResize.sidebarItem)))) return false;
    if (this.topbarNode && node.contains?.(this.topbarNode)) return false;
    if (!(node.scrollHeight > node.clientHeight + 1 || node.scrollTop > 0 || unfilled)) return false;
    const r = node.getBoundingClientRect?.();
    return !(r && (r.width > 0 || r.height > 0) && (r.width < 160 || r.height < 80));
  }
  // The box that the document is read in, or null when that is the page itself.
  findAnnotationScrollHost() {
    if (!this.doc?.body || typeof this.doc.querySelectorAll !== 'function') return null;
    const page = this.pageScroller(), unfilled = page.locked || !!this.tocResize, kept = this.scrollHostEl;
    const leads = node => this.isScrollPane(node, unfilled) && this.leadsPage(node, page);
    if (kept?.isConnected && kept !== this.doc.body && kept !== this.doc.documentElement && leads(kept)) return kept;
    if (!this.knownWithoutPane(unfilled)) {
      // The first one that is most of the page, or else the first of all.
      let first = null;
      const pane = this.searchInnerPane(node => leads(node) && (this.isMostOfPage(node, page) || (first ||= node, false))) || first;
      if (pane) return this.scrollHostEl = pane;
      this.rememberWithoutPane(unfilled);
    }
    return this.scrollHostEl = page.bodyMoves ? this.doc.body : null;
  }
  // The box with the main drawing layer, or null when that lies over the whole page. A layer in a small box could not be seen
  // anywhere else, so such a box gets one of its own (boxLayer) for what is drawn in it.
  drawingHost() {
    const host = this.findAnnotationScrollHost();
    return !host || host === this.doc.body || this.isMostOfPage(host) ? host : null;
  }
  // The box around this node, inside the one with the main layer, that moves up and down by itself, by more than about a line.
  innerBox(node, host = this.drawingHost()) {
    let el = node?.nodeType === 1 ? node : node && parentOf(node);
    for (let picture = el?.closest?.('svg'); picture; picture = parentOf(picture)?.closest('svg')) el = picture;
    for (; el && el !== host && el !== this.doc.body && el !== this.doc.documentElement; el = parentOf(el)) {
      if (el.scrollHeight - el.clientHeight > 24 && /auto|scroll|overlay/i.test(this.overflowOf(el))) return el;
    }
    return null;
  }
  // Whether a box around this node has moved it out of sight to the left or right.
  outOfSight(node, host) {
    let r;
    for (let el = parentOf(node); el && el !== host && el !== this.doc.body && el !== this.doc.documentElement; el = parentOf(el)) {
      if (!(el.scrollWidth > el.clientWidth + 1) || !/auto|scroll|overlay/i.test(this.overflowOf(el, 'X'))) continue;
      const box = el.getBoundingClientRect(); r ||= node.getBoundingClientRect();
      if (r.right <= box.left || r.left >= box.right) return true;
    }
    return false;
  }
  // The box with the layer for strokes on this node, or null for the whole page.
  layerHost(node, host = this.drawingHost()) { return this.innerBox(this.fixedPageContainer(node) || node, host) || host; }
  drawingOrigin(node) { return this.layerOrigin(this.layerHost(node)); }
  layerIn(box) { return box && box !== this.layer?.parentNode ? this.boxLayer(box) : this.layer; }
  boxLayer(box) {
    this.boxLayers ||= new Map();
    let layer = this.boxLayers.get(box);
    if (layer?.parentNode !== box) {
      layer = svg(this.doc, 'svg', {[BOX_LAYER]:'', width:1, height:1, 'aria-label':t('LibreMemo 주석'), style:LAYER_STYLE});
      layer.dataset.librememoUi = ''; box.append(layer); this.boxLayers.set(box, layer); this.placeLayerIn(box);
      this.drawingContentKey = this.drawingLayoutKey = null;
    }
    return layer;
  }
  // The layer starts at the corner of its box only if the box has a position of its own.
  placeLayerIn(box) {
    const style = this.doc.defaultView?.getComputedStyle?.(box) || box.style, position = style?.position || style?.getPropertyValue?.('position');
    if (!position || position === 'static') box.setAttribute('data-librememo-scroll-host', '');
  }
  searchInnerPane(test) {
    const seen = new Set();
    const pass = el => {
      if (el?.nodeType !== 1 || el === this.doc.body || el === this.doc.documentElement || seen.has(el)) return false;
      seen.add(el);
      return test(el);
    };
    for (const el of this.tocResize?.mainNodes || []) if (pass(el)) return el;
    if (pass(this.tocResize?.mainItem)) return this.tocResize.mainItem;
    for (const sel of ['[data-librememo-toc-main]', 'main', '[role="main"]', '.wm-doc', '.book-content', '.doc-content', '.reader-content', '.markdown-body', '#content', '.content']) {
      for (const el of this.doc.querySelectorAll(sel)) if (pass(el)) return el;
    }
    for (const el of [...seen]) for (const child of el.children || []) if (pass(child)) return child;
    for (const top of this.doc.body.children || []) {
      if (pass(top)) return top;
      for (const child of top.children || []) {
        if (pass(child)) return child;
        for (const grand of child.children || []) if (pass(grand)) return grand;
      }
    }
    return null;
  }
  // The search above reads the style of every element of the first levels, tens of thousands in a long document, and every
  // scroll step and every mark asks for it many times. Most documents have no inner pane, so that answer is kept until the
  // page changes in a way that could make one: elements come or go, a class, style, hidden or open attribute changes, a sheet
  // is added, the window or the document's own sidebar or top bar changes. What none of these shows (a picture that fills a
  // box, a hover rule) is found within a second, and at once when that pane scrolls (see the scroll listener in bind()).
  watchForInnerPane() {
    const MO = this.doc?.defaultView?.MutationObserver;
    if (this.paneObserver || !MO) return;
    this.paneObserver = new MO(records => this.paneMayHaveAppeared(records));
    this.paneObserver.observe(this.doc.documentElement, {subtree:true, childList:true, attributes:true, attributeFilter:['class','style','hidden','open']});
  }
  paneMayHaveAppeared(records) {
    if (!this.withoutPane) return;
    // Marks, search results, the drawing layer and the app's own controls never make a pane.
    const own = '#'+LAYER_ID+',#librememo-annotation-style,[data-librememo-ui],[data-librememo-mark],[data-librememo-search]';
    const element = node => node.nodeType === 1 && !node.matches(own);
    if (records.some(record => {
      if (record.type === 'childList' && record.target.localName !== 'style' && ![...record.addedNodes].some(element) && ![...record.removedNodes].some(element)) return false;
      return !record.target.closest(own);
    })) this.withoutPane = null;
  }
  knownWithoutPane(rootLocked) {
    if (!this.paneObserver) return false;
    this.paneMayHaveAppeared(this.paneObserver.takeRecords());
    const kept = this.withoutPane, win = this.doc.defaultView;
    return !!kept && performance.now() - kept.at < 1000 && kept.rootLocked === rootLocked && kept.toc === this.tocResize && kept.topbar === this.topbarNode
      && kept.width === win.innerWidth && kept.height === win.innerHeight && kept.sheets === this.doc.styleSheets.length;
  }
  rememberWithoutPane(rootLocked) {
    if (!this.paneObserver) return;
    const win = this.doc.defaultView;
    this.withoutPane = {at:performance.now(), rootLocked, toc:this.tocResize, topbar:this.topbarNode, width:win.innerWidth, height:win.innerHeight, sheets:this.doc.styleSheets.length};
  }
  layerOrigin(scrollHost = this.findAnnotationScrollHost()) {
    if (scrollHost) {
      const r = scrollHost.getBoundingClientRect?.() || {left: 0, top: 0};
      const st = this.doc?.defaultView?.getComputedStyle?.(scrollHost) || scrollHost?.style;
      const borderLeft = scrollHost.clientLeft || Number.parseFloat(st?.borderLeftWidth || st?.getPropertyValue?.('border-left-width')) || 0;
      const borderTop = scrollHost.clientTop || Number.parseFloat(st?.borderTopWidth || st?.getPropertyValue?.('border-top-width')) || 0;
      return {
        left: r.left + borderLeft - (scrollHost.scrollLeft || 0),
        top: r.top + borderTop - (scrollHost.scrollTop || 0),
        scrollHost,
      };
    }
    return {
      left: -this.rootScrollLeft(),
      top: -this.rootScrollTop(),
      scrollHost: null,
    };
  }
  ensureAnnotationLayerHost() {
    const scrollHost = this.drawingHost();
    for (const prev of this.doc?.querySelectorAll?.('[data-librememo-scroll-host]') || []) {
      if (prev !== scrollHost && !this.boxLayers?.has(prev)) prev.removeAttribute('data-librememo-scroll-host');
    }
    if (scrollHost) {
      this.placeLayerIn(scrollHost);
      if (scrollHost !== this.doc.body && this.observedScrollHost !== scrollHost) {
        if (this.observedScrollHost) this.resizeObserver?.unobserve?.(this.observedScrollHost);
        this.observedScrollHost = scrollHost;
        this.resizeObserver?.observe?.(scrollHost);
      }
    }
    return scrollHost;
  }
  get scrollTop() {
    if(this.pdf)return this.pdf.logicalTop*this.zoom;
    if (!this.nativeScroll) return this.viewport.scrollTop;
    const host = this.findAnnotationScrollHost();
    return (host ? host.scrollTop || 0 : this.rootScrollTop()) * this.zoom;
  }
  set scrollTop(value) {
    if(this.pdf){this.pdf.setLogicalTop(value/this.zoom);return;}
    if (this.nativeScroll) {
      const target = value / this.zoom;
      const host = this.findAnnotationScrollHost();
      if (host) host.scrollTop = target;
      else this.doc.defaultView.scrollTo(this.doc.defaultView.scrollX, target);
    } else this.viewport.scrollTop = value;
  }
  get scrollLeft() {
    if (!this.nativeScroll) return this.viewport.scrollLeft;
    const host = this.findAnnotationScrollHost();
    return this.viewport.scrollLeft + (host ? host.scrollLeft || 0 : this.rootScrollLeft()) * this.zoom;
  }
  set scrollLeft(value) {
    if (this.nativeScroll) {
      const target = Math.max(0, value);
      this.viewport.scrollLeft = target;
      const rem = (target - this.viewport.scrollLeft) / this.zoom;
      const host = this.findAnnotationScrollHost();
      if (host) host.scrollLeft = rem;
      else this.doc.defaultView.scrollTo(rem, this.doc.defaultView.scrollY);
    } else this.viewport.scrollLeft = value;
  }
  setZoom(value, fit = false) {
    this.cancelAnnotationDrag();
    const pinnedSourceUI = this.nativeScroll && (this.topbarNode?.isConnected || this.tocResize?.sidebar?.isConnected);
    const prevMaxScrollY = pinnedSourceUI ? this.readingScrollMetrics().maxScrollY : 0;
    const readingAnchor = pinnedSourceUI ? this.captureReadingAnchor() : null;
    const centerX = (this.scrollLeft + this.viewport.clientWidth / 2) / this.zoom;
    const centerY = (this.scrollTop + this.viewport.clientHeight / 2) / this.zoom;
    this.autoFit = fit; this.zoom = clamp(fit ? this.fitZoom() : value, .2, 8); this.applyZoom();
    this.scrollLeft = centerX * this.zoom - this.viewport.clientWidth / 2; this.scrollTop = centerY * this.zoom - this.viewport.clientHeight / 2;
    if (readingAnchor && Math.abs(this.readingScrollMetrics().maxScrollY - prevMaxScrollY) > 4) {
      this.restoreReadingAnchor(readingAnchor);
    }
    if(!this.preparing&&this.layer?.isConnected)this.renderDrawingLayer();
    this.rememberPosition(); this.callbacks.onView?.();
  }
  // Leaving a tab must not lose a scroll still in its debounce, and must not
  // rewrite the saved view of a document that was only looked at.
  flushPosition() {
    if(!this.positionTimer)return;
    clearTimeout(this.positionTimer);this.positionTimer=0;this.rememberPosition();
  }
  rememberPosition() {
    // Hidden tabs can report zero geometry; never replace the last visible reading position with it.
    if(this.host?.hidden || this.disposed)return false;
    const view = {scrollTop:this.scrollTop, scrollLeft:this.scrollLeft, zoom:this.zoom, autoFit:this.autoFit, ...(this.metadata.view?.layout?{layout:this.metadata.view.layout}:{}), ...(Number.isFinite(this.tocResizedWidth)?{tocWidth:this.tocResizedWidth}:{}),...(Number.isFinite(this.metadata.view?.fontScale)?{fontScale:this.readingFontScale()}:{}),...(this.sourceFontExtraSteps?{sourceFontSteps:this.sourceFontExtraSteps}:{}),...(this.readingFontFamily()!=='default'?{fontFamily:this.readingFontFamily()}:{}),...(this.metadata.view?.readingTheme?{readingTheme:this.readingTheme()}:{}),...(this.metadata.view?.sourceStorage?{sourceStorage:this.metadata.view.sourceStorage}:{}),...(Number.isFinite(this.metadata.view?.mediaTime)?{mediaTime:this.metadata.view.mediaTime}:{})};
    if(this.pdf){const position=this.pdf.position(),old=this.metadata.view?.pdfPosition;view.pdfPosition=old?.page===position.page&&old?.y===position.y?old:position;}
    const previous = this.metadata.view || {};
    if (Object.keys(previous).length === Object.keys(view).length && Object.keys(view).every(key => view[key] === previous[key])) return false;
    this.metadata.view = view;
    this.callbacks.onPosition?.();
    return true;
  }
  setTool(tool) {
    this.cancelTextMarkGesture();this.cancelAnnotationDrag();
    this.cancelDrawingGesture();this.touchErase=null;
    this.tool = tool; this.doc.documentElement.toggleAttribute('data-librememo-drawing', DRAW_TOOLS.includes(tool) || ['note','text'].includes(tool));
    this.doc.documentElement.toggleAttribute('data-librememo-text-marking',TEXT_TOOLS.includes(tool));
    this.syncAnnotationPicking();
    if (TEXT_TOOLS.includes(tool) && this.selection) this.addText(tool, this.selection);
    this.callbacks.onView?.();
  }
  captureTextSelection() {
    if(this.textMarkGesture)return this.selection;
    const selection=this.doc.getSelection(),anchor=selection?.rangeCount&&!selection.isCollapsed?selectionAnchor(this.doc,selection.getRangeAt(0),this.searchCache().get()):null;
    this.selection=anchor?this.sectionAnchor(anchor):null;return this.selection;
  }
  restoreTextSelection(anchor) {
    if(!anchor?.quote?.trim()||this.disposed||this.host?.hidden||(anchor.section||'')!==currentSection(this.doc))return false;
    const index=this.searchCache().get(),resolved=resolveTextAnchor(index,anchor),selection=this.doc.getSelection();
    const range=resolved&&rangeFromOffsets(this.doc,resolved.start,resolved.end,index);
    if(!selection||!range)return false;
    selection.removeAllRanges();selection.addRange(range);this.selection=this.sectionAnchor({...anchor,...resolved});return true;
  }
  async addSelectionNote(anchor=this.captureTextSelection()) {
    if(!anchor?.quote?.trim()||this.selectionNotePending||this.disposed||this.host?.hidden)return false;
    // Pin the quote and chapter before modal focus can change the live selection.
    const target=this.sectionAnchor({...anchor}),section=currentSection(this.doc);
    if(anchor.section&&anchor.section!==section)return false;
    this.selectionNotePending=true;
    try{
      const text=await this.callbacks.requestText?.('note');
      if(this.disposed||this.host?.hidden||currentSection(this.doc)!==section)return false;
      if(!text?.trim()){this.restoreTextSelection(target);return false;}
      const added=this.addText('note',target,text.trim());
      if(!added)this.callbacks.onNotice?.(t('선택한 글의 위치를 찾지 못했습니다. 글을 다시 선택해 주세요.'));
      return added;
    }catch(error){this.restoreTextSelection(target);throw error;}
    finally{this.selectionNotePending=false;}
  }
  annotation(type, properties) { const highlight=type==='highlight'||type==='area';return {id:uid(), type, color:highlight?this.highlightColor:this.color, width:this.width, opacity:highlight?this.opacity:1, created:Date.now(), ...(this.pdf&&/^n\d+$/.test(properties.anchor||'')?{pdfPage:Number(properties.anchor.slice(1))}:{}), ...(FILL_TOOLS.includes(type)?{fill:this.rectFill===true,...(this.rectFill===true?{fillOpacity:this.opacity}:{})}:{}), ...(['note','text'].includes(type)&&validTextStyle(this.textStyle)?{style:validTextStyle(this.textStyle)}:{}), ...(['note','text'].includes(type)&&!this.pdf&&this.readingFontScale()!==1?{textScale:this.readingFontScale()}:{}), ...properties}; }
  /** Give the selected memo box or free text a style (one undoable edit). Returns whether one changed. */
  applyTextStyle(style) {
    const valid=validTextStyle(style),target=this.metadata.annotations.find(a=>a.id===this.selectedId);
    if(!valid||!target||!['note','text'].includes(target.type))return false;
    this.commit(this.metadata.annotations.map(a=>a===target?{...a,style:valid}:a));return true;
  }
  addText(type, anchor, text) {
    if (!anchor?.quote?.trim()) return false;
    if(this.pdf)return this.pdf.addText(type,anchor,text);
    if (type === 'note') {
      const index=this.searchCache().get(),resolved=resolveTextAnchor(index,anchor);if(!resolved||!text?.trim())return false;
      const range = rangeFromOffsets(this.doc, resolved.start, resolved.end,index); if (!range) return false;
      const rect = range.getBoundingClientRect(), element = range.startContainer.parentElement;
      const position = this.elementAnchor(element, true), origin = this.drawingOrigin(element);
      // The quote and paragraph let 「새 판으로 주석/북마크 옮기기」 find this note in a later edition.
      this.commit([...this.metadata.annotations, this.annotation(type, {anchor:position.key, anchorTarget:position.target, textAnchor:this.sectionAnchor(anchor), points:[{x:(rect.left - origin.left - position.x)/position.width,y:(rect.top - origin.top - position.y)/position.height}], text:text.trim()})]);
    } else this.commit([...this.metadata.annotations, this.annotation(type, {textAnchor:this.sectionAnchor(anchor)})]);
    if(type==='note')this.restoreTextSelection(anchor);
    else {this.doc.getSelection()?.removeAllRanges();this.selection=null;}
    return true;
  }
  // A packed book shows one section at a time. Recording it keeps a common phrase from being
  // marked in other sections, and tells a later edition where to look.
  sectionAnchor(anchor) { const section = currentSection(this.doc); return section ? {...anchor, section} : anchor; }
  commit(annotations,{drawingOnly=false}={}) {
    this.metadata.annotations = this.history.commit(annotations);
    if(drawingOnly){this.selectedId=null;this.renderDrawingLayer();}
    else this.render();
    this.callbacks.onChange?.(); this.callbacks.onView?.();
  }
  undo() { if (this.history.canUndo) { this.metadata.annotations = this.history.undo(); this.render(); this.callbacks.onChange?.(); this.callbacks.onView?.(); } }
  redo() { if (this.history.canRedo) { this.metadata.annotations = this.history.redo(); this.render(); this.callbacks.onChange?.(); this.callbacks.onView?.(); } }
  remove(id) { this.commit(this.metadata.annotations.filter(a => a.id !== id)); if (this.selectedId === id) this.selectedId = null; }
  point(event,origin=this.drawingOrigin(event.target)) {
    return {x:event.clientX - origin.left, y:event.clientY - origin.top};
  }
  anchorBox(element, origin = this.drawingOrigin(element)) {
    const scrollHost = origin.scrollHost;
    if (scrollHost && (!element || element === this.doc.body || element === this.doc.documentElement || element === scrollHost || element.contains?.(scrollHost))) {
      const r = scrollHost.getBoundingClientRect?.() || {width:1, height:1};
      return {
        x:0,
        y:0,
        width:Math.max(1, scrollHost.scrollWidth || scrollHost.clientWidth || r.width),
        height:Math.max(1, scrollHost.scrollHeight || scrollHost.clientHeight || r.height),
      };
    }
    // A box that scrolls counts with all that is in it, so a stroke on it keeps its place when the box moves.
    const scrolls = axis => /auto|scroll|overlay/i.test(this.overflowOf(element, axis));
    if (element !== this.doc.body && (element.scrollHeight > element.clientHeight + 1 && scrolls('Y') || element.scrollWidth > element.clientWidth + 1 && scrolls('X'))) {
      const inside = this.layerOrigin(element);
      return {x:inside.left - origin.left, y:inside.top - origin.top, width:Math.max(1, element.scrollWidth), height:Math.max(1, element.scrollHeight)};
    }
    const r = element.getBoundingClientRect();
    return {
      x:r.left - origin.left,
      y:r.top - origin.top,
      width:Math.max(1, r.width),
      height:Math.max(1, r.height),
    };
  }
  drawingTargetQuote(element) { return drawingTargetQuote(this.doc, element); }
  describeDrawingTarget(element) { return describeDrawingTarget(this.doc, element); }
  drawingTargetContext() { return {section:currentSection(this.doc),anchors:new Map(),indexed:false,lookups:0,quotes:new WeakMap()}; }
  resolveDrawingTarget(annotation,context=null) {
    const target = annotation.anchorTarget;
    if (!this.annotationInSection(annotation,context?.section??currentSection(this.doc))) return null;
    const direct=()=>{
      if(!context)return this.doc.querySelector(`[data-librememo-anchor="${annotation.anchor}"]`);
      if(context.anchors.has(annotation.anchor)||context.indexed)return context.anchors.get(annotation.anchor)||null;
      // A few nearby notes need no whole-book walk. Batch only when many
      // different legacy anchors actually need direct lookup in this pass.
      if(++context.lookups<8){const node=this.doc.querySelector(`[data-librememo-anchor="${annotation.anchor}"]`);context.anchors.set(annotation.anchor,node);return node;}
      context.anchors.clear();context.indexed=true;
      for(const node of this.doc.querySelectorAll('[data-librememo-anchor]')){const key=node.getAttribute('data-librememo-anchor');if(!context.anchors.has(key))context.anchors.set(key,node);}
      return context.anchors.get(annotation.anchor)||null;
    };
    if (!target) return direct();
    const root = target.rootId ? this.doc.getElementById(target.rootId) : this.doc.body;
    if (!root) return null;
    const quote=node=>{if(!context)return this.drawingTargetQuote(node);if(!context.quotes.has(node))context.quotes.set(node,this.drawingTargetQuote(node));return context.quotes.get(node);};
    const matches = node => node?.isConnected && node.localName === target.tag &&
      (!target.id || node.id === target.id) && (!target.quote || quote(node) === target.quote);
    this.resolvedDrawingTargets ||= new WeakMap();
    const cached = this.resolvedDrawingTargets.get(annotation);
    if (cached && root.contains(cached) && matches(cached)) return cached;
    let node = target.id ? this.doc.getElementById(target.id) : root;
    if (!target.id) for (const index of target.path) node = node?.children[index];
    if (!matches(node) || !root.contains(node)) {const found=direct();node=root.contains(found)&&matches(found)?found:null;}
    if (!node && target.quote) {
      const candidates = [...root.querySelectorAll(target.tag)].filter(matches);
      if (candidates.length === 1) node = candidates[0];
    }
    if (node) this.resolvedDrawingTargets.set(annotation,node);
    return node;
  }
  fixedPageContainer(target) {
    const node = target?.nodeType === 1 ? target : target?.parentElement;
    if (!node?.closest) return null;
    return node.closest('.librememo-pdf-page,[data-djvu-page],.office-slide,.ebook-fixed-page')
      || node.closest('.ebook-comic-page')?.querySelector?.('img')
      || node.closest('.ebook-comic-page')
      || node.closest('article[data-librememo-image]')?.querySelector?.('img')
      || node.closest('article[data-librememo-image]')
      || node.closest('.office-page > svg')
      || (node.closest('.office-page') && (node.closest('.office-page').querySelector?.(':scope > [data-djvu-page], :scope > svg') || node.closest('.office-page')))
      || null;
  }
  drawableContainer(target) {
    const node = target?.nodeType === 1 ? target : target?.parentElement;
    if (!node || !this.doc?.body?.contains(node) || this.isInsideTocOrTopbar(node)) return null;
    if (this.pdf) return node.closest?.('.librememo-pdf-page') || null;
    const container = this.documentContainer(node), box = container && !this.fixedPageContainer(node) ? this.innerBox(node) : null;
    // What starts in a box that scrolls by itself stays in it, because the box would cut it off.
    return box && !box.contains(container) ? box : container;
  }
  documentContainer(node) {
    if (this.doc.querySelector('article[data-office-slides]')) return node.closest?.('.office-slide') || null;
    if (this.doc.querySelector('article[data-office-pages][data-rhwp]')) {
      return node.closest?.('.office-page > svg') || (node.closest?.('.office-page') && !node.closest('.office-page').querySelector?.(':scope > svg') ? node.closest('.office-page') : null);
    }
    if (this.doc.querySelector('article[data-office-pages][data-djvu]')) return node.closest?.('[data-djvu-page],.office-plain') || null;
    if (this.doc.querySelector('article[data-office-pages]')) return node.closest?.('.office-page') || null;
    if (this.doc.querySelector('article[data-ebook]')) {
      const comic = node.closest?.('.ebook-comic-page');
      if (comic) return comic.querySelector?.('img') || comic;
      if (this.doc.querySelector('.ebook-fixed-page')) return node.closest?.('.ebook-fixed-page') || null;
      return node.closest?.('.ebook-section') || null;
    }
    if (this.doc.querySelector('article[data-librememo-image]')) {
      const imageDoc = node.closest?.('article[data-librememo-image]');
      return imageDoc ? (imageDoc.querySelector?.('img') || imageDoc) : null;
    }
    if (this.doc.querySelector('.office-word,.office-subtitles,.office-sheet,.office-plain')) {
      return node.closest?.('.office-word,.office-subtitles,.office-sheet,.office-plain') || null;
    }
    if (this.doc.getElementById('reader-content')) return node.closest?.('#reader-content') || null;
    if (this.doc.querySelector('main,[role="main"],article')) return node.closest?.('main,[role="main"],article') || null;
    return this.drawingHost() || this.doc.body;
  }
  drawingBounds(container, anchor = null, origin = this.drawingOrigin(container)) {
    const r = container?.getBoundingClientRect?.();
    if (r && r.width > 0 && r.height > 0) {
      return {x:r.left - origin.left, y:r.top - origin.top, width:r.width, height:r.height, measured:true};
    }
    if (anchor && (anchor.width > 1 || anchor.height > 1)) {
      return {x:anchor.x, y:anchor.y, width:anchor.width, height:anchor.height, measured:false};
    }
    return null;
  }
  // All of the container that can hold strokes. Of one that scrolls, or holds the box that does, this includes what is out of sight.
  drawingArea(container, origin) {
    const box = origin.scrollHost;
    return box && container?.contains(box) ? {...this.anchorBox(box, origin), measured:true} : this.drawingBounds(container, null, origin);
  }
  clampDrawingPoint(point, bounds, type = this.tool, width = this.width) {
    if (!bounds || !(bounds.width > 0 && bounds.height > 0)) return point;
    const rawPad = ['area','note','text'].includes(type) ? 0 : Math.max(0, (Number(width) || 0) / 2);
    const padX = Math.min(rawPad, Math.max(0, bounds.width / 2 - .5));
    const padY = Math.min(rawPad, Math.max(0, bounds.height / 2 - .5));
    return {
      x:clamp(point.x, bounds.x + padX, bounds.x + bounds.width - padX),
      y:clamp(point.y, bounds.y + padY, bounds.y + bounds.height - padY),
    };
  }
  elementAnchor(target, describe = false, point = null) {
    const node = target?.nodeType === 1 ? target : target?.parentElement;
    const origin = this.drawingOrigin(node);
    const scrollHost = origin.scrollHost;
    const fixed = this.fixedPageContainer(node);
    let element = fixed || node?.closest?.('[data-djvu-page]') || null;
    if (!element) {
      const svgRoot = node?.closest?.('svg');
      if (svgRoot && !svgRoot.closest?.(LAYERS + ',[data-librememo-ui]')) {
        element = svgRoot.hasAttribute?.('data-librememo-anchor') ? svgRoot : (svgRoot.closest?.('[data-librememo-anchor]') || svgRoot);
      }
    }
    if (!element) element = node?.closest?.('[data-librememo-anchor]') || scrollHost || this.doc.body;
    if (element.closest?.(LAYERS) || (element.namespaceURI === NS && element.localName !== 'svg')) {
      element = fixed || this.drawableContainer(node) || scrollHost || this.doc.body;
    }
    const inlineTags = ['span','a','b','strong','em','i','u','s','del','ins','small','sub','sup','mark','ruby','rt','rp','code','kbd','samp','var','cite','dfn','abbr','time','q','bdi','bdo','font','br','wbr'];
    if (!fixed) {
      while (element !== this.doc.body && element !== scrollHost && inlineTags.includes(element.localName)) element = element.parentElement || this.doc.body;
    }
    const container = this.drawableContainer(node);
    if (container && element && (element === this.doc.body || element === scrollHost || (element.contains?.(container) && element !== container))) {
      element = container;
    }
    const win = this.doc?.defaultView;
    if (typeof win?.getComputedStyle === 'function') {
      while (element && element !== this.doc.body && element !== scrollHost && /^(?:fixed|sticky)$/i.test(win.getComputedStyle(element)?.position || '')) {
        element = element.parentElement || scrollHost || this.doc.body;
      }
    }
    if (!fixed && point && element && !element.matches?.('p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th,figcaption,dt,dd,.subtitle-cue,svg,img')) {
      for (let depth = 0; depth < 6 && element; depth++) {
        if (element.matches?.('p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th,figcaption,dt,dd,.subtitle-cue,svg,img')) break;
        let list; try { list = element.children; } catch { break; }
        const len = list?.length || 0; if (!len) break;
        let start = 0, end = len - 1;
        if (len > 32) {
          let lo = 0, hi = len - 1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1, r = list[mid]?.getBoundingClientRect?.();
            if (r && (r.width > 0 || r.height > 0) && (r.bottom - origin.top) < point.y) lo = mid + 1;
            else hi = mid - 1;
          }
          start = Math.max(0, lo - 4); end = Math.min(len - 1, lo + 6);
        }
        let best = null, bestDy = 48;
        for (let i = start; i <= end; i++) {
          const child = list[i];
          if (!child || child.id === LAYER_ID || child.hasAttribute?.('data-librememo-ui') || inlineTags.includes(child.localName) || /^(?:script|style|link|meta|template|noscript|nav|aside)$/i.test(child.localName || '')) continue;
          if (!child.hasAttribute?.('data-librememo-anchor') && !child.dataset?.librememoAnchor) continue;
          const r = child.getBoundingClientRect?.();
          if (!r || r.width <= 0 || r.height <= 0 || this.innerBox(child, element)) continue; // A box that scrolls keeps its own strokes.
          const left = r.left - origin.left, right = left + r.width, top = r.top - origin.top, bottom = top + r.height;
          if (point.x < left - 48 || point.x > right + 48) continue;
          const dy = point.y < top ? top - point.y : point.y > bottom ? point.y - bottom : 0;
          if (dy <= bestDy) { best = child; bestDy = dy; }
        }
        if (!best) break;
        element = best;
      }
    }
    if (scrollHost && !scrollHost.contains(element)) element = scrollHost;
    const box = this.anchorBox(element, origin);
    const key = element.dataset?.librememoAnchor || element.getAttribute?.('data-librememo-anchor') || 'body';
    return {key, ...box, ...(describe ? {target:this.describeDrawingTarget(element),fontSize:this.drawingFontSize(element)} : {})};
  }
  drawingFontSize(element) {
    if(!element)return null;
    // A raster or fixed-aspect slide/page/SVG canvas scales its entire viewBox
    // or image box together; its pen follows box coordinates like shapes do.
    if(element.localName==='img'||element.localName==='svg'||element.closest?.('[data-librememo-image],[data-djvu-page],.office-slide,.office-page,.ebook-comic-page,.ebook-fixed-page,svg'))return null;
    const content = this.doc.getElementById('reader-content');
    const target = content && element !== content && element.contains?.(content) ? content : element;
    const size = Number.parseFloat(this.doc.defaultView?.getComputedStyle?.(target)?.fontSize);
    return Number.isFinite(size) && size >= .1 && size <= 1000 ? size : null;
  }
  penTextIndex(element) {
    // Index only the stroke's paragraph, never the whole (possibly packed) book.
    if (!element || element === this.doc.body || element === this.doc.documentElement || !this.doc.createRange?.().getClientRects) return null;
    const nodes = []; let text = '', count = 0;
    const walker = this.doc.createTreeWalker(element, NodeFilter.SHOW_TEXT, {acceptNode:node =>
      (node.parentElement?.closest('script,style,noscript,textarea,template,[data-librememo-ui]')||node.parentElement?.closest('svg')&&!node.parentElement?.closest('foreignObject [data-office-text]')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT});
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (++count > 2000 || text.length + node.textContent.length > 64000) return null;
      nodes.push({node,start:text.length,end:text.length+node.textContent.length}); text += node.textContent;
    }
    return text.trim() ? {nodes,text} : null;
  }
  penTextRect(index, start, end, origin) {
    const range = rangeFromOffsets(this.doc,start,end,index), rect = range?.getBoundingClientRect?.();
    if (!rect || !rect.width || !rect.height) return null;
    const node = index.nodes.find(n=>n.end>start)?.node;
    const fontSize = this.drawingFontSize(node?.parentElement);
    return fontSize ? {x:rect.left+rect.width/2-origin.left,y:rect.top+rect.height/2-origin.top,fontSize} : null;
  }
  resolvePenTextAnchor(index, anchor) {
    // A single repeated letter is not enough to identify a changed paragraph.
    // Verify its surrounding text, including at the original numeric offset.
    const matches = start => index.text.slice(start,start+anchor.quote.length)===anchor.quote &&
      index.text.slice(Math.max(0,start-anchor.prefix.length),start)===anchor.prefix &&
      index.text.slice(start+anchor.quote.length,start+anchor.quote.length+anchor.suffix.length)===anchor.suffix;
    if(matches(anchor.start))return {start:anchor.start,end:anchor.end};
    let hit=null;
    for(let at=index.text.indexOf(anchor.quote);at!==-1;at=index.text.indexOf(anchor.quote,at+1)){
      if(!matches(at))continue;
      if(hit)return null;
      hit={start:at,end:at+anchor.quote.length};
    }
    return hit;
  }
  capturePenTextAnchor(element, points, box, origin, scale = 1, index = this.penTextIndex(element)) {
    if(this.pdf)return null;
    if (!index || !points.length) return null;
    let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
    for (const p of points) { left=Math.min(left,p.x);right=Math.max(right,p.x);top=Math.min(top,p.y);bottom=Math.max(bottom,p.y); }
    const x=(left+right)/2+origin.left,y=(top+bottom)/2+origin.top;
    const distance = (start,end) => {
      const rects = rangeFromOffsets(this.doc,start,end,index)?.getClientRects?.() || [];
      let best=Infinity;
      for (const r of rects) if(r.width && r.height) best=Math.min(best,Math.max(r.left-x,0,x-r.right)**2+Math.max(r.top-y,0,y-r.bottom)**2);
      return best;
    };
    // Range fragments find the nearest character even off-screen, with RTL,
    // nested highlights or wrapped lines. No caret hit-testing/scroll is needed.
    let start=0,end=index.text.length;
    while(end-start>8){const mid=(start+end)>>>1;if(distance(start,mid)<=distance(mid,end))end=mid;else start=mid;}
    let hit=null,best=Infinity;
    for(let at=Math.max(0,start-1);at<Math.min(index.text.length,end+1);at++){
      if(/\s|[\uDC00-\uDFFF]/u.test(index.text[at]))continue;
      const finish=at+(index.text.codePointAt(at)>0xffff?2:1),d=distance(at,finish);
      if(d<best){best=d;hit={start:at,end:finish};}
    }
    if(!hit)return null;
    const rect=this.penTextRect(index,hit.start,hit.end,origin);
    if(!rect || best>(rect.fontSize*3)**2 || rect.fontSize/scale<.1 || rect.fontSize/scale>1000)return null; // Blank-space diagrams keep their box anchor.
    return {...hit,quote:index.text.slice(hit.start,hit.end),prefix:index.text.slice(Math.max(0,hit.start-40),hit.start),suffix:index.text.slice(hit.end,hit.end+40),
      x:(rect.x-box.x)/scale,y:(rect.y-box.y)/scale,fontSize:rect.fontSize/scale};
  }
  annotationDragTarget(event) {
    const top=this.doc.elementFromPoint?.(event.clientX,event.clientY);
    if(!top||this.isInteractiveControl(top)||(top.closest?.('[data-librememo-ui]')&&!top.closest?.(LAYERS)))return null;
    return [...(this.doc.elementsFromPoint?.(event.clientX,event.clientY)||[top])].find(node=>!node.closest?.(LAYERS+',[data-librememo-ui]')&&!this.isInsideTocOrTopbar(node))||null;
  }
  annotationDragTextOffset(drag,event) {
    if(!this.annotationDragTarget(event))return null;
    const caret=this.doc.caretPositionFromPoint?.(event.clientX,event.clientY),range=caret?null:this.doc.caretRangeFromPoint?.(event.clientX,event.clientY);
    const node=caret?.offsetNode||range?.startContainer,offset=caret?.offset??range?.startOffset,item=drag.textNodes.get(node);
    if(!item||!drag.contentRoot.contains(node)||this.isInteractiveControl(node)||drag.index.text.slice(item.start,item.end)!==node.textContent)return null;
    return item.start+clamp(offset,0,item.end-item.start);
  }
  /** The memo box or free text under the pointer, found by position: other tools turn annotation picking off. */
  noteAtPoint(event) {
    const under=rect=>rect.width&&event.clientX>=rect.left&&event.clientX<=rect.right&&event.clientY>=rect.top&&event.clientY<=rect.bottom;
    for(const node of [...this.doc?.querySelectorAll(LAYERS)||[]].flatMap(layer=>[...layer.querySelectorAll('g[data-librememo-id]:not([data-librememo-preview])')]).reverse()){
      const layer=node.closest(`[${BOX_LAYER}]`);
      if(under(node.getBoundingClientRect())&&(!layer||under(layer.parentNode.getBoundingClientRect()))){ // A box hides what does not fit in it.
        const id=node.getAttribute('data-librememo-id');
        if(this.metadata.annotations.some(a=>a.id===id&&['note','text'].includes(a.type)))return id;
      }
    }
    return null;
  }
  startAnnotationDrag(event,id=this.annotationIdAt(event.target)) {
    const source=this.metadata.annotations.find(a=>a.id===id);
    if(!source||!this.annotationInSection(source)||this.isInteractiveControl(event.target))return false;
    if(!this.layer?.isConnected)this.renderDrawingLayer();
    const box=TEXT_TOOLS.includes(source.type)?this.drawingHost():this.strokeBox(source);
    const drag={pointerId:event.pointerId,source,annotation:structuredClone(source),section:currentSection(this.doc),box,start:this.point(event,this.layerOrigin(box)),moved:false,delta:{x:0,y:0}};
    if(this.pdf&&source.pdfRects){drag.pdf=true;}
    else if(TEXT_TOOLS.includes(source.type)){
      drag.index=this.searchCache().get();drag.resolved=resolveTextAnchor(drag.index,source.textAnchor);
      if(!drag.resolved)return false;
      drag.contentRoot=this.doc.getElementById('reader-content')||this.doc.body;drag.textNodes=new WeakMap();drag.bounds={start:Infinity,end:0};
      for(const item of drag.index.nodes){drag.textNodes.set(item.node,item);if(drag.contentRoot.contains(item.node)){drag.bounds.start=Math.min(drag.bounds.start,item.start);drag.bounds.end=Math.max(drag.bounds.end,item.end);}}
      const offset=this.annotationDragTextOffset(drag,event);drag.grabOffset=offset==null?0:clamp(offset-drag.resolved.start,0,drag.resolved.end-drag.resolved.start-1);
    }else{
      drag.geometry=this.drawingGeometry(source);if(!drag.geometry.points.length)return false;
      const targetEl=this.resolveDrawingTarget(source);
      drag.container=this.drawableContainer(targetEl)||this.drawableContainer(event.target);
    }
    this.annotationDrag=drag;event.preventDefault();event.stopPropagation();return true;
  }
  movedTextAnnotation(drag,event) {
    if(drag.pdf)return this.pdf.dragText(drag,event);
    const offset=this.annotationDragTextOffset(drag,event),length=drag.resolved.end-drag.resolved.start;
    if(offset==null||drag.bounds.end-drag.bounds.start<length)return null;
    const start=clamp(offset-drag.grabOffset,drag.bounds.start,drag.bounds.end-length),end=start+length,text=drag.index.text;
    const range=rangeFromOffsets(this.doc,start,end,drag.index);
    if(!range||this.isInsideTocOrTopbar(range.startContainer)||this.isInsideTocOrTopbar(range.endContainer))return null;
    const textAnchor=this.sectionAnchor({...drag.annotation.textAnchor,start,end,quote:text.slice(start,end),prefix:text.slice(Math.max(0,start-40),start),suffix:text.slice(end,end+40)});
    return {...drag.annotation,textAnchor};
  }
  previewTextAnnotation(drag,next) {
    if(!this.preview){this.preview=svg(this.doc,'g',{'data-librememo-preview':''});this.layer.append(this.preview);}
    this.preview.replaceChildren();if(!next)return;
    if(drag.pdf){this.pdf.previewText(next,this.preview);return;}
    const origin=this.layerOrigin(drag.box),a=drag.annotation,range=rangeFromOffsets(this.doc,next.textAnchor.start,next.textAnchor.end,drag.index);
    for(const rect of range?.getClientRects?.()||[]){
      if(!rect.width||!rect.height)continue;
      const x=rect.left-origin.left,y=rect.top-origin.top;
      this.preview.append(a.type==='highlight'?svg(this.doc,'rect',{x,y:y+rect.height*.13,width:rect.width,height:rect.height*.78,fill:a.color,opacity:a.opacity}):svg(this.doc,'path',{d:`M${x},${y+rect.height*(a.type==='underline'?.84:.53)}h${rect.width}`,fill:'none',stroke:a.color,'stroke-width':a.width}));
    }
  }
  moveAnnotationDrag(event) {
    const drag=this.annotationDrag;if(!drag||drag.pointerId!==event.pointerId)return false;
    event.preventDefault();event.stopPropagation();
    if(this.disposed||this.tool!=='select'&&!drag.anyTool||drag.section!==currentSection(this.doc)){this.cancelAnnotationDrag();return true;}
    const origin=this.layerOrigin(drag.box),point=this.point(event,origin);let dx=point.x-drag.start.x,dy=point.y-drag.start.y;
    if(drag.geometry&&drag.container){
      const bounds=this.drawingBounds(drag.container,null,origin);
      if(bounds?.measured&&drag.geometry.points.length){
        const rawPad=['area','note','text'].includes(drag.annotation.type)?0:Math.max(0,(Number(drag.annotation.width)||0)*(drag.annotation.type==='pen'?drag.geometry.scale||1:1)/2);
        const padX=Math.min(rawPad,Math.max(0,bounds.width/2-.5)),padY=Math.min(rawPad,Math.max(0,bounds.height/2-.5));
        let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
        for(const p of drag.geometry.points){minX=Math.min(minX,p.x);maxX=Math.max(maxX,p.x);minY=Math.min(minY,p.y);maxY=Math.max(maxY,p.y);}
        const loX=bounds.x+padX-minX,hiX=bounds.x+bounds.width-padX-maxX;
        const loY=bounds.y+padY-minY,hiY=bounds.y+bounds.height-padY-maxY;
        if(loX<=hiX)dx=clamp(dx,loX,hiX);
        if(loY<=hiY)dy=clamp(dy,loY,hiY);
      }
    }
    drag.delta={x:dx,y:dy};drag.lastPoint={clientX:event.clientX,clientY:event.clientY};
    if(!drag.moved){
      if(Math.hypot(drag.delta.x,drag.delta.y)*(this.zoom||1)<4)return true;
      drag.moved=true;this.doc.documentElement.setAttribute('data-librememo-moving','');
      drag.sources=[...this.doc.querySelectorAll(`[data-librememo-id="${drag.annotation.id}"],[data-librememo-hit="${drag.annotation.id}"]`)];
      for(const node of drag.sources)node.setAttribute('data-librememo-drag-source','');
      this.selection=null;this.doc.getSelection?.()?.removeAllRanges();
      try{this.doc.documentElement.setPointerCapture?.(event.pointerId);}catch{/* Document listeners still handle an available pointer. */}
      if(drag.geometry){this.preview=this.drawAnnotation(drag.annotation,false,drag.geometry);this.preview.removeAttribute('data-librememo-id');this.preview.setAttribute('data-librememo-preview','');this.layerIn(drag.box).append(this.preview);}
    }
    this.callbacks.onAnnotationInput?.();
    if(drag.geometry)this.preview.setAttribute('transform',`translate(${drag.delta.x} ${drag.delta.y})`);
    else{drag.next=this.movedTextAnnotation(drag,event);this.previewTextAnnotation(drag,drag.next);}
    return true;
  }
  movedDrawingAnnotation(drag,event) {
    let target=this.annotationDragTarget(event);if(!target)return null;
    const from=this.layerOrigin(drag.box),moved=drag.geometry.points.map(p=>({x:p.x+drag.delta.x,y:p.y+drag.delta.y})),xs=moved.map(p=>p.x+from.left),ys=moved.map(p=>p.y+from.top);
    // A box that scrolls takes in only what fits there. Anything larger stays on the page around it.
    for(let box=this.innerBox(target);box&&box!==drag.box;box=this.innerBox(target)){
      const r=box.getBoundingClientRect();if(Math.min(...xs)>=r.left&&Math.max(...xs)<=r.right&&Math.min(...ys)>=r.top&&Math.max(...ys)<=r.bottom)break;
      target=parentOf(box);
    }
    let container=this.drawableContainer(target);
    if(!container){
      if(!drag.container)return null;
      target=this.resolveDrawingTarget(drag.annotation)||drag.container;
      container=drag.container;
    }
    const origin=this.drawingOrigin(target),rawPoint=event&&Number.isFinite(event.clientX)?this.point(event,origin):null,box=this.elementAnchor(target,true,rawPoint),bounds=this.drawingBounds(container,box,origin);
    const scale=drag.geometry.scale||1,strokeWidth=(Number(drag.annotation.width)||0)*(drag.annotation.type==='pen'?scale:1);
    const points=moved.map(p=>this.clampDrawingPoint({x:p.x+from.left-origin.left,y:p.y+from.top-origin.top},bounds?.measured?bounds:null,drag.annotation.type,strokeWidth));
    const next={...drag.annotation,anchor:box.key,anchorTarget:box.target};let width=box.width,height=box.height;
    if(this.pdf)next.pdfPage=Number(box.key.slice(1));
    if(next.type==='pen'&&box.fontSize){
      const fontSize=box.fontSize/scale;
      if(!Number.isFinite(fontSize)||fontSize<.1||fontSize>1000)return null;
      const basis={width:clamp(width/scale,1,1e8),height:clamp(height/scale,1,1e8),fontSize};width=basis.width*scale;height=basis.height*scale;
      const textAnchor=this.capturePenTextAnchor(this.resolveDrawingTarget(next),points,box,origin,scale);
      if(textAnchor)basis.textAnchor=textAnchor;next.penBasis=basis;
    }else if(next.type==='pen')delete next.penBasis;
    next.points=points.map(p=>({x:(p.x-box.x)/width,y:(p.y-box.y)/height}));return next;
  }
  cancelAnnotationDrag() {
    const drag=this.annotationDrag;if(!drag)return false;this.annotationDrag=null;
    if(drag.moved){this.suppressAnnotationClick=performance.now()+500;this.annotationDragEndedAt=performance.now();}
    this.preview?.remove();this.preview=null;
    for(const node of drag.sources||[])node.removeAttribute('data-librememo-drag-source');
    this.doc.documentElement.removeAttribute('data-librememo-moving');
    try{if(this.doc.documentElement.hasPointerCapture?.(drag.pointerId))this.doc.documentElement.releasePointerCapture(drag.pointerId);}catch{/* The pointer may already have been released. */}
    return true;
  }
  finishAnnotationDrag(event) {
    const drag=this.annotationDrag;if(!drag||drag.pointerId!==event.pointerId)return false;
    // Keep a touch drop at the last visible preview; a release can report
    // coordinates after the browser has already ended direct manipulation.
    if(drag.moved&&event.pointerType!=='touch')this.moveAnnotationDrag(event);
    if(this.annotationDrag!==drag)return true;
    let next=null;
    if(drag.moved&&this.metadata.annotations.includes(drag.source)&&drag.section===currentSection(this.doc)){
      if(drag.geometry){if(Math.hypot(drag.delta.x,drag.delta.y)>.001)next=this.movedDrawingAnnotation(drag,event.pointerType==='touch'?drag.lastPoint:event);}
      else if(drag.pdf)next=drag.next;
      else{const entry=this.searchCache().entry(this.doc.body);this.searchCache().flush(entry);if(!entry.dirty&&entry.index===drag.index)next=drag.next;if(next?.textAnchor.start===drag.resolved.start&&next?.textAnchor.end===drag.resolved.end)next=null;}
    }
    this.cancelAnnotationDrag();
    if(drag.moved){event.preventDefault();event.stopPropagation();if(next)this.commit(this.metadata.annotations.map(a=>a.id===next.id?next:a));}
    // A plain tap on a memo box or free text under another tool opens it, as the select tool does.
    else if(drag.anyTool){event.preventDefault();event.stopPropagation();this.suppressAnnotationClick=performance.now()+500;this.selectedId=drag.source.id;this.callbacks.onSelect?.(this.selectedId);}
    return true;
  }
  textMarkPoint(event,strict=false) {
    const hit=this.textAtClick(event);if(hit?.node)return this.isInteractiveControl(hit.node)||hit.node.parentElement?.closest('[contenteditable]')?null:hit;
    if(strict)return null;
    // A moving finger may reach the whitespace at a line end. Keep the nearest
    // text caret, while refusing controls and text outside this document.
    let node,offset;
    try{const caret=this.doc.caretPositionFromPoint?.(event.clientX,event.clientY),range=caret?null:this.doc.caretRangeFromPoint?.(event.clientX,event.clientY);node=caret?.offsetNode||range?.startContainer;offset=caret?.offset??range?.startOffset;}catch{return null;}
    if(node?.nodeType!==3||!Number.isInteger(offset)||!node.isConnected||!node.textContent.trim()||!this.doc.body.contains(node)||this.isInteractiveControl(node)||(node.parentElement?.closest('script,style,noscript,textarea,template,[data-librememo-ui],[contenteditable]')||node.parentElement?.closest('svg')&&!node.parentElement?.closest('foreignObject [data-office-text]')))return null;
    return {node,offset:clamp(offset,0,node.textContent.length-1)};
  }
  startTextMarkGesture(event) {
    if(!TEXT_TOOLS.includes(this.tool)||!['touch','pen'].includes(event.pointerType)||this.disposed||this.host?.hidden||this.preparing)return false;
    if(this.textMarkGesture){this.cancelTextMarkGesture();return true;}
    if(event.isPrimary===false)return false;
    const start=this.textMarkPoint(event,true);if(!start)return false;
    const target=this.doc.documentElement;
    this.textMarkGesture={pointerId:event.pointerId,type:this.tool,start,target,x:event.clientX,y:event.clientY,section:currentSection(this.doc),moved:false,range:null};
    this.selection=null;this.doc.getSelection()?.removeAllRanges();
    event.preventDefault();event.stopPropagation();
    try{target.setPointerCapture?.(event.pointerId);}catch{/* Document listeners still receive an available pointer. */}
    this.callbacks.onAnnotationInput?.();return true;
  }
  moveTextMarkGesture(event) {
    const state=this.textMarkGesture;if(!state||state.pointerId!==event.pointerId)return false;
    event.preventDefault();event.stopPropagation();
    if(this.disposed||this.host?.hidden||this.preparing||this.tool!==state.type||currentSection(this.doc)!==state.section||!state.start.node.isConnected){this.cancelTextMarkGesture();return true;}
    if(!state.moved&&Math.hypot(event.clientX-state.x,event.clientY-state.y)<4)return true;
    const hit=this.textMarkPoint(event);if(!hit)return true;
    const forward=hit.node===state.start.node?hit.offset>=state.start.offset:!!(state.start.node.compareDocumentPosition(hit.node)&4);
    const first=forward?state.start:hit,last=forward?hit:state.start,range=this.doc.createRange(),selection=this.doc.getSelection();
    range.setStart(first.node,first.offset);range.setEnd(last.node,last.offset+1);
    if(!selection)return true;
    state.moved=true;state.range=range;selection.removeAllRanges();selection.addRange(range);
    this.callbacks.onAnnotationInput?.();return true;
  }
  cancelTextMarkGesture() {
    const state=this.textMarkGesture;if(!state)return false;
    this.textMarkGesture=null;this.selection=null;this.doc.getSelection()?.removeAllRanges();
    this.suppressAnnotationClick=performance.now()+500;
    try{state.target?.releasePointerCapture?.(state.pointerId);}catch{/* Capture may already have been released. */}
    return true;
  }
  finishTextMarkGesture(event) {
    const state=this.textMarkGesture;if(!state||state.pointerId!==event.pointerId)return false;
    if(event.pointerType!=='touch')this.moveTextMarkGesture(event);
    const valid=!this.disposed&&!this.host?.hidden&&!this.preparing&&this.textMarkGesture===state&&state.moved&&state.range&&this.tool===state.type&&currentSection(this.doc)===state.section&&state.range.startContainer.isConnected&&state.range.endContainer.isConnected;
    const anchor=valid?selectionAnchor(this.doc,state.range,this.searchCache().get()):null;
    this.cancelTextMarkGesture();event.preventDefault();event.stopPropagation();
    if(anchor)this.addText(state.type,anchor);
    return true;
  }
  pointerDown(event) {
    if (event.button !== 0 || this.disposed || this.host?.hidden || this.preparing) return;
    if(this.touchScroll&&event.pointerType==='touch')return;
    if(this.gesture){
      // A primary down is a new stroke even if the preceding release never arrived.
      // A second finger, or a palm alongside a stylus, does not own the current stroke.
      if(event.pointerId!==this.gesture.pointerId && (event.isPrimary===false ||
        (event.pointerType!==this.gesture.pointerType && event.pointerType!=='pen')))return;
      this.cancelDrawingGesture();
    }
    this.suppressAnnotationClick=0;
    if(this.annotationDrag){this.cancelAnnotationDrag();return;}
    if(this.tool==='select'&&this.startAnnotationDrag(event))return;
    // A memo box or free text moves by dragging whatever tool is on (often the one that just wrote it).
    if(this.tool!=='select'&&this.tool!=='eraser'){const id=this.noteAtPoint(event);if(id&&this.startAnnotationDrag(event,id)){this.annotationDrag.anyTool=true;return;}}
    if (this.tool === 'eraser') {
      const id = this.annotationIdAt(event.target); if (id) { event.preventDefault(); if(event.pointerType==='touch')this.touchErase={pointerId:event.pointerId,id};else this.remove(id); } return;
    }
    if (this.isInteractiveControl(event.target)) return;
    if(this.startTextMarkGesture(event))return;
    if (DRAW_TOOLS.includes(this.tool) || ['note','text'].includes(this.tool)) {
      if(event.isPrimary===false)return;
      const container = this.drawableContainer(event.target);
      if (!container) return;
      const host = this.drawingHost(), scrollHost = this.layerHost(event.target, host);
      if (!this.layer?.isConnected || this.layer.parentElement !== (host || this.doc.body)) this.renderDrawingLayer();
      const origin = this.layerOrigin(scrollHost);
      const rawPoint = this.point(event,origin);
      const anchor = this.elementAnchor(event.target,true,rawPoint);
      const bounds = this.drawingBounds(container, anchor, origin);
      if (bounds?.measured && (rawPoint.x < bounds.x || rawPoint.x > bounds.x + bounds.width || rawPoint.y < bounds.y || rawPoint.y > bounds.y + bounds.height)) return;
      event.preventDefault(); event.stopPropagation();
      const p = this.clampDrawingPoint(rawPoint, bounds, this.tool, this.width);
      const target=this.doc.documentElement;
      this.gesture = {pointerId:event.pointerId, pointerType:event.pointerType, target, container, scrollHost, bounds, type:this.tool, anchor, points:[p]};
      this.callbacks.onAnnotationInput?.();
      // Source readers may replace the paragraph or text mark underneath a moving pen.
      try{target.setPointerCapture?.(event.pointerId);}catch{/* The document listeners still receive available events. */}
      if(this.tool==='pen')this.updateDrawingPreview(this.gesture);
    }
  }
  appendPenPoint(gesture,event,bounds,origin,final=false) {
    if(!Number.isFinite(event.clientX)||!Number.isFinite(event.clientY))return;
    const p=this.clampDrawingPoint(this.point(event,origin),bounds,'pen',this.width);
    const last=gesture.points.at(-1),distance=Math.hypot(p.x-last.x,p.y-last.y);
    if(distance>=1 || (final&&distance>0))gesture.points.push(p);
  }
  updateDrawingPreview(gesture) {
    if(gesture.type==='pen'&&this.preview){
      this.preview.setAttribute('d',penPath(gesture.points));
    }else{
      this.preview?.remove();
      this.preview=this.drawAnnotation(this.annotation(gesture.type,{points:gesture.points}),true);
      this.preview?.setAttribute('data-librememo-preview','');
    }
    const layer=this.preview&&this.layerIn(gesture.scrollHost);
    if(layer&&this.preview.parentNode!==layer)layer.append(this.preview);
  }
  pointerMove(event) {
    if(this.touchScroll&&event.pointerType==='touch')return;
    if(this.moveTextMarkGesture(event))return;
    if(this.moveAnnotationDrag(event))return;
    if (!this.gesture || this.gesture.pointerId !== event.pointerId) return;
    const g = this.gesture;
    if(event.buttons===0 && ['mouse','pen'].includes(event.pointerType)){this.cancelDrawingGesture();return;}
    event.preventDefault();
    const origin=this.layerOrigin(g.scrollHost);
    const bounds = g.container ? this.drawingBounds(g.container, g.anchor,origin) : g.bounds;
    if (g.type === 'pen') {
      const count=g.points.length;
      for(const sample of event.getCoalescedEvents?.()||[])this.appendPenPoint(g,sample,bounds,origin);
      this.appendPenPoint(g,event,bounds,origin);
      if(g.points.length===count)return;
    }else g.points[1]=this.clampDrawingPoint(this.point(event,origin),bounds,g.type,this.width);
    this.callbacks.onAnnotationInput?.();
    this.updateDrawingPreview(g);
  }
  async pointerUp(event) {
    if(this.touchScroll&&event.pointerType==='touch')return;
    if(this.touchErase?.pointerId===event.pointerId){const {id}=this.touchErase;this.touchErase=null;if(this.tool==='eraser')this.remove(id);return;}
    if(this.finishTextMarkGesture(event))return;
    if(this.finishAnnotationDrag(event))return;
    if (this.gesture && this.gesture.pointerId === event.pointerId) {
      event.preventDefault();
      const g=this.gesture;
      this.cancelDrawingGesture();
      const origin=this.layerOrigin(g.scrollHost);
      const bounds = g.container ? this.drawingBounds(g.container, g.anchor,origin) : g.bounds;
      // Some touch releases report the viewport origin instead of a final contact.
      if(g.type==='pen'){
        this.suppressAnnotationClick=performance.now()+500;
        if(!(event.pointerType==='touch'&&event.clientX===0&&event.clientY===0))this.appendPenPoint(g,event,bounds,origin,true);
      }
      const clampedPoints = bounds ? g.points.map(p => this.clampDrawingPoint(p, bounds, g.type, this.width)) : g.points;
      const points = clampedPoints.map(p => ({x:(p.x - g.anchor.x) / g.anchor.width, y:(p.y - g.anchor.y) / g.anchor.height}));
      if (['note','text'].includes(g.type)) {
        const text = await this.callbacks.requestText?.(g.type);
        if (text?.trim()) this.commit([...this.metadata.annotations, this.annotation(g.type, {anchor:g.anchor.key, anchorTarget:g.anchor.target, points:[points[0]], text:text.trim()})]);
      } else if (g.type==='pen' || clampedPoints.length > 1) {
        const penBasis = g.type === 'pen' && g.anchor.fontSize ? {width:g.anchor.width,height:g.anchor.height,fontSize:g.anchor.fontSize} : null;
        const next = this.annotation(g.type, {anchor:g.anchor.key, anchorTarget:g.anchor.target, points, ...(penBasis ? {penBasis} : {})});
        if(penBasis && this.doc){
          const textAnchor=this.capturePenTextAnchor(this.resolveDrawingTarget(next),clampedPoints,g.anchor,origin);
          if(textAnchor)penBasis.textAnchor=textAnchor;
        }
        if (g.type === 'pen' && this.penTTL > 0) {
          this.temporaryPens ||= new Set();
          const entry={annotation:next};
          this.temporaryPens.add(entry);
          this.paintTemporaryPen(entry);
          entry.timer=setTimeout(()=>{entry.node?.remove();this.temporaryPens.delete(entry);},this.penTTL*1000);
        } else this.commit([...this.metadata.annotations, next],{drawingOnly:g.type==='pen'});
      }
      return;
    }
    if (this.tool === 'select') setTimeout(() => {
      if (this.disposed || this.tool !== 'select') return;
      this.captureTextSelection();
      if (this.selection) this.callbacks.onTextSelection?.(this.selection);
    }, 0);
    if (TEXT_TOOLS.includes(this.tool)&&!['touch','pen'].includes(event.pointerType)) {
      const tool=this.tool,section=currentSection(this.doc);
      setTimeout(() => {
        if(this.disposed||this.tool!==tool||currentSection(this.doc)!==section)return;
        const selection = this.doc.getSelection();
        if (selection?.rangeCount && !selection.isCollapsed) this.addText(tool, selectionAnchor(this.doc, selection.getRangeAt(0),this.searchCache().get()));
      }, 0);
    }
  }
  render() {
    this.cancelTextMarkGesture();this.cancelAnnotationDrag();
    this.dynamicObserver?.disconnect();
    this.searchIndexCache?.invalidate();this.searchMarks=[];this.bookSearchMarks=[];
    cleanAnnotations(this.doc); this.selectedId = null;
    const style = this.doc.createElement('style'); style.id = 'librememo-annotation-style';
    style.textContent = UNSNAPPED_STYLE+'[data-librememo-layer-box]{position:relative}[data-librememo-mark]{border-radius:2px;box-decoration-break:clone;-webkit-box-decoration-break:clone;text-decoration-skip-ink:none}[data-rhwp-gap]>[data-librememo-mark]{display:inline-block;width:100%}'; this.doc.head.append(style);
    const textAnnotations=this.pdf?[]:this.metadata.annotations.filter(a=>TEXT_TOOLS.includes(a.type));
    const index=textAnnotations.length?textIndex(this.doc):null;
    const section = currentSection(this.doc);
    for (const annotation of textAnnotations) {
      if (!this.annotationInSection(annotation,section)) continue;
      const resolved = resolveTextAnchor(index, annotation.textAnchor); if (!resolved) continue;
      const fill = `${annotation.color}${Math.round(annotation.opacity * 255).toString(16).padStart(2,'0')}`;
      const style = annotation.type === 'highlight' ? `background:linear-gradient(transparent 13%,${fill} 13%,${fill} 91%,transparent 91%);color:inherit` : `text-decoration-line:${annotation.type === 'underline' ? 'underline' : 'line-through'};text-decoration-color:${annotation.color};text-decoration-thickness:${annotation.width}px;text-underline-offset:0.1em;text-decoration-skip-ink:none`;
      wrapOffsets(this.doc, resolved.start, resolved.end, {'data-librememo-mark':'','data-librememo-id':annotation.id}, style,index);
    }
    // Annotation restoration already made a current index. Adopt it instead
    // of walking the book again on the first search.
    if(index)this.searchCache().seed(this.doc.body,index);
    this.renderDrawingLayer();
    if(this.pdf)this.pdf.renderTextMarks();
    if (this.searchQuery&&!this.pdf) this.search(this.searchQuery, false);
    if (this.bookSearchHit) this.stepDocumentBookSearch(0,{move:false});
    this.observeDynamicDocument();
  }
  drawingGeometry(annotation, textIndexes = null,layout=null) {
    if (!this.annotationInSection(annotation,layout?.section??currentSection(this.doc))) return {points:[],scale:1};
    if (!annotation.anchor) return {points:annotation.points,scale:1};
    const element = this.resolveDrawingTarget(annotation,layout);
    // A delayed/absent paragraph is not the whole page. Keep its saved data,
    // and draw only once that actual target exists and has a rendered box.
    if (!element) return {points:[],scale:1};
    let metrics=layout?.boxes.get(element);
    if(metrics===undefined){
      const main=layout?layout.origin.scrollHost:this.drawingHost(),host=this.layerHost(element,main),origin=layout&&host===main?layout.origin:this.layerOrigin(host);
      const visible=element.getClientRects?.().length!==0&&(!host||host.contains(element)||element===this.doc.body||element===this.doc.documentElement||element.contains(host))&&!this.outOfSight(element,host);
      metrics=visible?{origin,box:this.anchorBox(element,origin)}:null;layout?.boxes.set(element,metrics);
    }
    if(!metrics)return {points:[],scale:1};
    const {box,origin} = metrics, scrollHost = origin.scrollHost;
    if ((element === this.doc.body || element === scrollHost || element.matches?.('main,article[data-office-slides],article[data-office-pages]')) && this.doc.querySelector('article[data-office-slides] > .office-slide, article[data-office-pages] > .office-page')) {
      const slides = [...this.doc.querySelectorAll('article[data-office-slides] > .office-slide')];
      const pages = slides.length ? slides : [...this.doc.querySelectorAll('article[data-office-pages] > .office-page')].map(p => p.querySelector?.(':scope > [data-djvu-page], :scope > svg') || p);
      if (pages.length && annotation.points?.length) {
        const f0 = annotation.penBasis?.fontSize || this.readingFontSize || 16;
        const W0 = annotation.penBasis?.width || box.width;
        const H0 = annotation.penBasis?.height || box.height;
        const svgEl = pages[0].localName === 'svg' ? pages[0] : pages[0].querySelector?.('svg');
        const vb = (svgEl?.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
        const pageBox0 = this.anchorBox(pages[0], origin);
        const aspect = vb[2] > 0 && vb[3] > 0 ? vb[3] / vb[2] : (pageBox0.height / Math.max(1, pageBox0.width));
        const emW = slides.length ? 60 : (vb[2] > 0 ? vb[2] / 16 : 60);
        const scale0 = f0 / (this.readingFontSize || 16);
        const w0 = Math.min(Math.max(1, (W0 - 3 * f0) * Math.min(1, scale0)), emW * f0);
        const x0 = Math.max(1.5 * f0, (W0 - w0) / 2);
        const h0 = Math.max(1, w0 * aspect);
        const avgPy = annotation.points.reduce((s, p) => s + p.y * H0, 0) / annotation.points.length;
        const idx = clamp(Math.floor(Math.max(0, avgPy - .75 * f0) / Math.max(1, h0 + 1.5 * f0)), 0, pages.length - 1);
        const y0 = 1.5 * f0 + idx * (h0 + 1.5 * f0);
        const targetPage = pages[idx];
        const pBox = this.anchorBox(targetPage, origin);
        const scale = annotation.type === 'pen' && annotation.penBasis ? pBox.width / Math.max(1, w0) : 1;
        const strokeWidth = (Number(annotation.width) || 0) * scale;
        const bounds = {x:pBox.x, y:pBox.y, width:pBox.width, height:pBox.height};
        const points = annotation.points.map(p => this.clampDrawingPoint({
          x:pBox.x + ((p.x * W0 - x0) / w0) * pBox.width,
          y:pBox.y + ((p.y * H0 - y0) / h0) * pBox.height,
        }, bounds, annotation.type, strokeWidth));
        return {points, scale};
      }
    }
    if (annotation.type === 'pen') {
      const fontSize = 'fontSize' in metrics?metrics.fontSize:(metrics.fontSize=this.drawingFontSize(element));
      let basis = annotation.penBasis;
      if (!basis && fontSize) {
        // Old files have no drawing-time font size. Preserve their first visible
        // appearance as the baseline; never guess it from the whole page.
        this.legacyPenBases ||= new Map();
        basis = this.legacyPenBases.get(annotation.id);
        if (!basis) { basis = {width:box.width,height:box.height,fontSize}; this.legacyPenBases.set(annotation.id,basis); }
      }
      if (basis && fontSize) {
        let scale = fontSize / basis.fontSize, dx=0, dy=0, textChanged=false, rect=null;
        let index;
        const getIndex=()=>{
          if(index===undefined){
            if(textIndexes && !textIndexes.has(element))textIndexes.set(element,this.penTextIndex(element));
            index=textIndexes ? textIndexes.get(element) : this.penTextIndex(element);
          }
          return index;
        };
        if(!basis.textAnchor){
          // Older files do not contain a glyph reference. Pin their first visible
          // appearance without moving it or dirtying the document on open.
          this.legacyPenTextBases ||= new WeakMap();
          let cached=this.legacyPenTextBases.get(annotation.points);
          // A known old baseline must be measured at its drawing-time size.
          // Guessing a glyph from an already enlarged/reflowed stroke would
          // make it jump to the wrong word when the original size is restored.
          if(!cached && Math.abs(scale-1)<1e-6){
            const initialPoints=annotation.points.map(p=>({x:box.x+p.x*basis.width*scale,y:box.y+p.y*basis.height*scale}));
            const textAnchor=this.capturePenTextAnchor(element,initialPoints,box,origin,scale,getIndex());
            cached={basis:textAnchor?{...basis,textAnchor}:basis,scale};if(!this.layingCopy)this.legacyPenTextBases.set(annotation.points,cached);
          }
          if(cached){basis=cached.basis;textChanged=Math.abs(scale-cached.scale)>1e-6;}
        }
        if(basis.textAnchor){
          const textIndex=getIndex(),hit=textIndex && this.resolvePenTextAnchor(textIndex,basis.textAnchor);
          rect=hit && this.penTextRect(textIndex,hit.start,hit.end,origin);
          if(rect){
            scale=rect.fontSize/basis.textAnchor.fontSize;
            dx=rect.x-box.x-basis.textAnchor.x*scale;dy=rect.y-box.y-basis.textAnchor.y*scale;
            textChanged ||= Math.abs(dx)>.01 || Math.abs(dy)>.01;
          }
        }
        const reflowReaderScaled = Boolean(
          this.doc?.getElementById?.('librememo-reading-font-style') ||
          this.doc?.getElementById?.('librememo-source-font-style') ||
          this.doc?.getElementById?.('book-manifest') ||
          this.doc?.querySelector?.('article[data-ebook],.office-word,.office-subtitles,.office-sheet,.office-plain')
        );
        if (reflowReaderScaled && annotation.points?.length) {
          let minPx = Infinity, maxPx = -Infinity, minPy = Infinity, maxPy = -Infinity;
          for (const p of annotation.points) {
            minPx = Math.min(minPx, p.x); maxPx = Math.max(maxPx, p.x);
            minPy = Math.min(minPy, p.y); maxPy = Math.max(maxPy, p.y);
          }
          const cy0 = (minPy + maxPy) / 2;
          const strokeSpanY0 = (maxPy - minPy) * basis.height;
          const useLineY = Boolean(rect && strokeSpanY0 <= Math.max(basis.fontSize * 3.5, 84) && Math.abs(cy0 * basis.height - basis.textAnchor.y) <= Math.max(basis.fontSize * 4, 96));
          let points = annotation.points.map(p => ({
            x: box.x + p.x * box.width,
            y: useLineY ? (box.y + p.y * basis.height * scale + dy) : (box.y + cy0 * box.height + (p.y - cy0) * basis.height * Math.min(scale, box.height / Math.max(1, basis.height))),
          }));
          const container = this.drawableContainer(element);
          const bounds = container ? this.drawingArea(container, origin) : null;
          if (bounds?.measured) {
            const rawPad = Math.max(0, (Number(annotation.width) || 0) * scale / 2);
            const padX = Math.min(rawPad, Math.max(0, bounds.width / 2 - .5));
            const padY = Math.min(rawPad, Math.max(0, bounds.height / 2 - .5));
            let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
            for (const p of points) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
            let shiftX = 0, shiftY = 0;
            if (minX < bounds.x + padX) shiftX = bounds.x + padX - minX;
            else if (maxX > bounds.x + bounds.width - padX) shiftX = (bounds.x + bounds.width - padX) - maxX;
            if (minY < bounds.y + padY) shiftY = bounds.y + padY - minY;
            else if (maxY > bounds.y + bounds.height - padY) shiftY = (bounds.y + bounds.height - padY) - maxY;
            points = points.map(p => this.clampDrawingPoint({x:p.x + shiftX, y:p.y + shiftY}, bounds, 'pen', (Number(annotation.width) || 0) * scale));
          }
          return {points, scale, basis, textChanged};
        }
        return {points:annotation.points.map(p => ({x:box.x+p.x*basis.width*scale+dx,y:box.y+p.y*basis.height*scale+dy})),scale,basis,textChanged};
      }
    }
    const fixedContainer = this.fixedPageContainer(element);
    const fixedBounds = fixedContainer ? this.drawingBounds(fixedContainer, null, origin) : null;
    const rawPoints = annotation.points.map(p => ({x:box.x + p.x * box.width, y:box.y + p.y * box.height}));
    return {
      points:fixedBounds?.measured ? rawPoints.map(p => this.clampDrawingPoint(p, fixedBounds, 'area', 0)) : rawPoints,
      scale:1,
    };
  }
  // The box with the layer that this stroke belongs to, or null for the whole page.
  strokeElement(annotation, layout = null) { return annotation.anchor && !this.pdf ? this.resolveDrawingTarget(annotation, layout) : null; }
  strokeBox(annotation, layout = null, element = this.strokeElement(annotation, layout)) {
    const host = layout ? layout.origin.scrollHost : this.drawingHost();
    return element ? this.layerHost(element, host) : host;
  }
  absolutePoints(annotation) { return this.drawingGeometry(annotation).points; }
  annotationIdAt(target) {
    const node=(target?.nodeType===3?target.parentElement:target)?.closest?.('[data-librememo-id],[data-librememo-hit]');
    const id=node?.getAttribute('data-librememo-id')||node?.getAttribute('data-librememo-hit');
    return id&&this.metadata.annotations.some(annotation=>annotation.id===id)?id:null;
  }
  syncAnnotationPicking() {
    const root=this.doc?.documentElement,tool=this.tool||'select';
    if(['select','eraser'].includes(tool)){if(root?.getAttribute?.('data-librememo-picking')!==tool)root?.setAttribute?.('data-librememo-picking',tool);}else root?.removeAttribute?.('data-librememo-picking');
    // Six screen pixels beyond either edge, independent of the reader zoom.
    const padding=12/(this.zoom||1)+'px';
    for(const layer of [this.layer,...this.boxLayers?.values()||[]])if(layer?.style&&layer.style.getPropertyValue('--librememo-hit-padding')!==padding)layer.style.setProperty('--librememo-hit-padding',padding);
  }
  drawingHitArea(node,id) {
    if(!['path','rect','ellipse','circle'].includes(node.localName))return null;
    const hit=node.cloneNode(false),width=node.getAttribute('stroke')==='none'?0:Number(node.getAttribute('stroke-width'))||0;
    hit.removeAttribute('data-librememo-id');hit.setAttribute('data-librememo-hit',id);hit.setAttribute('aria-hidden','true');hit.setAttribute('fill','none');hit.setAttribute('stroke','transparent');
    hit.setAttribute('style',`pointer-events:none;stroke-width:calc(${width}px + var(--librememo-hit-padding,12px))`);
    return hit;
  }
  drawAnnotation(annotation, preview = false, geometry = null) {
    const {points:p,scale} = preview ? {points:annotation.points,scale:1} : geometry || this.drawingGeometry(annotation); if (!p?.length) return null;
    const attrs = {stroke:annotation.color, 'stroke-width':annotation.width * (annotation.type === 'pen' ? scale : 1), fill:'none', ...(FILL_TOOLS.includes(annotation.type)&&annotation.fill===true?{fill:annotation.color,'fill-opacity':annotation.fillOpacity}:{}), opacity:annotation.opacity, 'stroke-linecap':'round', 'stroke-linejoin':'round', 'data-librememo-id':annotation.id, style:'pointer-events:visiblePainted;cursor:pointer'};
    const first = p[0]; const last = p.at(-1);
    if (annotation.type === 'pen') return svg(this.doc, 'path', {...attrs, d:penPath(p)});
    if (['rect','area'].includes(annotation.type)) return svg(this.doc, 'rect', {...attrs, x:Math.min(first.x,last.x), y:Math.min(first.y,last.y), width:Math.abs(first.x-last.x), height:Math.abs(first.y-last.y), ...(annotation.type === 'area' ? {fill:annotation.color, stroke:'none'} : {})});
    if (annotation.type === 'area-underline') return svg(this.doc, 'path', {...attrs, d:`M${first.x},${first.y}L${last.x},${last.y}`});
    if (annotation.type === 'ellipse') return svg(this.doc, 'ellipse', {...attrs, cx:(first.x+last.x)/2, cy:(first.y+last.y)/2, rx:Math.abs(first.x-last.x)/2, ry:Math.abs(first.y-last.y)/2});
    if (annotation.type === 'circle') return svg(this.doc, 'circle', {...attrs, cx:(first.x+last.x)/2, cy:(first.y+last.y)/2, r:Math.min(Math.abs(first.x-last.x),Math.abs(first.y-last.y))/2});
    if (annotation.type === 'arrow') {
      const angle = Math.atan2(last.y-first.y,last.x-first.x); const len = 12 + annotation.width;
      return svg(this.doc, 'path', {...attrs, d:`M${first.x},${first.y}L${last.x},${last.y}M${last.x-len*Math.cos(angle-.5)},${last.y-len*Math.sin(angle-.5)}L${last.x},${last.y}L${last.x-len*Math.cos(angle+.5)},${last.y-len*Math.sin(angle+.5)}`});
    }
    if (['note','text'].includes(annotation.type)) {
      const group = svg(this.doc, 'g', {'data-librememo-id':annotation.id, style:'pointer-events:visiblePainted;cursor:pointer'});
      // A− / A+ resize memo text with the document text; a memo written at another size keeps its proportion.
      // PDF pages already scale as a whole. The line breaks stay, so the memo simply grows or shrinks.
      const k=this.pdf?1:this.readingFontScale()/(annotation.textScale||1),base=textLook(annotation);
      const look={...base,size:base.size*k,lineHeight:base.lineHeight*k,pad:base.pad*k,baseline:base.baseline*k},lines=textLines(annotation.text,look.chars),x=first.x,y=first.y;
      if (look.boxed) group.append(svg(this.doc, 'rect', {x,y,width:Math.min(340*look.size/14,Math.max(130*k,Math.max(...lines.map(l=>l.length))*look.size*.86+look.pad*2)),height:lines.length*look.lineHeight+look.pad*2,rx:5*k,fill:look.background||'none',stroke:look.border||'none','stroke-width':look.border?1.5:0}));
      const text = svg(this.doc, 'text', {x:x+look.pad,y:y+look.pad+look.baseline,fill:look.color,'font-size':look.size,'font-weight':look.weight,'font-family':'system-ui,sans-serif'});
      lines.forEach((line,i) => { const span = svg(this.doc, 'tspan', {x:x+look.pad,dy:i===0?0:look.lineHeight}); span.textContent = line || ' '; text.append(span); }); group.append(text); return group;
    }
    return null;
  }
  paintTemporaryPen(entry) {
    const node=this.drawAnnotation(entry.annotation);
    entry.node?.remove();entry.node=node;
    if(node){node.setAttribute('data-librememo-preview','');this.layerIn(this.strokeBox(entry.annotation)).append(node);}
  }
  // With `only`, the other strokes stay as they were laid last: a table that is moved asks for its own in every frame.
  renderDrawingLayer(only=null) {
    if (!this.doc || this.disposed || this.preparing) return;
    this.cancelAnnotationDrag();
    // Keep one overlay: source Mutation/ResizeObservers must not see a removed
    // and reinserted SVG every time their own layout changes.
    const scrollHost=this.ensureAnnotationLayerHost();
    const hostParent=scrollHost||this.doc.body;
    let layer=this.doc.getElementById(LAYER_ID);
    const drawings=this.metadata.annotations.filter(a=>!TEXT_TOOLS.includes(a.type)&&!isVideoNote(a));
    // These measurements are shared only within this synchronous pass. Never
    // retain boxes across reflow, zoom, chapter replacement or font changes.
    const layout=drawings.length?{...this.drawingTargetContext(),origin:this.layerOrigin(scrollHost),boxes:new WeakMap()}:null;
    const textIndexes=new WeakMap(),before=only&&this.laidDrawings,laid=drawings.map(a=>{
      const last=before&&!only.has(a)&&before.get(a);if(last)return last;
      const element=this.strokeElement(a,layout);return {element,host:this.strokeBox(a,layout,element),geometry:this.drawingGeometry(a,textIndexes,layout)};
    }),geometry=laid.map(({geometry})=>geometry);
    this.laidDrawings=new WeakMap(drawings.map((a,i)=>[a,laid[i]]));
    let upgraded=false;
    if(!this.layingCopy)drawings.forEach((a,i)=>{
      // Persist a legacy baseline only after a font change, so simply opening
      // an old file does not mark it edited. Reload/export then retain the scale.
      if(a.type==='pen' && geometry[i].basis && ((!a.penBasis && Math.abs(geometry[i].scale-1)>1e-6) || (!a.penBasis?.textAnchor && geometry[i].basis.textAnchor && geometry[i].textChanged))){a.penBasis={...geometry[i].basis};upgraded=true;}
    });
    // What is drawn in a box that scrolls by itself has its layer there, and so it moves with the text and ends at the same edge.
    const hosts=laid.map(({host})=>host),boxes=[...new Set(hosts)];
    const contentKey=JSON.stringify(drawings);
    const layoutKey=JSON.stringify([this.readingFontScale(),geometry.map(({points,scale},i)=>({points,scale,box:boxes.indexOf(hosts[i])}))]);
    if(!layer){
      layer=svg(this.doc,'svg',{id:LAYER_ID,'aria-label':t('LibreMemo 주석'),style:LAYER_STYLE});
      layer.dataset.librememoUi='';hostParent.append(layer);
      this.drawingContentKey=null;this.drawingLayoutKey=null;
    } else if (layer.parentElement!==hostParent) {
      hostParent.append(layer);
      this.drawingContentKey=null;this.drawingLayoutKey=null;
    }
    this.layer=layer;
    const layers=new Map(boxes.map(box=>[box,this.layerIn(box)]));
    this.syncAnnotationPicking();
    const width=scrollHost ? Math.max(1, scrollHost.clientWidth || this.doc.documentElement?.clientWidth || this.naturalWidth) : (this.nativeScroll ? this.doc.documentElement?.clientWidth || this.naturalWidth : this.naturalWidth);
    const height=(this.nativeScroll || scrollHost) ? 1 : this.naturalHeight || 800;
    if(layer.getAttribute('width')!==String(width))layer.setAttribute('width',String(width));
    if(layer.getAttribute('height')!==String(height))layer.setAttribute('height',String(height));
    if(contentKey!==this.drawingContentKey || layoutKey!==this.drawingLayoutKey){
      for(const target of [layer,...this.boxLayers?.values()||[]])target.replaceChildren(...drawings.flatMap((a,i)=>{if(layers.get(hosts[i])!==target)return [];const node=this.drawAnnotation(a,false,geometry[i]);if(!node)return [];const hit=this.drawingHitArea(node,a.id);return hit?[node,hit]:[node];}));
      // A memo on the last lines of a box needs room to be read to its end.
      for(const [box,target] of layers)if(target!==layer){const area=drawings.some((a,i)=>hosts[i]===box&&['note','text'].includes(a.type))&&target.getBBox?.();target.setAttribute('height',String(area?Math.max(1,Math.ceil(area.y+area.height)):1));}
      this.drawingContentKey=contentKey;this.drawingLayoutKey=layoutKey;
    }
    if(this.temporaryPens)for(const entry of this.temporaryPens)this.paintTemporaryPen(entry);
    const drawnIn=this.gesture&&this.preview&&this.layerIn(this.gesture.scrollHost);
    if(drawnIn&&this.preview.parentNode!==drawnIn)drawnIn.append(this.preview);
    for(const [box,target] of this.boxLayers||[])if(!target.firstElementChild&&box!==this.gesture?.scrollHost){
      target.remove();if(box!==scrollHost)box.removeAttribute('data-librememo-scroll-host');this.boxLayers.delete(box);
    }
    if(scrollHost){
      if(layer.style.left!=='0px')layer.style.left='0px';
      if(layer.style.top!=='0px')layer.style.top='0px';
    } else {
      const offset=layer.getBoundingClientRect();
      const left=(Number.parseFloat(layer.style.left)||0)-offset.left-this.rootScrollLeft();
      const top=(Number.parseFloat(layer.style.top)||0)-offset.top-this.rootScrollTop();
      if(Math.abs(left-(Number.parseFloat(layer.style.left)||0))>.5)layer.style.left=left+'px';
      if(Math.abs(top-(Number.parseFloat(layer.style.top)||0))>.5)layer.style.top=top+'px';
    }
    if(upgraded)this.callbacks?.onChange?.();
  }
  html() {
    const copy=()=>serializeHTML(this.runtime?this.runtime.exportDocument():this.doc,this.metadata),{doc}=this;
    if(this.pdf||!this.nativeScroll||![this.layer,...this.boxLayers?.values()||[]].some(layer=>layer?.firstElementChild))return copy();
    // A copy stands as the document itself does: with its own letters and widths, without the parts of the reader, and with every
    // table at its beginning. So the strokes are laid for that first, and then for the reader again. Nothing of it is ever shown,
    // so nothing in the document may start to move on the way there and back.
    const styles=[...doc.querySelectorAll('#librememo-editor-style,style[data-librememo-preview],'+READER_STYLES)].filter(style=>!style.disabled);
    const bare=doc.createElement('style'),still='*,::before,::after{transition:none!important;scroll-behavior:auto!important}';bare.setAttribute('data-librememo-ui','');
    const moved=[...doc.querySelectorAll('*')].filter(el=>el.scrollLeft||el.scrollTop).map(el=>[el,el.scrollLeft,el.scrollTop]);
    try{
      bare.textContent=still+'[data-librememo-ui]:not(svg),'+READER_PARTS+'{display:none!important}';doc.head.append(bare);
      for(const style of styles)style.disabled=true;for(const [el] of moved)el.scrollLeft=el.scrollTop=0;
      this.layingCopy=true;this.renderDrawingLayer();bare.remove();return copy();
    }finally{
      this.layingCopy=false;bare.textContent=still;doc.head.append(bare);for(const style of styles)style.disabled=false;
      for(const [el,left,top] of moved){el.scrollLeft=left;el.scrollTop=top;}
      this.renderDrawingLayer();bare.remove();
    }
  }
  cleanHTML() { return serializeCleanHTML(this.runtime?this.runtime.exportDocument():this.doc); }
  // The place to come back to: in the main box, that of the page around it, and the target of the link before.
  keepPlace(more={}) {
    const host=this.nativeScroll?this.findAnnotationScrollHost():null,page=host&&host!==this.doc.body?this.pageScroller():null;
    this.linkHistory||=[];this.linkHistory.push({top:this.scrollTop,left:this.scrollLeft,...more,...(page?.range>1?{page:page.element.scrollTop}:{}),...(this.targetHash?{hash:this.targetHash}:{})});if(this.linkHistory.length>128)this.linkHistory.shift();
  }
  // Styles for the target of a link (:target) go by the address of the frame: a note that is marked, a box that only shows then.
  // Set in these two steps it announces no change, which scripts of the document would take for another press. An address without
  // any # would load the page again.
  setTarget(hash) {
    const win=this.doc?.defaultView;if(!this.nativeScroll||this.pdf||!win?.location)return;
    this.targetHash=hash;
    try{const address=win.location.href.split('#')[0]+(hash||'#');win.history.replaceState(null,'',address);win.location.replace(address);}catch{/* Only how the target looks depends on it. */}
  }
  async back() { const p = this.linkHistory.pop(); if (!p) return false; if((p.hash||'')!==(this.targetHash||''))this.setTarget(p.hash||''); if(p.page!==undefined)this.pageScroller().element.scrollTop=p.page; this.scrollTop=p.top; this.scrollLeft=p.left;this.readingHeadingCursor=p.heading?{node:p.heading,top:this.scrollTop}:null; this.rememberPosition();this.updateReadingControls();this.callbacks.onView?.(); return true; }
  jump(target,{align='center'}={}) {
    if(this.pdf){void this.pdf.navigateNode(target).catch(error=>this.callbacks.onError?.(error));return;}
    const boxTarget=target?.matches?.('.office-page > h2, .office-slide > h2')?target.parentElement:target;
    this.showTarget(boxTarget,{align});
    if(this.plainReadingButtons){
      if(!this.readingHeadingNodes&&this.doc)this.readingHeadingState();
      const cursorNode=this.readingHeadingIndices?.has(target)?target:(this.readingHeadingIndices?.has(boxTarget)?boxTarget:(/^h[1-6]$/i.test(target?.localName)?target:null));
      this.readingHeadingCursor=cursorNode?{node:cursorNode,top:this.scrollTop}:null;
    }
  }
  jumpToHash(hash) {
    if(this.pdf&&/^#pdf-page-\d+$/.test(hash)){void this.pdf.go(Number(hash.slice(10)),0,{history:true}).catch(error=>this.callbacks.onError?.(error));return true;}
    if(!hash)return false;
    // As in a browser, "#" and "#top" lead to the top of the document where no element has that name.
    const target=this.hashTarget(hash);if(!target&&!/^#(?:top)?$/i.test(hash)){this.setTarget(hash);return false;}
    this.keepPlace();this.setTarget(hash);
    if(target)this.jump(target,{align:'start'});
    else{const box=this.findAnnotationScrollHost();this.scrollTop=0;this.scrollLeft=0;if(box&&box!==this.doc.body)this.pageScroller().element.scrollTop=0;}
    this.updateReadingControls?.();this.callbacks?.onView?.();return true;
  }
  /** The place that a hash names. */
  hashTarget(hash) {
    let id;try{id=decodeURIComponent(hash.slice(1));}catch{id=hash.slice(1);}
    return id?this.doc.getElementById(id)||[...this.doc.querySelectorAll('a[name]')].find(a=>a.name===id)||null:null;
  }
  /** Is "#" meant as the way up here? In the line that opens a <details>, in the contents and in the top bar it is only a handle. */
  leadsUp(node) {return !node.closest?.('summary')&&!this.isInsideTocOrTopbar(node);}
  /** The link that a press belongs to. Its way also leads through open shadow trees. */
  linkAt(event) {return pressedLink(event.composedPath(),this.runtime?.runsCode);}
  async navigateSourceHash(hash) {
    if(this.preparing||this.disposed||typeof hash!=='string'||!hash.startsWith('#')||hash.length>=2000)return false;
    let id;try{id=decodeURIComponent(hash.slice(1));}catch{id=hash.slice(1);}
    if(this.annotationBookPaths().has(id))return this.jumpOutlineSection(id);
    const target=this.hashTarget(hash);
    if(target)return this.navigateSourceTarget(target,hash);
    // Without a target, "#" and "#top" lead up, unless "#" is only a handle here. Any other address just ends the target before.
    return (hash!=='#'||!this.pressedAt||this.leadsUp(this.pressedAt))&&this.jumpToHash(hash);
  }
  navigateSourceTarget(target,hash=null) {
    if(this.pdf){return this.pdf.navigateNode(target).catch(error=>{this.callbacks?.onError?.(error);return false;});}
    if(this.preparing||this.disposed||target?.ownerDocument!==this.doc||!target.isConnected||!this.doc.body.contains(target)||this.isInsideTocOrTopbar(target)||target.closest('script,style,template,[data-librememo-ui]'))return false;
    this.cancelAnnotationJump?.();this.annotationJumpGeneration=(this.annotationJumpGeneration||0)+1;
    this.keepPlace();if(hash)this.setTarget(hash);
    this.jump(target,{align:'start'});this.updateReadingControls?.();this.callbacks?.onView?.();return true;
  }
  async jumpOutlineSection(section) {
    if(!this.annotationBookPaths().has(section))return false;
    this.cancelAnnotationJump?.();
    const generation=this.annotationJumpGeneration=(this.annotationJumpGeneration||0)+1;
    try{
      if(this.preparing&&this.ready)await this.ready;
      if(this.disposed||generation!==this.annotationJumpGeneration)return false;
      if(currentSection(this.doc)!==section){
        const result=await this.waitForLocationTarget(null,{section,navigate:true,generation,bookmark:true,noticeMessage:t('목차의 본문을 준비하는 중…')});
        if(this.disposed||generation!==this.annotationJumpGeneration||result.cancelled)return false;
        if(result.error)throw result.error;
        if(!result.ready)throw new Error(t('목차의 본문을 불러오지 못했습니다. 다시 눌러 주세요. 문서와 주석은 보관됩니다.'));
      }
      // Source scripts run in a separate document: their scrollTo(0, 0) does
      // not move this visible reader, including a re-click of the current chapter.
      this.scrollTop=0;this.scrollLeft=0;this.callbacks.onView?.();return true;
    }catch(error){if(!this.disposed&&generation===this.annotationJumpGeneration)this.callbacks.onError?.(error);return false;}
  }
  async jumpAnnotation(id) {
    const timed=this.metadata.annotations.find(a=>a.id===id&&isVideoNote(a));
    if(timed){this.selectedId=id;return this.callbacks.onVideoNote?.(timed)??false;}
    if(this.pdf){const a=this.metadata.annotations.find(item=>item.id===id);if(!a)return false;try{return await this.pdf.jumpAnnotation(a);}catch(error){this.callbacks.onError?.(error);return false;}}
    this.cancelAnnotationJump?.();
    const generation=this.annotationJumpGeneration=(this.annotationJumpGeneration||0)+1;
    const annotation=this.metadata.annotations.find(a=>a.id===id);if(!annotation)return false;
    try{
      if(this.preparing&&this.ready)await this.ready;
      if(this.disposed||generation!==this.annotationJumpGeneration)return false;
      const location=this.annotationLocation(annotation),section=location?.section||location?.startSection||annotation.textAnchor?.section||annotation.anchorTarget?.section;
      const navigate=!!section&&currentSection(this.doc)!==section;
      if(navigate){
        if(!this.annotationBookPaths().has(section))throw new Error(t('이 주석의 장을 현재 책 목차에서 찾지 못했습니다. 주석은 보관됩니다.'));
      }
      const result=await this.waitForLocationTarget(annotation,{section,location,navigate,generation});
      if(this.disposed||generation!==this.annotationJumpGeneration||result.cancelled)return false;
      if(result.error)throw result.error;
      if(!result.ready)throw new Error(result.sectionReady?t('이 주석의 원문 위치를 찾지 못했습니다. 주석은 보관됩니다.'):t('주석이 있는 장을 불러오지 못했습니다. 원본 책 목차에서 다시 열어 주세요. 주석은 보관됩니다.'));
      const element=result.element;
      if(location?.approximate){
        const content=this.doc.getElementById('reader-content');
        const target=element||content?.querySelector('h1,h2,h3')||content;
        if(target)this.jump(target);
        this.selectedId=id;this.callbacks.onView?.();
        this.callbacks.onNotice?.(t('{label}으로 이동했습니다. 정확한 주석 위치는 남아 있는 정보만으로 확정하기 어렵습니다.',{label:location.label}));return true;
      }
      this.jump(element);this.selectedId=id;this.callbacks.onView?.();if(result.noticeShown)this.callbacks.onNotice?.(t('주석 위치로 이동했습니다.'));return true;
    }catch(error){if(!this.disposed&&generation===this.annotationJumpGeneration)this.callbacks.onError?.(error);return false;}
  }
  async jumpBookmark(id) {
    if(this.pdf){const mark=this.metadata.bookmarks.find(item=>item.id===id),position=mark?.pdfPosition;if(!position)return false;try{return await this.pdf.go(position.page,position.y);}catch(error){this.callbacks.onError?.(error);return false;}}
    this.cancelAnnotationJump?.();
    const generation=this.annotationJumpGeneration=(this.annotationJumpGeneration||0)+1;
    const mark=this.metadata.bookmarks.find(item=>item.id===id);if(!mark)return false;
    try{
      if(this.preparing&&this.ready)await this.ready;
      if(this.disposed||generation!==this.annotationJumpGeneration)return false;
      const saved=typeof mark.section==='string'?mark.section:'',section=(saved&&this.annotationLocation({textAnchor:{section:saved}})?.section)||saved,navigate=!!section&&currentSection(this.doc)!==section;
      if(navigate){
        if(!this.annotationBookPaths().has(section))throw new Error(t('이 북마크의 장을 현재 책 목차에서 찾지 못했습니다. 북마크는 보관됩니다.'));
        const result=await this.waitForLocationTarget(mark,{section,navigate,generation,bookmark:true});
        if(this.disposed||generation!==this.annotationJumpGeneration||result.cancelled)return false;
        if(result.error)throw result.error;
        if(!result.ready)throw new Error(t('북마크가 있는 장을 불러오지 못했습니다. 원본 책 목차에서 다시 열어 주세요. 북마크는 보관됩니다.'));
        if(result.noticeShown)this.callbacks.onNotice?.(t('북마크 위치로 이동했습니다.'));
      }
      const position=this.bookmarkPosition(mark);
      this.scrollTop=position.top*this.zoom;this.scrollLeft=position.left*this.zoom;this.callbacks.onView?.();
      if(mark.editionPosition==='section')this.callbacks.onNotice?.(t('새 판의 해당 장 시작으로 이동했습니다. 이전 북마크의 정확한 본문 위치는 확인하지 못했습니다.'));
      else if(mark.editionPosition==='text'||bookmarkTextAnchor(mark))this.callbacks.onNotice?.(position.located?t('북마크의 본문 위치로 이동했습니다.'):t('북마크의 본문 위치를 확인하지 못해 저장된 화면 위치로 이동했습니다.'));
      if(!section&&this.annotationBookPaths().size)this.callbacks.onNotice?.(t('이전 북마크에 장 정보가 없어 현재 장의 저장된 화면 위치로 이동했습니다.'));
      return true;
    }catch(error){if(!this.disposed&&generation===this.annotationJumpGeneration)this.callbacks.onError?.(error);return false;}
  }
  waitForLocationTarget(annotation,{section,location,navigate,generation,bookmark=false,noticeMessage}) {
    return new Promise(resolve=>{
      let settled=false,busy=false,scheduled=null,timer=null,notice=null,noticeShown=false,refresh=navigate;
      const cancelled=()=>this.disposed||generation!==this.annotationJumpGeneration;
      const book=!!section||this.bookIntegrity?.complete;
      const sectionReady=()=> (!section||currentSection(this.doc)===section)&&(!book||!this.doc.getElementById('reader-status')?.textContent.trim()&&this.doc.documentElement.dataset.readerReady!=='false');
      const finish=result=>{if(settled)return;settled=true;observer?.disconnect();clearTimeout(timer);clearTimeout(notice);clearTimeout(scheduled);if(this.cancelAnnotationJump===cancel)this.cancelAnnotationJump=null;resolve({...result,noticeShown});};
      const cancel=()=>finish({cancelled:true});
      const schedule=()=>{if(!settled&&!busy&&scheduled===null)scheduled=setTimeout(()=>{scheduled=null;void attempt();},40);};
      const MO=this.doc.defaultView?.MutationObserver,observer=MO?new MO(schedule):null;
      const observe=()=>{if(!settled)observer?.observe(this.doc.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['data-section','data-reader-ready']});};
      const attempt=async()=>{
        if(settled||busy)return;if(cancelled()){cancel();return;}if(!sectionReady())return;
        busy=true;observer?.disconnect();
        try{
          if(refresh||this.dynamicTask||this.dynamicRunning||this.dynamicDirty||this.dynamicRoots?.size){
            this.dynamicRoots?.add(this.doc.getElementById('reader-content')||this.doc.body);
            await this.refreshDynamicDocument();refresh=false;
          }
          if(settled||cancelled()){cancel();return;}if(!sectionReady())return;
          if(bookmark){finish({ready:true});return;}
          // Exact IDs can contain quotes in legacy imports; compare attributes,
          // not an interpolated selector. Never guess another matching sentence.
          const find=()=>[...this.doc.querySelectorAll('[data-librememo-id]')].find(node=>node.getAttribute('data-librememo-id')===annotation.id);
          let element=find();
          if(!element){this.render();this.measure();element=find();}
          if(element||location?.approximate&&this.doc.getElementById('reader-content')){finish({ready:true,element});return;}
          if(!this.metadata.execution?.allowScripts&&!this.bookIntegrity?.complete)finish({ready:false,sectionReady:true});
        }catch(error){finish({error});}
        finally{busy=false;observe();}
      };
      this.cancelAnnotationJump=cancel;observe();
      timer=setTimeout(()=>finish({ready:false,sectionReady:sectionReady()}),15000);
      notice=setTimeout(()=>{if(!settled){noticeShown=true;this.callbacks.onNotice?.(noticeMessage||(bookmark?t('북마크가 있는 본문을 준비하는 중…'):t('주석이 있는 본문과 위치를 준비하는 중…')));}},250);
      try{if(navigate)this.doc.defaultView.location.hash=encodeURIComponent(section);void attempt();}catch(error){finish({error});}
    });
  }
  // Read only the small, complete TOC manifest. Never decode unopened book bodies
  // or expand the source reader's lazy tree just to list annotations.
  annotationBookPaths() {
    const data=this.doc.getElementById('book-manifest'),rawSource=data?.textContent||'',edits=this.metadata?.outlineEdits||[];
    const source=rawSource+'\n'+JSON.stringify(edits);
    if(this.annotationCatalogSource===source)return this.annotationCatalog;
    const paths=new Map(),sections=new Map();let manifest;
    try{manifest=JSON.parse(rawSource);}catch{/* Ordinary HTML has no book manifest. */}
    if(['book-html-v1','memosuite-book-html-v1'].includes(manifest?.format)&&Array.isArray(manifest.volumes)){
      let order=0;const categories=new Map();
      manifest.volumes.forEach((volume,vi)=>{
        if(!volume||typeof volume!=='object')return;
        const origVolTitle=volume.label||volume.title||volume.book||`${vi+1}권`;
        const volEdit=edits.find(e=>!e.bookSection&&((e.bookPath?.length===1&&e.bookPath[0]===origVolTitle)||e.originalTitle===origVolTitle));
        const root={id:JSON.stringify(['volume',vi]),title:volEdit?.title||origVolTitle,order:vi,kind:'volume'};
        for(const section of Array.isArray(volume.sections)?volume.sections:[]){
          if(typeof section?.key!=='string'||paths.has(section.key))continue;
          const path=[root],names=[];
          for(const title of String(section.category||'').split(' › ').map(s=>s.trim()).filter(Boolean).slice(0,32)){
            names.push(title);const id=JSON.stringify(['category',vi,...names]);
            if(!categories.has(id)){
              const catEdit=edits.find(e=>!e.bookSection&&((e.bookPath?.length===names.length+1&&e.bookPath.at(-1)===title&&e.bookPath[0]===origVolTitle)||e.originalTitle===title));
              categories.set(id,{id,title:catEdit?.title||title,order:order++,kind:'category'});
            }
            path.push(categories.get(id));
          }
          const origSecTitle=section.title||section.key;
          const secEdit=edits.find(e=>e.bookSection===section.key||e.href==='#'+encodeURIComponent(section.key)||(!e.bookSection&&e.originalTitle===origSecTitle));
          path.push({id:JSON.stringify(['section',section.key]),title:secEdit?.title||origSecTitle,order:order++,kind:'section'});
          paths.set(section.key,path);
          sections.set(section.key,section);
        }
      });
    }
    this.annotationCatalogSource=source;this.annotationCatalog=paths;this.annotationSections=sections;this.annotationLocations=new WeakMap();
    this.annotationOpening=null;
    // The reported legacy annotations precede 1.1 in the introductory volume.
    // Use the actual first-part branch and the TOC interval before 1.1, not a
    // global rename of every unresolved annotation in every book.
    const entries=[...paths.entries()],intro=entries.find(([,path])=>/입문|\bintro(?:duction|ductory)?\b/i.test(path[0].title));
    if(intro){
      const volume=entries.filter(([,path])=>path[0].id===intro[1][0].id);
      const firstChapter=volume.findIndex(([,path])=>/^\s*[\[(（]?\s*(?:제\s*)?1\s*[.．]\s*1(?=\D|$)/.test(path.at(-1).title));
      if(firstChapter>0){
        const chapterPath=volume[firstChapter][1],isFirstPart=part=>/(?:^|\s|[\[(（])(?:제\s*)?0*1\s*부(?:\D|$)|\bpart\s*0*1\b/i.test(part.title);
        let parent=chapterPath.slice(0,-1),part=parent.findIndex(isFirstPart);
        if(part>=0)parent=parent.slice(0,part+1);
        else{
          const openingPath=volume[0][1].slice(0,-1);part=openingPath.findIndex(isFirstPart);
          parent=part>=0?openingPath.slice(0,part+1):[chapterPath[0],{id:JSON.stringify(['part',chapterPath[0].id,1]),title:t('1부'),order:-1,kind:'category'}];
        }
        const allowedSections=volume.slice(0,firstChapter).map(([key])=>key);
        this.annotationOpening={path:[...parent,{id:JSON.stringify(['opening',parent.at(-1).id]),title:t('1부 앞부분'),order:-1,kind:'opening'}],allowedSections,startSection:allowedSections[0],label:t('1부 앞부분'),approximate:true};
      }
    }
    return paths;
  }
  annotationLocation(annotation) {
    const paths=this.annotationBookPaths();
    if(!paths.size)return null;
    this.annotationLocations ||= new WeakMap();
    const cached=this.annotationLocations.get(annotation);if(cached)return cached;
    const saved=annotation.textAnchor?.section||annotation.anchorTarget?.section;
    const exact=section=>({path:paths.get(section),section});
    let location=paths.has(saved)?exact(saved):null;
    if(!location&&typeof saved==='string'){
      // Older exports can keep a document ID or a section/heading fragment.
      const keys=[...paths.keys()],prefix=keys.filter(key=>saved.startsWith(key+'/')||saved.startsWith(key+'#')).sort((a,b)=>b.length-a.length);
      const ids=keys.filter(key=>this.annotationSections?.get(key)?.id===saved);
      if(prefix.length)location=exact(prefix[0]);else if(ids.length===1)location=exact(ids[0]);
    }
    if(!location){
      let candidates=[...paths.entries()];const volume=typeof saved==='string'?/^v(\d+):/.exec(saved):null;
      if(volume)candidates=candidates.filter(([,path])=>path[0].order===Number(volume[1]));
      const target=annotation.anchorTarget;
      if(target&&/^h[1-6]$/.test(target.tag)&&target.quote){
        const normalize=value=>String(value).replace(/\s+/g,' ').trim();
        const quote=normalize(target.quote),matching=candidates.filter(([,path])=>path.some(part=>normalize(part.title)===quote));
        if(matching.length===1&&normalize(matching[0][1].at(-1).title)===quote)location=exact(matching[0][0]);
        else if(matching.length)candidates=matching;
        else if(!volume)candidates=[];
      }else if(!volume)candidates=[];
      if(!location&&candidates.length){
        let common=candidates[0][1].filter(part=>part.kind!=='section');
        for(const [,path] of candidates)common=common.filter((part,index)=>path[index]?.id===part.id);
        if(common.length){
          const parent=common.at(-1),label=t('{title} 내 세부 위치 미확인',{title:parent.title});
          location={path:[...common,{id:JSON.stringify(['partial',parent.id]),title:t('세부 위치 미확인'),order:Number.MAX_SAFE_INTEGER,kind:'other'}],startSection:candidates[0][0],label,approximate:true};
        }
      }
    }
    // Keep the user-confirmed opening assignment stable after chapter changes.
    // A saved chapter, matching title, or conflicting numbered heading wins.
    const target=annotation.anchorTarget,numberedHeading=target&&/^h[1-6]$/.test(target.tag)&&/^\s*[\[(（]?\s*(?:제\s*)?\d+\s*(?:부|[.．]\s*\d+)/.test(target.quote);
    if(!location&&!saved&&!numberedHeading&&this.annotationOpening&&this.annotationOpening.allowedSections.includes(this.initialBookSection))location=this.annotationOpening;
    if(location)this.annotationLocations.set(annotation,location);
    return location;
  }
  annotationInSection(annotation,section=currentSection(this.doc)) {
    if(this.pdf)return true;
    const location=this.annotationLocation(annotation);
    if(location?.allowedSections)return location.allowedSections.includes(section);
    const saved=location?.section||annotation.textAnchor?.section||annotation.anchorTarget?.section;
    return !saved||saved===section;
  }
  annotationTree(contexts=this.annotationContexts()) {
    if(this.pdf)return this.pdf.tree('annotations');
    const paths=this.annotationBookPaths();
    const preamble=this.outline().some(item=>!this.isInsideTocOrTopbar(item.node))?t('목차 밖 주석'):t('문서 전체');
    return this.locationTree(this.metadata.annotations,'annotations',annotation=>{
      if(isVideoNote(annotation))return [{id:'video-notes',title:t('시점 메모'),order:-2,kind:'other'}];
      const section=annotation.textAnchor?.section||annotation.anchorTarget?.section;
      let path=this.annotationLocation(annotation)?.path;
      if(!path?.length){
        path=paths.size||section?[{id:'unlocated',title:t('목차 위치 미확인'),order:Number.MAX_SAFE_INTEGER,kind:'other'}]
          :contexts.get(annotation.id)?.path;
        if(!path?.length)path=[{id:'preamble',title:preamble,order:-1,kind:'other'}];
      }
      return path;
    });
  }
  bookmarkTree() {
    if(this.pdf)return this.pdf.tree('bookmarks');
    const paths=this.annotationBookPaths(),contexts=paths.size?new Map():this.bookmarkContexts();
    const preamble=this.outline().some(item=>!this.isInsideTocOrTopbar(item.node))?t('목차 밖 북마크'):t('문서 전체');
    return this.locationTree([...this.metadata.bookmarks].sort((a,b)=>a.top-b.top||a.left-b.left),'bookmarks',mark=>{
      // Old bookmarks saved only coordinates. Never assign them to whichever
      // chapter happens to be open, or to the annotation-only legacy opening.
      const section=typeof mark.section==='string'?mark.section:'';
      const path=section?this.annotationLocation({textAnchor:{section}})?.path:contexts.get(mark.id);
      const unresolved=!!(paths.size||section);
      return path?.length?path:[{id:unresolved?'unlocated':'preamble',title:unresolved?t('목차 위치 미확인'):preamble,order:unresolved?Number.MAX_SAFE_INTEGER:-1,kind:'other'}];
    });
  }
  locationTree(items,field,pathFor) {
    const roots=[],nodes=new Map();
    for(const item of items){
      let children=roots,node;
      const path=pathFor(item);
      for(const part of path){
        node=nodes.get(part.id);
        if(!node){node={...part,children:[],[field]:[],count:0};nodes.set(part.id,node);children.push(node);}
        node.count++;children=node.children;
      }
      node[field].push(item);
    }
    const sort=list=>{list.sort((a,b)=>(a.kind==='section')-(b.kind==='section')||a.order-b.order);for(const node of list)sort(node.children);};
    sort(roots);return roots;
  }
  headingContexts() {
    const outline=this.outline().filter(item=>!this.isInsideTocOrTopbar(item.node));
    const paths=[],stack=[];
    outline.forEach((item,index)=>{
      while(stack.length&&stack.at(-1).level>=item.level)stack.pop();
      stack.push({id:JSON.stringify(['heading',currentSection(this.doc),index,item.node.id||'']),title:item.title,level:item.level,order:index,kind:'heading'});
      paths.push([...stack]);
    });
    return {outline,paths};
  }
  bookmarkContexts(marks=this.metadata.bookmarks) {
    const {outline,paths}=this.headingContexts(),result=new Map();if(!outline.length)return result;
    const origin=this.layerOrigin(),section=currentSection(this.doc);
    const positions=outline.map(({node},index)=>({top:node.getBoundingClientRect?.().top-origin.top,index})).filter(item=>Number.isFinite(item.top)).sort((a,b)=>a.top-b.top||a.index-b.index);
    const savedPaths=new Map(paths.map(path=>[path.at(-1).id,path]));
    for(const mark of marks){
      if(mark.section&&mark.section!==section)continue;
      const top=this.bookmarkPosition(mark).top;
      let path=savedPaths.get(mark.heading),lo=0,hi=positions.length-1,found=-1;
      if(!path){
        while(lo<=hi){const mid=(lo+hi)>>1;if(positions[mid].top<=top+1){found=mid;lo=mid+1;}else hi=mid-1;}
        path=found>=0?paths[positions[found].index]:[];
      }
      result.set(mark.id,path);
    }
    return result;
  }
  // The annotation list shows more than the tool name: the text an annotation marks or was drawn on,
  // and the heading it sits under. Headings are in document order, so the last one at or before the
  // annotation is found by binary search. A drawing on empty space falls back to its drawn position.
  annotationContexts() {
    if(this.pdf)return this.pdf.contexts();
    const {outline,paths}=this.headingContexts(),headings=outline.map(item=>item.node),result=new Map();
    const headingBefore = node => {
      let lo = 0, hi = headings.length - 1, found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1, h = headings[mid];
        if (h === node || h.contains(node) || (h.compareDocumentPosition(node) & 4)) { found = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return found;
    };
    let tops = null;
    const headingAbove = element => {
      const top = element.getBoundingClientRect?.().top;
      if (!Number.isFinite(top)) return -1;
      tops ||= headings.map(h=>{const r=h.getBoundingClientRect();return r.width||r.height?r.top:NaN;});
      let found = -1; tops.forEach((value,index)=>{if(value <= top + 1)found = index;}); return found;
    };
    const markedNodes=new Map(),drawnNodes=new Map(),context=this.drawingTargetContext();
    for(const node of this.doc.querySelectorAll('[data-librememo-id]')){
      const id=node.getAttribute('data-librememo-id');if(!drawnNodes.has(id))drawnNodes.set(id,node);
      if(node.hasAttribute('data-librememo-mark')&&!markedNodes.has(id))markedNodes.set(id,node);
    }
    for (const annotation of this.metadata.annotations) {
      if(isVideoNote(annotation)){result.set(annotation.id,{quote:'',heading:clock(annotation.videoAnchor.seconds),path:[]});continue;}
      const marked = TEXT_TOOLS.includes(annotation.type);
      const node = marked ? markedNodes.get(annotation.id) : this.resolveDrawingTarget(annotation,context);
      let index = node?.isConnected && node !== this.doc.body ? headingBefore(node) : -1;
      if (index < 0 && !marked) { const drawn = drawnNodes.get(annotation.id); if (drawn) index = headingAbove(drawn); }
      const cue = this.metadata.youtube && node?.closest?.('.subtitle-cue');
      const cueStart = cue && cueTimes(cue.querySelector('.subtitle-time')?.textContent)?.start;
      result.set(annotation.id, {quote:annotation.textAnchor?.quote || annotation.anchorTarget?.quote || (node?.isConnected ? this.drawingTargetQuote(node) : ''),
        ...(Number.isFinite(cueStart) ? {videoSeconds: Math.floor(cueStart)} : {}),
        heading:index >= 0 ? (outline[index]?.title || headings[index].textContent.replace(/\s+/g, ' ').trim()) : '',path:index>=0?paths[index]:[]});
    }
    return result;
  }
  searchCache(){return this.searchIndexCache ||= new SearchIndexCache(this.doc);}
  revealNestedScroll(target,{align='center'}={}){
    // Sheets and HTML tables scroll inside the document. Moving only the page
    // leaves a hit in an off-screen column, even though its result was selected.
    for(let node=target.startContainer?.nodeType===1?target.startContainer:parentOf(target.startContainer||target);node&&node!==this.doc.body&&node!==this.doc.documentElement;node=parentOf(node)){
      if(this.nativeScroll&&node===this.scrollHostEl)continue;
      const style=this.doc.defaultView?.getComputedStyle?.(node);if(!style)continue;
      const x=/auto|scroll/.test(style.overflowX)&&node.scrollWidth>node.clientWidth,y=/auto|scroll/.test(style.overflowY)&&node.scrollHeight>node.clientHeight;
      if(!x&&!y)continue;
      const hit=target.getBoundingClientRect(),box=node.getBoundingClientRect(),gap=align==='start'?this.startGap(target,node)||12/this.zoom:0;
      if(x&&(hit.left<box.left||hit.right>box.right))node.scrollLeft=clamp(node.scrollLeft+hit.left+hit.width/2-box.left-node.clientWidth/2,0,node.scrollWidth-node.clientWidth);
      if(y&&(align==='start'||hit.top<box.top||hit.bottom>box.bottom))node.scrollTop=clamp(node.scrollTop+hit.top-box.top-(node.clientTop||0)+(align==='start'?-gap:hit.height/2-node.clientHeight/2),0,node.scrollHeight-node.clientHeight);
    }
  }
  // How far below the upper edge of a box, or of the window, the document wants a target to stop, mostly to keep it clear of a bar
  // that stays there.
  startGap(target,box){
    const win=this.doc?.defaultView,style=node=>node?.nodeType===1&&win?.getComputedStyle?.(node)||{},padding=style(box||this.doc?.documentElement).scrollPaddingTop||'';
    return (Number.parseFloat(style(target).scrollMarginTop)||0)+(Number.parseFloat(padding)||0)*(/%$/.test(padding)?(box?box.clientHeight:win.innerHeight)/100:1);
  }
  // Brings an element or a range of text into view: in the boxes around it, in the main box, and in the page.
  showTarget(target,{align='center'}={}){
    this.revealNestedScroll(target,{align});
    const start=align==='start',host=this.nativeScroll?this.findAnnotationScrollHost():null,pane=host&&host!==this.doc.body?host:null;
    // What keeps its place in the window, as a box that opens over the page does, is in view wherever the page is.
    for(let node=target.startContainer?parentOf(target.startContainer):target;node&&node!==pane&&node!==this.doc?.body&&node!==this.doc?.documentElement;node=parentOf(node))if(this.doc?.defaultView?.getComputedStyle?.(node)?.position==='fixed')return;
    if(!pane||pane.contains(target.startContainer||target)){
      if(start){
        // TOC targets can be whole chapters. Align their beginning, rather than
        // centring the height/width of a large section somewhere inside the pane.
        this.scrollLeft=0;
        const r=target.getBoundingClientRect();
        if(this.nativeScroll)this.scrollTop=Math.max(0,(r.top-this.layerOrigin().top)*this.zoom-(this.startGap(target,host)*this.zoom||12));
        else{
          const frame=this.frame?.getBoundingClientRect?.(),view=this.viewport.getBoundingClientRect?.();
          this.scrollTop=Math.max(0,frame&&view?this.scrollTop+frame.top+r.top*this.zoom-view.top-12:(r.top+this.rootScrollTop())*this.zoom-12);
        }
      }else{
        const r=target.getBoundingClientRect(),origin=this.layerOrigin(),height=pane?pane.clientHeight*this.zoom:this.viewport.clientHeight,width=pane?pane.clientWidth*this.zoom:this.viewport.clientWidth;
        this.scrollTop=Math.max(0,(r.top-origin.top+r.height/2)*this.zoom-height/2);this.scrollLeft=Math.max(0,(r.left-origin.left+r.width/2)*this.zoom-width/2);
      }
    }
    if(!pane)return;
    // The page around the main box follows only if the target, or its first lines, would stay out of the window.
    const {element,bodyMoves,range,height}=this.pageScroller(),r=target.getBoundingClientRect(),bottom=start?Math.min(r.bottom,r.top+40):r.bottom;
    if(range>1&&(r.top<0||bottom>height))element.scrollTop+=start?r.top-(this.startGap(target,bodyMoves?element:null)||12/this.zoom):r.top+r.height/2-height/2;
  }
  async searchWhole(query,isCurrent=()=>true,onProgress=()=>{}){
    if(this.pdf)return this.pdf.searchWhole(query,isCurrent,onProgress);
    if(!query.trim())return [];
    await this.searchCache().prepare();if(this.disposed||!isCurrent())return null;
    return this.searchCache().query(query).results;
  }
  jumpWholeSearch(result){
    if(this.pdf)return this.pdf.jumpWhole(result).catch(error=>this.callbacks.onError?.(error));
    for(const mark of this.wholeSearchMarks||[])if(mark.isConnected)mark.replaceWith(...mark.childNodes);
    const index=this.searchCache().get(),range=rangeFromOffsets(this.doc,result.start,result.end,index);if(!range)return false;
    this.showTarget(range);
    this.wholeSearchMarks=this.searchCache().mutate(index,()=>wrapOffsets(this.doc,result.start,result.end,{'data-librememo-search':'','data-librememo-book-search-hit':''},'background:#f0a85b80;outline:2px solid #df9057;border-radius:2px;color:inherit',index));return true;
  }
  clearSearchHighlight() {
    this.searchMarks ||= [...this.doc.querySelectorAll('[data-librememo-search]')].filter(mark=>!mark.hasAttribute('data-librememo-book-search-hit'));
    for(const mark of this.searchMarks)if(mark.isConnected)mark.replaceWith(...mark.childNodes);
    this.searchMarks=[];
  }
  async searchAsync(query,move=true,isCurrent=()=>true) {
    if(this.pdf)return this.pdf.search(query,move,isCurrent);
    const generation=this.searchGeneration=(this.searchGeneration||0)+1;
    if(query.trim())await this.searchCache().prepare();
    if(this.disposed||generation!==this.searchGeneration||!isCurrent())return null;
    return this.search(query,move);
  }
  search(query, move = true) {
    if(this.pdf){if(!query.trim()){this.pdf.searchAbort?.abort();this.pdf.searchGeneration++;this.pdf.clearSearch();this.searchQuery='';this.searchResults=[];this.searchPosition=-1;this.callbacks?.onSearchChange?.(this);return [];}void this.pdf.search(query,move,()=>true).catch(error=>this.callbacks.onError?.(error));return this.searchResults;}
    this.searchGeneration=(this.searchGeneration||0)+1;
    this.searchQuery = query;
    const cache=this.searchCache();cache.mutate(null,()=>this.clearSearchHighlight(),false);
    this.searchResults = []; this.searchPosition = -1;
    if (!query.trim()) { this.callbacks?.onSearchChange?.(this); return []; }
    const {index,results}=cache.query(query);this.searchTextIndex=index;this.searchResults=results;
    // Only the active hit is marked, keeping long documents responsive.
    if (move && this.searchResults.length) this.nextSearch(1); else this.callbacks?.onSearchChange?.(this); return this.searchResults;
  }
  nextSearch(direction) {
    if(this.pdf){void this.pdf.nextSearch(direction).catch(error=>this.callbacks.onError?.(error));return true;}
    if(!this.searchQuery?.trim())return false;
    const cache=this.searchCache(),index=cache.get();
    if(this.searchTextIndex!==index&&this.searchQuery){const previous=this.searchPosition;this.search(this.searchQuery,false);this.searchPosition=clamp(previous,-1,this.searchResults.length-1);}
    if (!this.searchResults.length) return false;
    const position=clamp(this.searchPosition+direction,0,this.searchResults.length-1);
    if(position===this.searchPosition)return false;
    this.searchPosition=position;
    cache.mutate(null,()=>this.clearSearchHighlight(),false);const result=this.searchResults[this.searchPosition];
    const range=rangeFromOffsets(this.doc,result.start,result.end,index); if (!range) { this.callbacks?.onSearchChange?.(this); return false; }
    this.showTarget(range);
    this.searchMarks=cache.mutate(index,()=>wrapOffsets(this.doc,result.start,result.end,{'data-librememo-search':''},'background:#f0a85b80;outline:2px solid #df9057;border-radius:2px;color:inherit',index));
    this.callbacks?.onSearchChange?.(this);return true;
  }
  slideOutlineTitle(node,index,total){
    const prefix=(index+1)+'/'+total,saved=(node.getAttribute('data-slide-title')||'').trim();
    if(saved&&!/^슬라이드\s+\d+$/.test(saved))return saved.startsWith(prefix)?saved:prefix+' '+saved;
    const clean=text=>{const c=String(text||'').replace(/\s+/g,' ').replace(/^[•·▪▫◦‣⁃\-*]\s+/,'').trim();return c.length>80?c.slice(0,80).trimEnd()+'…':c;};
    const isNum=text=>/^(?:slide|슬라이드|p|page|쪽)?\s*\d+(?:\s*[/|-]\s*\d+)?$/i.test(String(text||'').trim());
    const isBadge=text=>{const t=String(text||'').trim();return !t||isNum(t)||/^(?:(?:part|step|chap(?:ter)?|section|sec|장|절|부)\s*)?(?:0?\d{1,3}|[IVXLCDM]{1,5})[.:)]?$/i.test(t)||/^[+-]?\d[\d,.\s%$₩€£¥배건명개년월일시분초pPtT+/*-]*$/.test(t);};
    const svgEl=node.querySelector('svg'),vb=(svgEl?.getAttribute('viewBox')||'').trim().split(/[\s,]+/).map(Number),W=vb[2]||960,H=vb[3]||540,candidates=[];
    const offsetOf=el=>{let gx=0,gy=0;for(let p=el?.parentElement;p&&p!==svgEl;p=p.parentElement)if(p.localName==='g'){const m=/translate\(\s*([+-]?\d*\.?\d+)(?:[\s,]+([+-]?\d*\.?\d+))?\s*\)/.exec(p.getAttribute('transform')||'');if(m){gx+=Number(m[1])||0;gy+=Number(m[2])||0;}}return {gx,gy};};
    const byGroup=new Map();
    for(const span of svgEl?.querySelectorAll('[data-office-text]')||[]){
      const raw=span.textContent||'';if(!raw.trim()||/^[•·▪▫◦‣⁃\-*]$/.test(raw.trim()))continue;
      const fo=span.closest('foreignObject'),group=fo?.parentElement?.closest('g')||svgEl,{gx,gy}=offsetOf(fo||span);
      const x=gx+(Number(fo?.getAttribute('x'))||0),y=gy+(Number(fo?.getAttribute('y'))||0),style=span.getAttribute('style')||'';
      const fontSize=Number(/font-size\s*:\s*([\d.]+)px/i.exec(style)?.[1])||16,bold=/font-weight\s*:\s*(?:700|bold)/i.test(style),baseline=y+fontSize*.8;
      let lines=byGroup.get(group);if(!lines){lines=[];byGroup.set(group,lines);}
      const prev=lines.at(-1);
      if(prev&&Math.abs(baseline-prev.baseline)<=Math.max(fontSize,prev.fontSize)*.35){prev.text+=raw;prev.fontSize=Math.max(prev.fontSize,fontSize);prev.bold=prev.bold||bold;}
      else lines.push({text:raw,fontSize,bold,x,y,baseline});
    }
    for(const lines of byGroup.values()){
      const merged=[];
      for(const line of lines){
        const text=line.text.replace(/\s+/g,' ').trim();if(!text)continue;
        const prev=merged.at(-1);
        if(prev&&Math.abs(prev.fontSize-line.fontSize)<=.5&&prev.bold===line.bold&&line.y-prev.lastY<=prev.fontSize*1.65&&!/^[•·▪▫◦‣⁃\-*\d]/.test(text)){prev.text+=' '+text;prev.lastY=line.y;}
        else merged.push({...line,text,lastY:line.y});
      }
      for(const seg of merged){const text=clean(seg.text);if(text)candidates.push({...seg,text});}
    }
    if(!candidates.length)for(const t of svgEl?.querySelectorAll('text')||[]){const text=clean(t.textContent);if(text){const {gx,gy}=offsetOf(t);candidates.push({text,fontSize:Number(t.getAttribute('font-size'))||14,bold:t.getAttribute('font-weight')==='700',x:gx+(Number(t.getAttribute('x'))||0),y:gy+(Number(t.getAttribute('y'))||0)});}}
    const score=c=>{const font=Math.min(c.fontSize||16,44),topZone=c.y<=H*.28&&c.fontSize>=20?35:c.y<=H*.45&&c.fontSize>=24?15:0,penalty=isNum(c.text)?120:isBadge(c.text)?60:0;return font*2.2+topZone+(c.bold?4:0)-(c.y/H)*20-(c.x/W)*4-penalty;};
    const ranked=[...candidates].sort((a,b)=>score(b)-score(a)),best=ranked.find(c=>!isNum(c.text))||ranked[0];
    const raw=best&&!(isNum(best.text)&&String(best.text).replace(/\D+/g,'')===String(index+1))?clean(best.text).replace(new RegExp('^'+(index+1)+'\\s*/\\s*'+total+'(?:\\s+|[-:.)]\\s*)?'),'').trim():'';
    const title=raw?prefix+' '+raw:prefix;node.setAttribute('data-slide-title',title);svgEl?.setAttribute('aria-label',title);return title;
  }
  pageOutlineTitle(node,index){
    const saved=(node?.getAttribute?.('data-page-title')||'').trim();
    if(saved)return saved;
    const heading=node?.querySelector?.(':scope > h1,:scope > h2,:scope > h3')?.textContent?.replace(/\s+/g,' ').trim();
    const title=heading||`${index+1}쪽`;
    node?.setAttribute?.('data-page-title',title);
    return title;
  }
  outline() {
    if(this.pdf){this.pdf.applyOutlineEdits?.();return this.pdf.entries||[];}
    if(this.cachedOutlineDoc!==this.doc||!this.cachedOutline?.length||!this.cachedOutline.every(e=>e.node?.isConnected)){
      this.cachedOutlineDoc=this.doc;
      const slides=[...this.doc.querySelectorAll('article[data-office-slides] > .office-slide')];
      const pages=!slides.length?[...this.doc.querySelectorAll('article[data-office-pages] > .office-page')]:[];
      if(slides.length)this.cachedOutline=slides.map((node,index)=>{const originalTitle=this.slideOutlineTitle(node,index,slides.length);return {node,level:1,title:originalTitle,originalTitle,index};});
      else if(pages.length)this.cachedOutline=pages.map((node,index)=>{const originalTitle=this.pageOutlineTitle?this.pageOutlineTitle(node,index):(node.getAttribute('data-page-title')||node.querySelector(':scope > h1,:scope > h2,:scope > h3')?.textContent?.trim()||`${index+1}쪽`);return {node,level:1,title:originalTitle,originalTitle,index};});
      else{
        const entries=[...(this.doc.querySelector('template[data-ebook-outline]')?.content.querySelectorAll('a[href]')||[])].map(a=>({node:this.doc.getElementById(a.getAttribute('href').slice(1)),level:clamp(Number(a.dataset.level)||1,1,16),originalTitle:a.textContent.trim()})).filter(e=>e.node&&e.originalTitle).map((e,index)=>({...e,title:e.originalTitle,index}));
        if(entries.length)this.cachedOutline=entries;
        else this.cachedOutline=[...this.doc.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(n=>n.textContent.trim()&&!n.closest('[data-librememo-ui]')).map((node,index)=>{const originalTitle=this.originalTocNodeTitle?this.originalTocNodeTitle(node):node.textContent.trim();return {node,level:Number(node.localName[1]),title:originalTitle,originalTitle,index};});
      }
    }
    this.applyOutlineEdits?.();
    return this.cachedOutline;
  }
  applyOutlineEdits() {
    if(this.pdf){this.pdf.applyOutlineEdits();return;}
    const edits=this.metadata?.outlineEdits||[];
    if(Array.isArray(this.cachedOutline)){
      for(const item of this.cachedOutline){item.title=item.originalTitle??item.title;delete item.editId;}
      for(const edit of edits){
        if(edit.sourceKind==='toc')continue;
        const match=this.cachedOutline.find(item=>edit.anchor&&item.node?.getAttribute?.('data-librememo-anchor')===edit.anchor&&(!edit.originalTitle||item.originalTitle===edit.originalTitle))
          ||(edit.index!=null&&this.cachedOutline[edit.index]?.originalTitle===edit.originalTitle?this.cachedOutline[edit.index]:null)
          ||this.cachedOutline.find(item=>edit.originalTitle&&item.originalTitle===edit.originalTitle&&(edit.level==null||item.level===edit.level))
          ||(edit.index!=null&&this.cachedOutline[edit.index]&&(edit.level==null||this.cachedOutline[edit.index].level===edit.level)?this.cachedOutline[edit.index]:null);
        if(match){match.title=edit.title;match.editId=edit.id;}
      }
    }
    const sidebar=this.tocResize?.sidebar;
    if(sidebar?.isConnected){
      for(const edited of sidebar.querySelectorAll('[data-librememo-toc-edited]')){
        if(!edited.querySelector?.('[data-outline-edit-input]'))this.setTocNodeDisplayTitle(edited,this.originalTocNodeTitle(edited));
      }
      if(edits.length){
        const nodes=this.tocEditableNodes();
        for(const edit of edits){
          const match=nodes.find(n=>edit.anchor&&n.getAttribute('data-librememo-anchor')===edit.anchor&&(!edit.originalTitle||this.originalTocNodeTitle(n)===edit.originalTitle))
            ||nodes.find(n=>edit.bookSection&&this.documentBookSearchSection(n)===edit.bookSection)
            ||nodes.find(n=>edit.href&&(n.getAttribute('href')||'').trim()===edit.href&&(!edit.originalTitle||this.originalTocNodeTitle(n)===edit.originalTitle))
            ||(edit.bookPath?.length?nodes.find(n=>JSON.stringify(this.tocNodeBookPath(n))===JSON.stringify(edit.bookPath)):null)
            ||(edit.index!=null&&nodes[edit.index]&&(!edit.originalTitle||this.originalTocNodeTitle(nodes[edit.index])===edit.originalTitle)?nodes[edit.index]:null)
            ||nodes.find(n=>edit.originalTitle&&this.originalTocNodeTitle(n)===edit.originalTitle)
            ||nodes.find(n=>edit.anchor&&n.getAttribute('data-librememo-anchor')===edit.anchor);
          if(match)this.setTocNodeDisplayTitle(match,edit.title);
        }
      }
      this.applyBookVolumeSummaries();
      this.syncTocSecurityWarnings();
    }
  }
  headingTextAnchor(node) {
    if(!node?.isConnected||this.pdf)return null;
    const index=this.searchCache().get(),inside=index.nodes.filter(n=>node.contains(n.node));
    if(!inside.length)return null;
    const start=inside[0].start,end=inside.at(-1).end,quote=index.text.slice(start,end).slice(0,200);
    if(!quote.trim())return null;
    return {start,end:start+quote.length,quote,prefix:index.text.slice(Math.max(0,start-40),start),suffix:index.text.slice(start+quote.length,start+quote.length+40)};
  }
  editTocSidebarNode(node,newTitle) {
    if(!node?.isConnected)return false;
    const title=String(newTitle||'').replace(/\s+/g,' ').trim().slice(0,1000);
    if(!title)return false;
    const originalTitle=this.originalTocNodeTitle(node),nodes=this.tocEditableNodes(),index=nodes.indexOf(node);
    const anchor=node.getAttribute('data-librememo-anchor'),href=(node.getAttribute('href')||'').trim()||undefined;
    const bookSection=this.documentBookSearchSection(node)||undefined,bookPath=this.tocNodeBookPath(node);
    const edits=this.metadata.outlineEdits?structuredClone(this.metadata.outlineEdits):[];
    const existingIndex=edits.findIndex(e=>(anchor&&e.anchor===anchor&&(!e.originalTitle||e.originalTitle===originalTitle))||(bookSection&&e.bookSection===bookSection)||(href&&e.href===href&&e.originalTitle===originalTitle)||(index>=0&&e.index===index&&e.originalTitle===originalTitle));
    if(title===originalTitle){
      if(existingIndex>=0)edits.splice(existingIndex,1);
    }else{
      const entry={
        id:existingIndex>=0?edits[existingIndex].id:uid(),
        title,
        ...(originalTitle?{originalTitle}:{}),
        sourceKind:'toc',
        ...(index>=0?{index}:{}),
        ...(/^(body|n\d+|js\d+)$/.test(anchor||'')?{anchor}:{}),
        ...(href?{href}:{}),
        ...(bookSection?{bookSection}:{}),
        ...(bookPath?.length?{bookPath}:{})
      };
      if(href?.startsWith('#')&&!bookSection){
        let id;try{id=decodeURIComponent(href.slice(1));}catch{id=href.slice(1);}
        const target=id?this.doc.getElementById(id):null,ta=this.headingTextAnchor(target);
        if(ta)entry.textAnchor=ta;
      }
      if(existingIndex>=0)edits[existingIndex]=entry;else edits.push(entry);
    }
    if(edits.length)this.metadata.outlineEdits=edits;else delete this.metadata.outlineEdits;
    this.applyOutlineEdits();this.refreshDocumentSidebar();this.callbacks.onChange?.();
    return true;
  }
  editOutlineItem(itemOrIndex,newTitle) {
    const title=String(newTitle||'').replace(/\s+/g,' ').trim().slice(0,1000);
    if(!title)return false;
    const list=this.outline();
    let item=typeof itemOrIndex==='number'?list[itemOrIndex]:itemOrIndex?.node?list.find(e=>e.node===itemOrIndex.node)||itemOrIndex:itemOrIndex?.nodeType===1?list.find(e=>e.node===itemOrIndex):null;
    if(!item&&itemOrIndex?.nodeType===1&&this.isInsideTocSidebar(itemOrIndex))return this.editTocSidebarNode(itemOrIndex,title);
    if(!item)return false;
    if(item.node?.nodeType===1&&this.isInsideTocSidebar(item.node))return this.editTocSidebarNode(item.node,title);
    const index=Number.isInteger(item.index)?item.index:list.indexOf(item);
    const originalTitle=String(item.originalTitle??item.title??'').replace(/\s+/g,' ').trim().slice(0,1000);
    const anchor=item.node?.getAttribute?.('data-librememo-anchor');
    const edits=this.metadata.outlineEdits?structuredClone(this.metadata.outlineEdits):[];
    const existingIndex=edits.findIndex(e=>e.id===item.editId||(anchor&&e.anchor===anchor&&(!e.originalTitle||e.originalTitle===originalTitle))||(index>=0&&e.index===index&&(!e.originalTitle||e.originalTitle===originalTitle)));
    if(title===originalTitle){
      if(existingIndex>=0)edits.splice(existingIndex,1);
    }else{
      const entry={
        id:existingIndex>=0?edits[existingIndex].id:uid(),
        title,
        ...(originalTitle?{originalTitle}:{}),
        sourceKind:this.pdf?'pdf':'heading',
        ...(index>=0?{index}:{}),
        level:clamp(Math.round(Number(item.level)||1),1,16)
      };
      if(this.pdf){
        const page=clamp(Number(item.page)||1,1,100000);
        entry.pdfPosition={page,y:0};
        const slot=this.pdf.slots.get(page),idx=slot?.text?textIndex(this.doc,slot.text):null;
        if(idx?.text?.trim()){
          const q=idx.text.trim().slice(0,120),st=idx.text.indexOf(q);
          if(st>=0&&q)entry.textAnchor={start:st,end:st+q.length,quote:q,prefix:idx.text.slice(Math.max(0,st-40),st),suffix:idx.text.slice(st+q.length,st+q.length+40)};
        }
      }else{
        if(/^(body|n\d+|js\d+)$/.test(anchor||''))entry.anchor=anchor;
        if(item.node?.id)entry.href='#'+item.node.id;
        const sec=currentSection(this.doc);if(sec)entry.bookSection=sec;
        const ta=this.headingTextAnchor(item.node);if(ta)entry.textAnchor=ta;
      }
      if(existingIndex>=0)edits[existingIndex]=entry;else edits.push(entry);
    }
    if(edits.length)this.metadata.outlineEdits=edits;else delete this.metadata.outlineEdits;
    this.applyOutlineEdits();this.refreshDocumentSidebar();this.callbacks.onChange?.();
    return true;
  }
  outlineEditsForEdition() {
    const edits=structuredClone(this.metadata?.outlineEdits||[]);
    if(!edits.length)return edits;
    if(this.pdf){
      for(const edit of edits){
        if(edit.textAnchor?.quote)continue;
        const page=edit.pdfPosition?.page,slot=page?this.pdf.slots.get(page):null,idx=slot?.text?textIndex(this.doc,slot.text):null;
        if(idx?.text?.trim()){
          const q=idx.text.trim().slice(0,120),st=idx.text.indexOf(q);
          if(st>=0&&q)edit.textAnchor={start:st,end:st+q.length,quote:q,prefix:idx.text.slice(Math.max(0,st-40),st),suffix:idx.text.slice(st+q.length,st+q.length+40)};
        }
      }
      return edits;
    }
    const list=this.outline();
    for(const edit of edits){
      if(edit.textAnchor?.quote)continue;
      const item=list.find(e=>e.editId===edit.id||(edit.index!=null&&e.index===edit.index));
      const ta=item?.node?this.headingTextAnchor(item.node):null;
      if(ta)edit.textAnchor=ta;
    }
    return edits;
  }
  addBookmark(title) {
    if(this.pdf){this.metadata.bookmarks.push({id:uid(),title,top:this.scrollTop/this.zoom,left:this.scrollLeft/this.zoom,...this.pdf.bookmarkLocation()});this.callbacks.onChange?.();return;}
    let mark={id:uid(),title,top:this.scrollTop/this.zoom,left:this.scrollLeft/this.zoom};const section=currentSection(this.doc);
    if(section)mark.section=section;
    if(!this.annotationBookPaths().size){const path=this.bookmarkContexts([mark]).get(mark.id);if(path?.length)mark.heading=path.at(-1).id;}
    [mark]=captureBookmarkLocations(this.doc,[mark],this.layerOrigin(),{getIndex:()=>this.searchCache().get()});
    this.metadata.bookmarks.push(mark);this.callbacks.onChange?.();
  }
  bookmarksForEdition() { if(this.pdf)return structuredClone(this.metadata.bookmarks);return captureBookmarkLocations(this.doc,this.metadata.bookmarks,this.layerOrigin(),{getIndex:()=>this.searchCache().get()}); }
  bookmarkPosition(mark) {
    if(bookmarkTextAnchor(mark)&&(mark.section||'')===currentSection(this.doc)){
      const index=this.searchCache().get(),hit=findBookmarkText(index.text,mark,0,index.text.length,{sameEdition:true});
      if(hit&&!hit.ambiguous){
        const end=Math.min(index.text.length,hit.point+(index.text.codePointAt(hit.point)>0xffff?2:1)),rect=rangeFromOffsets(this.doc,hit.point,end,index)?.getBoundingClientRect();
        if(rect?.height>0){const offset=Number.isFinite(mark.textOffsetY)?clamp(mark.textOffsetY,0,1):0;return {top:Math.max(0,rect.top-this.layerOrigin().top+rect.height*offset),left:mark.left,located:true};}
      }
      return {top:mark.top,left:mark.left,located:false};
    }
    if(mark.editionPosition==='text'&&bookmarkAnchorTarget(mark)){
      const element=this.resolveDrawingTarget(mark),rect=element?.getBoundingClientRect?.();
      if(rect?.height>0){const offset=Number.isFinite(mark.anchorOffset)?clamp(mark.anchorOffset,0,1):0;return {top:Math.max(0,rect.top-this.layerOrigin().top+rect.height*offset),left:0,located:true};}
    }
    return {top:mark.top,left:mark.left};
  }
  readAloudPlayer() {
    if(this.disposed||this.host.hidden)return null;
    if(!this.host.ownerDocument.defaultView.speechSynthesis){this.callbacks.onError?.(new Error(t('기기의 음성 읽기를 지원하지 않습니다.')));return null;}
    return this.readAloud ||= createReadAloud(this);
  }
  speakSelection(anchor=this.selection||this.captureTextSelection()) {
    if(!anchor?.quote?.trim())return false;
    return this.readAloudPlayer()?.openSelection(anchor)||false;
  }
  toggleReadAloud() {
    if(this.pdf){void this.pdf.prepareSpeech().then(()=>this.readAloudPlayer()?.toggle()).catch(error=>this.callbacks.onError?.(error));return;}
    this.readAloudPlayer()?.toggle();
  }
  stopSpeech() { this.readAloud?.close(); this.host?.ownerDocument?.defaultView?.speechSynthesis?.cancel(); }
  dispose() {
    if(this.temporaryPens){for(const entry of this.temporaryPens)clearTimeout(entry.timer);this.temporaryPens.clear();}
    this.pdf?.dispose();
    this.readingThemeQuery?.removeEventListener?.('change',this.readingThemeChange);
    this.cancelTextMarkGesture();this.cancelAnnotationDrag();
    this.documentSidebarUI?.cancelOutlineRename?.();this.cancelDrawingGesture();this.touchScroll=null;letGo();this.touchErase=null;
    this.searchGeneration=(this.searchGeneration||0)+1;this.searchIndexCache?.dispose();
    this.cancelBookSearchJump?.();this.documentBookSearchObserver?.disconnect();if(this.documentBookSearchResults)this.clearDocumentBookSearchHighlight();
    closeImageLightbox();closeReadingLayoutPanel(this);closeEbookNote(this);this.pager?.clear();this.autoScrollBar?.remove();this.autoScrollBar=null;
    this.stopMiddleScroll();this.readAloud?.dispose();this.readAloud=null;this.stopSpeech(); this.disposed=true;this.cancelOpeningWait?.();this.cancelAnnotationJump?.();this.cancelFrameOpen?.();this.runtime?.dispose(); clearTimeout(this.positionTimer);clearTimeout(this.dynamicTimer);clearTimeout(this.sourceFontTimer);clearTimeout(this.documentSidebarUI?.sidebarSearchTimer);this.dynamicObserver?.disconnect();this.fontObserver?.disconnect();this.paneObserver?.disconnect();if(this.fontFrame)this.doc.defaultView?.cancelAnimationFrame(this.fontFrame); this.resizeObserver?.disconnect(); this.hostObserver?.disconnect(); this.frame.srcdoc=''; if(this.documentURL){URL.revokeObjectURL(this.documentURL);this.documentURL=null;} this.host.remove();
  }
}
