import {t} from './i18n.js';
import {PdfTextSearch,indexPdfSearchPage,findPdfPageMatches} from './pdf/text-search.js';
import {createSearchTextCache} from './pdf/search-cache.js';
import {PdfPageImage,renderPdfPageImage,PDF_PREVIEW_PIXELS,PDF_DETAIL_PIXELS,pdfVisibleRasterRegion,pdfRasterDensity,pdfRasterCovers} from './pdf/page-rendering.js';
import {exportPDFHTML,verifyPDF} from './pdf-document.js';
import {rangeFromOffsets,resolveTextAnchor,textIndex,selectionAnchor} from './document.js';
import {TEXT_TOOLS} from './model.js';
import {clamp} from './utils.js';
import {PDF_SCROLL_WINDOW_HEIGHT,pdfWindowBase} from './pdf/viewport-window.js';
import {localFileIdentity} from './local-files.js';

// Outline titles such as '12쪽' identify saved outline edits, so they stay as
// they are in every language; only labels and search quotes are translated.
const pageTitle=page=>t('{n}쪽',{n:page});
const SCALE=4/3,WINDOW_HEIGHT=PDF_SCROLL_WINDOW_HEIGHT,NS='http://www.w3.org/2000/svg';
const svg=(doc,tag,attrs)=>{const node=doc.createElementNS(NS,tag);for(const [key,value]of Object.entries(attrs))node.setAttribute(key,String(value));return node;};
/** Safari up to 26.4 cannot go through a stream with `for await`. PDF.js reads the text of a page that way: without this no PDF opens there. */
export function addStreamWalk(prototype=globalThis.ReadableStream?.prototype){
  if(!prototype||Symbol.asyncIterator in prototype)return;
  Object.defineProperty(prototype,Symbol.asyncIterator,{configurable:true,writable:true,value:async function*(){
    const reader=this.getReader();let ended=false;
    try{for(;;){const {done,value}=await reader.read();if(done){ended=true;return;}yield value;}}
    finally{if(!ended)await reader.cancel().catch(()=>{});reader.releaseLock();}
  }});
}
let library;
async function pdfLibrary(){
  addStreamWalk();
  if(!library)library=import(new URL('vendor/pdfjs/pdf.min.mjs',document.baseURI).href).then(pdf=>{pdf.GlobalWorkerOptions.workerSrc=new URL('vendor/pdfjs/pdf.worker.min.mjs',document.baseURI).href;return pdf;}).catch(error=>{library=null;throw error;});
  return library;
}
/** PDFMemo's range transport, adapted to immutable local Blobs. No local server,
 * native bridge, external URL or eager whole-file ArrayBuffer is involved. */
export function blobRangeSource(pdfjs,source,onError){
  class LocalRange extends pdfjs.PDFDataRangeTransport{
    constructor(){super(source.size,new Uint8Array(),true);this.stopped=false;this.tail=Promise.resolve();}
    requestDataRange(begin,end){
      this.tail=this.tail.then(async()=>{if(this.stopped)return;if(!Number.isSafeInteger(begin)||!Number.isSafeInteger(end)||begin<0||end>source.size||begin>=end)throw Error(t('잘못된 PDF 읽기 범위입니다.'));const bytes=new Uint8Array(await source.slice(begin,end).arrayBuffer());if(!this.stopped)this.onDataRange(begin,bytes);}).catch(error=>{if(!this.stopped){this.abort();onError(error);}});
    }
    abort(){this.stopped=true;}
  }
  return {range:new LocalRange(),disableStream:true,disableAutoFetch:true,rangeChunkSize:65536};
}

