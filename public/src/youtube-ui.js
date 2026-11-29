import {pt,t} from './i18n.js';
// Browser side of YouTube documents: the official IFrame player, oEmbed titles,
// playlist IDs and the player pane shown above a subtitle document.
// Nothing here needs a server or an account. oEmbed and i.ytimg.com allow
// cross-origin reads; the playlist's video IDs come from the embedded player.
import {cueTimes,cueAt,clock,thumbnailURL,watchURL,playlistURL} from './youtube.js';
import {icon,escapeHTML as esc} from './utils.js';
import {videoNotes,videoNotesHTML,VIDEO_NOTES_CSS,isVideoNote,videoNoteURL} from './youtube-notes.js';
import {
  YT_LOOP_COUNT_PRESETS,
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
} from './youtube-loop.js';

const PLAYER_HOST='https://www.youtube-nocookie.com';
let apiPromise=null;
export function loadYouTubeAPI(){
  if(window.YT?.Player)return Promise.resolve(window.YT);
  if(apiPromise)return apiPromise;
  apiPromise=new Promise((resolve,reject)=>{
    const fail=message=>{apiPromise=null;reject(Error(message));};
    const previous=window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady=()=>{try{previous?.();}finally{resolve(window.YT);}};
    const script=document.createElement('script');script.src='https://www.youtube.com/iframe_api';script.async=true;
    script.onerror=()=>fail(t('YouTube 플레이어를 불러오지 못했습니다. 인터넷 연결을 확인해주세요.'));
    document.head.append(script);
    setTimeout(()=>{if(!window.YT?.Player)fail(t('YouTube 플레이어가 응답하지 않습니다. 인터넷 연결을 확인한 뒤 다시 시도해주세요.'));},20000);
  });
  return apiPromise;
}
async function oembed(url){
  const response=await fetch('https://www.youtube.com/oembed?format=json&url='+encodeURIComponent(url),{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw Error('oEmbed '+response.status);
  const data=await response.json();
  return {title:String(data.title||'').slice(0,500),channel:String(data.author_name||'').slice(0,300)};
}
/** Title and channel; an unavailable or private video yields empty strings. */
export const videoInfo=videoId=>oembed(watchURL(videoId)).catch(()=>({title:'',channel:''}));
export const playlistInfo=playlistId=>oembed(playlistURL(playlistId)).catch(()=>({title:'',channel:''}));
/** The 320×180 thumbnail as a data URL, so library cards also show it offline. */
export async function thumbnailData(videoId){
  try{
    const response=await fetch(thumbnailURL(videoId),{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(6000)});
    if(!response.ok)return '';
    const blob=await response.blob();if(blob.size>300000||!/^image\//.test(blob.type))return '';
    return await new Promise(resolve=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result||''));reader.onerror=()=>resolve('');reader.readAsDataURL(blob);});
  }catch{return '';}
}
/** Video IDs of a public playlist, read through a hidden embedded player (up to YouTube's limit of 200). */
export async function playlistVideoIds(playlistId){
  const YT=await loadYouTubeAPI();
  return new Promise((resolve,reject)=>{
    const holder=document.createElement('div');holder.setAttribute('aria-hidden','true');holder.style.cssText='position:fixed;left:-10000px;top:0;width:200px;height:120px;overflow:hidden';
    const target=document.createElement('div');holder.append(target);document.body.append(holder);
    let done=false,poll=0,player;
    const finish=(ids,error)=>{if(done)return;done=true;clearInterval(poll);clearTimeout(limit);try{player?.destroy();}catch{}holder.remove();if(error)reject(error);else resolve(ids);};
    const limit=setTimeout(()=>finish(null,Error(t('재생목록을 읽지 못했습니다. 공개(또는 일부 공개) 재생목록인지 확인해주세요.'))),25000);
    player=new YT.Player(target,{width:200,height:120,host:PLAYER_HOST,playerVars:{listType:'playlist',list:playlistId,playsinline:1},events:{
      onReady:()=>{poll=setInterval(()=>{const ids=player.getPlaylist?.();if(Array.isArray(ids)&&ids.length)finish([...new Set(ids.filter(id=>/^[A-Za-z0-9_-]{11}$/.test(id)))]);},300);},
      onError:event=>finish(null,Error(t('재생목록을 열 수 없습니다. 비공개 재생목록이거나 주소가 잘못되었습니다. (YouTube 오류 {code})',{code:event.data}))),
    }});
  });
}
/** Run `task` over `items` with at most `limit` at once, keeping order. */
export async function mapLimit(items,limit,task){
  const results=new Array(items.length);let next=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(next<items.length){const i=next++;results[i]=await task(items[i],i);}}));
  return results;
}

const RATES=[.5,.75,1,1.25,1.5,1.75,2];
/** YouTube player keyboard shortcuts, as YouTube lists them (shown by "?"). */
export const YOUTUBE_SHORTCUTS=[
  ['Space · K',t('재생 / 일시정지')],['← / →',t('5초 뒤로 / 앞으로')],['J / L',t('10초 뒤로 / 앞으로')],
  [', / .',t('일시정지 중 한 프레임 뒤로 / 앞으로')],['< / >',t('재생 속도 느리게 / 빠르게')],['0 – 9',t('영상의 0% – 90% 위치로')],
  ['Home / End',t('처음 / 끝으로')],['↑ / ↓',t('볼륨 5% 높이기 / 낮추기')],['M',t('음소거 / 해제')],['C',t('YouTube 자막 켜기 / 끄기')],
  ['[ / ]',t('구간 반복 시작(A) / 끝(B)')],['R / Shift + R',t('구간 반복 켜기·끄기 / 초기화')],
  ['F',t('영상 전체 화면 / 돌아오기')],['Shift + N / Shift + P',t('재생목록의 다음 / 이전 영상')],['?',t('이 단축키 목록')],
];
const pref=(key,fallback,valid)=>{try{const v=Number(localStorage.getItem('librememo-youtube-'+key));return valid(v)?v:fallback;}catch{return fallback;}};
const savePref=(key,value)=>{try{localStorage.setItem('librememo-youtube-'+key,String(value));}catch{}};
// Video height as a share of the window height (0 = default 40%).
export const VIDEO_SHARE_MIN=.12,VIDEO_SHARE_MAX=.85,VIDEO_MIN_PX=90;
export const clampShare=v=>Math.max(VIDEO_SHARE_MIN,Math.min(VIDEO_SHARE_MAX,Number(v)||VIDEO_SHARE_MIN));
export const skipSeconds=()=>pref('skip',5,v=>[5,10,15].includes(v));
export const setSkipSeconds=value=>savePref('skip',value);
// Compact cue rows: the start time (h:mm:ss / m:ss) beside the text on one row.
// The saved label ("00:01:02.345 → …") stays in the document for annotations and
// time parsing; it is clipped and the short clock is drawn from data-clock.
const DOC_STYLE='.subtitle-cue{display:flex;align-items:baseline;gap:.55em;padding:.12em .35em;border-bottom:0}'
  +'.subtitle-time{position:relative;flex:none;width:5.2ch;height:1.5em;margin:0;overflow:hidden;white-space:nowrap;color:transparent;cursor:pointer;border-radius:4px;user-select:none}'
  +'[data-librememo-yt-long] .subtitle-time{width:7.2ch}'
  +'.subtitle-time::before{content:attr(data-clock);position:absolute;inset:0;color:var(--librememo-reader-muted,#667085);line-height:1.5em;text-align:right}'
  +'.subtitle-time:hover::before{text-decoration:underline}'
  +'.subtitle-text{flex:1;min-width:0;margin:0}'
  +'[data-librememo-yt-now]{background:rgba(229,57,53,.08);box-shadow:inset 3px 0 #e53935;border-radius:4px}'
  +'[data-librememo-yt-now] .subtitle-time::before{color:#d32f2f;font-weight:600}';

