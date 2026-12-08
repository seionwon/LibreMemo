import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {DOMParser} from 'linkedom';
import {$, $$, icon, escapeHTML,sidebarWidthAction,isSecurityWarning,splitOutlinePrefix,formatOutlineTitle} from '../public/src/utils.js';
import {Reader} from '../public/src/reader.js';
import {addBookSearchField} from '../public/src/book-search-field.js';
import {renderAnnotationReview, annotationExpansion} from '../public/src/annotation-review.js';
import {namedHighlightColors} from '../public/src/highlight-color-names.js';
import {isVideoNote} from '../public/src/youtube-notes.js';
import {ANNOTATION_LABELS} from '../public/src/model.js';
import {documentFor,installDOM} from './dom.mjs';
import {textIndex,serializeHTML,parseHTML,formatBookVolumeSummary,normalizeBookSearchEmptyMessage} from '../public/src/document.js';
import {t,locale,useLanguage,loadLanguage,language} from '../public/src/i18n.js';

const source=await readFile(new URL('../public/src/app.js',import.meta.url),'utf8');
const sidebarCode=source.slice(source.indexOf('function closeSidebar('),source.indexOf('function annotationDialog('));

function sidebar() {
  const doc=new DOMParser().parseFromString('<html><body><section id="workspace"></section><aside id="sidebar" hidden></aside></body></html>','text/html');
  const calls={search:[],next:[],headings:[],annotations:[],saved:0,sizes:[],errors:[]},timers=new Map();let timerId=0;
  const r={zoom:2,metadata:{bookmarks:[{id:'b1',title:'읽던 곳',top:240,left:12}],annotations:[{id:'a1',type:'note',color:'#334155',text:'남겨 둔 메모'}]},
    outline:()=>[{node:'heading-1',level:1,title:'첫 번째 절'}],jump:node=>calls.headings.push(node),jumpAnnotation:id=>calls.annotations.push(id),jumpBookmark(id){const mark=this.metadata.bookmarks.find(m=>m.id===id);this.scrollTop=mark.top*this.zoom;this.scrollLeft=mark.left*this.zoom;},
    search(query){this.searchQuery=query;calls.search.push(query);this.searchResults=query?[{quote:'찾은 문장: '+query}]:[];this.searchPosition=this.searchResults.length?0:-1;return this.searchResults;},nextSearch(direction){calls.next.push(direction);if(this.searchResults?.length)this.searchPosition=Math.max(0,Math.min(this.searchResults.length-1,this.searchPosition+direction));}};
  let current=r;
  const context=vm.createContext({t,locale,addBookSearchField,ANNOTATION_LABELS,isVideoNote,renderAnnotationReview,annotationExpansion,namedHighlightColors,sidebarWidthAction,isSecurityWarning,formatOutlineTitle,document:doc,$:(selector,root=doc)=>$(selector,root),$$:(selector,root=doc)=>$$(selector,root),icon,esc:escapeHTML,
    reader:()=>current,active:()=>({queue:{schedule(){calls.saved++;}}}),closePopover(){},toolAction(){},innerWidth:1280,window:doc.createElement('div'),preferences:{sidebarWidth:300},changePreferences(patch){Object.assign(context.preferences,patch);calls.sizes.push(patch.sidebarWidth);context.applyAppSidebarWidth();},
    getComputedStyle:()=>({getPropertyValue:()=>''}),showError:error=>calls.errors.push(error.message),
    setTimeout(fn){const id=++timerId;timers.set(id,fn);return id;},clearTimeout(id){timers.delete(id);}});
  // All sidebar interactions use the app's real renderer and handlers.
  vm.runInContext('var sidebarMode="",readerFocused=false;\n'+sidebarCode,context);
  return {doc,r,calls,timers,context,open:mode=>context.renderSidebar(mode),
    choose:mode=>doc.querySelector(`[data-sidebar-view="${mode}"]`).onclick(),
    flush(){for(const [id,fn] of [...timers]){timers.delete(id);fn();}},setReader:reader=>current=reader};
}

function resizePointer(a){
  const handle=a.doc.querySelector('#sidebar-resizer');let captured=false;
  handle.setPointerCapture=()=>{captured=true;};handle.hasPointerCapture=()=>captured;handle.releasePointerCapture=()=>{captured=false;};
  const event=(type,x,pointerId=1,target=a.doc,extra={})=>{const e=a.doc.createEvent('Event');e.initEvent(type,true,true);Object.assign(e,{button:0,clientX:x,pointerId,pointerType:'mouse',...extra});target.dispatchEvent(e);};
  handle.onpointerdown({button:0,pointerId:1,clientX:300,preventDefault(){},stopPropagation(){}});
  return {handle,event,get captured(){return captured;}};
}
test('ordinary document outlines preserve heading hierarchy, fold on re-click and retain expansion per document',()=>{
  const a=sidebar();a.r.outline=()=>[{node:'h1',level:1,title:'첫 장'},{node:'h2',level:2,title:'첫 절'},{node:'h3',level:3,title:'<작은 절>'},{node:'h4',level:1,title:'둘째 장'}];a.open('outline');
  const panel=a.doc.querySelector('#sidebar');assert.equal(panel.querySelectorAll('[data-outline-group]').length,2);
  assert.equal(panel.querySelector('[data-outline-group="0"] [data-outline-group="1"] [data-heading="2"]').textContent,'<작은 절>');
  assert.equal(panel.querySelectorAll('[data-outline-group][open]').length,0);a.choose('outline');assert.equal(panel.querySelectorAll('[data-outline-group][open]').length,0);
  a.choose('search');a.choose('outline');assert.equal(panel.querySelectorAll('[data-outline-group][open]').length,0);
  let group=panel.querySelector('[data-outline-group="0"]');group.open=true;group.setAttribute('open','');group.ontoggle();panel.querySelector('[data-heading="0"]').onclick();assert.equal(group.open,false);panel.querySelector('[data-heading="0"]').onclick();assert.equal(group.open,true);assert.deepEqual(a.calls.headings,['h1','h1']);
  a.choose('bookmarks');a.choose('outline');assert.equal(panel.querySelector('[data-outline-group="0"]').hasAttribute('open'),true);assert.equal(panel.querySelector('[data-outline-group="1"]').hasAttribute('open'),false);
  const other={...a.r,outlineTreeOpen:new Map(),outlineAllCollapsed:false};a.setReader(other);a.open('outline');assert.equal(panel.querySelectorAll('[data-outline-group][open]').length,0);
  a.setReader(a.r);a.open('outline');assert.equal(panel.querySelectorAll('[data-outline-group][open]').length,1);assert.equal(panel.querySelector('script,img'),null);assert.equal(a.calls.saved,0);
});
test('source and common sidebar keys share bounds, step sizes, minimum strip, restore and reset behavior',()=>{
  assert.equal(sidebarWidthAction('ArrowRight',300),316);assert.equal(sidebarWidthAction('ArrowLeft',316,{shiftKey:true}),276);
  assert.equal(sidebarWidthAction('Home',276),8);assert.equal(sidebarWidthAction('ArrowRight',8,{expanded:276}),276);
  assert.equal(sidebarWidthAction(' ',276),8);assert.equal(sidebarWidthAction(' ',8,{expanded:276}),276);
  assert.equal(sidebarWidthAction('End',300,{max:280}),280);assert.equal(sidebarWidthAction('Enter',280,{max:280}),300);assert.equal(sidebarWidthAction('Escape',300),null);
});
test('shared sidebar resize previews width, saves once and keeps its search input and document data',()=>{
  const a=sidebar();a.open('search');const panel=a.doc.querySelector('#sidebar'),input=a.doc.querySelector('#document-search'),metadata=structuredClone(a.r.metadata),p=resizePointer(a);
  input.value='보존할 검색어';input.oninput();p.event('pointermove',460);assert.equal(a.doc.documentElement.style.getPropertyValue('--app-sidebar-width'),'460px');assert.equal(p.handle.getAttribute('aria-valuenow'),'460');assert.equal(p.captured,true);assert.deepEqual(a.calls.sizes,[]);assert.strictEqual(a.doc.querySelector('#document-search'),input);assert.equal(input.value,'보존할 검색어');
  p.event('pointerup',460);assert.deepEqual(a.calls.sizes,[460]);assert.equal(a.context.preferences.sidebarWidth,460);assert.equal(p.captured,false);assert.equal(panel.sidebarResize,null);assert.equal(a.doc.documentElement.hasAttribute('data-app-sidebar-resizing'),false);assert.deepEqual(a.r.metadata,metadata);assert.equal(a.calls.saved,0);
  p.event('pointermove',520);assert.equal(a.doc.documentElement.style.getPropertyValue('--app-sidebar-width'),'460px');a.choose('annotations');assert.strictEqual(a.doc.querySelector('#sidebar-resizer'),p.handle);a.context.closeSidebar({clearSearch:false});a.open('search');assert.equal(a.doc.documentElement.style.getPropertyValue('--app-sidebar-width'),'460px');assert.equal(a.doc.querySelector('#document-search').value,'보존할 검색어');
});
test('Escape, pointer cancellation, blur, lost capture, view changes and close roll back a preview without saving',()=>{
  for(const action of ['escape','cancel','blur','capture','view','close']){
    const a=sidebar();a.open('search');const p=resizePointer(a);p.event('pointermove',430);
    if(action==='escape')p.handle.onkeydown({key:'Escape',preventDefault(){},stopPropagation(){}});
    if(action==='cancel')p.event('pointercancel',430);
    if(action==='blur')p.event('blur',430,undefined,a.context.window,{pointerId:undefined});
    if(action==='capture')p.event('lostpointercapture',430,1,p.handle);
    if(action==='view')a.choose('bookmarks');
    if(action==='close')a.context.closeSidebar();
    assert.equal(a.doc.documentElement.style.getPropertyValue('--app-sidebar-width'),'300px',action);assert.deepEqual(a.calls.sizes,[],action);assert.equal(a.doc.querySelector('#sidebar').sidebarResize,null,action);assert.equal(p.captured,false,action);p.event('pointermove',500);assert.equal(a.doc.documentElement.style.getPropertyValue('--app-sidebar-width'),'300px',action);
  }
});
test('sidebar keyboard controls and double click preserve bounds and reset the portable default',()=>{
  const a=sidebar();a.open('search');const h=a.doc.querySelector('#sidebar-resizer'),key=(key,shiftKey=false)=>h.onkeydown({key,shiftKey,preventDefault(){},stopPropagation(){}});
  assert.equal(h.getAttribute('role'),'separator');assert.equal(h.getAttribute('aria-orientation'),'vertical');assert.equal(h.getAttribute('tabindex'),'0');assert.equal(h.getAttribute('aria-valuemin'),'8');key('ArrowRight');assert.equal(a.context.preferences.sidebarWidth,316);key('ArrowLeft',true);assert.equal(a.context.preferences.sidebarWidth,276);key('Home');assert.equal(a.context.preferences.sidebarWidth,8);assert.equal(a.doc.querySelector('#sidebar').hasAttribute('data-app-sidebar-strip'),true);key('ArrowLeft');assert.equal(a.context.preferences.sidebarWidth,8);key('ArrowRight');assert.equal(a.context.preferences.sidebarWidth,276);assert.equal(a.doc.querySelector('#sidebar').hasAttribute('data-app-sidebar-strip'),false);key('End');assert.equal(a.context.preferences.sidebarWidth,640);key('Enter');assert.equal(a.context.preferences.sidebarWidth,300);key('ArrowRight');h.ondblclick({preventDefault(){},stopPropagation(){}});assert.equal(a.context.preferences.sidebarWidth,300);assert.equal(h.getAttribute('aria-valuenow'),'300');
});
test('responsive clamping leaves reading space without overwriting a wider saved sidebar preference',()=>{
  const a=sidebar();a.context.preferences.sidebarWidth=600;a.open('search');const h=a.doc.querySelector('#sidebar-resizer');
  for(const [viewport,width] of [[1280,600],[800,560],[721,481],[720,600],[390,350],[320,280],[1280,600]]){a.context.innerWidth=viewport;assert.equal(a.context.applyAppSidebarWidth(),width);assert.equal(h.getAttribute('aria-valuenow'),String(width));assert.equal(a.context.preferences.sidebarWidth,600);}
  assert.deepEqual(a.calls.sizes,[]);
});
test('a sidebar preference write failure restores the saved width and reports the storage error',()=>{
  const a=sidebar();a.open('search');const p=resizePointer(a);a.context.changePreferences=()=>{throw Error('저장 공간 오류');};p.event('pointermove',440);p.event('pointerup',440);assert.equal(a.doc.documentElement.style.getPropertyValue('--app-sidebar-width'),'300px');assert.equal(a.context.preferences.sidebarWidth,300);assert.equal(a.doc.querySelector('#sidebar').sidebarResize,null);assert.equal(p.captured,false);assert.deepEqual(a.calls.errors,['저장 공간 오류']);assert.equal(a.calls.saved,0);
});

test('sidebar switches four icon-only views with tooltip labels and total counts without changing document data',()=>{
  const a=sidebar(),before=structuredClone(a.r.metadata);a.open('outline');
  assert.equal(a.doc.querySelector('#sidebar').hidden,false);
  assert.deepEqual([...a.doc.querySelectorAll('[data-sidebar-view]')].map(button=>button.textContent),['','','1','1']);
  assert.deepEqual([...a.doc.querySelectorAll('[data-sidebar-view]')].map(button=>button.getAttribute('aria-label')),['목차','검색','주석 · 전체 1개','북마크 · 전체 1개']);
  assert.equal(a.doc.querySelectorAll('.sidebar-bookmarks,.sidebar-heading').length,0);
  a.doc.querySelector('[data-heading]').onclick();assert.deepEqual(a.calls.headings,['heading-1']);
  const button=a.doc.querySelector('[data-sidebar-view=search]');a.choose('search');
  const input=a.doc.querySelector('#document-search');assert.equal(input.getAttribute('placeholder'),'불러온 부분에서 찾기');assert.equal(input.getAttribute('aria-label'),'불러온 부분 검색어');assert.equal(a.doc.querySelector('#sidebar-title').textContent,'검색');input.value='기억';input.oninput();a.flush();
  assert.equal(a.doc.querySelector('#search-count').textContent,'1 / 1개 결과');
  a.doc.querySelector('[data-search-index]').onclick();assert.deepEqual(a.calls.next,[1]);
  const clear=a.doc.querySelector('#search-clear');assert.equal(clear.hidden,false);assert.equal(clear.getAttribute('aria-label'),'불러온 부분 검색어 지우기');let focused=0;input.focus=()=>focused++;
  clear.onclick();assert.equal(input.value,'');assert.equal(a.r.sidebarSearchQuery,'');assert.equal(a.r.searchQuery,'');assert.equal(clear.hidden,true);assert.equal(focused,1);assert.equal(a.doc.querySelector('[data-search-index]'),null);assert.equal(a.doc.querySelector('#search-count').textContent,'검색어를 입력하세요.');assert.equal(a.doc.querySelector('#search-prev').disabled,true);assert.equal(a.doc.querySelector('#search-next').disabled,true);
  a.choose('annotations');assert.equal(a.doc.querySelector('#sidebar-title').textContent,'주석');a.doc.querySelector('[data-annotation]').onclick();assert.deepEqual(a.calls.annotations,['a1']);
  assert.equal(a.doc.querySelector('[data-sidebar-view=annotations]').getAttribute('aria-pressed'),'true');
  assert.equal(a.doc.querySelectorAll('[data-sidebar-view][aria-pressed=true]').length,1);
  a.choose('bookmarks');a.doc.querySelector('[data-bookmark]').onclick();
  assert.equal(a.r.scrollTop,480);assert.equal(a.r.scrollLeft,24);
  assert.deepEqual(a.r.metadata,before);assert.equal(a.calls.saved,0);
  assert.strictEqual(a.doc.querySelector('[data-sidebar-view=search]'),button);
});

function collapsibleSidebar(){
  installDOM();const a=sidebar(),doc=documentFor('<html><head></head><body><nav id="reader-nav"><h2>목차</h2><div id="reader-tree"><details id="part" open><summary>1부</summary><details id="chapter" open><summary>1.1장</summary><a href="#body">첫 절</a></details></details><details id="other"><summary>2부</summary><a href="#body">다른 절</a></details></div></nav><main><h1 id="body">본문</h1><details id="body-detail" open><summary>본문 설명</summary><p>본문은 그대로 둡니다.</p></details></main></body></html>');
  Object.setPrototypeOf(a.r,Reader.prototype);a.r.doc=doc;a.r.tocResize={sidebar:doc.querySelector('nav')};a.r.callbacks={onSidebarView:(mode,panel,documentReader)=>a.context.renderSidebar(mode,{panel,embedded:true,documentReader})};a.r.setupDocumentSidebar();
  return {...a,doc,tree:doc.querySelector('#reader-tree'),choose:mode=>a.r.documentSidebarUI.querySelector(`[data-sidebar-view="${mode}"]`).onclick()};
}