export class PdfReader{
  constructor(reader,source){this.reader=reader;this.source=source;this.doc=reader.doc;this.slots=new Map();this.sizes=new Map();this.base=0;this.scale=reader.readingFontScale();this.jumpVersion=0;this.disposed=false;this.searchGeneration=0;}
  async open(){
    await verifyPDF(this.source);this.pdfjs=await pdfLibrary();if(this.disposed)return;
    const assets=new URL('vendor/pdfjs/',document.baseURI).href;
    const ranges=blobRangeSource(this.pdfjs,this.source,error=>{this.reader.callbacks.onError?.(error);void this.loading?.destroy();});
    this.loading=this.pdfjs.getDocument({...ranges,ownerDocument:this.doc,cMapUrl:assets+'cmaps/',cMapPacked:true,standardFontDataUrl:assets+'standard_fonts/',wasmUrl:assets+'wasm/',isEvalSupported:false,enableScripting:false,enableXfa:false,useWasm:true,verbosity:0});
    this.loading.onPassword=()=>{void this.loading.destroy();};
    try{this.pdf=await this.loading.promise;}catch(error){if(error?.name==='PasswordException'||/password|destroyed/i.test(error?.message||''))throw Error(t('암호가 설정된 PDF입니다. 암호를 해제한 사본을 가져와주세요.'));throw Error(t('PDF를 열지 못했습니다. 파일이 손상되었거나 지원하지 않는 형식입니다.'));}
    if(this.disposed){await this.loading.destroy();return;}
    if(!Number.isInteger(this.pdf.numPages)||this.pdf.numPages<1||this.pdf.numPages>100000)throw Error(t('지원하는 PDF 페이지 수를 벗어났습니다.'));
    this.count=this.pdf.numPages;
    if(this.reader.metadata.annotations.some(a=>a.pdfPage>this.count||a.pdfRects?.some(rect=>rect.page>this.count))||this.reader.metadata.bookmarks.some(mark=>mark.pdfPosition?.page>this.count))throw Error(t('PDF 주석 또는 북마크의 쪽 정보가 원본과 맞지 않습니다. 원본 파일과 주석이 함께 있는 보관 파일을 확인해주세요.'));
    const first=await this.pdf.getPage(1),viewport=first.getViewport({scale:SCALE});this.defaultSize={width:viewport.width,height:viewport.height};this.sizes.set(1,this.defaultSize);
    this.tops=new Float64Array(this.count+1);this.relayout();
    this.reader.metadata.viewport.width=this.width*this.scale;this.reader.metadata.pdf={version:1,pages:this.count};
    this.root=this.doc.getElementById('librememo-pdf-pages');this.root.removeAttribute('data-tts-root');
    this.root.removeAttribute('data-librememo-anchor');this.relayout();
    const style=this.doc.createElement('style');style.id='librememo-pdf-style';style.textContent=PDF_STYLE;this.doc.head.append(style);
    this.doc.body.style.width=this.width*this.scale+'px';
    this.entries=await this.readOutline();this.applyOutlineEdits();
    const position=this.reader.metadata.view.pdfPosition,page=clamp(Number(position?.page)||1,1,this.count);
    await this.ensure(page);if(this.disposed)return;
    this.seek(page,clamp(Number(position?.y)||0,0,1),false);this.setSpeechRoot(page);
    let cache;const store=async()=>cache??=localFileIdentity(this.source).then(identity=>createSearchTextCache({id:identity.digest,modified:identity.digest,length:identity.size},this.count));
    this.searchEngine=new PdfTextSearch(this.pdf,{store:{load:async()=>(await store()).load(),save:async pages=>(await store()).save(pages)}});
    this.onScroll=()=>{if(this.disposed||this.reader.preparing)return;this.schedule();};
    this.doc.defaultView.addEventListener('scroll',this.onScroll,{passive:true});this.reader.viewport.addEventListener('scroll',this.onScroll,{passive:true});
    this.appWindow=this.reader.host.ownerDocument.defaultView;
    this.onResolutionChange=()=>{this.watchPixelRatio();this.schedule();};
    this.appWindow.addEventListener('resize',this.onResolutionChange,{passive:true});this.watchPixelRatio();
    this.densityTimer=this.appWindow.setInterval(()=>this.checkPixelRatio(),1000);
    if(this.appWindow.ResizeObserver){this.visibilityObserver=new this.appWindow.ResizeObserver(()=>{if(this.reader.host.hidden){for(const slot of this.slots.values())this.clearDetail(slot);}else this.schedule();});this.visibilityObserver.observe(this.reader.host);}
    this.schedule();
  }
  relayout(){
    let top=0,width=this.defaultSize.width;
    for(let page=1;page<=this.count;page++){this.tops[page-1]=top;const size=this.sizes.get(page)||this.defaultSize;top+=size.height+12;width=Math.max(width,size.width);}
    this.tops[this.count]=top;this.total=top;this.width=width;
    if(this.root){
      this.root.style.height=Math.min(this.total*this.scale,WINDOW_HEIGHT)+'px';this.root.style.width=this.width*this.scale+'px';for(const slot of this.slots.values())this.place(slot);
      const width=this.width*this.scale;if(this.reader.naturalWidth!==width){this.reader.naturalWidth=width;this.reader.metadata.viewport.width=width;this.reader.frame.style.width=width+'px';this.doc.body.style.width=width+'px';if(!this.reader.preparing&&this.reader.autoFit)this.reader.resizeViewport();}
    }
  }
  size(page){return this.sizes.get(page)||this.defaultSize;}
  // Browser scroll offsets round fractional page tops. A subpixel remainder
  // must not make Play, a bookmark or the position counter select the prior page.
  pageAt(top=this.logicalTop){const edge=top+1;let lo=0,hi=this.count-1;while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(this.tops[mid]*this.scale<=edge)lo=mid;else hi=mid-1;}return lo+1;}
  get logicalTop(){return this.base+(this.reader.rootScrollTop()||0);}
  position(){const page=this.pageAt();return {page,y:clamp((this.logicalTop/this.scale-this.tops[page-1])/this.size(page).height,0,1)};}
  setLogicalTop(value){
    const top=clamp(value,0,Math.max(0,this.total*this.scale-this.reader.viewport.clientHeight/this.reader.zoom));
    if(top<this.base||top>this.base+WINDOW_HEIGHT-this.reader.viewport.clientHeight/this.reader.zoom)this.windowAt(top);
    this.doc.defaultView.scrollTo(this.reader.rootScrollLeft(),Math.max(0,top-this.base));this.schedule();
  }
  windowAt(top){
    this.base=pdfWindowBase(this.total*this.scale,top,top);
    for(const slot of this.slots.values())this.place(slot);
  }
  place(slot){const size=this.size(slot.page);Object.assign(slot.node.style,{top:(this.tops[slot.page-1]*this.scale-this.base)+'px',width:size.width*this.scale+'px',height:size.height*this.scale+'px',fontSize:16*this.scale+'px'});slot.inner.style.transform='scale('+this.scale+')';}
  async readOutline(){
    const entries=[];const outline=await this.pdf.getOutline().catch(()=>null);let order=0;
    const visit=async(items,level)=>{for(const item of items||[]){if(entries.length>=20000||level>32)break;let dest=item.dest,page;
      try{if(typeof dest==='string')dest=await this.pdf.getDestination(dest);if(Array.isArray(dest)){page=typeof dest[0]==='number'?dest[0]+1:await this.pdf.getPageIndex(dest[0])+1;}}
      catch{/* Keep children whose own destinations remain valid. */}
      if(page>=1&&page<=this.count){const node=this.doc.createElement('span');node.id='pdf-outline-'+order;node.dataset.pdfPage=page;node.dataset.pdfDestination=JSON.stringify(dest||null);const title=String(item.title||page+'쪽').slice(0,1000);entries.push({node,title,originalTitle:title,level:Math.min(6,level),page,index:order++});}
      await visit(item.items,level+1);
    }};await visit(outline,1);
    if(!entries.length)for(let page=1;page<=this.count;page++){const node=this.doc.createElement('span');node.id='pdf-outline-'+(page-1);node.dataset.pdfPage=page;const title=page+'쪽';entries.push({node,title,originalTitle:title,level:1,page,index:page-1});}
    return entries;
  }
  applyOutlineEdits(){
    if(!Array.isArray(this.entries))return;
    for(const entry of this.entries){entry.title=entry.originalTitle??entry.title;delete entry.editId;}
    for(const edit of this.reader.metadata.outlineEdits||[]){
      const match=this.entries.find((e,i)=>edit.index===i&&(!edit.originalTitle||e.originalTitle===edit.originalTitle))
        ||this.entries.find(e=>edit.originalTitle&&e.originalTitle===edit.originalTitle&&(!edit.pdfPosition||e.page===edit.pdfPosition.page))
        ||this.entries.find((e,i)=>edit.index===i&&(!edit.pdfPosition||e.page===edit.pdfPosition.page))
        ||this.entries.find(e=>edit.pdfPosition&&e.page===edit.pdfPosition.page&&(edit.level==null||e.level===edit.level));
      if(match){match.title=edit.title;match.editId=edit.id;}
    }
  }
  async ensure(page){
    if(this.disposed||page<1||page>this.count)return null;
    let slot=this.slots.get(page);if(slot)return slot.ready;
    const node=this.doc.createElement('section');node.id='pdf-page-'+page;node.className='librememo-pdf-page';node.dataset.pdfPage=page;node.dataset.librememoAnchor='n'+page;node.setAttribute('aria-label',pageTitle(page));
    const inner=this.doc.createElement('div');inner.className='librememo-pdf-page-inner';node.append(inner);this.root.append(node);
    slot={page,node,inner,controller:new AbortController(),used:performance.now()};slot.image=new PdfPageImage(inner,{publishImage:false});this.slots.set(page,slot);this.place(slot);
    slot.ready=(async()=>{
      const pdfPage=await this.pdf.getPage(page);if(this.disposed||slot.controller.signal.aborted)return null;slot.pdfPage=pdfPage;
      const viewport=pdfPage.getViewport({scale:SCALE}),previous=this.size(page);this.sizes.set(page,{width:viewport.width,height:viewport.height});
      if(previous.width!==viewport.width||previous.height!==viewport.height){const position=this.position();this.relayout();this.seek(position.page,position.y,false);}
      Object.assign(inner.style,{width:viewport.width+'px',height:viewport.height+'px'});
      const text=this.doc.createElement('div');text.className='textLayer';inner.append(text);text.style.setProperty('--total-scale-factor',SCALE);text.style.setProperty('--scale-factor',SCALE);text.style.setProperty('--user-unit',viewport.userUnit||1);slot.text=text;
      const content=await pdfPage.getTextContent();slot.content=content;slot.viewport=viewport;if(this.disposed||slot.controller.signal.aborted)return null;
      slot.textLayer=new this.pdfjs.TextLayer({textContentSource:content,container:text,viewport});await slot.textLayer.render();
      for(const span of text.querySelectorAll('span'))span.dataset.pdfText='';
      await this.links(slot,viewport);if(this.disposed)return null;
      this.reader.searchIndexCache?.invalidate();this.renderTextMarks();this.renderPage(slot);node.dataset.pdfReady='true';return slot;
    })().catch(error=>{if(this.disposed||slot.controller.signal.aborted)return null;this.slots.delete(page);node.remove();throw error;});return slot.ready;
  }
  async links(slot,viewport){
    const annotations=await slot.pdfPage.getAnnotations({intent:'display'});if(this.disposed)return;
    for(const item of annotations){if(item.subtype!=='Link'||!Array.isArray(item.rect))continue;const [x1,y1]=viewport.convertToViewportPoint(item.rect[0],item.rect[1]),[x2,y2]=viewport.convertToViewportPoint(item.rect[2],item.rect[3]);const a=this.doc.createElement('a');
      if(item.dest){a.href='#pdf-destination';a.addEventListener('click',event=>{event.preventDefault();event.stopImmediatePropagation();void this.navigateDestination(item.dest,true).catch(error=>this.reader.callbacks.onError?.(error));},true);}
      else{try{const url=new URL(item.url);if(!['https:','http:','mailto:','tel:'].includes(url.protocol)||url.username||url.password)continue;a.href=url.href;}catch{continue;}}
      a.className='librememo-pdf-link';a.setAttribute('aria-label',item.title||t('문서 링크'));Object.assign(a.style,{left:Math.min(x1,x2)+'px',top:Math.min(y1,y2)+'px',width:Math.abs(x2-x1)+'px',height:Math.abs(y2-y1)+'px'});slot.inner.append(a);
    }
  }
  pixelRatio(){return this.reader.host.ownerDocument.defaultView.devicePixelRatio||1;}
  checkPixelRatio(){if(!this.disposed&&!this.reader.host.hidden&&!this.appWindow.document.hidden&&this.watchedPixelRatio!==this.pixelRatio())this.onResolutionChange();}
  watchPixelRatio(){
    this.pixelRatioQuery?.removeEventListener('change',this.onResolutionChange);
    this.watchedPixelRatio=this.pixelRatio();this.pixelRatioQuery=this.appWindow.matchMedia?.('(resolution: '+this.watchedPixelRatio+'dppx)');
    this.pixelRatioQuery?.addEventListener('change',this.onResolutionChange,{once:true});
  }
  pagePriority(slot){
    const frame=this.reader.frame?.getBoundingClientRect?.(),view=this.reader.viewport?.getBoundingClientRect?.(),box=slot.node?.getBoundingClientRect?.(),zoom=frame?.width/this.reader.frame?.offsetWidth;
    if(!(zoom>0)||!(view?.width>0)||!(view?.height>0)||!(box?.width>0)||!(box?.height>0))return 0;
    const left=frame.left+box.left*zoom,top=frame.top+box.top*zoom,right=left+box.width*zoom,bottom=top+box.height*zoom;
    return right>view.left&&left<view.left+view.width&&bottom>view.top&&top<view.top+view.height?0:Math.max(1,Math.abs(slot.page-(this.pageAt?.()||slot.page)));
  }
  visibleRegion(slot){
    const frame=this.reader.frame.getBoundingClientRect(),view=this.reader.viewport.getBoundingClientRect(),box=slot.node.getBoundingClientRect(),zoom=frame.width/this.reader.frame.offsetWidth;
    if(!(zoom>0))return null;
    const size=this.size(slot.page),pageBox={left:frame.left+box.left*zoom,top:frame.top+box.top*zoom,width:box.width*zoom,height:box.height*zoom},rasterZoom=pageBox.width/size.width;
    if(!(rasterZoom>0)||!Number.isFinite(rasterZoom))return null;
    if(pdfRasterDensity(size.width,size.height,rasterZoom,this.pixelRatio(),PDF_DETAIL_PIXELS)>=rasterZoom*this.pixelRatio()-.01)return {left:0,top:0,width:size.width,height:size.height,visible:{left:0,top:0,width:size.width,height:size.height},rasterZoom};
    return pdfVisibleRasterRegion(pageBox,view,size);
  }
  clearDetail(slot){slot.detailController?.abort();slot.detail?.dispose();slot.detail?.element.remove();slot.detail=null;slot.detailFailed=null;}
  renderPage(slot){
    if(this.disposed||slot.controller.signal.aborted)return;
    const region=this.visibleRegion(slot),size=this.size(slot.page),pixelRatio=this.pixelRatio();
    // Retain a hidden low-memory canvas for glyph-ink snapping while only
    // publishing high-resolution detail rasters to the visible page DOM.
    if(!slot.painting&&!slot.image.raster){
      slot.painting=true;
      void renderPdfPageImage({doc:this.pdf,pageNumber:slot.page,width:size.width,sliceTop:0,sliceBottom:1,rasterZoom:1,pixelRatio,maxPixels:PDF_PREVIEW_PIXELS,preview:false,priority:()=>this.pagePriority(slot)+2,signal:slot.controller.signal,image:slot.image,renderOptions:()=>({annotationMode:this.pdfjs.AnnotationMode.ENABLE}),waitForIdle:async()=>{},onSize:()=>{}}).catch(error=>{if(!this.disposed&&!slot.controller.signal.aborted)this.reader.callbacks.onError?.(error);}).finally(()=>{slot.painting=false;});
    }
    if(!region){this.clearDetail(slot);return;}
    const density=pdfRasterDensity(region.width,region.height,region.rasterZoom,pixelRatio,PDF_DETAIL_PIXELS);
    if(slot.detailPainting||pdfRasterCovers(slot.detail?.raster,region,density))return;
    const key=[region.left,region.top,region.width,region.height,region.rasterZoom,pixelRatio].join(':');
    if(slot.detailFailed===key)return;
    if(!slot.detail){const layer=this.doc.createElement('div');layer.className='librememo-pdf-detail';slot.inner.append(layer);slot.detail=new PdfPageImage(layer,{retainCanvas:false});}
    const image=slot.detail,controller=new AbortController();slot.detailController=controller;slot.detailPainting=true;
    const signal=AbortSignal.any([slot.controller.signal,controller.signal]);let refresh=true;
    void renderPdfPageImage({doc:this.pdf,pageNumber:slot.page,width:size.width,sliceLeft:region.left/size.width,sliceRight:(region.left+region.width)/size.width,sliceTop:region.top/size.height,sliceBottom:(region.top+region.height)/size.height,rasterZoom:region.rasterZoom,pixelRatio,maxPixels:PDF_DETAIL_PIXELS,preview:false,priority:()=>this.pagePriority(slot),signal,image,renderOptions:()=>({annotationMode:this.pdfjs.AnnotationMode.ENABLE}),waitForIdle:async()=>{},onSize:()=>{}}).catch(error=>{
      if(!this.disposed&&!signal.aborted){refresh=false;slot.detailFailed=key;this.reader.callbacks.onError?.(error);}
    }).finally(()=>{slot.detailPainting=false;if(slot.detailController===controller)slot.detailController=null;
      // A zoom, pan or density change during painting must get another turn.
      // Once the crop covers the latest view, the next turn reuses it and stops.
      if(refresh&&!this.disposed&&!slot.controller.signal.aborted)this.schedule();
    });
  }
  schedule(){if(this.disposed||this.frame)return;this.frame=(this.appWindow||this.reader.host.ownerDocument.defaultView).requestAnimationFrame(()=>{this.frame=null;void this.updateVisible().catch(error=>{if(!this.disposed)this.reader.callbacks.onError?.(error);});});}
  async updateVisible(){
    if(this.reader.host.hidden||this.disposed)return;
    if(this.reader.annotationDrag||this.reader.gesture||this.reader.textMarkGesture){for(const slot of this.slots.values())if(slot.node.dataset.pdfReady)this.renderPage(slot);return;}
    const logical=this.logicalTop,page=this.pageAt(logical),end=this.pageAt(logical+this.reader.viewport.clientHeight/this.reader.zoom),wanted=new Set();
    if(this.total*this.scale>WINDOW_HEIGHT&&(logical-this.base<WINDOW_HEIGHT*.15||logical-this.base>WINDOW_HEIGHT*.8)){const old=this.base;this.windowAt(logical);if(old!==this.base)this.doc.defaultView.scrollTo(this.reader.rootScrollLeft(),logical-this.base);}
    for(let p=Math.max(1,page-1);p<=Math.min(this.count,end+1,page+63);p++)wanted.add(p);this.wanted=wanted;
    await this.ensure(page);for(const number of wanted)if(number!==page)void this.ensure(number).catch(error=>{if(!this.disposed)this.reader.callbacks.onError?.(error);});
    if(this.disposed)return;
    for(const slot of this.slots.values()){
      if(wanted.has(slot.page)){slot.used=performance.now();if(slot.node.dataset.pdfReady)this.renderPage(slot);}
      else {if(!slot.detail?.raster)this.clearDetail(slot);if(!slot.painting&&slot.image.canvas){slot.image.dispose();slot.image=new PdfPageImage(slot.inner,{publishImage:false});slot.pdfPage?.cleanup();}}
    }
    const selection=this.doc.getSelection();
    const retained=[...this.slots.values()].sort((a,b)=>b.used-a.used);
    for(const slot of retained.slice(12)){if(wanted.has(slot.page)||slot.node.contains(selection?.anchorNode)||slot.node.contains(selection?.focusNode)||slot.node.contains(this.speechRoot))continue;slot.controller.abort();slot.textLayer?.cancel();this.clearDetail(slot);slot.image.dispose();slot.node.remove();this.slots.delete(slot.page);}
    if(!this.reader.readAloud?.isPlaying?.()&&!this.reader.readAloud?.isPaused?.())this.setSpeechRoot(page);
    if(!this.reader.annotationDrag&&!this.reader.gesture&&!this.reader.textMarkGesture)this.reader.renderDrawingLayer();this.reader.updateReadingControls();
  }
  seek(page,y=0,remember=true){
    this.setLogicalTop((this.tops[page-1]+this.size(page).height*y)*this.scale);
    if(remember){this.reader.rememberPosition();this.reader.callbacks.onView?.();}
  }
  async go(page,y=0,{history=false}={}){
    const version=++this.jumpVersion;page=clamp(page,1,this.count);
    if(history){this.reader.linkHistory.push({top:this.reader.scrollTop,left:this.reader.scrollLeft});if(this.reader.linkHistory.length>128)this.reader.linkHistory.shift();}
    this.seek(page,y,false);await this.ensure(page);if(this.disposed||version!==this.jumpVersion)return false;this.seek(page,y);this.setSpeechRoot(page);this.schedule();return true;
  }
  async navigateDestination(dest,history=false){
    if(typeof dest==='string')dest=await this.pdf.getDestination(dest);if(!Array.isArray(dest))return false;
    const page=typeof dest[0]==='number'?dest[0]+1:await this.pdf.getPageIndex(dest[0])+1;if(!(page>=1&&page<=this.count))return false;
    const proxy=await this.pdf.getPage(page),view=proxy.getViewport({scale:SCALE});let y=0;
    if(dest[1]?.name==='XYZ'&&Number.isFinite(dest[3]))y=view.convertToViewportPoint(Number.isFinite(dest[2])?dest[2]:0,dest[3])[1]/view.height;
    else if(['FitH','FitBH'].includes(dest[1]?.name)&&Number.isFinite(dest[2]))y=view.convertToViewportPoint(0,dest[2])[1]/view.height;
    return this.go(page,clamp(y,0,1),{history});
  }
  navigateNode(node){
    let destination;if(node?.dataset?.pdfDestination){try{destination=JSON.parse(node.dataset.pdfDestination);}catch{return false;}}
    const page=Number(node?.dataset?.pdfPage||node?.closest?.('[data-pdf-page]')?.dataset.pdfPage);if(!destination&&!(page>=1&&page<=this.count))return false;
    this.reader.linkHistory.push({top:this.reader.scrollTop,left:this.reader.scrollLeft});if(this.reader.linkHistory.length>128)this.reader.linkHistory.shift();
    this.reader.scrollLeft=0;return destination?this.navigateDestination(destination):this.go(page,0);
  }
  headingState(){const nodes=this.entries.map(item=>item.node),page=this.pageAt();let current=0;for(let i=0;i<this.entries.length;i++)if(this.entries[i].page<=page)current=i;return {nodes,current};}
  applyFont(){
    if(!this.root)return;const position=this.position();this.scale=this.reader.readingFontScale();this.relayout();this.doc.body.style.width=this.width*this.scale+'px';this.reader.naturalWidth=this.width*this.scale;this.reader.frame.style.width=this.reader.naturalWidth+'px';this.reader.metadata.viewport.width=this.reader.naturalWidth;this.windowAt((this.tops[position.page-1]+this.size(position.page).height*position.y)*this.scale);this.seek(position.page,position.y,false);this.schedule();
  }
  snapRectInk(slot,rect,snapLeft,snapRight){
    if(!snapLeft&&!snapRight)return rect;const canvas=slot.image?.canvas,cw=canvas?.width||0,ch=canvas?.height||0;if(cw<8||ch<8)return rect;
    const rawL=rect.x*cw,rawR=(rect.x+rect.w)*cw,hPx=rect.h*ch,pad=Math.ceil(hPx*1.1),c0=Math.max(0,Math.floor(rawL-pad)),c1=Math.min(cw-1,Math.ceil(rawR+pad)),r0=Math.max(0,Math.floor((rect.y+rect.h*.15)*ch)),r1=Math.min(ch-1,Math.ceil((rect.y+rect.h*.78)*ch)),w=c1-c0+1,h=r1-r0+1;
    if(w<4||h<2)return rect;let data;try{data=canvas.getContext('2d')?.getImageData(c0,r0,w,h)?.data;}catch{return rect;}if(!data)return rect;
    const samples=[];for(let i=0;i<data.length;i+=16)samples.push((data[i]+data[i+1]+data[i+2])/3);samples.sort((a,b)=>a-b);const bg=samples[Math.floor(samples.length*.85)]??255,ink=new Uint8Array(w);
    for(let x=0;x<w;x++)for(let y=0;y<h;y++){const i=(y*w+x)*4;if(data[i+3]>32&&Math.abs((data[i]+data[i+1]+data[i+2])/3-bg)>35){ink[x]=1;break;}}
    const maxGap=Math.max(2,Math.round(hPx*.09));let prev=-1;for(let x=0;x<w;x++)if(ink[x]){if(prev>=0&&x-prev-1<=maxGap)for(let k=prev+1;k<x;k++)ink[k]=1;prev=x;}
    const clusters=[];for(let x=0;x<w;){if(!ink[x]){x++;continue;}let end=x;while(end+1<w&&ink[end+1])end++;clusters.push([c0+x,c0+end+1]);x=end+1;}if(!clusters.length)return rect;
    let left=rawL,right=rawR;
    if(snapLeft){let best=left,bestD=Math.ceil(hPx*.6);for(const[s,e]of clusters)if(left>=s-bestD&&left<=e){const d=Math.abs(left-s);if(d<=bestD){best=s;bestD=d;}}left=best;}
    if(snapRight){let best=right,bestD=Math.ceil(hPx*.6);for(const[s,e]of clusters)if(right>=s&&right<=e+bestD){const d=Math.abs(right-e);if(d<=bestD){best=e;bestD=d;}}right=best;}
    if(right<=left+1)return rect;const nx=clamp(left/cw,0,1),nw=Math.min((right-left)/cw,1-nx);return nw>0?{...rect,x:nx,w:nw}:rect;
  }
  captureRects(range){
    const rects=[];
    for(const slot of this.slots.values()){
      if(!range.intersectsNode(slot.text))continue;const index=textIndex(this.doc,slot.text);
      for(const run of index.nodes){if(!range.intersectsNode(run.node))continue;const text=run.node.nodeValue||'';let from=run.node===range.startContainer?range.startOffset:0,to=run.node===range.endContainer?range.endOffset:text.length;
        if(run.node===range.startContainer)while(from<to&&/\s/u.test(text[from]))from++;
        if(run.node===range.endContainer)while(to>from&&/\s/u.test(text[to-1]))to--;
        if(to<=from)continue;
        const sub=from>0||to<text.length,snapLeft=sub&&(from===0||/\s/u.test(text[from-1])),snapRight=sub&&(to===text.length||/\s/u.test(text[to]));
        const part=this.doc.createRange();part.setStart(run.node,from);part.setEnd(run.node,to);const box=slot.node.getBoundingClientRect(),span=run.node.parentElement,spanBox=!span?.style?.getPropertyValue?.('--rotate')&&span?.getBoundingClientRect?.();
        for(const r of part.getClientRects()){
          const top=spanBox?.height>0?Math.max(r.top,spanBox.top+spanBox.height*.13):r.top+r.height*.2,bottom=spanBox?.height>0&&spanBox.bottom>top+1?Math.min(r.bottom,spanBox.top+spanBox.height*.93):r.bottom-r.height*.15;
          let x=clamp((r.left-box.left)/box.width,0,1),y=clamp((top-box.top)/box.height,0,1),w=Math.min(r.width/box.width,1-x),h=Math.min((bottom-top)/box.height,1-y);
          if(w>0&&h>0){
            if(sub&&slot.image?.canvas)({x,w}=this.snapRectInk(slot,{x,y,w,h},snapLeft,snapRight));
            const prev=rects.at(-1);
            if(prev&&prev.page===slot.page&&Math.abs(prev.y+prev.h/2-(y+h/2))<=Math.min(prev.h,h)*.35&&Math.abs(prev.h-h)<=Math.max(prev.h,h)*.35&&x-(prev.x+prev.w)>=-.005&&x-(prev.x+prev.w)<=Math.max(prev.h,h)*.6){
              const rx=Math.max(prev.x+prev.w,x+w),ry=Math.min(prev.y,y),rb=Math.max(prev.y+prev.h,y+h);prev.x=Math.min(prev.x,x);prev.y=ry;prev.w=rx-prev.x;prev.h=rb-ry;
            }else rects.push({page:slot.page,x,y,w,h});
          }
        }
      }
    }
    return rects;
  }
  addText(type,anchor,text){
    const r=this.reader,index=r.searchCache().get(),resolved=resolveTextAnchor(index,anchor),range=resolved&&rangeFromOffsets(this.doc,resolved.start,resolved.end,index);if(!range)return false;
    const rects=this.captureRects(range);if(!rects.length||rects.length>10000)return false;
    if(type==='note'){const first=rects[0],slot=this.slots.get(first.page);if(!text?.trim())return false;r.commit([...r.metadata.annotations,r.annotation(type,{anchor:'n'+first.page,anchorTarget:{tag:'section',id:slot.node.id,rootId:'',section:'',quote:'',path:[]},pdfPage:first.page,textAnchor:{...anchor},points:[{x:first.x,y:first.y}],text:text.trim()})]);}
    else r.commit([...r.metadata.annotations,r.annotation(type,{textAnchor:{...anchor},pdfRects:rects,pdfPage:rects[0].page})]);
    if(type==='note')r.restoreTextSelection(anchor);else{this.doc.getSelection()?.removeAllRanges();r.selection=null;}return true;
  }
  renderTextMarks(){
    if(this.disposed)return;
    for(const slot of this.slots.values()){
      slot.marks?.remove();const layer=svg(this.doc,'svg',{class:'librememo-pdf-marks',viewBox:'0 0 '+this.size(slot.page).width+' '+this.size(slot.page).height,'data-librememo-ui':''}),hItems=[];slot.marks=layer;
      for(const a of this.reader.metadata.annotations){if(!TEXT_TOOLS.includes(a.type)||!a.pdfRects)continue;
        for(const rect of a.pdfRects){if(rect.page!==slot.page)continue;const width=this.size(slot.page).width,height=this.size(slot.page).height,x=rect.x*width,y=rect.y*height,w=rect.w*width,h=rect.h*height;
          const group=svg(this.doc,'g',{'data-librememo-id':a.id,'data-librememo-pdf-mark':''});
          if(a.type==='highlight'){const node=svg(this.doc,'rect',{x,y,width:w,height:h,fill:a.color,opacity:a.opacity,'pointer-events':'all'});group.append(node);hItems.push({node,x,y,w,h});}
          else{const lineY=y+h*(a.type==='strike'?.55:.88);group.append(svg(this.doc,'path',{d:`M${x} ${lineY}h${w}`,fill:'none',stroke:a.color,'stroke-width':a.width,'pointer-events':'stroke'}));group.append(svg(this.doc,'path',{d:`M${x} ${lineY}h${w}`,fill:'none',stroke:'transparent','stroke-width':Math.max(a.width,12/(this.reader.zoom*this.scale)),'data-librememo-hit':a.id,'pointer-events':'stroke'}));}
          layer.append(group);
        }
      }
      hItems.sort((a,b)=>a.y-b.y);
      for(let i=0;i<hItems.length;i++)for(let j=i+1;j<hItems.length;j++){const u=hItems[i],v=hItems[j];if(v.y<=u.y+u.h*.25||Math.min(u.x+u.w,v.x+v.w)<=Math.max(u.x,v.x))continue;const gap=Math.min(2,Math.min(u.h,v.h)*.06);if(u.y+u.h>v.y-gap){const mid=(u.y+u.h+v.y)/2;u.h=Math.max(2,mid-gap/2-u.y);v.h=Math.max(2,v.y+v.h-(mid+gap/2));v.y=mid+gap/2;u.node.setAttribute('height',String(u.h));v.node.setAttribute('y',String(v.y));v.node.setAttribute('height',String(v.h));}}
      slot.inner.append(layer);
    }
  }
  dragText(drag,event){
    const caret=this.doc.caretPositionFromPoint?.(event.clientX,event.clientY),hit=caret?null:this.doc.caretRangeFromPoint?.(event.clientX,event.clientY),node=caret?.offsetNode||hit?.startContainer,offset=caret?.offset??hit?.startOffset;
    if(node?.nodeType!==3||!node.parentElement.closest('.textLayer'))return null;
    const index=this.reader.searchCache().get(),entry=index.nodes.find(item=>item.node===node);if(!entry)return null;
    const start=entry.start+offset,end=Math.min(start+drag.annotation.textAnchor.quote.length,index.text.length),range=rangeFromOffsets(this.doc,start,end,index);if(!range)return null;
    const rects=this.captureRects(range);if(!rects.length)return null;return {...drag.annotation,textAnchor:selectionAnchor(this.doc,range,index),pdfPage:rects[0].page,pdfRects:rects};
  }
  previewText(a,layer){const origin=this.reader.layerOrigin();for(const b of a.pdfRects||[]){const box=this.slots.get(b.page)?.node.getBoundingClientRect();if(!box)continue;const x=box.left-origin.left+b.x*box.width,y=box.top-origin.top+b.y*box.height,w=b.w*box.width,h=b.h*box.height;layer.append(a.type==='highlight'?svg(this.doc,'rect',{x,y,width:w,height:h,fill:a.color,opacity:a.opacity}):svg(this.doc,'path',{d:`M${x} ${y+h*(a.type==='strike'?.55:.88)}h${w}`,stroke:a.color,'stroke-width':a.width,fill:'none'}));}}
  bookmarkLocation(){
    const pdfPosition=this.position(),slot=this.slots.get(pdfPosition.page),index=slot?.text?textIndex(this.doc,slot.text):null;
    if(!index?.nodes.length)return {pdfPosition};
    const line=index.nodes.find(item=>item.node.parentElement.getBoundingClientRect().bottom>=8)||index.nodes.at(-1),quote=index.text.slice(line.start,Math.min(index.text.length,line.start+120)),rect=line.node.parentElement.getBoundingClientRect(),pageBox=slot.node.getBoundingClientRect();
    return {pdfPosition,textAnchor:{start:line.start,end:line.start+quote.length,quote,prefix:index.text.slice(Math.max(0,line.start-40),line.start),suffix:index.text.slice(line.start+quote.length,line.start+quote.length+40)},textPoint:0,pdfQuoteOffset:pdfPosition.y-(rect.top-pageBox.top)/pageBox.height};
  }
  async migrate({annotations=[],bookmarks=[],outlineEdits=[],onProgress=()=>{}}){
    const result={annotations:[],bookmarks:[],outlineEdits:[],oldSections:new Map(),report:{same:0,changed:0,deleted:[],unplaceable:[],unchecked:[]},bookmarkReport:{same:0,changed:0,approximate:0,deleted:[],unplaceable:[],unchecked:[]},outlineReport:{same:0,changed:0,deleted:[],unplaceable:[],unchecked:[]}},signal=new AbortController().signal;
    const work=[...annotations.map(item=>({item,field:'annotations',report:result.report})),...bookmarks.map(item=>({item,field:'bookmarks',report:result.bookmarkReport}))];let done=0,total=work.length+outlineEdits.length;
    for(const {item,field,report}of work){
      if(this.disposed)throw new DOMException(t('새 판 확인이 취소되었습니다.'),'AbortError');
      const anchor=item.textAnchor||{quote:item.anchorTarget?.quote||''},quote=anchor.quote?.trim();
      if(!quote){report.unplaceable.push(item);onProgress(++done,total,'search');continue;}
      let progress;await this.searchEngine.run(quote,1,signal,p=>{progress=p;},{limit:2000,deferGeometry:true});
      const candidates=progress?.matches||[];let found=candidates.length===1?candidates[0]:null;
      if(!found&&candidates.length>1&&!progress?.limited){
        const suffix=(a,b)=>{let n=0;while(n<a.length&&n<b.length&&a[a.length-1-n]===b[b.length-1-n])n++;return n;},prefix=(a,b)=>{let n=0;while(n<a.length&&n<b.length&&a[n]===b[n])n++;return n;};
        const ranked=candidates.map(match=>({match,score:suffix(match.before,anchor.prefix||'')+prefix(match.after,anchor.suffix||'')})).sort((a,b)=>b.score-a.score);if(ranked[0].score>0&&ranked[0].score>ranked[1].score)found=ranked[0].match;
      }
      if(!found){report.unplaceable.push(item);onProgress(++done,total,'search');continue;}
      const [located]=await this.searchEngine.locate([found],signal),rects=located?.rects;if(!rects?.length){report.unplaceable.push(item);onProgress(++done,total,'search');continue;}
      const next=structuredClone(item);delete next.section;delete next.heading;delete next.editionPosition;
      if(field==='bookmarks'){next.pdfPosition={page:found.page,y:clamp(rects[0].y+(item.pdfQuoteOffset||0),0,1)};next.top=this.tops[found.page-1]+this.size(found.page).height*next.pdfPosition.y;next.left=0;}
      else if(TEXT_TOOLS.includes(next.type)){next.pdfRects=rects.map(rect=>({...rect,page:found.page}));next.pdfPage=found.page;next.textAnchor={start:found.start,end:found.end,quote:found.text,prefix:found.before.slice(-40),suffix:found.after.slice(0,40)};}
      else{next.anchor='n'+found.page;next.pdfPage=found.page;next.anchorTarget={tag:'section',id:'pdf-page-'+found.page,rootId:'',section:'',quote:'',path:[]};if(item.textAnchor&&['note','text'].includes(item.type))next.points=[{x:rects[0].x,y:rects[0].y}];delete next.penBasis;}
      result[field].push(next);report.same++;onProgress(++done,total,'search');
    }
    for(const edit of outlineEdits){
      if(this.disposed)throw new DOMException(t('새 판 확인이 취소되었습니다.'),'AbortError');
      const entries=this.entries||[];
      let matched=entries.find((e,i)=>edit.originalTitle&&e.originalTitle===edit.originalTitle&&edit.index===i)
        ||entries.find(e=>edit.originalTitle&&e.originalTitle===edit.originalTitle&&(edit.level==null||e.level===edit.level))
        ||entries.find(e=>edit.originalTitle&&e.originalTitle===edit.originalTitle),status=matched?'same':'changed';
      if(!matched){
        const quote=(edit.textAnchor?.quote||edit.pdfQuote||(!/^\d+쪽$/.test(edit.originalTitle||'')?edit.originalTitle:'')||'').trim();
        if(quote){
          let progress;await this.searchEngine.run(quote,1,signal,p=>{progress=p;},{limit:2000,deferGeometry:true});
          const found=progress?.matches?.[0];
          if(found)matched=entries.find(e=>e.page===found.page&&(edit.level==null||e.level===edit.level))||entries.find(e=>e.page===found.page);
        }
      }
      if(!matched&&edit.index!=null&&entries[edit.index]&&/^\d+쪽$/.test(edit.originalTitle||'')){matched=entries[edit.index];status='same';}
      if(!matched){result.outlineReport.deleted.push(edit);onProgress(++done,total,'search');continue;}
      const next=structuredClone(edit);next.originalTitle=matched.originalTitle;next.index=entries.indexOf(matched);next.level=matched.level;next.pdfPosition={page:matched.page,y:edit.pdfPosition?.y||0};next.sourceKind='pdf';
      result.outlineEdits.push(next);result.outlineReport[status]++;onProgress(++done,total,'search');
    }
    return result;
  }
  async jumpAnnotation(a){const page=a.pdfPage||a.pdfRects?.[0]?.page||Number(/^n(\d+)$/.exec(a.anchor||'')?.[1]);if(!page)return false;const y=a.pdfRects?.[0]?.y??a.points?.[0]?.y??0;if(!await this.go(page,Math.max(0,y-.25)))return false;this.reader.selectedId=a.id;return true;}
  path(page){const stack=[];for(const item of this.entries){if(item.page>page)continue;while(stack.length&&stack.at(-1).level>=item.level)stack.pop();stack.push({id:item.node.id||'pdf-page-'+item.page,title:item.title,level:item.level,order:item.page,kind:'heading'});}if(stack.at(-1)?.title!==page+'쪽')stack.push({id:'pdf-page-'+page,title:page+'쪽',order:page,kind:'section'});return stack;}
  annotationPage(a){return a.pdfPage||a.pdfRects?.[0]?.page||Number(/^n(\d+)$/.exec(a.anchor||'')?.[1])||1;}
  tree(field){const r=this.reader;return r.locationTree(r.metadata[field],field,item=>this.path(field==='bookmarks'?item.pdfPosition?.page||1:this.annotationPage(item)));}
  contexts(){return new Map(this.reader.metadata.annotations.map(a=>{const path=this.path(this.annotationPage(a));return [a.id,{quote:a.textAnchor?.quote||'',heading:path.map(p=>p.title).join(' › '),path}];}));}
  async search(query,move,isCurrent){
    this.searchAbort?.abort();this.searchAbort=new AbortController();const signal=this.searchAbort.signal,r=this.reader;const generation=++this.searchGeneration;r.searchQuery=query;r.searchPosition=-1;r.searchResults=[];this.clearSearch();
    if(!query.trim()){r.callbacks.onSearchChange?.(r);return [];}
    const matches=[];
    for(const slot of [...this.slots.values()].sort((a,b)=>a.page-b.page)){await slot.ready;if(this.disposed||signal.aborted||!isCurrent())return null;if(slot.content)matches.push(...findPdfPageMatches(indexPdfSearchPage(slot.content,slot.viewport),query,slot.page,2000-matches.length));if(matches.length>=2000)break;}
    if(this.disposed||signal.aborted||generation!==this.searchGeneration||!isCurrent())return null;
    r.searchResults=matches.map(match=>({...match,quote:pageTitle(match.page)+' · '+match.before+match.text+match.after}));
    if(move&&r.searchResults.length)await this.nextSearch(1);else r.callbacks.onSearchChange?.(r);return r.searchResults;
  }
  clearSearch(){for(const node of this.doc.querySelectorAll('[data-librememo-pdf-search]'))node.remove();}
  async searchWhole(query,isCurrent,onProgress=()=>{}){
    this.wholeAbort?.abort();this.wholeAbort=new AbortController();const signal=this.wholeAbort.signal;let progress;
    if(!query.trim())return [];
    await this.searchEngine.run(query,this.pageAt(),signal,value=>{progress=value;if(isCurrent())onProgress(value);},{deferGeometry:true});
    if(this.disposed||signal.aborted||!isCurrent())return null;
    if(progress?.errors)this.reader.callbacks.onNotice?.(t('{n}쪽의 글자를 읽지 못했습니다.',{n:progress.errors}));
    if(progress?.limited)this.reader.callbacks.onNotice?.(t('검색 결과가 2,000개를 넘었습니다. 검색어를 더 구체적으로 입력하세요.'));
    return (progress?.matches||[]).map(match=>({...match,quote:pageTitle(match.page)+' · '+match.before+match.text+match.after}));
  }
  async jumpWhole(match){
    const signal=this.wholeAbort?.signal||new AbortController().signal,generation=this.wholeAbort;if(!await this.go(match.page))return false;const jump=this.jumpVersion;if(this.disposed||signal.aborted||generation!==this.wholeAbort)return false;
    const [located]=await this.searchEngine.locate([match],signal);if(this.disposed||signal.aborted||generation!==this.wholeAbort||jump!==this.jumpVersion)return false;
    for(const old of this.doc.querySelectorAll('[data-librememo-pdf-book-search]'))old.remove();
    const slot=this.slots.get(match.page),size=this.size(match.page),layer=svg(this.doc,'svg',{class:'librememo-pdf-marks',viewBox:'0 0 '+size.width+' '+size.height,'data-librememo-ui':'','data-librememo-pdf-book-search':''});
    for(const b of located?.rects||[])layer.append(svg(this.doc,'rect',{x:b.x*size.width,y:b.y*size.height,width:b.w*size.width,height:b.h*size.height,fill:'#f0a85b80',stroke:'#df9057','stroke-width':1,'pointer-events':'none'}));slot.inner.append(layer);if(located?.rects?.length)this.seek(match.page,Math.max(0,located.rects[0].y-.3));return true;
  }
  async nextSearch(direction){
    const r=this.reader;if(!r.searchResults.length)return false;const position=clamp(r.searchPosition+direction,0,r.searchResults.length-1);if(position===r.searchPosition)return false;r.searchPosition=position;r.callbacks.onSearchChange?.(r);
    const match=r.searchResults[position],generation=this.searchGeneration;if(!await this.go(match.page,0))return false;const jump=this.jumpVersion;if(this.disposed||generation!==this.searchGeneration||r.searchPosition!==position)return false;
    const located=await this.searchEngine.locate([match],this.searchAbort.signal);if(this.disposed||generation!==this.searchGeneration||r.searchPosition!==position||jump!==this.jumpVersion)return false;const rects=located[0]?.rects||[];this.clearSearch();const slot=this.slots.get(match.page),size=this.size(match.page);
    const layer=svg(this.doc,'svg',{class:'librememo-pdf-marks',viewBox:'0 0 '+size.width+' '+size.height,'data-librememo-ui':'','data-librememo-pdf-search':''});for(const b of rects)layer.append(svg(this.doc,'rect',{x:b.x*size.width,y:b.y*size.height,width:b.w*size.width,height:b.h*size.height,fill:'#f0a85b80',stroke:'#df9057','stroke-width':1,'pointer-events':'none'}));slot.inner.append(layer);if(rects.length)this.seek(match.page,Math.max(0,rects[0].y-.3));return true;
  }
  setSpeechRoot(page){const slot=this.slots.get(page);if(!slot?.text)return;this.speechRoot?.removeAttribute('data-tts-root');this.speechRoot=slot.text;this.speechRoot.setAttribute('data-tts-root','');}
  async prepareSpeech(){
    const page=this.pageAt();await this.ensure(page);if(page<this.count)await this.ensure(page+1);if(this.disposed)return false;
    // After following a sentence the viewport can start in the preceding
    // page's bottom margin. Choose the first visible text, not that blank page.
    const bottom=this.reader.viewport.clientHeight/this.reader.zoom;
    const visible=[...this.slots.values()].filter(slot=>slot.page>=page&&slot.text).sort((a,b)=>a.page-b.page).find(slot=>[...slot.text.querySelectorAll('[data-pdf-text]')].some(span=>{if(!span.textContent.trim())return false;const rect=span.getBoundingClientRect();return rect.bottom>1&&(rect.top+rect.bottom)*.5>=-1&&rect.top<bottom;}));
    this.setSpeechRoot(visible?.page||page);return !!this.speechRoot?.textContent.trim();
  }
  async nextSpeechPage(isCurrent=()=>true){let page=Number(this.speechRoot?.closest('[data-pdf-page]')?.dataset.pdfPage)||this.pageAt();while(page<this.count&&!this.disposed&&isCurrent()){page++;await this.ensure(page);if(!isCurrent()||this.disposed)return false;await this.go(page);this.setSpeechRoot(page);if(this.speechRoot?.textContent.trim())return true;}return false;}
  exportHTML(metadata){return exportPDFHTML(this.source,metadata);}
  dispose(){this.disposed=true;this.jumpVersion++;this.searchGeneration++;this.searchAbort?.abort();this.wholeAbort?.abort();this.searchEngine?.clear();(this.appWindow||this.reader.host.ownerDocument.defaultView).cancelAnimationFrame(this.frame);this.doc.defaultView.removeEventListener('scroll',this.onScroll);this.reader.viewport.removeEventListener('scroll',this.onScroll);this.appWindow?.removeEventListener('resize',this.onResolutionChange);this.appWindow?.clearInterval(this.densityTimer);this.pixelRatioQuery?.removeEventListener('change',this.onResolutionChange);this.visibilityObserver?.disconnect();for(const slot of this.slots.values()){slot.controller.abort();slot.textLayer?.cancel();this.clearDetail(slot);slot.image.dispose();}this.slots.clear();void this.loading?.destroy().catch(()=>{});}
}