const SCENE_CONTROLS_STYLE=`
.youtube-notes-row{align-items:flex-start;flex-wrap:wrap}
.youtube-scene-menu{max-width:100%;margin:0;padding:0;border:0}
.youtube-scene-menu summary{display:flex;align-items:center;justify-content:center;margin-left:auto;width:38px;min-height:38px;box-sizing:border-box;border:1px solid var(--librememo-reader-line,#d0d7e2);border-radius:8px;cursor:pointer;list-style:none}
.youtube-scene-menu summary::-webkit-details-marker{display:none}
.youtube-scene-menu summary:hover,.youtube-scene-menu[open] summary,.youtube-scene-menu [aria-pressed=true]{background:rgba(100,116,139,.14)}
.youtube-scene-menu[open] > div{display:grid;gap:4px;padding-top:4px}
.youtube-scene-menu button{justify-content:flex-start}
@media(pointer:coarse){.youtube-scene-menu summary,.youtube-scene-menu button{min-height:44px}.youtube-scene-menu summary{width:44px}}
[data-youtube-empty]{display:none}`;

/**
 * The player above one YouTube document. The subtitle stays the document: the pane
 * only marks the cue being spoken, scrolls it into view and seeks when a cue's time
 * is clicked. It never inserts text into the document, so annotation offsets hold.
 */
