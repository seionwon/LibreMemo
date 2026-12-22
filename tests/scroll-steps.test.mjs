import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DOMParser} from 'linkedom';
import {moveBy,letGo,UNSNAPPED,UNSNAPPED_STYLE} from '../public/src/scroll-steps.js';
import {serializeCleanHTML} from '../public/src/document.js';
import {documentFor} from './dom.mjs';

// A box as browsers have it: with snapping on, going somewhere ends at the nearest slide, or anywhere inside a slide that is taller
// than the box. `slides` are [top, height]. Smooth scrolling arrives after 300 ms.
function deck({slides=[...Array(40)].map((_,i)=>[i*800,800]),height=800,length=slides.at(-1)[0]+slides.at(-1)[1],type='y mandatory',calm=false}={}){
  const attributes=new Set(),log=[];let top=0,glide=null;
  const node={
    nodeType:1,clientWidth:900,clientHeight:height,scrollLeft:0,log,
    get scrollTop(){if(glide&&Date.now()>=glide.at){top=glide.to;glide=null;}return top;},
    toggleAttribute(name,on){on?attributes.add(name):attributes.delete(name);},setAttribute(name){attributes.add(name);},removeAttribute(name){attributes.delete(name);},hasAttribute:name=>attributes.has(name),
    scrollTo({top:to,behavior}){
      void node.scrollTop;glide=null;let place=Math.min(length-height,Math.max(0,to));
      if(!attributes.has(UNSNAPPED)&&type!=='none'){
        const best=slides.flatMap(([from,tall])=>tall<=height?[from]:place>=from&&place<=from+tall-height?[place]:[from,from+tall-height]).sort((a,b)=>Math.abs(a-place)-Math.abs(b-place))[0];
        if(type.includes('mandatory')||Math.abs(best-place)<=height/3)place=best;
      }
      if(behavior==='smooth')glide={at:Date.now()+300,to:place};else top=place;log.push([behavior,place]);
    }};
  node.ownerDocument={scrollingElement:null,defaultView:{getComputedStyle:()=>({scrollSnapType:attributes.has(UNSNAPPED)?'none':type}),matchMedia:()=>({matches:calm})}};
  return node;
}
// In small ticks: a timer set by another one counts from the end of the tick.
const clock=t=>{t.mock.timers.enable({apis:['setTimeout','Date']});return ms=>{for(let i=0;i<ms;i+=4)t.mock.timers.tick(4);};};
const turn=(node,steps,by,tick,pause=16)=>{for(let i=0;i<steps;i++){moveBy(node,0,by);tick(pause);}};
const rested=(node,tick)=>{tick(1500);return [node.scrollTop/800,node.hasAttribute(UNSNAPPED)];};

test('a sweep over a trackpad moves slides as far as it goes, then on to the next one, and one notch of a wheel is one slide',t=>{
  const tick=clock(t),node=deck();
  moveBy(node,0,100);assert.equal(node.scrollTop,100,'the document follows the wheel');assert.deepEqual(rested(node,tick),[1,false]);
  moveBy(node,0,4);assert.deepEqual(rested(node,tick),[2,false],'a slow notch on a Mac');moveBy(node,0,-100);assert.deepEqual(rested(node,tick),[1,false]);
  turn(node,30,12,tick);assert.deepEqual(rested(node,tick),[2,false],'360 pixels, not thirty slides');
  turn(node,60,25,tick);assert.deepEqual(rested(node,tick),[4,false],'1500 pixels');turn(node,60,-25,tick);assert.deepEqual(rested(node,tick),[2,false]);
  assert.equal(node.log.filter(([behavior])=>behavior==='smooth').length,6);
});

test('notches that follow each other slowly count one by one, also while the slide is still on its way',t=>{
  const tick=clock(t),node=deck();
  for(let i=0;i<4;i++){moveBy(node,0,100);tick(200);}
  assert.deepEqual(rested(node,tick),[4,false]);
  moveBy(node,0,100);tick(200);moveBy(node,0,-100);assert.deepEqual(rested(node,tick),[4,false],'one on and one back');
  moveBy(node,0,100);tick(200);moveBy(node,0,1);assert.deepEqual(rested(node,tick),[5,false],'the last pixel of a sweep is not a movement of its own');
  moveBy(node,0,1);assert.deepEqual(rested(node,tick),[5,false],'nor is a finger that rests on the trackpad');
});