test('compact book sidebar opens through shared search and reopens after its common close button',()=>{
  const a=collapsibleSidebar(),before=structuredClone(a.r.metadata);a.doc.documentElement.setAttribute('data-librememo-compact-ui','');
  const menu=a.doc.createElement('button');menu.id='reader-menu';menu.setAttribute('aria-expanded','false');a.doc.body.prepend(menu);
  a.r.showDocumentSidebarView('search');assert.equal(a.doc.body.classList.contains('toc-open'),true);assert.equal(menu.getAttribute('aria-expanded'),'true');
  a.r.applyTocWidth=width=>{a.r.tocStrip=width<48;};a.r.syncAfterTocResize=()=>{};a.r.updateReadingControls=()=>{};
  a.r.documentSidebarUI.querySelector('[data-sidebar-close]').onclick();assert.equal(a.doc.body.classList.contains('toc-open'),false);assert.equal(menu.getAttribute('aria-expanded'),'false');
  a.r.toggleDocumentSidebar(true);assert.equal(a.doc.body.classList.contains('toc-open'),true);assert.equal(a.r.documentSidebarMode,'search');assert.equal(menu.getAttribute('aria-expanded'),'true');
  a.r.showDocumentSidebarView('bookmarks');a.doc.body.classList.remove('toc-open');a.r.refreshDocumentSidebar();assert.equal(a.doc.body.classList.contains('toc-open'),false,'background count refresh does not reopen a source drawer');
  assert.deepEqual(a.r.metadata,before);
});

test('reselecting the active outline collapses every source TOC level but not body or annotation disclosures',()=>{
  const a=collapsibleSidebar(),before=structuredClone(a.r.metadata),tree=a.tree,link=tree.querySelector('a');let clicked=0;link.onclick=()=>clicked++;
  const ui=a.doc.createElement('details');ui.setAttribute('open','');ui.innerHTML='<summary>앱 주석 그룹</summary>';a.r.documentSidebarUI.append(ui);
  a.choose('outline');assert.equal(tree.querySelectorAll('details[open]').length,0);assert.equal(a.doc.querySelector('#body-detail').hasAttribute('open'),true);assert.equal(ui.hasAttribute('open'),true);
  assert.strictEqual(a.doc.querySelector('#reader-tree'),tree);link.onclick();assert.equal(clicked,1);assert.deepEqual(a.r.metadata,before);
  a.choose('outline');assert.equal(tree.querySelectorAll('details[open]').length,0);assert.equal(a.r.documentSidebarMode,'outline');
});

test('returning from search, annotations or bookmarks preserves TOC expansion until outline is clicked again',()=>{
  const a=collapsibleSidebar();
  for(const mode of ['search','annotations','bookmarks']){
    for(const group of a.tree.querySelectorAll('details'))group.setAttribute('open','');a.r.tocResize.sidebar.scrollTop=37;
    a.choose(mode);a.choose('outline');assert.equal(a.tree.querySelectorAll('details[open]').length,3,mode);assert.equal(a.r.tocResize.sidebar.scrollTop,37);
    a.choose('outline');assert.equal(a.tree.querySelectorAll('details[open]').length,0,mode);
  }
});

test('native TOC starts folded once and preserves user expansion on automatic rendering and restore',()=>{
  const a=collapsibleSidebar();assert.equal(a.tree.querySelectorAll('details[open]').length,0);
  for(const id of ['part','chapter']){const group=a.doc.getElementById(id);group.open=true;group.setAttribute('open','');}
  a.r.setupDocumentSidebar();a.r.showDocumentSidebarView('outline');a.r.refreshDocumentSidebar();assert.equal(a.tree.querySelectorAll('details[open]').length,2);
});

test('outline reselection uses the current shared-panel document, not the first renderer closure',()=>{
  const a=sidebar();let first=0,second=0;a.r.collapseDocumentToc=()=>first++;a.open('outline');a.choose('search');a.choose('outline');assert.equal(first,0);a.choose('outline');assert.equal(first,1);
  const other={...a.r,collapseDocumentToc:()=>second++};a.setReader(other);a.open('outline');a.choose('outline');assert.equal(first,1);assert.equal(second,1);
});

test('active outline collapse supports nested custom controlled groups without hiding the sidebar or breaking reopening',()=>{
  const a=collapsibleSidebar(),nav=a.doc.querySelector('nav');a.tree.innerHTML='<div class="toc-group"><button class="toc-toggle" aria-controls="part-items" aria-expanded="true">▼ 1부</button><ul id="part-items"><li><button class="toc-toggle" aria-controls="chapter-items" aria-expanded="true">▼ 1.1장</button><ul id="chapter-items"><li><a href="#body">첫 절</a></li></ul></li></ul></div>';
  const part=a.doc.querySelector('#part-items'),chapter=a.doc.querySelector('#chapter-items'),trigger=a.tree.querySelector('button');a.choose('outline');
  assert.equal(part.hidden,true);assert.equal(chapter.hidden,true);assert.equal(trigger.getAttribute('aria-expanded'),'false');assert.equal(nav.hidden,false);assert.equal(a.r.documentSidebarUI.hidden,false);assert.equal(a.tree.hidden,false);
  a.r.toggleTocSubContainer(trigger,part,true);assert.equal(part.hidden,false);assert.equal(trigger.getAttribute('aria-expanded'),'true');assert.equal(chapter.hidden,true);
});

test('TOC-less documents keep the common outline tab and expose search, annotations and bookmarks',()=>{
  const a=sidebar();a.r.doc={};a.r.outline=()=>[];a.r.metadata={annotations:[],bookmarks:[]};const before=structuredClone(a.r.metadata);
  a.context.restoreSidebar();const panel=a.doc.querySelector('#sidebar');assert.equal(panel.hidden,false);assert.equal(panel.sidebarMode,'outline');assert.equal(a.doc.querySelector('#workspace').hasAttribute('data-app-sidebar'),true);
  assert.deepEqual([...panel.querySelectorAll('[data-sidebar-view]')].filter(button=>!button.hidden).map(button=>button.dataset.sidebarView),['outline','search','annotations','bookmarks']);a.choose('search');
  assert.equal(a.doc.querySelector('#document-search').getAttribute('placeholder'),'불러온 부분에서 찾기');assert.equal(a.doc.querySelector('[data-sidebar-count=annotations]').textContent,'0');assert.equal(a.doc.querySelector('[data-sidebar-count=bookmarks]').textContent,'0');
  a.choose('annotations');assert.match(a.doc.querySelector('.panel-empty').textContent,/아직 주석/);a.choose('bookmarks');assert.match(a.doc.querySelector('.panel-empty').textContent,/저장한 북마크/);assert.ok(a.doc.querySelector('#add-bookmark'));assert.deepEqual(a.r.metadata,before);assert.equal(a.calls.saved,0);
});

test('documents with headings initially open the outline and retain the explicitly selected view on tab return',()=>{
  const a=sidebar();a.r.doc={};a.context.restoreSidebar();const panel=a.doc.querySelector('#sidebar');
  assert.equal(panel.sidebarMode,'outline');assert.equal(a.doc.querySelector('[data-sidebar-view=outline]').getAttribute('aria-pressed'),'true');assert.equal(a.doc.querySelector('#document-search'),null);
  a.choose('bookmarks');a.context.closeSidebar({remember:false,clearSearch:false});a.context.restoreSidebar();assert.equal(panel.sidebarMode,'bookmarks');
  const other={...a.r,appSidebarMode:undefined,outline:()=>[{node:'new-heading',level:1,title:'새 문서'}],metadata:{annotations:[],bookmarks:[]}};
  a.setReader(other);a.context.closeSidebar({remember:false,clearSearch:false});a.context.restoreSidebar();assert.equal(panel.sidebarMode,'outline');
});

test('outline clicks use the shared document navigation so returning to the previous position works',()=>{
  const a=sidebar(),calls=[];a.r.navigateSourceTarget=node=>calls.push(node);a.open('outline');a.doc.querySelector('[data-heading]').onclick();
  assert.deepEqual(calls,['heading-1']);assert.deepEqual(a.calls.headings,[]);
});

test('automatic sidebar restore never focuses a search field or restarts an existing hit',()=>{
  const a=sidebar();a.r.doc={};a.r.outline=()=>[];a.open('search');let input=a.doc.querySelector('#document-search');input.value='기억';input.oninput();a.flush();
  const searchCalls=[...a.calls.search],results=a.r.searchResults,position=a.r.searchPosition;
  a.context.closeSidebar({remember:false,clearSearch:false});const prototype=a.doc.defaultView.HTMLElement.prototype,focus=prototype.focus;let focused=0;prototype.focus=()=>focused++;
  try{a.context.restoreSidebar();}finally{prototype.focus=focus;}
  input=a.doc.querySelector('#document-search');assert.equal(input.value,'기억');assert.equal(focused,0);assert.deepEqual(a.calls.search,searchCalls);assert.strictEqual(a.r.searchResults,results);assert.equal(a.r.searchPosition,position);assert.equal(a.doc.querySelector('#search-count').textContent,'1 / 1개 결과');
});

test('explicit close remains closed on tab return, and manual reopen restores the selected view',()=>{
  const a=sidebar();a.r.doc={};a.r.outline=()=>[];a.open('bookmarks');a.doc.querySelector('#close-sidebar').onclick();assert.equal(a.r.appSidebarClosed,true);assert.equal(a.doc.querySelector('#workspace').hasAttribute('data-app-sidebar'),false);
  a.context.restoreSidebar();assert.equal(a.doc.querySelector('#sidebar').hidden,true);assert.equal(a.r.appSidebarMode,'bookmarks');a.open(a.r.appSidebarMode);assert.equal(a.doc.querySelector('#sidebar').hidden,false);assert.equal(a.r.appSidebarClosed,false);
  a.context.closeSidebar({remember:false,clearSearch:false});a.context.restoreSidebar();assert.equal(a.doc.querySelector('#sidebar').sidebarMode,'bookmarks');
});

test('shared sidebar retains the same outline tab with and without headings on document switches',()=>{
  const a=sidebar();a.r.doc={};a.r.outline=()=>[];a.open('outline');assert.equal(a.doc.querySelector('#sidebar').sidebarMode,'outline');assert.equal(a.doc.querySelector('[data-sidebar-view=outline]').hidden,false);
  const rename=a.doc.querySelector('[data-outline-rename]');assert.equal(rename.hidden,false);assert.equal(rename.disabled,true);
  const other={...a.r,outline:()=>[{node:'new-heading',level:1,title:'새 제목'}],metadata:{annotations:[],bookmarks:[]}};a.setReader(other);a.open('outline');assert.equal(a.doc.querySelector('[data-sidebar-view=outline]').hidden,false);assert.equal(a.doc.querySelector('#sidebar-title').textContent,'목차');assert.equal(a.doc.querySelector('[data-sidebar-count=annotations]').textContent,'0');
  assert.equal(rename.disabled,false);a.choose('search');assert.equal(rename.hidden,true);
  a.setReader(a.r);a.context.restoreSidebar();assert.equal(a.doc.querySelector('[data-sidebar-view=outline]').hidden,false);assert.equal(a.doc.querySelector('[data-sidebar-count=annotations]').textContent,'1');
});

test('native TOC, preparing/disposed documents and fullscreen never gain a duplicate automatic sidebar',()=>{
  for(const state of [{preparing:true},{disposed:true},{documentSidebarUI:{isConnected:true}}]){const a=sidebar();Object.assign(a.r,{doc:{}},state);a.context.restoreSidebar();assert.equal(a.doc.querySelector('#sidebar').hidden,true);}
  const a=sidebar();a.r.doc={};a.context.readerFocused=true;a.context.restoreSidebar();assert.equal(a.doc.querySelector('#sidebar').hidden,true);
});

test('sidebar cancels pending searches on view changes, close and document switches while keeping the search draft',()=>{
  const a=sidebar();a.open('search');let input=a.doc.querySelector('#document-search');input.value='빠른 전환';input.oninput();
  a.choose('annotations');a.flush();assert.deepEqual(a.calls.search,[]);
  a.choose('search');assert.equal(a.doc.querySelector('#document-search').value,'빠른 전환');assert.deepEqual(a.calls.search,['빠른 전환']);
  input=a.doc.querySelector('#document-search');input.value='닫기 전 검색';input.oninput();a.context.closeSidebar();a.flush();
  assert.equal(a.doc.querySelector('#sidebar').hidden,true);assert.equal(a.timers.size,0);assert.equal(a.r.searchQuery,'');
  a.open('search');input=a.doc.querySelector('#document-search');input.value='이전 문서';input.oninput();
  a.setReader({});a.flush();assert.equal(a.calls.search.includes('이전 문서'),false);
});

test('loaded-part search disables its first/last arrows, updates the position and flushes a pending query before keyboard navigation',()=>{
  const a=sidebar();a.r.search=function(query){this.searchQuery=query;this.searchResults=query==='여러 개'?[{quote:'첫째'},{quote:'둘째'},{quote:'셋째'}]:query==='하나'?[{quote:'하나'}]:[];this.searchPosition=this.searchResults.length?0:-1;return this.searchResults;};
  a.open('search');const input=a.doc.querySelector('#document-search'),prev=a.doc.querySelector('#search-prev'),next=a.doc.querySelector('#search-next'),count=a.doc.querySelector('#search-count');
  assert.equal(prev.disabled,true);assert.equal(next.disabled,true);
  input.value='여러 개';input.oninput();a.flush();assert.equal(count.textContent,'1 / 3개 결과');assert.equal(prev.disabled,true);assert.equal(next.disabled,false);
  prev.onclick();assert.equal(count.textContent,'1 / 3개 결과');next.onclick();assert.equal(count.textContent,'2 / 3개 결과');assert.equal(prev.disabled,false);next.onclick();assert.equal(count.textContent,'3 / 3개 결과');assert.equal(next.disabled,true);
  input.onkeydown({key:'Enter',preventDefault(){}});assert.equal(count.textContent,'3 / 3개 결과');prev.onclick();assert.equal(count.textContent,'2 / 3개 결과');
  a.doc.querySelector('[data-search-index="0"]').onclick();assert.equal(count.textContent,'1 / 3개 결과');assert.equal(prev.disabled,true);assert.equal(next.disabled,false);
  input.onkeydown({key:'Enter',shiftKey:true,preventDefault(){}});assert.equal(count.textContent,'1 / 3개 결과');
  input.value='하나';input.oninput();input.onkeydown({key:'Enter',preventDefault(){}});a.flush();assert.equal(count.textContent,'1 / 1개 결과');assert.equal(prev.disabled,true);assert.equal(next.disabled,true);
  a.r.searchPosition=-1;a.context.updateSearchNavigation(a.r);assert.equal(prev.disabled,true);assert.equal(next.disabled,true);
  input.value='없음';input.oninput();a.flush();assert.equal(count.textContent,'검색 결과가 없습니다.');assert.equal(prev.disabled,true);assert.equal(next.disabled,true);
  input.value='';input.oninput();a.flush();assert.equal(count.textContent,'검색어를 입력하세요.');assert.equal(prev.disabled,true);assert.equal(next.disabled,true);
});

test('reader loaded-part search stops at both ends without replacing the active mark or scrolling again',()=>{
  installDOM();const doc=documentFor('<html><body><main><p>첫 키워드, 둘째 키워드, 셋째 키워드.</p></main></body></html>');let rangeCalls=0;const states=[];
  doc.createRange=()=>{rangeCalls++;return {setStart(){},setEnd(){},getBoundingClientRect:()=>({left:20,top:300,width:30,height:10})};};
  const r=Object.create(Reader.prototype);r.doc=doc;r.viewport={clientHeight:200,clientWidth:200};r.zoom=1;r.layerOrigin=()=>({left:0,top:0});r.metadata={annotations:[],bookmarks:[]};r.callbacks={onSearchChange:reader=>states.push(reader.searchPosition)};
  const before=structuredClone(r.metadata);assert.equal(r.search('키워드').length,3);assert.equal(r.searchPosition,0);const first=doc.querySelector('[data-librememo-search]'),top=r.scrollTop;
  assert.equal(r.nextSearch(-1),false);assert.strictEqual(doc.querySelector('[data-librememo-search]'),first);assert.equal(r.scrollTop,top);assert.equal(rangeCalls,1);
  assert.equal(r.nextSearch(1),true);assert.equal(r.searchPosition,1);assert.equal(r.nextSearch(1),true);assert.equal(r.searchPosition,2);const last=doc.querySelector('[data-librememo-search]');assert.equal(r.nextSearch(1),false);assert.strictEqual(doc.querySelector('[data-librememo-search]'),last);assert.equal(rangeCalls,3);
  r.nextSearch(-1);r.nextSearch(-1);assert.equal(r.searchPosition,0);assert.equal(r.nextSearch(-1),false);assert.deepEqual(states,[0,1,2,1,0]);assert.deepEqual(r.metadata,before);
  r.search('키워드',false);assert.equal(r.searchPosition,-1);r.nextSearch(-1);assert.equal(r.searchPosition,0,'an unselected search never jumps backwards to its last result');
  r.search('없음');assert.equal(r.nextSearch(1),false);assert.equal(r.searchPosition,-1);r.search('');assert.equal(doc.querySelector('[data-librememo-search]'),null);
});

