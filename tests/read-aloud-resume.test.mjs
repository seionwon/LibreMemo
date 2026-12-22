import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {createReadAloud} from '../public/src/read-aloud.js';
import {documentFor,NodeFilter,installDOM} from './dom.mjs';
import {textIndex,selectionAnchor,currentSection,serializeHTML,wrapOffsets} from '../public/src/document.js';

// Chrome's "Google …" network voices as measured on 2026-12-11 (Chrome 158, the engine's own audio
// element watched): a sentence's audio is fetched before it plays; a cancel() during the fetch
// reaches the page (the utterance errors out) but NOT the engine, which plays the sentence anyway;
// no later cancel() reaches it either; a speak() of anything makes the engine drop it at once.
// An engine stand-in that obeys every cancel() cannot see the pause bug this models. An utterance
// at volume 0 is the player's flush after such a stop: nobody hears it, so it is kept apart
// (`flushes`) and is never "sounding". `heard` is every sentence the engine really played.
const GOOGLE_KO={name:'Google 한국의',lang:'ko-KR',localService:false,voiceURI:'Google 한국의'};
const LOCAL_KO={name:'Yuna',lang:'ko-KR',localService:true,voiceURI:'Yuna'};
function networkEngine(engine,spoken,counted){
  const state={fetching:null,playing:null,queue:[]},heard=[],flushes=[];   // {u,page}: page = the page still holds this utterance
  const audible=u=>u.volume!==0&&!!String(u.text).trim();
  Object.defineProperties(engine,{speaking:{get:()=>!!(state.fetching?.page||state.playing?.page)},pending:{get:()=>state.queue.length>0}});
  engine.speak=u=>{
    (audible(u)?spoken:flushes).push(u);
    if(state.fetching?.page||state.playing?.page){state.queue.push(u);return;}   // behind what the page still holds
    state.playing=null;state.fetching={u,page:true};                             // a sentence it was still on is dropped
  };
  engine.cancel=()=>{
    counted();
    for(const u of state.queue.splice(0))u.onerror?.({error:'canceled'});
    if(state.playing?.page){const {u}=state.playing;state.playing=null;u.onerror?.({error:'interrupted'});}
    const f=state.fetching;if(f?.page){f.page=false;f.u.onerror?.({error:'interrupted'});}
  };
  return {heard,flushes,
    // The audio has arrived: the engine starts playing, and says so if the page still holds the utterance.
    fetched(){const f=state.fetching;if(!f)return null;state.fetching=null;state.playing=f;if(audible(f.u))heard.push(f.u.text);if(f.page)f.u.onstart?.({});return audible(f.u)?f.u.text:'';},
    finish(){const q=state.playing;if(!q)return;state.playing=null;if(q.page)q.u.onend?.({});if(!state.fetching&&state.queue.length)state.fetching={u:state.queue.shift(),page:true};},
    get sounding(){return state.playing&&audible(state.playing.u)?state.playing.u.text:null;},
    get fetching(){return state.fetching&&audible(state.fetching.u)?state.fetching.u.text:null;}};
}
function fixture({gap=500,html,stored=[],voices=[],paint=false,network=false}={}){
  installDOM();
  const ui=documentFor('<html lang="ko"><head></head><body><div id="app"><div id="host"></div></div></body></html>');
  const doc=documentFor(html||'<html><head></head><body><main><p>첫 번째 문장입니다.</p><p>두 번째 문장입니다.</p><p>세 번째 문장입니다.</p><p>네 번째 문장입니다.</p></main></body></html>');
  const DomEvent=doc.defaultView.Event,spoken=[],settings=new Map(stored),timers=new Map(),notices=[];let selection={isCollapsed:true,rangeCount:0},point=null,cancels=0,resumes=0,time=0,timerId=0;
  const engine={paused:false,getVoices:()=>voices,speak:utterance=>spoken.push(utterance),cancel:()=>{cancels++;},resume:()=>{resumes++;engine.paused=false;}};
  const net=network?networkEngine(engine,spoken,()=>{cancels++;}):null;
  const win=new EventTarget();Object.assign(win,{AbortController,SpeechSynthesisUtterance:class{constructor(text){if(win.failUtterance)throw Error('Unavailable utterance');this.text=text;}},speechSynthesis:engine,setTimeout:(fn,ms)=>{const id=++timerId;timers.set(id,{fn,at:time+ms});return id;},clearTimeout:id=>timers.delete(id),localStorage:{getItem:key=>settings.get(key)||null,setItem:(key,value)=>settings.set(key,value)},innerWidth:1000,innerHeight:700});
  const paints=new Map();Object.defineProperty(ui,'defaultView',{value:win});Object.defineProperty(doc,'defaultView',{value:{NodeFilter,...(paint?{CSS:{highlights:paints},Highlight:class{constructor(...ranges){this.range=ranges[0];this.ranges=ranges;}}}:{})}});
  const reader={host:ui.querySelector('#host'),doc,metadata:{id:'resume-test'},callbacks:{onNotice:message=>notices.push(message)},zoom:1,scrollTop:0,scrollLeft:0,frame:{getBoundingClientRect:()=>({top:0})},viewport:{getBoundingClientRect:()=>({top:0,bottom:600,height:600})}};
  // The shared DOM adapter yields a boolean; TTS uses the browser's returned text node.
  const createWalker=doc.createTreeWalker.bind(doc);doc.createTreeWalker=(...args)=>{const walker=createWalker(...args);return {get currentNode(){return walker.currentNode;},nextNode:()=>walker.nextNode()?walker.currentNode:null};};
  doc.getSelection=()=>selection;doc.caretPositionFromPoint=()=>point;
  doc.createRange=()=>({setStart(node,offset){this.startContainer=node;this.startOffset=offset;},setEnd(node,offset){this.endContainer=node;this.endOffset=offset;},offsets(){const index=textIndex(doc),start=index.nodes.find(n=>n.node===this.startContainer),end=index.nodes.find(n=>n.node===this.endContainer);return {index,start:start?.start+this.startOffset,end:end?.start+this.endOffset};},toString(){const {index,start,end}=this.offsets();return index.text.slice(start,end);},intersectsNode(node){const {index,start,end}=this.offsets(),entry=index.nodes.find(n=>n.node===node);return !!entry&&entry.end>start&&entry.start<end;},getClientRects:()=>[],getBoundingClientRect:()=>({height:0})});
  function geometry(){[...doc.querySelectorAll('main p')].forEach((p,i)=>p.getBoundingClientRect=()=>({top:100+i*gap-reader.scrollTop,bottom:160+i*gap-reader.scrollTop,height:60}));}
  geometry();const player=createReadAloud(reader);player.toggle();
  const button=label=>ui.querySelector(`[aria-label="${label}"]`);
  const clickButton=label=>{const b=button(label);assert.ok(b,'Missing '+label);b.click();};
  const play=()=>clickButton('소리내어 읽기'),pause=()=>clickButton('일시정지');
  function select(index,{element=false}={}){
    const p=doc.querySelectorAll('main p')[index],node=element?p:p.firstChild;
    selection={isCollapsed:false,rangeCount:1,getRangeAt:()=>({startContainer:node,startOffset:0,endContainer:node,endOffset:element?1:node.data.length})};
    doc.dispatchEvent(new DomEvent('selectionchange'));
  }
  function clickText(index){
    selection={isCollapsed:true,rangeCount:0};const p=doc.querySelectorAll('main p')[index];point={offsetNode:p.firstChild,offset:0};
    const event=new DomEvent('click',{bubbles:true});Object.assign(event,{clientX:20,clientY:120});p.dispatchEvent(event);doc.dispatchEvent(new DomEvent('selectionchange'));
  }
  function clickNode(node,offset=0){
    selection={isCollapsed:true,rangeCount:0};point={offsetNode:node,offset};
    const event=new DomEvent('click',{bubbles:true});Object.assign(event,{clientX:20,clientY:120});node.parentElement.dispatchEvent(event);doc.dispatchEvent(new DomEvent('selectionchange'));
  }
  function selectRange(startNode,startOffset,endNode=startNode,endOffset=endNode.data.length){
    const range=doc.createRange();range.setStart(startNode,startOffset);range.setEnd(endNode,endOffset);selection={isCollapsed:false,rangeCount:1,getRangeAt:()=>range};
    doc.dispatchEvent(new DomEvent('selectionchange'));const anchor=selectionAnchor(doc,range),section=currentSection(doc);return section?{...anchor,section}:anchor;
  }
  function advance(ms){time+=ms;for(const[id,timer]of [...timers])if(timer.at<=time){timers.delete(id);timer.fn();}}
  return {doc,ui,win,engine,net,DomEvent,reader,player,spoken,notices,settings,paints,play,pause,select,selectRange,clickText,clickNode,geometry,button,clickButton,advance,get cancels(){return cancels;},get resumes(){return resumes;},get timers(){return timers.size;}};
}
test('paused Play repeats the current sentence when the reading position has not changed',()=>{
  const a=fixture();a.play();a.clickButton('다음 문장');assert.equal(a.spoken.at(-1).text,'두 번째 문장입니다.');a.pause();
  const count=a.spoken.length;a.spoken.at(-1).onend();a.spoken.at(-1).onerror();assert.equal(a.spoken.length,count);
  a.play();assert.equal(a.spoken.at(-1).text,'두 번째 문장입니다.');assert.ok(a.button('일시정지'));
});
test('starting below a long paragraph measures each offscreen paragraph once and remeasures after moving',()=>{
  const a=fixture({html:'<html><head></head><body><main><p>'+Array.from({length:1000},(_,i)=>`문장 ${i}입니다. `).join('')+'</p><p>지금 보이는 문장입니다.</p></main></body></html>'}),paragraphs=a.doc.querySelectorAll('p');
  let measured=0,top=-600;paragraphs[0].getBoundingClientRect=()=>{measured++;return {top,bottom:top+50,height:50};};paragraphs[1].getBoundingClientRect=()=>({top:100,bottom:150,height:50});
  a.play();assert.equal(a.spoken.at(-1).text,'지금 보이는 문장입니다.');assert.equal(measured,1);
  a.pause();top=100;a.reader.scrollTop=20;a.play();assert.equal(a.spoken.at(-1).text,'문장 0입니다.');assert.equal(measured,2);a.player.dispose();
});
test('mixed prose and SVG sentences keep prose highlights outside diagrams and export no temporary paint',()=>{
  const a=fixture({paint:true,html:'<html><head><title>Diagram</title></head><body><main><p>Prose before.</p><div><span id="lead">Mixed </span><svg viewBox="0 0 100 20"><text id="label">diagram</text></svg><span id="tail"> sentence.</span></div><p>Prose after.</p></main></body></html>'}),original=a.doc.querySelector('svg').outerHTML;
  a.play();assert.equal(a.paints.get('mstts').ranges.length,1);a.clickButton('다음 문장');assert.equal(a.spoken.at(-1).text,'Mixed diagram sentence.');
  const ranges=a.paints.get('mstts').ranges;assert.equal(ranges.length,2);assert.strictEqual(ranges[0].startContainer,a.doc.querySelector('#lead').firstChild);assert.strictEqual(ranges[0].endContainer,ranges[0].startContainer);assert.strictEqual(ranges[1].startContainer,a.doc.querySelector('#tail').firstChild);assert.strictEqual(ranges[1].endContainer,ranges[1].startContainer);
  assert.ok(a.doc.querySelector('[data-librememo-tts-paint][data-librememo-ui][aria-hidden=true]'));assert.equal(a.doc.querySelector('svg').outerHTML,original);
  assert.doesNotMatch(serializeHTML(a.doc,{annotations:[],bookmarks:[]}),/data-librememo-tts-paint/);
  a.clickButton('다음 문장');assert.equal(a.spoken.at(-1).text,'Prose after.');assert.equal(a.doc.querySelector('[data-librememo-tts-paint]'),null);assert.equal(a.paints.get('mstts').ranges.length,1);a.player.dispose();
});
test('SVG and foreignObject reading never use Custom Highlights and release diagram paint on stop, close or dispose',()=>{
  for(const action of ['stop','close','dispose']){
    const a=fixture({paint:true,html:'<html><head></head><body><main><svg><text>Native diagram.</text><foreignObject><div><p>HTML diagram.</p></div></foreignObject></svg></main></body></html>'});
    a.doc.querySelector('text').getBoundingClientRect=()=>({top:100,bottom:120,height:20});
    a.play();assert.equal(a.spoken.at(-1).text,'Native diagram.');assert.equal(a.paints.size,0);assert.ok(a.doc.querySelector('[data-librememo-tts-paint]'));
    a.clickButton('다음 문장');assert.equal(a.spoken.at(-1).text,'HTML diagram.');assert.equal(a.paints.size,0);assert.ok(a.doc.querySelector('[data-librememo-tts-paint]'));
    if(action==='stop')a.clickButton('정지');else a.player[action]();assert.equal(a.doc.querySelector('[data-librememo-tts-paint]'),null);assert.equal(a.paints.size,0);if(action!=='dispose')a.player.dispose();
  }
});
test('scrolling down while paused reads the new visible sentence only after Play',()=>{
  const a=fixture();a.play();const old=a.spoken[0];a.pause();a.reader.scrollTop=1000;assert.equal(a.spoken.length,1);
  a.play();assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');const count=a.spoken.length;old.onend();old.onerror();assert.equal(a.spoken.length,count);
});
test('scrolling up while paused starts from the new view instead of the old sentence',()=>{
  const a=fixture();a.reader.scrollTop=1000;a.play();assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');a.pause();a.reader.scrollTop=0;a.play();assert.equal(a.spoken.at(-1).text,'첫 번째 문장입니다.');
});
test('paused prose clicks select a sentence without automatically starting speech',()=>{
  const a=fixture({gap:120});a.play();a.pause();a.clickText(2);assert.equal(a.spoken.length,1);assert.ok(a.button('소리내어 읽기'));
  a.play();assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');
});
test('a new text selection while paused sets the next Play position',()=>{
  const a=fixture({gap:120});a.play();a.pause();a.select(2);assert.equal(a.spoken.length,1);a.play();assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');
});
test('element-boundary text selections resolve to their first readable text node',()=>{
  const a=fixture({gap:120});a.play();a.pause();a.select(2,{element:true});a.play();assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');
});
test('an unchanged selection from before Pause does not override the paused sentence',()=>{
  const a=fixture({gap:120});a.select(0);a.play();a.clickButton('다음 문장');a.pause();a.select(0);a.play();assert.equal(a.spoken.at(-1).text,'두 번째 문장입니다.');
});
test('moving after a paused selection ignores the now-stale selection target',()=>{
  const a=fixture();a.play();a.pause();a.select(1);a.reader.scrollTop=1500;a.play();assert.equal(a.spoken.at(-1).text,'네 번째 문장입니다.');
});
test('moving after a paused click ignores the now-stale click target',()=>{
  const a=fixture();a.play();a.pause();a.clickText(1);a.reader.scrollTop=1500;a.play();assert.equal(a.spoken.at(-1).text,'네 번째 문장입니다.');
});
test('a replaced lazy chapter is reindexed before paused Play',()=>{
  const a=fixture();a.play();a.pause();a.doc.querySelector('main').innerHTML='<p>새 장의 문장입니다.</p>';a.geometry();a.play();assert.equal(a.spoken.at(-1).text,'새 장의 문장입니다.');
});
test('in-place chapter text changes cannot reuse stale utterance text',()=>{
  const a=fixture();a.play();a.pause();a.doc.querySelector('p').firstChild.data='바뀐 장의 문장입니다.';a.play();assert.equal(a.spoken.at(-1).text,'바뀐 장의 문장입니다.');
});
test('an empty new chapter stops safely and never replays the previous chapter',()=>{
  const a=fixture();a.play();a.pause();a.doc.querySelector('main').replaceChildren();a.play();assert.equal(a.spoken.length,1);assert.ok(a.button('소리내어 읽기'));
  a.doc.querySelector('main').innerHTML='<p>준비된 새 장입니다.</p>';a.geometry();a.play();assert.equal(a.spoken.at(-1).text,'준비된 새 장입니다.');
});
test('closing the player discards a paused click target and invalidates the old run',()=>{
  const a=fixture({gap:120});a.play();const old=a.spoken[0];a.pause();a.clickText(2);a.player.close();old.onend();assert.equal(a.spoken.length,1);assert.equal(a.ui.querySelector('.mstts-player'),null);
  a.player.toggle();a.play();assert.equal(a.spoken.at(-1).text,'첫 번째 문장입니다.');
});

