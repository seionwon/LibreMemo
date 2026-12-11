import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {createServer} from '../scripts/server.mjs';
import {prepareAssets,root} from '../scripts/assets.mjs';
import {launchChrome,holdSystemClipboard} from './chrome.mjs';
import {installYouTubeFixture} from './youtube-player-fixture.mjs';

test('real Chrome: Pages-only YouTube scene notes repeat, filter, export, edit, undo and survive reload without captions',{timeout:180000},async()=>{
  await prepareAssets();const server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser,releaseClipboard;
  await mkdir(root+'/test-results',{recursive:true});
  try{
    browser=await launchChrome();const {page}=browser,url=process.env.LIBREMEMO_SIDEBAR_TEST_URL||'http://127.0.0.1:'+server.address().port+'/';
    await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});await page.navigate(url);await page.evaluate('('+installYouTubeFixture.toString()+')()');
    const fill=async(selector,value)=>page.evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    const state=()=>page.evaluate(`(async()=>{const s=await import('./src/storage.js'),list=await s.listDocuments(),r=list.find(r=>r.metadata.youtube);return r?{id:r.id,count:list.length,annotations:r.metadata.annotations,bookmarks:r.metadata.bookmarks,body:(await s.getDocument(r.id)).html}:null;})()`);
    const inFrame=expression=>page.evaluate(`(()=>{const d=document.querySelector('.document-host:not([hidden]) iframe').contentDocument;return ${expression};})()`);
    const clickSceneControl=async(id,action)=>{
      const selector=`[data-scene-${action}="${id}"]`;
      const point=await page.evaluate(`(async()=>{
        const frame=document.querySelector('.document-host:not([hidden]) iframe.document-frame'),d=frame.contentDocument;
        const selector=${JSON.stringify(selector)},control=d.querySelector(selector);
        control.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const r=control.getBoundingClientRect(),b=frame.getBoundingClientRect(),scale=b.width/frame.offsetWidth;
        const cx=r.left+r.width/2,cy=r.top+r.height/2;
        const x=b.left+(frame.clientLeft+cx)*scale,y=b.top+(frame.clientTop+cy)*scale;
        const inner=d.elementFromPoint(cx,cy),outer=document.elementFromPoint(x,y);
        if(!r.width||!r.height||!control.contains(inner)||outer!==frame){
          throw Error('Unreachable scene control '+JSON.stringify({selector,x,y,inner:inner?.localName,outer:outer?.className,rect:r.toJSON(),frame:b.toJSON()}));
        }
        window.__trustedSceneClick=false;
        control.addEventListener('click',event=>{window.__trustedSceneClick=event.isTrusted;},{once:true,capture:true});
        return {x,y};
      })()`);
      await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
      await page.send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});
      await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',buttons:0,clickCount:1});
      assert.equal(await page.evaluate('window.__trustedSceneClick'),true,`real pointer input reaches ${selector}`);
    };
    const sceneAction=async(id,action)=>{
      const menu=JSON.stringify(`[data-scene-menu="${id}"]`);
      assert.equal(await inFrame(`d.querySelector(${menu}).closest('details').open`),false);
      await clickSceneControl(id,'menu');
      assert.equal(await inFrame(`d.querySelector(${menu}).closest('details').open`),true);
      await clickSceneControl(id,action);
    };
    await page.click('#youtube-button');await page.click('[data-scene-save]');assert.match(await page.evaluate('document.querySelector("[data-scene-error]").textContent'),/주소/);
    await fill('[data-youtube-url]','https://youtu.be/M7lc1UVf-VE?t=83');assert.equal(await page.evaluate('document.querySelector("[data-scene-time]").value'),'1:23');
    await fill('[data-scene-text]','첫 장면의 핵심 <script>window.unsafeNote=true</script>');await page.click('[data-scene-save]');
    await page.waitFor('!document.querySelector("#dialog").open&&!!document.querySelector("[data-yt=note]")&&!!document.querySelector(".document-host:not([hidden]) iframe")');
    await page.waitFor('document.querySelector(".document-host:not([hidden]) iframe").contentDocument.querySelectorAll("[data-scene-row]").length===1');
    let saved=await state();assert.equal(saved.count,1);assert.equal(saved.annotations.length,1);assert.equal(saved.annotations[0].videoAnchor.seconds,83);const first=saved.annotations[0].id,original=saved.body;
    assert.equal(await inFrame('!!d.querySelector(".youtube-notes script")'),false);assert.equal(await page.evaluate('!!window.unsafeNote'),false);assert.notEqual(await page.evaluate('window.__ytPlayers.at(-1).state'),1);
    assert.equal(await inFrame('d.querySelectorAll("#librememo-annotation-layer [data-librememo-id]").length'),0,'time notes are not drawn at fake document coordinates');
    await page.waitFor('window.__ytPlayers.at(-1).fixtureReady');await page.evaluate('window.__ytPlayers.at(-1).t=140.9;window.__ytPlayers.at(-1).playVideo()');await page.click('[data-yt=note]');assert.equal(await page.evaluate('document.querySelector("[data-scene-time]").value'),'2:20');assert.equal(await page.evaluate('window.__ytPlayers.at(-1).state'),2);
    await fill('[data-scene-text]','두 번째 시점');await page.click('[data-scene-save]');await page.waitFor('!document.querySelector("#dialog").open');saved=await state();assert.equal(saved.annotations.length,2);const second=saved.annotations.find(a=>a.id!==first).id;
    await sceneAction(second,'edit');await fill('[data-scene-time]','1:35');await fill('[data-scene-text]','수정한 장면');await page.click('[data-scene-save]');await page.waitFor('!document.querySelector("#dialog").open');
    saved=await state();assert.equal(saved.annotations.find(a=>a.id===second).videoAnchor.seconds,95);assert.equal(saved.body,original,'notes never rewrite the immutable reading source');
    await clickSceneControl(second,'play');assert.deepEqual(await page.evaluate('({time:window.__ytPlayers.at(-1).t,state:window.__ytPlayers.at(-1).state})'),{time:95,state:1});assert.equal(await page.evaluate('document.querySelectorAll(".tab").length'),1,'playing a scene never opens a browser tab');
    // Old 10-second scene repeat is removed; MemoSuite A-B section loop replaces it.
    assert.equal(await inFrame('!!d.querySelector("[data-scene-loop]")'),false,'old 10s scene repeat button is removed');
    const loopBtn='.document-host:not([hidden]) [data-yt=loop]';
    const loopPop='.document-host:not([hidden]) [data-yt-loop-popover]';
    const seekCount=()=>page.evaluate("window.__ytPlayers.at(-1).calls.filter(c=>c[0]==='seek').length");
    await page.click(loopBtn);
    assert.equal(await page.evaluate(`!document.querySelector(${JSON.stringify(loopPop)}).hidden`),true);
    // Mark A at 1:35 (95s), move to 1:45 (105s) and mark B to activate looping from A
    await page.click(`${loopPop} [data-yt-loop-now=start]`);
    assert.equal(await page.evaluate(`document.querySelector('${loopPop} [data-yt-loop-input=start]').value`),'1:35');
    await page.evaluate('window.__ytPlayers.at(-1).t=105');
    await page.click(`${loopPop} [data-yt-loop-now=end]`);
    assert.equal(await page.evaluate(`document.querySelector('${loopPop} [data-yt-loop-input=end]').value`),'1:45');
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(loopBtn)}).dataset.loopState`),'active');
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(loopBtn)}).getAttribute('aria-pressed')`),'true');
    assert.equal(await page.evaluate('window.__ytPlayers.at(-1).t'),95,'marking B seeks to A');
    // Fine-tune ±0.5s and choose 3x repeat count
    await page.click(`${loopPop} [data-yt-loop-nudge="end:0.5"]`);
    assert.equal(await page.evaluate(`document.querySelector('${loopPop} [data-yt-loop-input=end]').value`),'1:45.5');
    await page.click(`${loopPop} [data-yt-loop-nudge="end:-0.5"]`);
    assert.equal(await page.evaluate(`document.querySelector('${loopPop} [data-yt-loop-input=end]').value`),'1:45');
    await page.click(`${loopPop} [data-yt-loop-count="3"]`);
    assert.equal(await page.evaluate(`document.querySelector('${loopPop} [data-yt-loop-progress]').textContent`),'0/3');
    await writeFile(root+'/test-results/youtube-moments-repeat.png',await page.screenshot());
    // Wait for cooldown (350ms) and verify loop triggers at B (105s) but not before (104.5s)
    const beforeRepeat=await seekCount();
    await page.evaluate('window.__ytPlayers.at(-1).t=104.5');
    await page.waitFor('document.querySelector(".document-host:not([hidden]) [data-yt=clock]").textContent.startsWith("1:44 /")');
    assert.equal(await seekCount(),beforeRepeat);
    await page.evaluate('window.__ytPlayers.at(-1).t=105');
    await page.waitFor('window.__ytPlayers.at(-1).t===95');
    assert.equal(await seekCount(),beforeRepeat+1);
    assert.equal(await page.evaluate(`document.querySelector('${loopPop} [data-yt-loop-progress]').textContent`),'1/3');
    // Switch back to infinite, verify Stop loop lets playback continue past B, then Clear removes A & B
    await page.click(`${loopPop} [data-yt-loop-count="0"]`);
    await page.click(`${loopPop} [data-yt-loop-toggle]`);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(loopBtn)}).getAttribute('aria-pressed')`),'false');
    assert.equal(await page.evaluate('window.__ytPlayers.at(-1).state'),1);
    await page.evaluate('window.__ytPlayers.at(-1).t=106');
    await page.waitFor('document.querySelector(".document-host:not([hidden]) [data-yt=clock]").textContent.startsWith("1:46 /")');
    assert.equal(await seekCount(),beforeRepeat+1);
    await page.click(`${loopPop} [data-yt-loop-clear]`);
    assert.equal(await page.evaluate(`document.querySelector('${loopPop} [data-yt-loop-input=start]').value`),'');
    assert.equal(await page.evaluate(`document.querySelector('${loopPop} [data-yt-loop-input=end]').value`),'');
    await page.click(`${loopPop} [data-yt-loop-close]`);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(loopPop)}).hidden`),true);
    await sceneAction(second,'edit');await fill('[data-scene-text]','취소할 변경');await page.click('#dialog [data-dialog-close]');assert.equal((await state()).annotations.find(a=>a.id===second).text,'수정한 장면');
    await sceneAction(second,'delete');await page.click('#dialog button[value=confirm]');await page.waitFor('!document.querySelector("#dialog").open');await page.waitFor('document.querySelector(".document-host:not([hidden]) iframe").contentDocument.querySelectorAll("[data-scene-row]").length===1');
    await page.click('#toolbar [data-action=undo]');await page.waitFor('document.querySelector(".document-host:not([hidden]) iframe").contentDocument.querySelectorAll("[data-scene-row]").length===2');
    await page.waitFor('document.querySelector("#status-left").textContent.includes("자동 저장됨")');
    // Append through the library entry again: no second document for the same video.
    await page.click('#library-tab');await page.click('#youtube-button');await fill('[data-youtube-url]','https://youtu.be/M7lc1UVf-VE?t=10');await fill('[data-scene-text]','링크로 추가한 장면');await page.click('[data-scene-save]');await page.waitFor('!document.querySelector("#dialog").open');saved=await state();assert.equal(saved.count,1);assert.equal(saved.annotations.length,3);
    const roundtrip=await page.evaluate(`(async()=>{
      const s=await import('./src/storage.js'),{parseHTML,serializeHTML}=await import('./src/document.js');
      const {createDocumentArchive,readDocumentArchive}=await import('./src/document-archive.js'),r=await s.getDocument(${JSON.stringify(saved.id)});
      const d=document.querySelector('.document-host:not([hidden]) iframe.document-frame').contentDocument,html=serializeHTML(d,r.metadata);
      const exported=new DOMParser().parseFromString(html,'text/html'),again=parseHTML(html);
      const archive=await readDocumentArchive(await createDocumentArchive({name:r.name,original:new Blob([r.html]),metadata:r.metadata}));
      return {times:again.metadata.annotations.map(a=>a.videoAnchor.seconds).sort((a,b)=>a-b),links:exported.querySelectorAll('[data-librememo-video-notes] a').length,
        lists:exported.querySelectorAll('.youtube-notes').length,liveControls:!!exported.querySelector('[data-scene-menu],[data-scene-loop]'),
        archiveVideo:archive.metadata.youtube.videoId,archiveCount:archive.metadata.annotations.length};
    })()`);
    assert.deepEqual(roundtrip,{times:[10,83,95],links:3,lists:1,liveControls:false,archiveVideo:'M7lc1UVf-VE',archiveCount:3});
    await page.send('Browser.grantPermissions',{origin:new URL(url).origin,permissions:['clipboardReadWrite','clipboardSanitizedWrite']});
    releaseClipboard=await holdSystemClipboard();
    await page.click('#save-page');await page.waitFor('!!document.querySelector("[data-excerpt-copy]:enabled")');
    await page.click('[data-excerpt-copy]');
    await page.waitFor('document.querySelector("[data-excerpt-status]").textContent.includes("복사했습니다")');
    const excerpt=await page.evaluate('navigator.clipboard.readText()');await releaseClipboard();
    for(const [label,seconds,body] of [['0:10',10,'링크로 추가한 장면'],['1:23',83,'첫 장면의 핵심'],['1:35',95,'수정한 장면']]){
      const link=`[${label}](https://www.youtube.com/watch?v=M7lc1UVf-VE&t=${seconds}s)`;
      assert.ok(excerpt.includes(link+'\n\n'+body),`the copied note links ${label} to its scene`);
    }
    await page.click('[data-export-cancel]');

    const inSidebar=body=>page.evaluate(`(()=>{
      const d=document.querySelector('.document-host:not([hidden]) iframe').contentDocument;
      const button=d.querySelector('[data-sidebar-view=annotations]')||document.querySelector('[data-sidebar-view=annotations]');
      const panel=button.closest('section,aside');
      ${body}
    })()`);
    await inSidebar('button.click();');
    const matching=await inSidebar(`
      const input=panel.querySelector('[data-annotation-query]');
      input.value='1:35 수정한 장면';
      input.dispatchEvent(new input.ownerDocument.defaultView.Event('input',{bubbles:true}));
      return [...panel.querySelectorAll('[data-annotation]')].filter(el=>el.getClientRects().length).map(el=>el.dataset.annotation);
    `);
    assert.deepEqual(matching,[second]);
    await inSidebar(`panel.querySelector('[data-annotation="${second}"]').click();`);
    assert.equal(await page.evaluate('window.__ytPlayers.at(-1).t'),95);
    await inSidebar(`
      panel.querySelector('[data-annotation-clear]').click();
      const group=panel.querySelector('[data-annotation-group=video-notes]');
      if(!group.open)group.querySelector('summary').click();
      group.querySelector('[data-annotation="${first}"]').click();
    `);
    assert.equal(await page.evaluate('window.__ytPlayers.at(-1).t'),83);
    await writeFile(root+'/test-results/youtube-moments-desktop.png',await page.screenshot());
    // Close the sidebar as a reader would before using the video controls on a phone.
    await page.evaluate(`(()=>{const d=document.querySelector('.document-host:not([hidden]) iframe').contentDocument;const close=d.querySelector('[data-sidebar-close]')||document.querySelector('[data-sidebar-close]');close?.click();})()`);
    // Narrow portrait and landscape: composer keeps all controls inside the dialog.
    const layouts=[];
    for(const [width,height] of [[320,568],[568,320]]){
      await page.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});await page.click('[data-yt=note]');
      const layout=await page.evaluate(`(()=>{const d=document.querySelector('#dialog'),r=d.getBoundingClientRect();return {width:innerWidth,height:innerHeight,fit:r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1,overflow:d.scrollWidth>d.clientWidth+1};})()`);assert.equal(layout.fit,true);assert.equal(layout.overflow,false);layouts.push(layout);
      await writeFile(root+'/test-results/youtube-moments-'+width+'.png',await page.screenshot());await page.click('#dialog [data-dialog-close]');
    }
    await page.navigate(url);await page.evaluate('('+installYouTubeFixture.toString()+')()');await page.click(`[data-open="${saved.id}"]`);await page.waitFor('!!document.querySelector("[data-yt=note]")');await page.waitFor('document.querySelector(".document-host:not([hidden]) iframe").contentDocument.querySelectorAll("[data-scene-row]").length===3');assert.equal((await state()).annotations.length,3);
    // Adding captions later keeps every time anchor; none goes through text matching.
    await page.evaluate(`window.showOpenFilePicker=async()=>[{getFile:async()=>new File(['1\\n00:00:01,000 --> 00:00:04,000\\n새 자막 첫 문장\\n\\n2\\n00:01:20,000 --> 00:01:30,000\\n다음 자막 문장\\n'],'later.srt',{type:'text/plain'})}];`);
    await page.click('[data-yt=attach]');await page.waitFor('!!document.querySelector("#dialog button[value=confirm]")');await page.click('#dialog button[value=confirm]');
    await page.waitFor('document.querySelector(".document-host:not([hidden]) iframe")?.contentDocument.querySelectorAll(".subtitle-cue").length===2');
    await page.waitFor('document.querySelector(".document-host:not([hidden]) iframe").contentDocument.querySelectorAll("[data-scene-row]").length===3');
    assert.deepEqual((await state()).annotations.map(a=>a.videoAnchor.seconds).sort((a,b)=>a-b),[10,83,95]);
    // A link within three seconds edits the existing record; another folder gets an independent video.
    await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
    await page.click('#library-tab');await page.click('#youtube-button');await fill('[data-youtube-url]','https://youtu.be/M7lc1UVf-VE?t=86');
    assert.equal(await page.evaluate('document.querySelector("[data-scene-time]").value'),'1:23');
    assert.match(await page.evaluate('document.querySelector("[data-scene-text]").value'),/첫 장면의 핵심/);
    assert.equal(await page.evaluate('document.querySelector("[data-scene-save]").textContent'),'변경 저장');
    await fill('[data-scene-text]','첫 장면의 핵심 + 덧붙인 내용');await page.click('[data-scene-save]');await page.waitFor('!document.querySelector("#dialog").open');
    const rootId=saved.id;
    const rootNotes=await page.evaluate(`(async()=> (await(await import('./src/storage.js')).getDocument(${JSON.stringify(rootId)})).metadata.annotations)()`);
    assert.equal(rootNotes.length,3);assert.equal(rootNotes.find(a=>a.id===first).text,'첫 장면의 핵심 + 덧붙인 내용');
    await page.evaluate(`(async()=>{const s=await import('./src/storage.js');await s.updateLibraryFolders(f=>({folders:[...f,{id:'scene-folder',parentId:'',name:'시점 시험 폴더'}],documents:[]}));})()`);
    await page.click('#library-tab');await page.waitFor('!!document.querySelector("#library-folder-tree [data-library-folder=scene-folder]")');await page.click('#library-folder-tree [data-library-folder=scene-folder]');
    for(const [time,body] of [[83,'폴더의 첫 메모'],[95,'폴더의 두 번째 메모']]){
      await page.click('#youtube-button');await fill('[data-youtube-url]','https://youtu.be/M7lc1UVf-VE?t='+time);
      assert.equal(await page.evaluate('document.querySelector("[data-scene-text]").value'),'');
      await fill('[data-scene-text]',body);await page.click('[data-scene-save]');await page.waitFor('!document.querySelector("#dialog").open');await page.click('#library-tab');
    }
    await page.click('#youtube-button');await fill('[data-youtube-url]','https://youtu.be/M7lc1UVf-VE?t=83');assert.equal(await page.evaluate('document.querySelector("[data-scene-text]").value'),'폴더의 첫 메모');
    await fill('[data-scene-text]','폴더의 첫 메모 + 보충');await writeFile(root+'/test-results/youtube-moments-existing.png',await page.screenshot());await page.click('[data-scene-save]');await page.waitFor('!document.querySelector("#dialog").open');
    const scoped=await page.evaluate(`(async()=>{const s=await import('./src/storage.js'),r=(await s.listDocuments()).filter(r=>r.metadata.youtube);return r.map(r=>({id:r.id,folder:r.folderId||'',notes:r.metadata.annotations.map(a=>({id:a.id,seconds:a.videoAnchor.seconds,text:a.text}))}));})()`);
    assert.equal(scoped.length,2);assert.equal(scoped.find(r=>r.id===rootId).notes.length,3);
    const sub=scoped.find(r=>r.folder==='scene-folder');assert.equal(sub.notes.length,2);assert.equal(sub.notes.find(a=>a.seconds===83).text,'폴더의 첫 메모 + 보충');assert.equal(sub.notes.find(a=>a.seconds===95).text,'폴더의 두 번째 메모');
    assert.deepEqual(browser.errors,[]);
    await writeFile(root+'/test-results/youtube-moments-verification.json',JSON.stringify({layouts,annotations:3,singleDocument:true,sourceUnchanged:true,reload:true,exportRoundTrip:true,sceneMenuEditDelete:true,abSectionLoop:true,loopStopContinuesPlayback:true,sceneAnnotationSearch:true,excerptIncludesTimeLinks:true,deleteUndo:true,captionAttachmentPreservesTimes:true,withinThreeSecondsEditsExisting:true,folderScopedVideos:true,folderSecondTimeAddsNote:true,playerBoundary:'deterministic YouTube API fixture; no external playback assertion'},null,2));
  }catch(error){if(browser)await writeFile(root+'/test-results/youtube-moments-failure.png',await browser.page.screenshot()).catch(()=>{});throw error;}
  finally{await releaseClipboard?.();await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
