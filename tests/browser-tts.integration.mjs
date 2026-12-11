import {chooseDocumentExport} from './export-flow.mjs';
// Requires permission to bind localhost and launch a dedicated Chrome process.
// These are real browser checks, separate from the DOM/unit test suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { root, prepareAssets } from '../scripts/assets.mjs';
import { createServer } from '../scripts/server.mjs';
import { launchChrome } from './chrome.mjs';
import { FORMAT_VERSION } from '../public/src/model.js';
test('real Chrome: MemoSuite TTS toolbar in LibreMemo',{timeout:180000},async t=>{
  await prepareAssets();await mkdir(join(root,'test-results'),{recursive:true});const folder=await mkdtemp(join(tmpdir(),'librememo-web-test-'));await cp(join(root,'public'),folder,{recursive:true});await cp(join(root,'tests/fixtures'),join(folder,'fixtures'),{recursive:true});
  const server=createServer(folder);let chrome;
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const url=`http://127.0.0.1:${server.address().port}/`;chrome=await launchChrome();const page=chrome.page;
    await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});await page.navigate(url);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")');
    await t.test('browser navigation and single-file capture',async()=>{
      await page.evaluate(`document.querySelector('#address').value=${JSON.stringify(url+'fixtures/capture.html')};document.querySelector('#address-form').requestSubmit();`);
      await page.waitFor('document.querySelector(".browser-frame")?.contentDocument?.title === "캡처 검증 문서"');
      // A native OPFS FileSystemFileHandle exercises the same browser write and
      // IndexedDB structured-clone contracts as an external picked file.
      await page.evaluate(`window.showSaveFilePicker=async()=>{const root=await navigator.storage.getDirectory();return root.getFileHandle('picked-document.html',{create:true});};`);
      await chooseDocumentExport(page,'html');await page.waitFor('!document.querySelector("#toolbar").hidden && document.querySelector("#status-left").textContent.includes("자동 저장됨")');
      await chooseDocumentExport(page,'html');await page.waitFor(`(async()=>{try{const root=await navigator.storage.getDirectory();return (await(await root.getFileHandle('picked-document.html')).getFile()).size>0;}catch{return false;}})()`);
      const html=await page.evaluate(`(async()=>{const root=await navigator.storage.getDirectory();return (await (await root.getFileHandle('picked-document.html')).getFile()).text();})()`);assert.match(html,/data:image\/svg\+xml;base64/);assert.match(html,/librememo-data/);assert.ok(!html.includes('fixtureLoaded'));
    });
    await t.test('compact toolbar opens without speech and retains all playback controls',async()=>{try {
      await page.evaluate(`window.__speechCalls=[];window.__utterances=[];window.SpeechSynthesisUtterance=class{constructor(text){this.text=text;this.rate=1;this.pitch=1;this.volume=1;this.voice=null;}};const engine=new EventTarget();engine.getVoices=()=>[{voiceURI:'ko-test',name:'Google 한국어',lang:'ko-KR',localService:false},{voiceURI:'junk',name:'eSpeak',lang:'ko-KR',localService:true},{voiceURI:'en-test',name:'Google English',lang:'en-US',localService:false}];engine.cancel=()=>window.__speechCalls.push(['cancel']);engine.speak=u=>{window.__utterances.push(u);window.__speechCalls.push(['speak',u.text,u.lang,u.rate]);u.onstart?.();};void Object.defineProperty(window,'speechSynthesis',{configurable:true,value:engine});`);
      await page.evaluate(`(()=>{const d=document.querySelector('.document-host:not([hidden]) iframe').contentDocument;const sidebar=d.createElement('aside');sidebar.textContent='읽으면 안 되는 사이드바 목차.';d.body.prepend(sidebar);const toc=d.createElement('nav');toc.textContent='읽으면 안 되는 본문 안 목차.';d.querySelector('main').prepend(toc);})()`);
      assert.equal(await page.evaluate('!!document.querySelector("#toolbar [data-action=speak],#toolbar [data-action=zoom]")'),false);
      await page.click('.document-host:not([hidden]) > [data-librememo-reading-controls] [data-action=speak]');
      await page.waitFor('!!document.querySelector("[data-memo-readaloud]")');
      assert.deepEqual(await page.evaluate('window.__speechCalls'),[]);
      assert.deepEqual(await page.evaluate('[...document.querySelectorAll(".mstts-player > button")].map(b=>b.textContent)'),['▶','⏮','⏭','1×','⚙','⏹','✕']);
      assert.deepEqual(await page.evaluate(`(()=>{const s=getComputedStyle(document.querySelector('.mstts-player'));return [s.padding,s.gap,s.borderRadius,s.fontSize,s.fontWeight,s.position];})()`),['0px 3px','1px','999px','10px','600','fixed']);
      assert.equal(await page.evaluate(`(()=>{const bar=document.querySelector('.mstts-player'),r=bar.getBoundingClientRect();return r.height===20&&r.width<185&&[...bar.querySelectorAll(':scope > button')].every(b=>b.getBoundingClientRect().height===18);})()`),true);
      await page.click('.mstts-player [aria-label="낭독 설정"]');
      await page.waitFor('!!document.querySelector(".mstts-panel")');
      await page.click('.mstts-select-trigger[aria-label="음성"]');
      assert.deepEqual(await page.evaluate('[...document.querySelectorAll("[role=option]")].map(b=>b.textContent.replace("✓",""))'),['자동 (UI 언어)','Google 한국어']);
      await page.evaluate(`document.querySelectorAll('[role=option]')[1].click();`);
      assert.equal(await page.evaluate('localStorage.getItem("msuite_tts_voice_ko")'),'ko-test');
      await writeFile(join(root,'test-results/reading-controls-tts-desktop.png'),await page.screenshot());
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      await page.waitFor('window.__utterances.length===1');
      assert.equal(await page.evaluate('window.__utterances[0].voice.voiceURI'),'ko-test');
      assert.equal(await page.evaluate('!!document.querySelector(".mstts-panel")'),false);
      assert.equal(await page.evaluate('!!document.querySelector(".document-host:not([hidden]) iframe").contentWindow.CSS.highlights.get("mstts")'),true);
      const first=await page.evaluate('window.__utterances[0].text');
      assert.equal(first,'캡처 검증 문서');
      await page.click('.mstts-player [aria-label="일시정지"]');
      await page.evaluate('window.__utterances[0].onend()');
      assert.equal(await page.evaluate('window.__utterances.length'),1);
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      assert.equal(await page.evaluate('window.__utterances.at(-1).text'),first);
      await page.click('.mstts-player [aria-label="다음 문장"]');
      assert.notEqual(await page.evaluate('window.__utterances.at(-1).text'),first);
      await page.click('.mstts-player [aria-label="이전 문장"]');
      assert.equal(await page.evaluate('window.__utterances.at(-1).text'),first);
      await page.click('.mstts-player [aria-label="읽는 속도"]');
      assert.equal(await page.evaluate('localStorage.getItem("msuite_tts_rate")'),'1.25');
      await page.click('.mstts-player [aria-label="정지"]');
      assert.equal(await page.evaluate('!!document.querySelector(".mstts-player")'),true);
      assert.equal(await page.evaluate('!!document.querySelector(".document-host:not([hidden]) iframe").contentWindow.CSS.highlights.get("mstts")'),false);
      await page.click('.mstts-player [aria-label="낭독 설정"]');
      await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      assert.equal(await page.evaluate('!!document.querySelector(".mstts-panel")'),false);
      assert.equal(await page.evaluate('!!document.querySelector(".mstts-player")'),true);
      await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      assert.equal(await page.evaluate('!!document.querySelector(".mstts-player")'),false);
      await page.click('.document-host:not([hidden]) > [data-librememo-reading-controls] [data-action=speak]');
      assert.equal(await page.evaluate(`document.querySelector('.mstts-player [aria-label="읽는 속도"]').textContent`),'1.25×');
      await page.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
      await page.click('.mstts-player [aria-label="낭독 설정"]');
      await writeFile(join(root,'test-results/reading-controls-tts-mobile.png'),await page.screenshot());
      assert.equal(await page.evaluate(`(()=>{const r=document.querySelector('.mstts-player').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;})()`),true);
      await page.click('.mstts-player [aria-label="낭독 설정"]');
      // Real pointer drag, not a CSS-only position change.
      const grip=await page.evaluate(`(()=>{const r=document.querySelector('.mstts-grip').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
      await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x:grip.x,y:grip.y,button:'left',clickCount:1});
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:grip.x+32,y:150,button:'left',buttons:1});
      await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:grip.x+32,y:150,button:'left',clickCount:1});
      const moved=await page.evaluate('document.querySelector(".mstts-player").getBoundingClientRect().top');
      assert.ok(moved<200);
      await page.click('.mstts-player [aria-label="플레이어 닫기"]');await page.click('.document-host:not([hidden]) > [data-librememo-reading-controls] [data-action=speak]');
      assert.equal(await page.evaluate('document.querySelector(".mstts-player").getBoundingClientRect().top'),moved);
      await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
      await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'f',code:'KeyF',windowsVirtualKeyCode:70});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'f',code:'KeyF',windowsVirtualKeyCode:70});
      await page.waitFor('document.querySelector("#app").classList.contains("reader-focus")');
      assert.equal(await page.evaluate('document.querySelector("#app").contains(document.querySelector(".mstts-player"))'),true);
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      const count=await page.evaluate('window.__utterances.length');
      await page.click('.mstts-player [aria-label="플레이어 닫기"]');
      await page.evaluate('window.__utterances.at(-1).onend()');assert.equal(await page.evaluate('window.__utterances.length'),count);
      await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await page.waitFor('!document.querySelector("#app").classList.contains("reader-focus")');
      await page.click('.document-host:not([hidden]) > [data-librememo-reading-controls] [data-action=speak]');await page.click('#library-tab');
      assert.equal(await page.evaluate('!!document.querySelector(".mstts-player")'),false);
      assert.equal(await page.evaluate('window.__utterances.some(u=>u.text.includes("읽으면 안 되는"))'),false);
      assert.equal(chrome.errors.length,0,chrome.errors.join('\n'));
      }catch(error){console.error(error,chrome.errors,await page.evaluate('({toast:document.querySelector("#toast")?.textContent,bar:document.querySelector(".mstts-player")?.outerHTML,calls:window.__speechCalls})'));throw error;}
    });
    await t.test('pause, scroll and play starts at topmost visible line and preserves visible scroll position',async()=>{
      const lines=Array.from({length:45},(_,i)=>i===8
        ?'<p id="multi-line">다문장 첫째 줄입니다.<br>다문장 둘째 줄입니다.<br>다문장 셋째 줄입니다.</p>'
        :`<p id="row-${i}">스크롤 검증 문장 ${i}입니다.</p>`).join('');
      const html=`<!doctype html><html lang="ko"><head><title>TTS 최상단 줄 검증</title><style>html,body{margin:0;font:16px/24px system-ui}main{padding:12px 24px 800px}p{margin:0 0 4px}</style></head><body><main data-tts-root>${lines}</main></body></html>`;
      await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
      await page.evaluate(`(()=>{window.__utterances=[];const t=new DataTransfer();t.items.add(new File([${JSON.stringify(html)}],'tts-top-line.html',{type:'text/html'}));const input=document.querySelector('#file-input');input.files=t.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await page.waitFor('document.querySelector(".document-host:not([hidden]) iframe")?.contentDocument?.title==="TTS 최상단 줄 검증"&&document.querySelector(".document-host:not([hidden]) iframe")?.style.visibility==="visible"');
      await page.click('.document-host:not([hidden]) > [data-librememo-reading-controls] [data-action=speak]');
      await page.waitFor('!!document.querySelector(".mstts-player")');
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      await page.waitFor('window.__utterances.length===1');
      assert.equal(await page.evaluate('window.__utterances.at(-1).text'),'스크롤 검증 문장 0입니다.');
      await page.click('.mstts-player [aria-label="일시정지"]');

      // Scroll row-5 right to the very top of the viewport (+4px) so row-4 is offscreen above and row-6 is 2nd line.
      const readScroll=()=>page.evaluate(`(()=>{const v=document.querySelector('.document-host:not([hidden]) .reader-viewport'),f=v.querySelector('iframe'),scale=f.getBoundingClientRect().width/f.offsetWidth;return v.classList.contains('reader-native-scroll')?f.contentWindow.scrollY*scale:v.scrollTop;})()`);
      const scrollTargetToTop=expr=>page.evaluate(`(()=>{
        const v=document.querySelector('.document-host:not([hidden]) .reader-viewport'),f=v.querySelector('iframe'),d=f.contentDocument;
        const b=f.getBoundingClientRect(),scale=b.width/f.offsetWidth,targetY=${expr};
        const delta=b.top+targetY*scale-(v.getBoundingClientRect().top+4);
        if(v.classList.contains('reader-native-scroll'))d.defaultView.scrollBy(0,delta/scale);else v.scrollTop+=delta;
      })()`);
      await scrollTargetToTop('d.getElementById("row-5").getBoundingClientRect().top');
      await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
      const scrolledTop=await readScroll();
      assert.ok(scrolledTop>50);
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      assert.equal(await page.evaluate('window.__utterances.at(-1).text'),'스크롤 검증 문장 5입니다.');
      assert.ok(Math.abs((await readScroll())-scrolledTop)<1,'topmost visible line must not trigger forced scroll');

      // Pause and scroll halfway into #multi-line so its 2nd line is the topmost visible line.
      await page.click('.mstts-player [aria-label="일시정지"]');
      await scrollTargetToTop('d.getElementById("multi-line").getBoundingClientRect().top+25');
      await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
      const multiScrollTop=await readScroll();
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      assert.equal(await page.evaluate('window.__utterances.at(-1).text'),'다문장 둘째 줄입니다.');
      assert.ok(Math.abs((await readScroll())-multiScrollTop)<1,'partially scrolled paragraph keeps user scrollTop');

      // Advance while lines remain above the bottommost toolbar row -> scroll stays untouched;
      // once the 2nd-to-last visible line finishes and TTS reaches the bottommost visible line, it scrolls immediately.
      for(let step=0;step<6;step++){
        await page.evaluate('window.__utterances.at(-1).onend()');
        assert.ok(Math.abs((await readScroll())-multiScrollTop)<1);
      }
      const lineScreenBottom=text=>page.evaluate(`(()=>{
        const v=document.querySelector('.document-host:not([hidden]) .reader-viewport'),f=v.querySelector('iframe'),d=f.contentDocument;
        const b=f.getBoundingClientRect(),scale=b.width/f.offsetWidth,vpBottom=v.getBoundingClientRect().top+v.clientHeight;
        const p=[...d.querySelectorAll('main p')].find(el=>el.textContent.trim()===${JSON.stringify(text)});
        return p?{bottom:b.top+p.getBoundingClientRect().bottom*scale,vpBottom}:null;
      })()`);
      let autoScrolled=false,scrolledBeforeOffscreen=false,prevBottom=null;
      for(let step=0;step<35;step++){
        const curText=await page.evaluate('window.__utterances.at(-1).text');
        const curPos=await lineScreenBottom(curText);
        const m=curText.match(/^스크롤 검증 문장 (\d+)입니다\.$/);
        const nextPos=m?await lineScreenBottom(`스크롤 검증 문장 ${Number(m[1])+1}입니다.`):null;
        await page.evaluate('window.__utterances.at(-1).onend()');
        if((await readScroll())>multiScrollTop+100){
          autoScrolled=true;
          prevBottom=curPos;
          scrolledBeforeOffscreen=!!nextPos&&nextPos.bottom<=nextPos.vpBottom+2;
          break;
        }
      }
      assert.equal(autoScrolled,true,'advancing past 2nd-to-last visible line scrolls into view');
      assert.ok(prevBottom&&prevBottom.vpBottom-prevBottom.bottom>=24,'2nd-to-last line stayed clear of bottom toolbar row');
      assert.equal(scrolledBeforeOffscreen,true,'scrolls upon reaching the bottommost visible line rather than after reading it');
      await page.click('.mstts-player [aria-label="플레이어 닫기"]');
    });
    // 2026-12-11: 「읽는 부분이 화면과 맞지 않는 현상」, 「두세 번 눌러야 pause가 되는 때도 있음」.
    await t.test('a network voice, a highlight, folded sections and a long document under a running read',async()=>{try{
      // Chrome's "Google …" network voices as measured (Chrome 158, the engine's own audio watched):
      // audio is fetched before it plays; a cancel() during the fetch reaches the page but not the
      // engine, which plays the sentence anyway; a speak() of anything makes the engine drop it.
      // An utterance at volume 0 is the player's flush: nobody hears it.
      await page.evaluate(`window.__utterances=[];window.__net=(()=>{
        const state={fetching:null,playing:null,queue:[]},heard=[],flushes=[],audible=u=>u.volume!==0&&!!String(u.text).trim(),engine=new EventTarget();
        engine.getVoices=()=>[{voiceURI:'ko-test',name:'Google 한국어',lang:'ko-KR',localService:false},{voiceURI:'en-test',name:'Google US English',lang:'en-US',localService:false}];
        Object.defineProperties(engine,{speaking:{get:()=>!!(state.fetching?.page||state.playing?.page)},pending:{get:()=>state.queue.length>0}});
        engine.speak=u=>{(audible(u)?window.__utterances:flushes).push(u);if(state.fetching?.page||state.playing?.page){state.queue.push(u);return;}state.playing=null;state.fetching={u,page:true};};
        engine.cancel=()=>{for(const u of state.queue.splice(0))u.onerror?.({error:'canceled'});if(state.playing?.page){const {u}=state.playing;state.playing=null;u.onerror?.({error:'interrupted'});}const f=state.fetching;if(f?.page){f.page=false;f.u.onerror?.({error:'interrupted'});}};
        Object.defineProperty(window,'speechSynthesis',{configurable:true,value:engine});
        return {heard,flushes,
          fetched(){const f=state.fetching;if(!f)return null;state.fetching=null;state.playing=f;if(audible(f.u))heard.push(f.u.text);if(f.page)f.u.onstart?.({});return audible(f.u)?f.u.text:'';},
          finish(){const q=state.playing;if(!q)return;state.playing=null;if(q.page)q.u.onend?.({});if(!state.fetching&&state.queue.length)state.fetching={u:state.queue.shift(),page:true};},
          sounding:()=>state.playing&&audible(state.playing.u)?state.playing.u.text:null,
          fetching:()=>state.fetching&&audible(state.fetching.u)?state.fetching.u.text:null};
      })();`);
      const frame='document.querySelector(".document-host:not([hidden]) iframe")',doc=frame+'.contentDocument';
      const net=name=>page.evaluate(`window.__net.${name}()`);
      const fetching=text=>page.waitFor(`window.__net.fetching()===${JSON.stringify(text)}`);
      // One sentence is read to its end; the next is then being fetched.
      const read=async(text,next)=>{assert.equal(await net('fetched'),text);await net('finish');if(next)await fetching(next);};
      const painted=()=>page.evaluate(`(()=>{const h=${frame}.contentWindow.CSS.highlights.get('mstts');return h?[...h].map(r=>r.toString()).join('').replace(/\\s+/g,' ').trim():null;})()`);
      const open=async(html,name,title)=>{
        await page.evaluate(`(()=>{const t=new DataTransfer();t.items.add(new File([${JSON.stringify(html)}],${JSON.stringify(name)},{type:'text/html'}));const input=document.querySelector('#file-input');input.files=t.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        await page.waitFor(`${frame}?.contentDocument?.title===${JSON.stringify(title)}&&${frame}?.style.visibility==="visible"`);
        await page.click('.document-host:not([hidden]) > [data-librememo-reading-controls] [data-action=speak]');
        await page.waitFor('!!document.querySelector(".mstts-player")');
      };
      const style='<style>html,body{margin:0;font:16px/24px system-ui}main{padding:12px 24px 800px}p{margin:0 0 4px}</style>';
      await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
      await open(`<!doctype html><html lang="ko"><head><title>TTS 낭독 흐름 검증</title>${style}</head><body><main data-tts-root><p id="lead">첫 번째 문장입니다. 두 번째 문장입니다. 세 번째 문장입니다. 네 번째 문장입니다.</p><details id="closed"><summary>접힌 풀이의 제목입니다.</summary><p>접혀서 보이지 않는 풀이입니다.</p><details open><summary>안쪽 제목입니다.</summary><p>안쪽 풀이입니다.</p></details></details><details id="opened" open><summary>펼친 풀이의 제목입니다.</summary><p>펼쳐서 보이는 풀이입니다.</p></details><details id="kept"><summary>끝까지 접어 둔 풀이의 제목입니다.</summary><p>끝까지 접어 둔 풀이입니다.</p></details><p>마지막 문단입니다.</p></main></body></html>`,'tts-flow.html','TTS 낭독 흐름 검증');
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      await fetching('첫 번째 문장입니다.');
      // ⏸ between two sentences: the next one's audio is on its way, and must not sound.
      await read('첫 번째 문장입니다.','두 번째 문장입니다.');
      await page.click('.mstts-player [aria-label="일시정지"]');
      await net('fetched');
      assert.equal(await net('sounding'),null,'a pause between two sentences must not let the next sentence sound');
      await net('finish');
      assert.deepEqual(await page.evaluate('window.__net.heard'),['첫 번째 문장입니다.']);
      assert.equal(await page.evaluate('window.__net.flushes.length'),1);
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      assert.equal(await net('fetched'),'두 번째 문장입니다.','play reads the paused sentence from its start');
      assert.equal(await net('sounding'),'두 번째 문장입니다.');
      assert.equal(await painted(),'두 번째 문장입니다.');
      // A highlight made with the real button while the voice reads: the paragraph's text node is cut in three.
      await page.evaluate(`(()=>{const d=${doc},node=d.querySelector('#lead').firstChild,at=node.data.indexOf('세 번째'),r=d.createRange();r.setStart(node,at);r.setEnd(node,at+4);const s=d.getSelection();s.removeAllRanges();s.addRange(r);d.dispatchEvent(new Event('selectionchange'));})()`);
      await page.click('#toolbar [data-action=highlight]');
      await page.waitFor(`!!${doc}.querySelector('#lead [data-librememo-mark]')`);
      assert.equal(await net('sounding'),'두 번째 문장입니다.','highlighting must not stop the voice');
      await net('finish');await fetching('세 번째 문장입니다.');
      assert.equal(await painted(),'세 번째 문장입니다.','the sentence that runs through the new highlight is marked whole');
      await read('세 번째 문장입니다.','네 번째 문장입니다.');
      assert.equal(await painted(),'네 번째 문장입니다.','the sentence after the highlight is marked too');
      await read('네 번째 문장입니다.','접힌 풀이의 제목입니다.');
      // The folded section is opened under its own title while the voice reads that title: the
      // text that was folded is read next, not stepped over.
      assert.equal(await net('fetched'),'접힌 풀이의 제목입니다.');
      const total=()=>page.evaluate(`Number(document.querySelector('.mstts-player').textContent.match(/\\d+\\/(\\d+)/)?.[1])`),before=await total();
      await page.evaluate(`${doc}.querySelector('#closed > summary').click()`);
      await page.waitFor(`${doc}.querySelector('#closed').open&&Number(document.querySelector('.mstts-player').textContent.match(/\\d+\\/(\\d+)/)?.[1])===${before+3}`);
      assert.equal(await painted(),'접힌 풀이의 제목입니다.','the title being read stays marked');
      await net('finish');await fetching('접혀서 보이지 않는 풀이입니다.');
      await read('접혀서 보이지 않는 풀이입니다.','안쪽 제목입니다.');
      await read('안쪽 제목입니다.','안쪽 풀이입니다.');
      await read('안쪽 풀이입니다.','펼친 풀이의 제목입니다.');
      await read('펼친 풀이의 제목입니다.','펼쳐서 보이는 풀이입니다.');
      assert.equal(await net('fetched'),'펼쳐서 보이는 풀이입니다.');
      assert.equal(await painted(),'펼쳐서 보이는 풀이입니다.');
      // The section being read is folded: its highlight goes, and the read moves on to what is on screen.
      await page.evaluate(`${doc}.querySelector('#opened > summary').click()`);
      await page.waitFor(`!${doc}.querySelector('#opened').open&&!${frame}.contentWindow.CSS.highlights.get('mstts')`);
      // A section that stays folded is not read; its own title is.
      await net('finish');await fetching('끝까지 접어 둔 풀이의 제목입니다.');
      await read('끝까지 접어 둔 풀이의 제목입니다.','마지막 문단입니다.');
      assert.equal(await net('fetched'),'마지막 문단입니다.');assert.equal(await painted(),'마지막 문단입니다.');
      assert.deepEqual(await page.evaluate('window.__net.heard'),['첫 번째 문장입니다.','두 번째 문장입니다.','세 번째 문장입니다.','네 번째 문장입니다.','접힌 풀이의 제목입니다.','접혀서 보이지 않는 풀이입니다.','안쪽 제목입니다.','안쪽 풀이입니다.','펼친 풀이의 제목입니다.','펼쳐서 보이는 풀이입니다.','끝까지 접어 둔 풀이의 제목입니다.','마지막 문단입니다.']);
      await page.click('.mstts-player [aria-label="플레이어 닫기"]');
      // The sentence list used to stop at 4,000: further down, ▶ read the first sentence of the document.
      const rows=5000,at=4500;
      await page.evaluate('window.__net.heard.length=0');
      await open(`<!doctype html><html lang="ko"><head><title>TTS 긴 문서 검증</title>${style}</head><body><main data-tts-root>${Array.from({length:rows},(_,i)=>`<p id="row-${i}">긴 문서 문장 ${i}입니다.</p>`).join('')}</main></body></html>`,'tts-long.html','TTS 긴 문서 검증');
      await page.evaluate(`(()=>{
        const v=document.querySelector('.document-host:not([hidden]) .reader-viewport'),f=v.querySelector('iframe'),d=f.contentDocument;
        const b=f.getBoundingClientRect(),scale=b.width/f.offsetWidth,targetY=d.getElementById('row-${at}').getBoundingClientRect().top;
        const delta=b.top+targetY*scale-(v.getBoundingClientRect().top+4);
        if(v.classList.contains('reader-native-scroll'))d.defaultView.scrollBy(0,delta/scale);else v.scrollTop+=delta;
      })()`);
      await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
      const began=Date.now();
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      await page.waitFor('window.__net.fetching()!==null');
      assert.equal(await net('fetching'),`긴 문서 문장 ${at}입니다.`,'play far down a long document reads the sentence on screen');
      assert.match(await page.evaluate('document.querySelector(".mstts-player").textContent'),new RegExp(`${at+1}/${rows}(?!\\d)`));
      assert.ok(Date.now()-began<3000,'starting far down a long document must not take seconds: '+(Date.now()-began)+'ms');
      await read(`긴 문서 문장 ${at}입니다.`,`긴 문서 문장 ${at+1}입니다.`);
      assert.equal(await painted(),`긴 문서 문장 ${at+1}입니다.`);
      await page.click('.mstts-player [aria-label="플레이어 닫기"]');
      // A long formula comes to more words than one utterance takes: they are said in parts. The
      // parts belong to the sentence being read — a section opened further down while one sounds
      // makes the list again and must not cost the parts still to be said (the read used to go on
      // with the next sentence), and the counter stays on the sentence.
      await page.evaluate('window.__net.heard.length=0');
      const hidden='position:absolute;clip:rect(1px,1px,1px,1px);overflow:hidden;height:1px;width:1px',terms=300;
      await open(`<!doctype html><html lang="ko"><head><title>TTS 긴 수식 검증</title>${style}</head><body><main data-tts-root><p>첫 문단입니다.</p><p>합은 <span class="katex"><span class="katex-mathml" style="${hidden}"><math><semantics><mrow></mrow><annotation encoding="application/x-tex">${Array.from({length:terms},(_,i)=>`x_{${i+1}}`).join(' + ')}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">(수식)</span></span> 입니다.</p><p>가 문단입니다.</p><details id="late"><summary>풀이의 제목입니다.</summary><p>풀이입니다.</p></details></main></body></html>`,'tts-formula.html','TTS 긴 수식 검증');
      // The next utterance the engine is handed begins to sound. (A flush — the player's silent utterance — is played through first.)
      const next=async()=>{
        for(let k=0;k<100;k++){
          if(await net('fetching')!==null)return net('fetched');
          if(await net('fetched')==='')await net('finish');else await page.evaluate('new Promise(r=>setTimeout(r,20))');
        }
        assert.fail('the player handed the engine nothing');
      };
      const number=()=>page.evaluate(`document.querySelector('.mstts-player').textContent.match(/\\d+\\/\\d+/)?.[0]`);
      const said=parts=>parts.join(' ').match(/\d+/g).map(Number);
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      assert.equal(await next(),'첫 문단입니다.');await net('finish');
      const korean=[await next()],counted=await number();
      assert.ok(korean[0].startsWith('합은 x 1 더하기')&&korean[0].length<=500,'the first part of the long speech: '+korean[0].slice(0,40)+' ('+korean[0].length+')');
      await net('finish');korean.push(await next());
      assert.ok(!korean[1].startsWith('합은')&&/더하기/.test(korean[1]),'its second part: '+korean[1].slice(0,40));
      await page.evaluate(`${doc}.querySelector('#late > summary').click()`);
      await page.waitFor(`${doc}.querySelector('#late').open&&document.querySelector('.mstts-player').textContent.match(/\\d+\\/\\d+/)?.[0]!==${JSON.stringify(counted)}`);
      assert.equal((await number()).split('/')[0],counted.split('/')[0],'the counter stays on the sentence while its parts are said');
      assert.equal(await net('sounding'),korean[1],'opening a section must not stop the voice');
      await net('finish');korean.push(await next());
      assert.ok(/더하기/.test(korean[2])&&!korean[2].startsWith('합은')&&said(korean.slice(2))[0]===said(korean.slice(0,2)).at(-1)+1,'the part after the one that sounded while the section opened: '+korean[2].slice(0,40));
      // ⏸, another reading language in the settings, ▶. The parts were cut from the words of the old
      // language: the new voice cannot say them, and the same part number is another place in the
      // new words. The speech is made again in the new language and said from its first part.
      await page.click('.mstts-player [aria-label="일시정지"]');
      await page.click('.mstts-player [aria-label="낭독 설정"]');
      await page.waitFor('!!document.querySelector(".mstts-panel")');
      await page.click('.mstts-select-trigger[aria-label="언어"]');
      await page.waitFor('!!document.querySelector(".mstts-select-menu [role=option]")');
      await page.evaluate(`[...document.querySelectorAll('.mstts-select-menu [role=option]')].find(item=>item.textContent.startsWith('English')).click()`);
      await page.click('.mstts-player [aria-label="소리내어 읽기"]');
      const english=[await next()];
      assert.ok(/plus/.test(english[0])&&!/더하기/.test(english[0]),'the long speech is said in the reading language now chosen: '+english[0].slice(0,60));
      assert.ok(english[0].startsWith('합은'),'…from its first part, so that none of it is stepped over: '+english[0].slice(0,40));
      assert.equal(await page.evaluate('window.__utterances.at(-1).lang'),'en-US','…by a voice of that language');
      assert.equal((await number()).split('/')[0],counted.split('/')[0],'…under the same sentence number');
      for(let k=0;k<60;k++){await net('finish');const text=await next();if(text==='입니다.')break;english.push(text);}
      assert.ok(english.length>=5&&english.every(part=>part.length<=500&&!/더하기/.test(part)),'every part is in the new language and fits one utterance: '+english.map(part=>part.length).join(', '));
      assert.deepEqual(said(english),Array.from({length:terms},(_,i)=>i+1),'every term of the formula is said once, in order');
      await net('finish');assert.equal(await next(),'가 문단입니다.');
      await net('finish');assert.equal(await next(),'풀이의 제목입니다.');
      await net('finish');assert.equal(await next(),'풀이입니다.','the section opened under the long speech is read');
      await page.click('.mstts-player [aria-label="플레이어 닫기"]');
      assert.equal(chrome.errors.length,0,chrome.errors.join('\n'));
    }catch(error){console.error(error,chrome.errors,await page.evaluate('({toast:document.querySelector("#toast")?.textContent,bar:document.querySelector(".mstts-player")?.textContent,heard:window.__net?.heard,fetching:window.__net?.fetching(),sounding:window.__net?.sounding()})'));throw error;}});
  } finally { await chrome?.close();await new Promise(resolve=>server.close(resolve));await rm(folder,{recursive:true,force:true}); }
});