test('Play releases a paused native engine before queuing the new utterance',()=>{
  const a=fixture(),order=[],speak=a.engine.speak;a.engine.paused=true;a.engine.resume=()=>{order.push('resume');a.engine.paused=false;};a.engine.speak=u=>{order.push('speak');assert.equal(a.engine.paused,false);speak(u);};
  a.play();assert.deepEqual(order,['resume','speak']);a.pause();a.engine.paused=true;a.play();assert.deepEqual(order,['resume','speak','resume','speak']);
});
test('duplicate and out-of-order callbacks from an earlier sentence cannot enqueue more speech',()=>{
  const a=fixture();a.play();const first=a.spoken[0];first.onend();assert.equal(a.spoken.length,2);const second=a.spoken[1];
  first.onend();first.onerror({error:'interrupted'});assert.equal(a.spoken.length,2);second.onend();assert.equal(a.spoken.length,3);assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');
});
test('a synthesis error pauses at the same sentence instead of silently skipping or looping',()=>{
  const a=fixture();a.play();const first=a.spoken[0];first.onerror({error:'audio-busy'});assert.equal(a.spoken.length,1);assert.ok(a.button('소리내어 읽기'));assert.equal(a.notices.length,1);
  first.onend();first.onerror({error:'audio-busy'});assert.equal(a.notices.length,1);a.play();assert.equal(a.spoken.at(-1).text,'첫 번째 문장입니다.');assert.ok(a.button('일시정지'));
});
test('a synchronous speak failure keeps the current sentence retryable',()=>{
  const a=fixture();a.play();a.clickButton('다음 문장');a.pause();const speak=a.engine.speak;a.engine.speak=()=>{throw Error('Audio unavailable');};a.play();
  assert.ok(a.button('소리내어 읽기'));assert.equal(a.notices.length,1);a.engine.speak=speak;a.play();assert.equal(a.spoken.at(-1).text,'두 번째 문장입니다.');
});
test('a failed utterance constructor cannot leave the player showing a dead Pause button',()=>{
  const a=fixture();a.win.failUtterance=true;a.play();assert.ok(a.button('소리내어 읽기'));assert.equal(a.spoken.length,0);assert.equal(a.notices.length,1);
  a.win.failUtterance=false;a.play();assert.equal(a.spoken.length,1);assert.ok(a.button('일시정지'));
});
test('a transient selection failure cannot prevent Pause from updating the button',()=>{
  const a=fixture();a.play();a.doc.getSelection=()=>{throw Error('Selection unavailable');};a.pause();assert.ok(a.button('소리내어 읽기'));const n=a.spoken.length;a.spoken[0].onend();assert.equal(a.spoken.length,n);a.play();assert.equal(a.spoken.length,n+1);
});
test('rapid Play/Pause cycles leave only the latest command and utterance active',()=>{
  const a=fixture();a.play();for(let i=0;i<40;i++){a.pause();assert.ok(a.button('소리내어 읽기'));a.play();assert.ok(a.button('일시정지'));}
  const n=a.spoken.length;for(const old of a.spoken.slice(0,-1)){old.onend();old.onerror({error:'interrupted'});}assert.equal(a.spoken.length,n);a.pause();a.advance(20000);assert.equal(a.spoken.length,n);assert.equal(a.notices.length,0);
});
test('a missing native start signal returns to retryable Pause without automatic speech retries',()=>{
  const a=fixture();a.play();a.advance(8000);assert.ok(a.button('소리내어 읽기'));assert.equal(a.spoken.length,1);assert.equal(a.notices.length,1);
  a.play();a.spoken.at(-1).onstart();a.advance(20000);assert.ok(a.button('일시정지'));assert.equal(a.notices.length,1);assert.equal(a.spoken.length,2);
});
test('closing cancels start detection and late speech events cannot resurrect the player',()=>{
  const a=fixture();a.play();assert.equal(a.timers,1);const old=a.spoken[0];a.player.close();assert.equal(a.timers,0);a.advance(20000);old.onstart();old.onend();old.onerror({error:'audio-busy'});assert.equal(a.notices.length,0);assert.equal(a.ui.querySelector('.mstts-player'),null);
});
test('unexpected native pauses recover only while the user still wants playback',()=>{
  const a=fixture();a.play();const old=a.spoken[0];a.engine.paused=true;old.onpause();assert.equal(a.engine.paused,false);assert.equal(a.resumes,1);
  a.pause();a.engine.paused=true;old.onpause();assert.equal(a.engine.paused,true);assert.equal(a.resumes,1);assert.ok(a.button('소리내어 읽기'));
});
test('failed reading preparation resets the button and reports a retryable failure',()=>{
  const a=fixture(),walker=a.doc.createTreeWalker;a.doc.createTreeWalker=()=>{throw Error('Reader temporarily unavailable');};a.play();assert.ok(a.button('소리내어 읽기'));assert.equal(a.notices.length,1);
  a.doc.createTreeWalker=walker;a.play();assert.equal(a.spoken.length,1);assert.ok(a.button('일시정지'));
});

