import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {documentFor,installDOM} from './dom.mjs';
import {disarm} from '../public/src/listening-frame.js';
import {fitSafariPages,OFFICE_STYLE,svgSize} from '../public/src/office-common.js';
import {hideHints,showSource} from '../public/src/connection-hints.js';
import {IsolatedRuntime} from '../public/src/isolated-runtime.js';
installDOM();
// Safari does not deliver events from a frame without scripts. There the reading view is a frame that allows them, and these
// checks see to it that nothing in it can use that. The same things are tried in a real browser in
// browser-listening-frame.integration.mjs.
const page=(body,head='')=>documentFor('<!doctype html><html><head>'+head+'</head><body>'+body+'</body></html>');

test('whether a frame without scripts is heard is tried out once, not told from the name of the browser',async()=>{
  const browser=hears=>{let tried=0;const frames=[];return {frames,get tried(){return tried;},body:{append:frame=>{tried++;frames.push(frame);}},createElement:()=>{
    const listeners=[];return {attributes:{},style:{},setAttribute(name,value){this.attributes[name]=value;},remove(){this.removed=true;},contentDocument:{addEventListener:(type,listener)=>listeners.push([type,listener]),dispatchEvent:event=>{if(hears)for(const [type,listener] of listeners)if(type===event.type)listener(event);}}};
  }};};
  for(const [name,hears] of [['chrome',true],['safari',false]]){
    const {needsListeningFrame}=await import('../public/src/listening-frame.js?'+name),owner=browser(hears);
    assert.equal(needsListeningFrame(owner),!hears);assert.equal(needsListeningFrame(owner),!hears);assert.equal(owner.tried,1);
    assert.deepEqual(owner.frames[0].attributes,{sandbox:'allow-same-origin'},'the frame it is tried on is one like the reading view');assert.equal(owner.frames[0].removed,true);
  }
  // Where it cannot be tried, the reading view stays the frame without scripts.
  const {needsListeningFrame}=await import('../public/src/listening-frame.js?refused');assert.equal(needsListeningFrame({createElement(){throw Error('refused');}}),false);
});