test('asynchronous sidebar search cannot overwrite another view or a newer query and reports failures',async()=>{
  const a=sidebar(),pending=[],errors=[];a.r.callbacks={onError:error=>errors.push(error.message)};
  a.r.searchAsync=(query,move,current)=>new Promise((resolve,reject)=>pending.push({query,current,resolve,reject}));a.open('search');
  let input=a.doc.querySelector('#document-search');input.value='old';input.oninput();a.flush();assert.equal(a.doc.querySelector('#search-count').textContent,'검색 준비 중…');
  a.choose('annotations');assert.equal(pending[0].current(),false);pending[0].resolve([{quote:'stale'}]);await Promise.resolve();assert.ok(a.doc.querySelector('[data-annotation]'));
  a.choose('search');input=a.doc.querySelector('#document-search');const resumed=pending.at(-1);input.value='new';input.oninput();a.flush();assert.equal(resumed.current(),false);resumed.resolve([{quote:'stale draft'}]);await Promise.resolve();assert.equal(a.doc.querySelector('[data-search-index]'),null);
  pending.at(-1).reject(new Error('index failed'));await Promise.resolve();await Promise.resolve();assert.match(a.doc.querySelector('#search-count').textContent,/검색을 준비하지 못했습니다/);assert.deepEqual(errors,['index failed']);
  input.value='pending';input.oninput();a.flush();const cleared=pending.at(-1);a.doc.querySelector('#search-clear').onclick();assert.equal(cleared.current(),false);cleared.resolve([{quote:'must not return after clear'}]);await Promise.resolve();assert.equal(a.doc.querySelector('[data-search-index]'),null);assert.equal(a.doc.querySelector('#search-count').textContent,'검색어를 입력하세요.');
  input.value='debounced';input.oninput();const count=pending.length;a.doc.querySelector('#search-clear').onclick();a.flush();assert.equal(pending.length,count);assert.equal(a.r.sidebarSearchQuery,'');
});

test('icon totals include all annotations and bookmarks, update in place and show zero',()=>{
  const a=sidebar();a.open('search');const input=a.doc.querySelector('#document-search'),button=a.doc.querySelector('[data-sidebar-view=annotations]');
  a.r.metadata.annotations.push({id:'unloaded',type:'note',anchorTarget:{section:'not-loaded'}});a.r.metadata.bookmarks=[];
  a.context.updateSidebarCounts(a.doc.querySelector('#sidebar'),a.r);
  assert.equal(button.textContent,'2');assert.equal(button.getAttribute('title'),'주석 · 전체 2개');
  assert.equal(a.doc.querySelector('[data-sidebar-view=bookmarks]').textContent,'0');assert.strictEqual(a.doc.querySelector('#document-search'),input);
  assert.equal(button.firstElementChild.localName,'svg');assert.equal(button.lastElementChild.getAttribute('data-sidebar-count'),'annotations');
  a.r.metadata.annotations=[];a.context.updateSidebarCounts(a.doc.querySelector('#sidebar'),a.r);assert.equal(button.textContent,'0');
});

test('native search fields share loaded-part metrics and equal top/between spacing without a separator',async()=>{
  const css=await readFile(new URL('../public/design.tailwind.css',import.meta.url),'utf8');
  const shared=css.match(/\[data-librememo-doc-sidebar-ui\] \.sidebar-book-search input,\[data-librememo-doc-sidebar-ui\] \.search-field input\{([^}]+)\}/)?.[1];
  assert.ok(shared,'both search inputs must use one rule');
  for(const declaration of ['display:block!important','width:100%!important','height:auto!important','margin:0!important','padding:8px 32px 8px 8px!important','font:400 calc(12 * var(--lm-font-unit,1px))/1.6 var(--app-font)!important'])assert.ok(shared.includes(declaration),declaration);
  assert.match(css,/\.sidebar-content\{--sidebar-search-gap:10px;padding:var\(--sidebar-search-gap\) 2px;/);
  assert.match(css,/\.sidebar-book-search\{display:flow-root;margin:0 0 var\(--sidebar-search-gap\);padding:0;border:0\}/);
  assert.match(css,/\.sidebar-book-search>\[data-librememo-book-search-part\]:not\(input\)\{margin:0!important;padding:0!important;border:0!important\}/);
});

test('both sidebar icon rows are 25px high with 24px buttons and no top inset',async()=>{
  const css=await readFile(new URL('../public/design.tailwind.css',import.meta.url),'utf8');
  const row=css.match(/^\.sidebar-views\{([^}]+)\}/m)?.[1],nativeRow=css.match(/^\[data-librememo-doc-sidebar-ui\] \.sidebar-views\{([^}]+)\}/m)?.[1];
  for(const rules of [row,nativeRow])for(const declaration of ['box-sizing:border-box','height:25px','min-height:25px','margin:0','padding:0 '])assert.ok(rules?.includes(declaration),declaration);
  const button=css.match(/^\.sidebar-views button\{([^}]+)\}/m)?.[1],nativeButton=css.match(/^\[data-librememo-doc-sidebar-ui\] \.sidebar-views button\{([^}]+)\}/m)?.[1];
  for(const rules of [button,nativeButton])for(const declaration of ['height:24px','min-height:24px','max-height:24px','padding:0 ','line-height:1'])assert.ok(rules?.includes(declaration),declaration);
  assert.match(css,/^\[data-librememo-native-sidebar\]\{padding-top:0!important\}/m);
  assert.match(css,/^\[data-librememo-doc-sidebar-ui\]\{[^}]*margin:0!important;padding:0!important/m);
});

function enterBookQuery(input,options={}){
  const event=new input.ownerDocument.defaultView.Event('keydown',{bubbles:true,cancelable:true});
  Object.assign(event,{key:'Enter',...options});input.dispatchEvent(event);
}

test('whole-book drafts survive sidebar changes without searching, and desktop Enter submits completed text once',async()=>{
  const a=sidebar(),queries=[],jumps=[];
  a.r.doc=a.doc;a.r.searchWhole=async query=>{queries.push(query);return [{quote:query}];};
  a.r.jumpWholeSearch=hit=>jumps.push(hit.quote);a.open('search');
  let input=a.doc.querySelector('#book-search');
  const type=text=>{input.value=text;input.dispatchEvent(new a.doc.defaultView.Event('input',{bubbles:true}));};
  type('ㅎ');type('한');enterBookQuery(input,{isComposing:true});enterBookQuery(input,{keyCode:229});
  a.flush();a.choose('outline');a.choose('search');input=a.doc.querySelector('#book-search');
  assert.equal(input.value,'한');assert.deepEqual(queries,[]);
  input.dispatchEvent(new a.doc.defaultView.Event('compositionstart'));enterBookQuery(input);
  input.dispatchEvent(new a.doc.defaultView.Event('compositionend'));enterBookQuery(input,{repeat:true});
  a.doc.querySelector('.book-search-submit').click();assert.deepEqual(queries,[]);
  type('한국어');enterBookQuery(input);await new Promise(setImmediate);
  assert.deepEqual(queries,['한국어']);assert.deepEqual(jumps,['한국어']);
  let finish;a.r.searchWhole=query=>new Promise(resolve=>{queries.push(query);finish=resolve;});
  type('첫 검색');enterBookQuery(input);enterBookQuery(input);type('다음 초안');finish([{quote:'첫 검색'}]);await new Promise(setImmediate);
  assert.deepEqual(jumps,['한국어']);assert.deepEqual(queries,['한국어','첫 검색']);
  a.doc.querySelector('#book-search-clear').click();assert.equal(input.value,'');assert.equal(a.doc.querySelector('[data-whole-search-index]'),null);
});

test('mobile whole-book search waits for the button, including after paste, keyboard Enter and IME completion',()=>{
  const a=sidebar(),queries=[];
  Object.defineProperty(a.doc,'defaultView',{value:{navigator:{userAgent:'Android'},Event:a.doc.defaultView.Event}});
  a.r.searchWhole=async query=>{queries.push(query);return [];};a.open('search');
  const input=a.doc.querySelector('#book-search'),button=a.doc.querySelector('.book-search-submit');
  input.value='붙여넣은 검색어';input.dispatchEvent(new a.doc.defaultView.Event('input',{bubbles:true}));enterBookQuery(input);
  input.dispatchEvent(new a.doc.defaultView.Event('compositionend'));a.flush();
  assert.deepEqual(queries,[]);assert.ok(input.parentElement.hasAttribute('data-mobile-device'));
  button.click();assert.deepEqual(queries,['붙여넣은 검색어']);
});

test('native whole-book search keeps its nodes, listeners and query above loaded-part search across all views and export',()=>{
  installDOM();const a=sidebar(),doc=documentFor('<html><head></head><body><nav id="reader-nav"><h2>목차</h2><form id="whole-book-search"><input id="whole-query" placeholder="책 전체 검색"><button id="whole-clear" type="button">지우기</button><div id="whole-results"></div></form><div id="reader-tree"><details><summary>원래 목차</summary></details></div></nav><main><h1>본문</h1><p>검색할 내용</p></main></body></html>');
  const nav=doc.querySelector('nav'),form=doc.querySelector('form'),query=doc.querySelector('#whole-query'),clear=doc.querySelector('#whole-clear'),tree=doc.querySelector('#reader-tree'),text=textIndex(doc).text;
  let searched=0,cleared=0;query.addEventListener('input',()=>searched++);nav.addEventListener('click',event=>{if(event.target===clear)cleared++;});
  Object.setPrototypeOf(a.r,Reader.prototype);a.r.doc=doc;a.r.tocResize={sidebar:nav};
  a.r.callbacks={onSidebarView:(mode,panel,documentReader)=>a.context.renderSidebar(mode,{panel,embedded:true,documentReader}),onSidebarCounts:(panel,r)=>a.context.updateSidebarCounts(panel,r)};
  a.r.setupDocumentSidebar();const host=a.r.documentBookSearchHost;assert.equal(host.hidden,true);assert.equal(host.isConnected,true);
  a.r.showDocumentSidebarView('search');assert.strictEqual(a.r.documentSidebarUI.querySelector('.sidebar-content').firstElementChild,host);assert.strictEqual(host.querySelector('form'),form);assert.equal(host.hidden,false);
  assert.ok(host.nextElementSibling.contains(doc.querySelector('#librememo-native-document-search')));
  const draft=host.querySelector('[data-book-search-draft]');
  draft.value='아직 열지 않은 장';draft.dispatchEvent(new doc.defaultView.Event('input',{bubbles:true}));assert.equal(searched,0);assert.equal(query.value,'');
  enterBookQuery(draft,{isComposing:true});assert.equal(searched,0);enterBookQuery(draft);assert.equal(searched,1);assert.equal(query.value,draft.value);
  draft.value='다음 초안';draft.dispatchEvent(new doc.defaultView.Event('input',{bubbles:true}));assert.equal(query.value,'아직 열지 않은 장');assert.equal(searched,1);
  for(const view of ['bookmarks','annotations','outline']){a.r.showDocumentSidebarView(view);assert.equal(host.hidden,true);assert.equal(host.isConnected,true);assert.strictEqual(nav.querySelector('#reader-tree'),tree);}
  a.r.showDocumentSidebarView('search');assert.strictEqual(doc.querySelector('#whole-query'),query);assert.equal(query.value,'아직 열지 않은 장');assert.equal(host.hidden,false);
  a.r.metadata.annotations=[];a.r.refreshDocumentSidebar();assert.equal(a.r.documentSidebarUI.querySelector('[data-sidebar-count=annotations]').textContent,'0');assert.strictEqual(doc.querySelector('#whole-query'),query);assert.equal(query.value,'아직 열지 않은 장');assert.equal(textIndex(doc).text,text);
  assert.equal(draft.value,'다음 초안');assert.deepEqual(Reader.prototype.search.call(a.r,'지우기',false),[],'hidden source-offset placeholders are not loaded-part search results');
  host.querySelector('#librememo-native-book-clear').click();assert.equal(cleared,1);assert.equal(query.value,'');assert.equal(draft.value,'');
  const exported=documentFor(serializeHTML(doc,a.r.metadata));assert.equal(exported.querySelector('nav>form').id,'whole-book-search');assert.equal(exported.querySelector('form').nextElementSibling.id,'reader-tree');assert.equal(exported.querySelector('[data-librememo-book-search-part],[data-librememo-book-search-slot],[data-librememo-book-search-original],[data-book-search-draft],[data-librememo-doc-sidebar-ui]'),null);
});

test('adjacent native search results return to their source slots when opening an editor-marked HTML',()=>{
  installDOM();const a=sidebar(),doc=documentFor('<html><head></head><body><nav><input id="q" placeholder="책 전체 검색"><div id="book-search-results">결과</div><div id="reader-tree">목차</div></nav><main><h1>본문</h1></main></body></html>');
  Object.setPrototypeOf(a.r,Reader.prototype);a.r.doc=doc;a.r.tocResize={sidebar:doc.querySelector('nav')};a.r.callbacks={onSidebarView:(mode,panel,documentReader)=>a.context.renderSidebar(mode,{panel,embedded:true,documentReader})};a.r.setupDocumentSidebar();a.r.showDocumentSidebarView('search');
  assert.equal(a.r.documentBookSearchHost.querySelectorAll('[data-librememo-book-search-part]').length,2);
  const parsed=documentFor(parseHTML('<!doctype html>'+doc.documentElement.outerHTML).html);
  assert.deepEqual([...parsed.querySelector('nav').children].map(node=>node.id),['q','book-search-results','reader-tree']);assert.equal(parsed.querySelector('[data-librememo-book-search-slot],[data-librememo-book-search-part],[data-librememo-doc-sidebar-ui]'),null);
});

function searchableBook(){
  installDOM();const a=sidebar(),manifest={format:'memosuite-book-html-v1',volumes:[{label:'입문',sections:[{key:'v0:first',title:'첫 장'},{key:'v0:next',title:'다음 장'}]}]};
  const doc=documentFor(`<html><head><script id="book-manifest" type="application/json">${JSON.stringify(manifest)}</script></head><body><nav id="reader-nav"><h2>목차</h2><input id="q" placeholder="책 전체 검색"><div id="search-status"></div><div id="reader-tree"><details><summary>입문</summary><a href="#v0%3Afirst">첫 장</a><a href="#v0%3Anext">다음 장</a></details></div></nav><main><article id="reader-content" data-section="v0:first"><p>앞의 <em>기</em>억과 뒤의 기억, 마침표 . 하나입니다.</p></article></main></body></html>`);
  const payload=doc.createElement('script');payload.id='book-volume-0';payload.type='application/octet-stream';payload.textContent='["시험 본문"]';doc.head.append(payload);
  const runtime=doc.createElement('script');runtime.textContent='window.testBook=true;';doc.head.append(runtime);
  Object.setPrototypeOf(a.r,Reader.prototype);a.r.doc=doc;a.r.tocResize={sidebar:doc.querySelector('nav')};
  a.r.callbacks={onSidebarView:(mode,panel,documentReader)=>a.context.renderSidebar(mode,{panel,embedded:true,documentReader})};a.r.setupDocumentSidebar();
  const input=doc.querySelector('#q'),tree=doc.querySelector('#reader-tree');
  const query=value=>{input.value=value;input.dispatchEvent(new doc.defaultView.Event('input',{bubbles:true}));};
  return {...a,doc,input,tree,query};
}

test('whole-book search restores pre-search expansion and only a second outline click collapses it',()=>{
  const {r,doc,tree,query}=searchableBook(),group=tree.querySelector('details');group.setAttribute('open','');r.showDocumentSidebarView('search');query('기억');
  const choose=()=>r.documentSidebarUI.querySelector('[data-sidebar-view=outline]').onclick();choose();assert.equal(group.hasAttribute('open'),true);assert.equal(tree.parentElement.id,'reader-nav');
  choose();assert.equal(group.hasAttribute('open'),false);r.showDocumentSidebarView('search');assert.equal(group.hasAttribute('open'),true);choose();assert.equal(group.hasAttribute('open'),false);
  assert.equal(doc.querySelector('#q').value,'기억');r.documentBookSearchObserver.disconnect();
});

test('whole-book search exposes its live filtered result tree, preserves offsets and returns it to the outline and export',()=>{
  const {r,doc,tree,query}=searchableBook(),originalText=textIndex(doc).text,group=tree.querySelector('details');let nativeClicks=0;
  tree.addEventListener('click',()=>nativeClicks++);
  r.showDocumentSidebarView('search');assert.equal(tree.parentElement.id,'reader-nav');
  query('기억');assert.ok(r.documentBookSearchResults.contains(tree));assert.equal(r.documentBookSearchResults.hidden,false);assert.equal(group.hasAttribute('open'),true);assert.equal(textIndex(doc).text,originalText);
  tree.querySelector('summary').dispatchEvent(new doc.defaultView.Event('click',{bubbles:true}));assert.equal(nativeClicks,1);
  assert.equal(r.documentBookSearchSection(tree.querySelector('a')),'v0:first');assert.equal(r.documentBookSearchSection(doc.createElement('a')),'');
  const serialized=serializeHTML(doc,r.metadata),exported=documentFor(serialized);
  assert.equal(exported.querySelector('#reader-tree').parentElement.id,'reader-nav');assert.equal(exported.querySelector('#reader-tree details').hasAttribute('open'),false);assert.equal(exported.querySelector('[data-librememo-book-search-part],[data-librememo-book-search-slot],[data-librememo-book-search-open],.sidebar-book-results'),null);
  r.showDocumentSidebarView('outline');assert.strictEqual(doc.querySelector('#reader-tree'),tree);assert.equal(tree.parentElement.id,'reader-nav');assert.equal(group.hasAttribute('open'),false);assert.equal(r.documentBookSearchResults.hidden,true);
  r.showDocumentSidebarView('search');assert.ok(r.documentBookSearchResults.contains(tree));query('');assert.equal(tree.parentElement.id,'reader-nav');assert.equal(r.documentBookSearchResults.hidden,true);assert.equal(textIndex(doc).text,originalText);
  r.documentBookSearchObserver.disconnect();
});

