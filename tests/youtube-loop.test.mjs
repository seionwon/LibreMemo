import test from 'node:test';
import assert from 'node:assert/strict';
import {documentFor} from './dom.mjs';
import {
  YT_LOOP_MIN_SPAN,
  YT_LOOP_SEEK_COOLDOWN_MS,
  clearLoopState,
  evaluateLoopTick,
  formatLoopTime,
  hasValidLoopRange,
  loadSavedYtLoop,
  nudgeLoopPoint,
  parseLoopTime,
  saveYtLoop,
  setLoopMaxCount,
  setLoopPointA,
  setLoopPointB,
  shouldPauseLoopOnManualSeek,
  toggleLoopActive,
  updateLoopEndpoint,
} from '../public/src/youtube-loop.js';
import {YouTubePane,YOUTUBE_SHORTCUTS} from '../public/src/youtube-ui.js';
import {makeVideoNote,videoNotesHTML} from '../public/src/youtube-notes.js';

const videoId='M7lc1UVf-VE';

function memoryStorage(){
  const map=new Map();
  return {
    getItem:k=>map.has(k)?map.get(k):null,
    setItem:(k,v)=>map.set(k,String(v)),
    removeItem:k=>map.delete(k),
    _map:map,
  };
}

test('formatLoopTime and parseLoopTime handle seconds, mm:ss, h:mm:ss and 0.1s tenths',()=>{
  assert.equal(formatLoopTime(null),'--:--');
  assert.equal(formatLoopTime(0),'0:00');
  assert.equal(formatLoopTime(65),'1:05');
  assert.equal(formatLoopTime(65.5),'1:05.5');
  assert.equal(formatLoopTime(3723),'1:02:03');
  assert.equal(formatLoopTime(3723.4),'1:02:03.4');

  assert.equal(parseLoopTime('90'),90);
  assert.equal(parseLoopTime('90.5'),90.5);
  assert.equal(parseLoopTime('1:30'),90);
  assert.equal(parseLoopTime('1:30.5'),90.5);
  assert.equal(parseLoopTime('1:02:03.5'),3723.5);
  assert.equal(parseLoopTime('5:00',200),200,'clamps to duration');
  for(const bad of ['','-1','1:60','1:60:00','abc','1:2:3:4'])assert.equal(parseLoopTime(bad),null,bad);
});

test('A-B point setting handles normal order, reverse swap, solo B from 0:00 and minimum span',()=>{
  let s=clearLoopState();
  s=setLoopPointA(s,10,200);
  assert.deepEqual(s,{start:10,end:null,active:false,maxCount:0,completed:0});
  assert.equal(hasValidLoopRange(s),false);

  s=setLoopPointB(s,20,200);
  assert.deepEqual(s,{start:10,end:20,active:true,maxCount:0,completed:0});
  assert.equal(hasValidLoopRange(s),true);

  // Marking B before A swaps cleanly
  const swapped=setLoopPointB(setLoopPointA(clearLoopState(),40,200),15,200);
  assert.deepEqual(swapped,{start:15,end:40,active:true,maxCount:0,completed:0});

  // Pressing B alone loops [0, B] when B >= 0.5s
  const soloB=setLoopPointB(clearLoopState(),12.5,200);
  assert.deepEqual(soloB,{start:0,end:12.5,active:true,maxCount:0,completed:0});
  assert.equal(hasValidLoopRange(setLoopPointB(clearLoopState(),0.2,200)),false);

  // Minimum span enforced when A == B
  const same=setLoopPointB(setLoopPointA(clearLoopState(),10,200),10,200);
  assert.equal(same.start,10);assert.equal(same.end,10+YT_LOOP_MIN_SPAN);

  // Moving A past existing B clears B and disables active
  const movedA=setLoopPointA(s,25,200);
  assert.deepEqual(movedA,{start:25,end:null,active:false,maxCount:0,completed:0});
});