test('selection reading immediately plays with the existing player, saved voice and speed',()=>{
  const voice={voiceURI:'english-test',lang:'en-US',name:'Google English'},a=fixture({voices:[voice],stored:[['msuite_tts_rate','1.5'],['librememo_tts_lang_resume-test','en'],['msuite_tts_voice_en','english-test']]}),bar=a.ui.querySelector('.mstts-player');
  a.play();const old=a.spoken.at(-1),before=a.spoken.length,node=a.doc.querySelectorAll('p')[1].firstChild,anchor=a.selectRange(node,0);
  assert.equal(a.player.openSelection(anchor),true);assert.strictEqual(a.ui.querySelector('.mstts-player'),bar);assert.equal(a.ui.querySelectorAll('.mstts-player').length,1);assert.equal(bar.dataset.ttsScope,'selection');assert.equal(a.spoken.length,before+1);assert.ok(a.button('일시정지'));
  old.onend();old.onerror();assert.equal(a.spoken.length,before+1);assert.equal(a.spoken.at(-1).text,'두 번째 문장입니다.');assert.equal(a.spoken.at(-1).rate,1.5);assert.strictEqual(a.spoken.at(-1).voice,voice);
});
test('selection reading clips partial inline text at both ends and highlights only those offsets',()=>{
  const a=fixture({paint:true,html:'<html><body><main><p>Outside. <em>selected one.</em></p><p><strong>selected two</strong> outside.</p><p>Untouched sentence.</p></main></body></html>'}),start=a.doc.querySelector('em').firstChild,end=a.doc.querySelector('strong').firstChild,paint=a.paints;
  assert.equal(a.player.openSelection(a.selectRange(start,3,end,8)),true);assert.equal(a.spoken.at(-1).text,'ected one.');assert.equal(paint.get('mstts').range.startOffset,3);
  a.spoken.at(-1).onend();assert.equal(a.spoken.at(-1).text,'selected');assert.strictEqual(paint.get('mstts').range.endContainer,end);assert.equal(paint.get('mstts').range.endOffset,8);
  const count=a.spoken.length;a.spoken.at(-1).onend();assert.equal(a.spoken.length,count);assert.ok(a.button('소리내어 읽기'));assert.equal(paint.has('mstts'),false);
});
test('selection Pause and Play keep the pinned range despite scrolling or selecting outside it',()=>{
  const a=fixture(),nodes=[...a.doc.querySelectorAll('p')].map(p=>p.firstChild);a.player.openSelection(a.selectRange(nodes[1],0,nodes[2],nodes[2].data.length));a.clickButton('다음 문장');a.pause();
  a.selectRange(nodes[3],0);a.reader.scrollTop=1500;const count=a.spoken.length;a.play();assert.equal(a.spoken.length,count+1);assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');
  a.pause();a.clickText(0);a.play();assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');assert.equal(a.spoken.some(u=>/첫 번째|네 번째/.test(u.text)),false);
});
test('selection sentence navigation and Stop never escape the selected bounds',()=>{
  const a=fixture(),nodes=[...a.doc.querySelectorAll('p')].map(p=>p.firstChild);a.player.openSelection(a.selectRange(nodes[1],0,nodes[2],nodes[2].data.length));a.clickButton('이전 문장');assert.equal(a.spoken.at(-1).text,'두 번째 문장입니다.');
  a.clickButton('다음 문장');a.clickButton('다음 문장');assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');a.clickButton('정지');a.play();assert.equal(a.spoken.at(-1).text,'두 번째 문장입니다.');assert.equal(a.spoken.some(u=>/첫 번째|네 번째/.test(u.text)),false);
});
test('a new selection replaces the old scope without another player or stale speech callbacks',()=>{
  const a=fixture(),nodes=[...a.doc.querySelectorAll('p')].map(p=>p.firstChild),bar=a.ui.querySelector('.mstts-player');a.player.openSelection(a.selectRange(nodes[0],0));const old=a.spoken.at(-1),before=a.spoken.length;
  a.player.openSelection(a.selectRange(nodes[2],0));const count=a.spoken.length;assert.equal(count,before+1);old.onend();old.onerror();assert.equal(a.spoken.length,count);assert.strictEqual(a.ui.querySelector('.mstts-player'),bar);assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');
});
test('selection text replacement and chapter changes stop safely instead of reading other content',()=>{
  for(const change of ['text','chapter']){
    const a=fixture({html:'<html><body><main><article id="reader-content" data-section="one"><p>선택한 문장입니다.</p><p>선택한 문장입니다.</p></article></main></body></html>'}),node=a.doc.querySelector('p').firstChild;a.player.openSelection(a.selectRange(node,0));a.pause();
    if(change==='text')node.data='다른 문장으로 바뀌었습니다.';else {a.doc.querySelector('article').dataset.section='two';a.doc.querySelector('article').innerHTML='<p>선택한 문장입니다.</p>';}
    const count=a.spoken.length;a.play();assert.equal(a.spoken.length,count);assert.ok(a.button('소리내어 읽기'));assert.equal(a.notices.length,1);
  }
});
test('selection callbacks cannot advance after the selected DOM is replaced during playback',()=>{
  const a=fixture(),nodes=[...a.doc.querySelectorAll('p')].map(p=>p.firstChild);a.player.openSelection(a.selectRange(nodes[1],0,nodes[2],nodes[2].data.length));const old=a.spoken.at(-1);a.doc.querySelector('main').innerHTML='<p>다른 내용입니다.</p>';
  const count=a.spoken.length;old.onend();assert.equal(a.spoken.length,count);assert.ok(a.button('소리내어 읽기'));assert.equal(a.notices.length,1);
});
test('closing selection mode restores ordinary document reading and retains shared speed settings',()=>{
  const a=fixture(),node=a.doc.querySelectorAll('p')[2].firstChild;a.player.openSelection(a.selectRange(node,0));a.clickButton('정지');a.clickButton('읽는 속도');a.play();assert.equal(a.spoken.at(-1).rate,1.25);a.player.close();a.player.toggle();
  assert.equal(a.ui.querySelector('.mstts-player').dataset.ttsScope,'document');a.reader.scrollTop=0;a.play();assert.equal(a.spoken.at(-1).text,'첫 번째 문장입니다.');assert.equal(a.spoken.at(-1).rate,1.25);
});
test('unresolvable, hidden, stale-chapter or non-readable selections never fall back to full document speech',()=>{
  for(const kind of ['missing','hidden','chapter','skipped']){
    const a=fixture({html:'<html><body><main><article id="reader-content" data-section="one"><p>읽을 본문입니다.</p><pre>읽지 않는 코드입니다.</pre></article></main></body></html>'}),node=a.doc.querySelector(kind==='skipped'?'pre':'p').firstChild,anchor=a.selectRange(node,0);
    if(kind==='missing')anchor.quote='없는 글입니다.';else if(kind==='hidden')a.reader.host.hidden=true;else if(kind==='chapter')anchor.section='other';
    assert.equal(a.player.openSelection(anchor),false,kind);assert.equal(a.spoken.length,0);
  }
});
test('an explicitly selected single letter is readable without including its neighbors',()=>{
  const a=fixture(),node=a.doc.querySelector('p').firstChild;assert.equal(a.player.openSelection(a.selectRange(node,0,node,1)),true);assert.equal(a.spoken.at(-1).text,'첫');const count=a.spoken.length;a.spoken.at(-1).onend();assert.equal(a.spoken.length,count);
});
test('an explicit selection can read a document title outside main without reading the surrounding document',()=>{
  const a=fixture({html:'<html><body><header><h1>문서 제목입니다.</h1></header><main><p>선택하지 않은 본문입니다.</p></main></body></html>'}),node=a.doc.querySelector('h1').firstChild;
  assert.equal(a.player.openSelection(a.selectRange(node,0)),true);assert.equal(a.spoken.at(-1).text,'문서 제목입니다.');const count=a.spoken.length;a.spoken.at(-1).onend();assert.equal(a.spoken.length,count);
  a.player.close();a.player.toggle();a.play();assert.equal(a.spoken.at(-1).text,'선택하지 않은 본문입니다.');
});
test('selection reading opens a closed player and releases a native pause before immediate speech',()=>{
  const a=fixture(),node=a.doc.querySelectorAll('p')[1].firstChild;a.player.close();a.engine.paused=true;
  assert.equal(a.player.openSelection(a.selectRange(node,0)),true);assert.equal(a.ui.querySelectorAll('.mstts-player').length,1);assert.equal(a.spoken.length,1);assert.equal(a.spoken[0].text,'두 번째 문장입니다.');assert.equal(a.engine.paused,false);assert.equal(a.resumes,1);assert.ok(a.button('일시정지'));
});
test('the ordinary TTS button remains ready without autoplay even when text is selected',()=>{
  const a=fixture(),node=a.doc.querySelectorAll('p')[1].firstChild;a.selectRange(node,0);a.player.close();a.player.toggle();
  assert.equal(a.spoken.length,0);assert.equal(a.ui.querySelector('.mstts-player').dataset.ttsScope,'document');assert.ok(a.button('소리내어 읽기'));
});
test('failed selection autoplay stays retryable within its range without automatic retries',()=>{
  for(const failure of ['constructor','speak','start']){
    const a=fixture(),node=a.doc.querySelectorAll('p')[1].firstChild,speak=a.engine.speak;
    if(failure==='constructor')a.win.failUtterance=true;else if(failure==='speak')a.engine.speak=()=>{throw Error('Audio unavailable');};
    assert.equal(a.player.openSelection(a.selectRange(node,0)),true);if(failure==='start')a.advance(8000);
    assert.ok(a.button('소리내어 읽기'));assert.equal(a.notices.length,1);const before=a.spoken.length;a.advance(20000);assert.equal(a.spoken.length,before);
    a.win.failUtterance=false;a.engine.speak=speak;a.play();assert.equal(a.spoken.length,before+1);assert.equal(a.spoken.at(-1).text,'두 번째 문장입니다.');assert.ok(a.button('일시정지'));
  }
});
test('PPTX slides, PDF text layers, HWP/DjVu pages and br-separated lines highlight only the active sentence',()=>{
  const slideHtml='<html><body><main data-tts-root><article class="wm-doc" data-office-slides><section class="office-slide" id="office-slide-1"><svg viewBox="0 0 960 540">'
    +'<g transform="translate(48 28)"><foreignObject x="8" y="4" width="620" height="32"><span data-office-text style="display:inline-block">질문을 클래스별로 구분하여 텍스트모델을 만들어 봅시다.</span></foreignObject></g>'
    +'<g transform="translate(48 92)"><foreignObject x="8" y="6" width="140" height="24"><span data-office-text style="display:inline-block">클래스명</span></foreignObject></g>'
    +'<g transform="translate(220 92)"><foreignObject x="8" y="6" width="160" height="24"><span data-office-text style="display:inline-block">질문 </span></foreignObject><foreignObject x="68" y="6" width="120" height="24"><span data-office-text style="display:inline-block">(5개 이상)</span></foreignObject></g>'
    +'<g transform="translate(48 140)"><foreignObject x="8" y="20" width="140" height="24"><span data-office-text style="display:inline-block">어린 시절</span></foreignObject></g>'
    +'<g transform="translate(220 140)"><foreignObject x="8" y="6" width="260" height="22"><span data-office-text style="display:inline-block">어린 시절은 어땠나요?</span></foreignObject><foreignObject x="8" y="30" width="300" height="22"><span data-office-text style="display:inline-block">어릴 적은 어떤 시간을 보냈나요?</span></foreignObject></g>'
    +'</svg></section></article></main></body></html>';
  const a=fixture({paint:true,html:slideHtml});
  const spans=[...a.doc.querySelectorAll('[data-office-text]')];
  spans.forEach((span,i)=>{span.getBoundingClientRect=()=>({left:40,top:80+i*28,bottom:102+i*28,width:180,height:22});});
  const measuredNodes=[];
  const origRange=a.doc.createRange;
  a.doc.createRange=()=>{
    const r=origRange();
    r.getClientRects=()=>{
      measuredNodes.push({start:r.startContainer,end:r.endContainer});
      const idx=spans.findIndex(s=>s.firstChild===r.startContainer);
      return idx>=0?[{left:40,top:80+idx*28,width:120,height:20}]:[];
    };
    return r;
  };
  a.play();
  const expected=['질문을 클래스별로 구분하여 텍스트모델을 만들어 봅시다.','클래스명','질문 (다섯 개 이상)','어린 시절','어린 시절은 어땠나요?','어릴 적은 어떤 시간을 보냈나요?'];
  assert.equal(a.ui.querySelector('.mstts-count').textContent,'1/'+expected.length);
  for(let i=0;i<expected.length;i++){
    if(i>0)a.clickButton('다음 문장');
    assert.equal(a.spoken.at(-1).text,expected[i]);
    const boxes=a.doc.querySelectorAll('[data-librememo-tts-paint] > div');
    assert.equal(boxes.length,expected[i]==='질문 (다섯 개 이상)'?2:1);
    assert.ok(measuredNodes.every(m=>m.start===m.end&&m.start.nodeType===3));
  }
  a.player.dispose();

  const otherHtml='<html><body><main data-tts-root>'
    +'<div class="textLayer"><span data-pdf-text style="top:10%;left:8%">첫째 줄 문장입니다.</span><span data-pdf-text style="top:18%;left:8%">둘째 줄 제목</span><span data-pdf-text style="top:26%;left:8%">셋째 줄 문장입니다.</span></div>'
    +'<section class="office-page"><svg><foreignObject><p data-office-text class="rhwp-text"><span>한글 </span><span>첫 문장입니다.\n</span></p></foreignObject><foreignObject><p data-office-text class="rhwp-text"><span>한글 둘째 문장입니다.\n</span></p></foreignObject></svg></section>'
    +'<section data-djvu-page><svg><foreignObject><p data-office-text class="djvu-text">스캔 </p></foreignObject><foreignObject><p data-office-text class="djvu-text">문장입니다.\n</p></foreignObject></svg></section>'
    +'<p>자막 첫째 줄입니다.<br>자막 둘째 줄입니다.</p>'
    +'<svg><text id="native-label">Native <tspan>diagram label.</tspan></text></svg>'
    +'</main></body></html>';
  const b=fixture({paint:true,html:otherHtml});
  [...b.doc.querySelectorAll('[data-pdf-text],.rhwp-text,.djvu-text,p,text')].forEach((el,i)=>{el.getBoundingClientRect=()=>({left:20,top:80+i*24,bottom:100+i*24,width:140,height:20});});
  b.play();
  const otherExpected=['첫째 줄 문장입니다.','둘째 줄 제목','셋째 줄 문장입니다.','한글 첫 문장입니다.','한글 둘째 문장입니다.','스캔 문장입니다.','자막 첫째 줄입니다.','자막 둘째 줄입니다.','Native diagram label.'];
  for(let i=0;i<otherExpected.length;i++){
    if(i>0)b.clickButton('다음 문장');
    assert.equal(b.spoken.at(-1).text,otherExpected[i]);
  }
  b.player.dispose();
});