test('whole-book keyword navigation scopes matches to the loaded body, supports inline text and literal punctuation and wraps both ways',()=>{
  const {r,doc,query}=searchableBook(),highlights=new Map(),ranges=[];
  Object.defineProperty(doc,'defaultView',{value:{CSS:{highlights},Highlight:class{constructor(range){this.range=range;}}}});
  doc.createRange=()=>{const range={setStart(node,offset){this.startContainer=node;this.startOffset=offset;},setEnd(node,offset){this.endContainer=node;this.endOffset=offset;},getBoundingClientRect:()=>({left:20,top:300,width:30,height:10})};ranges.push(range);return range;};
  r.viewport={clientHeight:200,clientWidth:200};r.layerOrigin=()=>({left:0,top:10});r.sidebarSearchQuery='별도 검색';
  r.showDocumentSidebarView('search');r.documentBookSearchInput.value='기억';r.syncDocumentBookSearchResults();
  r.bookSearchHit={section:'v0:first',query:'기억',position:0};const before=structuredClone(r.metadata);
  assert.equal(r.stepDocumentBookSearch(),true);assert.equal(r.documentBookSearchStatus.textContent,'이 장에서 1 / 2');assert.equal(r.viewport.scrollTop,490);
  const first=highlights.get('librememo-book-search').range;assert.equal(first.startContainer.parentElement.localName,'em');assert.equal(first.startOffset,0);assert.equal(first.endOffset,1);
  r.stepDocumentBookSearch(1);assert.equal(r.documentBookSearchStatus.textContent,'이 장에서 2 / 2');r.stepDocumentBookSearch(1);assert.equal(r.documentBookSearchStatus.textContent,'이 장에서 1 / 2');r.stepDocumentBookSearch(-1);assert.equal(r.documentBookSearchStatus.textContent,'이 장에서 2 / 2');
  r.documentBookSearchInput.value='.';r.syncDocumentBookSearchResults();r.bookSearchHit={section:'v0:first',query:'.',position:0};assert.equal(r.stepDocumentBookSearch(),true);assert.equal(r.documentBookSearchStatus.textContent,'이 장에서 1 / 2');
  r.documentBookSearchInput.value='없는 검색어';r.syncDocumentBookSearchResults();r.bookSearchHit={section:'v0:first',query:'없는 검색어',position:0};assert.equal(r.stepDocumentBookSearch(),false);assert.match(r.documentBookSearchStatus.textContent,/본문에서 검색어를 찾지 못했습니다/);assert.equal(highlights.size,0);
  assert.equal(r.sidebarSearchQuery,'별도 검색');assert.deepEqual(r.metadata,before);assert.equal(ranges.length,5);
  r.documentBookSearchObserver.disconnect();
});

test('whole-book result navigation waits for only the selected section and does not read unopened payloads',async()=>{
  const {r,doc,query}=searchableBook();query('기억');r.showDocumentSidebarView('search');let callback,hash,highlighted,refreshed=0;
  Object.defineProperty(doc.getElementById('book-volume-0'),'textContent',{get(){throw Error('Unopened book decoded');}});
  Object.defineProperty(doc,'defaultView',{value:{MutationObserver:class{constructor(fn){callback=fn;}observe(){}disconnect(){}},location:{set hash(value){hash=value;doc.getElementById('reader-content').dataset.section=decodeURIComponent(value);queueMicrotask(callback);}}}});
  r.refreshDynamicDocument=async()=>refreshed++;r.render=()=>{};r.measure=()=>{};r.stepDocumentBookSearch=()=>{highlighted={...r.bookSearchHit};return true;};
  const before=structuredClone(r.metadata);assert.equal(await r.jumpDocumentBookSearch('v0:next','기억'),true);assert.equal(hash,'v0%3Anext');assert.equal(refreshed,1);assert.deepEqual(highlighted,{section:'v0:next',query:'기억',position:0});assert.deepEqual(r.metadata,before);
  assert.equal(await r.jumpDocumentBookSearch('not-in-the-book','기억'),false);r.documentBookSearchObserver.disconnect();
});

test('clearing or leaving whole-book search cancels pending navigation and a timeout reports an error without changing notes',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const {r,doc,query}=searchableBook(),errors=[];query('기억');r.showDocumentSidebarView('search');
  Object.defineProperty(doc,'defaultView',{value:{MutationObserver:class{observe(){}disconnect(){}},location:{hash:''}}});r.callbacks.onError=error=>errors.push(error.message);
  const before=structuredClone(r.metadata),cancelled=r.jumpDocumentBookSearch('v0:next','기억');r.documentBookSearchInput.value='';r.syncDocumentBookSearchResults();assert.equal(await cancelled,false);assert.deepEqual(errors,[]);
  r.documentBookSearchInput.value='기억';r.syncDocumentBookSearchResults();const leaving=r.jumpDocumentBookSearch('v0:next','기억');r.showDocumentSidebarView('outline');assert.equal(await leaving,false);assert.deepEqual(errors,[]);
  r.showDocumentSidebarView('search');const timedOut=r.jumpDocumentBookSearch('v0:next','기억');t.mock.timers.tick(15000);assert.equal(await timedOut,false);assert.match(errors[0],/불러오지 못했습니다/);assert.equal(r.documentBookSearchStatus.textContent,errors[0]);assert.deepEqual(r.metadata,before);r.documentBookSearchObserver.disconnect();
});

