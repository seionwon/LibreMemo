import test from 'node:test';
import assert from 'node:assert/strict';
import {Reader} from '../public/src/reader.js';
import {documentFor} from './dom.mjs';

test('text and annotation navigation reveals a nested scrolling table without changing text or scrolling a visible hit again',()=>{
  const doc=documentFor('<html><head></head><body><main><div><p>표의 먼 열에 있는 검색어</p></div></main></body></html>'),container=doc.querySelector('div'),p=doc.querySelector('p'),text=p.textContent;
  for(const [key,value]of Object.entries({clientWidth:200,scrollWidth:1600,clientHeight:100,scrollHeight:1000}))Object.defineProperty(container,key,{value});
  container.scrollLeft=0;container.scrollTop=0;container.getBoundingClientRect=()=>({left:20,right:220,top:10,bottom:110});
  const rect=()=>({left:1300-container.scrollLeft,right:1340-container.scrollLeft,width:40,top:300-container.scrollTop,bottom:320-container.scrollTop,height:20});p.getBoundingClientRect=rect;
  Object.defineProperty(doc,'defaultView',{value:{getComputedStyle:node=>({overflowX:node===container?'auto':'visible',overflowY:node===container?'auto':'visible'})}});
  const r=Object.create(Reader.prototype);Object.assign(r,{doc,scrollHostEl:container,nativeScroll:false});
  const range={startContainer:p.firstChild,getBoundingClientRect:rect};r.revealNestedScroll(range);
  assert.equal(container.scrollLeft,1200);assert.equal(container.scrollTop,250);
  r.revealNestedScroll(range);assert.equal(container.scrollLeft,1200);assert.equal(container.scrollTop,250);assert.equal(p.textContent,text);
  container.scrollLeft=0;r.revealNestedScroll(p);assert.equal(container.scrollLeft,1200);assert.equal(p.textContent,text);
});

// Something that can be scrolled. It stays where it is and notes how far each step was to take it.
const box=(more={})=>({scrollTop:0,scrollLeft:0,moves:[],scrollTo({left,top,behavior}){this.moves.push([{left:left-this.scrollLeft,top:top-this.scrollTop,behavior}]);},...more});
function scrollingReader(nativeScroll=false) {
  const frames=[];let frameId=0;
  const window={requestAnimationFrame(callback){frames.push({id:++frameId,callback});return frameId;},cancelAnimationFrame(id){const i=frames.findIndex(frame=>frame.id===id);if(i>=0)frames.splice(i,1);},getComputedStyle:()=>({overflowY:'visible',overflowX:'visible'})};
  const viewport=box({clientHeight:600});
  const reader=Object.create(Reader.prototype);
  const root=box({nodeType:1,scrollHeight:2400,clientHeight:600,scrollWidth:900,clientWidth:900});
  const body={nodeType:1,parentElement:root,scrollHeight:600,clientHeight:600,scrollWidth:900,clientWidth:900};
  Object.assign(reader,{nativeScroll,zoom:1,doc:{body,documentElement:root,scrollingElement:root,defaultView:window},viewport,middleScroll:null,disposed:false});
  return {reader,window,viewport,root,frame(){const next=frames.shift();assert.ok(next,'animation frame was scheduled');next.callback();}};
}

test('wheel over an iframe directly scrolls its actual root in either reader mode',()=>{
  const {reader,viewport,root}=scrollingReader();let prevented=0;
  const event={deltaX:0,deltaY:3,deltaMode:1,target:reader.doc.body,preventDefault(){prevented++;}};
  reader.forwardWheel(event);
  assert.deepEqual(viewport.moves,[[{left:0,top:48,behavior:'instant'}]]);assert.equal(prevented,1);
  reader.nativeScroll=true;reader.forwardWheel(event);
  assert.deepEqual(root.moves,[[{left:0,top:48,behavior:'instant'}]]);assert.equal(prevented,2);
});

