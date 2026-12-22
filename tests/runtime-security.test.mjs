import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {documentFor,installDOM} from './dom.mjs';
import {savedMainFrame,parseHTML,sanitizeRuntimeHTML,LOCAL_CSP,SCRIPT_CSP} from '../public/src/document.js';
import {IsolatedRuntime,linkAddress,linkCode,needsIsolatedRuntime,pressedLink,privateRuntimeSource,runtimeMutationRoots} from '../public/src/isolated-runtime.js';
import {cleanSourceStorage} from '../public/src/model.js';
import {Reader} from '../public/src/reader.js';
installDOM();
/** The runner is one function that travels as text. This takes a part out of it, from one line up to another. */
const runnerPart=async(from,to='  let commandPort;')=>{
  const text=await readFile(new URL('../public/src/isolated-runtime.js',import.meta.url),'utf8'),start=text.indexOf(from),end=text.indexOf(to,start);
  assert.ok(start>0&&end>start,'the runner still has these lines: '+from+' and '+to);return text.slice(start,end);
};
const COMMAND='  const command=value=>{';
/** The part of the runner that presses and obeys, in this document. LinkeDOM's events know only the ways that bubble; a browser knows them all. */
const pressing=async(doc,nodes=new Map())=>{
  class Event extends doc.defaultView.Event{composedPath(){const way=[];for(let node=this.target;node;node=node.parentNode)way.push(node);return way;}}
  class MouseEvent extends Event{constructor(type,init={}){super(type,init);this.button=init.button??0;this.which=this.button+1;this.detail=init.detail??0;}}
  const seen={hashes:[],navigations:[],native:[],code:[]},append=doc.documentElement.append.bind(doc.documentElement),window={addEventListener(){}};
  doc.documentElement.append=node=>{if(node.localName==='script')seen.code.push(node.textContent);append(node);};
  Object.defineProperty(doc,'scripts',{get:()=>[...doc.querySelectorAll('script')],configurable:true});
  const scope={document:doc,channel:'ch',nodes,navigationEnabled:false,pendingNavigation:null,navigationSuppressed:0,appliedInput:0,silentHashes:[],rememberSilentHash(){},schedule(){},location:{href:'about:srcdoc',hash:''},window,eval:name=>new Function('page','with(page)return '+name)(window),hear(){},removeEventListener(){},
    listen(...rest){return this.addEventListener(...rest);},setHashSilently(hash){seen.hashes.push(hash);scope.location.hash=hash;},recordNavigation(value){seen.navigations.push(value.hash);},
    Event,MouseEvent,PointerEvent:MouseEvent,SubmitEvent:undefined,Element:doc.documentElement.constructor,HTMLElement:{prototype:{click(){seen.native.push(this.id);}}},EventTarget:{prototype:{dispatchEvent(event){return this.dispatchEvent(event);}}},pressedLink,linkAddress,linkCode};
  const {press,command}=new Function('scope','with(scope){'+await runnerPart('  // ---- Presses ----')+'\nreturn {press,command};}')(scope);
  return {press,command,seen,MouseEvent,window};
};
test('runtime batches preserve independent changes and suppress descendants only under content replacements',()=>{
  const doc=documentFor('<html><body><article><p><b>Text</b></p><aside>Other</aside></article><footer>End</footer><template><i>Inert</i></template><script>inert</script></body></html>');
  const [article,p,b,aside,footer]=['article','p','b','aside','footer'].map(s=>doc.querySelector(s)),detached=doc.createElement('div');
  const entries=[[b,'attributes'],[p,'content'],[article,'attributes'],[aside,'content'],[footer,'attributes'],[detached,'content'],[doc.querySelector('script'),'content'],[doc.querySelector('template'),'content']];
  assert.deepEqual(runtimeMutationRoots(entries),[[p,'content'],[article,'attributes'],[aside,'content'],[footer,'attributes']]);
  assert.deepEqual(runtimeMutationRoots(entries.map(([node,kind])=>[node,node===article?'content':kind])),[[article,'content'],[footer,'attributes']]);
  // A later batch must inspect the new tree, without reusing stale coverage.
  footer.append(p);assert.deepEqual(runtimeMutationRoots([[b,'attributes'],[article,'content']]),[[b,'attributes'],[article,'content']]);
});
test('thousands of sibling runtime changes do not compare every pair or repeatedly walk shared ancestors',()=>{
  const doc=documentFor('<html><body><article></article></body></html>'),article=doc.querySelector('article');let reads=0,contains=0;
  const entries=Array.from({length:2000},()=>{const node=doc.createElement('p');article.append(node);node.contains=()=>{contains++;return false;};Object.defineProperty(node,'parentElement',{get(){reads++;return article;}});return [node,'content'];});
  assert.deepEqual(runtimeMutationRoots(entries),entries);assert.equal(contains,0);assert.ok(reads<=entries.length*3,`Ancestor reads: ${reads}`);
  assert.deepEqual(runtimeMutationRoots([...entries,[article,'content']]),[[article,'content']]);
});
const frame=content=>`<iframe id="mainFrame" srcdoc="${content.replaceAll('&','&amp;').replaceAll('"','&quot;')}"></iframe>`;
const page=body=>'<html><head></head><body>'+body+'</body></html>';
test('only an otherwise empty saved frame shell is adopted, never a normal page with embedded media',()=>{
  const child=page('<p>Saved article</p>');
  assert.equal(savedMainFrame(documentFor(page(frame(child)))).id,'mainFrame');
  assert.ok(savedMainFrame(documentFor(page('<div>'+frame(child)+'</div><iframe hidden srcdoc=""></iframe>'))));
  for(const other of ['<p>Outer article</p>','<img src="data:,">','<svg></svg>',frame(child),'<input>'])assert.equal(savedMainFrame(documentFor(page(frame(child)+other))),null);
  assert.equal(savedMainFrame(documentFor(page('<iframe src="https://remote.invalid"></iframe>'))),null);
});
test('a main saved frame gets readable DOM but never script permission, including executable HTML imports',()=>{
  const html=page(frame(page('<p onclick="parent.attack()">Article</p><script>parent.attack()</script><iframe src="https://remote.invalid"></iframe>')));
  for(const allowScripts of [false,true]){
    const prepared=parseHTML(html,{}, {allowScripts}),outer=documentFor(prepared.html),saved=outer.querySelector('iframe'),child=documentFor(saved.getAttribute('srcdoc'));
    assert.equal(saved.getAttribute('sandbox'),'allow-same-origin');assert.equal(child.querySelector('script,[onclick],iframe'),null);
  }
});
test('ordinary embedded frames retain their own isolation rather than receiving access to the app',()=>{
  const prepared=parseHTML(page('<p>Outer article</p>'+frame(page('<p>Embedded</p>'))));
  assert.equal(documentFor(prepared.html).querySelector('iframe').getAttribute('sandbox'),'');
});
test('ordinary static HTML avoids an execution frame while scripts, handlers and executable links require isolation',()=>{
  assert.equal(needsIsolatedRuntime(documentFor(page('<p>Static</p><script type="application/json">{"value":1}</script>'))),false);
  for(const body of ['<script>run()</script>','<script src="data:text/javascript,run()"></script>','<script type="module">run()</script>','<button onclick="run()">Go</button>','<a href="java\nscript:run()">Go</a>'])assert.equal(needsIsolatedRuntime(documentFor(page(body))),true);
});
test('private notes outside the head and drawn exports never enter the source execution document',async()=>{
  const html=page('<script id="librememo-data" type="application/json">{"annotations":["private body note"]}</script><p><span data-librememo-mark>Visible article</span></p><svg id="librememo-annotation-layer"><text>private drawn note</text></svg><script>window.sourceStillRuns=true</script>').replace('<head>','<head><meta http-equiv="Content-Security-Policy" content="script-src \'none\'">'),source=new Blob([html]),clean=privateRuntimeSource(documentFor(html),source),text=await clean.text();
  assert.doesNotMatch(text,/private body note|private drawn note|data-librememo-mark|Content-Security-Policy/);assert.match(text,/Visible article/);assert.match(text,/sourceStillRuns/);assert.equal(await source.text(),html);
  const ordinary=documentFor('<html><head><script id="librememo-data" type="application/json">private head metadata</script></head><body><p>Ordinary original</p></body></html>');assert.strictEqual(privateRuntimeSource(ordinary,source),source,'ordinary sources stay immutable Blobs for streaming; head metadata is replaced separately');
});
test('hostile runtime HTML is inert, strips navigations and cannot supply app annotation metadata',()=>{
  const safe=sanitizeRuntimeHTML(page('<p onclick="attack()">Text</p><script>attack()</script><script id="librememo-data" type="application/json">{"annotations":["fake"]}</script><meta http-equiv="refresh" content="0;url=https://remote.invalid"><iframe src="https://remote.invalid"></iframe><form action="https://remote.invalid"><input></form><a href="javascript:attack()">Link</a>'));
  assert.equal(safe.querySelector('script,meta[http-equiv],iframe,[onclick],form[action],a[href]'),null);assert.ok(!safe.querySelector('form').hasAttribute('inert'));assert.equal(safe.querySelector('p').textContent,'Text');
});
function runtime(){
  const doc=documentFor('<html><head><script id="librememo-data" type="application/json">{"annotations":["original private notes"]}</script></head><body><script id="book-volume-0" type="application/octet-stream">original compressed bytes</script></body></html>'),r=new IsolatedRuntime({host:{ownerDocument:doc},doc,source:new Blob(['source'])});let ready=0;r.resolve=()=>ready++;return {doc,r,get ready(){return ready;}};
}
const initial='<html data-librememo-runtime-id="r1"><head data-librememo-runtime-id="r2"></head><body data-librememo-runtime-id="r3"><article data-librememo-runtime-id="r4" data-section="first"><p data-librememo-runtime-id="r5">Current text</p></article></body></html>';
test('first isolated snapshot preserves original private notes and opaque payloads only in the app reader',async()=>{
  const a=runtime(),payload=a.doc.getElementById('book-volume-0');await a.r.accept({type:'initial',html:initial});assert.equal(a.ready,1);
  assert.strictEqual(a.doc.getElementById('book-volume-0'),payload);assert.match(a.doc.getElementById('librememo-data').textContent,/original private notes/);assert.equal(a.doc.querySelector('p').textContent,'Current text');assert.ok(a.doc.documentElement.hasAttribute('data-librememo-isolated-runtime'));
});
test('content patches keep document containers, sanitize source and retain app-owned overlays',async()=>{
  const a=runtime();await a.r.accept({type:'initial',html:initial});const article=a.doc.querySelector('article'),overlay=a.doc.createElement('aside');overlay.dataset.librememoUi='';article.append(overlay);
  await a.r.accept({type:'patches',patches:[{id:'r4',kind:'content',html:'<article data-librememo-runtime-id="r4" data-section="second"><p data-librememo-runtime-id="r6" onclick="parent.attack()">Next text</p><script>parent.attack()</script></article>'}]});
  assert.strictEqual(a.doc.querySelector('article'),article);assert.equal(article.dataset.section,'second');assert.equal(article.querySelector('p').textContent,'Next text');assert.strictEqual(article.querySelector('aside'),overlay);assert.equal(article.querySelector('script,[onclick]'),null);assert.strictEqual(a.r.nodes.get('r6'),article.querySelector('p'));assert.ok(!a.r.nodes.has('r5'));
});
test('root and content attributes update loading/section state without modifying app-owned runtime state',async()=>{
  const a=runtime();await a.r.accept({type:'initial',html:initial});
  await a.r.accept({type:'patches',patches:[{id:'r1',kind:'attributes',tag:'html',attributes:[['data-librememo-runtime-id','r1'],['data-reader-ready','true'],['onclick','attack()']]},{id:'r4',kind:'attributes',tag:'article',attributes:[['data-librememo-runtime-id','r4'],['data-section','second']]}]});
  assert.equal(a.doc.documentElement.dataset.readerReady,'true');assert.equal(a.doc.documentElement.hasAttribute('onclick'),false);assert.ok(a.doc.documentElement.hasAttribute('data-librememo-isolated-runtime'));assert.equal(a.doc.querySelector('article').dataset.section,'second');
  await a.r.accept({type:'patches',patches:[{id:'r4',kind:'attributes',tag:'article',attributes:[['data-section','third']]}]});assert.equal(a.doc.querySelector('article').getAttribute('data-librememo-runtime-id'),'r4');assert.equal(a.doc.querySelector('article').dataset.section,'third');
});
test('late source disclosure updates cannot close groups expanded by the app for search results',async()=>{
  const a=runtime();await a.r.accept({type:'initial',html:initial.replace('</article>','<details open data-librememo-runtime-id="r6"><summary>Matches</summary></details></article>')});const group=a.doc.querySelector('details');group.setAttribute('data-librememo-book-search-open','false');
  await a.r.accept({type:'patches',patches:[{id:'r6',kind:'attributes',tag:'details',attributes:[]}]});assert.equal(group.hasAttribute('open'),true);assert.equal(group.getAttribute('data-librememo-runtime-id'),'r6');
});
test('consumed book image payloads can be released without deleting volumes, notes or arbitrary nodes',async()=>{
  const a=runtime(),asset=a.doc.createElement('script');asset.id='book-asset-0';asset.type='application/octet-stream';asset.textContent='original image bytes';a.doc.body.append(asset);await a.r.accept({type:'initial',html:initial,assets:['book-asset-0']});assert.ok(a.doc.getElementById('book-asset-0'));
  await a.r.accept({type:'released-assets',ids:['book-asset-0','book-volume-0','librememo-data','r4']});assert.equal(a.doc.getElementById('book-asset-0'),null);assert.ok(a.doc.getElementById('book-volume-0'));assert.match(a.doc.getElementById('librememo-data').textContent,/original private notes/);assert.ok(a.doc.querySelector('article'));
});
test('unsupported RPC operations, malformed selectors and oversized patch lists cannot modify the reader',async()=>{
  const a=runtime();await a.r.accept({type:'initial',html:initial});const before=a.doc.documentElement.outerHTML;
  await a.r.accept({type:'eval',code:'parent.attack()'});await a.r.accept({type:'file-write',path:'../outside',value:'attack'});
  await a.r.accept({type:'patches',patches:[{id:'r4"] body',kind:'content',html:'<body>attack</body>'},{id:'r9999',kind:'content',html:'<article>attack</article>'}]});
  await a.r.accept({type:'patches',patches:Array.from({length:10001},()=>({id:'r4',kind:'content',html:'<article>attack</article>'}))});assert.equal(a.doc.documentElement.outerHTML,before);
});
test('source navigation accepts only bounded local fragments and preserves original handlers without overriding app targets',async()=>{
  const a=runtime(),navigations=[];a.r.onNavigate=hash=>navigations.push(hash);
  await a.r.accept({type:'navigation',hash:'#early'});assert.deepEqual(navigations,[]);
  await a.r.accept({type:'initial',html:initial});const before=a.doc.documentElement.outerHTML;
  for(const hash of ['https://outside.invalid/','javascript:attack()','#bad\nvalue','#'+'x'.repeat(2000),{},null])await a.r.accept({type:'navigation',hash});
  assert.deepEqual(navigations,[]);assert.equal(a.doc.documentElement.outerHTML,before);
  await a.r.accept({type:'navigation',hash:'#%EC%A0%88'});assert.deepEqual(navigations,['#%EC%A0%88']);
  const host=a.doc.createElement('section'),link=a.doc.createElement('a'),sent=[];host.dataset.librememoUi='';link.href='#chapter';link.setAttribute('data-librememo-runtime-id','r10');host.append(link);host.addEventListener('click',event=>event.preventDefault(),true);a.doc.body.append(host);a.r.index(host);a.r.send=value=>sent.push(value);a.r.bind();link.dispatchEvent(new a.doc.defaultView.Event('click',{bubbles:true,cancelable:true}));assert.deepEqual(sent,[{type:'click',id:'r10',navigate:false}],'the source handler still runs while the app retains its precise keyword/annotation target');sent.length=0;
  const sourceLink=a.doc.createElement('a');sourceLink.setAttribute('data-librememo-runtime-id','r11');sourceLink.textContent='sanitized source action';a.doc.body.append(sourceLink);a.r.index(sourceLink);sourceLink.dispatchEvent(new a.doc.defaultView.Event('click',{bubbles:true,cancelable:true}));assert.deepEqual(sent,[{type:'click',id:'r11'}],'source anchors remain usable after executable hrefs have been sanitized');
  sourceLink.setAttribute('href','https://outside.invalid/');sourceLink.dispatchEvent(new a.doc.defaultView.Event('click',{bubbles:true,cancelable:true}));assert.equal(sent.length,1,'external links keep the browser handoff path');
  const movedHost=a.doc.createElement('div'),clear=a.doc.createElement('button');movedHost.dataset.librememoUi='';clear.setAttribute('data-librememo-runtime-id','r12');movedHost.append(clear);a.doc.body.append(movedHost);a.r.index(movedHost);clear.dispatchEvent(new a.doc.defaultView.Event('click',{bubbles:true,cancelable:true}));assert.deepEqual(sent.at(-1),{type:'click',id:'r12'},'source controls moved into the app search panel keep their original action');
  a.r.disposed=true;await a.r.accept({type:'navigation',hash:'#late'});assert.deepEqual(navigations,['#%EC%A0%88']);
});
test('delegated source actions on ordinary elements still receive clicks without replaying app UI or editing controls',async()=>{
  const a=runtime();await a.r.accept({type:'initial',html:initial});
  const action=a.doc.createElement('div');action.setAttribute('data-librememo-runtime-id','r9');action.innerHTML='<span data-librememo-runtime-id="r10">Chapter action</span>';a.doc.body.append(action);a.r.index(action);
  const sent=[];a.r.send=value=>sent.push(value);a.r.bind();
  const click=node=>node.dispatchEvent(new a.doc.defaultView.Event('click',{bubbles:true,cancelable:true}));
  click(action.firstElementChild);assert.deepEqual(sent,[{type:'click',id:'r10'}]);sent.length=0;
  action.addEventListener('click',event=>event.preventDefault());click(action);assert.deepEqual(sent,[],'an app-consumed ordinary click is not a source action');
  const panel=a.doc.createElement('section');panel.setAttribute('data-librememo-ui','');const item=a.doc.createElement('div');item.setAttribute('data-librememo-runtime-id','r11');panel.append(item);a.doc.body.append(panel);a.r.index(panel);click(item);assert.deepEqual(sent,[]);
  for(const tag of ['input','textarea','select']){const field=a.doc.createElement(tag);field.setAttribute('data-librememo-runtime-id','r12');a.doc.body.append(field);a.r.index(field);click(field);assert.deepEqual(sent,[],'native field focus and selection are not cancelled: '+tag);field.remove();}
});
test('source scroll targets must be mapped live nodes and a restricted display history never disables navigation',async()=>{
  const a=runtime(),scrolled=[],navigated=[];a.r.onScroll=node=>scrolled.push(node);a.r.onNavigate=hash=>navigated.push(hash);
  await a.r.accept({type:'navigation',target:'r5'});assert.deepEqual(scrolled,[]);
  await a.r.accept({type:'initial',html:initial});
  for(const target of ['r999','r5.invalid','https://outside.invalid',{},null])await a.r.accept({type:'navigation',target});assert.deepEqual(scrolled,[]);
  const paragraph=a.doc.querySelector('p');await a.r.accept({type:'navigation',target:'r5'});assert.deepEqual(scrolled,[paragraph]);
  paragraph.remove();await a.r.accept({type:'navigation',target:'r5'});assert.equal(scrolled.length,1);
  let attempts=0;Object.defineProperty(a.doc,'defaultView',{configurable:true,value:{location:{href:'about:srcdoc'},history:{replaceState(){attempts++;throw new DOMException('Restricted URL','SecurityError');}}}});
  await a.r.accept({type:'navigation',hash:'#chapter'});assert.equal(attempts,1);assert.deepEqual(navigated,['#chapter']);assert.equal(a.r.disposed,false);
});
test('source nodes cannot replace metadata or append executable content via attribute patches',async()=>{
  const a=runtime();await a.r.accept({type:'initial',html:initial});
  await a.r.accept({type:'patches',patches:[{id:'r5',kind:'attributes',tag:'script',attributes:[['src','https://remote.invalid/run.js'],['data-librememo-runtime-id','r5']]},{id:'r5',kind:'content',html:'<script data-librememo-runtime-id="r5">attack()</script>'}]});
  assert.equal(a.doc.querySelector('p').textContent,'Current text');assert.equal(a.doc.querySelector('script[src]'),null);assert.match(a.doc.getElementById('librememo-data').textContent,/original private notes/);
});
test('attributes are accepted only for the element they were cleaned for',async()=>{
  const nested='<link data-librememo-runtime-id="r8" rel="stylesheet"><iframe data-librememo-runtime-id="r9" srcdoc="&lt;p&gt;Nested&lt;/p&gt;"></iframe>';
  const a=runtime();await a.r.accept({type:'initial',html:initial.replace('</article>',nested+'</article>')});
  const link=a.doc.querySelector('link'),frame=a.doc.querySelector('iframe'),before=[link,frame,a.doc.querySelector('p')].map(node=>node.outerHTML);
  for(const [id,tag,name,value] of [['r8','p','rel','preconnect'],['r8','a','rel','prerender'],['r9','p','srcdoc','<link rel="preconnect" href="https://a.invalid">'],['r5','a','href','https://remote.invalid'],['r5',undefined,'title','x']])await a.r.accept({type:'patches',patches:[{id,kind:'attributes',tag,attributes:[[name,value]]}]});
  assert.deepEqual([link,frame,a.doc.querySelector('p')].map(node=>node.outerHTML),before);
  await a.r.accept({type:'patches',patches:[{id:'r8',kind:'attributes',tag:'link',attributes:[['rel','preconnect stylesheet']]},{id:'r5',kind:'attributes',tag:'p',attributes:[['title','Changed']]}]});
  assert.equal(link.getAttribute('rel'),'stylesheet');assert.equal(a.doc.querySelector('p').getAttribute('title'),'Changed','a script still changes the attributes of its own elements');
});
test('a sample shown by a page with scripts reads as in its file, and the links of the page stay without hints',async()=>{
  const muted='<link rel="xreconnect stylesheet" href="https://a.invalid" data-librememo-runtime-id="r8"><code data-librememo-runtime-id="r9">&lt;link rel="xreconnect"&gt;</code>',a=runtime();
  await a.r.accept({type:'initial',html:initial.replace('</article>',muted+'</article>')});
  const shown=()=>[a.doc.querySelector('link').getAttribute('rel'),a.doc.querySelector('code').textContent];
  assert.deepEqual(shown(),['stylesheet','<link rel="preconnect">']);
  await a.r.accept({type:'patches',patches:[{id:'r4',kind:'content',html:'<article data-librememo-runtime-id="r4">'+muted+'</article>'},{id:'r5',kind:'attributes',tag:'p',attributes:[]}]});assert.deepEqual(shown(),['stylesheet','<link rel="preconnect">']);
  await a.r.accept({type:'patches',patches:[{id:'r8',kind:'attributes',tag:'link',attributes:[['rel','xrerender icon'],['title','rel="xrefetch"']]}]});assert.equal(a.doc.querySelector('link').getAttribute('rel'),'icon');assert.equal(a.doc.querySelector('link').getAttribute('title'),'rel="prefetch"');
});
test('document preferences remain bounded inert pairs and round-trip separately from app settings',async()=>{
  const values=[['font-size','36'],['__proto__','inert string'],['font-size','duplicate'],['not-string',{}],['oversized','x'.repeat(262145)]];
  const expected=[['font-size','36'],['__proto__','inert string']];assert.deepEqual(cleanSourceStorage(values),expected);assert.equal(cleanSourceStorage(Array.from({length:300},(_,i)=>['k'+i,'v'])).length,256);assert.deepEqual(cleanSourceStorage({secret:'app value'}),[]);
  const parsed=parseHTML('<html><head><script id="librememo-data" type="application/json">'+JSON.stringify({version:1,annotations:[],view:{sourceStorage:values}})+'</script></head><body><p>Text</p></body></html>');assert.deepEqual(parsed.metadata.view.sourceStorage,expected);
  const a=runtime();let saved;a.r.onStorage=value=>saved=value;await a.r.accept({type:'storage',entries:values});assert.deepEqual(saved,expected);assert.match(a.doc.getElementById('librememo-data').textContent,/original private notes/);
  const r=Object.create(Reader.prototype);Object.assign(r,{metadata:parsed.metadata,host:{hidden:false},viewport:{scrollTop:30,scrollLeft:0},zoom:1,autoFit:true,callbacks:{}});assert.equal(r.rememberPosition(),true);assert.deepEqual(r.metadata.view.sourceStorage,expected);assert.equal(r.rememberPosition(),false);
});
test('source form values are plain data, cannot target app metadata and stale responses cannot overwrite newer typing',async()=>{
  const a=runtime();await a.r.accept({type:'initial',html:initial.replace('</article>','<input id="query" data-librememo-runtime-id="r6" value="draft"><input type="file" data-librememo-runtime-id="r7"></article>')});const input=a.doc.getElementById('query');input.value='new typing';a.r.controlRevisions.set('r6',2);
  await a.r.accept({type:'patches',patches:[{id:'r6',kind:'control',value:'stale',revision:1}]});assert.equal(input.value,'new typing');
  await a.r.accept({type:'patches',patches:[{id:'r6',kind:'control',value:'',revision:2},{id:'r7',kind:'control',value:'/private/file',revision:2},{id:'r4',kind:'control',value:'<script>attack()</script>',revision:2}]});assert.equal(input.value,'');assert.equal(a.doc.querySelector('article').textContent,'Current text');assert.equal(a.doc.querySelector('[type=file]').getAttribute('value'),null);assert.match(a.doc.getElementById('librememo-data').textContent,/original private notes/);
});
test('an explicit export restores original code only in a detached annotated clone',async()=>{
  const a=runtime(),script=a.doc.createElement('script');script.textContent='window.originalSource=true';a.r.originalScripts=[{node:script,parent:{tag:'body',path:[1]}}];a.r.originalHandlers=[{target:{tag:'p',id:'export-target',path:[]},attributes:[['onclick','sourceAction()']]}];await a.r.accept({type:'initial',html:initial.replace('<p data-','<p id="export-target" data-')});
  const exported=a.r.exportDocument();assert.match(exported.querySelector('script:not([type])').textContent,/originalSource/);assert.equal(exported.getElementById('export-target').getAttribute('onclick'),'sourceAction()');assert.equal(exported.querySelector('[data-librememo-runtime-id]'),null);assert.equal(a.doc.querySelector('[onclick],script:not(#librememo-data):not([type="application/octet-stream"])'),null);assert.match(exported.getElementById('librememo-data').textContent,/original private notes/);
});
test('the source CSP cannot fetch or load external scripts and the display policy prohibits execution',()=>{
  assert.match(LOCAL_CSP,/script-src 'none'/);assert.match(SCRIPT_CSP,/connect-src data: blob:/);const scripts=SCRIPT_CSP.match(/script-src ([^;]+)/)[1];assert.ok(!/https?:/.test(scripts));
});
test('reader and migration never give an imported document scripts together with the app origin',async()=>{
  for(const path of ['reader.js','migrate.js']){const source=await readFile(new URL('../public/src/'+path,import.meta.url),'utf8');assert.doesNotMatch(source,/setAttribute\('sandbox',\s*'[^']*allow-scripts[^']*allow-same-origin|setAttribute\('sandbox',\s*'[^']*allow-same-origin[^']*allow-scripts/);assert.match(source,/new IsolatedRuntime/);}
  const source=await readFile(new URL('../public/src/isolated-runtime.js',import.meta.url),'utf8');assert.match(source,/setAttribute\('sandbox','allow-scripts'\)/);assert.match(source,/event\.source!==frame\.contentWindow/);assert.match(source,/value\?\.channel!==this\.channel/);
});

test('source drawer commands require the document channel and change only the fixed drawer state',async()=>{
  const doc=documentFor('<html><head></head><body><nav id="reader-nav"></nav><button id="reader-menu" aria-expanded="false"></button><p id="private">untouched</p></body></html>');let changes=0;
  const command=new Function('document','channel','schedule',await runnerPart(COMMAND)+';return command;')(doc,'this-document',()=>changes++);
  command({channel:'another-document',type:'sidebar',open:true});assert.equal(doc.body.classList.contains('toc-open'),false);assert.equal(changes,0);
  for(const open of ['true',1,{},null])command({channel:'this-document',type:'sidebar',open});assert.equal(changes,0);
  command({channel:'this-document',type:'sidebar',open:true,selector:'#private',value:'must not run'});assert.equal(doc.body.classList.contains('toc-open'),true);assert.equal(doc.querySelector('#reader-menu').getAttribute('aria-expanded'),'true');assert.equal(doc.querySelector('#private').textContent,'untouched');assert.equal(changes,1);
  command({channel:'this-document',type:'sidebar',open:true});assert.equal(changes,1,'unchanged state cannot generate a mutation/reply loop');command({channel:'this-document',type:'sidebar',open:false});assert.equal(doc.body.classList.contains('toc-open'),false);assert.equal(doc.querySelector('#reader-menu').getAttribute('aria-expanded'),'false');assert.equal(changes,2);
});

test('local source drawer updates invalidate only their class and accessibility baselines',()=>{
  const doc=documentFor('<html><head></head><body data-librememo-runtime-id="r1" class="original"><nav id="reader-nav"></nav><button id="reader-menu" data-librememo-runtime-id="r2" aria-expanded="true"></button></body></html>'),r=Object.create(IsolatedRuntime.prototype),sent=[];
  Object.assign(r,{doc,nodes:new Map(),attributes:new Map(),send:value=>sent.push(value)});r.index(doc.documentElement);doc.body.classList.add('toc-open');doc.querySelector('#reader-menu').setAttribute('aria-expanded','false');r.setSidebar(false);
  assert.equal(r.attributes.get('r1').get('class'),'original toc-open');assert.equal(r.attributes.get('r2').get('aria-expanded'),'false');assert.deepEqual(sent,[{type:'sidebar',open:false}]);assert.equal(doc.body.getAttribute('class'),'original toc-open');
});

test('radio and checkbox bindings forward checked state and bump sibling radio revisions against stale patches',async()=>{
  const doc=documentFor('<html><head></head><body><form><label><input type="radio" name=":r0:" value="on" data-librememo-runtime-id="r1"></label><label><input type="radio" name=":r0:" value="on" data-librememo-runtime-id="r2"></label><input type="checkbox" value="on" data-librememo-runtime-id="r3"></form></body></html>');
  const r=new IsolatedRuntime({host:{ownerDocument:doc},doc,source:new Blob(['quiz'])});
  const sent=[];r.send=value=>sent.push(value);r.index(doc.documentElement);r.bind();
  const [radio1,radio2]=doc.querySelectorAll('input[type="radio"]');
  const checkbox=doc.querySelector('input[type="checkbox"]');

  radio1.checked=true;
  radio1.dispatchEvent(new doc.defaultView.Event('input',{bubbles:true}));
  radio1.dispatchEvent(new doc.defaultView.Event('change',{bubbles:true}));
  assert.deepEqual(sent.slice(0,2),[
    {type:'input',id:'r1',value:'on',checked:true,revision:1},
    {type:'change',id:'r1',value:'on',checked:true,revision:2},
  ]);
  assert.equal(r.controlRevisions.get('r2'),2,'sibling radio in the same group advances revision');

  // Switch to radio2; a stale revision-2 patch for radio1 must not re-check radio1.
  radio1.checked=false;radio2.checked=true;
  radio2.dispatchEvent(new doc.defaultView.Event('change',{bubbles:true}));
  assert.equal(r.controlRevisions.get('r1'),3);
  await r.accept({type:'patches',patches:[{id:'r1',kind:'control',value:'on',checked:true,revision:2}]});
  assert.equal(radio1.checked,false);assert.equal(radio2.checked,true);

  checkbox.checked=true;
  checkbox.dispatchEvent(new doc.defaultView.Event('change',{bubbles:true}));
  assert.deepEqual(sent.at(-1),{type:'change',id:'r3',value:'on',checked:true,revision:4});
});

test('bootstrap command toggles checkable inputs once via click and writes text values through native prototype setters',async()=>{
  const doc=documentFor('<html><head></head><body><form><input id="opt1" type="radio" name=":r0:" value="on"><input id="cb" type="checkbox" value="on"><input id="short" type="text" value=""></form></body></html>');
  const radio=doc.getElementById('opt1'),checkbox=doc.getElementById('cb'),short=doc.getElementById('short');
  let radioClicks=0,cbClicks=0,shortInputEvents=0,appliedInput=0,scheduled=0;
  radio.click=()=>{radioClicks++;radio.checked=true;};
  checkbox.click=()=>{cbClicks++;checkbox.checked=!checkbox.checked;};
  // Mimic React valueTracker shadowing instance.value so direct assignment would hide changes.
  let nativeValue='',trackedValue='';
  const FakeInputProto={};
  Object.defineProperty(FakeInputProto,'value',{get(){return nativeValue;},set(v){nativeValue=String(v);},configurable:true});
  Object.defineProperty(short,'value',{get(){return nativeValue;},set(v){nativeValue=String(v);trackedValue=nativeValue;},configurable:true});
  short.addEventListener('input',()=>{shortInputEvents++;assert.notEqual(trackedValue,nativeValue,'native setter must bypass instance value tracker');});
  const nodes=new Map([['r1',radio],['r2',checkbox],['r3',short]]);
  const runner=new Function('document','channel','nodes','appliedInput','navigationEnabled','pendingNavigation','schedule','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','Event',
    await runnerPart(COMMAND)+';return {command,getApplied:()=>appliedInput};'
  )(doc,'ch',nodes,appliedInput,false,null,()=>scheduled++,{prototype:FakeInputProto},{prototype:{}},{prototype:{}},doc.defaultView.Event);

  // Receiving both input and change for checked=true triggers click() exactly once.
  runner.command({channel:'ch',type:'input',id:'r1',value:'on',checked:true,revision:1});
  runner.command({channel:'ch',type:'change',id:'r1',value:'on',checked:true,revision:2});
  assert.equal(radioClicks,1);assert.equal(radio.checked,true);assert.equal(runner.getApplied(),2);

  runner.command({channel:'ch',type:'input',id:'r2',value:'on',checked:true,revision:3});
  runner.command({channel:'ch',type:'change',id:'r2',value:'on',checked:true,revision:4});
  assert.equal(cbClicks,1);assert.equal(checkbox.checked,true);
  runner.command({channel:'ch',type:'input',id:'r2',value:'on',checked:false,revision:5});
  runner.command({channel:'ch',type:'change',id:'r2',value:'on',checked:false,revision:6});
  assert.equal(cbClicks,2);assert.equal(checkbox.checked,false);

  runner.command({channel:'ch',type:'input',id:'r3',value:'정답',revision:7});
  assert.equal(nativeValue,'정답');assert.equal(shortInputEvents,1);
});

test('a press on a drawing or a formula, which have no click() of their own, still sends the scripts a click',async()=>{
  const doc=documentFor('<html><head></head><body><svg><g id="shape"></g></svg><p id="text">x</p></body></html>'),heard=[];
  for(const id of ['shape','text'])doc.getElementById(id).addEventListener('click',event=>heard.push([id,event.bubbles,event.cancelable,event.button,event.which]));
  const {command,seen}=await pressing(doc,new Map([['r1',doc.getElementById('shape')],['r2',doc.getElementById('text')]]));
  command({channel:'ch',type:'click',id:'r1'});command({channel:'ch',type:'click',id:'r2'});command({channel:'another',type:'click',id:'r2'});
  assert.deepEqual(heard,[['shape',true,true,0,1],['text',true,true,0,1]]);assert.deepEqual(seen,{hashes:[],navigations:[],native:[],code:[]});
});

test('bootstrap command dispatches JS submit events for sandboxed forms and submit buttons without widening sandbox',async()=>{
  const doc=documentFor('<html><head></head><body><form id="quiz"><button id="sub" type="submit"><b id="word">제출</b></button><button id="plain" type="button">초기화</button></form></body></html>');
  const form=doc.getElementById('quiz'),sub=doc.getElementById('sub'),plain=doc.getElementById('plain');let submits=0,buttonClicks=0;
  form.addEventListener('submit',e=>{e.preventDefault();submits++;});sub.form=form;plain.form=form;for(const button of [sub,plain])button.addEventListener('click',()=>buttonClicks++);
  const {command}=await pressing(doc,new Map([['r1',form],['r2',sub],['r3',plain],['r4',doc.getElementById('word')]]));

  command({channel:'ch',type:'click',id:'r2'});
  assert.equal(buttonClicks,1);assert.equal(submits,1,'clicking a submit button dispatches form submit');
  command({channel:'ch',type:'click',id:'r3'});
  assert.equal(buttonClicks,2);assert.equal(submits,1,'type=button does not dispatch form submit');
  command({channel:'ch',type:'submit',id:'r1'});
  assert.equal(submits,2,'direct submit command dispatches form submit');
  command({channel:'ch',type:'click',id:'r4'});
  assert.equal(buttonClicks,3);assert.equal(submits,3,'the words on a submit button belong to it');
  const refuse=event=>event.preventDefault();sub.addEventListener('click',refuse);command({channel:'ch',type:'click',id:'r2'});sub.removeEventListener('click',refuse);
  assert.equal(buttonClicks,4);assert.equal(submits,3,'a handler can keep the form from being submitted');
  sub.disabled=true;
  command({channel:'ch',type:'click',id:'r2'});
  assert.equal(buttonClicks,4,'a second press that was on its way when the button went off is none');assert.equal(submits,3,'disabled submit button does not submit');
});

test('the runner itself does what a link does, after the last handler and only if none of them prevented the press',async()=>{
  const links={far:'#far',code:'javascript:ran()',stopped:'#stopped',refused:'#refused',changed:'#old',up:'#',outside:'https://outside.invalid/',relative:'view.html',empty:'',
    leaves:"javascript:location.href='view.html'",again:'javascript:window.location.reload()',here:"javascript:open('view.html','_self')",asks:"javascript:if(location.href==='x')ran()",part:"javascript:location.hash='far'",
    // The address names a function, and it is the function that leaves. (Only the one that is named is looked at.)
    calls:'javascript:leave(1)',method:'javascript:void quiz.restart()',opens:'javascript:menu(leave)',other:'javascript:parent.run()'};
  const wants={far:{hashes:['#far'],navigations:['#far']},code:{code:['ran()']},stopped:{hashes:['#stopped'],navigations:['#stopped']},changed:{hashes:['#new'],navigations:['#new']},up:{hashes:['#'],navigations:['#']},asks:{code:["if(location.href==='x')ran()"]},part:{code:["location.hash='far'"]},opens:{code:['menu(leave)']},other:{code:['parent.run()']}};
  const doc=documentFor('<html><head></head><body>'+Object.entries(links).map(([id,href])=>`<p><a id="${id}" href="${href}"><b>${id}</b></a></p>`).join('')+'</body></html>'),nodes=new Map(),heard=[];
  for(const id of Object.keys(links)){const link=doc.getElementById(id);nodes.set(id,link.querySelector('b'));link.addEventListener('click',event=>{heard.push(id);if(id==='stopped')event.stopPropagation();if(id==='refused')event.preventDefault();if(id==='changed')link.setAttribute('href','#new');});}
  const {press,seen,MouseEvent,window}=await pressing(doc,nodes);
  Object.assign(window,{leave(){window.location.href='view.html';},quiz:{restart(){window.location.reload();}},menu(){window.leave();},parent:{get run(){throw Error('Another window does not show what it has');}}});
  const taken=()=>{const now=structuredClone(seen);for(const list of Object.values(seen))list.length=0;return now;};
  for(const id of Object.keys(links)){press(nodes.get(id));assert.deepEqual(heard.splice(0),[id]);assert.deepEqual(taken(),{hashes:[],navigations:[],native:[],code:[],...wants[id]},'the press on '+id);}
  // A script from the network could want "#" for something of its own, and it never got here to say so.
  const strange=doc.createElement('script');strange.src='https://scripts.invalid/menu.js';doc.body.append(strange);press(nodes.get('up'));assert.deepEqual(taken().navigations,[]);
  // A script of the page that made the press itself sees on its own event that a handler prevented it.
  for(const [id,prevented] of [['refused',true],['far',false]]){const own=new MouseEvent('click',{bubbles:true,cancelable:true});assert.equal(press(nodes.get(id),own),!prevented);assert.equal(own.defaultPrevented,prevented);}
});

test('in Safari a document moves among places of its own only, because the history before them belongs to the app',async()=>{
  const part=await runnerPart('  // The history is the one of the whole tab','  // A document can write itself anew'),visit=safari=>{
    const steps=[],history={length:5,go:by=>steps.push(by)},{placed,arrived}=new Function('history','safari',part+';return {placed,arrived(){if(moving)moving=false;else placed();}};')(history,safari);
    return {history,steps,placed(){history.length++;placed();},arrived};
  };
  const page=visit(true);page.history.back();page.history.go(-2);page.history.forward();page.history.go(0);page.history.go();assert.deepEqual(page.steps,[]);
  page.placed();page.placed();page.history.go(-3);assert.deepEqual(page.steps,[]);page.history.back();page.arrived();page.history.back();page.arrived();page.history.back();assert.deepEqual(page.steps,[-1,-1]);
  page.history.go(3);page.history.forward();page.arrived();assert.deepEqual(page.steps,[-1,-1,1]);page.placed();page.history.forward();assert.deepEqual(page.steps,[-1,-1,1],'a new place ends the way forward');
  // Chrome keeps the app where it is by itself. A new start of the document would end its scripts there as well.
  const other=visit(false);other.history.back();other.history.go('2');other.history.go(0);assert.deepEqual(other.steps,[-1,2]);
});

test('a press belongs to the innermost link on its way, unless something with an effect of its own comes first',()=>{
  const doc=documentFor(`<html><body><form id="form"><a id="link" href="#x"><b id="bold">x</b><button id="button" type="button">x</button><button id="send" type="submit">x</button><input id="box" type="checkbox"><input id="field" type="text"><label id="label"><i id="word">x</i></label>
    <details><summary id="summary"><u id="line">x</u></summary></details></a></form><p><a id="outer" href="#x"><svg><g id="inner" xmlns="http://www.w3.org/1998/Math/MathML" xlink:href="#y"><rect id="shape"></rect></g></svg></a></p>
    <map><area id="area" href="#x"></map><p><a id="place" name="x"><s id="named">x</s></a></p><p><a id="taken"><q id="code">x</q></a></p></body></html>`);
  const id=name=>doc.getElementById(name),wayFrom=node=>{const way=[];for(;node;node=node.parentNode)way.push(node);return way;},hit=(name,runsCode)=>pressedLink(wayFrom(id(name)),runsCode)?.id??null;
  Object.defineProperty(id('inner'),'namespaceURI',{value:'http://www.w3.org/1998/Math/MathML'});for(const name of ['button','send','box','field'])id(name).form=id('form');id('label').control=id('box');
  assert.deepEqual(['bold','button','field','shape','area','link'].map(name=>hit(name)),['link','link','link','inner','area','link']);
  assert.deepEqual(['send','box','label','word','summary','line','named','code','form'].map(name=>hit(name)),Array(9).fill(null));
  // A button that belongs to no form sends nothing, and a label can stand for a field to write in.
  id('send').form=null;id('label').control=id('field');assert.deepEqual(['send','word'].map(name=>hit(name)),['link','link']);
  assert.equal(hit('code',node=>node.id==='taken'),'taken','the shown copy has lost the address of this one, because it was code');
  assert.deepEqual(['link','inner','place'].map(name=>linkAddress(id(name))),['#x','#y','']);assert.equal(linkAddress({href:{animVal:' #moved '},getAttribute:()=>'#old'}),'#moved','an animation has put another address there');
});

test('the code of an address is read as Chrome reads it',()=>{
  for(const [address,code] of [['javascript:run()','run()'],[' JavaScript:run()','run()'],['java\nscr\tipt:run(\r\n1)','run(1)'],["javascript:tell('co%64e %ED%95%9C')","tell('code 한')"],["javascript:tell('한글')","tell('한글')"],
    ["javascript:tell('100% sure %ED%95%9C')","tell('100% sure 한')"],["javascript:tell('50%')","tell('50%')"],["javascript:tell('%B0%A1')","tell('°¡')"],['javascript:a+b%2Bc#d?e','a+b+c#d?e'],
    ['javascript:',''],['#javascript:run()',''],['https://x.invalid/',''],['',''],['data:text/html,x','']])assert.equal(linkCode(address),code,address);
});