test('annotation list names what each annotation marks, the heading above it and when it was made',()=>{
  installDOM();const a=sidebar();
  const doc=documentFor('<html><head></head><body><main><h1>첫 장</h1><p>머리말입니다.</p><h2>설치하기</h2><p data-librememo-anchor="n7">에이전트를 설치하는 문단입니다.</p><p>강조할 <mark data-librememo-mark data-librememo-id="h1">핵심 문장</mark>이 있습니다.</p></main></body></html>');
  Object.setPrototypeOf(a.r,Reader.prototype);delete a.r.outline;delete a.r.jump;a.r.doc=doc;
  const created=new Date(2026,9,21,23,40).getTime();
  a.r.metadata.annotations=[{id:'p1',type:'pen',color:'#334155',anchor:'n7',anchorTarget:null,points:[{x:0,y:0}],created},
    {id:'h1',type:'highlight',color:'#edcf67',textAnchor:{quote:'핵심 문장',start:0,end:5},created},
    {id:'n1',type:'note',color:'#334155',text:'다시 읽기',textAnchor:{quote:'핵심 문장',start:0,end:5}}];
  a.open('annotations');
  const rows=['p1','h1','n1'].map(id=>[...a.doc.querySelector(`[data-annotation="${id}"]`).querySelectorAll('.annotation-text>span')].map(span=>span.textContent));
  const stamp=new Date(created).toLocaleString('ko-KR',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  assert.deepEqual(rows,[
    ['에이전트를 설치하는 문단입니다.',`펜 그림 · 설치하기 · ${stamp}`],
    ['핵심 문장',`형광펜 · 설치하기 · ${stamp}`],
    ['다시 읽기','“핵심 문장”','메모']]);
});

test('annotation tree follows complete volume/category/section order and omits every empty branch',()=>{
  installDOM();const a=sidebar();
  const volumes=[{label:'입문',sections:[{key:'v0:empty',title:'주석 없는 장',category:'빈 분류'},{key:'v0:one',title:'첫 장',category:'기초 › 시작'},{key:'v0:two',title:'둘째 장',category:'기초 › 다음'}]},
    {label:'실전',sections:[{key:'v1:one',title:'첫 장',category:'기초 › 시작'}]},{label:'빈 책',sections:[{key:'v2:none',title:'빈 장'}]}];
  const doc=documentFor(`<html><head><script id="book-manifest" type="application/json">${JSON.stringify({format:'memosuite-book-html-v1',volumes})}</script></head><body><main><article id="reader-content" data-section="v0:one"><h1>첫 장</h1></article></main></body></html>`);
  // A list must never read compressed bodies or force unopened source TOC groups open.
  const payload=doc.createElement('script');payload.id='book-volume-0';Object.defineProperty(payload,'textContent',{get(){throw Error('Book body read');}});doc.body.append(payload);
  Object.setPrototypeOf(a.r,Reader.prototype);a.r.doc=doc;a.r.metadata.annotations=[
    {id:'later',type:'pen',anchorTarget:{section:'v1:one',quote:'실전의 문장'}},
    {id:'second',type:'highlight',textAnchor:{section:'v0:two',quote:'둘째 장 문장'}},
    {id:'first',type:'note',text:'첫 장 메모',anchorTarget:{section:'v0:one',quote:'첫 장 문장'}},
    {id:'first-again',type:'underline',textAnchor:{section:'v0:one',quote:'또 다른 문장'}}];
  const before=structuredClone(a.r.metadata),tree=a.r.annotationTree(new Map());
  assert.deepEqual(tree.map(g=>[g.title,g.count]),[['입문',3],['실전',1]]);
  assert.deepEqual(tree[0].children.map(g=>[g.title,g.count]),[['기초',3]]);
  assert.deepEqual(tree[0].children[0].children.map(g=>g.title),['시작','다음']);
  assert.deepEqual(tree[0].children[0].children[0].children[0].annotations.map(g=>g.id),['first','first-again']);
  assert.equal(tree[1].children[0].children[0].children[0].title,'첫 장','same titles in different volumes stay separate');
  assert.equal(JSON.stringify(tree).includes('주석 없는 장'),false);assert.equal(JSON.stringify(tree).includes('빈 분류'),false);
  a.r.metadata.annotations.push({id:'orphan',textAnchor:{section:'deleted',quote:'옛 문장'}});
  assert.equal(a.r.annotationTree(new Map()).at(-1).title,'목차 위치 미확인');
  a.r.metadata.annotations.pop();assert.deepEqual(a.r.metadata,before);
});

test('ordinary HTML annotation tree keeps nested headings in document order and prunes empty headings',()=>{
  installDOM();const doc=documentFor('<html><body><nav><h2>목차</h2></nav><main><h1>첫 장</h1><h2>동일 이름</h2><p data-librememo-anchor="n1">첫 내용</p><h3>빈 절</h3><h1>둘째 장</h1><h2>동일 이름</h2><p data-librememo-anchor="n2">다음 내용</p><h1>주석 없는 장</h1></main></body></html>');
  const r=Object.create(Reader.prototype);r.doc=doc;r.metadata={annotations:[{id:'two',type:'pen',anchor:'n2'},{id:'one',type:'pen',anchor:'n1'}]};
  const tree=r.annotationTree();assert.deepEqual(tree.map(g=>g.title),['첫 장','둘째 장']);
  assert.equal(tree[0].children[0].title,'동일 이름');assert.equal(tree[1].children[0].title,'동일 이름');assert.notEqual(tree[0].children[0].id,tree[1].children[0].id);
  assert.deepEqual(tree[0].children[0].annotations.map(g=>g.id),['one']);assert.deepEqual(tree[1].children[0].annotations.map(g=>g.id),['two']);
  assert.equal(JSON.stringify(tree).includes('빈 절'),false);assert.equal(JSON.stringify(tree).includes('주석 없는 장'),false);
});

test('bookmark tree follows the full book TOC, prunes empty branches and keeps legacy locations honest',()=>{
  installDOM();const {r,doc}=partialBook();
  const payload=doc.createElement('script');payload.id='book-volume-0';Object.defineProperty(payload,'textContent',{get(){throw Error('Unopened book body read');}});doc.body.append(payload);
  r.metadata.bookmarks=[{id:'later',title:'나중에 저장',top:120,left:0,section:'v0:two'},{id:'earlier',title:'먼저 읽을 곳',top:20,left:0,section:'v0:two'},
    {id:'opening',title:'첫머리',top:0,left:0,section:'v0:opening'},{id:'other',title:'다른 권',top:0,left:0,section:'v1:opening'},
    {id:'partial',title:'장 키 일부만 남음',top:50,left:0,section:'v1:removed'},{id:'legacy',title:'예전 위치',top:20,left:0}];
  const before=structuredClone(r.metadata),tree=r.bookmarkTree(),leaf=tree[0].children[0].children.find(n=>n.title==='첫걸음').children[0];
  assert.deepEqual(tree.map(n=>[n.title,n.count]),[['입문',3],['실전',2],['목차 위치 미확인',1]]);
  assert.equal(leaf.title,'(1.2) 다음 장');assert.deepEqual(leaf.bookmarks.map(n=>n.id),['earlier','later']);
  assert.equal(tree[1].children[0].children[0].title,'세부 위치 미확인');assert.deepEqual(tree.at(-1).bookmarks.map(n=>n.id),['legacy']);
  assert.equal(JSON.stringify(tree).includes('(1.1) 첫 장'),false);assert.equal(JSON.stringify(tree).includes('2부 시작'),false);assert.equal(JSON.stringify(tree).includes('1부 앞부분'),false,'annotation-specific legacy opening must not be guessed for bookmarks');
  doc.getElementById('reader-content').dataset.section='v0:two';assert.deepEqual(r.bookmarkTree(),tree);assert.deepEqual(r.metadata,before);
});

function ordinaryBookmarks(){
  installDOM();const doc=documentFor('<html><head></head><body><nav><h2>목차</h2></nav><main><h1 id="part">1부</h1><h2>1장</h2><h3>같은 절</h3><p>첫 절 내용</p><h2>2장</h2><h3>같은 절</h3><p>다음 절 내용</p><h2>빈 장</h2></main><section data-librememo-ui><h2>앱 메뉴</h2></section></body></html>');
  const r=Object.create(Reader.prototype);r.doc=doc;r.zoom=2;r.viewport={scrollTop:840,scrollLeft:24};r.layerOrigin=()=>({top:-100,left:0});r.metadata={annotations:[],bookmarks:[]};r.callbacks={};
  [...doc.querySelectorAll('main h1,main h2,main h3')].forEach((node,i)=>{node.getBoundingClientRect=()=>({top:[0,120,160,300,400,600][i]-100,height:30,width:100});});
  return {r,doc};
}
test('ordinary HTML bookmarks use nested heading positions, preserve duplicate titles and remember new heading assignments',()=>{
  const {r,doc}=ordinaryBookmarks();r.metadata.bookmarks=[{id:'two',title:'두 번째 절',top:420,left:0},{id:'one',title:'첫 절',top:180,left:0},{id:'front',title:'머리말',top:-10,left:0}];
  const before=structuredClone(r.metadata),tree=r.bookmarkTree(),part=tree[1];assert.equal(part.title,'1부');assert.equal(part.count,2);
  assert.deepEqual(part.children.map(n=>n.title),['1장','2장']);assert.equal(part.children[0].children[0].title,'같은 절');assert.equal(part.children[1].children[0].title,'같은 절');assert.notEqual(part.children[0].children[0].id,part.children[1].children[0].id);
  assert.deepEqual(part.children[0].children[0].bookmarks.map(n=>n.id),['one']);assert.deepEqual(part.children[1].children[0].bookmarks.map(n=>n.id),['two']);assert.equal(tree[0].title,'목차 밖 북마크');assert.equal(JSON.stringify(tree).includes('빈 장'),false);assert.equal(JSON.stringify(tree).includes('앱 메뉴'),false);assert.deepEqual(r.metadata,before);
  let changed=0;r.callbacks.onChange=()=>changed++;r.addBookmark('새로 저장');const mark=r.metadata.bookmarks.at(-1);assert.equal(mark.top,420);assert.equal(mark.left,12);assert.equal(mark.heading,part.children[1].children[0].id);assert.equal(mark.section,undefined);assert.equal(changed,1);
  for(const node of doc.querySelectorAll('main h1,main h2,main h3'))node.getBoundingClientRect=()=>({top:900,height:30,width:100});
  const after=r.bookmarkTree(),savedPart=after.find(n=>n.title==='1부');assert.equal(savedPart.children[0].children[0].title,'같은 절');assert.ok(savedPart.children[0].children[0].bookmarks.some(n=>n.id===mark.id),'new bookmark retains its heading after reflow');
  const reopened=parseHTML(serializeHTML(doc,r.metadata));assert.deepEqual(reopened.metadata.bookmarks,r.metadata.bookmarks);
});
test('new book bookmarks save their chapter and survive export/import without loading other chapters',()=>{
  installDOM();const {r,doc}=partialBook();r.zoom=2;r.viewport={scrollTop:250,scrollLeft:10};let changes=0;r.callbacks={onChange:()=>changes++};r.metadata.bookmarks=[];
  doc.head.insertAdjacentHTML('beforeend','<script id="book-volume-0" type="application/octet-stream">original volume one</script><script id="book-volume-1" type="application/octet-stream">original volume two</script><script>window.readerReady=true;</script>');
  r.addBookmark('첫머리');doc.getElementById('reader-content').dataset.section='v0:two';r.addBookmark('다음 장');
  assert.deepEqual(r.metadata.bookmarks.map(n=>[n.title,n.section,n.top,n.left]),[['첫머리','v0:opening',125,5],['다음 장','v0:two',125,5]]);assert.equal(changes,2);
  assert.deepEqual(parseHTML(serializeHTML(doc,r.metadata),{},{allowScripts:true}).metadata.bookmarks,r.metadata.bookmarks);
});

test('migrated bookmark jumps use the new paragraph geometry after reflow and retain portable text anchors',async()=>{
  const {r,doc}=ordinaryBookmarks(),paragraph=doc.querySelectorAll('main p')[1];
  paragraph.getBoundingClientRect=()=>({top:330,height:100,width:500});r.viewport.scrollTop=900;r.addBookmark('개정판에서 이어 읽기');
  const mark=r.metadata.bookmarks.at(-1);assert.equal(mark.anchorTarget.quote,'다음 절 내용');assert.equal(mark.anchorOffset,.2);
  mark.editionPosition='text';delete mark.heading;mark.top=0;paragraph.getBoundingClientRect=()=>({top:900,height:200,width:280});
  const before=structuredClone(r.metadata);assert.equal(await r.jumpBookmark(mark.id),true);assert.equal(r.scrollTop,2080);assert.equal(r.scrollLeft,0);
  assert.deepEqual(r.metadata,before);assert.deepEqual(parseHTML(serializeHTML(doc,r.metadata)).metadata.bookmarks,r.metadata.bookmarks);
});

function partialBook(){
  const manifest={format:'memosuite-book-html-v1',volumes:[{label:'입문',sections:[
    {key:'v0:opening',id:'opening',title:'1부 시작',category:'1부 · 준비'},
    {key:'v0:one',id:'one',title:'(1.1) 첫 장',category:'1부 · 준비 › 첫걸음'},
    {key:'v0:two',id:'two',title:'(1.2) 다음 장',category:'1부 · 준비 › 첫걸음'},
    {key:'v0:part2',id:'part2',title:'2부 시작',category:'2부 · 진행'}]},
    {label:'실전',sections:[{key:'v1:opening',id:'opening',title:'실전 시작',category:'1부 · 활용'}]}]};
  const doc=documentFor(`<html><head><script id="book-manifest" type="application/json">${JSON.stringify(manifest)}</script></head><body data-librememo-anchor="body"><article id="reader-content" data-section="v0:opening"><h1>1부 시작</h1><p>첫머리 공통 문장입니다.</p></article></body></html>`);
  const r=Object.create(Reader.prototype);r.doc=doc;r.initialBookSection='v0:opening';r.metadata={annotations:[]};return {r,doc,manifest};
}
test('legacy opening annotations use the introductory first-part branch and stay there after navigation',()=>{
  const {r,doc}=partialBook();
  const old={id:'old',type:'note',text:'예전 메모',points:[{x:20,y:40}],color:'#334155',width:3,opacity:1};
  const exact={id:'exact',type:'note',anchorTarget:{section:'v0:two'}};
  r.metadata.annotations=[old,exact];const before=structuredClone(r.metadata);
  const location=r.annotationLocation(old);assert.deepEqual(location.path.map(p=>p.title),['입문','1부 · 준비','1부 앞부분']);assert.equal(location.startSection,'v0:opening');assert.equal(location.approximate,true);
  assert.equal(r.annotationLocation(exact).section,'v0:two');assert.equal(r.annotationInSection(old),true);
  doc.getElementById('reader-content').dataset.section='v0:one';
  assert.equal(r.annotationInSection(old),false);assert.deepEqual(r.drawingGeometry(old).points,[]);assert.strictEqual(r.annotationLocation(old),location);
  const tree=r.annotationTree(new Map());assert.equal(tree[0].children[0].children[0].title,'1부 앞부분');assert.equal(tree[0].count,2);assert.deepEqual(r.metadata,before);
});
test('partial book locations retain the deepest known volume/part and prefer recoverable exact IDs and headings',()=>{
  const {r}=partialBook();
  const partial=r.annotationLocation({id:'partial',anchorTarget:{section:'v1:removed'}});
  assert.deepEqual(partial.path.map(p=>p.title),['실전','1부 · 활용','세부 위치 미확인']);assert.equal(partial.startSection,'v1:opening');
  const volume=r.annotationLocation({id:'volume',textAnchor:{section:'v0:removed'}});assert.deepEqual(volume.path.map(p=>p.title),['입문','세부 위치 미확인']);
  assert.equal(r.annotationLocation({id:'id',textAnchor:{section:'two'}}).section,'v0:two');
  assert.equal(r.annotationLocation({id:'fragment',textAnchor:{section:'v0:two/heading'}}).section,'v0:two');
  assert.equal(r.annotationLocation({id:'heading',anchorTarget:{tag:'h1',quote:'(1.2) 다음 장'}}).section,'v0:two');
  assert.equal(r.annotationLocation({id:'ambiguous',textAnchor:{section:'opening'}}),null,'the same ID in two books is not guessed');
  assert.equal(r.annotationLocation({id:'conflict',anchorTarget:{tag:'h1',quote:'(9.9) 다른 곳'}}),null,'a conflicting numbered heading is not assigned to the opening');
});
test('the introduction opening fallback is not a global rename for other books or an initially different chapter',()=>{
  const {r,doc,manifest}=partialBook();r.initialBookSection='v0:one';assert.equal(r.annotationLocation({id:'different'}),null);
  manifest.volumes[0].label='다른 책';doc.getElementById('book-manifest').textContent=JSON.stringify(manifest);r.initialBookSection='v0:opening';assert.equal(r.annotationLocation({id:'other'}),null);
  manifest.volumes[0].label='입문';manifest.volumes[0].sections[1].title='번호 없는 장';doc.getElementById('book-manifest').textContent=JSON.stringify(manifest);assert.equal(r.annotationLocation({id:'no-interval'}),null);
});
test('opening text marks are not repeated on later chapters, and approximate jumps report their precision without changing metadata',async()=>{
  const {r,doc}=partialBook(),quote='첫머리 공통 문장입니다.';
  r.metadata.annotations=[{id:'old-mark',type:'highlight',color:'#edcf67',width:3,opacity:.35,textAnchor:{start:0,end:quote.length,quote}}];
  r.renderDrawingLayer=()=>{};r.observeDynamicDocument=()=>{};r.measure=()=>{};r.render();assert.ok(doc.querySelector('[data-librememo-id="old-mark"]'));
  doc.getElementById('reader-content').dataset.section='v0:one';r.render();assert.equal(doc.querySelector('[data-librememo-id="old-mark"]'),null);
  doc.getElementById('reader-content').dataset.section='v0:opening';const before=structuredClone(r.metadata),notices=[],errors=[];let jumped;
  r.callbacks={onNotice:message=>notices.push(message),onError:error=>errors.push(error.message)};r.jump=element=>jumped=element;
  assert.equal(await r.jumpAnnotation('old-mark'),true);assert.equal(jumped.getAttribute('data-librememo-id'),'old-mark');assert.match(notices[0],/1부 앞부분/);assert.match(notices[0],/확정/);assert.deepEqual(errors,[]);assert.deepEqual(r.metadata,before);
});

test('annotation disclosure state survives view changes and deletion without saving UI state or showing empty groups',()=>{
  const a=sidebar(),before=structuredClone(a.r.metadata);
  a.r.metadata.annotations.push({id:'a2',type:'note',text:'다른 장 메모',color:'#334155'});
  a.r.annotationTree=()=>a.r.metadata.annotations.map((annotation,index)=>({id:annotation.id,title:index?'둘째 장':'첫 장',count:1,children:[],annotations:[annotation]}));
  a.open('annotations');let group=a.doc.querySelector('[data-annotation-group="a1"]');assert.equal(group.hasAttribute('open'),false);
  group.open=true;group.ontoggle();a.choose('search');a.choose('annotations');
  assert.equal(a.doc.querySelector('[data-annotation-group="a1"]').hasAttribute('open'),true);assert.equal(a.doc.querySelector('[data-annotation-group="a2"]').hasAttribute('open'),false);
  a.r.remove=id=>{a.r.metadata.annotations=a.r.metadata.annotations.filter(annotation=>annotation.id!==id);a.open('annotations');};
  a.doc.querySelector('[data-delete-annotation="a1"]').onclick();assert.equal(a.doc.querySelector('[data-annotation-group="a1"]'),null);
  assert.equal(a.doc.querySelector('[data-annotation-group="a2"]').hasAttribute('open'),false);assert.equal(a.calls.saved,0);
  a.r.metadata.annotations=[];a.open('annotations');assert.equal(a.doc.querySelector('[data-annotation-group]'),null);assert.match(a.doc.querySelector('.panel-empty').textContent,/아직 주석/);
  assert.deepEqual(before.annotations[0],{id:'a1',type:'note',color:'#334155',text:'남겨 둔 메모'});
});

test('reselecting annotations folds every level in either sidebar without changing notes, source TOC or body details',()=>{
  for(const native of [false,true]){
    const a=native?collapsibleSidebar():sidebar(),before=structuredClone(a.r.metadata);
    if(native)for(const id of ['part','chapter']){a.doc.getElementById(id).setAttribute('open','');}
    a.r.annotationTree=()=>[{id:'book',title:'책',count:1,annotations:[],children:[{id:'chapter',title:'장',count:1,annotations:a.r.metadata.annotations,children:[]}]}];
    if(native)a.choose('annotations');else a.open('annotations');
    const panel=native?a.r.documentSidebarUI:a.doc.querySelector('#sidebar'),groups=[...panel.querySelectorAll('[data-annotation-group]')];
    for(const group of groups){group.open=true;group.setAttribute('open','');group.ontoggle();}
    a.choose('search');a.choose('annotations');assert.equal(panel.querySelectorAll('[data-annotation-group][open]').length,2,'switching into annotations keeps disclosure state');
    if(native)a.r.refreshDocumentSidebar();else a.open('annotations');
    assert.equal(panel.querySelectorAll('[data-annotation-group][open]').length,2,'automatic rendering keeps disclosure state');
    const current=[...panel.querySelectorAll('[data-annotation-group]')];a.choose('annotations');
    assert.equal(panel.querySelectorAll('[data-annotation-group][open]').length,0);assert.ok(current.every(group=>!group.open));
    assert.deepEqual([...panel.querySelectorAll('[data-annotation-group]')],current,'folding keeps the existing nodes and event handlers');
    assert.equal(panel.hidden,false);assert.equal(panel.sidebarMode,'annotations');assert.equal(panel.querySelector('[data-sidebar-view=annotations]').getAttribute('aria-pressed'),'true');
    a.choose('annotations');assert.equal(panel.querySelectorAll('[data-annotation-group][open]').length,0,'an already folded list stays folded');
    a.choose('search');a.choose('annotations');assert.equal(panel.querySelectorAll('[data-annotation-group][open]').length,0,'folded state survives view changes');
    if(native){assert.equal(a.tree.querySelectorAll('details[open]').length,2);assert.equal(a.doc.querySelector('#body-detail').hasAttribute('open'),true);}
    assert.deepEqual(a.r.metadata,before);assert.equal(a.calls.saved,0);assert.deepEqual(a.calls.annotations,[]);
  }
});

test('annotation reselection folds only the document currently shown by the shared sidebar',()=>{
  const a=sidebar();a.open('annotations');const first=a.doc.querySelector('[data-annotation-group]');first.open=true;first.ontoggle();
  const other={...a.r,metadata:structuredClone(a.r.metadata),annotationTreeOpen:new Map([['document',true]])};a.setReader(other);a.open('annotations');
  assert.equal(a.doc.querySelector('[data-annotation-group]').hasAttribute('open'),true);a.choose('annotations');
  assert.equal(a.doc.querySelector('[data-annotation-group]').hasAttribute('open'),false);assert.equal(a.r.annotationTreeOpen.get('document'),true);assert.equal(other.annotationTreeOpen.get('document')||false,false);
  a.setReader(a.r);a.open('annotations');assert.equal(a.doc.querySelector('[data-annotation-group]').hasAttribute('open'),true);assert.equal(a.calls.saved,0);
});

test('bookmark reselection folds every level in common and native sidebars and keeps annotation, TOC and data state',()=>{
  for(const native of [false,true]){
    const a=native?collapsibleSidebar():sidebar(),panel=native?a.r.documentSidebarUI:a.doc.querySelector('#sidebar'),before=structuredClone(a.r.metadata);
    if(native)for(const id of ['part','chapter']){a.doc.getElementById(id).setAttribute('open','');}
    a.r.bookmarkTree=()=>[{id:'part',title:'1부',count:1,bookmarks:[],children:[{id:'chapter',title:'1장',count:1,bookmarks:a.r.metadata.bookmarks,children:[]}]}];
    if(native)a.choose('bookmarks');else a.open('bookmarks');
    for(const group of panel.querySelectorAll('[data-bookmark-group]')){group.open=true;group.setAttribute('open','');group.ontoggle();}
    a.choose('annotations');for(const group of panel.querySelectorAll('[data-annotation-group]')){group.open=true;group.setAttribute('open','');group.ontoggle();}
    a.choose('bookmarks');assert.equal(panel.querySelectorAll('[data-bookmark-group][open]').length,2,'view transitions retain disclosure state');
    if(native)a.r.refreshDocumentSidebar();else a.open('bookmarks');assert.equal(panel.querySelectorAll('[data-bookmark-group][open]').length,2,'automatic updates keep disclosure state');
    const nodes=[...panel.querySelectorAll('[data-bookmark-group]')];a.choose('bookmarks');assert.equal(panel.querySelectorAll('[data-bookmark-group][open]').length,0);assert.deepEqual([...panel.querySelectorAll('[data-bookmark-group]')],nodes);
    assert.equal(panel.hidden,false);assert.equal(panel.sidebarMode,'bookmarks');assert.equal(panel.querySelector('[data-sidebar-view=bookmarks]').getAttribute('aria-pressed'),'true');a.choose('bookmarks');assert.equal(panel.querySelectorAll('[data-bookmark-group][open]').length,0);
    a.choose('annotations');assert.equal(panel.querySelectorAll('[data-annotation-group][open]').length,1,'bookmark collapse leaves annotation expansion alone');a.choose('search');a.choose('bookmarks');assert.equal(panel.querySelectorAll('[data-bookmark-group][open]').length,0);
    assert.equal(panel.querySelector('[data-sidebar-count=bookmarks]').textContent,'1');assert.deepEqual(a.r.metadata,before);assert.equal(a.calls.saved,0);
    if(native){assert.equal(a.tree.querySelectorAll('details[open]').length,2);assert.equal(a.doc.querySelector('#body-detail').hasAttribute('open'),true);}
  }
});
test('bookmark folding targets the current document and escapes source titles and bookmark text',()=>{
  const a=sidebar();a.r.bookmarkTree=()=>[{id:'part"<',title:'<img src=x onerror=bad()>',count:1,bookmarks:a.r.metadata.bookmarks,children:[]}];a.r.metadata.bookmarks[0].title='<script>bad()</script>';a.open('bookmarks');
  const first=a.doc.querySelector('[data-bookmark-group]');first.open=true;first.ontoggle();assert.equal(first.dataset.bookmarkGroup,'part"<');assert.equal(first.querySelector('.annotation-group-title').textContent,'<img src=x onerror=bad()>');assert.equal(a.doc.querySelector('img,script'),null);assert.equal(a.doc.querySelector('[data-bookmark]').title,'<script>bad()</script>');
  const other={...a.r,bookmarkTreeOpen:new Map([['part"<',true]])};a.setReader(other);a.open('bookmarks');a.choose('bookmarks');assert.equal(a.doc.querySelector('[data-bookmark-group]').hasAttribute('open'),false);assert.equal(a.r.bookmarkTreeOpen.get('part"<'),true);a.setReader(a.r);a.open('bookmarks');assert.equal(a.doc.querySelector('[data-bookmark-group]').hasAttribute('open'),true);
});

test('annotation tree escapes source titles and annotation text',()=>{
  const a=sidebar();a.r.annotationTree=()=>[{id:'a"<',title:'<img src=x onerror=bad()>',count:1,children:[],annotations:a.r.metadata.annotations}];
  a.r.metadata.annotations[0].text='<script>bad()</script>';a.open('annotations');
  assert.equal(a.doc.querySelector('.annotation-group-title').textContent,'<img src=x onerror=bad()>');assert.equal(a.doc.querySelector('.annotation-main').textContent,'<script>bad()</script>');
  assert.equal(a.doc.querySelector('img,script'),null);assert.equal(a.doc.querySelector('[data-annotation-group]').dataset.annotationGroup,'a"<');
});

test('annotation navigation loads only the requested section before rendering and jumping',async()=>{
  installDOM();const doc=documentFor('<html><head><script id="book-manifest" type="application/json">{"format":"memosuite-book-html-v1","volumes":[{"sections":[{"key":"v0:first"},{"key":"v0:next"}]}]}</script></head><body><main><article id="reader-content" data-section="v0:first"></article></main></body></html>');
  let callback,hash,jumped,rendered=0,refreshed=0;const errors=[];
  Object.defineProperty(doc,'defaultView',{value:{MutationObserver:class{constructor(fn){callback=fn;}observe(){}disconnect(){}},location:{set hash(value){hash=value;doc.getElementById('reader-content').dataset.section=decodeURIComponent(value);queueMicrotask(callback);}}}});
  const r=Object.create(Reader.prototype);r.doc=doc;r.metadata={annotations:[{id:'next-note',type:'note',anchorTarget:{section:'v0:next'}}]};r.callbacks={onError:error=>errors.push(error.message)};
  r.refreshDynamicDocument=async()=>{refreshed++;};r.render=()=>{rendered++;doc.getElementById('reader-content').innerHTML='<span data-librememo-id="next-note">A note</span>';};r.measure=()=>{};r.jump=element=>jumped=element;
  assert.equal(await r.jumpAnnotation('next-note'),true);assert.equal(hash,'v0%3Anext');assert.equal(refreshed,1);assert.equal(rendered,1);assert.equal(jumped.dataset.librememoId,'next-note');assert.deepEqual(errors,[]);
  r.metadata.annotations.push({id:'missing',textAnchor:{section:'not-in-book'}});assert.equal(await r.jumpAnnotation('missing'),false);assert.match(errors[0],/目|목차/);assert.equal(r.metadata.annotations.length,2);
});

test('cancelled and timed-out annotation navigation never deletes annotations or jumps to stale content',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});installDOM();
  const doc=documentFor('<html><body><article id="reader-content" data-section="local"><span data-librememo-id="here">Here</span></article></body></html>');
  let jumps=0;const errors=[],observers=[];
  Object.defineProperty(doc,'defaultView',{value:{MutationObserver:class{constructor(){observers.push(this);}observe(){this.connected=true;}disconnect(){this.connected=false;}},location:{hash:''}}});
  const r=Object.create(Reader.prototype);r.doc=doc;r.metadata={annotations:[{id:'there',textAnchor:{section:'remote'}},{id:'here',textAnchor:{section:'local'}}]};
  r.annotationBookPaths=()=>new Map([['remote',[]]]);r.callbacks={onError:error=>errors.push(error.message)};r.jump=()=>jumps++;
  const cancelled=r.jumpAnnotation('there');assert.equal(await r.jumpAnnotation('here'),true);assert.equal(await cancelled,false);assert.equal(errors.length,0);assert.equal(jumps,1);
  const timedOut=r.jumpAnnotation('there');t.mock.timers.tick(15000);assert.equal(await timedOut,false);assert.match(errors[0],/불러오지 못했습니다/);
  assert.ok(observers.every(observer=>!observer.connected));assert.equal(r.metadata.annotations.length,2);assert.equal(jumps,1);assert.equal(r.cancelAnnotationJump,null);
});