const PDF_STYLE=`
html,body{margin:0;padding:0;min-height:100%;background:var(--librememo-reader-panel,#f6f8fa);color:var(--librememo-reader-ink,#1f2328);font:16px system-ui;overflow-anchor:none!important}
#librememo-pdf-pages{position:relative;margin:0;padding:0;overflow:hidden}
.librememo-pdf-page{position:absolute;left:0;margin:0;padding:0;background:white;contain:layout style;overflow:hidden;box-shadow:0 1px 3px #0002}
.librememo-pdf-page-inner{position:relative;transform-origin:0 0}
.librememo-pdf-detail{position:absolute;left:0;top:0;z-index:1;pointer-events:none}
.librememo-pdf-link{position:absolute;z-index:4;background:transparent;cursor:pointer}.librememo-pdf-link:hover{background:#6f9eff18}.librememo-pdf-link:focus-visible{outline:2px solid #557bba}
.librememo-pdf-marks{position:absolute;inset:0;width:100%;height:100%;z-index:3;pointer-events:none;overflow:visible}
html[data-librememo-picking] [data-librememo-pdf-mark]{cursor:pointer!important}html:not([data-librememo-picking]) [data-librememo-pdf-mark],html:not([data-librememo-picking]) [data-librememo-pdf-mark] *{pointer-events:none!important}
html[data-librememo-moving] .librememo-pdf-marks *{pointer-events:none!important}
.textLayer{position:absolute;inset:0;text-align:initial;line-height:1;text-size-adjust:none;forced-color-adjust:none;transform-origin:0 0;caret-color:CanvasText;z-index:2;--min-font-size:1;--text-scale-factor:calc(var(--total-scale-factor) * var(--min-font-size));--min-font-size-inv:calc(1 / var(--min-font-size))}
.textLayer :is(span,br){color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0 0}
.textLayer> :not(.markedContent),.textLayer .markedContent span:not(.markedContent){z-index:1;--font-height:0;--scale-x:1;--rotate:0deg;font-size:calc(var(--text-scale-factor) * var(--font-height));transform:rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv))}
.textLayer .markedContent{display:contents}.textLayer span[role=img]{user-select:none;cursor:default}
.textLayer ::selection{background:#6e9fe877}.textLayer br::selection{background:transparent}
`;
