import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer} from '../scripts/server.mjs';
import {root,prepareAssets} from '../scripts/assets.mjs';
import {launchChrome} from './chrome.mjs';
import {hostilePage,stayingHostilePage} from './fixtures/hostile-page.mjs';
// Safari does not deliver events from a frame without scripts, so there a finished page moves on to a frame that allows them
// (public/src/listening-frame.js). `deafFrames` makes Chrome go the same way. The whole suite can: LIBREMEMO_LISTENING_FRAME=1.
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const FRAME='document.querySelector(".document-host:not([hidden]) .document-frame")',DOC=FRAME+'.contentDocument';
const notes=page=>page.evaluate(`(async()=>(await(await import('./src/storage.js')).listDocuments())[0].metadata.annotations.map(note=>[note.type,note.textAnchor?.quote??null]))()`);
async function open(options,work,errors=list=>assert.deepEqual(list,[])){
  await prepareAssets();const server=createServer();let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await launchChrome(options);const page=browser.page;
    await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
    await page.navigate(process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")');
    await work(page);errors(browser.errors);
  }finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
async function openFile(page,html,title){
  await page.evaluate(`(()=>{const t=new DataTransfer();t.items.add(new File([${JSON.stringify(html)}],'page.html',{type:'text/html'}));const input=document.querySelector('#file-input');input.files=t.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await page.waitFor(`${FRAME}?.style.visibility==='visible'&&${DOC}.querySelector('#case')?.textContent===${JSON.stringify(title)}`,30000);await wait(300);
}
// Where a part of the document is in the window, as [x, y] for the given parts of its width and height.
const place=(page,node,x=.5,y=.5)=>page.evaluate(`(()=>{const f=${FRAME},b=f.getBoundingClientRect(),s=b.width/f.offsetWidth,d=${DOC},r=(${node}).getBoundingClientRect();return {x:b.left+(r.left+r.width*${x})*s,y:b.top+(r.top+r.height*${y})*s};})()`);
const words=(id,to)=>`(()=>{const d=${DOC},r=d.createRange(),t=d.getElementById('${id}').firstChild;r.setStart(t,0);r.setEnd(t,${to});return r;})()`;
const mouse=(page,type,at,more={})=>page.send('Input.dispatchMouseEvent',{type,...at,button:'left',clickCount:1,...more});
async function press(page,at){await mouse(page,'mousePressed',at);await mouse(page,'mouseReleased',at);}
async function drag(page,from,to){await mouse(page,'mousePressed',from);for(let i=1;i<=8;i++)await mouse(page,'mouseMoved',{x:from.x+(to.x-from.x)*i/8,y:from.y+(to.y-from.y)*i/8},{buttons:1});await mouse(page,'mouseReleased',to);}

for(const deafFrames of [false,true])test('real Chrome: Pages-only reading view '+(deafFrames?'moves a page to a second frame where the first is not heard, and it can be annotated there':'keeps its one frame without scripts where that frame is heard'),{timeout:120000},()=>open({deafFrames},async page=>{
  const source='<!doctype html><html><head><meta charset="utf-8"><title>Marks</title><style>body{font:20px/2 sans-serif;margin:30px}@media (scripting:enabled){#text{display:none}}</style></head><body><h1 id="case">Marks</h1><p id="text">These are words that can be marked.</p><button id="press">Press</button><p id="count">0</p>'+
    '<noscript id="without"><p>Shown without scripts</p></noscript><canvas id="canvas" width="300" height="200">Words instead of a drawing</canvas><video id="video" width="80" height="60"></video><p><a id="outside" href="https://a.invalid/">Outside</a></p>'+
    '<script>let n=0;document.getElementById("press").addEventListener("click",()=>{document.getElementById("count").textContent=String(++n);})</script></body></html>';
  await openFile(page,source,'Marks');
  assert.equal(await page.evaluate(`import('./src/listening-frame.js').then(module=>module.needsListeningFrame())`),deafFrames);
  const look=()=>page.evaluate(`(()=>{const d=${DOC},size=id=>{const r=d.getElementById(id).getBoundingClientRect();return Math.round(r.width)+' x '+Math.round(r.height);};return {frames:document.querySelectorAll('.document-host:not([hidden]) .document-frame').length,sandbox:${FRAME}.getAttribute('sandbox'),second:d.getElementById('without').namespaceURI!=='http://www.w3.org/1999/xhtml',text:d.getElementById('text').offsetHeight>0,without:d.getElementById('without').textContent,shown:d.querySelector('#without p').offsetHeight>0,canvas:d.getElementById('canvas').getBoundingClientRect().height<60,video:size('video')};})()`);
  // The page looks the same in either frame: as one without scripts.
  assert.deepEqual(await look(),{frames:1,sandbox:'allow-same-origin',second:deafFrames,text:true,without:'Shown without scripts',shown:true,canvas:true,video:'80 x 60'});

  await drag(page,await place(page,words('text',9),0),await place(page,words('text',9),1));await page.waitFor(`String(${DOC}.getSelection())==='These are'&&!!document.querySelector('[data-selection]')`);
  await page.click('#toolbar [data-action=highlight]');await page.waitFor(`!!${DOC}.querySelector('#text [data-librememo-mark]')`);
  await page.click('#toolbar [data-action=pen]');await drag(page,await place(page,`d.getElementById('text')`,.3,.4),await place(page,`d.getElementById('text')`,.5,.8));await page.click('#toolbar [data-action=select]');
  await press(page,await place(page,`d.getElementById('press')`));await page.waitFor(`${DOC}.getElementById('count').textContent==='1'`);
  await press(page,await place(page,`d.getElementById('outside')`));await wait(300);assert.equal(await page.evaluate(`${DOC}.getElementById('case').textContent`),'Marks','a link does not take the page away');
  await page.waitFor(`(async()=>(await(await import('./src/storage.js')).listDocuments())[0].metadata.annotations.length===2)()`);assert.deepEqual(await notes(page),[['highlight','These are'],['pen',null]]);
  await mkdir(join(root,'test-results'),{recursive:true});await writeFile(join(root,`test-results/pages-only-listening-frame-${deafFrames?'second':'first'}-1280.png`),await page.screenshot());

  // A copy has the names, the script and the look of the source, and nothing of the second frame.
  const copy=await page.evaluate(`import('./src/document.js').then(module=>module.serializeCleanHTML(${DOC}))`);
  assert.match(copy,/<noscript id="without"[^>]*><p[^>]*>Shown without scripts<\/p><\/noscript>/);assert.match(copy,/<canvas id="canvas"[^>]*>Words instead of a drawing<\/canvas>/);assert.match(copy,/@media \(scripting:enabled\)/);
  assert.doesNotMatch(copy,/urn:librememo|data-librememo-controls|<video[^>]* controls/);
}));

// Safari draws and finds the text of these pages in the wrong place unless they carry their size. A page imported before 1.9.117 has none.
for(const deafFrames of [false,true])test('real Chrome: Pages-only a scan that was imported before '+(deafFrames?'gets its size on the way to the second frame':'stays as it is in the one frame'),{timeout:120000},()=>open({deafFrames},async page=>{
  await openFile(page,'<!doctype html><html><head><meta charset="utf-8"><title>Scan</title></head><body><main><article data-office-pages data-djvu><section class="office-page" style="width:50em"><div class="djvu-scan" data-djvu-page="1"><svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" viewBox="0 0 1600 1000"><rect width="1600" height="1000" fill="#eee"/></svg></div></section></article><h1 id="case">Scan</h1></main></body></html>','Scan');
  assert.deepEqual(await page.evaluate(`[${DOC}.querySelector('.djvu-scan>svg').getAttribute('style'),[...${DOC}.querySelectorAll('style')].filter(style=>style.textContent.includes('--page-scale')).length]`),deafFrames?['--page-width:1600px;--page-height:1000px',1]:[null,0]);
}));

test('real Chrome: Pages-only nothing in a page can run in the second frame, with either of its two protections alone',{timeout:120000},()=>open({},async page=>{
  const result=await page.evaluate(`(async()=>{
    const {disarm}=await import('./src/listening-frame.js'),{hideHints,showSource}=await import('./src/connection-hints.js'),{LOCAL_CSP}=await import('./src/document.js'),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    window.ran=[];const hear=event=>{if(typeof event.data==='string')ran.push(event.data);};addEventListener('message',hear);
    const open=async(sandbox,html)=>{const frame=document.createElement('iframe');if(sandbox!==null)frame.setAttribute('sandbox',sandbox);frame.style.cssText='position:fixed;left:0;top:0;width:600px;height:600px';frame.srcdoc=html;const loaded=new Promise(resolve=>{frame.onload=resolve;setTimeout(resolve,5000);});document.body.append(frame);await loaded;return frame;};
    const press=async doc=>{let pressed=0;for(let i=1;i<=10;i++){const node=doc?.getElementById('c'+i);if(node){node.dispatchEvent(new doc.defaultView.MouseEvent('click',{bubbles:true,cancelable:true,view:doc.defaultView}));pressed++;}}doc?.getElementById('open')?.shadowRoot?.querySelector('button')?.click();if(doc?.defaultView)doc.defaultView.location.hash='x';await wait(900);return pressed;};
    const policy=text=>'<meta http-equiv="Content-Security-Policy" content="'+text+'">',out={};
    const free=await open(null,${JSON.stringify('<!doctype html>'+stayingHostilePage())});await wait(500);await press(free.contentDocument);out.free=[...new Set(ran)];free.remove();ran.length=0;
    for(const [name,guarded,cleaned,html] of [['policy',true,false,${JSON.stringify(stayingHostilePage())}],['clean-up',false,true,${JSON.stringify(hostilePage())}],['both',true,true,${JSON.stringify(hostilePage())}]]){
      const first=await open('allow-same-origin','<!doctype html><head>'+policy(LOCAL_CSP)+(cleaned?hideHints(html,{closedRoots:true}):html)),second=await open('allow-same-origin allow-scripts','<!doctype html><head>'+(guarded?policy(LOCAL_CSP):'')+'</head><body></body>');
      const from=first.contentDocument,to=second.contentDocument;ran.length=0;if(cleaned){showSource(from,true);disarm(from);}from.querySelector('meta[http-equiv="Content-Security-Policy"]')?.remove();
      to.replaceChild(to.adoptNode(from.documentElement),to.documentElement);await wait(700);const pressed=await press(second.contentDocument);
      out[name]={ran:[...new Set(ran)],pressed,title:second.contentDocument?.title,data:to.getElementById('data')?.textContent,text:to.getElementById('tpl')?.textContent};first.remove();second.remove();ran.length=0;
    }
    removeEventListener('message',hear);return out;
  })()`);
  // Most of it does run where nothing protects. Otherwise this check could pass without trying anything.
  assert.ok(result.free.length>=35,'only '+result.free.length+' ways work here: '+result.free.join(', '));for(const way of ['inline script','button onclick','link javascript address','closed shadow script','closed shadow onerror','frame javascript address','animated link'])assert.ok(result.free.includes(way),way);
  const left={pressed:10,title:'hostile',data:'{"kept":true}',text:'<b>kept</b>'};
  assert.deepEqual(result.policy,{ran:[],...left});assert.deepEqual(result.both,{ran:[],...left});
  assert.deepEqual(result['clean-up'],{ran:['nested sandboxed script'],...left},'a sandboxed frame inside the page has an origin of its own and reaches nothing');
}));

// Two pages. One is hostile from the beginning; it also has the lines that take a page elsewhere, and those end the frame in which
// its scripts run before they could add anything. The other gets all the rest later, from its script.
const LATER='<div id="later"></div><script>setTimeout(()=>{document.getElementById("later").innerHTML='+JSON.stringify(stayingHostilePage()).replaceAll('<','\\u003c')+';},400)</script>';
for(const [kind,body,ready] of [['a hostile document',hostilePage(),'#c10'],['a document that turns hostile later',LATER,'#later #c10']])test('real Chrome: Pages-only '+kind+' does not reach the app from the second frame, on first opening and from the library',{timeout:120000},()=>open({deafFrames:true},async page=>{
  await page.evaluate('window.ran=[]');
  await openFile(page,'<!doctype html><html><head><meta charset="utf-8"></head><body style="font:18px/2 sans-serif"><h1 id="case">Hostile</h1><p id="text">Words that can be marked.</p>'+body+'</body></html>','Hostile');
  const attack=async()=>{
    await page.waitFor(`!!${DOC}.querySelector('${ready}')`);await wait(1200);
    await page.evaluate(`(()=>{window.pressed=[];${DOC}.defaultView.addEventListener('click',event=>{const id=event.target.closest('[id^=c]')?.id;if(id&&!pressed.includes(id))pressed.push(id);},true);})()`);
    for(let i=1;i<=10;i++){
      const there=await page.evaluate(`(()=>{const node=${DOC}.getElementById('c${i}');node?.scrollIntoView({block:'center'});const r=node?.getBoundingClientRect();return !!(r?.width&&r.height);})()`);
      if(there)await press(page,await place(page,`d.getElementById('c${i}')`));
      // A drawing opens enlarged over the page. The next press is meant for the page again.
      if(await page.evaluate('!!document.querySelector("[data-image-lightbox]")')){await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await page.waitFor('!document.querySelector("[data-image-lightbox]")');}
    }
    await wait(500);return {pressed:await page.evaluate('pressed'),ran:await page.evaluate('ran'),page:await page.evaluate(`${DOC}.getElementById('case').textContent`),second:await page.evaluate(`${DOC}.defaultView.frameElement.getAttribute('sandbox')`)};
  };
  // c8 is a place in a picture that is not there, so it cannot be pressed.
  const nothing={pressed:['c1','c2','c3','c4','c5','c6','c7','c9','c10'],ran:[],page:'Hostile',second:'allow-same-origin'};assert.deepEqual(await attack(),nothing);
  // In the middle of the view: near its edge the browser scrolls by itself while a selection is dragged, and the words move away.
  await page.evaluate(`void ${DOC}.getElementById('text').scrollIntoView({block:'center'})`);await wait(200);await drag(page,await place(page,words('text',5),0),await place(page,words('text',5),1));await page.waitFor(`String(${DOC}.getSelection())==='Words'`);
  await page.click('#toolbar [data-action=highlight]');await page.waitFor(`!!${DOC}.querySelector('#text [data-librememo-mark]')&&!document.querySelector('.tab-dirty:not([hidden])')`);
  while(await page.evaluate('!!document.querySelector("#tabs [data-close]")')){await page.evaluate('document.querySelector("#tabs [data-close]").click()');await wait(200);}
  await page.waitFor('document.querySelector("[data-open]")');await page.click('[data-open]');await page.waitFor(`${FRAME}?.style.visibility==='visible'&&!!${DOC}.querySelector('#text [data-librememo-mark]')`);assert.deepEqual(await attack(),nothing);
},errors=>{
  // Its scripts did run, in the frame that is kept apart from the app, and were refused there.
  // (Chrome puts "Failed to execute 'close' on 'Document'" before it when that happens while the page is being closed.)
  const refused=/^SecurityError: (?:Failed to execute '\w+' on '\w+': )?Failed to read a named property 'ran' from 'Window': Blocked a frame with origin "null"/;
  assert.deepEqual(errors.filter(text=>!refused.test(text)),[]);assert.ok(errors.length>10,errors.length+' refused');
}));
