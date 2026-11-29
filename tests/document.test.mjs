import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { documentFor, installDOM } from './dom.mjs';
import { parseHTML, prepareLoadedHTML, serializeHTML, textIndex, wrapOffsets, resolveTextAnchor, cleanAnnotations } from '../public/src/document.js';
import { Reader } from '../public/src/reader.js';
installDOM();
const annotation={id:'a-1',type:'highlight',color:'#edcf67',width:3,opacity:.35,textAnchor:{start:0,end:5,quote:'Hello',prefix:'',suffix:' world'}};
test('import disables scripts, event handlers, active embeds and executable links',()=>{
  const parsed=parseHTML('<html><head><title>Safe</title><meta http-equiv="refresh" content="0;url=https://evil.test"></head><body><script>window.pwned=true</script><img src="data:image/png;base64,eA==" onerror="steal()"><a href="java\nscript:alert(1)">x</a><form action="https://evil.test"><input autofocus></form><object data="https://evil.test"></object></body></html>');
  const doc=documentFor(parsed.html);assert.equal(doc.querySelectorAll('script,object,embed,[onerror],[autofocus],meta[http-equiv="refresh"]').length,0);assert.equal(doc.querySelector('a').hasAttribute('href'),false);assert.equal(doc.querySelector('form').hasAttribute('action'),false);assert.equal(doc.querySelector('form').hasAttribute('inert'),true);assert.match(parsed.html,/script-src 'none'/);
});
test('embedded annotations, source and viewport round trip in one HTML file',()=>{
  const parsed=parseHTML('<html><head><title>Test</title></head><body><p>Hello world</p></body></html>',{source:'https://example.test/article',viewport:{width:960,height:800}});const doc=documentFor(parsed.html);parsed.metadata.annotations=[annotation];wrapOffsets(doc,0,5,{'data-librememo-mark':'','data-librememo-id':'a-1'},'background:#edcf6780');
  parsed.metadata.bookmarks=[{id:'shared-bookmark',title:'보낼 북마크',top:10,left:0}];
  const html=serializeHTML(doc,parsed.metadata);assert.match(html,/data-librememo-mark/);assert.match(html,/id="librememo-data"/);const reopened=parseHTML(html);assert.deepEqual(reopened.metadata.annotations,[annotation]);assert.deepEqual(reopened.metadata.bookmarks,parsed.metadata.bookmarks);assert.equal(reopened.metadata.source,'https://example.test/article');assert.equal(reopened.metadata.viewport.width,960);assert.equal(documentFor(reopened.html).body.textContent,'Hello world');assert.equal(documentFor(reopened.html).querySelector('[data-librememo-mark]'),null);
});
test('preparing an annotated export preserves existing drawing targets and allocates unique anchors',async()=>{
  const doc=documentFor('<html><head></head><body><p id="new">New unanchored content</p><section data-librememo-anchor="n0"><p id="saved" data-librememo-anchor="js0">Saved drawing target</p></section><p data-librememo-anchor="n0">Duplicate</p></body></html>');
  const stroke={id:'saved-stroke',type:'pen',anchor:'js0',points:[{x:.2,y:.1},{x:.8,y:.9}],color:'#ef4444',width:3,opacity:1};
  const exported=serializeHTML(doc,{version:1,annotations:[stroke]});
  for(const prepared of [parseHTML(exported),await prepareLoadedHTML(documentFor(exported))]){
    const reopened=documentFor(prepared.html),keys=[...reopened.querySelectorAll('[data-librememo-anchor]')].map(node=>node.getAttribute('data-librememo-anchor'));
    assert.equal(reopened.querySelector('#saved').getAttribute('data-librememo-anchor'),'js0');
    assert.equal(reopened.querySelector('section').getAttribute('data-librememo-anchor'),'n0');
    assert.notEqual(reopened.querySelector('#new').getAttribute('data-librememo-anchor'),'n0');
    assert.equal(new Set(keys).size,keys.length);assert.deepEqual(prepared.metadata.annotations,[stroke]);
  }
});
test('a missing drawing target is retained in metadata without substituting full-page coordinates',()=>{
  const doc=documentFor('<html><head></head><body data-librememo-anchor="body"><main></main></body></html>');
  doc.body.getBoundingClientRect=()=>({left:0,top:0,width:1100,height:8000});
  const r=Object.create(Reader.prototype);r.doc=doc;r.naturalWidth=1100;r.naturalHeight=8000;
  const stroke={id:'delayed-stroke',type:'pen',anchor:'js0',points:[{x:.2,y:.1},{x:.8,y:.9}],color:'#ef4444',width:3,opacity:1};
  r.metadata={annotations:[stroke]};r.renderDrawingLayer();
  assert.deepEqual(r.absolutePoints(stroke),[]);assert.equal(r.layer.querySelector('[data-librememo-id]'),null);
  assert.deepEqual(r.metadata.annotations,[stroke]);
  const target=doc.createElement('p');target.setAttribute('data-librememo-anchor','js0');target.getBoundingClientRect=()=>({left:40,top:60,width:400,height:120});doc.querySelector('main').append(target);
  r.renderDrawingLayer();assert.deepEqual(r.absolutePoints(stroke),[{x:120,y:72},{x:360,y:168}]);
  assert.equal(r.layer.querySelector('[data-librememo-id]').getAttribute('d'),'M120.00,72.00 L360.00,168.00');
  target.remove();r.renderDrawingLayer();assert.equal(r.layer.querySelector('[data-librememo-id]'),null);
  assert.deepEqual(r.metadata.annotations,[stroke]);
  assert.deepEqual(r.absolutePoints({...stroke,anchor:'body'}),[{x:220,y:800},{x:880,y:7200}]);
});
test('drawing targets recover renumbered paragraphs by content and stay within their saved book section',()=>{
  const doc=documentFor('<html><head></head><body data-librememo-anchor="body"><main><article id="reader-content" data-section="v0:first"><p data-librememo-anchor="n5">The saved paragraph.</p><p>Other content.</p></article></main></body></html>');
  const r=Object.create(Reader.prototype);r.doc=doc;
  const p=doc.querySelector('p'),target=r.describeDrawingTarget(p);
  const stroke={id:'persistent-target',type:'pen',anchor:'n5',anchorTarget:target,points:[{x:.1,y:.2},{x:.8,y:.9}],color:'#ef4444',width:3,opacity:1};
  assert.equal(r.resolveDrawingTarget(stroke),p);
  p.setAttribute('data-librememo-anchor','n99');
  const inserted=doc.createElement('p');inserted.textContent='Inserted before the saved paragraph';inserted.setAttribute('data-librememo-anchor','n5');p.before(inserted);
  assert.equal(r.resolveDrawingTarget(stroke),p);
  r.resolvedDrawingTargets=null;assert.equal(r.resolveDrawingTarget(stroke),p);
  p.innerHTML='<span data-librememo-mark>The saved</span> paragraph.';
  assert.equal(r.resolveDrawingTarget(stroke),p,'text marks do not change the paragraph identity');
  const saved=parseHTML(serializeHTML(doc,{version:1,annotations:[stroke]}));
  assert.deepEqual(saved.metadata.annotations[0].anchorTarget,target);
  doc.getElementById('reader-content').dataset.section='v1:first';assert.equal(r.resolveDrawingTarget(stroke),null);
  doc.getElementById('reader-content').dataset.section='v0:first';p.remove();assert.equal(r.resolveDrawingTarget(stroke),null);
});
test('pen geometry scales uniformly with text, not the reflowed paragraph box or app zoom',()=>{
  const doc=documentFor('<html><head></head><body><p data-librememo-anchor="n0">A reflowing paragraph.</p></body></html>');
  const r=Object.create(Reader.prototype);r.doc=doc;r.naturalWidth=960;r.metadata={annotations:[]};
  let fontSize=18,height=120;r.drawingFontSize=()=>fontSize;
  doc.querySelector('p').getBoundingClientRect=()=>({left:40,top:60,width:400,height});
  const pen={id:'scaled-pen',type:'pen',anchor:'n0',penBasis:{width:400,height:120,fontSize:18},points:[{x:.2,y:.1},{x:.8,y:.9}],color:'#ef4444',width:3,opacity:1};
  assert.deepEqual(r.absolutePoints(pen),[{x:120,y:72},{x:360,y:168}]);
  fontSize=36;height=480;r.zoom=2;
  assert.deepEqual(r.absolutePoints(pen),[{x:200,y:84},{x:680,y:276}]);
  assert.equal(r.drawAnnotation(pen).getAttribute('stroke-width'),'6');
  assert.equal(r.drawAnnotation(pen,true).getAttribute('stroke-width'),'3','live preview is already in document coordinates');
  const shape={...pen,type:'rect'};delete shape.penBasis;
  assert.deepEqual(r.absolutePoints(shape),[{x:120,y:108},{x:360,y:492}]);
  assert.equal(r.drawAnnotation(shape).getAttribute('stroke-width'),'3','other drawing tools retain their existing behavior');
  fontSize=9;height=60;
  assert.deepEqual(r.absolutePoints(pen),[{x:80,y:66},{x:200,y:114}]);
  assert.equal(r.drawAnnotation(pen).getAttribute('stroke-width'),'1.5');
  fontSize=18;height=120;
  assert.deepEqual(r.absolutePoints(pen),[{x:120,y:72},{x:360,y:168}],'no cumulative drift after enlargement and reduction');
  doc.querySelector('p').remove();assert.deepEqual(r.absolutePoints(pen),[]);
});
test('image pens retain pixel-relative positions when a scrollbar or font zoom changes image size',()=>{
  const doc=documentFor('<html><head></head><body><article data-librememo-image><img data-librememo-anchor="n0"></article></body></html>'),image=doc.querySelector('img'),r=Object.create(Reader.prototype);
  Object.assign(r,{doc,naturalWidth:1600,metadata:{annotations:[]}});let width=1600;
  image.getBoundingClientRect=()=>({left:0,top:0,width,height:width*1000/1600});
  const pen={id:'image-pen',type:'pen',anchor:'n0',penBasis:{width:1600,height:1000,fontSize:18},points:[{x:.15,y:.35},{x:.7,y:.35}],color:'#edcf67',width:3,opacity:1};
  for(width of [1600,1585,1760,800,1600]){const points=r.absolutePoints(pen);for(let i=0;i<2;i++){assert.equal(points[i].x/width,pen.points[i].x);assert.ok(Math.abs(points[i].y/(width*1000/1600)-pen.points[i].y)<1e-12);}}
  assert.equal(r.drawingFontSize(image),null);
});
test('legacy pens keep their first visible appearance and persist the baseline only after a font change',()=>{
  const doc=documentFor('<html><head></head><body><p data-librememo-anchor="n0">Legacy paragraph.</p></body></html>');
  const r=Object.create(Reader.prototype);r.doc=doc;r.naturalWidth=960;r.naturalHeight=800;
  let fontSize=18,height=120,changes=0;r.drawingFontSize=()=>fontSize;r.callbacks={onChange:()=>changes++};
  doc.querySelector('p').getBoundingClientRect=()=>({left:40,top:60,width:400,height});
  const pen={id:'legacy-pen',type:'pen',anchor:'n0',points:[{x:.2,y:.1},{x:.8,y:.9}],color:'#ef4444',width:3,opacity:1};
  r.metadata={version:1,annotations:[structuredClone(pen)]};r.renderDrawingLayer();
  assert.deepEqual(r.metadata.annotations,[pen]);assert.equal(changes,0);
  assert.equal(r.layer.firstElementChild.getAttribute('d'),'M120.00,72.00 L360.00,168.00');
  fontSize=36;height=480;r.renderDrawingLayer();
  assert.deepEqual(r.metadata.annotations[0].penBasis,{width:400,height:120,fontSize:18});assert.equal(changes,1);
  assert.equal(r.layer.firstElementChild.getAttribute('d'),'M200.00,84.00 L680.00,276.00');
  r.renderDrawingLayer();assert.equal(changes,1,'redrawing does not repeatedly autosave');
  const saved=parseHTML(serializeHTML(doc,r.metadata));
  assert.deepEqual(saved.metadata.annotations[0].points,pen.points);
  const reopened=Object.create(Reader.prototype);reopened.doc=doc;reopened.drawingFontSize=()=>fontSize;
  assert.deepEqual(reopened.absolutePoints(saved.metadata.annotations[0]),r.absolutePoints(r.metadata.annotations[0]));
  fontSize=18;height=120;r.renderDrawingLayer();
  assert.equal(r.layer.firstElementChild.getAttribute('d'),'M120.00,72.00 L360.00,168.00');
});
test('a newly drawn pen saves its drawing-time dimensions and font size',async()=>{
  const r=Object.create(Reader.prototype);r.width=3;r.color='#ef4444';r.opacity=1;r.penTTL=0;r.metadata={annotations:[]};
  r.gesture={pointerId:1,type:'pen',anchor:{key:'n0',x:40,y:60,width:400,height:120,fontSize:18,target:{tag:'p'}},points:[{x:120,y:72},{x:360,y:168}]};
  r.commit=annotations=>{r.metadata.annotations=annotations;};
  await r.pointerUp({pointerId:1,preventDefault(){}});
  assert.deepEqual(r.metadata.annotations[0].penBasis,{width:400,height:120,fontSize:18});
  assert.deepEqual(r.metadata.annotations[0].points,[{x:.2,y:.1},{x:.8,y:.9}]);
});
test('pen glyph pins follow padding, fixed line height, text wrapping and nested marks without distorting the stroke',async()=>{
  const doc=documentFor('<html><head></head><body><p data-librememo-anchor="n0">First <b>target phrase</b> end.</p></body></html>'),p=doc.querySelector('p');
  let fontSize=18,width=200;
  const r=Object.create(Reader.prototype);Object.assign(r,{doc,width:3,color:'#ef4444',opacity:1,penTTL:0,metadata:{annotations:[]}});
  r.drawingFontSize=()=>fontSize;r.layerOrigin=()=>({left:0,top:0});
  p.getBoundingClientRect=()=>({left:40,top:60,width,height:160});
  const glyph=at=>{
    const columns=Math.floor((width-34)/(fontSize/2)),line=Math.floor(at/columns),column=at%columns;
    return {left:57+column*fontSize/2,top:73+line*42,width:fontSize/2,height:fontSize,right:57+(column+1)*fontSize/2,bottom:73+line*42+fontSize};
  };
  const offset=(node,at)=>{const walker=doc.createTreeWalker(p,NodeFilter.SHOW_TEXT);let total=0;while(walker.nextNode()){if(walker.currentNode===node)return total+at;total+=walker.currentNode.textContent.length;}return total;};
  doc.createRange=()=>({setStart(node,at){this.start=offset(node,at);},setEnd(node,at){this.end=offset(node,at);},getClientRects(){return Array.from({length:this.end-this.start},(_,i)=>glyph(this.start+i));},getBoundingClientRect(){const rects=this.getClientRects(),left=Math.min(...rects.map(r=>r.left)),top=Math.min(...rects.map(r=>r.top)),right=Math.max(...rects.map(r=>r.right)),bottom=Math.max(...rects.map(r=>r.bottom));return {left,top,right,bottom,width:right-left,height:bottom-top};}});
  const center=()=>{const g=glyph(14);return {x:g.left+g.width/2,y:g.top+g.height/2};},first=center();
  const deltas=[{x:-7,y:-8},{x:8,y:-8},{x:8,y:8},{x:-7,y:8}],points=deltas.map(d=>({x:first.x+d.x,y:first.y+d.y}));
  r.gesture={pointerId:1,type:'pen',anchor:{key:'n0',x:40,y:60,width,height:160,fontSize:18},points};r.commit=annotations=>{r.metadata.annotations=annotations;};
  await r.pointerUp({pointerId:1,preventDefault(){}});
  const pen=r.metadata.annotations[0];assert.equal(pen.penBasis.textAnchor.start,14);
  const aligned=()=>{const c=center(),geometry=r.drawingGeometry(pen);for(let i=0;i<points.length;i++){assert.ok(Math.abs(geometry.points[i].x-c.x-deltas[i].x*fontSize/18)<1e-8);assert.ok(Math.abs(geometry.points[i].y-c.y-deltas[i].y*fontSize/18)<1e-8);}assert.equal(geometry.scale,fontSize/18);};
  aligned();for(const size of [36,27,18,36,18]){fontSize=size;aligned();}
  width=140;aligned();p.innerHTML='First <b><span data-librememo-mark>target</span> phrase</b> end.';aligned();
  const saved=parseHTML(serializeHTML(doc,{version:1,annotations:[pen]}));assert.deepEqual(saved.metadata.annotations[0].penBasis,pen.penBasis);
  r.metadata.annotations=saved.metadata.annotations;aligned();
  const index=r.penTextIndex(p),pin=pen.penBasis.textAnchor;
  assert.equal(r.resolvePenTextAnchor({...index,text:index.text.replace('First','Other')},pin),null,'an unrelated repeated character is not a valid pin');
});
test('old font-scaled pens acquire a glyph reference without a first-open jump or silent edit',()=>{
  const doc=documentFor('<html><body><p data-librememo-anchor="n0">Saved paragraph</p></body></html>'),p=doc.querySelector('p');
  const r=Object.create(Reader.prototype);r.doc=doc;r.naturalWidth=960;r.layerOrigin=()=>({left:0,top:0});
  let fontSize=36,glyph={x:170,y:130,fontSize:36},changes=0,captures=0;r.drawingFontSize=()=>fontSize;
  p.getBoundingClientRect=()=>({left:40,top:60,width:400,height:120});
  const pin={start:0,end:1,quote:'S',prefix:'',suffix:'aved paragraph',x:60,y:20,fontSize:18};
  r.penTextIndex=()=>({text:'Saved paragraph',nodes:[]});r.capturePenTextAnchor=()=>{captures++;return {...pin};};r.penTextRect=()=>glyph;
  const pen={id:'old-scaled',type:'pen',anchor:'n0',penBasis:{width:400,height:120,fontSize:18},points:[{x:.2,y:.1},{x:.8,y:.9}],color:'#ef4444',width:3,opacity:1};
  r.metadata={annotations:[structuredClone(pen)]};r.callbacks={onChange:()=>changes++};r.renderDrawingLayer();
  assert.equal(captures,0,'do not guess the original glyph from an already enlarged old stroke');
  assert.deepEqual(r.metadata.annotations,[pen]);assert.equal(changes,0);assert.deepEqual(r.absolutePoints(pen),[{x:200,y:84},{x:680,y:276}]);
  fontSize=18;glyph={x:100,y:80,fontSize:18};r.renderDrawingLayer();assert.equal(captures,1);
  assert.deepEqual(r.metadata.annotations,[pen]);assert.equal(changes,0);assert.deepEqual(r.absolutePoints(pen),[{x:120,y:72},{x:360,y:168}]);
  fontSize=36;glyph={x:170,y:130,fontSize:36};r.renderDrawingLayer();
  assert.equal(changes,1);assert.deepEqual(r.metadata.annotations[0].penBasis.textAnchor,pin);
  assert.deepEqual(r.absolutePoints(r.metadata.annotations[0]),[{x:210,y:114},{x:690,y:306}]);
  r.renderDrawingLayer();assert.equal(changes,1);
});
test('font style changes in fixed-size readers coalesce and ignore the annotation overlay',()=>{
  const r=Object.create(Reader.prototype),doc=documentFor('<html><body><p>Text</p><svg id="librememo-annotation-layer"><path/></svg></body></html>');
  let observe,callback,frame,renders=0,measures=0;
  r.doc={documentElement:doc.documentElement,defaultView:{MutationObserver:class{constructor(fn){callback=fn;}observe(...args){observe=args;}},requestAnimationFrame:fn=>{frame=fn;return 1;}}};
  r.metadata={annotations:[{type:'pen'}]};r.measure=()=>measures++;r.renderDrawingLayer=()=>renders++;
  r.startFontObserver();assert.deepEqual(observe[1],{subtree:true,attributes:true,attributeFilter:['style','class']});
  callback([{target:doc.querySelector('path')}]);assert.equal(frame,undefined);
  callback([{target:doc.documentElement}]);callback([{target:doc.body}]);
  assert.equal(r.fontFrame,1);frame();assert.equal(r.fontFrame,null);assert.equal(renders,1);assert.equal(measures,1);
  r.disposed=true;callback([{target:doc.documentElement}]);assert.equal(r.fontFrame,null);
});
test('JSON metadata cannot close its script element',()=>{
  const parsed=parseHTML('<html><head></head><body><p>body</p></body></html>');parsed.metadata.annotations=[{id:'n-1',type:'note',color:'#edcf67',width:3,opacity:1,points:[{x:1,y:1}],text:'</script><img src=x onerror=steal()>'}];const html=serializeHTML(documentFor(parsed.html),parsed.metadata);assert.ok(html.includes('\\u003c/script>'));const reopened=parseHTML(html);assert.equal(reopened.metadata.annotations[0].text,'</script><img src=x onerror=steal()>');assert.equal(documentFor(html).querySelectorAll('img').length,0);
});
test('damaged or newer annotations are rejected before opening or overwriting the file',()=>{
  for(const data of ['{bad','{"version":2,"annotations":[]}','{"version":1,"annotations":[{"type":"unknown"}]}'])assert.throws(()=>parseHTML(`<html><head><script id="librememo-data" type="application/json">${data}</script></head><body>original</body></html>`));
});
test('metadata from an imported file cannot introduce an executable source URL',()=>{
  const parsed=parseHTML('<html><head><script id="librememo-data" type="application/json">{"version":1,"annotations":[],"source":"javascript:alert(1)","bookmarks":{}}</script></head><body>text</body></html>');assert.equal(parsed.metadata.source,'');assert.deepEqual(parsed.metadata.bookmarks,[]);
});
test('text offsets remain stable across nested and overlapping highlights',()=>{
  const doc=documentFor('<html><head><style>ignored</style></head><body><p>Hello <b>world</b> again</p><svg><text>ignored</text></svg></body></html>');assert.equal(textIndex(doc).text,'Hello world again');wrapOffsets(doc,3,9,{'data-librememo-mark':'','data-librememo-id':'a'});wrapOffsets(doc,6,11,{'data-librememo-mark':'','data-librememo-id':'b'});assert.equal(textIndex(doc).text,'Hello world again');assert.equal(doc.querySelectorAll('[data-librememo-id="a"]').length,2);cleanAnnotations(doc);assert.equal(doc.querySelectorAll('[data-librememo-mark]').length,0);assert.equal(textIndex(doc).text,'Hello world again');
});
test('quote anchors recover shifted content and disambiguate repeated sentences',()=>{
  const index={text:'new prefix Hello world Hello elsewhere'};assert.deepEqual(resolveTextAnchor(index,{start:0,end:5,quote:'Hello',prefix:'prefix ',suffix:' world'}),{start:11,end:16});assert.equal(resolveTextAnchor(index,{start:0,end:7,quote:'missing'}),null);
});
test('SVG pen, shapes and notes remain visible in exported HTML without running JavaScript',()=>{
  const doc=documentFor('<html><head></head><body><p>Article</p></body></html>');const r=Object.create(Reader.prototype);r.doc=doc;r.naturalWidth=960;r.naturalHeight=800;r.metadata={annotations:[]};
  for(const type of ['pen','rect','ellipse','arrow','area','area-underline','note','text'])r.metadata.annotations.push({id:type,type,color:'#276254',width:3,opacity:1,points:[{x:20,y:30},{x:100,y:80}],text:'A note <script> does not run'});
  r.renderDrawingLayer();const html=serializeHTML(doc,{version:1,annotations:r.metadata.annotations});assert.match(html,/librememo-annotation-layer/);assert.equal(doc.querySelectorAll('[data-librememo-id]').length,8);assert.equal(doc.querySelector('g[data-librememo-id="note"] text').textContent,'A note <script> does not run');assert.match(html,/&lt;script&gt;/);const reopened=parseHTML(html);assert.equal(reopened.metadata.annotations.length,8);assert.equal(documentFor(reopened.html).querySelector('#librememo-annotation-layer'),null);
});
test('search and temporary ink are excluded from the standalone saved file',()=>{
  const doc=documentFor('<html><head><style id="librememo-editor-style">editor</style></head><body><p><span data-librememo-search>Article</span></p><svg id="librememo-annotation-layer"><path data-librememo-preview d="M0 0L1 1"/></svg></body></html>');const html=serializeHTML(doc,{version:1,annotations:[]});assert.ok(!html.includes('data-librememo-search'));assert.ok(!html.includes('data-librememo-preview'));assert.ok(!html.includes('librememo-editor-style'));assert.equal(documentFor(html).querySelector('p').textContent,'Article');
});
test('capture embeds nested styles, image URLs, canvas and input state into one HTML',async()=>{
  await import('../public/shared/capture.js');const html=await readFile(new URL('./fixtures/capture.html',import.meta.url),'utf8');const doc=documentFor(html);doc.querySelector('#text-input').value='edited value';doc.querySelector('textarea').value='edited text';let fetched=0;
  const snapshot=await LibreMemoCapture.captureDocument(doc,{fetchResource:async url=>{fetched++;const name=new URL(url).pathname.split('/').at(-1);const bytes=await readFile(new URL('./fixtures/'+name,import.meta.url));return {bytes,type:name.endsWith('.svg')?'image/svg+xml':'text/css'};}});
  const saved=documentFor(snapshot.html);assert.equal(saved.querySelectorAll('script,link[rel="stylesheet"]').length,0);assert.match(snapshot.html,/data:image\/svg\+xml;base64,/);assert.match(snapshot.html,/data:image\/png;base64,/);assert.equal(saved.querySelector('#text-input').getAttribute('value'),'edited value');assert.equal(saved.querySelector('textarea').textContent,'edited text');assert.equal(saved.querySelector('[type="password"]').getAttribute('value'),'');assert.equal(snapshot.warnings.length,0);assert.ok(fetched>=3);assert.ok(!snapshot.html.includes('@import'));
});
test('capture reports resource failures without silently keeping network dependencies',async()=>{
  await import('../public/shared/capture.js');const doc=documentFor('<html><head><title>Failure</title><style>p{background:url(missing.svg)}</style></head><body><img src="missing.svg"><p>original text</p></body></html>');const snapshot=await LibreMemoCapture.captureDocument(doc,{fetchResource:async()=>{throw new Error('blocked');}});assert.equal(snapshot.warnings.length,2);assert.equal(documentFor(snapshot.html).querySelector('img').hasAttribute('src'),false);assert.ok(!snapshot.html.includes('url(missing.svg)'));assert.ok(snapshot.html.includes('original text'));
});
test('fetched capture resolves assets and links against an explicit source base under a locked app base URI',async()=>{
  await import('../public/shared/capture.js');
  const doc=documentFor('<html><head><title>Remote capture</title><link rel="stylesheet" href="styles/main.css"><style>p{background:url(inline.svg)}</style></head><body><img src="picture.svg"><a href="chapter">Next</a></body></html>','https://app.invalid/LibreMemo/'),fetched=[];
  const snapshot=await LibreMemoCapture.captureDocument(doc,{url:'https://source.example/book/page',baseURL:'https://source.example/assets/',fetchResource:async url=>{fetched.push(url);return {bytes:new TextEncoder().encode(url.endsWith('.css')?'p{background:url(../nested.svg)}':'<svg/>'),type:url.endsWith('.css')?'text/css':'image/svg+xml'};}});
  assert.deepEqual(fetched.sort(),['inline.svg','nested.svg','picture.svg','styles/main.css'].map(path=>'https://source.example/assets/'+path).sort());assert.match(documentFor(snapshot.html).querySelector('img').getAttribute('src'),/^data:image\/svg\+xml;base64,/);assert.equal(documentFor(snapshot.html).querySelector('a').getAttribute('href'),'https://source.example/assets/chapter');assert.equal(snapshot.warnings.length,0);
});