test('paused Play after scrolling starts from the topmost visible line instead of skipping to the second line',()=>{
  const lines=Array.from({length:20},(_,i)=>`<p id="line-${i}">줄 ${i} 문장입니다.</p>`).join('');
  const a=fixture({html:`<html><body><main>${lines}</main></body></html>`});
  const nodes=[...a.doc.querySelectorAll('main p')];
  const rectFor=i=>({left:24,top:6+i*28-a.reader.scrollTop,bottom:30+i*28-a.reader.scrollTop,width:320,height:24});
  nodes.forEach((p,i)=>{p.getBoundingClientRect=()=>rectFor(i);});
  const origRange=a.doc.createRange;
  a.doc.createRange=()=>{
    const r=origRange();
    r.getClientRects=()=>{
      const idx=nodes.findIndex(p=>p.firstChild===r.startContainer);
      return idx>=0?[rectFor(idx)]:[];
    };
    return r;
  };
  a.play();
  assert.equal(a.spoken.at(-1).text,'줄 0 문장입니다.');
  assert.equal(a.reader.scrollTop,0);

  // Scroll so line 5 sits right at the very top of the viewport (top: 6px, bottom: 30px)
  // while line 4 is scrolled off above (top: -22px, bottom: 2px) and line 6 is the 2nd line (top: 34px).
  a.pause();
  a.reader.scrollTop=140;
  a.play();
  assert.equal(a.spoken.at(-1).text,'줄 5 문장입니다.');
  assert.equal(a.reader.scrollTop,140);

  // Even when the top line is slightly clipped at the top edge (top: -4px, bottom: 20px -> 83% visible),
  // it is still read as the topmost visible line without yanking scrollTop.
  a.pause();
  a.reader.scrollTop=150;
  a.play();
  assert.equal(a.spoken.at(-1).text,'줄 5 문장입니다.');
  assert.equal(a.reader.scrollTop,150);

  // Once line 5 is mostly scrolled off above (top: -18px, bottom: 6px -> <25% visible),
  // line 6 (top: 10px, bottom: 34px) becomes the topmost visible line.
  a.pause();
  a.reader.scrollTop=164;
  a.play();
  assert.equal(a.spoken.at(-1).text,'줄 6 문장입니다.');
  assert.equal(a.reader.scrollTop,164);
  a.player.dispose();
});

test('paused Play inside a partially scrolled multi-sentence paragraph starts from the topmost visible sentence',()=>{
  const sentences=Array.from({length:8},(_,i)=>`문단 안 ${i}번째 문장입니다.`);
  const a=fixture({html:`<html><body><main><p id="multi">${sentences.join(' ')}</p></main></body></html>`});
  const p=a.doc.querySelector('#multi'),textNode=p.firstChild;
  p.getBoundingClientRect=()=>({left:24,top:4-a.reader.scrollTop,bottom:4+8*28-a.reader.scrollTop,width:400,height:8*28});
  const starts=sentences.map((_,i)=>textNode.data.indexOf(`문단 안 ${i}번째`));
  const origRange=a.doc.createRange;
  a.doc.createRange=()=>{
    const r=origRange();
    r.getClientRects=()=>{
      if(r.startContainer!==textNode)return [];
      let lineIdx=0;
      for(let i=0;i<starts.length;i++)if(r.startOffset>=starts[i])lineIdx=i;
      const top=4+lineIdx*28-a.reader.scrollTop;
      return [{left:24,top,bottom:top+24,width:320,height:24}];
    };
    return r;
  };
  a.play();
  assert.equal(a.spoken.at(-1).text,'문단 안 0번째 문장입니다.');
  a.pause();
  // Scroll 3 lines down so sentences 0..2 are above top (bottom <= 0) and sentence 3 is at top: 4..28.
  a.reader.scrollTop=84;
  a.play();
  assert.equal(a.spoken.at(-1).text,'문단 안 세 번째 문장입니다.');
  assert.equal(a.reader.scrollTop,84);
  a.player.dispose();
});

