import test from 'node:test';
import assert from 'node:assert/strict';
import {documentFor,installDOM} from './dom.mjs';
import {hideHints,muteHints,unmuteHints,showSource,quietLink,quietNested,NO_LOOKUPS} from '../public/src/connection-hints.js';
import {parseHTML} from '../public/src/document.js';
installDOM();
const blobOf=text=>new Blob([text],{type:'text/html;charset=utf-8'});
const both=async(text,expected,message)=>{assert.equal(hideHints(text),expected,message);assert.equal(await (await hideHints(blobOf(text))).text(),expected,message+' (file)');};
const page=(head,body='')=>'<!doctype html><html><head>'+head+'</head><body>'+body+'</body></html>';
const frame=html=>'<iframe srcdoc="'+html.replaceAll('&','&amp;').replaceAll('"','&quot;')+'"></iframe>';

test('links that contact another server and nested documents are hidden before the page is parsed, in place',async()=>{
  for(const [source,expected] of [
    ['<link rel="preconnect" href="https://a.invalid">','<link xel="preconnect" href="https://a.invalid">'],
    ['<LINK\tHREF=x REL=DNS-PREFETCH>','<LINK\tHREF=x XEL=DNS-PREFETCH>'],
    ["<link/rel='prerender'/href=x>","<link/xel='prerender'/href=x>"],
    ['<link\nrel = "stylesheet  prefetch" href=x>','<link\nxel = "stylesheet  prefetch" href=x>'],
    // The parser decodes entities; what they spell is not worth guessing.
    ['<link rel="pre&#99;onnect" href=x>','<link xel="pre&#99;onnect" href=x>'],
    // A word this app does not know may be a hint in a newer browser.
    ['<link rel="compression-dictionary" href=x>','<link xel="compression-dictionary" href=x>'],
    ['<link data-a=">" rel=prefetch href=x>','<link data-a=">" xel=prefetch href=x>'],
    ['<iframe srcdoc="<p>nested</p>"></iframe>','<iframe xrcdoc="<p>nested</p>"></iframe>'],
    ['<svg><link rel=preconnect href=x></svg>','<svg><link xel=preconnect href=x></svg>'],
  ])await both(source,expected,source);
  for(const same of ['<link rel="stylesheet" href="a.css">','<link rel="Alternate Stylesheet" href=a>','<link rel="icon" href=a><link rel="schema.DC" href=b>','<a rel="prefetch" href=x>','<linked rel=prefetch>','<p>Plain 한국어 text</p>','<iframe src="a.html" data-srcdoc="x"></iframe>'])await both(same,same,same);
  const untouched=blobOf('<link rel=stylesheet href=a>');assert.strictEqual(await hideHints(untouched),untouched,'a file without hints is not copied');
  const changed=await hideHints(blobOf('<link rel=preconnect>'));assert.equal(changed.type,'text/html;charset=utf-8');
});
test('a tag is found wherever the parts of a large file end, also when it is larger than a part',async()=>{
  const part=4*1024*1024,tag='<link data-note="한글" rel="preconnect" href="https://a.invalid/">',length=new TextEncoder().encode(tag).length;
  for(const before of [0,1,2,5,6,7,20,length-1,length]){
    const lead=part-before,file=new Blob(['가'.repeat(100),new Uint8Array(lead-300).fill(97),tag,'<p>끝</p>'],{type:'text/html'}),covered=await hideHints(file);
    assert.equal(covered.size,file.size);const text=await covered.slice(lead).text();assert.equal(text,tag.replace('rel=','xel=')+'<p>끝</p>','starts '+before+' bytes before the end of a part');
  }
  const large='<iframe title="'+'x'.repeat(part+100)+'" srcdoc="<p>a</p>"></iframe><link rel=prefetch href=b>',covered=await (await hideHints(blobOf(large))).text();
  assert.equal(covered,large.replace(' srcdoc=',' xrcdoc=').replace(' rel=',' xel='));
});
test('hostile text costs time in proportion to its length',()=>{
  const started=performance.now();
  for(const text of ['<link '.repeat(200000),'<link a="'.repeat(150000),'<iframe\n'.repeat(150000)+'">','<link rel=prefetch '.repeat(80000)])hideHints(text);
  assert.ok(performance.now()-started<5000,'took '+Math.round(performance.now()-started)+' ms');
});
test('source that runs its own scripts loses the hints and nothing else',async()=>{
  const script='<script>const a=\'<link rel="preconnect" href="x">\';document.querySelector("link[rel=preconnect]");window.rel="prefetch"</script>';
  const source='<link rel="preconnect" href=a><link rel="stylesheet prefetch" href=b><LINK REL=PRERENDER href=c><link rel="dns-prefetch  icon" href=d><link rel="prefetching" href=e><iframe srcdoc="<p>x</p>"></iframe>'+script;
  assert.equal(await (await muteHints(blobOf(source))).text(),
    '<link rel="xreconnect" href=a><link rel="stylesheet xrefetch" href=b><LINK REL=XRERENDER href=c><link rel="xns-prefetch  icon" href=d><link rel="prefetching" href=e><iframe srcdoc="<p>x</p>"></iframe>'+script.replace('rel="preconnect" href="x"','rel="xreconnect" href="x"'));
  assert.equal(unmuteHints(await (await muteHints(blobOf(source))).text()),source,'what the page shows reads as in the file');
  assert.equal(unmuteHints('xrefetched xreconnecting 0xrerender maxreconnect'),'xrefetched xreconnecting 0xrerender maxreconnect');
});
test('after loading, the page has its own names and text again and only the hints are gone',()=>{
  const sample='<link rel="preconnect" href="https://a.invalid"><iframe srcdoc="x"></iframe>';
  const source=page('<link rel="preconnect stylesheet" href="a.css"><link rel="dns-prefetch" href="//a.invalid"><script type="text/template">'+sample+'</script><!-- '+sample+' -->',
    '<p title=\'<link rel=prefetch>\'>Text</p><textarea>'+sample+'</textarea>'+frame(page('<link rel=prerender href=c>','<p>Nested</p>')));
  const covered=hideHints(source);assert.doesNotMatch(covered,/<link[^>]* rel="(?:preconnect|dns)/);
  const doc=documentFor(covered.replace('<head>','<head>'+NO_LOOKUPS)),count=doc.querySelectorAll('*').length;showSource(doc,true);
  assert.equal(doc.querySelectorAll('*').length,count-1,'only the first element of the app itself is taken out');assert.equal(doc.querySelector('[http-equiv]'),null);
  const [style,lookup]=doc.querySelectorAll('head>link');assert.equal(style.getAttribute('rel'),'stylesheet');assert.equal(lookup.hasAttribute('rel'),false);assert.equal(lookup.getAttribute('href'),'//a.invalid','the element stays: saved positions count elements');
  assert.equal(doc.querySelector('script').textContent,sample);assert.equal(doc.querySelector('p').getAttribute('title'),'<link rel=prefetch>');
  assert.ok([...doc.head.childNodes].some(node=>node.nodeType===8&&node.data===' '+sample+' '),'a comment reads as in the file');
  assert.match(doc.querySelector('iframe[srcdoc]').getAttribute('srcdoc'),/<p>Nested<\/p>/);assert.doesNotMatch(doc.querySelector('iframe[srcdoc]').getAttribute('srcdoc'),/prerender/);
  assert.doesNotMatch(doc.documentElement.outerHTML,/xel=|xrcdoc=/);
});
test('nested documents are cleaned at every depth, and deeper ones than the app shows are left out',()=>{
  const nest=(html,times)=>times?nest(page('',frame(html)),times-1):html;
  const hint=page('<link rel="preconnect" href="https://a.invalid">','<p>Text</p>');
  for(const times of [0,1,2]){const clean=quietNested(nest(hint,times));assert.doesNotMatch(clean,/preconnect/);assert.match(clean,/Text/);assert.equal(quietNested(clean),clean,'a clean document stays as it is');}
  assert.doesNotMatch(quietNested(nest(hint,3)),/preconnect|Text/);assert.equal(quietNested(''),'');
  assert.equal(quietNested(page('','<p>Plain</p>')),page('','<p>Plain</p>'));
});
test('opened and pasted pages keep no hint at any level, whatever the way in',()=>{
  const parsed=parseHTML(page('<link rel="preconnect" href="https://a.invalid"><link rel="stylesheet preload" href="data:text/css,p{}"><meta http-equiv="x-dns-prefetch-control" content="on">','<p>Text</p>'+frame(page('<link rel=prefetch href=x>','<p>Nested</p>')))),doc=documentFor(parsed.html);
  assert.equal(doc.querySelectorAll('link').length,2);assert.equal(doc.querySelector('link').hasAttribute('rel'),false);assert.equal(doc.querySelectorAll('link')[1].getAttribute('rel'),'stylesheet preload');
  assert.doesNotMatch(parsed.html,/preconnect|prefetch/);assert.match(parsed.html,/Nested/);
  const link=documentFor(page('<link rel="PREFETCH  icon">')).querySelector('link');assert.equal(quietLink(link),true);assert.equal(link.getAttribute('rel'),'icon');assert.equal(quietLink(link),false);
});