test('local JavaScript mode preserves scripts, handlers and executable links through annotation export and reopen',()=>{
  const source='<html><head><title>Script book</title></head><body><div id="book">불러오는 중…</div><button onclick="renderBook()">Open</button><a href="javascript:renderBook()">Read</a><script>function renderBook(){document.getElementById("book").textContent="Ready";}renderBook();</script></body></html>';
  const parsed=parseHTML(source,{}, {allowScripts:true,includeMetadata:true});const doc=documentFor(parsed.html);
  assert.equal(parsed.metadata.execution.allowScripts,true);assert.equal(parsed.nativeScroll,true);assert.ok(doc.querySelector('script:not(#librememo-data)'));assert.equal(doc.querySelector('button').getAttribute('onclick'),'renderBook()');assert.equal(doc.querySelector('a').getAttribute('href'),'javascript:renderBook()');assert.match(parsed.html,/script-src 'unsafe-inline' 'unsafe-eval'/);assert.match(parsed.html,/worker-src data: blob:/);
  parsed.metadata.annotations=[annotation];const saved=serializeHTML(doc,parsed.metadata);const reopened=parseHTML(saved);
  assert.equal(reopened.metadata.execution.allowScripts,true);assert.deepEqual(reopened.metadata.annotations,[annotation]);assert.ok(reopened.html.includes('function renderBook()'));
});
test('opening a local document preserves its own TOC sidebar and removes older reader TOC artifacts',async()=>{
  const source='<html><head><style id="librememo-toc-toggle-style">[data-librememo-toc-collapsed]>:not([data-librememo-ui]){display:none!important}</style><style>.reader-toc{position:sticky;top:0;height:100vh;width:18rem}.page{min-height:100dvh}</style></head><body><aside class="reader-toc" data-librememo-toc-collapsed><button data-librememo-toc-toggle>‹</button><h2>목차</h2><a href="#chapter">첫 장</a></aside><main class="page"><h1 id="chapter">본문</h1></main></body></html>';
  const parsed=await prepareLoadedHTML(documentFor(source));
  const opened=documentFor(parsed.html);
  assert.equal(parsed.nativeScroll,true);
  assert.match(parsed.html,/height:100vh/);
  assert.match(parsed.html,/min-height:100dvh/);
  assert.ok(opened.querySelector('.reader-toc'));
  assert.equal(opened.querySelector('.reader-toc').hasAttribute('data-librememo-toc-collapsed'),false);
  assert.equal(opened.querySelector('[data-librememo-toc-toggle]'),null);
  assert.equal(opened.querySelector('#librememo-toc-toggle-style'),null);
  opened.querySelector('.reader-toc').setAttribute('data-librememo-toc-collapsed','');
  const oldStyle=opened.createElement('style');oldStyle.id='librememo-toc-toggle-style';opened.head.append(oldStyle);
  const saved=serializeHTML(opened,parsed.metadata);
  assert.ok(!saved.includes('librememo-toc-toggle-style'));
  assert.ok(!saved.includes('data-librememo-toc-collapsed'));
});
test('opening and saving remove every former reader sidebar layout artifact',async()=>{
  const source='<html><head><style id="librememo-toc-toggle-style">old toc control</style><style id="librememo-sidebar-style">old sidebar layout</style><style>.reader-toc{position:sticky;top:0;width:18rem}.page-grid{display:grid;grid-template-columns:18rem minmax(0,1fr)}</style></head><body><div class="page-grid" data-librememo-sidebar-grid style="color:purple;--librememo-toc-grid-columns:18px minmax(0,1fr)"><aside class="reader-toc" data-librememo-toc-collapsed data-librememo-sidebar-folded data-librememo-sidebar-grid-item data-librememo-sidebar-flex><button data-librememo-toc-toggle>‹</button><h2>목차</h2></aside><main><h1>본문</h1></main></div></body></html>';
  const parsed=await prepareLoadedHTML(documentFor(source));
  const opened=documentFor(parsed.html),layout=opened.querySelector('.page-grid'),toc=opened.querySelector('.reader-toc');
  assert.equal(opened.querySelector('#librememo-toc-toggle-style'),null);
  assert.equal(opened.querySelector('#librememo-sidebar-style'),null);
  assert.equal(opened.querySelector('[data-librememo-toc-toggle]'),null);
  for(const attribute of ['data-librememo-toc-collapsed','data-librememo-sidebar-folded','data-librememo-sidebar-grid','data-librememo-sidebar-grid-item','data-librememo-sidebar-flex']) assert.equal(opened.querySelector('['+attribute+']'),null);
  assert.equal((layout.getAttribute('style')||'').includes('--librememo-toc-grid-columns'),false);
  assert.match(layout.getAttribute('style')||'',/color\s*:\s*purple/);
  assert.ok(toc);
  const saved=serializeHTML(opened,parsed.metadata);
  assert.doesNotMatch(saved,/librememo-(toc-toggle-style|sidebar-style|toc-grid-columns)|data-librememo-(toc-toggle|toc-collapsed|sidebar-folded|sidebar-grid)/);
});
test('legacy saved zoom remains manual while documents without a saved zoom use automatic fit',()=>{
  const source=view=>`<html><head><script id="librememo-data" type="application/json">${JSON.stringify({version:1,annotations:[],view})}</script></head><body>본문</body></html>`;
  const legacy=parseHTML(source({scrollTop:12,scrollLeft:4,zoom:.75}));
  assert.equal(legacy.metadata.view.zoom,.75);
  assert.equal(legacy.metadata.view.autoFit,false);
  const manual=parseHTML(source({scrollTop:12,scrollLeft:4,zoom:.75,autoFit:false}));
  assert.equal(manual.metadata.view.autoFit,false);
});
test('document TOC sidebar right separator resizes with mouse down to 8px, remembers last widths, and saves cleanly',()=>{
  const map=new Map();
  const store={getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>map.set(k,String(v)),clear:()=>map.clear()};
  const doc=documentFor('<html><head></head><body><div class="layout" style="display:grid;grid-template-columns:280px 6px minmax(0,1fr)"><aside class="toc" style="width:280px"><h2>목차</h2><a href="#s1">1장</a></aside><div role="separator" title="목차 폭 조절 (끌기 또는 ←/→, 두 번 클릭하면 초기화)"></div><main><h1 id="s1">본문</h1></main></div></body></html>');
  const layout=doc.querySelector('.layout'),toc=doc.querySelector('.toc'),sep=doc.querySelector('[role="separator"]');
  let currentWidth=280;
  toc.getBoundingClientRect=()=>({left:0,top:0,right:currentWidth,bottom:600,width:currentWidth,height:600});
  sep.getBoundingClientRect=()=>({left:currentWidth,top:0,right:currentWidth+6,bottom:600,width:6,height:600});
  const r=Object.create(Reader.prototype);
  r.doc=doc;r.win=doc.defaultView;r.storage=()=>store;r.metadata={version:1,annotations:[],view:{scrollTop:0,scrollLeft:0,zoom:1,autoFit:true}};
  r.frame={getBoundingClientRect:()=>({left:0,top:0,right:1200,bottom:800,width:1200,height:800})};
  r.viewport={scrollTop:0,scrollLeft:0,clientWidth:1200};r.zoom=1;r.autoFit=true;r.nativeScroll=true;r.callbacks={};
  r.measure=()=>{};r.renderDrawingLayer=()=>{};
  r.setupDocumentTocResize();
  assert.ok(r.tocResize);
  assert.equal(sep.getAttribute('data-librememo-toc-resizer-bound'),'');
  r.startTocResize({button:0,clientX:280,clientY:120,target:sep,view:r.win,preventDefault(){},stopPropagation(){}});
  assert.ok(r.tocDrag);
  const moveEvt=new r.win.Event('mousemove',{bubbles:true,cancelable:true});
  Object.defineProperty(moveEvt,'clientX',{value:210});
  r.win.dispatchEvent(moveEvt);
  const up210=new r.win.Event('mouseup',{bubbles:true,cancelable:true});
  Object.defineProperty(up210,'clientX',{value:210});
  r.win.dispatchEvent(up210);
  currentWidth=r.tocWidth;
  assert.equal(r.tocWidth,210);
  assert.equal(store.getItem('librememo-doc-toc-width-v1'),'210');
  assert.equal(store.getItem('librememo-doc-toc-expanded-width-v1'),'210');
  assert.equal(toc.getAttribute('data-librememo-toc-sidebar'),'');
  r.startTocResize({button:0,clientX:210,clientY:120,target:sep,view:r.win,preventDefault(){},stopPropagation(){}});
  const collapseMove=new r.win.Event('mousemove',{bubbles:true,cancelable:true});
  Object.defineProperty(collapseMove,'clientX',{value:12});
  r.win.dispatchEvent(collapseMove);
  const upEvt=new r.win.Event('mouseup',{bubbles:true,cancelable:true});
  Object.defineProperty(upEvt,'clientX',{value:12});
  r.win.dispatchEvent(upEvt);
  currentWidth=r.tocWidth;
  assert.equal(r.tocWidth,8);
  assert.equal(toc.hasAttribute('data-librememo-toc-collapsed'),true);
  assert.equal(store.getItem('librememo-doc-toc-width-v1'),'8');
  assert.equal(store.getItem('librememo-doc-toc-expanded-width-v1'),'210');
  assert.equal(r.metadata.view.tocWidth,8);
  r.startTocResize({button:0,clientX:4,clientY:120,target:toc,view:r.win,preventDefault(){},stopPropagation(){}});
  const clickUp=new r.win.Event('mouseup',{bubbles:true,cancelable:true});
  Object.defineProperty(clickUp,'clientX',{value:4});
  r.win.dispatchEvent(clickUp);
  assert.equal(r.tocWidth,210);
  assert.equal(toc.hasAttribute('data-librememo-toc-collapsed'),false);
  assert.equal(store.getItem('librememo-doc-toc-width-v1'),'210');
  const saved=serializeHTML(doc,r.metadata);
  assert.doesNotMatch(saved,/data-librememo-toc-|--librememo-toc-/);
});
test('document TOC separator stays aligned with TOC right edge for both CSS variable and fixed-left separators',()=>{
  const doc=documentFor('<html><head><style>:root{--toc-width:220px}.toc{width:var(--toc-width)}.sep{position:fixed;left:var(--toc-width);width:6px}</style></head><body><div class="layout" style="display:grid;grid-template-columns:220px minmax(0,1fr)"><aside class="toc"><h2>목차</h2><nav><a href="#s1">1장</a></nav><div class="sep" role="separator" title="목차 폭 조절"></div></aside><main><section><h1 id="s1">본문</h1></section></main></div></body></html>');
  const style=doc.createElement('style');style.id='librememo-editor-style';doc.head.append(style);
  const toc=doc.querySelector('.toc'),sep=doc.querySelector('[role="separator"]'),main=doc.querySelector('main');
  let tocW=220,sepLeft=220;
  toc.getBoundingClientRect=()=>({left:0,top:0,right:tocW,bottom:600,width:tocW,height:600});
  sep.getBoundingClientRect=()=>({left:sepLeft,top:0,right:sepLeft+6,bottom:600,width:6,height:600});
  const r=Object.create(Reader.prototype);
  r.doc=doc;r.win=doc.defaultView;r.storage=()=>null;r.metadata={version:1,annotations:[],view:{scrollTop:0,scrollLeft:0,zoom:1,autoFit:true}};
  r.frame={getBoundingClientRect:()=>({left:0,top:0,right:1200,bottom:800,width:1200,height:800})};
  r.viewport={scrollTop:0,scrollLeft:0,clientWidth:1200};r.zoom=1;r.autoFit=true;r.nativeScroll=true;r.callbacks={};
  r.measure=()=>{};r.renderDrawingLayer=()=>{};
  style.textContent=r.baseEditorStyle();
  r.setupDocumentTocResize();
  assert.equal(r.tocResize.sidebar,toc);
  assert.match(style.textContent,/--toc-width:var\(--librememo-toc-width\)!important/);
  tocW=360;
  r.applyTocWidth(360,{persist:true,snapStrip:true});
  assert.equal(main.hasAttribute('data-librememo-toc-main'),true);
  assert.equal(sep.style.getPropertyValue('left'),'360px');
  const saved=serializeHTML(doc,r.metadata);
  assert.doesNotMatch(saved,/data-librememo-toc-|--librememo-toc-|style="left:\s*360px/);
});
test('document top header bar is compacted to 24px without vertical padding and stripped on save',()=>{
  const doc=documentFor('<html><head><style>:root{--book-header-height:52px}.topbar{height:var(--book-header-height);padding:10px 16px}.layout{height:calc(100vh - var(--book-header-height));display:grid;grid-template-columns:240px 1fr}</style></head><body><header class="topbar"><strong>바이브 코딩 입문 + 실전 + 개발 용어</strong><div class="controls"><button type="button">↰</button><button type="button">‹</button><span>1 / 7108</span><button type="button">›</button><button type="button">A−</button><button type="button">A+</button><select><option>시스템</option></select></div></header><div class="layout"><aside class="toc"><h2>목차</h2><a href="#s1">1장</a></aside><main><h1 id="s1">본문</h1></main></div></body></html>');
  const style=doc.createElement('style');style.id='librememo-editor-style';doc.head.append(style);
  const topbar=doc.querySelector('.topbar');
  topbar.getBoundingClientRect=()=>({left:0,top:0,right:1200,bottom:52,width:1200,height:52});
  const r=Object.create(Reader.prototype);
  r.doc=doc;r.win=doc.defaultView;r.storage=()=>null;r.metadata={version:1,annotations:[],view:{scrollTop:0,scrollLeft:0,zoom:1,autoFit:true}};
  r.frame={getBoundingClientRect:()=>({left:0,top:0,right:1200,bottom:800,width:1200,height:800})};
  r.viewport={scrollTop:0,scrollLeft:0,clientWidth:1200};r.zoom=1;r.autoFit=true;r.nativeScroll=true;r.callbacks={};
  r.measure=()=>{};r.renderDrawingLayer=()=>{};
  style.textContent=r.baseEditorStyle();
  r.setupDocumentTocResize();
  assert.equal(topbar.getAttribute('data-librememo-doc-topbar'),'');
  assert.equal(doc.documentElement.getAttribute('data-librememo-topbar-active'),'');
  assert.match(style.textContent,/\[data-librememo-doc-topbar\],\[data-librememo-doc-topbar-item\]\{height:var\(--lm-reader-row,24px\)!important;min-height:var\(--lm-reader-row,24px\)!important;max-height:var\(--lm-reader-row,24px\)!important;padding-top:0!important;padding-bottom:0!important/);
  assert.match(style.textContent,/--book-header-height:var\(--lm-reader-row,24px\)!important/);
  const saved=serializeHTML(doc,r.metadata);
  assert.doesNotMatch(saved,/data-librememo-topbar-|data-librememo-doc-topbar|--librememo-topbar-/);
});
test('inner scrollable reading pane hosts the annotation layer and keeps drawings locked to content on scroll',()=>{
  const doc=documentFor('<html><head><style>html,body{height:100vh;overflow:hidden;margin:0}main{overflow-y:auto;height:calc(100vh - 24px)}</style></head><body data-librememo-anchor="body"><header class="topbar" data-librememo-anchor="n0"><button type="button">‹</button></header><div class="layout" data-librememo-anchor="n1" style="display:grid;grid-template-columns:240px 1fr"><aside class="toc" data-librememo-anchor="n2"><h2>목차</h2><a href="#s1">1장</a></aside><main data-librememo-anchor="n3" style="overflow-y:auto"><p id="para" data-librememo-anchor="n4">스크롤 본문 단락</p></main></div></body></html>');
  const style=doc.createElement('style');style.id='librememo-editor-style';doc.head.append(style);
  const main=doc.querySelector('main'),para=doc.querySelector('#para');
  let mainScrollTop=0;
  Object.defineProperty(main,'scrollTop',{get:()=>mainScrollTop,set:v=>{mainScrollTop=v;},configurable:true});
  Object.defineProperty(main,'scrollLeft',{value:0,writable:true,configurable:true});
  Object.defineProperty(main,'clientWidth',{value:960,configurable:true});
  Object.defineProperty(main,'clientHeight',{value:776,configurable:true});
  Object.defineProperty(main,'scrollWidth',{value:960,configurable:true});
  Object.defineProperty(main,'scrollHeight',{value:5000,configurable:true});
  main.getBoundingClientRect=()=>({left:240,top:24,right:1200,bottom:800,width:960,height:776});
  para.getBoundingClientRect=()=>({left:280,top:24+300-mainScrollTop,right:880,bottom:24+380-mainScrollTop,width:600,height:80});
  const r=Object.create(Reader.prototype);
  r.doc=doc;r.win=doc.defaultView;r.storage=()=>null;r.metadata={version:1,annotations:[],view:{scrollTop:0,scrollLeft:0,zoom:1,autoFit:true}};
  r.frame={getBoundingClientRect:()=>({left:0,top:0,right:1200,bottom:800,width:1200,height:800}),style:{}};
  r.viewport={scrollTop:0,scrollLeft:0,clientWidth:1200,clientHeight:800};r.sizer={style:{}};
  r.zoom=1;r.autoFit=true;r.nativeScroll=true;r.callbacks={};
  style.textContent=r.baseEditorStyle();
  r.setupDocumentTocResize();
  r.renderDrawingLayer();
  assert.equal(r.findAnnotationScrollHost(),main);
  assert.equal(main.hasAttribute('data-librememo-scroll-host'),true);
  assert.equal(r.layer.parentElement,main);
  assert.equal(r.layer.style.top,'0px');
  assert.equal(r.layer.style.left,'0px');
  mainScrollTop=500;
  assert.equal(r.scrollTop,500);
  const anchorAt500=r.elementAnchor(para);
  assert.deepEqual(anchorAt500,{key:'n4',x:40,y:300,width:600,height:80});
  const ptAt500=r.point({clientX:580,clientY:24+340-500});
  assert.deepEqual(ptAt500,{x:340,y:340});
  const stroke={id:'s1',type:'pen',anchor:'n4',points:[{x:(ptAt500.x-anchorAt500.x)/anchorAt500.width,y:(ptAt500.y-anchorAt500.y)/anchorAt500.height},{x:.75,y:.75}],color:'#ef4444',width:3,opacity:1};
  r.metadata.annotations=[stroke];
  r.renderDrawingLayer();
  const abs500=r.absolutePoints(stroke);
  mainScrollTop=0;
  assert.deepEqual(r.absolutePoints(stroke),abs500);
  mainScrollTop=1400;
  assert.deepEqual(r.absolutePoints(stroke),abs500);
  const bgAnchor=r.elementAnchor(main);
  assert.deepEqual(bgAnchor,{key:'n3',x:0,y:0,width:960,height:5000});
  const saved=serializeHTML(doc,r.metadata);
  assert.doesNotMatch(saved,/data-librememo-scroll-host/);
});
test('TOC sections expand on click even when pen tool is active and collapsed 8px TOC strip expands despite pointer jitter',()=>{
  const map=new Map();
  const store={getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>map.set(k,String(v)),clear:()=>map.clear()};
  const doc=documentFor('<html><head><style>html,body{height:100vh;overflow:hidden;margin:0}main{overflow-y:auto;height:calc(100vh - 24px)}</style></head><body data-librememo-anchor="body"><header class="topbar"><button id="toc-btn" type="button" title="목차 토글">목차</button></header><div class="layout" style="display:grid;grid-template-columns:260px 6px minmax(0,1fr)"><aside class="toc" style="width:260px"><h2>목차</h2><details id="part1"><summary><a href="#s1">바이브 코딩 입문 <span>16</span></a></summary><ul><li><a id="ch1" href="#s1">1장</a></li></ul></details><a id="js-toggle" href="#">바이브 코딩 실전 2302</a></aside><div role="separator" title="목차 폭 조절"></div><main data-librememo-anchor="n1" style="overflow-y:auto"><h1 id="s1" data-librememo-anchor="n2">본문 1장</h1></main></div></body></html>');
  const toc=doc.querySelector('.toc'),sep=doc.querySelector('[role="separator"]'),main=doc.querySelector('main'),part1=doc.querySelector('#part1'),summaryLink=part1.querySelector('summary a'),jsToggle=doc.querySelector('#js-toggle');
  let currentWidth=260;
  toc.getBoundingClientRect=()=>({left:0,top:24,right:currentWidth,bottom:800,width:currentWidth,height:776});
  sep.getBoundingClientRect=()=>({left:currentWidth,top:24,right:currentWidth+6,bottom:800,width:6,height:776});
  main.getBoundingClientRect=()=>({left:currentWidth+6,top:24,right:1200,bottom:800,width:1200-currentWidth-6,height:776});
  Object.defineProperty(main,'clientWidth',{value:934,configurable:true});
  Object.defineProperty(main,'clientHeight',{value:776,configurable:true});
  Object.defineProperty(main,'scrollHeight',{value:4000,configurable:true});
  const r=Object.create(Reader.prototype);
  r.doc=doc;r.win=doc.defaultView;r.storage=()=>store;r.metadata={version:1,execution:{allowScripts:true},annotations:[],view:{scrollTop:0,scrollLeft:0,zoom:1,autoFit:true}};
  r.frame={getBoundingClientRect:()=>({left:0,top:0,right:1200,bottom:800,width:1200,height:800}),style:{}};
  r.viewport={scrollTop:0,scrollLeft:0,clientWidth:1200,clientHeight:800,addEventListener(){}};r.sizer={style:{}};
  r.zoom=1;r.autoFit=true;r.nativeScroll=true;r.callbacks={};r.linkHistory=[];
  r.bind();
  r.setTool('pen');
  let jsToggled=false,seenDefaultPrevented=null;
  jsToggle.addEventListener('click',e=>{seenDefaultPrevented=e.defaultPrevented;jsToggled=true;});
  r.pointerDown({button:0,pointerId:1,clientX:80,clientY:120,target:summaryLink,preventDefault(){throw new Error('must not preventDefault on TOC pointerdown');},stopPropagation(){throw new Error('must not stopPropagation on TOC pointerdown');}});
  assert.equal(r.gesture,undefined);
  const clickSummary=new r.win.Event('click',{bubbles:true,cancelable:true});
  summaryLink.dispatchEvent(clickSummary);
  assert.equal(part1.open,true);
  const clickJs=new r.win.Event('click',{bubbles:true,cancelable:true});
  jsToggle.dispatchEvent(clickJs);
  assert.equal(jsToggled,true);
  assert.equal(seenDefaultPrevented,false);
  r.applyTocWidth(8,{persist:true,snapStrip:true});
  currentWidth=8;
  assert.equal(r.tocWidth,8);
  assert.equal(toc.hasAttribute('data-librememo-toc-strip'),true);
  r.startTocResize({button:0,clientX:4,clientY:140,target:toc,view:r.win,preventDefault(){},stopPropagation(){}});
  const jitterMove=new r.win.Event('mousemove',{bubbles:true,cancelable:true});
  Object.defineProperty(jitterMove,'clientX',{value:14});
  r.win.dispatchEvent(jitterMove);
  const jitterUp=new r.win.Event('mouseup',{bubbles:true,cancelable:true});
  Object.defineProperty(jitterUp,'clientX',{value:14});
  r.win.dispatchEvent(jitterUp);
  assert.equal(r.tocWidth,260);
  assert.equal(toc.hasAttribute('data-librememo-toc-strip'),false);
});
test('clicking TOC items reliably expands and collapses sub-items across details/summary, sibling sub-lists, and nested TOC groups without double-toggling',()=>{
  const doc=documentFor('<html><head><style>.toc-sub{display:none}.toc-sub.open{display:block}</style></head><body data-librememo-anchor="body"><div class="layout" style="display:grid;grid-template-columns:260px 6px minmax(0,1fr)"><aside class="toc" style="width:260px"><h2>목차</h2><details id="d-hash"><summary><a id="sum-hash" href="#">바이브 코딩 입문 <span>16</span></a></summary><ul id="d-hash-list" style="display:none"><li><a href="#s1">1-1장</a></li></ul></details><details id="d-script"><summary id="sum-script"><a id="sum-script-link" href="#s1">스크립트 제어 목차</a></summary><ul><li><a href="#s1">1-2장</a></li></ul></details><div class="toc-group" id="grp1"><div class="toc-header" id="hdr1"><span>▶ 바이브 코딩 실전</span> <span>2302</span></div><div class="toc-sub" id="sub1"><a id="leaf1" href="#s2">2-1장 실전 프로젝트</a></div></div><ul><li class="toc-item" id="li-group"><button id="btn-group" type="button" aria-expanded="false">▶ 개발 용어 4790</button><ul id="sub2" hidden><li><a id="leaf2" href="#s3">3-1장 용어 정리</a></li></ul></li></ul></aside><div role="separator" title="목차 폭 조절"></div><main data-librememo-anchor="n1" style="overflow-y:auto"><h1 id="s1" data-librememo-anchor="n2">1장</h1><h1 id="s2" data-librememo-anchor="n3">2장</h1><h1 id="s3" data-librememo-anchor="n4">3장</h1></main></div></body></html>');
  const toc=doc.querySelector('.toc'),sep=doc.querySelector('[role="separator"]'),main=doc.querySelector('main');
  toc.getBoundingClientRect=()=>({left:0,top:0,right:260,bottom:800,width:260,height:800});
  sep.getBoundingClientRect=()=>({left:260,top:0,right:266,bottom:800,width:6,height:800});
  main.getBoundingClientRect=()=>({left:266,top:0,right:1200,bottom:800,width:934,height:800});
  const dScript=doc.querySelector('#d-script'),sumScriptLink=doc.querySelector('#sum-script-link');
  sumScriptLink.addEventListener('click',e=>{e.preventDefault();dScript.open=!dScript.open;});
  const r=Object.create(Reader.prototype);
  r.doc=doc;r.win=doc.defaultView;r.storage=()=>null;r.metadata={version:1,execution:{allowScripts:true},annotations:[],view:{scrollTop:0,scrollLeft:0,zoom:1,autoFit:true}};
  r.frame={getBoundingClientRect:()=>({left:0,top:0,right:1200,bottom:800,width:1200,height:800}),style:{}};
  r.viewport={scrollTop:0,scrollLeft:0,clientWidth:1200,clientHeight:800,addEventListener(){}};r.sizer={style:{}};
  r.zoom=1;r.autoFit=true;r.nativeScroll=true;r.callbacks={};r.linkHistory=[];
  r.bind();
  // 1) <details><summary><a href="#"> toggles open and reveals hidden child ul
  const dHash=doc.querySelector('#d-hash'),sumHash=doc.querySelector('#sum-hash'),dHashList=doc.querySelector('#d-hash-list');
  sumHash.dispatchEvent(new r.win.Event('click',{bubbles:true,cancelable:true}));
  assert.equal(dHash.open,true);
  assert.equal(dHashList.style.getPropertyValue('display'),'block');
  sumHash.dispatchEvent(new r.win.Event('click',{bubbles:true,cancelable:true}));
  assert.equal(dHash.open,false);
  // 2) <details> where page script already toggles details.open is NOT double-toggled back to false
  sumScriptLink.dispatchEvent(new r.win.Event('click',{bubbles:true,cancelable:true}));
  assert.equal(dScript.open,true);
  // 3) Custom sibling/group TOC item (▶ 바이브 코딩 실전 2302) expands sub-items and flips arrow ▶ -> ▼
  const hdr1=doc.querySelector('#hdr1'),sub1=doc.querySelector('#sub1'),leaf1=doc.querySelector('#leaf1');
  assert.equal(r.startTocResize({button:0,clientX:255,clientY:120,target:hdr1,view:r.win}),false);
  hdr1.dispatchEvent(new r.win.Event('click',{bubbles:true,cancelable:true}));
  assert.equal(sub1.classList.contains('open'),true);
  assert.equal(sub1.style.getPropertyValue('display'),'block');
  assert.match(hdr1.textContent,/▼ 바이브 코딩 실전/);
  // Clicking a leaf item inside the expanded sub-list navigates without collapsing the parent sub-list
  leaf1.dispatchEvent(new r.win.Event('click',{bubbles:true,cancelable:true}));
  assert.equal(sub1.classList.contains('open'),true);
  assert.equal(sub1.style.getPropertyValue('display'),'block');
  // Clicking the header again collapses the sub-list and restores ▶
  hdr1.dispatchEvent(new r.win.Event('click',{bubbles:true,cancelable:true}));
  assert.equal(sub1.classList.contains('collapsed'),true);
  assert.equal(sub1.style.getPropertyValue('display'),'none');
  assert.match(hdr1.textContent,/▶ 바이브 코딩 실전/);
  // 4) Nested <li><button aria-expanded="false">▶ 개발 용어 4790</button><ul hidden> expands on click
  const btnGroup=doc.querySelector('#btn-group'),sub2=doc.querySelector('#sub2');
  btnGroup.dispatchEvent(new r.win.Event('click',{bubbles:true,cancelable:true}));
  assert.equal(sub2.hidden,false);
  assert.equal(btnGroup.getAttribute('aria-expanded'),'true');
  assert.match(btnGroup.textContent,/▼ 개발 용어 4790/);
});
test('annotations stay strictly inside document/slide/page bounds and scale in place with PPTX slides and other formats on zoom/font scale',async()=>{
  const doc=documentFor('<html><head></head><body data-librememo-anchor="body"><main data-librememo-anchor="n0"><article data-office-slides data-librememo-anchor="n1"><section class="office-slide" id="office-slide-1" data-librememo-anchor="n2" style="width:60em"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" data-librememo-anchor="n3"><rect id="slide-bg" width="960" height="540" fill="#fff" data-librememo-anchor="n4"/><foreignObject x="100" y="60" width="400" height="50" data-librememo-anchor="n5"><span xmlns="http://www.w3.org/1999/xhtml" id="slide-text" data-office-text data-librememo-anchor="n6" style="font-size:28px">Slide Heading</span></foreignObject></svg></section></article></main></body></html>');
  const main=doc.querySelector('main'),slide=doc.querySelector('.office-slide'),svgEl=doc.querySelector('svg'),bg=doc.getElementById('slide-bg'),span=doc.getElementById('slide-text');
  let slideLeft=120,slideTop=24,slideW=960,slideH=540;
  main.getBoundingClientRect=()=>({left:0,top:0,right:1200,bottom:800,width:1200,height:800});
  slide.getBoundingClientRect=()=>({left:slideLeft,top:slideTop,right:slideLeft+slideW,bottom:slideTop+slideH,width:slideW,height:slideH});
  svgEl.getBoundingClientRect=slide.getBoundingClientRect;
  bg.getBoundingClientRect=slide.getBoundingClientRect;
  for(const el of [main,slide,svgEl,bg,span])el.getClientRects=()=>[el.getBoundingClientRect()];
  const r=Object.create(Reader.prototype);
  Object.assign(r,{doc,win:doc.defaultView,width:4,color:'#ef4444',opacity:1,penTTL:0,tool:'pen',zoom:1,naturalWidth:1200,naturalHeight:800,metadata:{version:1,annotations:[],view:{}},callbacks:{},findAnnotationScrollHost:()=>main});
  r.commit=annotations=>{r.metadata.annotations=annotations;r.renderDrawingLayer();};
  r.renderDrawingLayer();
  // 1) Clicking in the outer margin (main/body outside .office-slide) is ignored
  r.pointerDown({button:0,pointerId:1,clientX:40,clientY:200,target:main,preventDefault(){},stopPropagation(){}});
  assert.equal(r.gesture,undefined);
  // 2) Clicking inside .office-slide (on SVG rect or foreignObject text) anchors to .office-slide with fontSize: null and clamps points to slide bounds
  r.pointerDown({button:0,pointerId:1,clientX:150,clientY:100,target:bg,preventDefault(){},stopPropagation(){}});
  assert.ok(r.gesture);
  assert.equal(r.gesture.anchor.key,'n2');
  assert.equal(r.gesture.anchor.fontSize,null);
  assert.equal(r.drawingFontSize(span),null);
  // Dragging outside the left/right/top/bottom edges of the slide clamps to [slideLeft+pad .. slideLeft+slideW-pad]
  r.pointerMove({pointerId:1,clientX:10,clientY:5,preventDefault(){}});
  r.pointerMove({pointerId:1,clientX:1180,clientY:700,preventDefault(){}});
  await r.pointerUp({pointerId:1,preventDefault(){}});
  assert.equal(r.metadata.annotations.length,1);
  const stroke=r.metadata.annotations[0];
  assert.equal(stroke.anchor,'n2');
  assert.equal(stroke.penBasis,undefined);
  const ptsAt100=r.absolutePoints(stroke);
  for(const p of ptsAt100){
    assert.ok(p.x>=slideLeft+2&&p.x<=slideLeft+slideW-2,`point x=${p.x} stays within slide [${slideLeft+2}, ${slideLeft+slideW-2}]`);
    assert.ok(p.y>=slideTop+2&&p.y<=slideTop+slideH-2,`point y=${p.y} stays within slide [${slideTop+2}, ${slideTop+slideH-2}]`);
  }
  const relX=ptsAt100.map(p=>(p.x-slideLeft)/slideW),relY=ptsAt100.map(p=>(p.y-slideTop)/slideH);
  // 3) Zooming / scaling the slide (e.g. A- shrinks slide and centers it at left=240, or A+ enlarges it) keeps exact relative positions
  for(const [left,top,w,h] of [[240,24,720,405],[40,24,1120,630],[120,24,960,540]]){
    slideLeft=left;slideTop=top;slideW=w;slideH=h;
    const pts=r.absolutePoints(stroke);
    pts.forEach((p,i)=>{
      assert.ok(Math.abs((p.x-slideLeft)/slideW-relX[i])<1e-9);
      assert.ok(Math.abs((p.y-slideTop)/slideH-relY[i])<1e-9);
    });
  }
  // 4) Legacy PPTX annotations saved on main/body also stay locked and clamped inside the slide across zoom/scale
  const legacy={id:'legacy-slide-pen',type:'pen',anchor:'n0',penBasis:{width:1200,height:800,fontSize:16},points:[{x:100/1200,y:100/800},{x:600/1200,y:300/800}],color:'#ef4444',width:4,opacity:1};
  slideLeft=120;slideTop=24;slideW=960;slideH=540;
  const legacyPts100=r.absolutePoints(legacy);
  assert.equal(legacyPts100[0].x,122,'out-of-bounds left point is clamped inside the slide');
  assert.ok(Math.abs(legacyPts100[1].x-600)<1e-6,'in-bounds point stays at its drawn slide position');
  slideLeft=240;slideTop=24;slideW=720;slideH=405;
  const legacyPts75=r.absolutePoints(legacy);
  assert.ok(Math.abs((legacyPts75[1].x-240)/720-(600-120)/960)<1e-6,'legacy slide pen scales and shifts with the slide');
});
test('EPUB and reflowable format pen annotations keep horizontal position without jumping left/right when text wraps on font enlargement or reduction',async()=>{
  const doc=documentFor('<html><head></head><body data-librememo-anchor="body"><main data-tts-root data-librememo-anchor="n0"><article data-ebook data-ebook-layout="reflow" data-librememo-anchor="n1"><section class="ebook-section" id="ebook-section-0" data-librememo-anchor="n2"><p id="p1" data-librememo-anchor="n3">첫번째 문단입니다.</p><p id="p2" data-librememo-anchor="n4">전자책 본문에서 펜으로 밑줄이나 표시를 그렸을 때 글자 크기를 확대하거나 축소해도 좌우로 엉뚱한 위치로 이동하지 않아야 합니다.</p></section></article></main></body></html>');
  const main=doc.querySelector('main'),sec=doc.getElementById('ebook-section-0'),p1=doc.getElementById('p1'),p2=doc.getElementById('p2');
  let fontSize=16,p2Top=200,p2Height=120,glyphX=480,glyphY=240;
  main.getBoundingClientRect=()=>({left:0,top:0,right:1100,bottom:900,width:1100,height:900});
  sec.getBoundingClientRect=()=>({left:70,top:24,right:1030,bottom:24+p2Top+p2Height,width:960,height:p2Top+p2Height});
  p1.getBoundingClientRect=()=>({left:70,top:24,right:1030,bottom:160,width:960,height:136});
  p2.getBoundingClientRect=()=>({left:70,top:p2Top,right:1030,bottom:p2Top+p2Height,width:960,height:p2Height});
  for(const el of [main,sec,p1,p2])el.getClientRects=()=>[el.getBoundingClientRect()];
  const r=Object.create(Reader.prototype);
  Object.assign(r,{doc,win:doc.defaultView,width:4,color:'#ef4444',opacity:1,penTTL:0,tool:'pen',zoom:1,naturalWidth:1100,naturalHeight:900,metadata:{version:1,annotations:[],view:{}},callbacks:{},findAnnotationScrollHost:()=>null,drawingFontSize:()=>fontSize});
  r.penTextIndex=()=>({text:p2.textContent,nodes:[{node:p2.firstChild,start:0,end:p2.textContent.length}]});
  r.capturePenTextAnchor=()=>({start:10,end:11,quote:p2.textContent.slice(10,11),prefix:p2.textContent.slice(0,10),suffix:p2.textContent.slice(11,30),x:glyphX-70,y:glyphY-p2Top,fontSize:16});
  r.penTextRect=()=>({x:glyphX,y:glyphY,fontSize});
  r.commit=annotations=>{r.metadata.annotations=annotations;r.renderDrawingLayer();};
  r.renderDrawingLayer();
  // Start pen stroke even slightly in the vertical margin above p2 (on .ebook-section): resolves to p2
  r.pointerDown({button:0,pointerId:1,clientX:310,clientY:p2Top-6,target:sec,preventDefault(){},stopPropagation(){}});
  assert.equal(r.gesture.anchor.key,'n4','margin click near p2 anchors to paragraph p2 rather than the whole chapter section');
  r.pointerMove({pointerId:1,clientX:650,clientY:p2Top+40,preventDefault(){}});
  await r.pointerUp({pointerId:1,preventDefault(){}});
  const stroke=r.metadata.annotations[0];
  const initialPts=r.absolutePoints(stroke);
  assert.deepEqual(initialPts.map(p=>Math.round(p.x)),[310,650]);
  // Enlarge font size (A+): pinned character wraps to the far right edge of the line (glyphX=1010) and moves down vertically (glyphY=360)
  fontSize=24;p2Top=280;p2Height=240;glyphX=1010;glyphY=360;
  const enlargedPts=r.absolutePoints(stroke);
  assert.deepEqual(enlargedPts.map(p=>Math.round(p.x)),[310,650],'horizontal X coordinates stay locked in place despite glyph wrapping to x=1010');
  assert.ok(enlargedPts[0].y>initialPts[0].y,'vertical Y coordinate follows reflowed line downward');
  // Reduce font size (A-): pinned character wraps to the far left edge of the line (glyphX=80) and moves up vertically (glyphY=150)
  fontSize=12;p2Top=120;p2Height=80;glyphX=80;glyphY=150;
  const reducedPts=r.absolutePoints(stroke);
  assert.deepEqual(reducedPts.map(p=>Math.round(p.x)),[310,650],'horizontal X coordinates stay locked in place despite glyph wrapping to x=80');
  assert.ok(reducedPts[0].y<initialPts[0].y,'vertical Y coordinate follows reflowed line upward');
});
test('setReadingFontScale preserves the current reading position across EPUB, DOCX, PPTX and HTML formats',()=>{
  const doc=documentFor('<html><head></head><body data-librememo-anchor="body"><main data-tts-root><article data-ebook data-ebook-layout="reflow"><section class="ebook-section" id="ch1"><p id="p0">첫 문단</p><p id="p1">지금 읽고 있는 문단입니다.</p><p id="p2">다음 문단</p></section></article></main></body></html>');
  const sec=doc.getElementById('ch1'),p0=doc.getElementById('p0'),p1=doc.getElementById('p1'),p2=doc.getElementById('p2');
  let scale=1,scrollY=1000;
  const view={get scrollY(){return scrollY;},scrollX:0,scrollTo(x,y){this.scrollX=x;scrollY=y;},getComputedStyle:()=>({fontSize:'16px'})};
  Object.defineProperty(doc,'defaultView',{value:view,configurable:true});
  // At scale=1, p1 is at document top=980..1180 (straddling viewport top=1000 + focalOffset=36 -> focalY=1036, 28% into p1)
  const docRect=(baseTop,baseH)=>({left:70,top:baseTop*scale-scrollY,bottom:(baseTop+baseH)*scale-scrollY,right:1030,width:960,height:baseH*scale});
  sec.getBoundingClientRect=()=>docRect(0,3000);
  p0.getBoundingClientRect=()=>docRect(0,980);
  p1.getBoundingClientRect=()=>docRect(980,200);
  p2.getBoundingClientRect=()=>docRect(1180,1820);
  const r=Object.create(Reader.prototype);
  Object.assign(r,{
    doc,nativeScroll:true,zoom:1,naturalWidth:1100,naturalHeight:3000,
    viewport:{clientHeight:800,clientWidth:1100,scrollTop:0,scrollLeft:0},
    frame:{style:{}},sizer:{style:{}},
    metadata:{version:1,annotations:[],bookmarks:[],view:{}},
    callbacks:{},
    cancelAnnotationDrag(){},renderDrawingLayer(){},updateReadingControls(){},
    findAnnotationScrollHost:()=>null,penTextIndex:()=>null,
  });
  const origApply=r.applyReadingFont.bind(r);
  r.applyReadingFont=()=>{scale=r.readingFontScale()*r.readingFontScale();origApply();};
  r.measure=()=>{r.naturalHeight=3000*scale;};
  // Enlarge font size (A+ to 1.5 -> document height scales by 2.25x): reading position stays at 32% of p1
  assert.equal(r.setReadingFontScale(1.5),true);
  const p1RectAfterPlus=p1.getBoundingClientRect();
  const focalOffset=Math.min(44,Math.max(24,800*.12));
  const focalInP1AfterPlus=(focalOffset-p1RectAfterPlus.top)/p1RectAfterPlus.height;
  assert.ok(Math.abs(focalInP1AfterPlus-0.32)<0.001,`expected focal point to stay at 32% of p1 after A+, got ${focalInP1AfterPlus}`);
  // Reduce font size (A- to 0.8): reading position still stays at 32% of p1
  assert.equal(r.setReadingFontScale(0.8),true);
  const p1RectAfterMinus=p1.getBoundingClientRect();
  const focalInP1AfterMinus=(focalOffset-p1RectAfterMinus.top)/p1RectAfterMinus.height;
  assert.ok(Math.abs(focalInP1AfterMinus-0.32)<0.001,`expected focal point to stay at 32% of p1 after A-, got ${focalInP1AfterMinus}`);
});