test('playback keeps user scroll through the second-to-last visible line and scrolls once reaching the bottommost line for the TTS toolbar',()=>{
  const lines=Array.from({length:34},(_,i)=>`<p>줄 ${i} 본문입니다.</p>`).join('');
  const a=fixture({html:`<html><body><main>${lines}</main></body></html>`});
  const nodes=[...a.doc.querySelectorAll('main p')];
  const rectFor=i=>({left:24,top:8+i*28-a.reader.scrollTop,bottom:32+i*28-a.reader.scrollTop,width:320,height:24});
  nodes.forEach((p,i)=>{p.getBoundingClientRect=()=>rectFor(i);});
  const origRange=a.doc.createRange;
  a.doc.createRange=()=>{
    const r=origRange();
    r.getClientRects=()=>{
      const idx=nodes.findIndex(p=>p.firstChild===r.startContainer);
      return idx>=0?[rectFor(idx)]:[];
    };
    return r;
  };
  // User positions scrollTop at 112: line 4 is at y=8..32, line 23 is at y=540..564 (2nd-to-last visible line),
  // and line 24 is at y=568..592 (bottommost visible line inside 0..600, reserved for TTS toolbar).
  a.reader.scrollTop=112;
  a.play();
  assert.equal(a.spoken.at(-1).text,'줄 4 본문입니다.');
  assert.equal(a.reader.scrollTop,112);

  for(let i=5;i<=24;i++){
    // Simulate user nudging scroll slightly mid-playback: at scrollTop=140, line 24 is y=540..564 (2nd-to-last)
    // and line 25 is y=568..592 (bottommost visible line).
    if(i===12)a.reader.scrollTop=140;
    const expectedScroll=a.reader.scrollTop;
    a.spoken.at(-1).onend();
    assert.equal(a.spoken.at(-1).text,`줄 ${i} 본문입니다.`);
    assert.equal(a.reader.scrollTop,expectedScroll,`line ${i} up to 2nd-to-last must not force scroll`);
  }
  // Once line 24 (the 2nd-to-last visible line) finishes and TTS advances to line 25 (the bottommost visible line,
  // y=568..592 inside 0..600), it scrolls immediately so the bottom line stays free for the TTS toolbar.
  assert.ok(rectFor(25).bottom<=600,'line 25 was the bottommost visible line before advancing');
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'줄 25 본문입니다.');
  assert.ok(a.reader.scrollTop>500,'advancing onto the bottommost visible line scrolls immediately');
  const settled=a.reader.scrollTop;
  assert.ok(rectFor(25).top>=0&&rectFor(25).bottom<=60);

  // Subsequent visible lines on the new screen keep the new scrollTop untouched.
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'줄 26 본문입니다.');
  assert.equal(a.reader.scrollTop,settled);

  // Flush bottom alignment (scrollTop=132: line 24 at y=548..572 is 2nd-to-last, line 25 at y=576..600 is last)
  // also reads line 24 without scrolling and scrolls right when advancing to line 25.
  a.pause();
  a.reader.scrollTop=132;
  a.play();
  assert.equal(a.spoken.at(-1).text,'줄 4 본문입니다.');
  for(let i=5;i<=24;i++){
    a.spoken.at(-1).onend();
    assert.equal(a.spoken.at(-1).text,`줄 ${i} 본문입니다.`);
    assert.equal(a.reader.scrollTop,132,`flush alignment line ${i} stays at user scroll`);
  }
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'줄 25 본문입니다.');
  assert.ok(a.reader.scrollTop>500,'flush bottommost line scrolls immediately after 2nd-to-last line');
  a.player.dispose();
});

test('bottom toolbar line reserve scales with zoom so zoomed playback still moves right after the second-to-last line',()=>{
  const lines=Array.from({length:20},(_,i)=>`<p>확대 줄 ${i} 문장입니다.</p>`).join('');
  const a=fixture({html:`<html><body><main>${lines}</main></body></html>`});
  a.reader.zoom=2;
  const nodes=[...a.doc.querySelectorAll('main p')];
  // Unzoomed line height 24px, stride 28px -> zoomed height 48px, stride 56px in 600px viewport.
  const rawRect=i=>({left:12,top:(8+i*56-a.reader.scrollTop)/2,bottom:(56+i*56-a.reader.scrollTop)/2,width:200,height:24});
  nodes.forEach((p,i)=>{p.getBoundingClientRect=()=>rawRect(i);});
  const origRange=a.doc.createRange;
  a.doc.createRange=()=>{
    const r=origRange();
    r.getClientRects=()=>{
      const idx=nodes.findIndex(p=>p.firstChild===r.startContainer);
      return idx>=0?[rawRect(idx)]:[];
    };
    return r;
  };
  // At scrollTop=0: line 0 is y=8..56, line 8 is y=456..504 (2nd-to-last visible line),
  // and line 9 is y=512..560 (last full visible line, since line 10 at y=568..616 is cut off past 600).
  a.play();
  assert.equal(a.spoken.at(-1).text,'확대 줄 0 문장입니다.');
  for(let i=1;i<=8;i++){
    a.spoken.at(-1).onend();
    assert.equal(a.spoken.at(-1).text,`확대 줄 ${i} 문장입니다.`);
    assert.equal(a.reader.scrollTop,0,`zoomed line ${i} up to 2nd-to-last stays at 0`);
  }
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'확대 줄 9 문장입니다.');
  assert.ok(a.reader.scrollTop>400,'zoomed bottommost full line scrolls immediately after 2nd-to-last line');
  a.player.dispose();
});

test('a sentence in a box that scrolls by itself is first brought into sight there, except in page-by-page reading',()=>{
  for(const active of [false,true]){
    const a=fixture(),second=a.doc.querySelectorAll('main p')[1],shown=[];
    Object.assign(a.reader,{innerBox:node=>second.contains(node)?second:null,revealNestedScroll:range=>shown.push(range.startContainer.data),pager:{active,top:0,end:2000,win:{innerHeight:600},next:()=>true,go(){}}});
    a.play();a.spoken.at(-1).onend();a.spoken.at(-1).onend();assert.equal(a.spoken.length,3);
    assert.deepEqual(shown,active?[]:['두 번째 문장입니다.']);a.player.dispose();
  }
});
test('paged reading keeps the last row of a page free too and moves on after the second-to-last row',()=>{
  const lines=Array.from({length:40},(_,i)=>`<p>쪽 줄 ${i} 본문입니다.</p>`).join('');
  const a=fixture({html:`<html><body><main>${lines}</main></body></html>`});
  const nodes=[...a.doc.querySelectorAll('main p')];
  // 28px rows in a 600px view; with scrollTop=4 row i sits at y=4+28i..28+28i.
  const rectFor=i=>({left:24,top:8+i*28-a.reader.scrollTop,bottom:32+i*28-a.reader.scrollTop,width:320,height:24});
  nodes.forEach((p,i)=>{p.getBoundingClientRect=()=>rectFor(i);});
  const origRange=a.doc.createRange;
  a.doc.createRange=()=>{
    const r=origRange();
    r.getClientRects=()=>{
      const idx=nodes.findIndex(p=>p.firstChild===r.startContainer);
      return idx>=0?[rectFor(idx)]:[];
    };
    return r;
  };
  // A page may reach down to 600-32=568. It ends at the top of the row crossing that limit,
  // or earlier where the next chapter starts (shortEnd), and a mask hides what follows.
  const pager={active:true,moves:[],turns:0,shortEnd:null,win:{innerHeight:600},
    get top(){return a.reader.scrollTop;},
    get end(){if(this.shortEnd!==null)return this.shortEnd;const cut=nodes.map((_,i)=>rectFor(i)).find(r=>r.top<568&&r.bottom>568);return cut?cut.top:568;},
    go(y){this.moves.push(y);a.reader.scrollTop=y;},
    next(){this.turns++;this.go(this.top+Math.max(this.end-24,40));return true;}};
  a.reader.pager=pager;
  a.doc.getElementById=id=>id==='librememo-page-bottom'?{getBoundingClientRect:()=>({top:pager.end,bottom:600,height:600-pager.end})}:null;

  // scrollTop=4: row 20 (y=564..588) crosses the limit, so the page ends at y=564.
  // Row 19 (y=536..560) is its last row and row 18 (y=508..532) the second-to-last.
  a.reader.scrollTop=4;
  assert.equal(pager.end,564);
  a.play();
  assert.equal(a.spoken.at(-1).text,'쪽 줄 0 본문입니다.');
  for(let i=1;i<=18;i++){
    a.spoken.at(-1).onend();
    assert.equal(a.spoken.at(-1).text,`쪽 줄 ${i} 본문입니다.`);
    assert.equal(pager.moves.length,0,`row ${i} up to the second-to-last row of the page must not move the page`);
  }
  assert.ok(rectFor(19).bottom<=pager.end,'row 19 was still the last visible row of the page');
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'쪽 줄 19 본문입니다.');
  assert.equal(pager.moves.length,1,'reaching the last row of the page moves on before it is read');
  assert.equal(pager.turns,0,'the row is carried to the top of the next view, not skipped by a whole-page turn');
  assert.ok(rectFor(19).top>=0&&rectFor(19).bottom<=60,'the unread last row opens the next view');

  // The last page of a chapter stops well short of the limit: the empty space under its last
  // row is the margin, so that row is read where it is and the next chapter turns the page.
  a.pause();
  pager.moves.length=0;a.reader.scrollTop=4;pager.shortEnd=284;
  a.play();
  assert.equal(a.spoken.at(-1).text,'쪽 줄 0 본문입니다.');
  for(let i=1;i<=9;i++){
    a.spoken.at(-1).onend();
    assert.equal(a.spoken.at(-1).text,`쪽 줄 ${i} 본문입니다.`);
    assert.equal(pager.moves.length,0,`row ${i} of a short page must not move the page`);
  }
  assert.ok(rectFor(9).bottom<=284&&rectFor(10).top>=284,'row 9 was the last row of the short page');
  pager.shortEnd=null;
  a.player.dispose();
});

// ── Stopping a network voice (user, 2026-12-11: 「두세 번 눌러야 pause가 되는 때도 있음」) ──
// A reader presses ⏸ when a sentence has just ended — while the next one's audio is being fetched.
test('a network voice: ⏸ pressed between two sentences leaves the next sentence unheard, and ▶ reads it',()=>{
  const a=fixture({network:true,voices:[GOOGLE_KO]});a.play();
  assert.equal(a.spoken.at(-1).voice,GOOGLE_KO);
  assert.equal(a.net.fetched(),'첫 번째 문장입니다.');a.net.finish();
  assert.equal(a.net.fetching,'두 번째 문장입니다.');
  a.pause();assert.ok(a.button('소리내어 읽기'));
  a.net.fetched();
  assert.equal(a.net.sounding,null,'the sentence that was being fetched must not sound after ⏸');
  a.net.finish();
  assert.deepEqual(a.net.heard,['첫 번째 문장입니다.']);assert.equal(a.net.flushes.length,1);
  a.play();
  assert.equal(a.net.fetched(),'두 번째 문장입니다.','▶ reads the paused sentence from its start');
  assert.equal(a.net.sounding,'두 번째 문장입니다.');
  a.net.finish();assert.equal(a.net.fetching,'세 번째 문장입니다.');
  a.player.dispose();
});
test('a network voice: ▶ pressed right after ⏸ is not queued behind the silent flush',()=>{
  const a=fixture({network:true,voices:[GOOGLE_KO]});a.play();a.net.fetched();a.net.finish();
  a.pause();a.play();
  assert.equal(a.net.fetched(),'두 번째 문장입니다.');
  assert.equal(a.net.sounding,'두 번째 문장입니다.','a quick pause and play must end up playing');
  a.net.finish();assert.equal(a.net.fetching,'세 번째 문장입니다.');
  assert.deepEqual(a.net.heard,['첫 번째 문장입니다.','두 번째 문장입니다.']);
  a.player.dispose();
});
test('a network voice: ⏹ and ✕ between two sentences are silent, ⏭ reads the sentence after the skipped one',()=>{
  for(const label of ['정지','플레이어 닫기']){
    const a=fixture({network:true,voices:[GOOGLE_KO]});a.play();a.net.fetched();a.net.finish();
    a.clickButton(label);a.net.fetched();
    assert.equal(a.net.sounding,null,label+' between two sentences must be silent');
    a.net.finish();assert.deepEqual(a.net.heard,['첫 번째 문장입니다.']);
    a.player.dispose();
  }
  const a=fixture({network:true,voices:[GOOGLE_KO]});a.play();a.net.fetched();a.net.finish();
  a.clickButton('다음 문장');
  assert.equal(a.net.fetched(),'세 번째 문장입니다.');assert.equal(a.net.sounding,'세 번째 문장입니다.');
  assert.deepEqual(a.net.heard,['첫 번째 문장입니다.','세 번째 문장입니다.']);
  a.player.dispose();
});
test('a pause in mid-sentence needs no flush, and a local voice never gets one',()=>{
  const a=fixture({network:true,voices:[GOOGLE_KO]});a.play();a.net.fetched();
  assert.equal(a.net.sounding,'첫 번째 문장입니다.');
  a.pause();
  assert.equal(a.net.sounding,null,'a cancel after the audio started is obeyed');assert.equal(a.net.flushes.length,0);
  a.player.dispose();
  const b=fixture({network:true,voices:[LOCAL_KO]});b.play();
  assert.equal(b.spoken.at(-1).voice,LOCAL_KO);
  b.net.fetched();b.net.finish();b.pause();
  assert.equal(b.net.flushes.length,0,'a voice that obeys cancel() is stopped by cancel() alone');
  b.player.dispose();
});

