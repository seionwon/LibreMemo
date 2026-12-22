import test from 'node:test';
import assert from 'node:assert/strict';
import {Reader} from '../public/src/reader.js';
import {READING_FONTS} from '../public/src/model.js';
import {parseHTML,serializeHTML,textIndex} from '../public/src/document.js';
import {documentFor,installDOM} from './dom.mjs';
installDOM();
function fixture(header=''){
  const outer=documentFor('<html><head></head><body><div id="host"><div class="reader-viewport"></div></div></body></html>');
  const doc=documentFor('<html><head></head><body>'+header+'<main><p data-librememo-anchor="n0">본문 그대로 보존.</p></main></body></html>');
  const r=Object.create(Reader.prototype),calls=[];
  Object.assign(r,{host:outer.querySelector('#host'),doc,zoom:1.25,topbarNode:doc.querySelector('header'),metadata:{annotations:[],view:{}},callbacks:{onReadingAction:(action,node)=>calls.push({action,node})}});
  return {r,doc,outer,calls};
}
test('a native sidebar with an app toolbar stays inside the iframe at manual zoom',()=>{
  const {r,doc}=fixture(),before=doc.body.textContent;
  Object.assign(r,{nativeScroll:true,naturalWidth:1100,zoom:.5,viewport:{clientWidth:1280,clientHeight:800},frame:{style:{}},sizer:{style:{}},tocResize:{sidebar:doc.querySelector('main')},syncAnnotationPicking(){},updateReadingControls(){}});
  r.applyZoom();assert.equal(r.frame.style.width,'2560px');assert.equal(r.sizer.style.width,'1280px');
  r.zoom=1;r.applyZoom();assert.equal(r.frame.style.width,'1280px');assert.equal(r.sizer.style.width,'1280px');assert.equal(doc.body.textContent,before);
});
test('the app menu opens a closed compact native sidebar before toggling it shut',()=>{
  const {r,doc}=fixture(),widths=[];doc.documentElement.setAttribute('data-librememo-compact-ui','');
  Object.assign(r,{documentSidebarUI:doc.querySelector('main'),tocStrip:false,tocExpandedWidth:300,tocResize:{sidebar:doc.querySelector('main')},applyTocWidth:width=>widths.push(width),showDocumentSidebarView(){},syncAfterTocResize(){},updateReadingControls(){}});
  r.toggleDocumentSidebar();assert.equal(doc.documentElement.hasAttribute('data-librememo-sidebar-open'),true);r.toggleDocumentSidebar();assert.equal(doc.documentElement.hasAttribute('data-librememo-sidebar-open'),false);assert.deepEqual(widths,[300,8]);
});
test('speaker precedes the A+, reset, A− group while zoom and source font handlers stay intact',()=>{
  const {r,doc,calls}=fixture('<header class="topbar"><strong>책</strong><div class="controls"><button id="prev">‹</button><button id="font">A−</button><button>A+</button></div></header>');
  const smaller=doc.querySelector('#font'),larger=smaller.nextElementSibling,handler=()=>{};smaller.onclick=handler;
  const text=textIndex(doc).text;r.setupReadingControls();
  assert.equal(r.readingControls.parentElement,doc.querySelector('.controls'));
  assert.equal(r.zoomControl.textContent,'125%');assert.equal(doc.querySelectorAll('[data-action=zoom]').length,1);
  assert.equal(doc.querySelectorAll('[data-action=speak]').length,1);assert.strictEqual(smaller.onclick,handler);
  assert.equal(larger.previousElementSibling,r.speechControls);assert.equal(r.speechControls.previousElementSibling.id,'prev');
  assert.equal(larger.nextElementSibling.textContent,'A');assert.equal(larger.nextElementSibling.nextElementSibling,smaller);
  assert.equal(larger.querySelector('[data-librememo-font-glyph]').textContent,'+');
  assert.equal(smaller.querySelector('[data-librememo-font-glyph]').textContent,'−');
  assert.equal(larger.querySelector('[data-librememo-font-original]').hidden,true);
  assert.equal(smaller.querySelector('[data-librememo-font-original]').hidden,true);
  assert.equal(r.speechControl.textContent,'');assert.ok(r.speechControl.querySelector('svg path'));assert.equal(r.speechControl.getAttribute('aria-label'),'소리내어 읽기 (TTS 툴바)');
  assert.equal(textIndex(doc).text,text.replace('A−A+','A+A−'));assert.equal(r.host.classList.contains('reader-controls-row'),false);
  r.zoomControl.onclick();assert.deepEqual(calls,[{action:'zoom',node:r.zoomControl}]);
  r.setupReadingControls();assert.equal(doc.querySelectorAll('[data-librememo-reading-controls]').length,2);
  assert.equal(larger.nextElementSibling.nextElementSibling,smaller);
  assert.equal(larger.querySelectorAll('[data-librememo-font-glyph]').length,1);
  assert.equal(smaller.querySelectorAll('[data-librememo-font-glyph]').length,1);
  const exported=documentFor(serializeHTML(doc,r.metadata));
  assert.equal(textIndex(exported).text,text);
  assert.deepEqual([...exported.querySelectorAll('.controls button')].map(button=>button.textContent),['‹','A−','A+']);
  assert.equal(exported.querySelector('[data-librememo-font-original],[data-librememo-font-glyph]'),null);
});
test('a book with its own reset keeps its font button slots and exported order',()=>{
  for(const original of [['A−','A','A+'],['A+','A','A−']]){
    const {r,doc}=fixture('<header class="reader-head"><div class="controls">'+original.map(label=>'<span><button>'+label+'</button></span>').join('')+'</div></header>');
    const bar=doc.querySelector('.controls'),slots=[...bar.children],buttons=[...bar.querySelectorAll('button')];
    r.setupReadingControls();r.setupReadingControls();
    const {larger,reset,smaller}=r.findSourceFontControls();
    assert.deepEqual([larger.parentNode,reset.parentNode,smaller.parentNode],slots);
    assert.equal(larger.previousElementSibling,r.speechControls);assert.equal(reset,buttons[1]);
    assert.equal(bar.querySelectorAll('[data-action=font-reset]').length,0);
    const exported=documentFor(serializeHTML(doc,r.metadata)).querySelector('.controls');
    assert.deepEqual([...exported.children].map(slot=>slot.textContent),original);
  }
});
test('plain documents copy the HTML reader header with its title, navigation, position and theme controls',()=>{
  const {r,doc,outer,calls}=fixture();r.setupReadingControls();
  assert.equal(r.host.firstElementChild,r.readingControls);assert.equal(r.host.classList.contains('reader-controls-row'),true);
  assert.notEqual(r.readingControls.style.getPropertyValue('position'),'relative','the source toolbar must use the fixed CSS position instead of an inline relative offset');
  assert.deepEqual([...r.readingControls.querySelectorAll('button')].map(node=>node.dataset.action),['toggle-sidebar','reading-back','previous-heading','next-heading','speak','font-larger','font-reset','font-smaller','reading-layout','zoom']);
  assert.equal(r.plainReadingButtons.larger.nextElementSibling,r.plainReadingButtons.reset);
  assert.equal(r.plainReadingButtons.reset.nextElementSibling,r.plainReadingButtons.smaller);
  assert.equal(r.plainReadingButtons.larger.textContent,'+');
  assert.equal(r.plainReadingButtons.reset.textContent,'A');assert.equal(r.plainReadingButtons.reset.disabled,true);
  assert.equal(r.plainReadingButtons.smaller.textContent,'−');
  assert.equal(r.readingControls.classList.contains('reader-head'),true);assert.equal(r.plainReadingButtons.back.textContent,'↶');
  assert.equal(r.plainReadingButtons.previous.disabled,true);assert.equal(r.plainReadingButtons.next.disabled,true);assert.equal(r.plainReadingButtons.back.disabled,true);
  assert.equal(r.plainReadingButtons.previous.hidden,false);assert.equal(r.plainReadingButtons.next.hidden,false);
  assert.equal(r.plainReadingButtons.position.textContent,'0 / 0');assert.equal(r.plainReadingButtons.title.textContent,doc.title);
  assert.deepEqual([...r.plainReadingButtons.theme.querySelectorAll('option')].map(option=>[option.value,option.textContent]),[['system','시스템'],['light','밝게'],['sepia','세피아'],['dark','어둡게']]);
  assert.deepEqual([...r.plainReadingButtons.font.querySelectorAll('option')].map(option=>[option.value,option.textContent]),READING_FONTS);
  assert.deepEqual([...r.plainReadingButtons.font.querySelectorAll('option')].slice(0,5).map(option=>[option.value,option.textContent]),[['default','기본'],['sans','고딕'],['serif','명조'],['dotum','돋움'],['mono','고정폭']]);
  assert.ok(r.plainReadingButtons.font.querySelector('option[value="Malgun Gothic"]'));
  assert.ok(r.plainReadingButtons.font.querySelector('option[value="NanumMyeongjo"]'));
  assert.ok(r.plainReadingButtons.font.querySelector('option[value="Pretendard"]'));
  assert.ok(r.plainReadingButtons.font.querySelector('option[value="D2Coding"]'));
  assert.equal(r.plainReadingButtons.font.disabled,false);
  assert.equal(r.speechControl.nextElementSibling,r.plainReadingButtons.larger);
  assert.ok(r.speechControl.querySelector('svg'));assert.equal(r.speechControls.isConnected,false);
  assert.equal(r.readingControls.ownerDocument,outer);assert.equal(doc.querySelector('[data-librememo-reading-controls]'),null);
  r.speechControl.onclick();assert.deepEqual(calls,[{action:'speak',node:r.speechControl}]);
  r.zoom=.2;r.updateReadingControls();assert.equal(r.zoomControl.textContent,'20%');
  r.zoom=8;r.updateReadingControls();assert.equal(r.zoomControl.textContent,'800%');
  const sidebar=outer.createElement('aside');sidebar.id='sidebar';sidebar.annotationReader=r;outer.body.append(sidebar);r.updateReadingControls();assert.equal(r.plainReadingButtons.menu.getAttribute('aria-expanded'),'true');
  sidebar.annotationReader={};r.updateReadingControls();assert.equal(r.plainReadingButtons.menu.getAttribute('aria-expanded'),'false');
});