test('bookmark navigation waits for the requested chapter before applying its saved zoom-independent coordinates',async()=>{
  installDOM();const {r,doc}=partialBook();let callback,refreshed=0;const errors=[];
  Object.defineProperty(doc,'defaultView',{value:{MutationObserver:class{constructor(fn){callback=fn;}observe(){}disconnect(){}},location:{set hash(value){doc.getElementById('reader-content').dataset.section=decodeURIComponent(value);queueMicrotask(callback);}}}});
  r.zoom=2;r.viewport={scrollTop:0,scrollLeft:0};r.metadata.bookmarks=[{id:'next',title:'다음 장',section:'v0:two',top:320,left:15}];r.callbacks={onError:error=>errors.push(error.message)};r.refreshDynamicDocument=async()=>{refreshed++;};
  const before=structuredClone(r.metadata);assert.equal(await r.jumpBookmark('next'),true);assert.equal(doc.getElementById('reader-content').dataset.section,'v0:two');assert.equal(refreshed,1);assert.equal(r.scrollTop,640);assert.equal(r.scrollLeft,30);assert.deepEqual(r.metadata,before);assert.deepEqual(errors,[]);
  r.zoom=.5;r.viewport.scrollTop=0;assert.equal(await r.jumpBookmark('next'),true);assert.equal(r.scrollTop,160);assert.equal(refreshed,1,'same chapter does not reload');
});
test('bookmark navigation cancels stale work, preserves missing or timed-out bookmarks and explains legacy chapter limits',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});installDOM();const {r,doc}=partialBook(),errors=[],notices=[],observers=[];
  Object.defineProperty(doc,'defaultView',{value:{MutationObserver:class{constructor(){observers.push(this);}observe(){this.connected=true;}disconnect(){this.connected=false;}},location:{hash:''}}});
  r.zoom=1;r.viewport={scrollTop:0,scrollLeft:0};r.callbacks={onError:error=>errors.push(error.message),onNotice:value=>notices.push(value)};r.metadata.bookmarks=[{id:'there',title:'다른 장',section:'v0:two',top:320,left:0},{id:'here',title:'현재 장',section:'v0:opening',top:50,left:0},{id:'missing',title:'없는 장',section:'removed',top:10,left:0},{id:'legacy',title:'이전 북마크',top:20,left:0}];
  const before=structuredClone(r.metadata),cancelled=r.jumpBookmark('there');assert.equal(await r.jumpBookmark('here'),true);assert.equal(await cancelled,false);assert.equal(r.scrollTop,50);assert.deepEqual(errors,[]);
  const timed=r.jumpBookmark('there');t.mock.timers.tick(15000);assert.equal(await timed,false);assert.match(errors.at(-1),/불러오지 못했습니다/);assert.equal(r.scrollTop,50);
  assert.equal(await r.jumpBookmark('missing'),false);assert.match(errors.at(-1),/목차에서 찾지 못했습니다/);assert.equal(r.scrollTop,50);assert.equal(await r.jumpBookmark('legacy'),true);assert.equal(r.scrollTop,20);assert.match(notices.at(-1),/장 정보가 없어/);
  assert.deepEqual(r.metadata,before);assert.ok(observers.every(observer=>!observer.connected));assert.equal(r.cancelAnnotationJump,null);
});

test('the visible source TOC gets inline choices without moving its tree, listeners or text anchors',()=>{
  installDOM();const a=sidebar();
  const doc=documentFor('<html><head></head><body><nav id="reader-nav"><h2>목차</h2><input placeholder="책 전체 검색"><details open><summary>첫 권</summary><a href="#chapter">본문으로</a></details></nav><main><h1 id="chapter">첫 장</h1><h2>목차</h2><p>원래 본문입니다.</p></main></body></html>');
  const toc=doc.querySelector('nav'),tree=doc.querySelector('details'),text=textIndex(doc).text;let clicks=0;tree.querySelector('summary').onclick=()=>clicks++;
  Object.setPrototypeOf(a.r,Reader.prototype);a.r.doc=doc;a.r.tocResize={sidebar:toc};
  a.r.callbacks={onSidebarView:(mode,panel,documentReader)=>a.context.renderSidebar(mode,{panel,embedded:true,documentReader})};
  a.r.setupDocumentSidebar();const panel=a.r.documentSidebarUI;
  assert.strictEqual(toc.firstElementChild,panel);assert.deepEqual([...panel.querySelectorAll('[data-sidebar-view]')].map(button=>button.textContent),['','','1','1']);
  assert.equal(toc.querySelector('h2:not([hidden])').hasAttribute('data-librememo-redundant-toc-title'),true);assert.equal(doc.querySelectorAll('[data-librememo-redundant-toc-title]').length,1);
  assert.equal(doc.querySelector('main h2').hasAttribute('data-librememo-redundant-toc-title'),false);assert.equal(toc.querySelector('input').getAttribute('placeholder'),'책 전체 검색');
  toc.scrollTop=37;a.r.tocStrip=true;a.r.tocExpandedWidth=260;let expanded=0,synced=0;
  a.r.applyTocWidth=width=>{expanded=width;a.r.tocStrip=false;};a.r.syncAfterTocResize=()=>synced++;
  panel.querySelector('[data-sidebar-view=search]').onclick();assert.equal(expanded,260);assert.equal(synced,1);assert.equal(toc.scrollTop,0);
  assert.equal(toc.getAttribute('data-librememo-sidebar-view'),'search');const input=panel.querySelector('#librememo-native-document-search');assert.equal(input.getAttribute('placeholder'),'불러온 부분에서 찾기');assert.equal(input.getAttribute('aria-label'),'불러온 부분 검색어');input.value='원래';input.oninput();a.flush();
  const whole=a.r.documentBookSearchInput;whole.value='책 전체 검색 유지';panel.querySelector('#librememo-native-search-clear').onclick();assert.equal(whole.value,'책 전체 검색 유지');assert.equal(input.value,'');assert.equal(a.r.searchQuery,'');assert.equal(panel.querySelector('#librememo-native-search-clear').hidden,true);
  panel.querySelector('[data-sidebar-view=annotations]').onclick();assert.equal(panel.querySelector('[data-annotation] .annotation-main').textContent,'남겨 둔 메모');assert.equal(panel.querySelector('[data-annotation] .annotation-meta').textContent,'메모');
  panel.querySelector('[data-sidebar-view=outline]').onclick();assert.equal(toc.scrollTop,37);assert.equal(panel.querySelector('.sidebar-content').hidden,false);
  assert.equal(panel.querySelectorAll('.sidebar-bookmarks').length,0);assert.equal(panel.querySelector('#librememo-native-add-bookmark'),null);assert.equal(panel.querySelector('[data-heading]'),null,'the source TOC is not duplicated');
  assert.strictEqual(tree.parentElement,toc);tree.querySelector('summary').onclick();assert.equal(clicks,1);assert.equal(tree.hasAttribute('open'),false);
  assert.equal(textIndex(doc).text,text);a.r.setupDocumentSidebar();assert.equal(toc.querySelectorAll('[data-librememo-doc-sidebar-ui]').length,1);
});
test('native bookmark icon opens its own view and keeps navigation and editing in the same panel',()=>{
  installDOM();const a=sidebar(),doc=documentFor('<html><head></head><body><nav><div id="source-tree">원래 목차</div></nav><main><h1>제목</h1><p>본문</p></main></body></html>');
  Object.setPrototypeOf(a.r,Reader.prototype);a.r.doc=doc;a.r.viewport={scrollTop:0,scrollLeft:0};a.r.tocResize={sidebar:doc.querySelector('nav')};
  a.r.callbacks={onSidebarView:(mode,panel,documentReader)=>a.context.renderSidebar(mode,{panel,embedded:true,documentReader})};
  const actions=[];a.context.toolAction=action=>actions.push(action);a.r.setupDocumentSidebar();
  assert.equal(a.r.documentSidebarUI.querySelector('.sidebar-bookmarks'),null);
  a.r.showDocumentSidebarView('bookmarks');a.r.documentSidebarUI.querySelector('[data-bookmark=b1]').onclick();assert.equal(a.r.scrollTop,480);assert.equal(a.r.scrollLeft,24);
  a.r.documentSidebarUI.querySelector('#librememo-native-add-bookmark').onclick();assert.deepEqual(actions,['bookmark']);
  a.r.showDocumentSidebarView('search');a.r.showDocumentSidebarView('bookmarks');assert.equal(a.r.documentSidebarUI.querySelectorAll('[data-bookmark]').length,1);
  a.r.documentSidebarUI.querySelector('[data-delete-bookmark=b1]').onclick();assert.equal(a.r.metadata.bookmarks.length,0);assert.equal(a.calls.saved,1);
  assert.equal(a.r.documentSidebarUI.querySelector('[data-sidebar-count=bookmarks]').textContent,'0');assert.equal(a.doc.querySelector('#sidebar').hidden,true);assert.ok(doc.querySelector('#source-tree'));
  assert.ok(a.r.documentSidebarUI.querySelector('#librememo-native-add-bookmark'));assert.equal(a.r.documentSidebarUI.querySelector('[data-bookmark]'),null);
});

test('the source book strong title is hidden without removing its drawer close button or chapter labels',()=>{
  installDOM();const a=sidebar();
  const doc=documentFor('<html><head></head><body><nav id="reader-nav"><div class="nav-head"><strong>목차</strong><button id="reader-close">×</button></div><input placeholder="책 전체 검색"><div id="reader-tree"><h2>목차</h2><div class="nav-head"><strong>목차</strong></div><a href="#chapter">목차</a></div></nav><main><h1 id="chapter">목차</h1></main></body></html>');
  const toc=doc.querySelector('nav'),title=toc.querySelector('.nav-head>strong'),close=toc.querySelector('#reader-close'),tree=toc.querySelector('#reader-tree'),before=textIndex(doc).text;let closed=0;close.onclick=()=>closed++;
  Object.setPrototypeOf(a.r,Reader.prototype);a.r.doc=doc;a.r.tocResize={sidebar:toc};
  a.r.callbacks={onSidebarView:(mode,panel,documentReader)=>a.context.renderSidebar(mode,{panel,embedded:true,documentReader})};
  a.r.setupDocumentSidebar();
  assert.strictEqual(doc.querySelector('[data-librememo-redundant-toc-title]'),title);assert.equal(doc.querySelectorAll('[data-librememo-redundant-toc-title]').length,1);
  assert.equal(tree.querySelector('[data-librememo-redundant-toc-title]'),null);assert.equal(doc.querySelector('main [data-librememo-redundant-toc-title]'),null);
  assert.deepEqual([...a.r.documentSidebarUI.querySelectorAll('[data-sidebar-view]')].map(button=>button.textContent),['','','1','1']);
  assert.equal(toc.querySelector('input').getAttribute('placeholder'),'책 전체 검색');assert.strictEqual(toc.querySelector('#reader-close'),close);close.onclick();assert.equal(closed,1);assert.equal(textIndex(doc).text,before);
  const exported=documentFor(serializeHTML(doc,a.r.metadata));
  assert.equal(exported.querySelector('#reader-nav>.nav-head>strong').textContent,'목차');assert.ok(exported.querySelector('#reader-close'));assert.equal(exported.querySelector('[data-librememo-redundant-toc-title]'),null);
  // Without a source header, a chapter's heading must not become the title.
  title.parentElement.remove();a.r.documentSidebarUI.remove();a.r.setupDocumentSidebar();
  assert.equal(tree.querySelector('[data-librememo-redundant-toc-title]'),null);
});

test('opening and exporting strip inline panel state while preserving the source TOC and scripts',()=>{
  installDOM();const html='<html><head><style id="librememo-doc-sidebar-style">[data-librememo-sidebar-view=search]>h2{display:none}</style></head><body><nav id="reader-nav" data-librememo-native-sidebar data-librememo-sidebar-view="search"><section data-librememo-doc-sidebar-ui data-librememo-ui><h2>주석 목록</h2><button>문서 검색</button></section><h2 data-librememo-redundant-toc-title>목차</h2><details open><summary>원래 트리</summary><a href="#chapter">첫 장</a></details></nav><main><h1 id="chapter">본문</h1></main><script>window.originalScript=true</script></body></html>';
  const metadata=parseHTML('<html><head></head><body></body></html>').metadata;
  for(const result of [parseHTML(html,{}, {allowScripts:true}).html,serializeHTML(documentFor(html),metadata)]){
    const doc=documentFor(result);assert.equal(doc.querySelector('[data-librememo-doc-sidebar-ui],#librememo-doc-sidebar-style,[data-librememo-native-sidebar],[data-librememo-sidebar-view],[data-librememo-redundant-toc-title]'),null);
    assert.equal(doc.querySelector('#reader-nav h2').textContent,'목차');assert.equal(doc.querySelector('#reader-nav details').hasAttribute('open'),true);assert.match(result,/window.originalScript=true/);
  }
});

test('sidebar distinguishes slide numbers and part/chapter/section prefixes while preserving text content and escaping',()=>{
  for(const [input,prefix,title] of [
    ['1/15 슬라이드 제목','1/15','슬라이드 제목'],
    ['2/15','2/15',''],
    ['제1부 시작하기','제1부','시작하기'],
    ['1부 시작하기','1부','시작하기'],
    ['제1부 제2장 아키텍처','제1부 제2장','아키텍처'],
    ['1.1장 세부 내용','1.1장','세부 내용'],
    ['2절: 배경 설명','2절:','배경 설명'],
    ['PART 1 바이브 코딩','PART 1','바이브 코딩'],
    ['Chapter 2: Getting Started','Chapter 2:','Getting Started'],
    ['1.1 배경과 목적','1.1','배경과 목적'],
    ['(1.2) 다음 장','(1.2)','다음 장'],
    ['I. 서론','I.','서론'],
    ['① 개요','①','개요'],
  ]){
    const parts=splitOutlinePrefix(input);
    assert.equal(parts?.prefix,prefix,input);
    assert.equal(parts?.title,title,input);
  }
  for(const plain of ['첫 장','두 번째 절','마지막 제목','2026년 사업 계획','3가지 핵심 원칙','100% 활용법','일부 개정안','2026-11-01 회의록']){
    assert.equal(splitOutlinePrefix(plain),null,plain);
    assert.equal(formatOutlineTitle(plain),escapeHTML(plain),plain);
  }
  const a=sidebar();
  a.r.outline=()=>[
    {node:'s1',level:1,title:'1/15 첫 슬라이드 <제목>'},
    {node:'p1',level:1,title:'제1부 시작하기'},
    {node:'c1',level:2,title:'1.1장 세부 구성'},
    {node:'sec1',level:3,title:'2절: 핵심 요약'},
    {node:'plain',level:1,title:'부록 및 참고문헌'},
  ];
  a.open('outline');
  const panel=a.doc.querySelector('#sidebar');
  const first=panel.querySelector('[data-heading="0"]');
  assert.equal(first.textContent,'1/15 첫 슬라이드 <제목>');
  assert.equal(first.querySelector('.outline-prefix')?.textContent,'1/15');
  assert.equal(first.querySelector('.outline-title-text')?.textContent,'첫 슬라이드 <제목>');
  const part=panel.querySelector('[data-heading="1"]');
  assert.equal(part.querySelector('.outline-prefix')?.textContent,'제1부');
  assert.equal(part.querySelector('.outline-title-text')?.textContent,'시작하기');
  const chapter=panel.querySelector('[data-heading="2"]');
  assert.equal(chapter.querySelector('.outline-prefix')?.textContent,'1.1장');
  assert.equal(chapter.querySelector('.outline-title-text')?.textContent,'세부 구성');
  const section=panel.querySelector('[data-heading="3"]');
  assert.equal(section.querySelector('.outline-prefix')?.textContent,'2절:');
  assert.equal(section.querySelector('.outline-title-text')?.textContent,'핵심 요약');
  const plainBtn=panel.querySelector('[data-heading="4"]');
  assert.equal(plainBtn.querySelector('.outline-prefix'),null);
  assert.equal(plainBtn.textContent,'부록 및 참고문헌');
});