test('endpoint updates and ±0.5s nudges never invert A > B',()=>{
  let s=setLoopPointB(setLoopPointA(clearLoopState(),10,100),11,100);
  s=nudgeLoopPoint(s,'start',-0.5,100);assert.equal(s.start,9.5);
  s=nudgeLoopPoint(s,'start',5,100);assert.equal(s.start,10.5,'clamped to end - 0.5');
  s=nudgeLoopPoint(s,'end',-5,100);assert.equal(s.end,11,'clamped to start + 0.5');
  s=updateLoopEndpoint(s,'end',120,100);assert.equal(s.end,100,'clamped to duration');
});

test('evaluateLoopTick respects cooldown, handles infinite and finite repeat counts, and video end',()=>{
  let s=setLoopMaxCount(setLoopPointB(setLoopPointA(clearLoopState(),10,100),20,100),2);
  // Before B: no action
  let r=evaluateLoopTick(s,19.5,{nowMs:1000,lastSeekMs:0});
  assert.equal(r.action,'none');

  // Inside cooldown: ignored even if lagged getCurrentTime >= B
  r=evaluateLoopTick(s,20.1,{nowMs:100+YT_LOOP_SEEK_COOLDOWN_MS-50,lastSeekMs:100});
  assert.equal(r.action,'none');

  // Pass 1 reached -> seek_start
  r=evaluateLoopTick(s,20,{nowMs:2000,lastSeekMs:100});
  assert.equal(r.action,'seek_start');
  assert.equal(r.nextState.completed,1);assert.equal(r.nextState.active,true);

  // Pass 2 reached (at video end) -> complete
  r=evaluateLoopTick(r.nextState,0,{nowMs:2050,lastSeekMs:2000,ended:true});
  assert.equal(r.action,'complete');
  assert.equal(r.nextState.completed,2);assert.equal(r.nextState.active,false);

  // Toggling back on resets completed counter
  const resumed=toggleLoopActive(r.nextState);
  assert.equal(resumed.active,true);assert.equal(resumed.completed,0);
});

test('shouldPauseLoopOnManualSeek pauses only when seeking past B + 0.25s',()=>{
  const s=setLoopPointB(setLoopPointA(clearLoopState(),10,200),20,200);
  assert.equal(shouldPauseLoopOnManualSeek(s,5),false);
  assert.equal(shouldPauseLoopOnManualSeek(s,15),false);
  assert.equal(shouldPauseLoopOnManualSeek(s,20.2),false);
  assert.equal(shouldPauseLoopOnManualSeek(s,20.3),true);
  assert.equal(shouldPauseLoopOnManualSeek({...s,active:false},50),false);
});

test('per-video loop persistence saves A, B, maxCount and always reloads inactive',()=>{
  const storage=memoryStorage();
  const active=setLoopMaxCount(setLoopPointB(setLoopPointA(clearLoopState(),12.5,200),25,200),5);
  saveYtLoop(videoId,active,storage);
  assert.ok(storage._map.has('librememo-yt-loop-'+videoId));
  const reloaded=loadSavedYtLoop(videoId,storage);
  assert.deepEqual(reloaded,{start:12.5,end:25,active:false,maxCount:5,completed:0});
  saveYtLoop(videoId,clearLoopState(),storage);
  assert.equal(storage._map.has('librememo-yt-loop-'+videoId),false);
  assert.deepEqual(loadSavedYtLoop(videoId,storage),clearLoopState());
});