// ── The page changes under a running read (user, 2026-12-11: 「읽는 부분이 화면과 맞지 않는 현상」) ──
const FOLDS='<html><head></head><body><main><p>첫 문단입니다.</p><details id="closed"><summary>접힌 풀이의 제목입니다.</summary><p>접혀서 보이지 않는 풀이입니다.</p><details open><summary>안쪽 제목입니다.</summary><p>안쪽 풀이입니다.</p></details></details><details id="opened" open><summary>펼친 풀이의 제목입니다.</summary><p>펼쳐서 보이는 풀이입니다.</p></details><p>마지막 문단입니다.</p></main></body></html>';
function readToEnd(a,limit=12){
  const read=[a.spoken.at(-1).text];
  for(let i=0;i<limit;i++){const before=a.spoken.length;a.spoken.at(-1).onend();if(a.spoken.length===before)break;read.push(a.spoken.at(-1).text);}
  return read;
}
// What the highlight covers, read back from the live text nodes it names.
function painted(a){
  const range=a.paints.get('mstts')?.range;if(!range)return null;
  const nodes=textIndex(a.doc).nodes.map(n=>n.node),from=nodes.indexOf(range.startContainer),to=nodes.indexOf(range.endContainer);
  if(from<0||to<0||range.startOffset>range.startContainer.data.length||range.endOffset>range.endContainer.data.length)return 'not in the page';
  return nodes.slice(from,to+1).map((node,i,list)=>node.data.slice(i?0:range.startOffset,i===list.length-1?range.endOffset:undefined)).join('');
}
test('text folded away in a <details> is not read — not even from a summary nested inside it; its own summary is',()=>{
  const a=fixture({gap:120,html:FOLDS});a.play();
  assert.deepEqual(readToEnd(a),['첫 문단입니다.','접힌 풀이의 제목입니다.','펼친 풀이의 제목입니다.','펼쳐서 보이는 풀이입니다.','마지막 문단입니다.']);
  a.player.dispose();
});
test('folding the section being read drops its highlight and reads on with what is still on screen',()=>{
  const a=fixture({gap:120,paint:true,html:FOLDS});a.play();
  for(const expected of ['접힌 풀이의 제목입니다.','펼친 풀이의 제목입니다.','펼쳐서 보이는 풀이입니다.']){a.spoken.at(-1).onend();assert.equal(a.spoken.at(-1).text,expected);}
  assert.equal(painted(a),'펼쳐서 보이는 풀이입니다.');
  const opened=a.doc.querySelector('#opened');opened.removeAttribute('open');opened.dispatchEvent(new a.DomEvent('toggle',{bubbles:true}));
  assert.equal(a.paints.has('mstts'),false,'the folded sentence must not stay marked');
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'마지막 문단입니다.');assert.equal(painted(a),'마지막 문단입니다.');
  a.player.dispose();
});
test('a section opened ahead of the voice is read when the voice gets there',()=>{
  const a=fixture({gap:120,html:FOLDS});a.play();
  const closed=a.doc.querySelector('#closed');closed.setAttribute('open','');closed.dispatchEvent(new a.DomEvent('toggle',{bubbles:true}));
  assert.deepEqual(readToEnd(a),['첫 문단입니다.','접힌 풀이의 제목입니다.','접혀서 보이지 않는 풀이입니다.','안쪽 제목입니다.','안쪽 풀이입니다.','펼친 풀이의 제목입니다.','펼쳐서 보이는 풀이입니다.','마지막 문단입니다.']);
  a.player.dispose();
});
// The natural moment to open a folded section is while its title is being read.
test('a section opened under the title being read is read next, and ⏭ ⏮ count the page as it now stands',()=>{
  const open=a=>{const closed=a.doc.querySelector('#closed');closed.setAttribute('open','');closed.dispatchEvent(new a.DomEvent('toggle',{bubbles:true}));};
  const a=fixture({gap:120,paint:true,html:FOLDS});a.play();a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'접힌 풀이의 제목입니다.');
  open(a);
  assert.equal(painted(a),'접힌 풀이의 제목입니다.','the title being read stays marked');
  assert.match(a.ui.querySelector('.mstts-player').textContent,/2\/8/,'the opened text is counted at once');
  assert.deepEqual(readToEnd(a).slice(1),['접혀서 보이지 않는 풀이입니다.','안쪽 제목입니다.','안쪽 풀이입니다.','펼친 풀이의 제목입니다.','펼쳐서 보이는 풀이입니다.','마지막 문단입니다.']);
  a.player.dispose();
  const b=fixture({gap:120,html:FOLDS});b.play();b.spoken.at(-1).onend();open(b);
  b.clickButton('다음 문장');
  assert.equal(b.spoken.at(-1).text,'접혀서 보이지 않는 풀이입니다.','⏭ goes to the first sentence of the opened section');
  b.player.dispose();
  const c=fixture({gap:120,html:FOLDS});c.play();c.spoken.at(-1).onend();c.spoken.at(-1).onend();
  assert.equal(c.spoken.at(-1).text,'펼친 풀이의 제목입니다.');open(c);
  c.clickButton('이전 문장');
  assert.equal(c.spoken.at(-1).text,'안쪽 풀이입니다.','⏮ goes to the sentence that now stands before this one');
  c.player.dispose();
});
test('folding the section being read: ⏭ and ▶ after a pause go to the first sentence after the fold, not past it',()=>{
  const html='<html><head></head><body><main><p>앞의 문장입니다.</p><details id="d" open><summary>풀이의 제목입니다.</summary><p>풀이 안의 글입니다.</p></details><p>뒤의 첫 문장입니다.</p><p>뒤의 둘째 문장입니다.</p></main></body></html>';
  const fold=a=>{const d=a.doc.querySelector('#d');d.removeAttribute('open');d.dispatchEvent(new a.DomEvent('toggle',{bubbles:true}));};
  const a=fixture({gap:120,paint:true,html});a.play();a.spoken.at(-1).onend();a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'풀이 안의 글입니다.');
  fold(a);assert.equal(a.paints.has('mstts'),false,'the folded sentence must not stay marked');
  a.clickButton('다음 문장');
  assert.equal(a.spoken.at(-1).text,'뒤의 첫 문장입니다.');assert.match(a.ui.querySelector('.mstts-player').textContent,/3\/4/);
  a.player.dispose();
  const b=fixture({gap:120,paint:true,html});b.play();b.spoken.at(-1).onend();b.spoken.at(-1).onend();
  fold(b);b.clickButton('이전 문장');
  assert.equal(b.spoken.at(-1).text,'풀이의 제목입니다.','⏮ goes to the last sentence still on screen before the fold');
  b.player.dispose();
  const c=fixture({gap:120,paint:true,html});c.play();c.spoken.at(-1).onend();c.spoken.at(-1).onend();
  c.pause();fold(c);assert.equal(c.paints.has('mstts'),false,'a paused mark does not stay on folded text');
  c.play();
  assert.equal(c.spoken.at(-1).text,'뒤의 첫 문장입니다.');assert.equal(painted(c),'뒤의 첫 문장입니다.');
  c.player.dispose();
});
// A highlight or a search mark cuts a text node in three and wraps the middle; taking the mark
// off merges the pieces again. The words stay the same, the nodes the index names do not.
test('a mark wrapped into the paragraph being read keeps the voice and the highlight on the same words',()=>{
  const a=fixture({gap:120,paint:true,html:'<html><head></head><body><main><p>첫 번째 문장입니다. 두 번째 문장입니다. 세 번째 문장입니다. 네 번째 문장입니다.</p><p>다섯 번째 문장입니다.</p></main></body></html>'});
  a.play();assert.equal(painted(a),'첫 번째 문장입니다.');
  const index=textIndex(a.doc),at=index.text.indexOf('세 번째');
  const [mark]=wrapOffsets(a.doc,at,at+4,{'data-test-mark':''},'',index);
  assert.equal(a.doc.querySelector('p').childNodes.length,3,'the paragraph is now three nodes');
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'두 번째 문장입니다.');assert.equal(painted(a),'두 번째 문장입니다.');
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');assert.equal(painted(a),'세 번째 문장입니다.','a sentence that runs through the mark is marked whole');
  assert.match(a.ui.querySelector('.mstts-player').textContent,/3\/5/);
  // The mark comes off again, as the reader removes a highlight: the three nodes become one.
  mark.replaceWith(...mark.childNodes);a.doc.body.normalize();
  assert.equal(a.doc.querySelector('p').childNodes.length,1);
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'네 번째 문장입니다.');assert.equal(painted(a),'네 번째 문장입니다.');
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'다섯 번째 문장입니다.');assert.equal(painted(a),'다섯 번째 문장입니다.');
  assert.match(a.ui.querySelector('.mstts-player').textContent,/5\/5/);
  a.player.dispose();
});
test('a press on text inside a mark made after the read began jumps to that sentence',()=>{
  const a=fixture({gap:120,html:'<html><head></head><body><main><p>첫 번째 문장입니다. 두 번째 문장입니다. 세 번째 문장입니다.</p></main></body></html>'});
  a.play();
  const index=textIndex(a.doc),at=index.text.indexOf('세 번째');
  const [mark]=wrapOffsets(a.doc,at,at+4,{'data-test-mark':''},'',index);
  a.clickNode(mark.firstChild,1);
  assert.equal(a.spoken.at(-1).text,'세 번째 문장입니다.');
  a.player.dispose();
});
test('text rewritten or taken away ahead of the voice: the read goes on with the page as it is now',()=>{
  const a=fixture({gap:120,paint:true});a.play();
  const paragraphs=a.doc.querySelectorAll('main p');
  paragraphs[1].firstChild.data='고쳐 쓴 두 번째 문장입니다.';paragraphs[2].remove();a.geometry();
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'고쳐 쓴 두 번째 문장입니다.');assert.equal(painted(a),'고쳐 쓴 두 번째 문장입니다.');
  assert.match(a.ui.querySelector('.mstts-player').textContent,/2\/3/,'the sentences are counted as the page now has them');
  a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,'네 번째 문장입니다.');assert.equal(painted(a),'네 번째 문장입니다.');
  const count=a.spoken.length;a.spoken.at(-1).onend();
  assert.equal(a.spoken.length,count);assert.ok(a.button('소리내어 읽기'),'the read ends with the last sentence');
  a.player.dispose();
});
// A pause is for thinking about the sentence just heard: opening a folded section or making a
// highlight meanwhile must not send ▶ back to the top of the screen.
test('▶ after a pause reads the paused sentence where it stands now, when a section was opened or a mark made meanwhile',()=>{
  const a=fixture({gap:120,paint:true,html:FOLDS});a.play();
  for(const expected of ['접힌 풀이의 제목입니다.','펼친 풀이의 제목입니다.','펼쳐서 보이는 풀이입니다.','마지막 문단입니다.']){a.spoken.at(-1).onend();assert.equal(a.spoken.at(-1).text,expected);}
  a.pause();
  const closed=a.doc.querySelector('#closed');closed.setAttribute('open','');closed.dispatchEvent(new a.DomEvent('toggle',{bubbles:true}));
  a.play();
  assert.equal(a.spoken.at(-1).text,'마지막 문단입니다.','the paused sentence, not the first one on screen');assert.equal(painted(a),'마지막 문단입니다.');
  assert.match(a.ui.querySelector('.mstts-player').textContent,/8\/8/,'counted with the opened section');
  a.player.dispose();
  // A mark that begins right after a full stop adds a sentence break to the read text: the
  // words are the same, the sentence list is not.
  const b=fixture({gap:120,paint:true,html:'<html><head></head><body><main><p>가 문장입니다.</p><p>나 문장입니다.</p><p>다 문장입니다.라 문장입니다.</p><p>마 문장입니다.</p></main></body></html>'});
  b.play();b.spoken.at(-1).onend();b.spoken.at(-1).onend();
  assert.equal(b.spoken.at(-1).text,'다 문장입니다.라 문장입니다.');b.pause();
  const index=textIndex(b.doc),at=index.text.indexOf('라 문');
  wrapOffsets(b.doc,at,at+3,{'data-test-mark':''},'',index);
  b.play();
  assert.equal(b.spoken.at(-1).text,'다 문장입니다.','the paused sentence begins where it began');assert.equal(painted(b),'다 문장입니다.');
  assert.match(b.ui.querySelector('.mstts-player').textContent,/3\/5/);
  b.spoken.at(-1).onend();assert.equal(b.spoken.at(-1).text,'라 문장입니다.');
  b.player.dispose();
});
test('a chapter replaced under a running read is not read from the old list: the read stops at the sentence end',()=>{
  const a=fixture();a.play();
  a.doc.querySelector('main').innerHTML='<p>새 장의 문장입니다.</p><p>새 장의 둘째 문장입니다.</p>';a.geometry();
  const count=a.spoken.length;a.spoken.at(-1).onend();
  assert.equal(a.spoken.length,count,'nothing of the chapter that left the screen is read');
  assert.ok(a.button('소리내어 읽기'),'the player shows the stop');
  a.play();assert.equal(a.spoken.at(-1).text,'새 장의 문장입니다.');
  a.player.dispose();
});
// The sentence list used to stop at 4,000 sentences: further down, the sentence on screen was
// not in it, and ▶ read the first sentence of the document instead.
// Spoken text was cut at 1,000 characters, so a longer sentence was on the page in full while the
// voice dropped its tail. A formula's source is hidden text inside the sentence: a sentence boundary
// inside it (the space after a factorial's "!") made the next sentence read the whole formula again.
// One long formula is a few hundred characters of source and thousands of spoken ones: what was
// past 1,000 spoken characters was dropped too. It is now said in several utterances.
test('a sentence or a speech too long for one utterance is read in pieces; a formula is spoken once, where it begins',()=>{
  const clause='쉼표로 이어지는 마디가 하나 더 붙어서 문장이 계속 길어지고',long=Array(45).fill(clause).join(', ')+', 그래도 끝까지 읽어야 합니다.';
  assert.ok(long.length>1500,String(long.length));
  const katex=tex=>`<span class="katex"><span class="katex-mathml"><math><semantics><mrow></mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">shown</span></span>`;
  const a=fixture({gap:120,paint:true,html:`<html><head></head><body><main><p>첫 문단입니다.</p><p>${long}</p><p>계승은 ${katex('n! = n \\cdot (n-1)!')} 로 정의합니다.</p><p>합은 ${katex(Array.from({length:300},(_,i)=>`x_{${i+1}}`).join(' + '))} 입니다.</p><p>마지막 문단입니다.</p></main></body></html>`});a.play();
  const read=[a.spoken.at(-1).text],marks=[painted(a)];
  for(let i=0;i<80;i++){const before=a.spoken.length;a.spoken.at(-1).onend();if(a.spoken.length===before)break;read.push(a.spoken.at(-1).text);marks.push(painted(a));}
  assert.equal(read[0],'첫 문단입니다.');assert.equal(read.at(-1),'마지막 문단입니다.');
  const to=read.findIndex(text=>text.startsWith('계승은')),pieces=read.slice(1,to);
  assert.ok(pieces.length>=4,`the long sentence was read in ${pieces.length} piece(s)`);
  for(const piece of pieces)assert.ok(piece.length<=500,String(piece.length));
  for(const piece of pieces.slice(0,-1))assert.match(piece,/,$/,'a piece ends where a reader would pause');
  assert.equal(pieces.join(' '),long,'nothing dropped, nothing read twice');
  assert.deepEqual(marks.slice(1,to),pieces,'the highlight covers the piece being read');
  assert.ok(read[to].length>'계승은 '.length+5,read[to]);
  assert.equal(read[to+1],'로 정의합니다.','the sentence that begins inside the formula is not sounded');
  const said=read.slice(to+2,-2);
  assert.ok(said.length>=5,`the long formula was said in ${said.length} part(s)`);
  for(const part of said)assert.ok(part.length<=500,String(part.length));
  assert.match(said[0],/^합은 /);assert.ok(said.join(' ').length>2000,String(said.join(' ').length));
  for(const n of [1,77,150,233,300])assert.ok(new RegExp(`(^|\\D)${n}(\\D|$)`).test(said.join(' ')),`term ${n} is missing`);
  assert.ok(said.at(-1).includes('300'),said.at(-1).slice(-40));
  assert.deepEqual(read.slice(-2),['입니다.','마지막 문단입니다.']);
  a.player.dispose();
  // After a long speech said in parts, ⏸ and ▶ read the paused sentence again, under the same number.
  const b=fixture({gap:120,paint:true,html:`<html><head></head><body><main><p>첫 문단입니다.</p><p>합은 ${katex(Array.from({length:300},(_,i)=>`x_{${i+1}}`).join(' + '))} 입니다.</p><p>가 문단입니다.</p><p>나 문단입니다.</p><p>다 문단입니다.</p><p>라 문단입니다.</p><p>마 문단입니다.</p><p>바 문단입니다.</p><p>사 문단입니다.</p><p>아 문단입니다.</p></main></body></html>`});b.play();
  for(let i=0;i<40&&b.spoken.at(-1).text!=='가 문단입니다.';i++)b.spoken.at(-1).onend();
  assert.equal(b.spoken.at(-1).text,'가 문단입니다.');
  const counter=()=>b.ui.querySelector('.mstts-player').textContent.match(/\d+\/\d+/)[0],paused=counter();
  b.pause();b.play();
  assert.equal(b.spoken.at(-1).text,'가 문단입니다.','▶ reads the paused sentence');assert.equal(painted(b),'가 문단입니다.');assert.equal(counter(),paused);
  b.spoken.at(-1).onend();assert.equal(b.spoken.at(-1).text,'나 문단입니다.');
  // ⏮ over sentences that have nothing to say (the pieces inside the formula's source): it reads
  // the sentence before them. It used to bounce forward to where it came from.
  b.clickButton('이전 문장');assert.equal(b.spoken.at(-1).text,'가 문단입니다.');
  b.clickButton('이전 문장');assert.equal(b.spoken.at(-1).text,'입니다.');
  b.clickButton('이전 문장');assert.match(b.spoken.at(-1).text,/300$/,'the last part of the long speech: '+b.spoken.at(-1).text.slice(-30));
  b.clickButton('다음 문장');assert.equal(b.spoken.at(-1).text,'입니다.','⏭ still skips forward over them');
  // In the middle of the long speech: ▶ says the paused part again.
  b.player.dispose();
  const c=fixture({gap:120,paint:true,html:`<html><head></head><body><main><p>첫 문단입니다.</p><p>합은 ${katex(Array.from({length:300},(_,i)=>`x_{${i+1}}`).join(' + '))} 입니다.</p><p>가 문단입니다.</p></main></body></html>`});c.play();
  c.spoken.at(-1).onend();c.spoken.at(-1).onend();c.spoken.at(-1).onend();
  const part=c.spoken.at(-1).text;assert.ok(!part.startsWith('합은')&&/더하기/.test(part),part.slice(0,40));
  c.pause();c.play();
  assert.equal(c.spoken.at(-1).text,part,'▶ says the paused part of the long speech again');
  c.player.dispose();
});
// The parts of a long speech belong to the sentence being read, not to the list. A list made again
// under them (a section opened, a highlight painted) must not cost the parts still to be said:
// the read used to go on with the next SENTENCE, or to start the whole speech over.
// The parts of a long speech are words of the reading language they were made in. When another
// language is chosen while they are being said (⏸, the settings, ▶), the new voice cannot say
// them, and the same part number is another place in the new words: the speech is made again in
// the new language and said from its first part.
test('another reading language chosen in the middle of a long speech begins that speech again in the new language',()=>{
  const katex=tex=>`<span class="katex"><span class="katex-mathml"><math><semantics><mrow></mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">shown</span></span>`;
  const html=`<html><head></head><body><main><p>첫 문단입니다.</p><p>합은 ${katex(Array.from({length:300},(_,i)=>`x_{${i+1}}`).join(' + '))} 입니다.</p><p>가 문단입니다.</p></main></body></html>`;
  const voices=[{name:'Korean',lang:'ko-KR',voiceURI:'ko',localService:true},{name:'English',lang:'en-US',voiceURI:'en',localService:true}];
  const a=fixture({gap:120,paint:true,html,voices});
  // The settings panel as far as this page model goes: the selects the panel makes are kept, and
  // the one property of a select the panel reads that the model lacks is supplied.
  const made=[],create=a.ui.createElement.bind(a.ui);
  a.ui.createElement=(name,...rest)=>{const element=create(name,...rest);if(name==='select'){made.push(element);if(!('selectedOptions' in element))Object.defineProperty(element,'selectedOptions',{configurable:true,get(){return [...this.querySelectorAll('option')].filter(option=>option.selected);}});}return element;};
  const choose=language=>{
    made.length=0;a.clickButton('낭독 설정');
    const select=made[0];assert.ok(select,'the settings panel makes the language select first');
    Object.defineProperty(select,'value',{configurable:true,get:()=>language});
    select.dispatchEvent(new a.DomEvent('change'));
    a.clickButton('낭독 설정');
  };
  const counter=()=>a.ui.querySelector('.mstts-player').textContent.match(/\d+\/\d+/)[0];
  const numbers=parts=>parts.join(' ').match(/\d+/g).map(Number);
  a.play();a.spoken.at(-1).onend();a.spoken.at(-1).onend();
  const korean=a.spoken.at(-1).text,number=counter();
  assert.ok(/더하기/.test(korean)&&!korean.startsWith('합은'),'the second part, in Korean: '+korean.slice(0,30));
  assert.equal(a.spoken.at(-1).lang,'ko-KR');
  a.pause();choose('en');a.play();
  const english=[a.spoken.at(-1).text];
  assert.ok(/plus/.test(english[0])&&!/더하기/.test(english[0]),'the speech is said in the language now chosen: '+english[0].slice(0,40));
  assert.ok(english[0].startsWith('합은'),'…from its first part, so that none of it is stepped over: '+english[0].slice(0,30));
  assert.equal(a.spoken.at(-1).lang,'en-US','…by a voice of that language');
  assert.equal(counter(),number,'…under the same sentence number');
  for(let i=0;i<60;i++){a.spoken.at(-1).onend();if(a.spoken.at(-1).text==='입니다.')break;english.push(a.spoken.at(-1).text);}
  assert.ok(english.length>=5&&english.every(part=>part.length<=500&&!/더하기/.test(part)),'every part is in the new language and fits one utterance: '+english.map(part=>part.length).join(', '));
  assert.deepEqual(numbers(english),Array.from({length:300},(_,i)=>i+1),'every term is said once, in order');
  // The language left as it is: ⏸ ▶ says the paused part again, not the first one.
  a.clickButton('이전 문장');a.clickButton('이전 문장');
  const paused=a.spoken.at(-1).text;assert.ok(/plus/.test(paused)&&!paused.startsWith('합은'),paused.slice(0,30));
  a.pause();a.play();assert.equal(a.spoken.at(-1).text,paused,'with the language unchanged the paused part is said again');
  // Changed while the read runs: the part that is sounding ends, then the speech begins again in the new language.
  choose('ko');
  assert.equal(a.spoken.at(-1).text,paused,'choosing a language does not stop the voice');
  a.spoken.at(-1).onend();
  assert.ok(a.spoken.at(-1).text.startsWith('합은 x 1 더하기'),'after the part that was sounding, the speech begins again in the new language: '+a.spoken.at(-1).text.slice(0,30));
  assert.equal(a.spoken.at(-1).lang,'ko-KR');
  a.player.dispose();
});
test('a section opened or a highlight painted under a long speech loses none of its parts',()=>{
  const katex=tex=>`<span class="katex"><span class="katex-mathml"><math><semantics><mrow></mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">shown</span></span>`;
  const html=`<html><head></head><body><main><p>첫 문단입니다.</p><p>합은 ${katex(Array.from({length:300},(_,i)=>`x_{${i+1}}`).join(' + '))} 입니다.</p><p>가 문단입니다.</p><details id="d"><summary>풀이의 제목입니다.</summary><p>풀이입니다.</p></details><p>나 문단입니다.</p></main></body></html>`;
  const until=(a,last)=>{const read=[a.spoken.at(-1).text];for(let i=0;i<60&&read.at(-1)!==last;i++){a.spoken.at(-1).onend();read.push(a.spoken.at(-1).text);}return read;};
  const counter=a=>a.ui.querySelector('.mstts-player').textContent.match(/\d+\/\d+/)[0];
  const open=a=>{const d=a.doc.querySelector('#d');d.setAttribute('open','');d.dispatchEvent(new a.DomEvent('toggle',{bubbles:true}));};
  // Left alone: the whole speech, and a counter that stays on the sentence while its parts are said.
  const still=fixture({gap:120,paint:true,html});still.play();still.spoken.at(-1).onend();
  const first=counter(still),all=['첫 문단입니다.',...until(still,'가 문단입니다.')],parts=all.slice(1,-2);
  assert.ok(parts.length>=5&&all.at(-2)==='입니다.',JSON.stringify(all.map(text=>text.slice(0,12))));
  still.player.dispose();
  const counted=fixture({gap:120,paint:true,html});counted.play();counted.spoken.at(-1).onend();counted.spoken.at(-1).onend();counted.spoken.at(-1).onend();
  assert.equal(counted.spoken.at(-1).text,parts[2]);assert.equal(counter(counted),first,'the counter stays on the sentence');
  counted.player.dispose();
  // A section opened further down while the second part sounds.
  const a=fixture({gap:120,paint:true,html});a.play();a.spoken.at(-1).onend();a.spoken.at(-1).onend();
  assert.equal(a.spoken.at(-1).text,parts[1]);
  open(a);
  assert.deepEqual(until(a,'가 문단입니다.'),all.slice(2),'every part still to be said is said, once');
  a.player.dispose();
  // A highlight painted into the same paragraph while the second part sounds: its text nodes change.
  const b=fixture({gap:120,paint:true,html});b.play();b.spoken.at(-1).onend();b.spoken.at(-1).onend();
  const index=textIndex(b.doc),at=index.text.indexOf('합은');
  wrapOffsets(b.doc,at,at+2,{'data-test-mark':''},'',index);
  assert.deepEqual(until(b,'가 문단입니다.'),all.slice(2),'every part still to be said is said, once');
  assert.equal(painted(b),'가 문단입니다.');
  b.player.dispose();
  // Paused in the third part, a section opened meanwhile, ▶: the paused part again.
  const c=fixture({gap:120,paint:true,html});c.play();c.spoken.at(-1).onend();c.spoken.at(-1).onend();c.spoken.at(-1).onend();
  assert.equal(c.spoken.at(-1).text,parts[2]);
  c.pause();open(c);c.play();
  assert.equal(c.spoken.at(-1).text,parts[2],'▶ says the paused part again');
  // ⏭ ⏮ inside the speech go part by part, and out of it at either end.
  c.clickButton('다음 문장');assert.equal(c.spoken.at(-1).text,parts[3]);
  c.clickButton('이전 문장');assert.equal(c.spoken.at(-1).text,parts[2]);
  c.clickButton('이전 문장');c.clickButton('이전 문장');assert.equal(c.spoken.at(-1).text,parts[0]);
  c.clickButton('이전 문장');assert.equal(c.spoken.at(-1).text,'첫 문단입니다.');
  c.clickButton('다음 문장');assert.equal(c.spoken.at(-1).text,parts[0]);
  for(let i=1;i<parts.length;i++)c.clickButton('다음 문장');
  assert.equal(c.spoken.at(-1).text,parts.at(-1));
  c.clickButton('다음 문장');assert.equal(c.spoken.at(-1).text,'입니다.');
  c.player.dispose();
});
test('a long document is read from the sentence on screen, and counted to its end',()=>{
  const total=9000,at=8500;
  const a=fixture({gap:120,html:'<html><head></head><body><main>'+Array.from({length:total},(_,i)=>`<p>문장 ${i}입니다.</p>`).join('')+'</main></body></html>'});
  a.reader.scrollTop=at*120+100;   // paragraph `at` is the first one inside the view
  const began=Date.now();a.play();
  assert.equal(a.spoken.at(-1).text,`문장 ${at}입니다.`);
  assert.match(a.ui.querySelector('.mstts-player').textContent,new RegExp(`${at+1}/${total}(?!\\d)`));
  a.spoken.at(-1).onend();assert.equal(a.spoken.at(-1).text,`문장 ${at+1}입니다.`);
  assert.ok(Date.now()-began<5000,'starting far down a long document must not take seconds: '+(Date.now()-began)+'ms');
  a.player.dispose();
});
test('a formula that breaks off is read to its end instead of keeping the app busy for ever',async()=>{
  // The words of a formula, in a context with a time limit: a loop without an end cannot be stopped from inside.
  const source=await readFile(new URL('../public/src/read-aloud.js',import.meta.url),'utf8'),part=source.slice(source.indexOf('  var GREEK = {'),source.indexOf('  function verbalize('));
  const speak=tex=>vm.runInNewContext(part+';texSpeak('+JSON.stringify(tex)+',"ko")',{W:{}},{timeout:3000});
  assert.equal(speak('\\sqrt[3]{x}+1'),'3제곱근 x 더하기 1');
  for(const broken of ['x+\\sqrt[n','\\sqrt[n','a\\sqrt[','\\frac{','x^{','x_','\\sum_','\\begin{matrix','\\end','\\'])assert.equal(typeof speak(broken),'string',broken);
  const f=fixture({html:'<html><head></head><body><main><p>수식 <span class="katex"><math><annotation>x+\\sqrt[n</annotation></math></span> 입니다.</p></main></body></html>'});
  f.play();assert.match(f.spoken[0].text,/^수식 x 더하기 루트 .*n 입니다\.$/);
});