test('outline navigation and long presses only rename after choosing the pencil, one title at a time',async()=>{
  installDOM();const a=sidebar();
  const raw='<html><head></head><body><h1 id="c1" data-librememo-anchor="n1">제1장 서론</h1><p data-librememo-anchor="n2">서론 본문 문장입니다.</p><h2 id="c2" data-librememo-anchor="n3">1.1 배경</h2><p data-librememo-anchor="n4">배경 본문 문장입니다.</p></body></html>';
  const parsed=parseHTML(raw),doc=documentFor(parsed.html);
  Object.setPrototypeOf(a.r,Reader.prototype);
  delete a.r.outline;
  a.r.readingHeadingState=undefined;
  a.r.doc=doc;a.r.metadata=parsed.metadata;
  a.r.callbacks={onChange(){a.calls.saved++;}};
  a.r.navigateSourceTarget=a.r.jump;
  a.open('outline');
  const panel=a.doc.querySelector('#sidebar');
  const firstBtn=panel.querySelector('[data-heading="0"]'),toggle=panel.querySelector('[data-outline-rename]');
  const hint=panel.querySelector('[data-outline-rename-hint]'),selector='[data-outline-edit-input]';
  const send=(node,type,fields={})=>{
    const event=a.doc.createEvent('Event');event.initEvent(type,true,true);Object.assign(event,fields);node.dispatchEvent(event);
  };
  assert.equal(firstBtn.textContent,'제1장 서론');
  firstBtn.click();firstBtn.click();send(firstBtn,'dblclick');
  assert.equal(firstBtn.closest('details').hasAttribute('open'),false);
  send(firstBtn,'pointerdown',{button:0,pointerType:'touch'});a.flush();send(firstBtn,'pointerup');firstBtn.click();
  assert.equal(firstBtn.closest('details').hasAttribute('open'),true);
  assert.equal(panel.querySelector(selector),null);
  assert.equal(a.calls.headings.length,3);

  toggle.click();assert.equal(hint.hidden,false);assert.equal(toggle.getAttribute('aria-pressed'),'true');
  send(toggle,'keydown',{key:'Escape'});assert.equal(hint.hidden,true);
  toggle.click();toggle.click();assert.equal(toggle.getAttribute('aria-pressed'),'false');
  toggle.click();send(doc.body,'pointerdown');assert.equal(hint.hidden,true,'clicking the reading pane disarms renaming');
  toggle.click();a.choose('search');assert.equal(toggle.hidden,true);
  a.choose('outline');assert.equal(toggle.hidden,false);assert.equal(hint.hidden,true);

  const first=()=>panel.querySelector('[data-heading="0"]');
  toggle.click();first().click();
  let input=first().querySelector(selector);
  assert.ok(input);assert.equal(input.value,'제1장 서론');assert.equal(hint.hidden,true);
  input.value='취소할 제목';send(input,'keydown',{key:'Escape'});
  assert.equal(a.r.metadata.outlineEdits,undefined);assert.equal(first().textContent,'제1장 서론');
  assert.equal(a.calls.headings.length,3,'choosing an edit target does not navigate');

  toggle.click();first().click();input=first().querySelector(selector);
  input.value='제1장 내가 고친 서론';send(input,'keydown',{key:'Enter',isComposing:true});
  assert.equal(first().querySelector(selector),input);
  send(input,'keydown',{key:'Enter'});
  assert.equal(a.r.metadata.outlineEdits?.length,1);
  assert.equal(a.r.metadata.outlineEdits[0].originalTitle,'제1장 서론');
  assert.equal(a.r.outline()[0].title,'제1장 내가 고친 서론');
  assert.equal(doc.getElementById('c1').textContent,'제1장 서론');
  assert.equal(first().textContent,'제1장 내가 고친 서론');
  const second=panel.querySelector('[data-heading="1"]');
  second.click();assert.equal(panel.querySelector(selector),null);assert.equal(a.calls.headings.length,4);
  toggle.click();second.click();input=second.querySelector(selector);
  input.value='1.1 새로 붙인 배경 제목';send(input,'blur');
  assert.equal(a.r.metadata.outlineEdits?.length,2);
  assert.equal(a.r.outline()[1].title,'1.1 새로 붙인 배경 제목');

  // Exporting and re-parsing preserves outlineEdits while freshAnnotations clears them.
  const exported=serializeHTML(doc,a.r.metadata);
  const reopened=parseHTML(exported);
  assert.equal(reopened.metadata.outlineEdits?.length,2);
  assert.equal(reopened.metadata.outlineEdits[0].title,'제1장 내가 고친 서론');
  const fresh=parseHTML(exported,{},{freshAnnotations:true});
  assert.equal(fresh.metadata.outlineEdits,undefined);

  // Restoring original title removes the edit entry.
  a.r.editOutlineItem(0,'제1장 서론');
  a.r.editOutlineItem(1,'1.1 배경');
  assert.equal(a.r.metadata.outlineEdits,undefined);
});

test('embedded native TOC items can be edited without shifting textIndex offsets or altering exported source TOC',async()=>{
  installDOM();const a=sidebar();
  const manifest={format:'book-html-v1',volumes:[{book:'v1',label:'1권 입문',sections:[{key:'v0:s1',id:'s1',title:'첫 장',category:'제1부'}]}]};
  const html=`<html><head></head><body><nav id="reader-nav"><div id="reader-tree"><details open><summary data-librememo-anchor="n1">1권 입문</summary><details open><summary data-librememo-anchor="n2">제1부</summary><a href="#v0%3As1" data-section="v0:s1" data-librememo-anchor="n3">첫 장</a></details></details></div></nav><article id="reader-content" data-section="v0:s1"><h1 data-librememo-anchor="n4">첫 장</h1><p data-librememo-anchor="n5">본문 내용입니다.</p></article><script id="book-manifest" type="application/json">${JSON.stringify(manifest)}</script><script id="book-volume-0" type="application/octet-stream">data</script><script>window.inflateBook=true;</script></body></html>`;
  const doc=documentFor(html),beforeIndex=textIndex(doc);
  Object.setPrototypeOf(a.r,Reader.prototype);
  a.r.doc=doc;a.r.tocResize={sidebar:doc.getElementById('reader-nav')};
  a.r.metadata={annotations:[{id:'a1',type:'highlight',color:'#edcf67',width:3,opacity:.35,textAnchor:{start:0,end:2,quote:'본문',section:'v0:s1'}}],bookmarks:[{id:'b1',title:'북마크',top:0,left:0,section:'v0:s1'}],view:{}};
  a.r.callbacks={onChange(){a.calls.saved++;},onSidebarView:(mode,panel,documentReader)=>a.context.renderSidebar(mode,{panel,embedded:true,documentReader})};
  a.r.setupDocumentSidebar();

  const summary=doc.querySelector('#reader-tree summary');
  const link=doc.querySelector('#reader-tree a');
  const toggle=doc.querySelector('[data-outline-rename]');
  assert.equal(a.r.handleTocDblClick({target:link}),false);
  link.click();assert.equal(link.querySelector('[data-outline-edit-input]'),null);
  toggle.click();link.click();
  const input=link.querySelector('[data-outline-edit-input]');
  assert.ok(input);
  assert.equal(textIndex(doc).text,beforeIndex.text,'textIndex is unchanged while editing');
  input.value='1장 사용자 수정 제목';
  const enter=doc.createEvent('Event');enter.initEvent('keydown',true,true);enter.key='Enter';
  input.dispatchEvent(enter);

  assert.equal(link.textContent,'1장 사용자 수정 제목');
  toggle.click();link.querySelector('[data-librememo-toc-edit]').click();
  const renamedInput=link.querySelector('[data-outline-edit-input]');
  assert.equal(renamedInput.value,'1장 사용자 수정 제목','a renamed label remains editable');
  renamedInput.value='저장하지 않을 이름';
  const escape=doc.createEvent('Event');escape.initEvent('keydown',true,true);escape.key='Escape';renamedInput.dispatchEvent(escape);
  assert.equal(link.textContent,'1장 사용자 수정 제목');
  assert.equal(toggle.getAttribute('aria-pressed'),'false');
  assert.equal(textIndex(doc).text,beforeIndex.text,'textIndex remains identical after editing embedded TOC');
  assert.deepEqual(textIndex(doc).nodes.map(n=>[n.start,n.end]),beforeIndex.nodes.map(n=>[n.start,n.end]));

  a.r.editTocSidebarNode(summary,'제1권 새 이름');
  assert.equal(summary.textContent,'제1권 새 이름');
  const paths=a.r.annotationBookPaths();
  assert.deepEqual(paths.get('v0:s1').map(p=>p.title),['제1권 새 이름','제1부','1장 사용자 수정 제목']);

  const exported=documentFor(serializeHTML(doc,a.r.metadata));
  assert.equal(exported.querySelector('#reader-tree summary').textContent,'1권 입문','exported source DOM keeps original TOC text');
  assert.equal(exported.querySelector('#reader-tree a').textContent,'첫 장','exported source DOM keeps original chapter link text');
  assert.equal(exported.querySelector('[data-librememo-toc-original],[data-librememo-toc-edit],[data-librememo-toc-edited]'),null);
});

test('office page documents do not render synthetic page headings in the main pane and sidebar clicks jump to the exact page section',()=>{
  installDOM();const a=sidebar();
  const doc=documentFor('<html><head></head><body><main><article data-office-pages data-rhwp><section class="office-page" id="rhwp-page-1" data-page-title="1쪽"><svg viewBox="0 0 800 1100"></svg></section><section class="office-page" id="rhwp-page-2" data-page-title="2쪽"><svg viewBox="0 0 800 1100"></svg></section><section class="office-page" id="rhwp-page-3"><h2 id="legacy-page-3">3쪽</h2><svg viewBox="0 0 800 1100"></svg></section></article></main></body></html>');
  const pages=[...doc.querySelectorAll('.office-page')];
  pages.forEach((p,i)=>{p.getClientRects=()=>[{top:i*900,height:860}];p.getBoundingClientRect=()=>({top:i*900,left:0,width:800,height:860});});
  const legacyH2=doc.getElementById('legacy-page-3');
  legacyH2.getClientRects=()=>[];legacyH2.getBoundingClientRect=()=>({top:0,left:0,width:0,height:0});
  Object.setPrototypeOf(a.r,Reader.prototype);delete a.r.outline;delete a.r.jump;
  Object.defineProperties(a.r,{scrollTop:{value:0,writable:true},scrollLeft:{value:0,writable:true}});
  a.r.doc=doc;a.r.nativeScroll=true;a.r.zoom=1;a.r.linkHistory=[];
  a.r.plainReadingButtons={};a.r.layerOrigin=()=>({top:0,left:0});a.r.revealNestedScroll=()=>{};a.r.updateReadingControls=()=>{};
  assert.match(a.r.baseEditorStyle(),/article\[data-office-pages\]>\.office-page>h2\{display:none!important\}/);
  const items=a.r.outline();
  assert.deepEqual(items.map(i=>i.title),['1쪽','2쪽','3쪽']);
  assert.deepEqual(items.map(i=>i.node),pages);
  assert.equal(a.r.navigateSourceTarget(items[2].node),true);
  assert.equal(a.r.scrollTop,1788);
  assert.equal(a.r.readingHeadingState().current,2);
  assert.equal(a.r.jumpToHash('#legacy-page-3'),true);
  assert.equal(a.r.scrollTop,1788);
  assert.equal(a.r.readingHeadingState().current,2);
});

test('YouTube outline timestamps take the subtitle time colour when the reader and app themes agree',()=>{
  const a=sidebar();const yt={...a.r,metadata:{...a.r.metadata,youtube:{videoId:'dQw4w9WgXcQ'}},outline:()=>[{node:'h',level:1,title:'1:40 Then what'}],doc:{documentElement:{}},resolvedReadingTheme:()=>'dark',readingTheme:()=>'dark'};
  a.context.getComputedStyle=()=>({getPropertyValue:name=>name==='--librememo-reader-muted'?' #a5adbc':''});
  a.doc.documentElement.dataset.theme='dark';a.setReader(yt);a.open('outline');
  const panel=a.doc.querySelector('#sidebar');
  assert.equal(panel.hasAttribute('data-youtube-outline'),true);assert.equal(panel.style.getPropertyValue('--youtube-time'),'#a5adbc');
  assert.equal(panel.querySelector('.outline-time')?.textContent,'1:40');assert.equal(panel.querySelector('.outline-item').textContent,'1:40 Then what');
  a.doc.documentElement.dataset.theme='light';a.context.youtubeOutlineStyle(panel,yt);assert.equal(panel.style.getPropertyValue('--youtube-time')||'','','a dark reader beside a light sidebar falls back to the sidebar grey');
  a.setReader(a.r);a.open('outline');assert.equal(panel.hasAttribute('data-youtube-outline'),false,'ordinary documents keep the outline prefix colour');
});
test('YouTube outline timestamps never wrap inside the sidebar row',async()=>{
  const {readFile}=await import('node:fs/promises');
  const css=await readFile(new URL('../public/design.tailwind.css',import.meta.url),'utf8');
  const rule=css.match(/\[data-youtube-outline\] \.outline-time\{([^}]*)\}/)?.[1]||'';
  for(const part of ['white-space:nowrap','overflow-wrap:normal','flex:none'])assert.ok(rule.includes(part),part);
});

test('annotation search combines quote, memo, heading, colour and video time in either sidebar without touching marks', () => {
  for (const embedded of [false, true]) {
    const a = embedded ? collapsibleSidebar() : sidebar();
    const panel = embedded ? a.r.documentSidebarUI : a.doc.querySelector('#sidebar');
    const notes = [
      {id:'highlight',type:'highlight',color:'#FDE047',textAnchor:{quote:'다시 읽을 문장'}},
      {id:'area',type:'area',color:'#ff7600',anchorTarget:{quote:'도표 속 단어'}},
      {id:'note',type:'note',color:'#fde047',text:'다시 확인',textAnchor:{quote:'선택한 구절'}},
      {id:'video',type:'note',color:'#fde047',text:'발표 장면',videoAnchor:{videoId:'M7lc1UVf-VE',seconds:83}}
    ];
    a.r.metadata.annotations = notes;
    const group = (title, annotations) => ({id:title, title, annotations, children:[]});
    a.r.annotationTree = () => [group('첫 장',notes.slice(0,3)),group('둘째 장',notes.slice(3))];
    let contextCalls = 0;
    a.r.annotationContexts = () => {
      contextCalls++;
      return new Map([['area',{heading:'그림 1',quote:'도표 속 단어'}]]);
    };
    a.context.preferences.annotation = {paletteId:'p',highlightColorNames:{p:{'#fde047':'핵심','#ff7600':'핵심'}}};
    const original = structuredClone(a.r.metadata);
    if (embedded) a.choose('annotations'); else a.open('annotations');
    const q = panel.querySelector('[data-annotation-query]');
    const select = panel.querySelector('[data-annotation-color]');
    const visible = () => [...panel.querySelectorAll('.annotation-row:not([hidden]) [data-annotation]')].map(e => e.dataset.annotation);
    const groupFor = name => panel.querySelector('[data-annotation-group="' + name + '"]');
    const query = value => {q.value = value; q.oninput();};
    const filter = value => {
      for (const option of select.querySelectorAll('option')) option.toggleAttribute('selected', option.value === value);
      select.onchange();
    };
    assert.equal(select.querySelectorAll('option').length, 2, 'colours sharing a name are one category');
    query('다시'); assert.deepEqual(visible(), ['highlight','note']);
    assert.ok(groupFor('둘째 장').hidden);
    assert.ok(groupFor('첫 장').hasAttribute('open'), 'matching chapters open for navigation');
    assert.equal(groupFor('첫 장').querySelector('.annotation-group-count').textContent, '2');
    filter('#fde047'); assert.deepEqual(visible(), ['highlight']);
    query('첫 장 핵심 도표'); assert.deepEqual(visible(), ['area']);
    query('첫 장 확인'); assert.deepEqual(visible(), []);
    assert.equal(panel.querySelector('[data-annotation-missing]').hidden, false);
    filter(''); assert.deepEqual(visible(), ['note']);
    panel.querySelector('[data-annotation=note]').onclick();
    assert.deepEqual(a.calls.annotations, ['note']);
    query('1:23 장면'); assert.deepEqual(visible(), ['video']);
    query('선택한 구절'); assert.deepEqual(visible(), ['note']);
    assert.equal(contextCalls, 1, 'typing reuses the existing location tree and searchable annotation fields');
    panel.querySelector('[data-annotation-clear]').onclick();
    assert.equal(q.value, ''); assert.deepEqual(visible(), ['highlight','area','note','video']);
    assert.equal(panel.querySelector('[data-annotation-count]').hidden, true);
    assert.equal(groupFor('첫 장').hasAttribute('open'), false, 'the original unfiltered folds are restored');
    filter('#fde047'); assert.deepEqual(visible(), ['highlight','area']);
    // A renamed category also updates an already-open embedded panel when returning to its tab.
    a.context.preferences.annotation.highlightColorNames.p = {'#fde047':'인용'};
    if (embedded) a.context.restoreSidebar(); else a.context.refreshAnnotationFilters();
    assert.ok(select.querySelector('option[value="#fde047"]').textContent.includes('인용'));
    assert.deepEqual(visible(), ['highlight']);
    assert.strictEqual(panel.querySelector('[data-annotation-query]'), q);
    assert.deepEqual(a.r.metadata, original);
    assert.equal(a.calls.saved, 0);
  }
});