async function mountPane({duration=200,ready=true,savedStorage=memoryStorage()}={}){
  const note=makeVideoNote(videoId,83,'다시 들을 설명');
  const metadata={youtube:{videoId},annotations:[note],view:{}};
  const doc=documentFor('<html><body><article data-youtube-empty></article></body></html>');
  const hostDoc=documentFor('<html><body><div id="host"><div class="reader-viewport"></div></div></body></html>');
  const host=hostDoc.querySelector('#host'),viewport=host.querySelector('.reader-viewport');
  const calls=[],events=[];
  class Player{
    constructor(frame,options){this.events=options.events;this.time=0;this.state=5;}
    dispatch(state){this.state=state;this.events.onStateChange({data:state});}
    seekTo(time){calls.push(['seek',time]);this.time=time;}
    playVideo(){calls.push(['play']);this.dispatch(1);}
    pauseVideo(){calls.push(['pause']);this.dispatch(2);}
    getPlayerState(){return this.state;}
    getCurrentTime(){return this.time;}
    getDuration(){return duration;}
    setPlaybackRate(){}
    destroy(){}
  }
  const savedGlobals={
    window:globalThis.window,
    document:globalThis.document,
    location:globalThis.location,
    localStorage:globalThis.localStorage,
    MutationObserver:globalThis.MutationObserver,
  };
  let visibilityCb=null;
  globalThis.window={YT:{Player},innerHeight:900,addEventListener(){},removeEventListener(){}};
  globalThis.document=hostDoc;
  globalThis.location={origin:'https://example.org'};
  globalThis.localStorage=savedStorage;
  globalThis.MutationObserver=class{constructor(cb){visibilityCb=cb;}observe(){}disconnect(){}};
  let pane;
  try{
    pane=new YouTubePane(
      {host,reader:{doc,viewport,metadata,measure(){}}},
      {onTime:()=>events.push('save'),onEnded:()=>events.push('ended'),onNote:()=>events.push('note'),onChapters(){},onAttach(){},onNavigate(){},onBookmark(){}},
    );
    await new Promise(resolve=>setTimeout(resolve,0));
    if(ready)pane.player.events.onReady();
  }finally{
    for(const [k,v] of Object.entries(savedGlobals)){
      if(v===undefined)delete globalThis[k];else globalThis[k]=v;
    }
  }
  const cleanup=()=>{
    const oldDoc=globalThis.document,oldWin=globalThis.window;
    globalThis.document=hostDoc;globalThis.window={removeEventListener(){}};
    try{pane.dispose();}finally{
      if(oldDoc===undefined)delete globalThis.document;else globalThis.document=oldDoc;
      if(oldWin===undefined)delete globalThis.window;else globalThis.window=oldWin;
    }
  };
  return {pane,player:pane.player,calls,events,metadata,host,hostDoc,storage:savedStorage,triggerVisibility:()=>visibilityCb?.(),cleanup};
}

