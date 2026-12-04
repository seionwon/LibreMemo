import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadAloud} from '../public/src/read-aloud.js';
import {documentFor,NodeFilter,installDOM} from './dom.mjs';
import {textIndex,selectionAnchor,currentSection,serializeHTML} from '../public/src/document.js';

function fixture({gap=500,html,stored=[],voices=[],paint=false}={}){
  installDOM();
  const ui=documentFor('<html lang="ko"><head></head><body><div id="app"><div id="host"></div></div></body></html>');
  const doc=documentFor(html||'<html><head></head><body><main><p>첫 번째 문장입니다.</p><p>두 번째 문장입니다.</p><p>세 번째 문장입니다.</p><p>네 번째 문장입니다.</p></main></body></html>');
  const DomEvent=doc.defaultView.Event,spoken=[],settings=new Map(stored),timers=new Map(),notices=[];let selection={isCollapsed:true,rangeCount:0},point=null,cancels=0,resumes=0,time=0,timerId=0;
  const engine={paused:false,getVoices:()=>voices,speak:utterance=>spoken.push(utterance),cancel:()=>{cancels++;},resume:()=>{resumes++;engine.paused=false;}};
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
  function selectRange(startNode,startOffset,endNode=startNode,endOffset=endNode.data.length){
    const range=doc.createRange();range.setStart(startNode,startOffset);range.setEnd(endNode,endOffset);selection={isCollapsed:false,rangeCount:1,getRangeAt:()=>range};
    doc.dispatchEvent(new DomEvent('selectionchange'));const anchor=selectionAnchor(doc,range),section=currentSection(doc);return section?{...anchor,section}:anchor;
  }
  function advance(ms){time+=ms;for(const[id,timer]of [...timers])if(timer.at<=time){timers.delete(id);timer.fn();}}
  return {doc,ui,win,engine,reader,player,spoken,notices,settings,paints,play,pause,select,selectRange,clickText,geometry,button,clickButton,advance,get cancels(){return cancels;},get resumes(){return resumes;},get timers(){return timers.size;}};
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
