import test from 'node:test';
import assert from 'node:assert/strict';
import {Reader} from '../public/src/reader.js';
import {documentFor,installDOM} from './dom.mjs';
installDOM();

// A page whose styles and sizes are set by hand. `looks` counts the elements whose style was read.
function page(body,{watch=true}={}){
  const doc=documentFor('<html><head><style>p{margin:0}</style></head><body>'+body+'</body></html>'),styles=new Map(),sheets=[{}];
  const state={looks:0,pending:[],clock:1000};
  const view={innerWidth:1200,innerHeight:800,scrollX:0,scrollY:0,
    getComputedStyle(node){state.looks++;return {overflowY:'visible',display:'block',visibility:'visible',...styles.get(node)};},
    MutationObserver:class{constructor(callback){state.deliver=callback;}observe(target,options){state.observed={target,options};}disconnect(){}takeRecords(){return state.pending.splice(0);}}};
  Object.defineProperty(doc,'defaultView',{value:view,configurable:true});Object.defineProperty(doc,'styleSheets',{value:sheets,configurable:true});
  const reader=Object.create(Reader.prototype);Object.assign(reader,{doc,nativeScroll:true,zoom:1,topbarNode:null,tocResize:null});
  if(watch)reader.watchForInnerPane();
  const find=()=>{const before=state.looks;const found=reader.findAnnotationScrollHost();return {found,looks:state.looks-before};};
  const scrollable=(node,overflowY='auto')=>{styles.set(node,{overflowY});Object.defineProperties(node,{scrollHeight:{value:5000,configurable:true},clientHeight:{value:600,configurable:true}});node.getBoundingClientRect=()=>({left:0,top:0,width:900,height:600});};
  const style=(node,overflowY)=>styles.set(node,{overflowY});
  const child=(target,added=[],removed=[])=>state.pending.push({type:'childList',target,addedNodes:added,removedNodes:removed});
  return {doc,view,sheets,state,reader,find,scrollable,style,child};
}
const long='<main>'+Array.from({length:400},(_,i)=>`<p id="p${i}">문단 ${i}</p>`).join('')+'</main>';

test('a long page without an inner pane is searched once, not for every scroll step and mark',t=>{
  const p=page(long);t.mock.method(performance,'now',()=>p.state.clock);
  assert.ok(p.find().looks>400,'the first search looks at every paragraph');
  for(let i=0;i<40;i++){const step=p.find();assert.ok(step.found===null);assert.ok(step.looks<5,`${step.looks} elements looked at again`);}
  // The app's own marks, search results, drawing layer and controls change the page all the time.
  const first=p.doc.getElementById('p0'),mark=p.doc.createElement('span');mark.setAttribute('data-librememo-mark','');
  const ui=p.doc.createElement('div');ui.setAttribute('data-librememo-ui','');ui.innerHTML='<button>단추</button>';p.doc.body.append(ui);
  p.child(first,[mark],[first.firstChild]);p.child(p.doc.body,[ui]);p.child(ui,[ui.firstChild]);p.state.pending.push({type:'attributes',target:ui.firstChild});
  assert.ok(p.find().looks<5,'own changes do not start another search');
  const plain=page(long,{watch:false});plain.find();assert.ok(plain.find().looks>400,'without notice of changes nothing is kept');
});
test('an inner pane that appears is found at once',t=>{
  const changes={
    'an added element':p=>{const pane=p.doc.createElement('section');p.doc.body.append(pane);p.scrollable(pane);p.child(p.doc.body,[pane]);return pane;},
    'a removed element':p=>{const main=p.doc.querySelector('main'),gone=p.doc.getElementById('p1');gone.remove();p.scrollable(main);p.child(main,[],[gone]);return main;},
    'a class or style':p=>{const main=p.doc.querySelector('main');p.scrollable(main,'scroll');p.state.pending.push({type:'attributes',target:main});return main;},
    'the text of a style element':p=>{const main=p.doc.querySelector('main'),style=p.doc.querySelector('style');p.scrollable(main);p.child(style,[style.firstChild]);return main;},
    'another sheet':p=>{const main=p.doc.querySelector('main');p.scrollable(main);p.sheets.push({});return main;},
    'the window size':p=>{const main=p.doc.querySelector('main');p.scrollable(main);p.view.innerHeight=500;return main;},
    'the document sidebar':p=>{const main=p.doc.querySelector('main');p.scrollable(main);p.reader.tocResize={sidebar:null,mainNodes:[main]};return main;},
    'another sidebar in its place':p=>{
      const outer=p.doc.createElement('div'),deep=p.doc.createElement('div');outer.append(deep);p.doc.getElementById('p2').append(outer);p.scrollable(deep);
      p.reader.tocResize={sidebar:null,mainNodes:[]};assert.ok(p.find().found===null);p.reader.tocResize={sidebar:null,mainNodes:[deep]};return deep;
    },
    'another top bar':p=>{
      const main=p.doc.querySelector('main');p.reader.topbarNode=p.doc.getElementById('p3');p.scrollable(main);assert.ok(p.find().found===null,'a pane around the top bar does not count');
      p.reader.topbarNode=null;return main;
    },
    'a page that stops scrolling itself':p=>{
      const main=p.doc.querySelector('main');p.scrollable(main);Object.defineProperty(main,'scrollHeight',{value:600,configurable:true});
      assert.ok(p.find().found===null,'an unfilled box is no pane while the page itself scrolls');p.style(p.doc.documentElement,'hidden');return main;
    },
    'a change reported later':p=>{const main=p.doc.querySelector('main');p.scrollable(main);p.state.deliver([{type:'attributes',target:main}]);return main;},
    'nothing the page reports, after a second':p=>{const main=p.doc.querySelector('main');p.scrollable(main);assert.ok(p.find().found===null);p.state.clock+=1000;return main;},
  };
  for(const [name,change] of Object.entries(changes)){
    const p=page(long);t.mock.method(performance,'now',()=>p.state.clock);
    assert.ok(p.find().found===null);assert.ok(p.find().found===null);
    const pane=change(p);assert.ok(p.find().found===pane,name);
    assert.ok(p.find().looks<8,name+': a known pane is not searched for again');
  }
});
test('when the page body is the scroller, that answer does not search the page again either',t=>{
  const p=page(long);t.mock.method(performance,'now',()=>p.state.clock);
  p.scrollable(p.doc.body);p.style(p.doc.documentElement,'hidden');
  assert.ok(p.find().found===p.doc.body);
  const again=p.find();assert.ok(again.found===p.doc.body);assert.ok(again.looks<5);
});
test('the search prefers the document main area, then named areas, then the outer levels, as before',()=>{
  const p=page('<div id="a"><div id="b"><div id="c"></div></div></div><div id="content"><div id="d"></div></div><main id="m"></main>');
  const order=['c','b','a','d','content','m'].map(id=>p.doc.getElementById(id));
  for(const node of order){p.scrollable(node);p.reader.scrollHostEl=null;p.reader.withoutPane=null;assert.ok(p.find().found===node,node.id);}
});