test('YouTubePane A-B loop popover, shortcuts, finite count, manual seek pause, tab hide and clean export',async()=>{
  const env=await mountPane({duration:200});
  const {pane,player,calls,events,host,metadata,cleanup}=env;
  const savedStorage=globalThis.localStorage;
  globalThis.localStorage=env.storage;
  try{
    // Scene note menu no longer contains the removed 10s repeat button
    assert.equal(pane.notes.querySelector('[data-scene-loop]'),null);
    assert.equal(pane.$('loop-stop'),null);
    assert.ok(pane.$('loop'),'A-B loop toolbar button exists');
    assert.ok(YOUTUBE_SHORTCUTS.some(([k])=>k.includes('[')&&k.includes(']')));
    assert.ok(YOUTUBE_SHORTCUTS.some(([k])=>k.includes('Shift + R')));

    // Keyboard '[' marks A, ']' marks B and starts looping immediately from A
    player.time=95;player.playVideo();calls.length=0;
    assert.equal(pane.handleKey({key:'[',target:host}),true);
    assert.equal(pane.loopState.start,95);assert.equal(pane.loopState.end,null);assert.equal(pane.loopState.active,false);
    assert.equal(pane.$('loop').dataset.loopState,'saved');
    assert.equal(pane.$('loop').querySelector('span').textContent,'A 1:35');

    player.time=105;
    assert.equal(pane.handleKey({key:']',target:host}),true);
    assert.deepEqual(pane.loopState,{start:95,end:105,active:true,maxCount:0,completed:0});
    assert.equal(pane.$('loop').dataset.loopState,'active');
    assert.equal(pane.$('loop').getAttribute('aria-pressed'),'true');
    assert.equal(pane.$('loop').querySelector('span').textContent,'1:35–1:45');
    assert.deepEqual(calls,[['seek',95],['play']]);

    // Reaching B past cooldown loops back to A without emitting onEnded or autosave spam
    events.length=0;calls.length=0;
    pane.loopSeekCooldown=0;player.time=105;
    assert.equal(pane.runLoopCheck(false),true);
    assert.equal(player.time,95);
    assert.equal(pane.loopState.completed,1);
    assert.deepEqual(events,[]);

    // Pause keeps loopState.active = true; resuming continues looping
    player.pauseVideo();
    assert.equal(pane.loopState.active,true);
    assert.equal(pane.loopTimer,0,'100ms monitor stops while paused');
    pane.loopSeekCooldown=0;player.time=105;
    assert.equal(pane.runLoopCheck(false),false,'does not seek while paused');
    player.playVideo();
    assert.ok(pane.loopTimer,'100ms monitor restarts when playing resumes');
    pane.loopSeekCooldown=0;player.time=105;
    assert.equal(pane.runLoopCheck(false),true);
    assert.equal(player.time,95);

    // Seeking INSIDE [0, B] preserves active loop; seeking PAST B pauses loop while keeping A & B
    pane.seek(98,true);
    assert.equal(pane.loopState.active,true);
    pane.seek(140,true);
    assert.equal(pane.loopState.active,false);
    assert.equal(pane.loopState.start,95);assert.equal(pane.loopState.end,105);

    // 'r' reactivates loop and jumps back to A since current time (140) is outside [95, 105]
    calls.length=0;
    assert.equal(pane.handleKey({key:'r',target:host}),true);
    assert.equal(pane.loopState.active,true);
    assert.equal(player.time,95);

    // Finite repeat count (3x) via popover completes cleanly after 3 passes
    pane.$('loop').click();
    assert.equal(pane.loopOpen,true);
    assert.equal(pane.pane.querySelector('[data-yt-loop-popover]').hidden,false);
    pane.pane.querySelector('[data-yt-loop-count="3"]').click();
    assert.equal(pane.loopState.maxCount,3);assert.equal(pane.loopState.completed,0);
    for(const expected of [1,2]){
      pane.loopSeekCooldown=0;player.time=105;
      assert.equal(pane.runLoopCheck(false),true);
      assert.equal(pane.loopState.completed,expected);assert.equal(pane.loopState.active,true);
    }
    pane.loopSeekCooldown=0;player.time=105;
    assert.equal(pane.runLoopCheck(false),false);
    assert.equal(pane.loopState.completed,3);assert.equal(pane.loopState.active,false);
    assert.equal(pane.$('loop').dataset.loopState,'saved');

    // Video ending at B === duration loops back instead of firing onEnded
    pane.applyLoopState({start:195,end:200,active:true,maxCount:0,completed:0});
    events.length=0;pane.loopSeekCooldown=0;
    player.time=0;player.dispatch(0);
    assert.equal(player.time,195);assert.equal(player.state,1);
    assert.equal(events.includes('ended'),false);

    // Switching tabs pauses active loop and playback while keeping saved A & B
    host.hidden=true;env.triggerVisibility();
    assert.equal(pane.loopState.active,false);assert.equal(player.state,2);
    assert.equal(pane.loopState.start,195);assert.equal(pane.loopState.end,200);
    host.hidden=false;

    // Escape closes open popover; Shift+R clears loop completely
    pane.setLoopOpen(true);
    assert.equal(pane.handleKey({key:'Escape',target:host}),true);
    assert.equal(pane.loopOpen,false);
    assert.equal(pane.handleKey({key:'R',shiftKey:true,target:host}),true);
    assert.deepEqual(pane.loopState,clearLoopState());
    assert.equal(pane.$('loop').dataset.loopState,undefined);

    // Exported HTML contains no loop controls or live menus
    const exported=documentFor(videoNotesHTML(metadata));
    assert.equal(exported.querySelector('[data-scene-loop],[data-scene-menu],[data-yt-loop-popover]'),null);
  }finally{
    cleanup();
    if(savedStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=savedStorage;
  }
});