test('wheel inside a scrollable document section scrolls that section directly',()=>{
  const {reader,viewport,window}=scrollingReader();
  const section=box({nodeType:1,parentElement:reader.doc.body,scrollHeight:900,clientHeight:300,scrollTop:50});
  window.getComputedStyle=()=>({overflowY:'auto',overflowX:'visible'});
  let prevented=false;
  reader.forwardWheel({deltaX:0,deltaY:30,deltaMode:0,target:section,preventDefault(){prevented=true;}});
  assert.equal(prevented,true);assert.deepEqual(section.moves,[[{left:0,top:30,behavior:'instant'}]]);assert.equal(viewport.moves.length,0);
});

test('wheel at an inner panel boundary continues to the native document root',()=>{
  const {reader,root,window}=scrollingReader(true);
  const section={nodeType:1,parentElement:reader.doc.body,scrollHeight:900,clientHeight:300,scrollTop:600,scrollLeft:0,moves:[]};
  window.getComputedStyle=node=>node===section?{overflowY:'auto',overflowX:'visible'}:{overflowY:'visible',overflowX:'visible'};
  let prevented=false;
  reader.forwardWheel({deltaX:0,deltaY:30,deltaMode:0,target:section,preventDefault(){prevented=true;}});
  assert.equal(prevented,true);assert.deepEqual(section.moves,[]);assert.deepEqual(root.moves,[[{left:0,top:30,behavior:'instant'}]]);
});

test('one movement of the wheel stays with what it began on, although the page brings a box under the pointer',()=>{
  const {reader,root,window}=scrollingReader(true),panel=box({nodeType:1,isConnected:true,parentElement:reader.doc.body,scrollHeight:900,clientHeight:300,scrollTop:100});
  reader.doc.body.isConnected=true;window.getComputedStyle=node=>({overflowY:node===panel?'auto':'visible',overflowX:'visible'});
  const turn=(target,timeStamp,clientY=100)=>{reader.forwardWheel({deltaX:0,deltaY:30,deltaMode:0,target,timeStamp,clientX:100,clientY,preventDefault(){}});return [root.moves.length,panel.moves.length];};
  assert.deepEqual(turn(reader.doc.body,1000),[1,0]);assert.deepEqual(turn(panel,1200),[2,0]);assert.deepEqual(turn(panel,1400),[3,0]);
  assert.deepEqual(turn(panel,1800),[3,1],'after a pause');assert.deepEqual(turn(reader.doc.body,1900),[3,2]);
  assert.deepEqual(turn(reader.doc.body,1950,140),[4,2],'after the pointer has moved');
  turn(panel,3000);panel.isConnected=false;assert.deepEqual(turn(reader.doc.body,3100),[5,3],'after its box is gone');
});
test('a slanted movement over a wide table moves the page as well, a sideways one only the table',()=>{
  const {reader,root,window}=scrollingReader(true),table=box({nodeType:1,parentElement:reader.doc.body,scrollHeight:200,clientHeight:200,scrollWidth:2400,clientWidth:900,scrollLeft:100});
  window.getComputedStyle=node=>({overflowY:node===table?'auto':'visible',overflowX:node===table?'auto':'visible'});
  reader.scrollDocumentBy(table,3,60);assert.equal(table.moves.length,1);assert.deepEqual(root.moves,[[{left:0,top:60,behavior:'instant'}]]);
  reader.scrollDocumentBy(table,60,3);assert.equal(table.moves.length,2);assert.equal(root.moves.length,1);
});
test('beside the box in which the document is read, the wheel moves the page first and then that box',()=>{
  const {reader,root}=scrollingReader(true),main=box();root.scrollHeight=660;
  reader.findAnnotationScrollHost=()=>main;reader.scrollDocumentBy(reader.doc.body,0,30);assert.deepEqual([root.moves.length,main.moves.length],[1,0]);
  root.scrollTop=60;reader.scrollDocumentBy(reader.doc.body,0,30);assert.deepEqual([root.moves.length,main.moves.length],[1,1],'the page is at its end');
  reader.scrollDocumentBy(reader.doc.body,0,-30);assert.deepEqual([root.moves.length,main.moves.length],[2,1],'and goes back first');
  root.scrollTop=0;reader.scrollDocumentBy(reader.doc.body,0,-30);assert.deepEqual([root.moves.length,main.moves.length],[2,2]);
});