test('nothing that could run is left in a page before it moves to a frame that allows scripts',()=>{
  const doc=page(`<script id="own" data-kept="1" onclick="a()" @odd="2">run()</script><script type="module" src="x.js"></script>
    <script type="application/json" id="data" onclick="a()">{"kept":true}</script><script type="text/template" id="template"><b>kept</b></script>
    <svg><script>run()</script><a id="animated" xlink:href=" java&#10;script:run()"><animate attributeName="href" values="javascript:run()"></animate><set attributeName="xlink:href" to="x"></set><animate id="moving" attributeName="cx" to="5"></animate></a></svg>
    <object data="x"></object><embed src="x"><base href="https://a.invalid/">
    <iframe id="both" sandbox="allow-scripts allow-same-origin" src="x" allow="camera" srcdoc="<p>x</p>"></iframe><iframe id="none" srcdoc="<p>x</p>"></iframe><iframe id="scripts" sandbox="allow-scripts" srcdoc="<p>x</p>"></iframe>
    <a id="link" href="JavaScript:run()">x</a><a id="old" href="vbscript:run()">x</a><a id="fine" href="#part" title="javascript: is a word here">x</a>
    <math><mrow id="formula" href="javascript:run()"><mi>x</mi></mrow><mrow id="place" href="#part"><mi>y</mi></mrow></math>
    <form action="javascript:run()"><button formaction="javascript:run()" onclick="run()" onfocus="run()" autofocus>x</button></form><p id="empty" onclick="">kept</p>`,
    '<meta http-equiv=" Refresh " content="0;url=x"><meta charset="utf-8">');
  const own=doc.getElementById('own'),data=doc.getElementById('data');
  assert.deepEqual(disarm(doc),[doc]);
  // A script stays in the page as an element, but not as the one that a parser made for running.
  const twin=doc.getElementById('own');assert.notStrictEqual(twin,own);assert.equal(twin.textContent,'run()');assert.equal(twin.getAttribute('data-kept'),'1');assert.equal(twin.getAttribute('@odd'),'2','a name that setAttribute would refuse');
  assert.strictEqual(doc.getElementById('data'),data,'data is no program');assert.equal(data.textContent,'{"kept":true}');assert.equal(doc.getElementById('template').textContent,'<b>kept</b>');
  assert.equal(doc.querySelectorAll('svg script,object,embed,base').length,0);assert.equal(doc.querySelectorAll('meta').length,1);
  assert.deepEqual(['both','none','scripts'].map(id=>doc.getElementById(id).getAttribute('sandbox')),['','','allow-scripts']);
  for(const frame of doc.querySelectorAll('iframe')){assert.equal(frame.hasAttribute('src'),false);assert.equal(frame.hasAttribute('allow'),false);assert.equal(frame.getAttribute('srcdoc'),'<p>x</p>');}
  const left=[...doc.querySelectorAll('*')].flatMap(node=>[...node.attributes].map(({name,value})=>node.localName+' '+name+'='+value));
  assert.deepEqual(left.filter(text=>/ on\w+=./.test(text)||/ (?!title)\S+=\s*(?:java\s*script|vbscript):/i.test(text)||/autofocus|href=(?!#part)/.test(text)),['animate values=javascript:run()'],'an animation that has lost what it was to change');
  assert.equal(doc.querySelector('#animated animate').hasAttribute('attributeName'),false);assert.equal(doc.getElementById('moving').getAttribute('attributeName'),'cx');
  assert.equal(doc.getElementById('fine').getAttribute('href'),'#part');assert.equal(doc.getElementById('fine').getAttribute('title'),'javascript: is a word here');
  assert.equal(doc.getElementById('formula').hasAttribute('href'),false);assert.equal(doc.getElementById('place').getAttribute('href'),'#part','a link in a formula leads somewhere, too');
});

test('shadow roots are cleaned as well, one inside the other',()=>{
  const doc=page('<div id="outer"></div>'),outer=doc.getElementById('outer').attachShadow({mode:'open'});
  outer.innerHTML='<p onclick="run()">x</p><div></div>';const inner=outer.querySelector('div').attachShadow({mode:'open'});inner.innerHTML='<script>run()</script><a href="javascript:run()">x</a>';
  const script=inner.querySelector('script');assert.deepEqual(disarm(doc),[doc,outer,inner]);
  assert.equal(outer.querySelector('p').hasAttribute('onclick'),false);assert.equal(inner.querySelector('a').hasAttribute('href'),false);assert.notStrictEqual(inner.querySelector('script'),script);
});

test('for that clean-up a closed shadow root is hidden from the parser and put back open',async()=>{
  const covered=async text=>{const found=hideHints(text,{closedRoots:true});assert.equal(await (await hideHints(new Blob([text]),{closedRoots:true})).text(),found);return found;};
  for(const [source,expected] of [
    ['<template shadowrootmode="closed"><p>x</p></template>','<template xhadowrootmode="closed"><p>x</p></template>'],
    ['<TEMPLATE SHADOWROOTMODE=&#99;losed>','<TEMPLATE XHADOWROOTMODE=&#99;losed>'],
    ['<template/shadowrootdelegatesfocus/shadowrootmode=closed>','<template/shadowrootdelegatesfocus/xhadowrootmode=closed>'],
    ['<link rel=preconnect><template shadowrootmode=closed><iframe srcdoc=x>','<link xel=preconnect><template xhadowrootmode=closed><iframe xrcdoc=x>'],
  ]){assert.equal(await covered(source),expected);assert.equal(hideHints(source),source.replace('rel=pre','xel=pre').replace('srcdoc','xrcdoc'),'only where it is asked for');}
  for(const same of ['<template shadowrootmode="open"><p>x</p></template>','<template shadowrootmode=OPEN>','<template><p>x</p></template>','<div shadowrootmode="closed">'])assert.equal(await covered(same),same);

  const sample='<template shadowrootmode="closed"></template>';
  const doc=documentFor(hideHints(`<!doctype html><html><head><script type="text/template">${sample}</script></head><body>
    <div id="host"><template shadowrootmode="closed"><p onclick="run()">inside</p><div id="deep"><template shadowrootmode="closed"><b>deeper</b></template></div></template><p>outside</p></div>
    <div id="twice"><template shadowrootmode="closed"><i>first</i></template><template shadowrootmode="closed"><i>second</i></template></div>
    <div id="wrong"><template shadowrootmode="else"><i>no root</i></template></div></body></html>`,{closedRoots:true}));
  showSource(doc,true);
  const root=doc.getElementById('host').shadowRoot;assert.equal(root.querySelector('p').textContent,'inside');assert.equal(doc.getElementById('host').innerHTML.trim(),'<p>outside</p>');
  assert.equal(root.querySelector('#deep').shadowRoot.innerHTML,'<b>deeper</b>');assert.equal(doc.getElementById('twice').shadowRoot.innerHTML,'<i>first</i>');
  assert.equal(doc.getElementById('wrong').shadowRoot??null,null);assert.equal(doc.querySelector('#wrong template').getAttribute('shadowrootmode'),'else');
  assert.equal(doc.querySelector('script').textContent,sample,'text that only looks like one reads as in the file');assert.equal(doc.querySelectorAll('[xhadowrootmode]').length,0);
  assert.equal(disarm(doc).length,4);assert.equal(root.querySelector('p').hasAttribute('onclick'),false);
});

test('a document that runs its own scripts goes on in the frame its page has moved to',async()=>{
  const content='<article data-librememo-runtime-id="r1"><button data-librememo-runtime-id="r2">Press</button></article>',from=page(content),to=page(content);
  const runtime=Object.create(IsolatedRuntime.prototype),sent=[];Object.assign(runtime,{doc:from,nodes:new Map(),attributes:new Map(),controlRevisions:new Map(),listeners:[],queue:Promise.resolve(),onPatch(){},send:value=>sent.push(value)});
  runtime.index(from.documentElement);runtime.bind();
  // In a browser the elements themselves have moved. The DOM of these tests cannot do that, so here they are others with the same ids.
  runtime.follow(to);
  const click=doc=>{const event=doc.createEvent('Event');event.initEvent('click',true,true);doc.querySelector('button').dispatchEvent(event);};
  click(to);assert.deepEqual(sent,[{type:'click',id:'r2'}],'a press in the new frame is sent, once');
  click(from);assert.equal(sent.length,1,'the old frame is left alone');
  await runtime.accept({type:'patches',patches:[{id:'r1',kind:'content',tag:'article',html:'<article data-librememo-runtime-id="r1"><p data-librememo-runtime-id="r3">New</p></article>'}]});
  assert.equal(to.querySelector('article').textContent,'New');assert.equal(from.querySelector('article').textContent,'Press');
});

test('only this one frame has scripts and the origin of the app, and two measures come before the page',async()=>{
  const source=await readFile(new URL('../public/src/listening-frame.js',import.meta.url),'utf8'),at=text=>{const found=source.indexOf(text);assert.ok(found>0,text);assert.equal(source.indexOf(text,found+1),-1,'once: '+text);return found;};
  const flags=at("'allow-same-origin allow-scripts'"),refused=at('!runsNothing(target)'),narrowed=at("next.setAttribute('sandbox','allow-same-origin')"),cleaned=at('=disarm(doc)'),moved=at('target.replaceChild(');
  assert.ok(flags<refused&&refused<narrowed&&narrowed<cleaned&&cleaned<moved);
  assert.match(source,/'<!doctype html><head><meta http-equiv="Content-Security-Policy" content="'\+policy\+'"><\/head><body><\/body>'/,'nothing of the document is in the text of that frame');
  const folder=new URL('../public/src/',import.meta.url),both=[];
  for(const name of await readdir(folder,{recursive:true}))if(name.endsWith('.js')&&/(['"`])(?=[^'"`]*allow-scripts)(?=[^'"`]*allow-same-origin)[a-z -]+\1/.test(await readFile(new URL(name,folder),'utf8')))both.push(name);
  assert.deepEqual(both,['listening-frame.js'],'no other frame of the app has both');
  const reader=await readFile(new URL('reader.js',folder),'utf8');assert.match(reader,/moveToListeningFrame\(\{[^}]*policy:LOCAL_CSP/);
  assert.match(reader,/const deafFrame = needsListeningFrame\(\)/);assert.equal((reader.match(/listenInOwnFrame\(\)/g)||[]).length,3,'its definition, and one call each for a PDF and for any other document');
});

test('pages of scans, fixed books and Korean documents carry their size, and those imported before get it as they are opened',()=>{
  const old='<main><section class="office-page ebook-fixed-page"><svg viewBox="0 0 600 800"></svg></section><section class="office-page"><div class="djvu-scan"><svg viewBox="0 0 1600 1000"></svg></div></section>'
    +'<article data-rhwp><section class="office-page"><svg viewBox="0 0 793.7 1122.5"></svg></section></article>'
    +'<section class="office-slide"><svg viewBox="0 0 960 540"></svg></section><svg id="own" viewBox="0 0 10 10"></svg></main>';
  const doc=page(old),sizes=()=>[...doc.querySelectorAll('svg')].map(svg=>svg.getAttribute('style'));
  fitSafariPages(doc);const wanted=[svgSize(600,800),svgSize(1600,1000),svgSize(793.7,1122.5),null,null];assert.deepEqual(sizes(),wanted);
  const rules=[...doc.querySelectorAll('head>style')];assert.equal(rules.length,1);assert.ok(OFFICE_STYLE.endsWith(rules[0].textContent),'the same rules as in a page imported now');
  // Only Safari follows them: no other browser knows this font
  assert.match(rules[0].textContent,/^@supports \(font:-apple-system-body\) and [^{]+\{.*\}\}$/s);
  fitSafariPages(doc);assert.equal(doc.querySelectorAll('head>style').length,1);assert.deepEqual(sizes(),wanted);
  const now=page('<div class="djvu-scan"><svg viewBox="0 0 5 6" style="'+svgSize(5,6)+'"></svg></div>');fitSafariPages(now);assert.equal(now.querySelectorAll('style').length,0);
});