export class YouTubePane {
  constructor(tab,callbacks){
    this.tab=tab;this.reader=tab.reader;this.callbacks=callbacks;this.youtube=this.reader.metadata.youtube;
    this.cues=[];this.current=-1;this.follow=true;this.quietUntil=0;this.savedAt=Number(this.reader.metadata.view?.mediaTime)||0;
    this.loopState=loadSavedYtLoop(this.youtube?.videoId);this.loopOpen=false;this.loopTimer=0;this.loopSeekCooldown=0;
    const pane=this.pane=document.createElement('section');pane.className='youtube-pane';pane.dataset.youtubePane='';pane.setAttribute('aria-label',t('YouTube 영상'));
    const skip=skipSeconds(),rate=pref('rate',1,v=>RATES.includes(v));
    // The picture itself is the control: left quarter back, middle half play/pause, right quarter forward.
    // The bottom strip (progress bar and control row, 88-140px) stays YouTube's own. Its full-screen
    // button is hidden (fs:0): double-tapping the picture is the full-screen control.
    pane.innerHTML=`<div class="youtube-video"><div class="youtube-frame"></div>
      <div class="youtube-zones"><button type="button" tabindex="-1" data-yt="back" aria-label="${t('{n}초 뒤로',{n:skip})}"></button><button type="button" tabindex="-1" data-yt="play" aria-label="${t('재생')}"></button><button type="button" tabindex="-1" data-yt="forward" aria-label="${t('{n}초 앞으로',{n:skip})}"></button></div>
      <div class="youtube-flash" aria-hidden="true"></div><p class="youtube-message" hidden></p></div>
      <div class="youtube-bar">
        <button type="button" class="youtube-button" data-yt="follow" aria-pressed="true" title="${t('재생 중인 자막을 따라 화면을 움직입니다')}">${icon('list',15)}<span>${t('따라가기')}</span></button>
        <span class="youtube-clock" data-yt="clock">0:00</span>
        <select class="youtube-rate" data-yt="rate" title="${t('재생 속도')}" aria-label="${t('재생 속도')}">${RATES.map(r=>`<option value="${r}" ${r===rate?'selected':''}>${r}×</option>`).join('')}</select>
        <button type="button" class="youtube-button" data-yt="note" title="${t('현재 시점에 메모 남기기')}" aria-label="${t('현재 시점 메모')}">${icon('video-note',15)}<span>${t('시점 메모')}</span></button>
        <button type="button" class="youtube-button" data-yt="loop" aria-expanded="false" aria-pressed="false" title="${t('구간 반복')}">${icon('repeat',15)}<span>${t('구간 반복')}</span></button>
        <button type="button" class="youtube-button" data-yt="mark" title="${t('지금 장면을 북마크')}">${icon('bookmark',15)}<span>${pt('action','북마크')}</span></button>
        <button type="button" class="youtube-button" data-yt="chapters" title="${t('영상 설명란의 챕터를 붙여넣어 목차로 쓰기')}">${icon('list',15)}<span>${t('목차')}</span></button>
        <button type="button" class="youtube-button" data-yt="attach" title="${t('자막 파일(.srt, .vtt 등) 붙이기')}">${icon('subtitles',15)}<span>${this.hasCues()?t('자막 바꾸기'):t('자막 붙이기')}</span></button>
        <span class="youtube-nav"><button type="button" class="youtube-button" data-yt="prev" title="${t('재생목록의 이전 영상')}" aria-label="${t('이전 영상')}" hidden>${icon('back',15)}</button><button type="button" class="youtube-button" data-yt="next" title="${t('재생목록의 다음 영상')}" aria-label="${t('다음 영상')}" hidden>${icon('forward',15)}</button></span>
        <button type="button" class="youtube-button" data-yt="size" aria-pressed="false" title="${t('영상 접기')}">${icon('chevron-down',15)}</button>
        <a class="youtube-button youtube-open" data-yt="open" href="${esc(watchURL(this.youtube.videoId,this.youtube.playlistId))}" target="_blank" rel="noopener noreferrer" title="${t('YouTube에서 열기')}">${icon('external',15)}</a>
        <p class="youtube-now" data-yt="now" aria-live="off"></p>
      </div>
      <div class="youtube-resize" role="separator" aria-orientation="horizontal" tabindex="0" aria-label="${t('영상 크기 조절')}" title="${t('위아래로 끌어 영상 크기 조절 · 두 번 누르면 기본 크기')}"></div>
      <div class="youtube-loop-popover" data-yt-loop-popover hidden role="dialog" aria-label="${t('구간 반복')}">
        <div class="youtube-loop-head">
          <span class="youtube-loop-title">${icon('repeat',14)}<span>${t('구간 반복')}</span><span class="youtube-loop-progress" data-yt-loop-progress hidden></span></span>
          <button type="button" class="youtube-loop-close" data-yt-loop-close aria-label="${t('닫기')}">${icon('close',14)}</button>
        </div>
        <div class="youtube-loop-row">
          <button type="button" class="youtube-loop-point" data-yt-loop-jump="start" title="${t('시작 (A)')}" disabled>A</button>
          <input type="text" class="youtube-loop-input" data-yt-loop-input="start" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="0:00" aria-label="${t('시작 (A)')}">
          <button type="button" class="youtube-loop-nudge" data-yt-loop-nudge="start:-0.5" title="-0.5s" disabled>-0.5</button>
          <button type="button" class="youtube-loop-nudge" data-yt-loop-nudge="start:0.5" title="+0.5s" disabled>+0.5</button>
          <button type="button" class="youtube-loop-now" data-yt-loop-now="start">${t('현재')}</button>
        </div>
        <div class="youtube-loop-row">
          <button type="button" class="youtube-loop-point" data-yt-loop-jump="end" title="${t('끝 (B)')}" disabled>B</button>
          <input type="text" class="youtube-loop-input" data-yt-loop-input="end" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="0:00" aria-label="${t('끝 (B)')}">
          <button type="button" class="youtube-loop-nudge" data-yt-loop-nudge="end:-0.5" title="-0.5s" disabled>-0.5</button>
          <button type="button" class="youtube-loop-nudge" data-yt-loop-nudge="end:0.5" title="+0.5s" disabled>+0.5</button>
          <button type="button" class="youtube-loop-now" data-yt-loop-now="end">${t('현재')}</button>
        </div>
        <div class="youtube-loop-counts" role="group" aria-label="${t('반복 횟수')}">
          <span>${t('반복 횟수')}</span>
          ${YT_LOOP_COUNT_PRESETS.map(c=>`<button type="button" data-yt-loop-count="${c}" aria-pressed="${c===0?'true':'false'}">${c===0?t('무한'):t('{n}회',{n:c})}</button>`).join('')}
        </div>
        <div class="youtube-loop-actions">
          <button type="button" class="youtube-loop-toggle" data-yt-loop-toggle aria-pressed="false" disabled>${t('반복 시작')}</button>
          <button type="button" class="youtube-loop-secondary" data-yt-loop-jump-a hidden>${t('A로 이동')}</button>
          <button type="button" class="youtube-loop-secondary" data-yt-loop-clear hidden>${t('초기화')}</button>
        </div>
        <p class="youtube-loop-hint">${t('[ 시작 · ] 끝 · r 켜기/끄기')}</p>
      </div>`;
    const viewport=this.reader.viewport;viewport.before(pane);tab.host.classList.add('has-youtube');
    const $=name=>pane.querySelector(`[data-yt="${name}"]`);this.$=$;this.video=pane.querySelector('.youtube-video');
    // One tap acts after a short wait; a second tap in that time toggles full screen instead.
    const tap=action=>event=>{event?.currentTarget?.blur?.();if(this.tapTimer){clearTimeout(this.tapTimer);this.tapTimer=0;this.toggleFullscreen();return;}this.tapTimer=setTimeout(()=>{this.tapTimer=0;action();},250);};
    $('play').onclick=tap(()=>{const playing=this.player?.getPlayerState?.()===1;this.toggle();this.flash(icon(playing?'pause':'play',34));});
    $('back').onclick=tap(()=>{const n=skipSeconds();this.seekBy(-n);this.flash(icon('undo',26)+'<span>'+t('{n}초',{n})+'</span>');});
    $('forward').onclick=tap(()=>{const n=skipSeconds();this.seekBy(n);this.flash('<span>'+t('{n}초',{n})+'</span>'+icon('redo',26));});
    // Clicking YouTube's own controls focuses its iframe and blurs this window. The tap
    // zones then step aside so YouTube's panels (more videos and its ✕) take clicks,
    // until the video plays again or focus comes back to the app.
    this.onWindowBlur=()=>setTimeout(()=>this.yieldZones(document.activeElement),0);
    this.onWindowFocus=()=>this.resumeZones();
    window.addEventListener('blur',this.onWindowBlur);window.addEventListener('focus',this.onWindowFocus);
    this.onFullscreenKey=event=>{if(event.key==='Escape'&&this.video.classList.contains('youtube-fill'))this.toggleFullscreen();};
    document.addEventListener('keydown',this.onFullscreenKey);
    $('rate').onchange=event=>{const value=Number(event.target.value);savePref('rate',value);this.player?.setPlaybackRate?.(value);};
    $('follow').onclick=()=>{this.follow=!this.follow;$('follow').setAttribute('aria-pressed',String(this.follow));this.quietUntil=0;if(this.follow)this.reveal(true);};
    $('mark').onclick=()=>this.bookmark();
    $('note').onclick=()=>this.addSceneNote();
    $('loop').onclick=()=>this.setLoopOpen(!this.loopOpen);
    this.bindLoopControls();
    $('open').onclick=()=>{$('open').href=watchURL(this.youtube.videoId,this.youtube.playlistId)+'&t='+Math.floor(this.time())+'s';};
    $('chapters').onclick=()=>callbacks.onChapters();$('attach').onclick=()=>callbacks.onAttach();
    $('prev').onclick=()=>callbacks.onNavigate(-1);$('next').onclick=()=>callbacks.onNavigate(1);
    this.bindResize();
    $('size').onclick=()=>{const small=pane.classList.toggle('youtube-collapsed');$('size').setAttribute('aria-pressed',String(small));$('size').title=small?t('영상 펼치기'):t('영상 접기');};
    // Scrolling by hand pauses "follow" briefly instead of fighting the reader.
    this.onUserScroll=()=>{this.quietUntil=Date.now()+8000;};
    for(const type of ['wheel','touchmove','keydown'])viewport.addEventListener(type,this.onUserScroll,{passive:true});
    // Only a plain click on a cue's time plays from there. Marking text (a drag that
    // often starts on the time at the line's beginning) or any annotation tool never does,
    // so annotating keeps a paused video paused.
    this.onDocPointerDown=event=>{if(this.loopOpen)this.setLoopOpen(false);this.docPress={x:event.clientX,y:event.clientY};};
    this.onDocClick=event=>{
      const time=event.target?.closest?.('.subtitle-time');if(!time)return;
      if(this.reader.tool&&this.reader.tool!=='select')return;
      const press=this.docPress;this.docPress=null;
      if(press&&Math.hypot(event.clientX-press.x,event.clientY-press.y)>4)return;
      const selection=this.reader.doc?.getSelection?.();if(selection&&!selection.isCollapsed)return;
      const cue=this.cues.find(c=>c.el===time.closest('.subtitle-cue'));if(cue){this.quietUntil=0;this.seek(cue.start,true);}
    };
    // A timestamp in the outline ("1:40 …", in the app or the document sidebar) also moves the video there.
    this.onOutlineClick=event=>{
      if(tab.host.hidden)return;
      const item=event.target?.closest?.('.outline-item[data-heading]'),m=String(item?.title||item?.textContent||'').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:\s|$)/);
      if(m){this.quietUntil=0;this.seek((+m[1]||0)*3600+(+m[2])*60+(+m[3]));}
    };
    document.addEventListener('click',this.onOutlineClick,true);
    // A hidden tab stops speaking; the learner returns to the same place.
    this.visibility=new MutationObserver(()=>{
      if(tab.host.hidden){this.setLoopOpen(false);this.pauseLoopActive();this.player?.pauseVideo?.();}
    });
    this.visibility.observe(tab.host,{attributes:true,attributeFilter:['hidden']});
    this.onPageVisibility=()=>{
      if(document.hidden&&this.loopState?.active){this.pauseLoopActive();this.player?.pauseVideo?.();}
    };
    document.addEventListener('visibilitychange',this.onPageVisibility);
    this.renderLoopUI();
    this.indexCues();
    this.renderNotes();
    this.timer=setInterval(()=>this.tick(),250);
    void this.mount();
  }
  hasCues(){return !!this.reader.doc?.querySelector?.('.subtitle-cue .subtitle-time');}
  addSceneNote(note=null){
    const seconds=note?.videoAnchor.seconds??Math.floor(this.time());
    this.player?.pauseVideo?.();
    this.callbacks.onNote?.(seconds,note);
  }
  renderNotes(){
    const doc=this.reader.doc;if(!doc?.body||this.disposed)return;
    const notes=videoNotes(this.reader.metadata),key=JSON.stringify(notes);
    if(this.notesKey===key&&this.notes?.isConnected)return;this.notesKey=key;
    let box=this.notes;
    if(!box?.isConnected){
      box=doc.createElement('div');box.setAttribute('data-librememo-ui','video-notes');
      const article=doc.querySelector('[data-subtitles],[data-youtube-empty]');if(article)article.before(box);else doc.body.append(box);this.notes=box;
      const style=doc.createElement('style');style.textContent=VIDEO_NOTES_CSS+SCENE_CONTROLS_STYLE;this.notesStyle=style;
      box.addEventListener('toggle',()=>this.reader.measure?.(),true);
    }
    box.innerHTML=videoNotesHTML(this.reader.metadata,{interactive:true});box.prepend(this.notesStyle);
    box.onclick=event=>{
      const control=event.target.closest('button,a');if(!control||!box.contains(control))return;
      if(control.hasAttribute('data-scene-add')){event.preventDefault();this.addSceneNote();return;}
      const id=control.closest('[data-scene-row]')?.dataset.sceneRow;
      const note=this.reader.metadata.annotations.find(a=>a.id===id&&isVideoNote(a));if(!note)return;
      const menu=control.closest('.youtube-scene-menu');
      if(menu){menu.open=false;menu.querySelector('summary')?.focus();}
      if(control.hasAttribute('data-scene-play')){if(note.videoAnchor.videoId!==this.youtube.videoId){window.open(videoNoteURL(note),'_blank','noopener,noreferrer');return;}event.preventDefault();this.revealNote(note,true);}
      else if(control.hasAttribute('data-scene-edit'))this.addSceneNote(note);
      else if(control.hasAttribute('data-scene-delete'))this.callbacks.onDeleteNote?.(note);
    };
    this.reader.measure?.();
  }
  revealNote(note,play=true){
    this.renderNotes();
    const row=[...this.notes.querySelectorAll('[data-scene-row]')].find(el=>el.dataset.sceneRow===note.id);
    this.notes.querySelectorAll('[aria-current]').forEach(el=>el.removeAttribute('aria-current'));row?.setAttribute('aria-current','true');row?.scrollIntoView({block:'center',behavior:'smooth'});
    if(note.videoAnchor.videoId===this.youtube.videoId){
      this.expandAtScene();if(play)this.seek(note.videoAnchor.seconds,true);else this.prepareScene(note.videoAnchor.seconds);
    }
    return true;
  }
  expandAtScene(){
    this.quietUntil=Date.now()+8000;
    this.pane?.classList?.remove('youtube-collapsed');
    const size=this.$?.('size');
    if(size){size.setAttribute('aria-pressed','false');size.title=t('영상 접기');}
  }
  duration(){let d=0;try{d=this.player?.getDuration?.()||0;}catch{}return Number.isFinite(d)&&d>0?d:undefined;}
  getLoopState(){return this.loopState||clearLoopState();}
  loopFlash(message){if(message)this.flash?.('<span>'+esc(message)+'</span>');}
  bindLoopControls(){
    const pop=this.pane?.querySelector('[data-yt-loop-popover]');if(!pop)return;
    const commit=(which,input)=>{
      const parsed=parseLoopTime(input.value,this.duration());
      if(parsed!==null){
        this.applyLoopState(updateLoopEndpoint(this.getLoopState(),which,parsed,this.duration()));
      }else{
        const val=which==='start'?this.getLoopState().start:this.getLoopState().end;
        input.value=val!==null?formatLoopTime(val):'';
      }
    };
    for(const which of ['start','end']){
      const input=pop.querySelector(`[data-yt-loop-input="${which}"]`);
      if(!input)continue;
      input.addEventListener('blur',()=>commit(which,input));
      input.addEventListener('keydown',event=>{
        event.stopPropagation();
        if(event.key==='Enter'){event.preventDefault();commit(which,input);input.blur();}
        else if(event.key==='Escape'){
          event.preventDefault();
          const val=which==='start'?this.getLoopState().start:this.getLoopState().end;
          input.value=val!==null?formatLoopTime(val):'';
          input.blur();
        }
      });
    }
    pop.addEventListener('click',event=>{
      const btn=event.target?.closest?.('button');if(!btn||!pop.contains(btn)||btn.disabled)return;
      if(btn.hasAttribute('data-yt-loop-close')){this.setLoopOpen(false);this.$?.('loop')?.focus?.();return;}
      if(btn.hasAttribute('data-yt-loop-jump')){
        const pt=btn.dataset.ytLoopJump==='start'?this.getLoopState().start:this.getLoopState().end;
        this.jumpToLoopPoint(pt,false);return;
      }
      if(btn.hasAttribute('data-yt-loop-nudge')){
        const [which,delta]=btn.dataset.ytLoopNudge.split(':');
        this.applyLoopState(nudgeLoopPoint(this.getLoopState(),which,Number(delta),this.duration()));return;
      }
      if(btn.hasAttribute('data-yt-loop-now')){
        if(btn.dataset.ytLoopNow==='start')this.markLoopA();else this.markLoopB();return;
      }
      if(btn.hasAttribute('data-yt-loop-count')){
        this.applyLoopState(setLoopMaxCount(this.getLoopState(),Number(btn.dataset.ytLoopCount)));return;
      }
      if(btn.hasAttribute('data-yt-loop-toggle')){this.toggleLoop();return;}
      if(btn.hasAttribute('data-yt-loop-jump-a')){this.jumpToLoopPoint(this.getLoopState().start,true);return;}
      if(btn.hasAttribute('data-yt-loop-clear')){this.clearLoop();return;}
    });
    this.onLoopOutside=event=>{
      if(!this.loopOpen)return;
      if(event.target?.closest?.('[data-yt-loop-popover],[data-yt="loop"]'))return;
      this.setLoopOpen(false);
    };
    document.addEventListener('pointerdown',this.onLoopOutside,true);
  }
  positionLoopPopover(){
    const pop=this.pane?.querySelector('[data-yt-loop-popover]'),btn=this.$?.('loop');
    if(!pop||!btn||!this.pane)return;
    const paneRect=this.pane.getBoundingClientRect?.(),btnRect=btn.getBoundingClientRect?.();
    if(!paneRect?.width||!btnRect?.width)return;
    const width=Math.min(296,Math.max(0,paneRect.width-16));
    const left=Math.max(8,Math.min(btnRect.left-paneRect.left,paneRect.width-width-8));
    pop.style.left=Math.round(left)+'px';
  }
  setLoopOpen(open){
    this.loopOpen=!!open;
    this.renderLoopUI();
    if(this.loopOpen)this.positionLoopPopover();
  }
  closeLoopPopover(){
    if(!this.loopOpen)return false;
    this.setLoopOpen(false);
    this.$?.('loop')?.focus?.();
    return true;
  }
  renderLoopUI(){
    const state=this.getLoopState(),valid=hasValidLoopRange(state),hasAny=state.start!==null||state.end!==null;
    const btn=this.$?.('loop');
    if(btn){
      btn.setAttribute('aria-expanded',String(!!this.loopOpen));
      btn.setAttribute('aria-pressed',String(!!state.active));
      if(state.active&&valid)btn.dataset.loopState='active';
      else if(hasAny)btn.dataset.loopState='saved';
      else delete btn.dataset.loopState;
      const span=btn.querySelector('span');
      if(span){
        if(valid)span.textContent=`${formatLoopTime(state.start)}–${formatLoopTime(state.end)}${state.active&&state.maxCount>0?` ${state.completed}/${state.maxCount}`:''}`;
        else if(state.start!==null)span.textContent=`A ${formatLoopTime(state.start)}`;
        else span.textContent=t('구간 반복');
      }
      btn.title=valid?`${t('구간 반복')}: ${formatLoopTime(state.start)} – ${formatLoopTime(state.end)}`:t('구간 반복');
    }
    const pop=this.pane?.querySelector?.('[data-yt-loop-popover]');if(!pop)return;
    pop.hidden=!this.loopOpen;
    pop.dataset.active=String(!!state.active);
    const prog=pop.querySelector('[data-yt-loop-progress]');
    if(prog){
      const showProg=state.active&&state.maxCount>0;
      prog.hidden=!showProg;
      prog.textContent=showProg?`${state.completed}/${state.maxCount}`:'';
    }
    const activeEl=pop.ownerDocument?.activeElement;
    for(const [which,val] of [['start',state.start],['end',state.end]]){
      const jump=pop.querySelector(`[data-yt-loop-jump="${which}"]`);
      if(jump)jump.disabled=val===null;
      const input=pop.querySelector(`[data-yt-loop-input="${which}"]`);
      if(input&&activeEl!==input)input.value=val!==null?formatLoopTime(val):'';
      for(const nudge of pop.querySelectorAll(`[data-yt-loop-nudge^="${which}:"]`))nudge.disabled=val===null;
    }
    for(const countBtn of pop.querySelectorAll('[data-yt-loop-count]')){
      countBtn.setAttribute('aria-pressed',String(Number(countBtn.dataset.ytLoopCount)===state.maxCount));
    }
    const toggle=pop.querySelector('[data-yt-loop-toggle]');
    if(toggle){
      toggle.disabled=!valid;
      toggle.setAttribute('aria-pressed',String(!!state.active));
      toggle.textContent=state.active?t('반복 중지'):t('반복 시작');
    }
    const jumpA=pop.querySelector('[data-yt-loop-jump-a]');
    if(jumpA)jumpA.hidden=state.start===null;
    const clear=pop.querySelector('[data-yt-loop-clear]');
    if(clear)clear.hidden=!hasAny;
  }
  syncLoopMonitor(){
    const active=!!(this.playing&&this.loopState?.active&&hasValidLoopRange(this.loopState)&&!this.disposed&&!this.tab?.host?.hidden&&!this.pane?.ownerDocument?.hidden);
    if(active){
      if(!this.loopTimer)this.loopTimer=setInterval(()=>this.runLoopCheck(false),100);
    }else if(this.loopTimer){
      clearInterval(this.loopTimer);
      this.loopTimer=0;
    }
  }
  applyLoopState(next,{seekToStart=false,play=false,flash=''}={}){
    this.loopState=next;
    saveYtLoop(this.youtube?.videoId,next);
    this.renderLoopUI();
    this.syncLoopMonitor();
    if(seekToStart&&next.start!==null){
      this.loopSeekCooldown=Date.now();
      this.expandAtScene?.();
      this.seekPlayer(next.start,play);
    }
    if(flash)this.loopFlash(flash);
  }
  pauseLoopActive(flash=''){
    if(!this.loopState?.active)return;
    this.applyLoopState({...this.loopState,active:false},{flash});
  }
  maybePauseLoopForSeek(seconds){
    if(!this.loopState?.active)return;
    if(shouldPauseLoopOnManualSeek(this.loopState,seconds)){
      this.pauseLoopActive(t('구간 반복 일시 중지'));
    }else{
      this.loopSeekCooldown=Date.now();
    }
  }
  runLoopCheck(ended=false){
    const state=this.getLoopState();
    if(this.disposed||!state.active||!hasValidLoopRange(state))return false;
    if(this.tab?.host?.hidden||this.pane?.ownerDocument?.hidden){this.pauseLoopActive();return false;}
    if(!ended&&!this.playing)return false;
    let nowTime=0;
    if(ended)nowTime=this.duration()??state.end??0;
    else{try{nowTime=this.player?.getCurrentTime?.()??0;}catch{nowTime=0;}}
    const res=evaluateLoopTick(state,nowTime,{nowMs:Date.now(),lastSeekMs:this.loopSeekCooldown||0,ended});
    if(res.action==='seek_start'&&res.nextState.start!==null){
      this.loopSeekCooldown=Date.now();
      this.loopState=res.nextState;
      this.renderLoopUI();
      this.seekPlayer(res.nextState.start,ended||this.player?.getPlayerState?.()!==1);
      return true;
    }
    if(res.action==='complete'){
      this.applyLoopState(res.nextState,{flash:t('구간 반복 완료 ({n}회)',{n:res.nextState.maxCount})});
      return false;
    }
    return false;
  }
  markLoopA(){
    const next=setLoopPointA(this.getLoopState(),this.time(),this.duration());
    this.applyLoopState(next,{flash:t('시작(A) {time}',{time:formatLoopTime(next.start)})});
  }
  markLoopB(){
    const next=setLoopPointB(this.getLoopState(),this.time(),this.duration());
    if(!hasValidLoopRange(next))return;
    this.applyLoopState(next,{
      seekToStart:true,
      play:true,
      flash:t('구간 반복 {a} – {b}',{a:formatLoopTime(next.start),b:formatLoopTime(next.end)}),
    });
  }
  toggleLoop(){
    const state=this.getLoopState();
    if(!hasValidLoopRange(state)){this.setLoopOpen(true);return;}
    const next=toggleLoopActive(state);
    if(next.active){
      const now=this.time();
      const outside=next.start!==null&&next.end!==null&&(now<next.start-0.1||now>=next.end-0.2);
      this.applyLoopState(next,{
        seekToStart:outside,
        play:true,
        flash:t('구간 반복 {a} – {b}',{a:formatLoopTime(next.start),b:formatLoopTime(next.end)}),
      });
      if(!outside&&!this.playing)try{this.player?.playVideo?.();}catch{}
    }else{
      this.applyLoopState(next,{flash:t('구간 반복 꺼짐')});
    }
  }
  clearLoop(){
    const state=this.getLoopState();
    if(state.start===null&&state.end===null)return;
    this.applyLoopState(clearLoopState(),{flash:t('구간 반복 초기화')});
  }
  jumpToLoopPoint(seconds,play=false){
    if(seconds===null||seconds===undefined||!Number.isFinite(seconds)||this.disposed)return;
    this.loopSeekCooldown=Date.now();
    this.expandAtScene?.();
    this.seekPlayer(seconds,play);
  }
  indexCues(){
    const doc=this.reader.doc;if(!doc)return;
    if(!doc.getElementById('librememo-youtube-style')){const style=doc.createElement('style');style.id='librememo-youtube-style';style.textContent=DOC_STYLE;doc.head.append(style);}
    doc.removeEventListener('click',this.onDocClick);doc.addEventListener('click',this.onDocClick);
    doc.removeEventListener('pointerdown',this.onDocPointerDown,true);doc.addEventListener('pointerdown',this.onDocPointerDown,true);
    this.cues=[...doc.querySelectorAll('.subtitle-cue')].map(el=>{const time=el.querySelector('.subtitle-time'),t=cueTimes(time?.textContent);if(t&&time.dataset.clock!==clock(t.start))time.dataset.clock=clock(t.start);return t&&{el,start:t.start,end:t.end,text:(el.querySelector('.subtitle-text')?.textContent||'').trim()};}).filter(Boolean).sort((a,b)=>a.start-b.start);
    doc.querySelector('[data-subtitles]')?.toggleAttribute('data-librememo-yt-long',this.cues.some(c=>c.start>=3600));
  }
  async mount(){
    let YT;try{YT=await loadYouTubeAPI();}catch(error){this.message(error.message);return;}
    if(this.disposed)return;
    this.player=new YT.Player(this.pane.querySelector('.youtube-frame'),{host:PLAYER_HOST,videoId:this.youtube.videoId,playerVars:{playsinline:1,rel:0,fs:0,iv_load_policy:3,cc_load_policy:0,start:Math.floor(this.savedAt),origin:location.origin},events:{
      onReady:()=>{
        if(this.disposed)return;
        this.ready=true;
        this.player.setPlaybackRate?.(Number(this.$('rate').value));
        if(this.pendingSeek){
          const {seconds,play,prepare}=this.pendingSeek;
          this.pendingSeek=null;
          if(prepare)this.prepareScene(seconds);else this.seek(seconds,play);
        }
        this.syncLoopMonitor();
      },
      onStateChange:event=>{
        if(this.disposed)return;
        if(event.data===1)this.preparedTime=null;
        const playing=event.data===1;this.playing=playing;if(playing)this.resumeZones();
        this.syncLoopMonitor();
        if(event.data===5)this.player?.setPlaybackRate?.(Number(this.$('rate').value));
        this.$('play').setAttribute('aria-label',playing?t('일시정지'):t('재생'));
        if(event.data===0&&this.loopState?.active&&this.runLoopCheck(true))return;
        if(!playing&&this.ready&&(!this.loopState?.active||event.data===2))this.remember(true);
        if(event.data===0)this.callbacks.onEnded?.();
      },
      onError:event=>this.message([101,150,153].includes(event.data)?t('이 영상은 다른 사이트에서 재생할 수 없게 막혀 있습니다. 「YouTube에서 열기」로 보세요. 자막과 주석은 여기서 계속 쓸 수 있습니다.'):t('영상을 재생하지 못했습니다. (YouTube 오류 {code})',{code:event.data})),
    }});
  }
  /**
   * YouTube's own shortcuts while the app (not the video frame) has the keyboard.
   * Returns true when the key was used. Fields, buttons and sliders keep their keys.
   */
  handleKey(event){
    if(this.disposed||event.ctrlKey||event.metaKey||event.altKey)return false;
    const target=event.target?.nodeType===1?event.target:null,key=event.key;
    if(target?.closest?.('input,textarea,select,[contenteditable=""],[contenteditable=true],[role=separator],[role=slider]'))return false;
    if((key===' '||key==='Enter')&&target?.closest?.('button,a,summary,[role=button]')&&!target.closest('.youtube-zones'))return false;
    if(key==='Escape'&&this.loopOpen){this.closeLoopPopover();return true;}
    const p=this.player,ok=!!p?.seekTo&&this.ready,lower=key.length===1?key.toLowerCase():key;
    const skip=seconds=>{this.seekBy(seconds);this.flash(seconds<0?icon('undo',26)+'<span>'+t('{n}초',{n:-seconds})+'</span>':'<span>'+t('{n}초',{n:seconds})+'</span>'+icon('redo',26));};
    if(key==='?'){this.callbacks.onShortcuts?.();return true;}
    if(key==='N'&&event.shiftKey||key==='P'&&event.shiftKey){const button=this.$(key==='N'?'next':'prev');if(!button||button.hidden)return false;this.callbacks.onNavigate?.(key==='N'?1:-1);return true;}
    if(lower==='f'&&!event.shiftKey){this.toggleFullscreen();return true;}
    if(!ok)return key===' '||lower==='k'?true:false;
    const duration=()=>{try{return p.getDuration?.()||0;}catch{return 0;}};
    if(key===' '||lower==='k'){const playing=p.getPlayerState?.()===1;this.toggle();this.flash(icon(playing?'pause':'play',34));return true;}
    if(key==='ArrowLeft'||key==='ArrowRight'){skip(key==='ArrowLeft'?-5:5);return true;}
    if(lower==='j'||lower==='l'){skip(lower==='j'?-10:10);return true;}
    if((key===','||key==='.')&&p.getPlayerState?.()!==1){this.seek(this.time()+(key===','?-1:1)/30);return true;}
    if(key==='<'||key==='>'){
      const select=this.$('rate'),now=Number(select?.value)||1,i=RATES.indexOf(now),next=RATES[Math.max(0,Math.min(RATES.length-1,(i<0?2:i)+(key==='<'?-1:1)))];
      if(select)select.value=String(next);savePref('rate',next);p.setPlaybackRate?.(next);this.flash('<span>'+next+'×</span>');return true;
    }
    if(/^[0-9]$/.test(key)&&!event.shiftKey){const d=duration();if(d)this.seek(d*Number(key)/10);return true;}
    if(key==='Home'||key==='End'){const d=duration();this.seek(key==='Home'?0:Math.max(0,d-.5));return true;}
    if(key==='ArrowUp'||key==='ArrowDown'){
      const v=Math.max(0,Math.min(100,Math.round((p.getVolume?.()??100)+(key==='ArrowUp'?5:-5))));p.setVolume?.(v);if(v>0)p.unMute?.();
      this.flash(icon('speaker',22)+'<span>'+v+'%</span>');return true;
    }
    if(lower==='m'){const muted=p.isMuted?.();if(muted)p.unMute?.();else p.mute?.();this.flash(icon('speaker',22)+'<span>'+(muted?t('소리 켬'):t('음소거'))+'</span>');return true;}
    if(lower==='c'){
      try{if(this.captionsOn){p.unloadModule?.('captions');this.captionsOn=false;}else{p.loadModule?.('captions');p.setOption?.('captions','reload',true);this.captionsOn=true;}}catch{}
      this.flash('<span>'+(this.captionsOn?t('YouTube 자막 켬'):t('YouTube 자막 끔'))+'</span>');return true;
    }
    if(key==='['&&!event.shiftKey){this.markLoopA();return true;}
    if(key===']'&&!event.shiftKey){this.markLoopB();return true;}
    if(lower==='r'&&!event.shiftKey){this.toggleLoop();return true;}
    if((lower==='r'&&event.shiftKey)||(key==='\\'&&!event.shiftKey)){this.clearLoop();return true;}
    return false;
  }
  yieldZones(active){
    if(this.disposed||active?.localName!=='iframe'||!this.video?.contains(active))return false;
    this.pane.querySelector('.youtube-zones')?.setAttribute('data-yield','');return true;
  }
  resumeZones(){this.pane?.querySelector('.youtube-zones')?.removeAttribute('data-yield');}
  // An unplayable video keeps YouTube's own message and links reachable.
  message(text){this.playerError=text;this.pauseLoopActive();const el=this.pane.querySelector('.youtube-message');el.textContent=text;el.hidden=false;this.pane.querySelector('.youtube-zones').hidden=true;}
  /**
   * Full screen for the video with its tap zones. Browsers without element full screen
   * (iPhone Safari) get the same picture filling the window; Esc or a double tap returns.
   */
  toggleFullscreen(){
    const video=this.video,doc=video.ownerDocument;
    if(doc.fullscreenElement===video||doc.webkitFullscreenElement===video){(doc.exitFullscreen||doc.webkitExitFullscreen)?.call(doc);return;}
    if(video.classList.contains('youtube-fill')){video.classList.remove('youtube-fill');return;}
    const fill=()=>video.classList.add('youtube-fill'),request=video.requestFullscreen||video.webkitRequestFullscreen;
    if(!request){fill();return;}
    try{const result=request.call(video);result?.catch?.(fill);}catch{fill();}
  }
  /** A short sign in the middle of the picture, as YouTube shows for taps. */
  flash(html){const el=this.pane?.querySelector?.('.youtube-flash');if(!el)return;el.innerHTML=html;el.classList.remove('show');void el.offsetWidth;el.classList.add('show');}
  /** The playing time; right after a seek, the target until the player reports it (it answers with the old time for a moment). */
  // "current / total"; the total is left out until the player reports a duration.
  clockText(t){let total=0;try{total=this.player?.getDuration?.()||0;}catch{}return total>0?clock(t)+' / '+clock(total):clock(t);}
  time(){
    if(this.pendingSeek)return this.pendingSeek.seconds;
    if(this.preparedTime!=null)return this.preparedTime;
    if(!this.ready)return this.savedAt||0;
    let t=0;try{t=this.player?.getCurrentTime?.()||0;}catch{}
    if(this.target){if(Math.abs(t-this.target.t)<1.5||Date.now()>this.target.until)this.target=null;else return this.target.t;}
    return t;
  }
  toggle(){if(!this.player?.getPlayerState)return;if(this.player.getPlayerState()===1)this.player.pauseVideo();else this.player.playVideo();}
  // seekTo from an unstarted/cued video starts playback. Saving a note must
  // instead cue the scene, which loads only a preview until the user plays.
  prepareScene(seconds){
    if(!Number.isFinite(seconds)||this.disposed)return;
    this.maybePauseLoopForSeek(seconds);
    this.preparedTime=seconds;this.savedAt=seconds;this.target=null;
    if(!this.ready||!this.player?.cueVideoById){this.pendingSeek={seconds,play:false,prepare:true};return;}
    this.player.cueVideoById({videoId:this.youtube.videoId,startSeconds:seconds});this.tick(true);
  }
  seek(seconds,play=false){
    if(!Number.isFinite(seconds)||this.disposed)return;
    this.maybePauseLoopForSeek(seconds);
    this.seekPlayer(seconds,play);
  }
  seekPlayer(seconds,play){
    this.preparedTime=null;
    seconds=Math.max(0,seconds);
    if(!this.ready||!this.player?.seekTo){this.pendingSeek={seconds,play};this.savedAt=seconds;return;}
    this.target={t:seconds,until:Date.now()+2500};
    this.player.seekTo(seconds,true);
    if(play)this.player.playVideo();
    this.tick(true);
  }
  seekBy(delta){this.seek(this.time()+delta);}
  setSiblings(prev,next){this.$('prev').hidden=!prev;this.$('next').hidden=!next;this.$('prev').title=prev?t('이전 영상: {title}',{title:prev}):'';this.$('next').title=next?t('다음 영상: {title}',{title:next}):'';}
  tick(force=false){
    if(this.disposed||!this.ready)return;
    const t=this.time();
    this.$('clock').textContent=this.clockText(t);
    const index=cueAt(this.cues,t);
    if(index!==this.current||force){
      this.cues[this.current]?.el.removeAttribute('data-librememo-yt-now');this.current=index;
      const cue=this.cues[index];
      if(cue){cue.el.setAttribute('data-librememo-yt-now','');this.$('now').textContent=cue.text;}else this.$('now').textContent='';
      // Following keeps the playing line in the middle of the subtitle area.
      if(cue&&this.follow&&(this.playing||force)&&Date.now()>this.quietUntil)this.reveal(true);
    }
    if(this.playing&&!this.loopState?.active&&Math.abs(t-this.savedAt)>=5)this.remember();
  }
  /** Scroll the current cue into view only when it has left the visible area. */
  reveal(always=false,behavior='smooth'){
    const cue=this.cues[this.current];if(!cue)return;this.ensureCenterSpace();this.centerMargins();
    const frame=this.reader.frame.getBoundingClientRect(),scale=frame.width/(this.reader.frame.offsetWidth||frame.width)||1,rect=cue.el.getBoundingClientRect(),view=this.reader.viewport.getBoundingClientRect();
    const top=frame.top+rect.top*scale,bottom=frame.top+rect.bottom*scale;
    if(always||top<view.top+16||bottom>view.bottom-16)cue.el.scrollIntoView({block:'center',behavior});
  }
  /** Scale of the subtitle frame on screen (reader zoom). */
  frameScale(){const frame=this.reader.frame,r=frame?.getBoundingClientRect?.();return r?.width&&frame.offsetWidth?r.width/frame.offsetWidth:1;}
  /**
   * Room after the last line so the closing subtitles can also scroll to the middle.
   * It is app UI (stripped when saving) and comes after all text, so nothing moves.
   */
  ensureCenterSpace(){
    const doc=this.reader.doc,body=doc?.body;if(!body||!this.reader.viewport)return;
    let space=doc.getElementById('librememo-yt-center-space');
    if(!space){space=doc.createElement('div');space.id='librememo-yt-center-space';for(const name of ['data-librememo-ui','data-librememo-preview','aria-hidden'])space.setAttribute(name,name==='aria-hidden'?'true':'');space.style.cssText='display:block;margin:0;padding:0;border:0;pointer-events:none';}
    if(space.parentNode!==body||body.lastElementChild!==space)body.append(space);
    const px=Math.round((this.reader.viewport.clientHeight||0)/2/this.frameScale())+'px';
    if(space.style.height!==px){space.style.height=px;this.reader.measure?.();}
  }
  /** Top padding of the subtitle area and the part a low toolbar covers, in screen px. */
  visibleCuts(){
    const viewport=this.reader.viewport,style=viewport?.ownerDocument?.defaultView?.getComputedStyle?.(viewport);
    const top=parseFloat(style?.paddingTop)||0,host=this.tab.host,bar=host?.ownerDocument?.getElementById?.('toolbar');
    let bottom=0;
    if(bar&&!bar.hidden&&viewport?.getBoundingClientRect){const v=viewport.getBoundingClientRect(),t=bar.getBoundingClientRect();if(t.height&&t.top+t.height/2>=v.top+v.height/2&&t.top<v.bottom)bottom=Math.ceil(v.bottom-t.top)+4;}
    return {top,bottom};
  }
  /**
   * "Centre" means the middle of what is visible: scroll margins on the playing line
   * shift block:'center' by the padding above and the toolbar below. The rule sits in
   * app UI that saving drops, so nothing is written into the document.
   */
  centerMargins(){
    const doc=this.reader.doc;if(!doc?.head)return;
    const {top,bottom}=this.visibleCuts(),scale=this.frameScale(),css=`[data-librememo-yt-now]{scroll-margin:${Math.round(top/scale)}px 0 ${Math.round(bottom/scale)}px}`;
    let style=doc.getElementById('librememo-yt-center-style');
    if(!style){style=doc.createElement('style');style.id='librememo-yt-center-style';style.setAttribute('data-librememo-ui','');style.setAttribute('data-librememo-preview','');doc.head.append(style);}
    if(style.textContent!==css)style.textContent=css;
  }
  /** Height of one subtitle line on screen, with its row spacing. */
  subtitleLine(){
    const el=this.cues?.[this.current]?.el||this.cues?.[0]?.el;if(!el)return 40;
    const style=el.ownerDocument?.defaultView?.getComputedStyle?.(el),line=parseFloat(style?.lineHeight)||parseFloat(style?.fontSize)*1.5||24;
    const pad=(parseFloat(style?.paddingTop)||0)+(parseFloat(style?.paddingBottom)||0);
    return Math.ceil((line+pad)*this.frameScale())+8;
  }
  remember(now=false){
    const t=this.time();if(!Number.isFinite(t))return;this.savedAt=t;
    this.reader.metadata.view={...this.reader.metadata.view,mediaTime:Math.round(t*10)/10};
    this.callbacks.onTime(now);
  }
  bookmark(){
    const cue=this.cues[this.current]||this.cues[cueAt(this.cues,this.time())];
    const at=cue?cue.start:this.time(),title=(clock(at)+' '+(cue?.text||'')).replace(/\s+/g,' ').trim().slice(0,80);
    if(cue)cue.el.scrollIntoView({block:'start'});
    // Let the scroll settle so the bookmark records this cue's place.
    requestAnimationFrame(()=>requestAnimationFrame(()=>this.callbacks.onBookmark(title)));
  }
  // Video height: a share of the window height, chosen by dragging the strip under the
  // video bar (double-click resets, arrow keys step). Width follows at 16:9.
  bindResize(){
    const handle=this.pane.querySelector('.youtube-resize');this.videoShare=pref('height',0,v=>v>=VIDEO_SHARE_MIN&&v<=VIDEO_SHARE_MAX)||null;
    this.applyVideoHeight();
    this.onWindowResize=()=>{this.applyVideoHeight();if(this.loopOpen)this.positionLoopPopover();};window.addEventListener('resize',this.onWindowResize);
    // Tab activation, sidebar resizing and wrapping controls can change the
    // available height without resizing the browser window.
    if(typeof ResizeObserver!=='undefined'){
      this.sizeObserver=new ResizeObserver(()=>{if(!this.disposed)this.applyVideoHeight();});
      if(this.tab.host)this.sizeObserver.observe(this.tab.host);
      const bar=this.pane.querySelector('.youtube-bar');if(bar)this.sizeObserver.observe(bar);
    }
    const height=()=>this.video.getBoundingClientRect().height;
    const set=(px,save)=>{this.videoShare=clampShare(px/window.innerHeight);this.applyVideoHeight();if(save)savePref('height',this.videoShare);};
    let drag=null;
    handle.onpointerdown=event=>{
      if(event.button!==0||this.pane.classList.contains('youtube-collapsed'))return;event.preventDefault();
      drag={id:event.pointerId,y:event.clientY,start:height()};handle.setPointerCapture?.(event.pointerId);this.pane.classList.add('youtube-resizing');
    };
    handle.onpointermove=event=>{if(drag&&event.pointerId===drag.id)set(drag.start+event.clientY-drag.y,false);};
    const end=event=>{if(!drag||event.pointerId!==drag.id)return;drag=null;handle.releasePointerCapture?.(event.pointerId);this.pane.classList.remove('youtube-resizing');if(this.videoShare)savePref('height',this.videoShare);};
    handle.onpointerup=end;handle.onpointercancel=end;handle.onlostpointercapture=end;
    handle.ondblclick=()=>{this.videoShare=null;savePref('height',0);this.applyVideoHeight();};
    handle.onkeydown=event=>{
      const step=event.key==='ArrowUp'?-1:event.key==='ArrowDown'?1:0;
      if(event.key==='Home'||event.key==='Enter'){event.preventDefault();handle.ondblclick();return;}
      if(!step)return;event.preventDefault();set(height()+step*window.innerHeight*.05,true);
    };
  }
  /**
   * Tallest the video may be: the rest of the document pane minus the video bar, the
   * resize strip and one subtitle line, so at least one line of subtitles stays visible.
   */
  videoRoom(){
    const host=this.tab.host,pane=this.pane,style=host?.ownerDocument?.defaultView?.getComputedStyle?.(host);
    const bar=pane.querySelector('.youtube-bar')?.offsetHeight||0,strip=pane.querySelector('.youtube-resize')?.offsetHeight||0;
    let height=host?.clientHeight||window.innerHeight;
    const rect=host?.getBoundingClientRect?.();
    if(rect?.height>0){
      const main=host.closest?.('#main')?.getBoundingClientRect(),view=window.visualViewport;
      const top=Math.max(rect.top,main?.top??0,view?.offsetTop||0);
      const bottom=Math.min(rect.bottom,main?.bottom??Infinity,(view?.offsetTop||0)+(view?.height||window.innerHeight));
      height=Math.min(height,Math.max(0,bottom-top));
    }
    const viewport=this.reader?.viewport,subStyle=viewport?.ownerDocument?.defaultView?.getComputedStyle?.(viewport);
    const pad=parseFloat(subStyle?.paddingTop)||0,bottomPad=parseFloat(subStyle?.paddingBottom)||0;
    // Flex items cannot shrink below their padding. Leave that space as well as
    // one visible subtitle line, so focusing the resize control cannot scroll
    // the video top out of the clipped document area.
    const subtitles=Math.max(pad+this.subtitleLine()+this.toolbarOverlap(),pad+bottomPad);
    return Math.max(0,height-(parseFloat(style?.paddingTop)||0)-(parseFloat(style?.paddingBottom)||0)-bar-strip-1-subtitles);
  }
  /** Bottom part of the document pane covered by the floating annotation toolbar, when it sits low. */
  toolbarOverlap(){
    const host=this.tab.host,bar=host?.ownerDocument?.getElementById?.('toolbar');
    if(!bar||bar.hidden||!host.getBoundingClientRect)return 0;
    const h=host.getBoundingClientRect(),t=bar.getBoundingClientRect();
    if(!t.height||t.top+t.height/2<h.top+h.height/2||t.top>=h.bottom)return 0;
    return Math.ceil(h.bottom-t.top)+4;
  }
  applyVideoHeight(){
    const pane=this.pane,handle=pane.querySelector('.youtube-resize');
    if(!this.videoShare){
      // The default size (40% of the window) also gives way to one subtitle line on short windows.
      const room=this.videoRoom(),natural=Math.min(.4*window.innerHeight,(pane.clientWidth||Infinity)*9/16);
      if(natural>room){pane.setAttribute('data-yt-sized','');pane.style.setProperty('--yt-video-h',Math.floor(room)+'px');}
      else{pane.removeAttribute('data-yt-sized');pane.style.removeProperty('--yt-video-h');}
    }
    else{
      const px=Math.floor(Math.max(0,Math.min(Math.max(VIDEO_MIN_PX,this.videoShare*window.innerHeight),(pane.clientWidth||Infinity)*9/16,this.videoRoom())));
      pane.setAttribute('data-yt-sized','');pane.style.setProperty('--yt-video-h',px+'px');
    }
    if(this.follow&&this.cues?.length&&this.reader?.doc)globalThis.requestAnimationFrame?.(()=>{if(!this.disposed)this.reveal(true,'auto');});
    const now=Math.round(this.video.getBoundingClientRect?.().height||0);
    handle?.setAttribute('aria-valuenow',String(now));handle?.setAttribute('aria-valuetext',this.videoShare?t('영상 높이 {n}px',{n:now}):t('기본 크기'));
  }
  dispose(){
    document.removeEventListener('visibilitychange',this.onPageVisibility);
    if(this.onLoopOutside)document.removeEventListener('pointerdown',this.onLoopOutside,true);
    if(this.loopTimer){clearInterval(this.loopTimer);this.loopTimer=0;}
    this.notes?.remove();
    if(this.disposed)return;this.disposed=true;this.sizeObserver?.disconnect();window.removeEventListener('resize',this.onWindowResize);window.removeEventListener('blur',this.onWindowBlur);window.removeEventListener('focus',this.onWindowFocus);clearInterval(this.timer);clearTimeout(this.tapTimer);document.removeEventListener('keydown',this.onFullscreenKey);this.visibility.disconnect();document.removeEventListener('click',this.onOutlineClick,true);
    if(this.ready)this.remember(true);
    try{this.player?.destroy?.();}catch{}
    for(const type of ['wheel','touchmove','keydown'])this.reader.viewport?.removeEventListener(type,this.onUserScroll);
    const doc=this.reader.doc;
    if(doc){doc.removeEventListener('click',this.onDocClick);doc.removeEventListener('pointerdown',this.onDocPointerDown,true);doc.getElementById('librememo-youtube-style')?.remove();doc.querySelectorAll('[data-librememo-yt-now]').forEach(el=>el.removeAttribute('data-librememo-yt-now'));}
    this.pane.remove();this.tab.host.classList.remove('has-youtube');
  }
}
