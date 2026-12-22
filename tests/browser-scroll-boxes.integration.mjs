import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer} from '../scripts/server.mjs';
import {root,prepareAssets} from '../scripts/assets.mjs';
import {launchChrome} from './chrome.mjs';
import {chooseDocumentExport} from './export-flow.mjs';
// Documents in which something scrolls by itself: a small box in a long page, which also asks for smooth scrolling, and a wide
// table in a report with a contents list.
// `deafFrames` gives them the reading view that Safari gets (public/src/listening-frame.js).
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const FRAME='document.querySelector(".document-host:not([hidden]) .document-frame")',DOC=FRAME+'.contentDocument';
const lines=(id,n)=>Array.from({length:n},(_,i)=>`<p id="${id}${i}">Line ${id} ${i} of a long text.</p>`).join('');
const BOX='<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Box</title><style>html{scroll-behavior:smooth}body{font:18px/1.6 sans-serif;margin:24px}#box{height:200px;overflow:auto;border:1px solid}#window{display:none;position:fixed;top:300px;left:100px;background:#fff;color:#000}#window:target{display:block}</style></head><body><h1 id="case">Box</h1><p><a id="toout" href="#out40">Out</a> <a id="toin" href="#in20">In</a> <a id="towindow" href="#window">Window</a></p><div id="window">Shown only as a target. <a id="shut" href="#none">Shut</a></div>'+lines('out',4)+'<div id="box">'+lines('in',40)+'</div>'+lines('rest',70).replace('id="rest30"','id="out40"')+'</body></html>';
const REPORT='<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Report</title><style>body{font:18px/1.6 sans-serif;margin:0}.layout{display:grid;grid-template-columns:240px 1fr}nav{position:sticky;top:0;height:100vh;overflow:auto}main{padding:24px;min-width:0}#wide{overflow-x:auto;padding:24px 0}td{min-width:90px}</style></head><body><div class="layout"><nav id="toc"><h2>Contents</h2><ul>'+Array.from({length:12},(_,i)=>`<li><a id="to${i}" href="#part${i}">Part ${i}</a></li>`).join('')+'</ul></nav><main><h1 id="case">Report</h1><div id="wide"><table border="1"><tr>'+Array.from({length:30},(_,i)=>`<td id="cell${i}">Cell ${i}</td>`).join('')+'</tr></table></div>'+Array.from({length:12},(_,i)=>`<h2 id="part${i}">Part ${i}</h2>`+lines('part'+i+'-',12)).join('')+'</main></div><script>let n=0;addEventListener("hashchange",()=>{document.getElementById("case").dataset.heard=++n+" "+location.hash;});</script></body></html>';