test('article headers, site navigation, search forms and hidden controls never replace the complete book toolbar',()=>{
  for(const header of ['<header class="header"><strong>문서 제목</strong><input type="search"><button>검색</button></header>','<header class="book-header"><h1>글 제목</h1></header>','<form><input type="search"><button>검색</button></form>','<div class="toolbar"><button>공유</button></div>','<header class="topbar" hidden><button>A+</button></header>']){
    const {r,doc}=fixture(header);r.outline=()=>[];r.setupReadingControls();r.setupReadingControls();
    assert.ok(r.plainReadingButtons);assert.equal(r.readingControls.parentElement,r.host);
    assert.deepEqual([...r.readingControls.querySelectorAll('button')].map(node=>node.dataset.action),['toggle-sidebar','reading-back','previous-heading','next-heading','speak','font-larger','font-reset','font-smaller','reading-layout','zoom']);
    assert.equal(r.plainReadingButtons.larger.nextElementSibling,r.plainReadingButtons.reset);
    assert.equal(r.plainReadingButtons.reset.nextElementSibling,r.plainReadingButtons.smaller);
    assert.equal(r.plainReadingButtons.reset.textContent,'A');assert.equal(r.plainReadingButtons.reset.disabled,true);
    assert.equal(r.host.querySelectorAll('[data-librememo-reading-controls]').length,1);assert.equal(doc.querySelector('[data-librememo-reading-controls]'),null);
  }
});