// Boxes in a page that scrolls itself. Sizes are [width, height, height of the content].
function sized(body,sizes,{html=[1200,800,9000]}={}){
  const p=page(body);
  const size=(node,[width,height,content],overflowY)=>{
    if(overflowY)p.style(node,overflowY);let top=0;
    for(const [name,value] of Object.entries({clientWidth:width,clientHeight:height,scrollHeight:content}))Object.defineProperty(node,name,{value,configurable:true});
    Object.defineProperty(node,'scrollTop',{get:()=>top,set:value=>{top=Math.max(0,Math.min(content-height,value));},configurable:true});
    node.getBoundingClientRect=()=>({left:0,top:0,width,height,right:width,bottom:height});
  };
  size(p.doc.documentElement,html);size(p.doc.body,[html[0],html[2],html[2]]);
  for(const [id,[box,overflow]] of Object.entries(sizes))size(p.doc.getElementById(id),box,overflow);
  return {...p,size,node:id=>p.doc.getElementById(id)};
}
test('a box in the middle of a longer page is not where the document is read',()=>{
  const log=sized('<h1>Report</h1><div id="log"></div><p>Text</p>',{log:[[900,200,12000],'auto']});
  assert.ok(log.find().found===null,'however much a small box holds');
  const table=sized('<main id="main"><div id="table"></div></main>',{table:[[900,400,400],'auto']});
  assert.ok(table.find().found===null,'nor a table that can only be moved sideways');
  const long=sized('<div id="log"></div>',{log:[[1100,3800,4000],'auto']});
  assert.ok(long.find().found===null,'nor a large box that hides only a little');
  // Such a box counts where the page itself has nothing to scroll.
  const alone=sized('<div id="log"></div>',{log:[[900,200,12000],'auto']},{html:[1200,800,800]});
  assert.ok(alone.find().found===alone.node('log'));
  const locked=sized('<div id="log"></div>',{log:[[900,200,12000],'auto']});locked.style(locked.doc.documentElement,'hidden');
  assert.ok(locked.find().found===locked.node('log'),'or where it is not allowed to');
});
test('a box that is most of the page is where the document is read, although the page moves a little too',()=>{
  const app=sized('<header>Head</header><main id="main"></main>',{main:[[1200,800,6000],'auto']},{html:[1200,800,860]});
  assert.ok(app.find().found===app.node('main'));
  // Of two boxes the one that fills the page counts, not the first.
  const two=sized('<div id="list"></div><div id="text"></div>',{list:[[240,700,9000],'auto'],text:[[960,800,6000],'auto']},{html:[1200,800,800]});
  assert.ok(two.find().found===two.node('text'));
});
test('page-by-page reading, which stops the page from scrolling, does not turn a small box into the place for reading',()=>{
  const book=sized('<div id="log"></div><p>Text</p>',{log:[[900,200,12000],'auto']});
  book.doc.documentElement.setAttribute('data-librememo-paged','');book.style(book.doc.documentElement,'hidden');
  assert.ok(book.find().found===null);
});