test('a search belongs to its document when switching between open documents', () => {
  const a = sidebar(), first = a.r;
  const second = {...first, metadata:structuredClone(first.metadata)};
  a.open('annotations');
  const q = () => a.doc.querySelector('[data-annotation-query]');
  q().value = '메모'; q().oninput();
  a.setReader(second); a.open('annotations'); assert.equal(q().value, '');
  q().value = '다른 검색'; q().oninput();
  a.setReader(first); a.open('annotations'); assert.equal(q().value, '메모');
});

test('saving a matching annotation refreshes an active search and reveals its formerly empty chapter', () => {
  const a = sidebar();
  a.r.metadata.annotations = [
    {id:'first',type:'note',color:'#334155',text:'찾을 말'},
    {id:'second',type:'note',color:'#334155',text:'다른 글'}
  ];
  a.r.annotationTree = () => a.r.metadata.annotations.slice(0,2).map((note,index) => ({
    id:note.id,title:index ? '다음 장' : '처음 장',annotations:index ? a.r.metadata.annotations.slice(1) : [note],children:[]
  }));
  a.open('annotations');
  const input = a.doc.querySelector('[data-annotation-query]');
  input.value = '찾을 말'; input.oninput();
  assert.equal(a.doc.querySelector('[data-annotation-group=second]').hidden,true);
  a.r.metadata.annotations.push({id:'new',type:'note',color:'#334155',text:'새로 찾을 말'});
  a.open('annotations');
  const nextChapter = a.doc.querySelector('[data-annotation-group=second]');
  assert.strictEqual(a.doc.querySelector('[data-annotation-query]'),input);
  assert.equal(nextChapter.hidden, false); assert.equal(nextChapter.hasAttribute('open'), true);
  assert.equal(a.doc.querySelector('[data-annotation-count]').textContent,'2개 결과');
  assert.equal(nextChapter.querySelector('[data-annotation=new]').parentElement.hidden,false);
});

test('formatBookVolumeSummary reports part, chapter and section totals across book structures and languages',async()=>{
  const makeSections=(specs)=>specs.flatMap(([category,count],gi)=>Array.from({length:count},(_,i)=>({key:`s-${gi}-${i}`,category,title:`${gi+1}.${i+1}`})));
  const intro={label:'바이브 코딩 입문',sections:makeSections([['1부 · 시작',4],['2부 · 도구',3],['3부 · 만들기',3],['4부 · 키우기',3],['5부 · 다음',3],['6부 · 세상',5],['부록',3]])};
  assert.equal(formatBookVolumeSummary(intro),'총 6부 24장');

  const practicalSections=[
    ...makeSections([['0부 · 읽는 길 › 경험에 따라',2],['0부 · 읽는 길 › 하는 일에 따라',2]]),
    ...Array.from({length:44},(_,p)=>({key:`p-${p}`,category:`${p+1}부 · 파트 › ${p+1}장 · 챕터`,title:`${p+1}.1`})),
    ...Array.from({length:453},(_,c)=>({key:`c-${c}`,category:`44부 · 파트 › ${c+45}장 · 챕터`,title:`${c+45}.1`})),
    ...Array.from({length:3954},(_,i)=>({key:`e-${i}`,category:'44부 · 파트 › 497장 · 챕터',title:`497.${i+2}`})),
  ];
  assert.equal(practicalSections.length,4455);
  assert.equal(formatBookVolumeSummary({label:'바이브 코딩 실전',sections:practicalSections}),'총 44부 497장 4,455절');

  const examples={label:'바이브 코딩 예제집',sections:makeSections([['0부 · 쓰는 법 › 예제를 읽고 따라 하는 법',2],['1부 · 시작 › 1부의 예제 지도',1],['1부 · 시작 › 1장 · 가볍게',4],['2부 · 생활 › 2장 · 업무',5]])};
  assert.equal(formatBookVolumeSummary(examples),'총 2부 2장 12절');

  const twoTierChapter={label:'장 중심 책',sections:makeSections([['1장 · 첫 장',6],['2장 · 둘째 장',8]])};
  assert.equal(formatBookVolumeSummary(twoTierChapter),'총 2장 14절');

  const flat={label:'단권 책',sections:makeSections([['',12]])};
  assert.equal(formatBookVolumeSummary(flat),'총 12장');

  const englishBook={label:'Vibe Coding, from Scratch',sections:makeSections([['Part 1 · Before',4],['Part 2 · Tools',4],['Part 3 · Build',4],['Part 4 · Grow',4],['Part 5 · Next',4],['Part 6 · World',2],['Appendix',2]])};
  assert.equal(formatBookVolumeSummary(englishBook),'총 6부 24장');
  const prevLang=language();
  try{
    await loadLanguage('en');
    assert.equal(formatBookVolumeSummary(englishBook),'Total 6 parts · 24 chapters');
    assert.equal(formatBookVolumeSummary({label:'Practical',sections:practicalSections}),'Total 44 parts · 497 chapters · 4,455 sections');
    assert.equal(formatBookVolumeSummary(twoTierChapter),'Total 2 chapters · 14 sections');
    assert.equal(formatBookVolumeSummary(flat),'Total 12 chapters');
  }finally{useLanguage(prevLang);}
});

test('book volume summaries enhance top-level TOC badges without shifting textIndex offsets or altering exported HTML',async()=>{
  installDOM();const a=sidebar();
  const introSections=Array.from({length:24},(_,i)=>({key:`v0:s${i}`,category:i<21?`${Math.min(6,Math.floor(i/3)+1)}부 · 제목`:'부록',title:`장 ${i+1}`}));
  const practicalSections=[
    {key:'v1:intro',category:'0부 · 읽는 길 › 경험에 따라',title:'길 1'},
    ...Array.from({length:11},(_,i)=>({key:`v1:s${i}`,category:i<4?'1부 · 파트 › 1장 · 챕터':i<8?'1부 · 파트 › 2장 · 챕터':'2부 · 파트 › 3장 · 챕터',title:`절 ${i+1}`})),
  ];
  const manifest={format:'book-html-v1',volumes:[{book:'vibe',label:'바이브 코딩 입문',sections:introSections},{book:'vibe2',label:'바이브 코딩 실전',sections:practicalSections}]};
  const html=`<html><head></head><body><nav id="reader-nav"><div id="reader-tree"><details class="toc-volume"><summary data-librememo-anchor="n1">바이브 코딩 입문<small>24</small></summary><div class="toc-children"><details class="toc-part"><summary>1부 · 제목<small>3</small></summary></details></div></details><details class="toc-volume"><summary data-librememo-anchor="n2">바이브 코딩 실전<small>12</small></summary></details></div></nav><article id="reader-content" data-section="v0:s0"><p data-librememo-anchor="n3">본문 문장입니다.</p></article><script id="book-manifest" type="application/json">${JSON.stringify(manifest)}</script><script id="book-volume-0" type="application/octet-stream">data</script><script id="book-volume-1" type="application/octet-stream">data</script><script>window.inflateBook=true;</script></body></html>`;
  const doc=documentFor(html),beforeIndex=textIndex(doc);
  Object.setPrototypeOf(a.r,Reader.prototype);
  a.r.doc=doc;a.r.tocResize={sidebar:doc.getElementById('reader-nav')};
  a.r.metadata={annotations:[],bookmarks:[],view:{}};
  a.r.callbacks={onChange(){a.calls.saved++;},onSidebarView:(mode,panel,documentReader)=>a.context.renderSidebar(mode,{panel,embedded:true,documentReader})};
  a.r.setupDocumentSidebar();

  const badges=[...doc.querySelectorAll('#reader-tree > details.toc-volume > summary > small')];
  assert.equal(badges.length,2);
  assert.equal(badges[0].querySelector('[data-librememo-toc-count-label]')?.textContent,'총 6부 24장');
  assert.equal(badges[0].querySelector('[data-librememo-toc-count-raw]')?.textContent,'24');
  assert.equal(badges[0].querySelector('[data-librememo-toc-count-raw]')?.hidden,true);
  assert.equal(badges[1].querySelector('[data-librememo-toc-count-label]')?.textContent,'총 2부 3장 12절');
  // Sub-part badges stay untouched.
  const subBadge=doc.querySelector('details.toc-part > summary > small');
  assert.equal(subBadge.textContent,'3');
  assert.equal(subBadge.hasAttribute('data-librememo-toc-count'),false);

  // textIndex offsets and originalTocNodeTitle stay 100% identical.
  assert.equal(textIndex(doc).text,beforeIndex.text);
  assert.deepEqual(textIndex(doc).nodes.map(n=>[n.start,n.end]),beforeIndex.nodes.map(n=>[n.start,n.end]));
  const firstSummary=doc.querySelector('#reader-tree > details.toc-volume > summary');
  assert.equal(a.r.originalTocNodeTitle(firstSummary),'바이브 코딩 입문24');

  // Re-applying after runtime rebuild restores formatted badge cleanly.
  badges[0].removeAttribute('data-librememo-toc-count');
  badges[0].textContent='24';
  a.r.onRuntimePatch();
  assert.equal(badges[0].querySelector('[data-librememo-toc-count-label]')?.textContent,'총 6부 24장');

  // Cancelling a TOC rename with Escape restores the volume summary without leaking edited state.
  await a.r.startTocNodeEdit(firstSummary);
  const input=firstSummary.querySelector('[data-outline-edit-input]');
  assert.equal(input.value,'바이브 코딩 입문 총 6부 24장');
  const escEvent=doc.createEvent('Event');escEvent.initEvent('keydown',true,true);escEvent.key='Escape';
  input.dispatchEvent(escEvent);
  assert.equal(firstSummary.hasAttribute('data-librememo-toc-edited'),false);
  assert.equal(firstSummary.querySelector('[data-librememo-toc-count-label]')?.textContent,'총 6부 24장');

  // Exporting HTML restores original bare numeric <small> without leaking attributes.
  const exported=documentFor(serializeHTML(doc,a.r.metadata));
  const exportedBadges=[...exported.querySelectorAll('#reader-tree > details.toc-volume > summary > small')];
  assert.deepEqual(exportedBadges.map(el=>el.textContent),['24','12']);
  assert.equal(exported.querySelector('[data-librememo-toc-count],[data-librememo-toc-count-raw],[data-librememo-toc-count-label]'),null);
});

test('whole-book search replaces legacy help empty-result text without shifting textIndex offsets or altering exported HTML',async()=>{
  assert.equal(normalizeBookSearchEmptyMessage('일치하는 도움말이 없습니다.'),'검색 결과가 없습니다.');
  assert.equal(normalizeBookSearchEmptyMessage('일치하는 도움말이 없습니다'),'검색 결과가 없습니다.');
  assert.equal(normalizeBookSearchEmptyMessage('일치하는 도움말 항목이 없습니다.'),'검색 결과가 없습니다.');
  assert.equal(normalizeBookSearchEmptyMessage('검색된 도움말이 없습니다.'),'검색 결과가 없습니다.');
  assert.equal(normalizeBookSearchEmptyMessage('일치하는 도움말이 없습니다. 다른 검색어를 입력하세요.'),'검색 결과가 없습니다. 다른 검색어를 입력하세요.');
  assert.equal(normalizeBookSearchEmptyMessage('0개 장 검색됨'),'');
  assert.equal(normalizeBookSearchEmptyMessage('도움말 안내'),'');
  const prevLang=language();
  try{
    await loadLanguage('en');
    assert.equal(normalizeBookSearchEmptyMessage('일치하는 도움말이 없습니다.'),'No results.');
    assert.equal(normalizeBookSearchEmptyMessage('No matching help topics.'),'No results.');
  }finally{useLanguage(prevLang);}

  installDOM();const a=sidebar();
  const manifest={format:'book-html-v1',volumes:[{label:'1권',sections:[{key:'v0:s1',title:'일치하는 도움말이 없습니다.'}]}]};
  const html=`<html><head></head><body><nav id="reader-nav"><h2>목차</h2><input id="reader-search" placeholder="책 전체 검색"><div id="reader-search-status"></div><div id="reader-tree"><details><summary>일치하는 도움말이 없습니다.</summary><a href="#v0%3As1">일치하는 도움말이 없습니다.</a></details></div></nav><main><article id="reader-content" data-section="v0:s1"><p>본문 문장입니다.</p></article></main><script id="book-manifest" type="application/json">${JSON.stringify(manifest)}</script><script id="book-volume-0" type="application/octet-stream">data</script><script>window.inflateBook=true;</script></body></html>`;
  const doc=documentFor(html);
  Object.setPrototypeOf(a.r,Reader.prototype);
  a.r.doc=doc;a.r.tocResize={sidebar:doc.getElementById('reader-nav')};
  a.r.metadata={annotations:[],bookmarks:[],view:{}};
  a.r.callbacks={onChange(){a.calls.saved++;},onSidebarView:(mode,panel,documentReader)=>a.context.renderSidebar(mode,{panel,embedded:true,documentReader})};
  a.r.setupDocumentSidebar();
  a.r.showDocumentSidebarView('search');

  const input=doc.getElementById('reader-search');
  const status=doc.getElementById('reader-search-status');
  const tree=doc.getElementById('reader-tree');
  // Actual TOC summary/link entries are never rewritten even if their title matches.
  assert.equal(tree.querySelector('summary').textContent,'일치하는 도움말이 없습니다.');
  assert.equal(tree.querySelector('a').textContent,'일치하는 도움말이 없습니다.');

  // Simulate a standalone book rendering legacy "일치하는 도움말이 없습니다." on 0 hits.
  input.value='없는단어';
  status.textContent='일치하는 도움말이 없습니다.';
  tree.innerHTML='<p class="empty">일치하는 도움말이 없습니다.</p>';
  const beforeEmptyIndex=textIndex(doc);
  a.r.syncDocumentBookSearchResults();
  a.r.onRuntimePatch();

  const emptyParagraph=tree.querySelector('p.empty');
  assert.equal(emptyParagraph.hasAttribute('data-librememo-book-search-empty'),true);
  assert.equal(emptyParagraph.querySelector('[data-librememo-book-search-empty-label]')?.textContent,'검색 결과가 없습니다.');
  assert.equal(emptyParagraph.querySelector('[data-librememo-book-search-empty-raw]')?.textContent,'일치하는 도움말이 없습니다.');
  assert.equal(emptyParagraph.querySelector('[data-librememo-book-search-empty-raw]')?.hidden,true);
  assert.equal(status.querySelector('[data-librememo-book-search-empty-label]')?.textContent,'검색 결과가 없습니다.');
  assert.equal(status.querySelector('[data-librememo-book-search-empty-raw]')?.hidden,true);

  // textIndex offsets remain 100% invariant.
  assert.equal(textIndex(doc).text,beforeEmptyIndex.text);
  assert.deepEqual(textIndex(doc).nodes.map(n=>[n.start,n.end]),beforeEmptyIndex.nodes.map(n=>[n.start,n.end]));

  // HTML export removes LibreMemo empty-label wrappers and restores original nodes cleanly.
  const exported=documentFor(serializeHTML(doc,a.r.metadata));
  assert.equal(exported.querySelector('[data-librememo-book-search-empty],[data-librememo-book-search-empty-raw],[data-librememo-book-search-empty-label]'),null);
  assert.equal(exported.querySelector('#reader-tree p.empty')?.textContent,'일치하는 도움말이 없습니다.');
  assert.equal(exported.querySelector('#reader-search-status')?.textContent,'일치하는 도움말이 없습니다.');

  // Subsequent normal status text clears stale attribute cleanly.
  status.textContent='3개 장 검색됨';
  a.r.onRuntimePatch();
  assert.equal(status.hasAttribute('data-librememo-book-search-empty'),false);
  assert.equal(status.textContent,'3개 장 검색됨');
});