test('copied theme controls save a bounded document setting and remove transient palette styles on export',()=>{
  const {r,doc}=fixture();Object.assign(r,{viewport:{scrollTop:0,scrollLeft:0},cancelAnnotationDrag(){},measure(){},renderDrawingLayer(){}});let writes=0;r.callbacks.onPosition=()=>writes++;
  r.setupReadingControls();const original=textIndex(doc).text;
  assert.equal(r.plainReadingButtons.theme.title,'화면 모드: 시스템');
  r.setReadingTheme('dark');assert.equal(writes,1);assert.equal(r.metadata.view.readingTheme,'dark');assert.equal(r.readingControls.dataset.theme,'dark');assert.equal(r.plainReadingButtons.theme.value,'dark');assert.equal(r.plainReadingButtons.theme.title,'화면 모드: 어둡게');
  r.setReadingTheme('light');assert.equal(r.plainReadingButtons.theme.title,'화면 모드: 밝게');
  r.setReadingTheme('dark');
  assert.match(doc.querySelector('#librememo-reading-theme-style').textContent,/--librememo-reader-paper:#14161b/);
  // A page of a book with a fixed layout is a white sheet in every theme, so the letters on it stay dark
  assert.match(doc.querySelector('#librememo-reading-theme-style').textContent,/\.ebook-fixed-page\{color-scheme:light;--librememo-reader-paper:#fff;[^}]*--librememo-reader-ink:#1f2328;[^}]*color:var\(--librememo-reader-ink\)\}/);
  r.rememberPosition();assert.equal(r.metadata.view.readingTheme,'dark');assert.equal(r.setReadingTheme('not-a-theme'),false);
  const saved=serializeHTML(doc,r.metadata);assert.doesNotMatch(saved,/librememo-reading-theme-style/);assert.equal(parseHTML(saved).metadata.view.readingTheme,'dark');assert.equal(textIndex(doc).text,original);
  const raw='<html><head><script id="librememo-data" type="application/json">'+JSON.stringify({version:1,annotations:[],view:{readingTheme:'url(bad)'}})+'</script></head><body>본문</body></html>';assert.equal(Object.hasOwn(parseHTML(raw).metadata.view,'readingTheme'),false);
});

function headingFixture({short=false,count=3}={}){
  const a=fixture(),{r,doc}=a;let layoutReads=0;
  doc.querySelector('main').innerHTML=Array.from({length:count},(_,i)=>'<h2>제목 '+i+'</h2><p>그대로 남길 본문 '+i+'</p>').join('');
  Object.assign(r,{zoom:1,viewport:{scrollTop:0,scrollLeft:0,clientHeight:300,clientWidth:960},linkHistory:[],layerOrigin:()=>({top:0,left:0}),cancelAnnotationDrag(){}});
  if(short)Object.defineProperty(r.viewport,'scrollTop',{get:()=>0,set(){}});
  const nodes=[...doc.querySelectorAll('h2')];nodes.forEach((node,index)=>node.getBoundingClientRect=()=>{layoutReads++;return {top:40+index*1000,left:0,width:400,height:30};});
  r.setupReadingControls();return {...a,nodes,reads:()=>layoutReads};
}
test('plain heading navigation stops at both ends and returning restores the prior reading position',async()=>{
  const {r,nodes}=headingFixture(),{previous,next,back}=r.plainReadingButtons;
  assert.equal(previous.disabled,true);assert.equal(next.disabled,false);
  assert.equal(r.moveReadingHeading(-1),false);assert.equal(r.linkHistory.length,0);
  next.onclick();assert.equal(r.readingHeadingState().current,1);assert.equal(r.scrollTop,1028);assert.equal(previous.disabled,false);assert.equal(back.disabled,false);
  next.onclick();assert.equal(r.readingHeadingState().current,2);assert.equal(next.disabled,true);assert.equal(r.moveReadingHeading(1),false);assert.equal(r.linkHistory.length,2);
  await back.onclick();assert.equal(r.readingHeadingState().current,1);assert.equal(r.scrollTop,1028);await back.onclick();assert.equal(r.scrollTop,0);assert.equal(back.disabled,true);
  r.jump(nodes[2]);r.updateReadingControls();assert.equal(r.readingHeadingState().current,2);assert.equal(next.disabled,true);
  r.viewport.scrollTop=1100;r.updateReadingControls();assert.equal(r.readingHeadingState().current,1,'manual scrolling replaces the previous explicit heading');
});
test('short documents can step through every heading even when all fit on screen',async()=>{
  const {r}=headingFixture({short:true}),{previous,next,back}=r.plainReadingButtons;
  next.onclick();assert.equal(r.readingHeadingState().current,1);next.onclick();assert.equal(r.readingHeadingState().current,2);assert.equal(next.disabled,true);
  await back.onclick();assert.equal(r.readingHeadingState().current,1);previous.onclick();assert.equal(r.readingHeadingState().current,0);assert.equal(previous.disabled,true);assert.equal(r.scrollTop,0);
});
test('scrolling a long plain outline uses logarithmic geometry reads and no repeated heading scan',()=>{
  const {r,reads}=headingFixture({count:8192}),before=reads();r.viewport.scrollTop=6000040;
  r.outline=()=>{throw Error('the cached outline must not be rebuilt during scroll');};r.updateReadingControls();
  assert.equal(r.readingHeadingState().current,6000);assert.ok(reads()-before<30);
});
test('font changes preserve document text and annotations and save a bounded setting without exporting reader styles',()=>{
  const {r,doc}=fixture();r.metadata.annotations=[{id:'kept-note',type:'note',text:'기록',color:'#334155',width:3,opacity:1,points:[{x:10,y:20}]}];
  const writes=[];r.callbacks.onPosition=()=>writes.push(structuredClone(r.metadata.view));
  Object.assign(r,{autoFit:false,viewport:{scrollTop:0,scrollLeft:0},cancelAnnotationDrag(){},measure(){},renderDrawingLayer(){}});
  r.metadata.view={scrollTop:0,scrollLeft:0,zoom:r.zoom,autoFit:false};
  const before=textIndex(doc).text,notes=structuredClone(r.metadata.annotations),sourceBody=doc.body.getAttribute('style');r.setupReadingControls();
  r.plainReadingButtons.larger.onclick();assert.equal(r.metadata.view.fontScale,1.1);assert.match(doc.querySelector('#librememo-reading-font-style').textContent,/19\.800px/);
  assert.equal(writes.length,1);assert.equal(writes[0].fontScale,1.1,'a font-only change at the same scroll and zoom must reach the writer');
  r.setupReadingControls();assert.match(doc.querySelector('#librememo-reading-font-style').textContent,/19\.800px/);assert.equal(doc.body.getAttribute('style'),sourceBody);
  r.plainReadingButtons.larger.onclick();assert.equal(writes.length,2);assert.equal(writes[1].fontScale,1.21);
  assert.equal(textIndex(doc).text,before);assert.deepEqual(r.metadata.annotations,notes);assert.equal(r.setReadingFontScale(NaN),false);
  r.setReadingFontScale(2.4);assert.equal(r.metadata.view.fontScale,2.4);assert.equal(r.plainReadingButtons.larger.disabled,false);
  r.plainReadingButtons.larger.onclick();assert.equal(r.metadata.view.fontScale,2.64);assert.equal(r.plainReadingButtons.larger.disabled,false);
  r.plainReadingButtons.larger.onclick();assert.equal(r.metadata.view.fontScale,2.904);assert.equal(r.plainReadingButtons.larger.disabled,false);
  r.plainReadingButtons.larger.onclick();assert.equal(r.metadata.view.fontScale,3.2);assert.equal(r.plainReadingButtons.larger.disabled,true);
  assert.equal(parseHTML(serializeHTML(doc,r.metadata)).metadata.view.fontScale,3.2);
  r.setReadingFontScale(100);assert.equal(r.metadata.view.fontScale,3.2);assert.equal(r.plainReadingButtons.larger.disabled,true);
  r.setReadingFontScale(-100);assert.equal(r.metadata.view.fontScale,.6);assert.equal(r.plainReadingButtons.smaller.disabled,true);assert.equal(r.plainReadingButtons.reset.disabled,false);
  const saved=serializeHTML(doc,r.metadata);assert.doesNotMatch(saved,/librememo-reading-font-style|data-librememo-reading-controls/);
  assert.equal(parseHTML(saved).metadata.view.fontScale,.6);assert.equal(textIndex(documentFor(parseHTML(saved).html)).text,before);
  r.plainReadingButtons.reset.onclick();assert.equal(r.metadata.view.fontScale,1);assert.equal(r.plainReadingButtons.reset.disabled,true);assert.equal(r.plainReadingButtons.smaller.disabled,false);assert.equal(r.plainReadingButtons.larger.disabled,false);
});
test('saved font scale applies before controls mount and never overrides a source toolbar',()=>{
  const {r,doc}=fixture();r.metadata.view.fontScale=1.5;r.applyReadingFont();assert.match(doc.querySelector('#librememo-reading-font-style').textContent,/27\.000px/);
  r.setupReadingControls();assert.equal(doc.querySelectorAll('#librememo-reading-font-style').length,1);
  const header=doc.createElement('header');header.className='topbar';header.innerHTML='<button>A−</button>';doc.body.prepend(header);r.setupReadingControls();
  assert.equal(doc.querySelector('#librememo-reading-font-style'),null);assert.equal(r.plainReadingButtons,null);assert.equal(r.setReadingFontScale(2),false);
  for(const value of [Infinity,'2',null]){
    const raw='<html><head><script id="librememo-data" type="application/json">'+JSON.stringify({version:1,annotations:[],view:{fontScale:value}})+'</script></head><body>본문</body></html>';
    assert.equal(Object.hasOwn(parseHTML(raw).metadata.view,'fontScale'),false);
  }
});
test('book-provided return, previous and next buttons keep their original nodes and click handlers',()=>{
  const {r,doc}=fixture('<header class="topbar"><div class="controls"><button id="back">↰</button><button id="prev">‹</button><button id="next">›</button><button>A−</button><button>A+</button></div></header>'),calls=[];
  const buttons=['back','prev','next'].map(id=>doc.getElementById(id));
  const handlers=buttons.map(button=>button.onclick=()=>calls.push(button.id));
  r.setupReadingControls();r.setupReadingControls();
  buttons.forEach((button,index)=>{assert.strictEqual(doc.getElementById(button.id),button);assert.strictEqual(button.onclick,handlers[index]);button.onclick();});
  assert.deepEqual(calls,['back','prev','next']);assert.deepEqual(buttons.map(button=>button.textContent),['↰','‹','›']);
});
test('reading controls are restored once after a book header is replaced or removed',()=>{
  const {r,doc}=fixture('<header class="topbar"><button>A+</button></header>');r.setupReadingControls();const old=r.readingControls,oldSpeech=r.speechControls;
  r.topbarNode.remove();r.setupReadingControls();assert.equal(old.isConnected,false);assert.equal(r.readingControls.ownerDocument,r.host.ownerDocument);
  assert.equal(r.readingControls.querySelectorAll('[data-action=speak]').length,1);
  assert.equal(oldSpeech.isConnected,false);
  const header=doc.createElement('header');header.className='topbar';header.innerHTML='<button>A−</button>';
  doc.body.prepend(header);r.setupReadingControls();
  assert.equal(r.topbarNode,header);assert.equal(header.querySelectorAll('[data-action=zoom]').length,1);assert.equal(header.querySelectorAll('[data-action=speak]').length,1);
  r.setupReadingControls();assert.equal(header.querySelectorAll('[data-librememo-reading-controls]').length,2);
  assert.equal(header.querySelector('button:not([data-action])').previousElementSibling,r.speechControls);
});
test('repeated header setup and content replacement retain exactly one app TTS button',()=>{
  const {r,doc}=fixture('<header class="topbar"><div class="controls"><button>A+</button></div></header>');r.setupReadingControls();r.setupReadingControls();
  assert.equal(doc.querySelectorAll('[data-action=speak]').length,1);
  const button=r.speechControl,font=doc.createElement('button');font.textContent='A−';doc.querySelector('.controls').replaceChildren(font);r.setupReadingControls();
  assert.equal(doc.querySelectorAll('[data-action=speak]').length,1);assert.strictEqual(doc.querySelector('[data-action=speak]'),button);assert.equal(font.isConnected,true);
  assert.equal(font.previousElementSibling,r.speechControls);
});
test('nested font groups and different minus labels keep the speaker directly before A+',()=>{
  for(const label of ['A-','A−','A–',' A − ']){
    const {r,doc}=fixture('<header class="topbar"><div class="controls"><button>‹</button><span class="fonts"><button id="smaller">'+label+'</button><button>A+</button></span></div></header>');
    r.setupReadingControls();assert.equal(r.findSourceFontControls().larger.previousElementSibling,r.speechControls);
    assert.equal(r.findSourceFontControls().reset.nextElementSibling,doc.querySelector('#smaller'));
    assert.equal(r.speechControls.parentElement,doc.querySelector('.fonts'));assert.equal(r.readingControls.parentElement,doc.querySelector('.controls'));
    r.setupReadingControls();assert.equal(doc.querySelectorAll('[data-action=speak]').length,1);
  }
});
test('speaker recognizes an accessible font-decrease label and recovers when that control is inserted later',()=>{
  const {r,doc}=fixture('<header class="topbar"><div class="controls"><button>‹</button><button>A+</button></div></header>');
  r.setupReadingControls();assert.equal(doc.querySelector('.controls').firstElementChild,r.speechControls);
  const smaller=doc.createElement('button');smaller.setAttribute('aria-label','글자 작게');smaller.textContent='↓';doc.querySelector('.controls').insertBefore(smaller,r.readingControls);
  r.setupReadingControls();const {larger,reset}=r.findSourceFontControls();assert.equal(larger.previousElementSibling,r.speechControls);
  assert.equal(larger.nextElementSibling,reset);assert.equal(reset.nextElementSibling,smaller);assert.equal(doc.querySelectorAll('[data-action=speak]').length,1);
});
test('reader-only controls and styles never change export text offsets or the book toolbar',()=>{
  const {r,doc}=fixture('<header class="topbar"><button id="font" onclick="window.fontChanged=true">A+</button></header>');
  const text=textIndex(doc).text;r.setupReadingControls();assert.equal(textIndex(doc).text,text);
  const saved=serializeHTML(doc,r.metadata);assert.doesNotMatch(saved,/data-librememo-reading-controls|librememo-reading-controls-style|data-action="(?:zoom|speak)"/);
  const reopened=parseHTML(saved,{}, {allowScripts:true}),clean=documentFor(reopened.html);
  assert.equal(textIndex(clean).text,text);assert.equal(clean.querySelector('#font').getAttribute('onclick'),'window.fontChanged=true');
  assert.equal(doc.querySelector('[data-action=zoom]'),r.zoomControl,'export cleans a clone, not the active reader');
});
test('zoom label updates are safe before the reader has a document or controls',()=>{
  const r=Object.create(Reader.prototype);r.frame={getBoundingClientRect(){throw Error('not laid out');}};r.viewport=r.frame;
  assert.doesNotThrow(()=>r.updateReadingControls());
});
test('source UI scale keeps the same physical sidebar width across page magnifications and is excluded from exports',()=>{
  const {r,doc}=fixture('<header class="topbar"><button>A+</button></header>');
  r.callbacks.sidebarWidth=()=>300;r.callbacks.sidebarMaxWidth=()=>640;
  for(const zoom of [.25,.5,1,1.25,2,8]){
    r.zoom=zoom;r.uiScale=1/zoom;assert.equal(r.sidebarUnit(),1/zoom);assert.equal(r.maxTocWidth()*zoom,640);
    assert.ok(Math.abs(r.clampTocWidth(300/zoom,false)*zoom-300)<=1);assert.equal(r.clampTocWidth(8/zoom,false)*zoom,8);
  }
  doc.documentElement.style.setProperty('--librememo-reader-ui-scale','2');doc.documentElement.setAttribute('data-librememo-compact-ui','');
  const saved=serializeHTML(doc,r.metadata);assert.doesNotMatch(saved,/--librememo-reader-ui-scale|data-librememo-compact-ui/);
});
test('app reading controls stay reachable when the enlarged page is horizontally panned',()=>{
  const {r}=fixture('<header class="topbar"><button>A+</button></header>');r.setupReadingControls();
  let left=-300;const shift=()=>Number.parseFloat(r.readingControls.style.getPropertyValue('--librememo-controls-shift'))||0;
  r.frame={offsetWidth:960,getBoundingClientRect:()=>({left,width:1200})};
  r.viewport={getBoundingClientRect:()=>({left:0,right:390,width:390})};
  r.readingControls.getBoundingClientRect=()=>({left:820+shift(),right:910+shift(),width:90});
  for(left of [-300,-600,0]){
    r.updateReadingControls();const right=left+(910+shift())*1.25;
    assert.ok(right<=390&&right>=387);const previous=shift();r.updateReadingControls();assert.equal(shift(),previous,'repeated updates do not accumulate the shift');
  }
});
test('a visible source toolbar moves as a group so pinned zoom cannot cover previous-next buttons',()=>{
  const {r,doc}=fixture('<header class="topbar"><div class="controls" style="transform:rotate(0deg);translate:2px 0px"><button id="prev">‹</button><button id="next">›</button><button>A−</button><button>A+</button></div></header>');r.setupReadingControls();
  const group=doc.querySelector('.controls'),shift=node=>Number.parseFloat(node.style.getPropertyValue('--librememo-controls-shift'))||0;
  let left=-300;r.frame={offsetWidth:960,getBoundingClientRect:()=>({left,width:1200})};r.viewport={getBoundingClientRect:()=>({left:0,right:390,width:390})};
  group.getBoundingClientRect=()=>({left:730+shift(group),right:910+shift(group),width:180});
  r.readingControls.getBoundingClientRect=()=>({left:870+shift(group)+shift(r.readingControls),right:910+shift(group)+shift(r.readingControls),width:40});
  for(left of [-300,-600,0]){
    r.updateReadingControls();const rect=group.getBoundingClientRect();
    assert.ok(left+rect.left*1.25>=2&&left+rect.right*1.25<=388.01,'the source buttons and app zoom fit together in the visible row');
    assert.equal(shift(r.readingControls),0,'zoom never moves over a neighboring source button');const previous=shift(group);r.updateReadingControls();assert.equal(shift(group),previous);
  }
  r.viewport.getBoundingClientRect=()=>({left:0,right:200,width:200});r.updateReadingControls();assert.equal(shift(group),0);assert.equal(shift(r.readingControls),0,'a group wider than the screen keeps its original horizontal pan and button spacing');
  assert.equal(group.style.transform,'rotate(0deg)');assert.equal(group.style.getPropertyValue('translate'),'2px 0px');
  const saved=serializeHTML(doc,r.metadata),clean=documentFor(saved).querySelector('.controls');assert.doesNotMatch(saved,/--librememo-controls-shift|data-librememo-reading-controls/);assert.equal(clean.style.transform,'rotate(0deg)');assert.equal(clean.style.getPropertyValue('translate'),'2px 0px');assert.ok(clean.querySelector('#prev'));assert.ok(clean.querySelector('#next'));
});
test('source toolbar A+ extends 3 more steps beyond the book maximum and cleans up on export',()=>{
  const {r,doc}=fixture('<header class="reader-head"><button id="reader-smaller">A−</button><button id="reader-larger">A+</button></header>');
  Object.assign(r,{autoFit:false,viewport:{scrollTop:0,scrollLeft:0},cancelAnnotationDrag(){},measure(){},renderDrawingLayer(){}});
  let bookSize=20;doc.documentElement.style.setProperty('--read-size','20px');
  const smaller=doc.getElementById('reader-smaller'),larger=doc.getElementById('reader-larger');
  r.setupReadingControls();
  const reset=doc.querySelector('[data-librememo-font-reset]');
  assert.ok(reset);assert.equal(larger.nextElementSibling,reset);assert.equal(reset.nextElementSibling,smaller);assert.equal(reset.disabled,true);
  smaller.addEventListener('click',()=>{bookSize=Math.max(16,bookSize-4);doc.documentElement.style.setProperty('--read-size',bookSize+'px');larger.disabled=false;});
  larger.addEventListener('click',()=>{bookSize=Math.min(24,bookSize+4);doc.documentElement.style.setProperty('--read-size',bookSize+'px');if(bookSize>=24)larger.disabled=true;});
  larger.dispatchEvent(new (doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
  assert.equal(bookSize,24);assert.equal(r.sourceFontExtraSteps||0,0);assert.equal(larger.disabled,false,'A+ stays enabled for 3 extra steps after hitting the book max');assert.equal(reset.disabled,false);
  larger.dispatchEvent(new (doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
  assert.equal(r.sourceFontExtraSteps,1);assert.equal(r.metadata.view.sourceFontSteps,1);assert.match(doc.querySelector('#librememo-source-font-style').textContent,/26\.400px/);assert.equal(larger.disabled,false);
  larger.dispatchEvent(new (doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
  assert.equal(r.sourceFontExtraSteps,2);assert.equal(r.metadata.view.sourceFontSteps,2);assert.match(doc.querySelector('#librememo-source-font-style').textContent,/29\.040px/);assert.equal(larger.disabled,false);
  larger.dispatchEvent(new (doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
  assert.equal(r.sourceFontExtraSteps,3);assert.equal(r.metadata.view.sourceFontSteps,3);assert.match(doc.querySelector('#librememo-source-font-style').textContent,/31\.944px/);assert.equal(larger.disabled,true);
  const saved=serializeHTML(doc,r.metadata);assert.doesNotMatch(saved,/librememo-source-font-style|data-librememo-source-max|data-librememo-font-reset|data-librememo-font-smaller|data-librememo-font-larger|data-librememo-font-original|data-librememo-font-glyph/);
  assert.equal(parseHTML(saved).metadata.view.sourceFontSteps,3);
  const styleText=r.readingControlsStyle();
  assert.match(styleText,/border-radius:4px 0 0 4px!important/);
  assert.match(styleText,/\[data-librememo-doc-topbar\] button\[data-librememo-font-reset\],\[data-librememo-font-reset\]\{[^}]*border-radius:0!important/);
  assert.match(styleText,/border-radius:0 4px 4px 0!important/);
  assert.match(styleText,/--reader-theme-icon:url\(/);
  assert.match(styleText,/--reader-back-icon:url\(/);
  assert.match(styleText,/select#reader-theme[\s\S]*width:24px!important[\s\S]*color:transparent!important[\s\S]*font-size:0px!important/);
  assert.match(styleText,/\[data-librememo-doc-topbar\] #reader-back,\[data-librememo-doc-topbar\] #back,\[data-librememo-doc-topbar\] \[data-action=reading-back\],\[data-librememo-doc-topbar\] #reader-back:hover,\[data-librememo-doc-topbar\] #back:hover,\[data-librememo-doc-topbar\] \[data-action=reading-back\]:hover\{background-image:var\(--reader-back-icon\)!important;background-repeat:no-repeat!important;background-position:center!important;background-size:13px 13px!important;color:transparent!important\}/);
  smaller.dispatchEvent(new (doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
  assert.equal(r.sourceFontExtraSteps,2);assert.equal(larger.disabled,false);
  smaller.dispatchEvent(new (doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
  smaller.dispatchEvent(new (doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
  assert.equal(r.sourceFontExtraSteps,0);assert.equal(doc.querySelector('#librememo-source-font-style'),null);assert.equal(bookSize,24);
  larger.dispatchEvent(new (doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
  assert.equal(r.sourceFontExtraSteps,1);
  reset.dispatchEvent(new (doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
  assert.equal(r.sourceFontExtraSteps,0);assert.equal(doc.querySelector('#librememo-source-font-style'),null);assert.equal(bookSize,20);assert.equal(reset.disabled,true);
});
test('font family selector changes font family when possible, disables for fixed-image formats, and cleans up on export',async()=>{
  const {archiveMetadata}=await import('../public/src/document-archive.js');
  const {r,doc}=fixture();
  Object.assign(r,{autoFit:false,viewport:{scrollTop:0,scrollLeft:0},cancelAnnotationDrag(){},measure(){},renderDrawingLayer(){}});
  let writes=0;r.callbacks.onPosition=()=>writes++;
  r.setupReadingControls();
  assert.equal(r.supportsReadingFontFamily(),true);
  assert.equal(r.fontControl.disabled,false);
  assert.equal(r.fontControl.value,'default');
  assert.equal(r.fontControl.title,'글꼴 종류: 기본');
  assert.match(r.readingControlsStyle(),/\[data-librememo-reading-font\],\[data-librememo-doc-topbar\] select#reader-font,\[data-librememo-doc-topbar\] select\[data-reading-font\]\{[^}]*width:var\(--lm-reader-font-width,58px\)!important;max-width:var\(--lm-reader-font-width,58px\)!important/);
  assert.equal(r.setReadingFontFamily('serif'),true);
  assert.equal(r.metadata.view.fontFamily,'serif');
  assert.equal(r.fontControl.value,'serif');
  assert.equal(r.fontControl.title,'글꼴 종류: 명조');
  assert.match(doc.querySelector('#librememo-reading-font-style').textContent,/KoPubWorldBatang/);
  assert.equal(writes,1);
  assert.equal(r.setReadingFontFamily('mono'),true);
  assert.equal(r.metadata.view.fontFamily,'mono');
  assert.match(doc.querySelector('#librememo-reading-font-style').textContent,/D2Coding/);
  assert.equal(r.setReadingFontFamily('Malgun Gothic'),true);
  assert.equal(r.metadata.view.fontFamily,'Malgun Gothic');
  assert.equal(r.fontControl.value,'Malgun Gothic');
  assert.equal(r.fontControl.title,'글꼴 종류: 맑은 고딕');
  assert.match(doc.querySelector('#librememo-reading-font-style').textContent,/Malgun Gothic/);
  assert.equal(r.setReadingFontFamily('나눔명조'),true);
  assert.equal(r.metadata.view.fontFamily,'NanumMyeongjo');
  assert.equal(r.fontControl.value,'NanumMyeongjo');
  assert.match(doc.querySelector('#librememo-reading-font-style').textContent,/NanumMyeongjo/);
  assert.equal(r.setReadingFontFamily('D2Coding'),true);
  assert.equal(r.metadata.view.fontFamily,'D2Coding');
  assert.equal(r.fontControl.value,'D2Coding');
  assert.doesNotMatch(doc.querySelector('#librememo-reading-font-style').textContent,/:not\(pre\)/);
  assert.equal(r.setReadingFontFamily('invalid-font'),false);
  const saved=serializeHTML(doc,r.metadata);
  assert.doesNotMatch(saved,/librememo-reading-font-style|data-librememo-reading-font/);
  assert.equal(parseHTML(saved).metadata.view.fontFamily,'D2Coding');
  assert.equal(archiveMetadata({version:1,title:'문서',annotations:[],bookmarks:[],view:{fontFamily:'serif'}}).view.fontFamily,'serif');
  assert.equal(archiveMetadata({version:1,title:'문서',annotations:[],bookmarks:[],view:{fontFamily:'Malgun Gothic'}}).view.fontFamily,'Malgun Gothic');
  assert.equal(archiveMetadata({version:1,title:'문서',annotations:[],bookmarks:[],view:{fontFamily:'맑은 고딕'}}).view.fontFamily,'Malgun Gothic');
  assert.equal(r.setReadingFontFamily('default'),true);
  assert.equal(Object.hasOwn(r.metadata.view,'fontFamily'),false);
  assert.equal(doc.querySelector('#librememo-reading-font-style'),null);

  // Source topbar document also supports font family selection by category and font name and strips control on export.
  const top=fixture('<header class="reader-head"><button id="reader-smaller">A−</button><button id="reader-larger">A+</button><select id="reader-theme"><option value="system">시스템</option></select></header>');
  Object.assign(top.r,{autoFit:false,viewport:{scrollTop:0,scrollLeft:0},cancelAnnotationDrag(){},measure(){},renderDrawingLayer(){}});
  top.r.setupReadingControls();
  assert.ok(top.doc.querySelector('[data-librememo-reading-font]'));
  assert.equal(top.r.setReadingFontFamily('dotum'),true);
  assert.equal(top.r.metadata.view.fontFamily,'dotum');
  assert.match(top.doc.querySelector('#librememo-source-font-style').textContent,/AppleGothic/);
  assert.equal(top.r.setReadingFontFamily('리디바탕'),true);
  assert.equal(top.r.metadata.view.fontFamily,'RIDIBatang');
  assert.match(top.doc.querySelector('#librememo-source-font-style').textContent,/RIDIBatang/);
  const topSaved=serializeHTML(top.doc,top.r.metadata);
  assert.doesNotMatch(topSaved,/librememo-source-font-style|data-librememo-reading-font/);
  assert.equal(parseHTML(topSaved).metadata.view.fontFamily,'RIDIBatang');

  // Formats where changing font family is not possible disable the control.
  r.pdf={headingState:()=>({nodes:[],current:-1})};r.updateReadingControls();
  assert.equal(r.supportsReadingFontFamily(),false);assert.equal(r.fontControl.disabled,true);assert.equal(r.setReadingFontFamily('sans'),false);
  delete r.pdf;
  doc.body.innerHTML='<article data-librememo-image><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></article>';
  r.updateReadingControls();assert.equal(r.supportsReadingFontFamily(),false);assert.equal(r.fontControl.disabled,true);
  doc.body.innerHTML='<article class="office-document ebook-document" data-ebook data-ebook-layout="fixed"><section class="office-page ebook-section ebook-comic-page"><img id="comic-img" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></section></article>';
  r.updateReadingControls();assert.equal(r.supportsReadingFontFamily(),false);assert.equal(r.fontControl.disabled,true);
  assert.equal(r.drawableContainer(doc.getElementById('comic-img')),doc.getElementById('comic-img'));
  doc.body.innerHTML='<article data-office-pages data-djvu><section class="office-page"><div data-djvu-page></div></section></article>';
  r.updateReadingControls();assert.equal(r.supportsReadingFontFamily(),false);assert.equal(r.fontControl.disabled,true);
  doc.body.innerHTML='<article data-office-pages data-djvu><section class="office-page"><div data-djvu-page></div><div class="office-plain">텍스트</div></section></article>';
  r.updateReadingControls();assert.equal(r.supportsReadingFontFamily(),true);assert.equal(r.fontControl.disabled,false);
});
test('system reading theme resolves dark or light from prefers-color-scheme in both plain and source topbar documents',()=>{
  const listeners=[];
  const media={matches:true,addEventListener:(type,fn)=>{if(type==='change')listeners.push(fn);}};
  const plain=fixture();
  Object.defineProperty(plain.outer,'defaultView',{value:{matchMedia:()=>media},configurable:true});
  plain.r.setupReadingControls();
  assert.equal(plain.r.readingTheme(),'system');
  assert.equal(plain.r.resolvedReadingTheme(),'dark');
  assert.equal(plain.r.readingControls.dataset.theme,'dark');
  assert.match(plain.doc.querySelector('#librememo-reading-theme-style').textContent,/--librememo-reader-paper:#14161b/);
  media.matches=false;for(const fn of listeners)fn();
  assert.equal(plain.r.resolvedReadingTheme(),'light');
  assert.equal(plain.r.readingControls.dataset.theme,'light');
  assert.match(plain.doc.querySelector('#librememo-reading-theme-style').textContent,/--librememo-reader-paper:#fff/);

  const topListeners=[];
  const topMedia={matches:true,addEventListener:(type,fn)=>{if(type==='change')topListeners.push(fn);}};
  const top=fixture('<header class="reader-head"><button id="reader-smaller">A−</button><button id="reader-larger">A+</button><select id="reader-theme"><option value="system">시스템</option><option value="light">밝게</option><option value="dark">어둡게</option></select></header>');
  Object.defineProperty(top.outer,'defaultView',{value:{matchMedia:()=>topMedia},configurable:true});
  top.doc.documentElement.setAttribute('data-theme','system');
  top.r.setupReadingControls();
  const select=top.doc.getElementById('reader-theme'),bar=top.doc.querySelector('header.reader-head');
  assert.equal(top.doc.documentElement.getAttribute('data-librememo-theme'),'dark');
  assert.equal(bar.getAttribute('data-librememo-theme'),'dark');
  assert.equal(select.title,'화면 모드: 시스템');
  const setSelectValue=(node,val)=>{
    for(const option of node.querySelectorAll('option'))if(option.value!==val&&option.selected)option.selected=false;
    for(const option of node.querySelectorAll('option'))if(option.value===val)option.selected=true;
  };
  setSelectValue(select,'light');select.dispatchEvent(new (top.doc.defaultView?.Event||Event)('change',{bubbles:true}));
  assert.equal(top.doc.documentElement.getAttribute('data-librememo-theme'),'light');
  assert.equal(bar.getAttribute('data-librememo-theme'),'light');
  assert.equal(select.title,'화면 모드: 밝게');
  setSelectValue(select,'system');select.dispatchEvent(new (top.doc.defaultView?.Event||Event)('change',{bubbles:true}));
  assert.equal(top.doc.documentElement.getAttribute('data-librememo-theme'),'dark');
  assert.equal(bar.getAttribute('data-librememo-theme'),'dark');
  assert.equal(select.title,'화면 모드: 시스템');
  topMedia.matches=false;for(const fn of topListeners)fn();
  assert.equal(top.doc.documentElement.getAttribute('data-librememo-theme'),'light');
  assert.equal(bar.getAttribute('data-librememo-theme'),'light');
  const saved=serializeHTML(top.doc,top.r.metadata);
  assert.doesNotMatch(saved,/data-librememo-theme/);
});
test('A−, A reset, and A+ step monotonically smaller and larger around the default size across plain, static, rem, and isolated-runtime documents',()=>{
  // 1. Plain toolbar: A− steps smaller, A+ steps back to exact 1, A resets to 1.
  const plain=fixture();
  Object.assign(plain.r,{autoFit:false,viewport:{scrollTop:0,scrollLeft:0},cancelAnnotationDrag(){},measure(){},renderDrawingLayer(){}});
  plain.r.setupReadingControls();
  const {smaller:pSmaller,reset:pReset,larger:pLarger}=plain.r.plainReadingButtons;
  assert.equal(pReset.disabled,true);
  pSmaller.onclick();assert.equal(plain.r.readingFontScale(),.9091);assert.equal(pReset.disabled,false);
  pSmaller.onclick();assert.equal(plain.r.readingFontScale(),.8264);
  pSmaller.onclick();assert.equal(plain.r.readingFontScale(),.7513);
  pLarger.onclick();assert.equal(plain.r.readingFontScale(),.8264);
  pLarger.onclick();assert.equal(plain.r.readingFontScale(),.9091);
  pLarger.onclick();assert.equal(plain.r.readingFontScale(),1);assert.equal(pReset.disabled,true);
  pSmaller.onclick();pSmaller.onclick();assert.equal(plain.r.readingFontScale(),.8264);
  pReset.onclick();assert.equal(plain.r.readingFontScale(),1);assert.equal(pReset.disabled,true);
  pSmaller.onclick();assert.equal(plain.r.readingFontScale(),.9091);
  pReset.onclick();assert.equal(plain.r.readingFontScale(),1);
  pLarger.onclick();assert.equal(plain.r.readingFontScale(),1.1);

  // 2. Static source topbar (no book script on A− / A+): both A− and A+ work symmetrically around default 18px.
  const stat=fixture('<header class="reader-head"><button id="reader-smaller">A−</button><button id="reader-larger">A+</button></header>');
  Object.assign(stat.r,{autoFit:false,viewport:{scrollTop:0,scrollLeft:0},cancelAnnotationDrag(){},measure(){},renderDrawingLayer(){}});
  stat.r.setupReadingControls();
  const click=node=>node.dispatchEvent(new (stat.doc.defaultView?.Event||Event)('click',{bubbles:true,cancelable:true}));
  const sSmaller=stat.doc.getElementById('reader-smaller'),sReset=stat.doc.querySelector('[data-librememo-font-reset]'),sLarger=stat.doc.getElementById('reader-larger');
  assert.equal(sReset.disabled,true);
  click(sSmaller);assert.equal(stat.r.sourceFontExtraSteps,-1);assert.match(stat.doc.querySelector('#librememo-source-font-style').textContent,/16\.364px/);assert.equal(sReset.disabled,false);
  click(sSmaller);assert.equal(stat.r.sourceFontExtraSteps,-2);assert.match(stat.doc.querySelector('#librememo-source-font-style').textContent,/14\.876px/);
  click(sReset);assert.equal(stat.r.sourceFontExtraSteps,0);assert.equal(stat.doc.querySelector('#librememo-source-font-style'),null);assert.equal(sReset.disabled,true);
  click(sLarger);assert.equal(stat.r.sourceFontExtraSteps,1);assert.match(stat.doc.querySelector('#librememo-source-font-style').textContent,/19\.800px/);assert.equal(sReset.disabled,false);
  click(sLarger);assert.equal(stat.r.sourceFontExtraSteps,2);assert.match(stat.doc.querySelector('#librememo-source-font-style').textContent,/21\.780px/);
  click(sReset);assert.equal(stat.r.sourceFontExtraSteps,0);assert.equal(stat.doc.querySelector('#librememo-source-font-style'),null);assert.equal(sReset.disabled,true);
  click(sSmaller);assert.equal(stat.r.sourceFontExtraSteps,-1);assert.match(stat.doc.querySelector('#librememo-source-font-style').textContent,/16\.364px/);
  click(sLarger);assert.equal(stat.r.sourceFontExtraSteps,0);assert.equal(stat.doc.querySelector('#librememo-source-font-style'),null);assert.equal(sReset.disabled,true);
  click(sLarger);assert.equal(stat.r.sourceFontExtraSteps,1);assert.match(stat.doc.querySelector('#librememo-source-font-style').textContent,/19\.800px/);

  // 3. Rem-based book with IsolatedRuntime: reset calls runtime.resetFontSize and stepping from reset never jumps back to stale size.
  const rem=fixture('<header class="reader-head"><button id="reader-smaller">A−</button><button id="reader-larger">A+</button></header>');
  const style=rem.doc.createElement('style');style.textContent=':root{--read-size:1rem}';rem.doc.head.append(style);
  rem.doc.documentElement.style.setProperty('--read-size','1.5rem'); // 24px restored from sourceStorage
  const resetCalls=[];
  Object.assign(rem.r,{autoFit:false,viewport:{scrollTop:0,scrollLeft:0},cancelAnnotationDrag(){},measure(){},renderDrawingLayer(){},runtime:{resetFontSize:(sm,lg,base)=>{resetCalls.push(base);return true;}}});
  rem.r.setupReadingControls();
  const rSmaller=rem.doc.getElementById('reader-smaller'),rReset=rem.doc.querySelector('[data-librememo-font-reset]'),rLarger=rem.doc.getElementById('reader-larger');
  assert.equal(rem.r.initialSourceFontSize,16,'default font size comes from stylesheet :root --read-size:1rem (16px), not restored 1.5rem (24px)');
  assert.equal(rReset.disabled,false,'reset is enabled when book opened at non-default 24px');
  click(rReset);
  assert.deepEqual(resetCalls,[16]);
  assert.equal(rReset.disabled,true);
  assert.match(rem.doc.querySelector('#librememo-source-font-style').textContent,/16\.000px/);
  // Pressing A− right after reset must step smaller than 16px (14.545px), never jumping up to 24px!
  click(rSmaller);
  assert.equal(rem.r.sourceFontExtraSteps,-1);
  assert.match(rem.doc.querySelector('#librememo-source-font-style').textContent,/14\.545px/);
  assert.equal(rReset.disabled,false);
  // Pressing A reset again returns to 16px, and pressing A+ steps larger than 16px (17.600px)!
  click(rReset);
  assert.equal(rem.r.sourceFontExtraSteps,0);
  assert.match(rem.doc.querySelector('#librememo-source-font-style').textContent,/16\.000px/);
  assert.equal(rReset.disabled,true);
  click(rLarger);
  assert.equal(rem.r.sourceFontExtraSteps,1);
  assert.match(rem.doc.querySelector('#librememo-source-font-style').textContent,/17\.600px/);
});

test('interface fonts stay confined to the reader UI and out of document exports',async()=>{
  const {applyUIFontStyle,uiFontStyle}=await import('../public/src/ui-fonts.js');
  const {r,doc}=fixture('<header class="reader-head"><button>A+</button><button>A−</button></header>');
  const css=uiFontStyle({sidebar:157,reader:130});
  r.callbacks.uiFontStyle=()=>css;
  const text=doc.querySelector('main').innerHTML;
  r.setupReadingControls();r.setupReadingControls();
  assert.equal(doc.querySelectorAll('#librememo-ui-font-style').length,1);
  assert.match(doc.getElementById('librememo-ui-font-style').textContent,/--lm-font-outline:1.57px/);
  assert.equal(doc.querySelector('main').innerHTML,text);assert.equal(r.readingFontScale(),1);
  const exported=serializeHTML(doc,r.metadata);
  assert.doesNotMatch(exported,/librememo-ui-font-style|--lm-font-outline|uiFontSizes/);
  assert.equal(doc.querySelectorAll('#librememo-ui-font-style').length,1);
  applyUIFontStyle(doc,'');assert.equal(doc.getElementById('librememo-ui-font-style'),null);
});