test('while two fingers hold the document it stays with them, and it comes to rest when they are lifted',t=>{
  const tick=clock(t),node=deck(),drag=(steps,by)=>{for(let i=0;i<steps;i++){moveBy(node,0,by,true);tick(16);}};
  drag(15,10);tick(2000);assert.deepEqual([node.scrollTop,node.hasAttribute(UNSNAPPED)],[150,true]);letGo();assert.deepEqual(rested(node,tick),[1,false]);
  drag(5,10);letGo();assert.deepEqual(rested(node,tick),[1,false],'less than a tenth of the window goes back');
  drag(20,-10);letGo();tick(100);drag(1,-10);assert.equal(node.hasAttribute(UNSNAPPED),true);letGo();assert.deepEqual(rested(node,tick).slice(1),[false],'fingers can catch it on its way');
  letGo();
});

test('nothing becomes unreachable: tall slides, what stands between or after the slides, and boxes that only snap when near',t=>{
  const tick=clock(t);
  let node=deck({slides:[[0,800],[800,2000],[2800,800]]});turn(node,1,100,tick);assert.deepEqual(rested(node,tick),[1,false]);
  turn(node,1,300,tick);tick(1500);assert.equal(node.scrollTop,1100,'within a tall slide it stays where it was moved to');
  turn(node,1,1100,tick);assert.equal(rested(node,tick)[0],3.5);turn(node,1,-100,tick);assert.deepEqual(rested(node,tick),[2.5,false],'back to the end of the tall slide');
  node=deck({slides:[[0,800],[800,800]],length:4000});turn(node,1,100,tick);turn(node,1,700,tick);tick(1500);assert.deepEqual([node.scrollTop,node.hasAttribute(UNSNAPPED)],[800,false]);
  turn(node,1,300,tick);assert.deepEqual(rested(node,tick),[1100/800,true],'a footer without a slide');moveBy(node,0,1);assert.deepEqual(rested(node,tick),[1101/800,true]);
  turn(node,30,300,tick);assert.deepEqual(rested(node,tick),[4,true]);moveBy(node,0,100);assert.deepEqual(rested(node,tick),[4,true],'also at its very end');
  turn(node,1,-2300,tick);assert.deepEqual(rested(node,tick),[1,false],'and from there back to the slides');
  node=deck({slides:[[0,800],[4000,800]]});turn(node,1,500,tick);assert.deepEqual(rested(node,tick),[500/800,true],'what is between two slides can be read');
  node=deck({type:'y proximity'});turn(node,1,300,tick);assert.deepEqual(rested(node,tick),[300/800,true]);turn(node,1,300,tick);assert.deepEqual(rested(node,tick),[1,false],'near the next slide');
  turn(node,1,100,tick);assert.deepEqual(rested(node,tick),[900/800,true],'and it is not held there');
});

test('a document that does not snap is moved by exactly the steps it gets, and people who want less motion see no gliding',t=>{
  const tick=clock(t);let node=deck({type:'none'});turn(node,3,0.4,tick);turn(node,2,100,tick);tick(1500);assert.ok(Math.abs(node.scrollTop-201.2)<1e-6);assert.equal(node.hasAttribute(UNSNAPPED),false);
  node=deck({calm:true});moveBy(node,0,100);tick(130);assert.equal(node.scrollTop,800);assert.deepEqual(rested(node,tick),[1,false]);assert.equal(node.log.some(([behavior])=>behavior==='smooth'),false);
});

test('the mark on a box that does not snap for the moment is known to the page and stays out of copies',()=>{
  assert.match(readFileSync(new URL('../public/src/reader.js',import.meta.url),'utf8'),/style\.textContent = UNSNAPPED_STYLE\+/);assert.equal(UNSNAPPED_STYLE,'[data-librememo-unsnapped]{scroll-snap-type:none!important}');
  const doc=documentFor('<html><head></head><body><div class="deck"><section>One</section></div></body></html>');doc.documentElement.setAttribute(UNSNAPPED,'');doc.querySelector('.deck').setAttribute(UNSNAPPED,'');
  const before=globalThis.DOMParser;globalThis.DOMParser=DOMParser;
  try{assert.doesNotMatch(serializeCleanHTML(doc),/unsnapped/);}finally{globalThis.DOMParser=before;}
});