const touch=(identifier,x,y)=>({identifier,clientX:x,clientY:y});
function touches(reader,points,target=reader.doc.body){
  return {touches:points,target,cancelable:true,prevented:false,preventDefault(){this.prevented=true;},stopPropagation(){}};
}
test('two fingers cancel unfinished ink and scroll the static viewport at the visible zoom',async()=>{
  const {reader:r,viewport}=scrollingReader();let removed=0,released=0,inputs=0;
  Object.assign(r,{tool:'pen',zoom:2,callbacks:{onAnnotationInput(){inputs++;}},preview:{remove(){removed++;}},gesture:{pointerId:1,target:{releasePointerCapture(){released++;}}}});
  const start=touches(r,[touch(10,40,180),touch(20,100,180)]);r.startTouchScroll(start);
  assert.equal(start.prevented,true);assert.equal(r.gesture,null);assert.equal(r.preview,null);assert.equal(removed,1);assert.equal(released,1);
  const move=touches(r,[touch(20,94,150),touch(10,34,150)]);r.moveTouchScroll(move);
  assert.deepEqual(viewport.moves,[[{left:12,top:60,behavior:'instant'}]]);assert.equal(move.prevented,true);
  r.pointerDown({button:0,pointerType:'touch'});r.pointerMove({pointerType:'touch'});await r.pointerUp({pointerType:'touch'});assert.equal(inputs,0);assert.equal(r.gesture,null);
  r.endTouchScroll(touches(r,[touch(10,34,150)]));r.moveTouchScroll(touches(r,[touch(10,34,90)]));assert.equal(viewport.moves.length,1,'one remaining finger cannot make ink or jump the scroll');
  assert.ok(r.touchScroll);r.endTouchScroll(touches(r,[]));assert.equal(r.touchScroll,null);assert.ok(r.suppressAnnotationClick>performance.now());
});
test('two-finger scrolling uses a native inner panel and chains at its end',()=>{
  const {reader:r,root,window}=scrollingReader(true),panel=box({nodeType:1,parentElement:r.doc.body,scrollHeight:900,clientHeight:300,scrollTop:100});
  Object.assign(r,{tool:'rect',callbacks:{}});window.getComputedStyle=node=>({overflowY:node===panel?'auto':'visible',overflowX:'visible'});
  r.startTouchScroll(touches(r,[touch(1,30,200),touch(2,80,200)],panel));
  r.moveTouchScroll(touches(r,[touch(1,30,160),touch(2,80,160)],panel));assert.deepEqual(panel.moves,[[{left:0,top:40,behavior:'instant'}]]);
  panel.scrollTop=600;r.moveTouchScroll(touches(r,[touch(1,30,140),touch(2,80,140)],panel));assert.deepEqual(root.moves,[[{left:0,top:20,behavior:'instant'}]]);
});
test('scrolling the outer viewport does not reduce the next touch delta as its iframe moves',()=>{
  const {reader:r,viewport}=scrollingReader();let frameTop=80;
  Object.assign(r,{tool:'pen',zoom:2,callbacks:{},frame:{getBoundingClientRect:()=>({left:0,top:frameTop})}});
  r.startTouchScroll(touches(r,[touch(1,20,100),touch(2,80,100)]));
  r.moveTouchScroll(touches(r,[touch(1,20,90),touch(2,80,90)]));frameTop=60;
  r.moveTouchScroll(touches(r,[touch(1,20,90),touch(2,80,90)]));
  assert.deepEqual(viewport.moves,[[{left:0,top:20,behavior:'instant'}],[{left:0,top:20,behavior:'instant'}]]);
});
test('ordinary native touch selection and pinch retain browser handling',()=>{
  const {reader:r,root}=scrollingReader(true);Object.assign(r,{tool:'select',callbacks:{}});
  const one=touches(r,[touch(1,20,100)]);r.startTouchScroll(one);assert.equal(r.touchScroll,undefined);assert.equal(one.prevented,false);
  const two=touches(r,[touch(1,20,100),touch(2,80,100)]);r.startTouchScroll(two);assert.equal(two.prevented,false);
  const move=touches(r,[touch(1,10,80),touch(2,90,80)]);r.moveTouchScroll(move);assert.equal(move.prevented,false);assert.deepEqual(root.moves,[]);
});
test('touch erasing waits for release so a two-finger gesture cannot erase a saved annotation',async()=>{
  const {reader:r}=scrollingReader(true),removed=[];Object.assign(r,{tool:'eraser',callbacks:{},annotationIdAt:()=> 'saved',remove:id=>removed.push(id)});
  const pointer={button:0,pointerId:1,pointerType:'touch',target:r.doc.body,preventDefault(){}};
  r.pointerDown(pointer);assert.deepEqual(removed,[]);r.startTouchScroll(touches(r,[touch(1,20,100),touch(2,80,100)]));await r.pointerUp(pointer);r.endTouchScroll(touches(r,[]));assert.deepEqual(removed,[]);
  r.pointerDown(pointer);await r.pointerUp(pointer);assert.deepEqual(removed,['saved']);
});
test('fractional trackpad deltas scroll instantly and ctrl-wheel stays with the browser',()=>{
  const {reader:r,root}=scrollingReader(true);let prevented=0;
  root.scrollTo=function({left,top,behavior}){this.moves.push([{left:left-this.scrollLeft,top:top-this.scrollTop,behavior}]);this.scrollLeft=left;this.scrollTop=top;};
  const event={target:r.doc.body,deltaMode:0,deltaX:.25,deltaY:1.5,preventDefault(){prevented++;}};
  for(let i=0;i<12;i++)r.forwardWheel(event);
  assert.equal(root.moves.length,12);assert.ok(root.moves.every(([move])=>move.left===.25&&move.top===1.5&&move.behavior==='instant'));
  r.forwardWheel({...event,ctrlKey:true});assert.equal(root.moves.length,12);assert.equal(prevented,12);
});
test('steps smaller than a pixel add up in a browser that keeps whole pixels only, until something else moves the page',()=>{
  const {reader:r,root}=scrollingReader(true),wheel=(deltaY,deltaX=0)=>r.forwardWheel({target:r.doc.body,deltaMode:0,deltaX,deltaY,preventDefault(){}});
  root.scrollTo=({left,top})=>{root.scrollLeft=Math.trunc(left);root.scrollTop=Math.trunc(Math.max(0,Math.min(1800,top)));};
  for(let i=0;i<12;i++)wheel(.4,.25);assert.deepEqual([root.scrollLeft,root.scrollTop],[3,4]);
  for(let i=0;i<12;i++)wheel(-.4,-.25);assert.deepEqual([root.scrollLeft,root.scrollTop],[0,0],'and the same way back');
  wheel(.9);root.scrollTop=500;wheel(.9);assert.equal(root.scrollTop,500,'what was left over belongs to the old place');wheel(.2);assert.equal(root.scrollTop,501);
  root.scrollTop=1799;wheel(300);assert.equal(root.scrollTop,1800);wheel(-2);assert.equal(root.scrollTop,1798,'nothing is kept from beyond the end');
});