for(const deafFrames of [false,true])test('real Chrome: Pages-only documents with boxes that scroll are read, followed and drawn on where the reader is'+(deafFrames?', in the second frame too':''),{timeout:120000},async()=>{
  await prepareAssets();const server=createServer();let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await launchChrome({deafFrames});const page=browser.page;
    await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
    await page.navigate(process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")');
    const open=async(html,title)=>{
      await page.evaluate(`(()=>{const t=new DataTransfer();t.items.add(new File([${JSON.stringify(html)}],'${title}.html',{type:'text/html'}));const input=document.querySelector('#file-input');input.files=t.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await page.waitFor(`${FRAME}?.style.visibility==='visible'&&${DOC}.querySelector('#case')?.textContent==='${title}'`,30000);await wait(600);
    };
    const place=(id,x=30,y=14)=>page.evaluate(`(()=>{const f=${FRAME},b=f.getBoundingClientRect(),s=b.width/f.offsetWidth,r=${DOC}.getElementById('${id}').getBoundingClientRect();return {x:b.left+(r.left+${x})*s,y:b.top+(r.top+${y})*s};})()`);
    const mouse=(type,at,more={})=>page.send('Input.dispatchMouseEvent',{type,...at,button:'left',clickCount:1,...more});
    const press=async id=>{const at=await place(id,8,8);await mouse('mousePressed',at);await mouse('mouseReleased',at);await wait(350);};
    const wheel=async(id,left,top,times=1)=>{const at=await place(id);for(let i=0;i<times;i++){await page.send('Input.dispatchMouseEvent',{type:'mouseWheel',...at,deltaX:left,deltaY:top});await wait(20);}await wait(500);};
    const stroke=async id=>{const at=await place(id);await mouse('mousePressed',at);for(let i=1;i<=5;i++)await mouse('mouseMoved',{x:at.x+i*10,y:at.y+(i%2?3:-3)},{buttons:1});await mouse('mouseReleased',{x:at.x+50,y:at.y});await wait(300);};
    const back=async()=>{await page.click('.document-host:not([hidden]) [data-action=reading-back]');await wait(300);};
    const set=async code=>{await page.evaluate(`(()=>{const d=${DOC};${code}})()`);await wait(300);};
    // How far the page and a box in it have moved, and how far below the edge of the window, or of its box, a target now is.
    const moved=(box,side='Top')=>page.evaluate(`(()=>{const d=${DOC};return [Math.round(d.defaultView.scrollY),Math.round(d.getElementById('${box}').scroll${side})];})()`);
    const top=(id,box='')=>page.evaluate(`(()=>{const f=${FRAME},d=${DOC},top=id=>d.getElementById(id).getBoundingClientRect().top;return Math.round((top('${id}')-(${JSON.stringify(box)}?top('${box}')+1:0))*f.getBoundingClientRect().width/f.offsetWidth);})()`);
    // What a stroke lies on: [the place of its layer, how far right of the edge of that line it begins], or null if nothing is on it.
    const LOOK=`(d,id)=>{const r=d.getElementById(id).getBoundingClientRect();for(const p of d.querySelectorAll('svg path[data-librememo-id]')){const q=p.getBoundingClientRect(),y=q.top+q.height/2;if(q.width&&y>r.top&&y<r.bottom&&q.right>r.left&&q.left<r.right){const host=p.closest('svg').parentNode;return [host.id||host.localName,Math.round(q.left-r.left)];}}return null;}`;
    const on=id=>page.evaluate(`(${LOOK})(${DOC},'${id}')`);

    await open(BOX,'Box');
    // The pointer is on the text above the box, and the box passes under it.
    await wheel('out3',0,60,8);assert.deepEqual(await moved('box'),[480,0],'the wheel moves the page');await set('d.defaultView.scrollTo(0,0)');
    await wheel('in1',0,60,2);assert.deepEqual(await moved('box'),[0,120],'over the box it moves the box');await set(`d.getElementById('box').scrollTop=0`);
    await press('toout');assert.equal(await top('out40'),12);assert.equal((await moved('box'))[1],0);
    await back();assert.deepEqual(await moved('box'),[0,0],'the way back');
    // Styles for the target of a link apply, and no longer after the way back.
    const target=()=>page.evaluate(`(()=>{const d=${DOC};return [d.querySelector(':target')?.id??null,d.getElementById('window')?.offsetHeight>0];})()`);
    await press('toout');assert.deepEqual(await target(),['out40',false]);await back();assert.deepEqual(await target(),[null,false]);
    await press('towindow');assert.deepEqual([await target(),await moved('box')],[['window',true],[0,0]],'a box that opens over the page does not move it');await press('shut');assert.deepEqual(await target(),[null,false]);
    await press('toin');assert.equal(await top('in20','box'),12);await set(`d.defaultView.scrollTo(0,0);d.getElementById('box').scrollTop=0`);

    await page.click('#toolbar [data-action=pen]');await stroke('out2');await stroke('in2');await page.click('#toolbar [data-action=select]');
    const drawn=[await on('out2'),await on('in2')];assert.deepEqual(drawn.map(at=>at?.[0]),['body','box']);
    await mkdir(join(root,'test-results'),{recursive:true});await writeFile(join(root,`test-results/pages-only-scroll-box-${deafFrames?'second':'first'}-1280.png`),await page.screenshot());
    await set(`d.getElementById('box').scrollTop=60`);assert.deepEqual([await on('out2'),await on('in2')],drawn,'after the box has moved');
    // The same in a copy that is opened without the app, also after its box has moved.
    const copy=await page.evaluate(`(async()=>{
      const [{serializeHTML},{listDocuments}]=await Promise.all([import('./src/document.js'),import('./src/storage.js')]),notes=(await listDocuments())[0].metadata,frame=document.createElement('iframe');
      frame.style.cssText='position:fixed;left:0;top:0;width:1000px;height:800px';frame.srcdoc=serializeHTML(${DOC},notes);await new Promise(resolve=>{frame.onload=resolve;document.body.append(frame);});
      const d=frame.contentDocument,look=${LOOK},see=()=>[look(d,'out2'),look(d,'in2')],first=see();d.getElementById('box').scrollTop=30;const later=see();frame.remove();return {first,later};
    })()`);
    assert.deepEqual(copy,{first:drawn,later:drawn});

    await set('d.defaultView.scrollTo(0,900)');await wait(700);await page.waitFor(`!document.querySelector('.tab-dirty:not([hidden])')`);
    await page.evaluate('document.querySelector("#tabs [data-close]").click()');await page.waitFor('document.querySelector("[data-open]")');await page.click('[data-open]');await page.waitFor(`${FRAME}?.style.visibility==='visible'`);await wait(700);
    assert.equal((await moved('box'))[0],900,'the reading place');assert.equal((await on('out2'))?.[0],'body');assert.equal((await on('in2'))?.[0],'box');

    await open(REPORT,'Report');assert.ok(await page.evaluate(`!!${DOC}.querySelector('nav [data-librememo-doc-sidebar-ui]')`),'its contents list is recognised');
    await wheel('part0',0,60,4);assert.deepEqual(await moved('wide','Left'),[240,0]);await set('d.defaultView.scrollTo(0,0)');
    await wheel('cell2',4,60,4);assert.deepEqual(await moved('wide','Left'),[240,16],'a slanted movement over the table');await set(`d.defaultView.scrollTo(0,0);d.getElementById('wide').scrollLeft=0`);
    // This document has a script, which hears of each link once.
    const heard=()=>page.evaluate(`${DOC}.getElementById('case').dataset.heard??null`);
    await press('to6');assert.equal(await top('part6'),12);assert.deepEqual([(await target())[0],await heard()],['part6','1 #part6']);
    await back();assert.deepEqual([(await target())[0],await heard()],[null,'1 #part6']);await set('d.defaultView.scrollTo(0,0)');
    await page.click('#toolbar [data-action=pen]');await stroke('cell3');await stroke('part0');await page.click('#toolbar [data-action=select]');
    const cell=await on('cell3'),line=await on('part0');assert.deepEqual([cell,line].map(at=>at?.[0]),['body','body']);
    await set(`d.getElementById('wide').scrollLeft=130`);assert.deepEqual(await on('cell3'),cell,'the stroke moves with its cell');
    // Out of sight with its cell, it does not lie over the contents list beside the table.
    const strokes=()=>page.evaluate(`[...${DOC}.querySelectorAll('svg path[data-librememo-id]')].filter(p=>p.getBoundingClientRect().width).length`);assert.equal(await strokes(),2);
    await set(`d.getElementById('wide').scrollLeft=560`);assert.equal(await strokes(),1,'the cell and its stroke are out of sight');await set(`d.getElementById('wide').scrollLeft=130`);assert.deepEqual([await strokes(),await on('cell3')],[2,cell]);
    await writeFile(join(root,`test-results/pages-only-scroll-table-${deafFrames?'second':'first'}-1280.png`),await page.screenshot());
    // A copy opens with the letters and widths of the document itself and with the table at its beginning, and the strokes lie on
    // their words there. The open document stays as it is: with larger letters, a wider contents list and the table moved.
    await page.evaluate(`(()=>{const larger=${DOC}.querySelector('[data-action=font-larger]')||document.querySelector('.document-host:not([hidden]) [data-action=font-larger]');for(let i=0;i<4;i++)larger.click();})()`);await wait(900);
    const read=()=>page.evaluate(`(()=>{const d=${DOC},look=${LOOK};return [d.defaultView.getComputedStyle(d.getElementById('part0-0')).fontSize,d.getElementById('wide').scrollLeft,look(d,'cell3'),look(d,'part0')];})()`),larger=await read();
    assert.equal(larger[0],'26.354px');assert.deepEqual([larger[1],...larger.slice(2).map(at=>at?.[0])],[130,'body','body']);
    await page.evaluate(`window.showSaveFilePicker=async()=>(await navigator.storage.getDirectory()).getFileHandle('report-export.html',{create:true})`);
    await chooseDocumentExport(page);await page.waitFor('document.querySelector("#toast").textContent.includes("주석/북마크와 원문을 포함한 HTML")');
    assert.deepEqual(await page.evaluate(`(async()=>{
      const file=await(await(await navigator.storage.getDirectory()).getFileHandle('report-export.html')).getFile(),frame=document.createElement('iframe');
      frame.style.cssText='position:fixed;left:0;top:0;width:1000px;height:800px';frame.srcdoc=(await file.text()).replace(/<script[^]*?<[/]script>/g,'');await new Promise(resolve=>{frame.onload=resolve;document.body.append(frame);});
      const d=frame.contentDocument,look=${LOOK},seen=[d.defaultView.getComputedStyle(d.getElementById('part0-0')).fontSize,d.getElementById('wide').scrollLeft,look(d,'cell3')?.[0],look(d,'part0')?.[0],Math.abs(look(d,'cell3')?.[1]-${cell[1]})<2,Math.abs(look(d,'part0')?.[1]-${line[1]})<2];frame.remove();return seen;
    })()`),['18px',0,'body','body',true,true]);
    assert.deepEqual(await read(),larger);
    await set(`d.getElementById('wide').scrollLeft=900`);assert.equal(await page.evaluate(`[...${DOC}.querySelectorAll('svg path[data-librememo-id]')].filter(p=>p.getBoundingClientRect().width).length`),1,'and is not seen without it');
    await set(`d.getElementById('wide').scrollLeft=0`);assert.deepEqual(await on('cell3'),larger[2]);
    assert.deepEqual(browser.errors,[]);
  }finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

// Slides that the browser brings to rest one by one, and something after the last of them.
const DECK='<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Deck</title><style>html{scroll-snap-type:y mandatory}body{font:18px/1.6 sans-serif;margin:0}section{height:100vh;scroll-snap-align:start;box-sizing:border-box}footer{height:300px}</style></head><body>'+Array.from({length:12},(_,i)=>`<section id="s${i}"><h1${i?'':' id="case"'}>${i?'Slide '+i:'Deck'}</h1><p>Text</p></section>`).join('')+'<footer id="end">Sources</footer></body></html>';
for(const deafFrames of [false,true])test('real Chrome: Pages-only slides go on by one for a notch of the wheel, and only as far as a sweep or two fingers go'+(deafFrames?', in the second frame too':''),{timeout:120000},async()=>{
  await prepareAssets();const server=createServer();let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await launchChrome({deafFrames});const page=browser.page;
    await page.send('Emulation.setDeviceMetricsOverride',{width:1100,height:800,deviceScaleFactor:1,mobile:false});await page.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
    await page.navigate(process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")');
    await page.evaluate(`(()=>{const t=new DataTransfer();t.items.add(new File([${JSON.stringify(DECK)}],'Deck.html',{type:'text/html'}));const input=document.querySelector('#file-input');input.files=t.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await page.waitFor(`${FRAME}?.style.visibility==='visible'&&${DOC}.querySelector('#case')?.textContent==='Deck'`,30000);await wait(600);
    const middle=await page.evaluate(`(()=>{const r=${FRAME}.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,height:r.height};})()`);
    // Which slide is at the top of the window, with its fraction, and whether the document snaps.
    const at=()=>page.evaluate(`(()=>{const d=${DOC},[a,b]=['s0','s1'].map(id=>d.getElementById(id).getBoundingClientRect().top);return [Math.round(-a/(b-a)*100)/100,!d.querySelector('[data-librememo-unsnapped]')];})()`);
    const rests=async(slide,what,snaps=true)=>{const end=Date.now()+4000;let now=await at();while(Date.now()<end&&(now[1]!==snaps||Math.abs(now[0]-slide)>.01)){await wait(50);now=await at();}assert.deepEqual(now,[slide,snaps],what);};
    const notch=by=>page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:middle.x,y:middle.y,deltaX:0,deltaY:by});
    // All steps of a sweep at once, so that a busy computer cannot make several movements of it.
    const sweep=(steps,by)=>page.evaluate(`(()=>{const d=${DOC},w=d.defaultView;for(let i=0;i<${steps};i++)d.elementFromPoint(300,300).dispatchEvent(new w.WheelEvent('wheel',{deltaY:${by},bubbles:true,cancelable:true,clientX:300,clientY:300}));})()`);
    await rests(0,'as it is opened');
    await notch(100);await rests(1,'one notch');await notch(4);await rests(2,'a slow notch');await notch(-100);await rests(1,'one notch back');
    await sweep(30,12);await rests(2,'a sweep of 360 pixels');await sweep(100,16);await rests(4,'a sweep of 1600 pixels');

    await page.click('#toolbar [data-action=pen]');
    const fingers=async by=>{
      const touch=(type,to)=>page.send('Input.dispatchTouchEvent',{type,touchPoints:to===undefined?[]:[-45,45].map((x,i)=>({id:i+1,x:middle.x+x,y:middle.y+to,radiusX:2,radiusY:2,force:1}))});
      await touch('touchStart',0);for(let i=1;i<=10;i++)await touch('touchMove',by*i/10);await wait(300);const now=await at();await touch('touchEnd');return now;
    };
    const held=await fingers(-240);assert.equal(held[1],false);assert.ok(Math.abs(held[0]-4-240/middle.height)<.03,'the slides stay with the fingers: '+held[0]);await rests(5,'and go on when they are lifted');
    await fingers(-30);await rests(5,'a small movement goes back');await fingers(240);await rests(4,'the other way');await page.click('#toolbar [data-action=select]');

    // What comes after the last slide can be read, and the slides are back when it is left.
    await page.evaluate(`void ${DOC}.getElementById('s11').scrollIntoView()`);await rests(11,'the last slide');await sweep(20,60);
    const end=await page.evaluate(`(()=>{const d=${DOC},r=d.getElementById('end').getBoundingClientRect();return r.bottom-d.defaultView.innerHeight;})()`);assert.ok(Math.abs(end)<40,'the end of the document is in view: '+end);await wait(600);
    const last=await at();assert.equal(last[1],false);assert.ok(last[0]>11.1,'and it stays there: '+last[0]);await sweep(4,-60);await rests(11,'back on the last slide');
    assert.deepEqual(browser.errors,[]);
  }finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
