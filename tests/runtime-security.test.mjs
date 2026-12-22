import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {documentFor,installDOM} from './dom.mjs';
import {savedMainFrame,parseHTML,sanitizeRuntimeHTML,LOCAL_CSP,SCRIPT_CSP} from '../public/src/document.js';
import {IsolatedRuntime,needsIsolatedRuntime,privateRuntimeSource,runtimeMutationRoots} from '../public/src/isolated-runtime.js';
import {cleanSourceStorage} from '../public/src/model.js';
import {Reader} from '../public/src/reader.js';
installDOM();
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
  const text=await readFile(new URL('../public/src/isolated-runtime.js',import.meta.url),'utf8'),start=text.indexOf('  const command=value=>{'),end=text.indexOf('  // The address of the link',start);
  const doc=documentFor('<html><head></head><body><nav id="reader-nav"></nav><button id="reader-menu" aria-expanded="false"></button><p id="private">untouched</p></body></html>');let changes=0;
  const command=new Function('document','channel','schedule',text.slice(start,end)+';return command;')(doc,'this-document',()=>changes++);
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
  const text=await readFile(new URL('../public/src/isolated-runtime.js',import.meta.url),'utf8');
  const start=text.indexOf('  const command=value=>{'),end=text.indexOf('  // The address of the link',start);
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
    text.slice(start,end)+';return {command,getApplied:()=>appliedInput};'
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
  const text=await readFile(new URL('../public/src/isolated-runtime.js',import.meta.url),'utf8');
  const start=text.indexOf('  const command=value=>{'),end=text.indexOf('  // The address of the link',start);assert.ok(start>0&&end>start);
  const doc=documentFor('<html><head></head><body><svg><g id="shape"></g></svg><p id="text">x</p></body></html>');
  const heard=[],shape={nodeType:1,localName:'g',isConnected:true,disabled:undefined,matches:()=>false,dispatchEvent:event=>heard.push(event)},plain=doc.getElementById('text');let clicks=0;plain.click=()=>clicks++;
  class MouseEvent{constructor(type,options){Object.assign(this,{type},options);}}
  const runner=new Function('document','channel','nodes','navigationEnabled','pendingNavigation','navigationSuppressed','location','silentHashes','rememberSilentHash','schedule','MouseEvent','window',
    text.slice(start,end)+';return command;'
  )(doc,'ch',new Map([['r1',shape],['r2',plain]]),false,null,0,{href:'about:srcdoc'},[],()=>{},()=>{},MouseEvent,'the window');
  runner({channel:'ch',type:'click',id:'r1'});runner({channel:'ch',type:'click',id:'r2'});
  assert.deepEqual(heard.map(event=>({...event})),[{type:'click',bubbles:true,cancelable:true,composed:true,view:'the window'}]);assert.equal(clicks,1);
});
test('bootstrap command dispatches JS submit events for sandboxed forms and submit buttons without widening sandbox',async()=>{
  const text=await readFile(new URL('../public/src/isolated-runtime.js',import.meta.url),'utf8');
  const start=text.indexOf('  const command=value=>{'),end=text.indexOf('  // The address of the link',start);
  const doc=documentFor('<html><head></head><body><form id="quiz"><button id="sub" type="submit">제출</button><button id="plain" type="button">초기화</button></form></body></html>');
  const form=doc.getElementById('quiz'),sub=doc.getElementById('sub'),plain=doc.getElementById('plain');
  let submits=0,buttonClicks=0;
  form.addEventListener('submit',e=>{e.preventDefault();submits++;});
  sub.form=form;plain.form=form;
  sub.click=()=>{buttonClicks++;sub.dispatchEvent(new doc.defaultView.Event('click',{bubbles:true,cancelable:true}));};
  plain.click=()=>{buttonClicks++;plain.dispatchEvent(new doc.defaultView.Event('click',{bubbles:true,cancelable:true}));};
  const nodes=new Map([['r1',form],['r2',sub],['r3',plain]]);
  const runner=new Function('document','channel','nodes','appliedInput','navigationEnabled','pendingNavigation','navigationSuppressed','location','silentHashes','rememberSilentHash','schedule','Event',
    text.slice(start,end)+';return command;'
  )(doc,'ch',nodes,0,false,null,0,{href:'about:srcdoc'},[],()=>{},()=>{},doc.defaultView.Event);

  runner({channel:'ch',type:'click',id:'r2'});
  assert.equal(buttonClicks,1);assert.equal(submits,1,'clicking a submit button dispatches form submit');
  runner({channel:'ch',type:'click',id:'r3'});
  assert.equal(buttonClicks,2);assert.equal(submits,1,'type=button does not dispatch form submit');
  runner({channel:'ch',type:'submit',id:'r1'});
  assert.equal(submits,2,'direct submit command dispatches form submit');
  sub.disabled=true;
  runner({channel:'ch',type:'click',id:'r2'});
  assert.equal(submits,2,'disabled submit button does not submit');
});