test('middle button drags a static document and auto-scrolls a native document until toggled off',()=>{
  for(const native of [false,true]){
    const {reader,root,viewport,frame}=scrollingReader(native);reader.findAnnotationScrollHost=()=>null;
    const target={closest:()=>null,setPointerCapture(){target.captured=true;},releasePointerCapture(){target.released=true;}};let prevented=0;
    const down={button:1,pointerId:1,clientX:20,clientY:20,target,preventDefault(){prevented++;}};
    assert.equal(reader.startMiddleScroll(down),true);
    reader.moveMiddleScroll({pointerId:1,clientX:20,clientY:60});
    frame();
    assert.ok((native?root:viewport).moves[0][0].top>0);assert.equal((native?viewport:root).moves.length,0);
    assert.equal(reader.endMiddleScroll({button:1,pointerId:1,preventDefault(){prevented++;}}),true);
    assert.equal(reader.middleScroll,null);
    assert.equal(target.captured,true);assert.equal(target.released,true);
    reader.startMiddleScroll(down);
    reader.endMiddleScroll({button:1,pointerId:1,preventDefault(){}});
    assert.ok(reader.middleScroll,'plain click stays active');
    reader.startMiddleScroll(down);
    assert.equal(reader.middleScroll,null,'second middle click stops auto-scroll');
    assert.equal(prevented,4);
    assert.equal(reader.startMiddleScroll({...down,target:{closest:()=>({})}}),false,'links keep their middle-click behavior');
  }
});
