import test from 'node:test';
import assert from 'node:assert/strict';
import {Reader} from '../public/src/reader.js';
import {History} from '../public/src/model.js';
import {parseHTML,serializeHTML} from '../public/src/document.js';
import {documentFor,installDOM} from './dom.mjs';
installDOM();

// A page of text with a box in it that scrolls by itself. Its lines are 40 high: the page has them from 100 on, the box, 200 high,
// from 300 on. Everything is laid out by hand because LinkeDOM does not.
function fixture({annotations=[],position='static',moves=true,styles={}}={}){
  const lines=(id,n)=>Array.from({length:n},(_,i)=>`<p id="${id}${i}">Line ${id}${i}</p>`).join('');
  const doc=documentFor('<html><head></head><body>'+lines('a',5)+'<div id="box">'+lines('b',30)+'</div>'+lines('c',60)+'</body></html>'),state={page:0,box:0};
  const box=doc.getElementById('box'),rect=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
  let count=0;for(const node of [doc.body,box,...doc.querySelectorAll('p')])node.setAttribute('data-librememo-anchor',node===doc.body?'body':'n'+ ++count);
  const own=(node,values)=>{for(const [name,get] of Object.entries(values))Object.defineProperty(node,name,{get,set:value=>{if(name==='scrollTop')state[node===box?'box':'page']=value;},configurable:true});};
  own(doc.documentElement,{clientWidth:()=>1000,clientHeight:()=>800,scrollHeight:()=>moves?3200:800,scrollTop:()=>state.page});
  own(doc.body,{clientWidth:()=>1000,clientHeight:()=>3200,scrollHeight:()=>3200,scrollTop:()=>0});
  own(box,{clientWidth:()=>880,clientHeight:()=>200,scrollHeight:()=>1200,scrollWidth:()=>880,scrollTop:()=>state.box,scrollLeft:()=>0});
  doc.body.getBoundingClientRect=()=>rect(0,-state.page,1000,3200);box.getBoundingClientRect=()=>rect(60,300-state.page,880,200);
  for(const p of doc.querySelectorAll('p')){const n=Number(p.id.slice(1)),top={a:()=>100+n*40-state.page,b:()=>300+n*40-state.page-state.box,c:()=>500+n*40-state.page}[p.id[0]];p.getBoundingClientRect=()=>rect(60,top(),880,40);}
  for(const node of [doc.body,box,...doc.querySelectorAll('p')])node.getClientRects=()=>[node.getBoundingClientRect()];
  let hit=null,captured=false;
  Object.defineProperty(doc,'defaultView',{value:{innerWidth:1000,innerHeight:800,get scrollY(){return state.page;},scrollX:0,scrollTo(x,y){state.page=y;},getComputedStyle:node=>({fontSize:'20px',display:'block',visibility:'visible',overflowY:node===box?'auto':'visible',overflowX:node===box?'auto':'visible',position:node===box?position:'static',...styles[node.id||node.localName]})},configurable:true});
  doc.documentElement.setPointerCapture=()=>{captured=true;};doc.documentElement.hasPointerCapture=()=>captured;doc.documentElement.releasePointerCapture=()=>{captured=false;};
  doc.elementFromPoint=()=>hit;doc.elementsFromPoint=()=>[hit,doc.body];doc.caretPositionFromPoint=()=>null;doc.getSelection=()=>({rangeCount:0,isCollapsed:true,removeAllRanges(){}});
  doc.createRange=()=>({setStart(){},setEnd(){},getClientRects:()=>[],getBoundingClientRect:()=>rect(0,0,0,0)});
  const r=Object.create(Reader.prototype);
  Object.assign(r,{doc,win:doc.defaultView,nativeScroll:true,metadata:{version:1,annotations,view:{},bookmarks:[]},history:new History(annotations),tool:'select',zoom:1,width:3,color:'#334155',opacity:1,penTTL:0,naturalWidth:1000,naturalHeight:800,viewport:{scrollTop:0,scrollLeft:0,clientWidth:1000,clientHeight:800},updateReadingControls(){},callbacks:{}});
  r.render();
  const at=(id,x,y,more={})=>{const top=doc.getElementById(id).getBoundingClientRect().top;hit=doc.getElementById(id);return {button:0,buttons:1,pointerId:1,pointerType:'mouse',isPrimary:true,clientX:60+x,clientY:top+y,target:hit,preventDefault(){},stopPropagation(){},...more};};
  const draw=async(id,x=20,y=20)=>{r.setTool('pen');r.pointerDown(at(id,x,y));r.pointerMove(at(id,x+40,y));await r.pointerUp(at(id,x+80,y,{buttons:0}));r.setTool('select');return r.metadata.annotations.at(-1);};
  // The layer of a stroke, and the line on which it is seen now.
  const seen=note=>{
    const node=doc.querySelector(`path[data-librememo-id="${note.id}"]`);if(!node)return null;
    const layer=node.closest('svg'),host=layer.parentElement,y=Number(/^M[-\d.]+,([-\d.]+)/.exec(node.getAttribute('d'))[1])+(host===box?300-state.page-state.box:-state.page);
    return host.localName+' '+([...doc.querySelectorAll('p')].filter(p=>(p.closest('#box')===box)===(host===box)).find(p=>{const q=p.getBoundingClientRect();return y>=q.top&&y<q.bottom;})?.id||'nowhere');
  };
  return {r,doc,box,state,at,draw,seen};
}
test('a stroke on the page and one in a box that scrolls lie in layers of their own, and each stays on its line',async()=>{
  const {r,doc,box,state,draw,seen}=fixture();
  const out=await draw('a2'),inside=await draw('b3');
  assert.deepEqual([seen(out),seen(inside)],['body a2','div b3']);
  assert.equal(doc.querySelectorAll('[data-librememo-box-layer]').length,1);
  state.box=80;r.renderDrawingLayer();assert.deepEqual([seen(out),seen(inside)],['body a2','div b3'],'after the box has moved');
  const later=await draw('b6');assert.equal(seen(later),'div b6','a stroke drawn in the moved box');
  state.box=0;state.page=300;r.renderDrawingLayer();assert.deepEqual([seen(out),seen(inside),seen(later)],['body a2','div b3','div b6'],'after the page has moved');
  assert.ok(r.findAnnotationScrollHost()===null,'the page stays the place for reading');assert.equal(box.hasAttribute('data-librememo-scroll-host'),true);
});
test('in a page that does not scroll, a small box is where the document is read, and strokes beside it are still seen',async()=>{
  const {r,box,state,draw,seen}=fixture({moves:false});assert.ok(r.findAnnotationScrollHost()===box);
  const out=await draw('a2'),inside=await draw('b3');assert.deepEqual([seen(out),seen(inside)],['body a2','div b3']);
  state.box=80;r.renderDrawingLayer();assert.deepEqual([seen(out),seen(inside)],['body a2','div b3']);
});
test('the layer of a box goes when nothing is drawn in it any more',async()=>{
  const {r,doc,box,draw}=fixture(),note=await draw('b3');
  assert.ok(box.querySelector('[data-librememo-box-layer] [data-librememo-id]'));
  r.metadata.annotations=r.metadata.annotations.filter(a=>a!==note);r.renderDrawingLayer();
  assert.ok(!doc.querySelector('[data-librememo-box-layer]'));assert.equal(box.hasAttribute('data-librememo-scroll-host'),false);
  // A press that draws nothing leaves nothing behind either.
  r.setTool('pen');r.pointerDown({button:0,buttons:1,pointerId:1,pointerType:'mouse',isPrimary:true,clientX:90,clientY:330,target:doc.getElementById('b0'),preventDefault(){},stopPropagation(){}});
  assert.ok(doc.querySelector('[data-librememo-box-layer]'));r.cancelDrawingGesture();r.renderDrawingLayer();assert.ok(!doc.querySelector('[data-librememo-box-layer]'));
});
test('a copy keeps the layer of a box in its place, and opens again without a trace of it in the text',async()=>{
  for(const position of ['static','relative']){
    const {r,doc,box,draw}=fixture({position}),text=box.textContent;await draw('a2');await draw('b3');
    assert.equal(box.hasAttribute('data-librememo-scroll-host'),position==='static','only a box without a position of its own needs one');
    const copy=serializeHTML(doc,r.metadata),saved=documentFor(copy),kept=saved.getElementById('box');
    assert.equal(kept.querySelectorAll('[data-librememo-box-layer] path').length>0,true);assert.equal(kept.hasAttribute('data-librememo-layer-box'),position==='static');
    assert.doesNotMatch(copy,/data-librememo-scroll-host|--librememo-hit-padding/);assert.match(copy,/\[data-librememo-layer-box\]\{position:relative\}/);
    const opened=parseHTML(copy);assert.deepEqual(opened.metadata.annotations,r.metadata.annotations);
    const again=documentFor(opened.html);assert.ok(!again.querySelector('[data-librememo-box-layer],[data-librememo-layer-box]'));assert.equal(again.getElementById('box').textContent.trim(),text.trim());
  }
});

test('a copy made while a table is moved sideways has the strokes where they are when it is opened, at the beginning of the table',async()=>{
  const {r,doc,draw}=fixture(),line=doc.getElementById('a2');let left=0;
  Object.defineProperty(line,'scrollLeft',{get:()=>left,set:value=>{left=value;},configurable:true});
  const rect=line.getBoundingClientRect;line.getBoundingClientRect=()=>{const q=rect();return {...q,left:q.left-left,right:q.right-left};};
  const note=await draw('a2'),at=html=>Number(/^M([-\d.]+),/.exec(documentFor(html).querySelector(`path[data-librememo-id="${note.id}"]`).getAttribute('d'))[1]);
  assert.equal(at(r.html()),80);left=50;r.renderDrawingLayer();assert.equal(at(doc.documentElement.outerHTML),30);
  assert.equal(at(r.html()),80);assert.equal(left,50);assert.equal(at(doc.documentElement.outerHTML),30,'the open document stays as it was');
});
test('a copy has strokes and memos as they fit the letters of the document itself, however large it is read, and making it changes nothing',async()=>{
  // The style with the larger letters makes every line of the page twice as high.
  let style=null;const larger=()=>style?.isConnected&&!style.disabled?2:1,memo={id:'memo',type:'note',text:'Memo',anchor:'n1',points:[{x:.5,y:.5}],color:'#334155'};
  const {r,doc,draw}=fixture({annotations:[memo],styles:{get a2(){return {fontSize:20*larger()+'px'};}}});
  for(const p of doc.querySelectorAll('body > p')){const rect=p.getBoundingClientRect;p.getBoundingClientRect=()=>{const q=rect(),k=larger();return {...q,top:q.top*k,bottom:q.bottom*k,height:q.height*k};};}
  style=doc.createElement('style');style.id='librememo-reading-font-style';doc.head.append(style);r.metadata.view.fontScale=2;
  const note=await draw('a2'),seen=html=>{const d=documentFor(html);return [Number(/^M[-\d.]+,([-\d.]+)/.exec(d.querySelector(`path[data-librememo-id="${note.id}"]`).getAttribute('d'))[1]),Number(d.querySelector('g[data-librememo-id=memo] text').getAttribute('font-size'))];};
  let changes=0;r.callbacks.onChange=()=>changes++;const size=seen(r.html())[1];
  // Old files do not say how large the letters were when a stroke was drawn, or on which word it lies.
  for(const basis of [note.penBasis,undefined,{width:880,height:40,fontSize:20}]){
    if(basis)note.penBasis=basis;else delete note.penBasis;
    note.points=note.points.map(point=>({...point}));
    if(basis?.fontSize===20)Object.assign(r,{penTextIndex:()=>({}),capturePenTextAnchor:()=>({x:0,y:0,fontSize:20}),resolvePenTextAnchor:()=>({start:0,end:1}),penTextRect:()=>({x:60,y:doc.getElementById('a2').getBoundingClientRect().top,fontSize:20*larger()})});
    r.renderDrawingLayer();const before=doc.documentElement.outerHTML,copy=r.html();assert.deepEqual([seen(before),seen(copy)],[[380,2*size],[190,size]]);assert.ok(!documentFor(copy).getElementById(style.id));
    assert.equal(doc.documentElement.outerHTML,before,'the open document stays as it was');assert.equal(style.disabled,false);assert.equal(changes,0);assert.deepEqual(note.penBasis,basis);
  }
});
test('a link stops where the document wants its target to stop, in the page and in a box, and the way back leads to both places',()=>{
  const styles={c21:{scrollMarginTop:'150px'},b20:{scrollMarginTop:'30px'}},{r,doc,box,state}=fixture({styles}),top=id=>doc.getElementById(id).getBoundingClientRect().top;
  const jump=id=>{r.keepPlace();r.jump(doc.getElementById(id),{align:'start'});};
  jump('c20');assert.equal(top('c20'),12);jump('c21');assert.equal(top('c21'),150);
  styles.html={scrollPaddingTop:'20%'};jump('c21');assert.equal(top('c21'),310);jump('c20');assert.equal(top('c20'),160,'a fifth of the 800 of the window');delete styles.html;
  state.page=200;state.box=0;jump('b19');assert.equal(top('b19')-box.getBoundingClientRect().top,12);jump('b20');assert.equal(top('b20')-box.getBoundingClientRect().top,30);
});
test('a link to something that keeps its place in the window leaves the page where it is',()=>{
  const {r,doc,state}=fixture({styles:{a1:{position:'fixed'}}}),text=doc.getElementById('a1').firstChild;state.page=700;
  r.jump(doc.getElementById('a1'),{align:'start'});assert.equal(state.page,700);r.showTarget({startContainer:text,getBoundingClientRect:()=>doc.getElementById('a1').getBoundingClientRect()});assert.equal(state.page,700);
  r.jump(doc.getElementById('a2'),{align:'start'});assert.equal(state.page,168);
});
test('where a box fills the window and the page moves a little too, a link moves the page only as far as it must',async()=>{
  const {r,doc,box,state}=fixture();Object.defineProperty(doc.documentElement,'scrollHeight',{value:1100,configurable:true});Object.defineProperty(box,'clientHeight',{value:700,configurable:true});Object.defineProperty(box,'scrollHeight',{value:5000,configurable:true});
  box.getBoundingClientRect=()=>({left:60,top:300-state.page,width:880,height:700,right:940,bottom:1000-state.page});
  assert.ok(r.findAnnotationScrollHost()===box);const top=id=>doc.getElementById(id).getBoundingClientRect().top;
  state.page=40;state.box=500;r.keepPlace();r.jump(doc.getElementById('b5'),{align:'start'});assert.deepEqual(state,{page:40,box:188},'the line is in the window');
  r.keepPlace();r.jump(doc.getElementById('a0'),{align:'start'});assert.deepEqual(state,{page:40,box:188},'so is the text above the box');
  state.page=250;r.keepPlace();r.jump(doc.getElementById('a0'),{align:'start'});assert.equal(top('a0'),12,'now it was not');assert.equal(state.box,188);
  await r.back();assert.equal(state.page,250);await r.back();await r.back();assert.deepEqual(state,{page:40,box:500});
});
