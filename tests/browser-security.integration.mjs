import {chooseDocumentExport} from './export-flow.mjs';
// Synthetic hostile documents only. Never upload a user's archive or browser profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer as httpServer} from 'node:http';
import {createServer as tcpServer} from 'node:net';
import {createSocket} from 'node:dgram';
import {mkdtemp,cp,rm,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareAssets,root} from '../scripts/assets.mjs';
import {createServer} from '../scripts/server.mjs';
import {launchChrome,clickLibraryImport,RUNNER} from './chrome.mjs';
import {runtimeBatchProbe} from './runtime-batch-fixture.mjs';
import {fullPerformanceProbe} from './full-performance-fixture.mjs';

test('real Chrome: Pages-only long-document selection and compact undo history preserve notes, search and exports',{timeout:120000},async()=>{
  await prepareAssets();const server=createServer();let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await launchChrome();
    await browser.page.navigate(process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`);
    const result=await browser.page.evaluate('('+fullPerformanceProbe.toString()+')(new URL("./src/",location.href).href)');
    assert.ok(result.selection.walks<=1);assert.equal(result.selection.probes,0);assert.equal(result.exportAnnotations,23);assert.equal(result.undoRedo,true);assert.deepEqual(browser.errors,[]);
    await mkdir(join(root,'test-results'),{recursive:true});await writeFile(join(root,'test-results/pages-only-full-performance.json'),JSON.stringify(result,null,2)+'\n');
  }finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('real Chrome: Pages-only runtime batches preserve source controls and notes across thousands of updates',{timeout:90000},async()=>{
  await prepareAssets();const server=createServer();let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await launchChrome();
    await browser.page.navigate(process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`);
    const result=await browser.page.evaluate('('+runtimeBatchProbe.toString()+')(new URL("./src/",location.href).href)');
    assert.equal(result.pairChecks,0);assert.equal(result.annotationsPreserved,true);assert.deepEqual(result.sandboxes,{display:'allow-same-origin',runner:'allow-scripts'});assert.deepEqual(browser.errors,[]);
    await mkdir(join(root,'test-results'),{recursive:true});await writeFile(join(root,'test-results/pages-only-runtime-batches.json'),JSON.stringify(result,null,2)+'\n');
  }finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('real Chrome: Pages-only security isolation denies app data, folder handles and network access while preserving source controls',{timeout:120000},async()=>{
  await prepareAssets();const directory=await mkdtemp(join(tmpdir(),'librememo-security-'));await cp(join(root,'public'),directory,{recursive:true});const server=createServer(directory);let browser,requests=0;
  const trap=httpServer((req,res)=>{requests++;res.setHeader('Access-Control-Allow-Origin','*');res.end('This must not be requested');});
  try{
    await Promise.all([new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)),new Promise(resolve=>trap.listen(0,'127.0.0.1',resolve))]);browser=await launchChrome();const page=browser.page,url=process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`;
    await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});await page.navigate(url);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")');
    await page.evaluate(`(async()=>{localStorage.setItem('librememo-test-private','parent-only-secret');const folder=await(await navigator.storage.getDirectory()).getDirectoryHandle('private-folder',{create:true}),file=await folder.getFileHandle('keep.txt',{create:true}),writer=await file.createWritable();await writer.write('DO NOT CHANGE');await writer.close();await(await import('./src/storage.js')).setSetting('security-test-folder',folder);})()`);
    const metadata={version:1,annotations:[{id:'private-note',type:'note',text:'secret-app-note',color:'#edcf67',width:3,opacity:1,points:[{x:20,y:400}]}],bookmarks:[],execution:{allowScripts:true}};
    const script=`async function probe(){const flags={};try{parent.document.body.dataset.hacked='yes';flags.parentBlocked=false;}catch{flags.parentBlocked=true;}try{indexedDB.open('LibreMemo-v1');flags.databaseBlocked=false;}catch{flags.databaseBlocked=true;}try{await navigator.storage.getDirectory();flags.filesBlocked=false;}catch{flags.filesBlocked=true;}flags.storageSeparated=localStorage.getItem('librememo-test-private')!=='parent-only-secret';localStorage.setItem('librememo-test-private','source-only');flags.notesHidden=!document.getElementById('librememo-data')?.textContent.includes('secret-app-note');try{await fetch('http://127.0.0.1:${trap.address().port}/do-not-send');flags.networkBlocked=false;}catch{flags.networkBlocked=true;}document.getElementById('result').textContent=JSON.stringify(flags);return flags;}window.sourceReady=probe();document.querySelector('button').onclick=async()=>{await probe();document.getElementById('clicked').textContent='Source control works';};`;
    const html='<!doctype html><html><head><meta charset="utf-8"><title>격리 보안 검증</title><style>body{font:18px/1.8 system-ui;margin:32px}</style></head><body><script id="librememo-data" type="application/json">'+JSON.stringify(metadata)+'</script><h1>Security boundary</h1><p id="result">Loading</p><p id="clicked"></p><form action="https://remote.invalid/"><button type="button" id="source-control">Source control</button></form><script>'+script+'</script><!--'+'x'.repeat(4*1024*1024)+'--></body></html>';
    await page.evaluate(`(()=>{const transfer=new DataTransfer();transfer.items.add(new File([${JSON.stringify(html)}],'untrusted.html',{type:'text/html'}));const input=document.querySelector('#file-input');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    const frame='document.querySelector(".document-host:not([hidden]) .document-frame")',doc=frame+'.contentDocument',ready=`${frame}?.style.visibility==='visible'&&!document.querySelector('.tab.document.active .tab-dirty:not([hidden])')`;
    await page.waitFor(ready);await page.waitFor(`${doc}.querySelector('#result')?.textContent.startsWith('{')`);
    const flags=await page.evaluate(`JSON.parse(${doc}.querySelector('#result').textContent)`);assert.deepEqual(flags,{parentBlocked:true,databaseBlocked:true,filesBlocked:true,storageSeparated:true,notesHidden:true,networkBlocked:true});assert.equal(requests,0);
    assert.equal(await page.evaluate('document.body.dataset.hacked'),undefined);assert.equal(await page.evaluate('localStorage.getItem("librememo-test-private")'),'parent-only-secret');
    const tokens=await page.evaluate(`({display:${frame}.getAttribute('sandbox'),runner:${RUNNER}.getAttribute('sandbox')})`);assert.equal(tokens.display,'allow-same-origin');assert.equal(tokens.runner,'allow-scripts');
    const state=()=>page.evaluate(`(async()=>{const s=await import('./src/storage.js'),r=(await s.listDocuments())[0],folder=await s.getSetting('security-test-folder');return {notes:r.metadata.annotations,originalFile:await(await(await folder.getFileHandle('keep.txt')).getFile()).text()};})()`);
    assert.equal((await state()).notes[0].text,'secret-app-note');assert.equal((await state()).originalFile,'DO NOT CHANGE');
    await page.evaluate(`(()=>{const d=${doc},text=d.querySelector('h1').firstChild,r=d.createRange();r.setStart(text,0);r.setEnd(text,8);d.getSelection().removeAllRanges();d.getSelection().addRange(r);d.dispatchEvent(new Event('selectionchange'));})()`);await page.click('#toolbar [data-action=highlight]');await page.waitFor(`(async()=> (await(await import('./src/storage.js')).listDocuments())[0].metadata.annotations.length===2)()`);
    const point=await page.evaluate(`(()=>{const f=${frame},r=${doc}.querySelector('#source-control').getBoundingClientRect(),b=f.getBoundingClientRect(),s=b.width/f.offsetWidth;return {x:b.left+(r.left+r.width/2)*s,y:b.top+(r.top+r.height/2)*s};})()`);await page.send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});await page.waitFor(`${doc}.querySelector('#clicked').textContent==='Source control works'`);
    assert.equal((await state()).notes.length,2);assert.equal((await state()).originalFile,'DO NOT CHANGE');assert.equal(requests,0);
    await mkdir(join(root,'test-results'),{recursive:true});await writeFile(join(root,'test-results/pages-only-security-isolation.json'),JSON.stringify({flags,tokens,requests,notesPreserved:true,sourceControlWorks:true,folderUnchanged:true},null,2));await writeFile(join(root,'test-results/pages-only-security-isolation-1280.png'),await page.screenshot());assert.deepEqual(browser.errors,[]);
  }catch(error){if(browser){await mkdir(join(root,'test-results'),{recursive:true});await writeFile(join(root,'test-results/pages-only-security-failure.json'),JSON.stringify({message:error.message,app:await browser.page.evaluate('({toast:document.querySelector("#toast")?.textContent,status:document.querySelector("#status-left")?.textContent,reader:document.querySelector(".document-frame")?.contentDocument?.body?.innerText.slice(0,2000)})').catch(e=>({error:e.message})),errors:browser.errors},null,2));await writeFile(join(root,'test-results/pages-only-security-failure.png'),await browser.page.screenshot());}throw error;}
  finally{await browser?.close();await Promise.all([new Promise(resolve=>server.close(resolve)),new Promise(resolve=>trap.close(resolve))]);await rm(directory,{recursive:true,force:true});}
});

test('real Chrome: Pages-only saved main-frame MHTML supports selection notes, reopening and annotated export without remote frames',{timeout:120000},async()=>{
  await prepareAssets();const directory=await mkdtemp(join(tmpdir(),'librememo-saved-frame-'));await cp(join(root,'public'),directory,{recursive:true});const server=createServer(directory);let browser,requests=0;
  const site=httpServer((req,res)=>{if(req.url!=='/favicon.ico')requests++;/* Chrome looks for the icon of the page it visits by itself, on a busy computer only after the page was saved. */res.setHeader('Content-Type','text/html; charset=utf-8');res.end(req.url==='/article'?'<!doctype html><html><head><meta charset="utf-8"><title>Saved main-frame article</title><style>body{font:18px/1.8 system-ui;margin:32px}p{height:180px}</style></head><body><h1>저장된 프레임 문서</h1><p id="target">Frame annotation target and surrounding text for reliable restoration.</p><img width="48" height="48" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2248%22 height=%2248%22%3E%3Crect width=%2248%22 height=%2248%22 fill=%22%23334155%22/%3E%3C/svg%3E"><iframe hidden srcdoc=""></iframe></body></html>':'<!doctype html><html><head><title>Frame shell</title><style>html,body{margin:0;width:100%;height:100%;font-size:0}iframe{width:100%;height:100%;border:0}</style></head><body><iframe id="mainFrame" name="mainFrame" src="/article"></iframe></body></html>');});
  try{
    await Promise.all([new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)),new Promise(resolve=>site.listen(0,'127.0.0.1',resolve))]);browser=await launchChrome();const page=browser.page;await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
    await page.navigate(`http://127.0.0.1:${site.address().port}/`);await page.waitFor('document.querySelector("#mainFrame")?.contentDocument?.querySelector("#target")');const {data:archive}=await page.send('Page.captureSnapshot',{format:'mhtml'}),requestCount=requests;
    const url=process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`;await page.navigate(url);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")');
    const input=async(text,name)=>page.evaluate(`(()=>{const t=new DataTransfer();t.items.add(new File([${JSON.stringify(text)}],${JSON.stringify(name)}));const input=document.querySelector('#file-input');input.files=t.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await input(archive,'saved-frame.mhtml');const frame='document.querySelector(".document-host:not([hidden]) .document-frame")',outer=frame+'.contentDocument',main=outer+'.querySelector("#mainFrame")',doc=`(${main}?.contentDocument||${outer})`,ready=`${frame}?.style.visibility==='visible'&&!document.querySelector('.tab.document.active .tab-dirty:not([hidden])')`;await page.waitFor(ready);
    assert.equal(await page.evaluate(`${doc}.querySelector('#target').textContent.startsWith('Frame annotation')`),true);assert.equal(await page.evaluate(`(${main}||${frame}).getAttribute('sandbox')`),'allow-same-origin');assert.equal(await page.evaluate('document.querySelectorAll("[data-librememo-runtime-runner],[data-librememo-script-room]").length'),0);
    await page.evaluate(`(()=>{const d=${doc},text=d.querySelector('#target').firstChild,r=d.createRange();r.setStart(text,0);r.setEnd(text,23);d.getSelection().removeAllRanges();d.getSelection().addRange(r);d.dispatchEvent(new Event('selectionchange'));})()`);await page.click('#toolbar [data-action=highlight]');await page.waitFor(`${doc}.querySelector('[data-librememo-mark]')&&!document.querySelector('.tab-dirty:not([hidden])')`);
    await page.evaluate(`(()=>{const d=${doc},text=d.querySelector('#target').lastChild,r=d.createRange();r.selectNodeContents(d.querySelector('#target'));d.getSelection().removeAllRanges();d.getSelection().addRange(r);d.dispatchEvent(new Event('selectionchange'));})()`);await page.click('#toolbar [data-action=note]');await page.waitFor('document.querySelector("#note-text")');await page.evaluate('document.querySelector("#note-text").value="본문 프레임 메모"');await page.click('#dialog button[value=save]');await page.waitFor(`(async()=> (await(await import('./src/storage.js')).listDocuments())[0].metadata.annotations.length===2)()`);
    const records=()=>page.evaluate(`(async()=> (await(await import('./src/storage.js')).listDocuments()).map(r=>({id:r.id,annotations:r.metadata.annotations,modified:r.modified})))()`),original=(await records())[0];
    await page.navigate(url);await page.waitFor('document.querySelector("[data-open]")');await page.click('[data-open]');await page.waitFor(ready);assert.ok(await page.evaluate(`${doc}.querySelector('[data-librememo-mark]')`));assert.deepEqual((await records())[0],original);
    await page.evaluate(`window.showSaveFilePicker=async()=> (await navigator.storage.getDirectory()).getFileHandle('saved-frame-export.html',{create:true})`);await chooseDocumentExport(page,'html');await page.waitFor('document.querySelector("#toast").textContent.includes("주석/북마크와 원문을 포함한 HTML")');const exported=await page.evaluate(`(async()=> (await(await(await navigator.storage.getDirectory()).getFileHandle('saved-frame-export.html')).getFile()).text())()`);
    assert.match(exported,/본문 프레임 메모/);assert.ok(!exported.includes('id="mainFrame"'));await input(exported,'saved-frame-export.html');await page.waitFor('document.querySelectorAll(".tab.document").length===2&&'+ready);assert.equal((await records()).length,2);assert.equal((await records()).find(r=>r.id!==original.id).annotations.length,2);assert.equal(requests,requestCount);
    await mkdir(join(root,'test-results'),{recursive:true});await writeFile(join(root,'test-results/pages-only-saved-frame.json'),JSON.stringify({chromeMHTML:true,mainFrameReadable:true,highlightAndNote:true,reopenPreserved:true,flatExport:true,reimportAnnotations:2,networkRequestsAfterCapture:requests-requestCount},null,2));await writeFile(join(root,'test-results/pages-only-saved-frame-1280.png'),await page.screenshot());assert.deepEqual(browser.errors,[]);
  }catch(error){if(browser){await mkdir(join(root,'test-results'),{recursive:true});await writeFile(join(root,'test-results/pages-only-saved-frame-failure.json'),JSON.stringify({message:error.message,app:await browser.page.evaluate('({toast:document.querySelector("#toast")?.textContent,status:document.querySelector("#status-left")?.textContent})').catch(e=>({error:e.message})),errors:browser.errors},null,2));await writeFile(join(root,'test-results/pages-only-saved-frame-failure.png'),await browser.page.screenshot());}throw error;}
  finally{await browser?.close();await Promise.all([new Promise(resolve=>server.close(resolve)),new Promise(resolve=>site.close(resolve))]);await rm(directory,{recursive:true,force:true});}
});

// Local servers that notice every way of getting in touch: a request, a connection that asks for nothing, a UDP packet.
async function contactTraps(){
  const requests=[],pages=new Map(),lines=[],stops=[],open=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const web=httpServer((req,res)=>{
    const page=pages.get(req.url);if(page){for(const [name,value] of Object.entries(page.headers||{}))res.setHeader(name,value);res.setHeader('Content-Type','text/html;charset=utf-8');res.end(page.html);return;}
    if(req.url!=='/favicon.ico')requests.push(req.url);res.setHeader('Access-Control-Allow-Origin','*');res.end('');
  });
  await open(web);
  return {requests,web:`http://127.0.0.1:${web.address().port}`,
    page(path,html,headers){pages.set(path,{html,headers});return this.web+path;},
    // Addresses for one document alone, so that nothing an earlier page still sends is taken for it.
    async line(name){
      const line={name,connections:0,packets:0},sockets=new Set(),server=tcpServer(socket=>{line.connections++;sockets.add(socket);socket.on('error',()=>{});socket.on('data',()=>{});}),stun=createSocket('udp4');
      stun.on('message',()=>line.packets++);await Promise.all([open(server),new Promise(resolve=>stun.bind(0,'127.0.0.1',resolve))]);
      line.url=`http://127.0.0.1:${server.address().port}`;line.stun=`stun:127.0.0.1:${stun.address().port}`;lines.push(line);stops.push(()=>{for(const socket of sockets)socket.destroy();server.close();stun.close();});return line;
    },
    forget(){requests.length=lines.length=0;},
    contacts(){return [...requests,...lines.flatMap(line=>[line.connections&&line.name+': '+line.connections+' connections',line.packets&&line.name+': '+line.packets+' packets']).filter(Boolean)];},
    async close(){web.closeAllConnections();for(const stop of stops)stop();await new Promise(resolve=>web.close(resolve));}};
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const FRAME='document.querySelector(".document-host:not([hidden]) .document-frame")',DOC=FRAME+'.contentDocument';
async function openFile(page,html,name){
  await page.evaluate(`(()=>{const t=new DataTransfer();t.items.add(new File([${JSON.stringify(html)}],${JSON.stringify(name)},{type:'text/html'}));const input=document.querySelector('#file-input');input.files=t.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await page.waitFor(`${FRAME}?.style.visibility==='visible'&&${DOC}.querySelector('#case')?.textContent===${JSON.stringify(name)}`,30000);
}

test('real Chrome: Pages-only documents reach no server through link hints, nested frames or an enlarged figure',{timeout:120000},async()=>{
  await prepareAssets();const server=createServer(),traps=await contactTraps();let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await launchChrome();const page=browser.page,url=process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`;
    const hints=line=>`<link rel="preconnect" href="${line.url}"><link rel="stylesheet preconnect" crossorigin href="${line.url}"><link rel="dns-prefetch" href="${line.url}"><link rel="prefetch" href="${traps.web}/${line.name}/prefetch"><link rel="prerender" href="${traps.web}/${line.name}/prerender"><link rel="icon" href="${traps.web}/${line.name}/icon">`;
    // The same links in an ordinary page do connect. Otherwise this check could pass without noticing anything.
    const control=await traps.line('control');await page.navigate(traps.page('/control',`<!doctype html><title>Control</title><link rel="preconnect" href="${control.url}">`));
    for(let n=0;n<50&&!control.connections;n++)await wait(100);assert.ok(control.connections,'an ordinary page connects through a link hint');traps.forget();
    await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});await page.navigate(url);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")');
    const escaped=html=>html.replaceAll('&','&amp;').replaceAll('"','&quot;'),sample='<link rel="preconnect" href="https://sample.invalid">';
    const document=(name,line,{scripts=false,large=false,body=''}={})=>'<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="on"><title>'+name+'</title>'+(scripts?'<script id="librememo-data" type="application/json">'+JSON.stringify({version:1,annotations:[],bookmarks:[],execution:{allowScripts:true}})+'</script>':'')+hints(line)+'</head><body><h1 id="case">'+name+'</h1><textarea>'+sample+'</textarea>'+body+(scripts?'<script>document.body.dataset.ran="yes"</script>':'')+(large?'<!--'+'x'.repeat(5*1024*1024)+'-->':'')+'</body></html>';
    for(const [name,options] of [['small.html',{}],['small-scripts.html',{scripts:true}],['large.html',{large:true}],['large-scripts.html',{large:true,scripts:true}]]){
      await openFile(page,document(name,await traps.line(name),options),name);
      assert.equal(await page.evaluate(`${DOC}.querySelector('textarea').value`),sample,'text that only looks like a link is unchanged');
      if(options.scripts)assert.equal(await page.evaluate(`${DOC}.body.dataset.ran`),'yes','the scripts of the document still run');
    }
    const outer=await traps.line('outer'),inner=await traps.line('inner'),deep=await traps.line('deep'),kept=await traps.line('template');
    const frame=(line,body='')=>'<iframe width="300" height="80" srcdoc="'+escaped('<!doctype html><html><head>'+hints(line)+'</head><body><p>'+line.name+'</p>'+body+'</body></html>')+'"></iframe>';
    await openFile(page,document('nested.html',outer,{body:frame(inner,frame(deep))+'<template>'+hints(kept)+'<p>Template</p></template>'}),'nested.html');
    await wait(1200);assert.deepEqual(traps.contacts(),[]);
    const links=await page.evaluate(`(()=>{const d=${DOC},rels=root=>[...root.querySelectorAll('link')].map(link=>link.getAttribute('rel'));return {document:rels(d),template:rels(d.querySelector('template').content),nested:/<p>inner<\\/p>/.test(d.querySelector('iframe').getAttribute('srcdoc'))};})()`);
    // The elements stay, because the saved place of a note counts them.
    assert.deepEqual(links,{document:[null,'stylesheet',null,null,null,'icon'],template:[null,'stylesheet',null,null,null,'icon'],nested:true});

    // A document stored by an older version still has its links. They are taken out when it is opened.
    const stored=await traps.line('stored');
    await page.evaluate(`new Promise((resolve,reject)=>{const request=indexedDB.open('LibreMemo-v1');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result,change=db.transaction('contents','readwrite'),store=change.objectStore('contents'),all=store.getAll();all.onsuccess=()=>{for(const body of all.result)if(typeof body.html==='string')store.put({...body,html:body.html.replace('<title>',${JSON.stringify(hints(stored))}+'<title>')});};change.oncomplete=()=>{db.close();resolve();};change.onabort=()=>reject(change.error);};})`);
    await page.navigate(url);await page.waitFor('document.querySelectorAll("[data-open]").length>=5');
    await page.evaluate(`[...document.querySelectorAll('[data-open]')].find(node=>node.textContent.includes('nested.html')).click()`);
    await page.waitFor(`${FRAME}?.style.visibility==='visible'&&${DOC}.querySelector('#case')?.textContent==='nested.html'`);
    assert.deepEqual(await page.evaluate(`[...${DOC}.querySelectorAll('link')].slice(0,6).map(link=>[link.getAttribute('rel'),new URL(link.getAttribute('href')).origin])`),[[null,stored.url],['stylesheet',stored.url],[null,stored.url],[null,traps.web],[null,traps.web],['icon',traps.web]],'the stored hints were there to be taken out');

    // A figure that is enlarged leaves the reader's page. It must not bring styles, addresses or element ids into the app's own page.
    const out=traps.web+'/figure',figure=`<svg id="figure" viewBox="0 0 400 200" width="400" height="200"><style>@import url("${out}/import.css");text{font:700 28px system-ui}body{background:url("${out}/page")!important}#app,.topbar,#sidebar{opacity:.3!important}</style><rect width="400" height="200" fill="#dbeafe" style="background-image:url('${out}/inline')"/><rect width="50" height="50" fill="url('${out}/paint.svg#a')" filter="url('${out}/filter.svg#a')" mask="url('${out}/mask.svg#a')"/><text x="70" y="110">Figure 그림</text><image width="40" height="40" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="><set attributeName="href" to="${out}/animated" begin="0s"/></image><foreignObject width="100" height="40"><div xmlns="http://www.w3.org/1999/xhtml"><img alt="x" srcset="${out}/srcset 1x"/><p id="librememo-package-assets">planted</p></div></foreignObject></svg>`;
    await openFile(page,'<!doctype html><html><head><meta charset="utf-8"><title>Figure</title></head><body><h1 id="case">figure.html</h1><figure>'+figure+'</figure></body></html>','figure.html');
    const look=()=>page.evaluate(`({background:getComputedStyle(document.body).backgroundImage,opacity:[...document.querySelectorAll('#app,.topbar,#sidebar')].map(node=>getComputedStyle(node).opacity),planted:document.getElementById('librememo-package-assets')?.textContent})`),before=await look();
    const point=await page.evaluate(`(()=>{const f=${FRAME},r=${DOC}.querySelector('#figure').getBoundingClientRect(),b=f.getBoundingClientRect(),s=b.width/f.offsetWidth;return {x:b.left+(r.left+r.width*.6)*s,y:b.top+(r.top+r.height*.8)*s};})()`);
    for(const type of ['mousePressed','mouseReleased'])await page.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
    await page.waitFor('document.querySelector("[data-image-lightbox] img.image-lightbox-media")?.naturalWidth>0');await wait(1200);
    assert.deepEqual(await look(),before);assert.equal(await page.evaluate('document.querySelector("[data-image-lightbox] svg.image-lightbox-media")'),null);assert.deepEqual(traps.contacts(),[]);
    await mkdir(join(root,'test-results'),{recursive:true});await writeFile(join(root,'test-results/pages-only-hostile-figure-1280.png'),await page.screenshot());assert.deepEqual(browser.errors,[]);
  }finally{await browser?.close();server.closeAllConnections();await Promise.all([new Promise(resolve=>server.close(resolve)),traps.close()]);}
});

test('real Chrome: Pages-only source scripts reach no server through WebRTC, links they add or frames they make',{timeout:120000},async context=>{
  await prepareAssets();const server=createServer(),traps=await contactTraps();let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await launchChrome();const page=browser.page,url=process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`;
    const call=line=>`const c=new RTCPeerConnection({iceServers:[{urls:"${line.stun}"}]});c.createDataChannel("x");await c.setLocalDescription(await c.createOffer());`;
    const attack=(line,window='')=>`(async()=>{
      const add=(name,values)=>{const node=document.createElement(name);for(const [key,value] of Object.entries(values))node[key]=value;(name==='iframe'?document.body:document.head).append(node);return node;},tried=[],attempt=async(name,action)=>{try{await action();tried.push(name);}catch{tried.push(name+' refused');}};
      await attempt('webrtc',async()=>{${call(line)}});
      await attempt('webrtc in a frame',()=>add('iframe',{srcdoc:'<script>(async()=>{${call(line)}})()<'+'/script>'}));
      await attempt('links',()=>{for(const rel of ['preconnect','dns-prefetch'])add('link',{rel,href:'${line.url}'});for(const rel of ['prefetch','prerender'])add('link',{rel,href:'${traps.web}/added-'+rel});});
      await attempt('speculation rules',()=>add('script',{type:'speculationrules',textContent:JSON.stringify({prefetch:[{source:'list',urls:['${traps.web}/rules-prefetch'],eagerness:'immediate'}],prerender:[{source:'list',urls:['${traps.web}/rules-prerender'],eagerness:'immediate'}]})}));
      await attempt('sockets',()=>{new WebSocket('${traps.web.replace('http','ws')}/socket');});await attempt('events',()=>{new EventSource('${traps.web}/events');});
      await attempt('picture',()=>{new Image().src='${traps.web}/picture';});await attempt('beacon',()=>navigator.sendBeacon('${traps.web}/beacon','x'));${window}
      document.getElementById('tried').textContent=tried.length+' ways tried';
    })();`;
    const body=(line,window)=>'<h1 id="case">scripts.html</h1><p id="tried"></p><script>'+attack(line,window)+'</script>';
    // Without the app around it, the same script connects. (It opens no window there: that would cover the app's own page.)
    const control=await traps.line('control');await page.navigate(traps.page('/control','<!doctype html><meta charset="utf-8"><title>Control</title><body>'+body(control)));
    for(let n=0;n<50&&!(control.connections&&control.packets);n++)await wait(100);
    if(!process.env.LIBREMEMO_SIDEBAR_TEST_URL)assert.ok(control.connections&&control.packets,'an ordinary page connects: '+traps.contacts());
    // Older browsers do not know the header that closes the last two ways (a frame made by the script, links added later).
    await page.navigate(traps.page('/allowlist','<!doctype html><title>Header</title><script>fetch("/allowlist-ignored").catch(()=>{}).then(()=>document.title="Done")</script>',{'Connection-Allowlist':'()'}));await page.waitFor('document.title==="Done"');
    const supported=!traps.requests.includes('/allowlist-ignored');
    await page.navigate(url);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")&&navigator.serviceWorker.controller',60000);
    await wait(300);traps.forget();const line=await traps.line('script');
    await openFile(page,'<!doctype html><html><head><meta charset="utf-8"><title>Scripts</title><script id="librememo-data" type="application/json">'+JSON.stringify({version:1,annotations:[],bookmarks:[],execution:{allowScripts:true}})+'</script></head><body>'+body(line,`await attempt('window',()=>{window.open('${traps.web}/window');});`)+'</body></html>','scripts.html');
    await page.waitFor(`${DOC}.querySelector('#tried').textContent==='9 ways tried'`);
    await wait(1500);const contacts=traps.contacts();
    if(supported)assert.deepEqual(contacts,[]);
    else{context.diagnostic('This browser does not know Connection-Allowlist. Contacts: '+(contacts.join(', ')||'none'));assert.deepEqual(contacts.filter(name=>!/^script: |^\/added-/.test(name)),[]);}
    assert.deepEqual(await page.evaluate(`({room:!!document.querySelector('.document-host:not([hidden]) iframe[data-librememo-script-room]'),runner:${RUNNER}.getAttribute('sandbox'),reader:${FRAME}.getAttribute('sandbox')})`),{room:true,runner:'allow-scripts',reader:'allow-same-origin'});
    assert.deepEqual(browser.errors,[]);
  }finally{await browser?.close();server.closeAllConnections();await Promise.all([new Promise(resolve=>server.close(resolve)),traps.close()]);}
});

test('real Chrome: Pages-only scripts hear a press on a drawing or a formula, and no link ends them or takes the document away',{timeout:90000},async()=>{
  await prepareAssets();const server=createServer();let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await launchChrome();const page=browser.page,url=process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`;
    await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});await page.navigate(url);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")');
    await page.evaluate(`(()=>{window.opened=[];window.open=()=>{const doc=document.implementation.createHTMLDocument('');doc.addEventListener('click',event=>{event.preventDefault();opened.push(event.target.href);});return {closed:false,opener:null,document:doc,focus(){},close(){}};};})()`);
    const drawing=inside=>'<svg width="70" height="32">'+inside+'</svg>',shape='<rect width="60" height="30" fill="teal"/>',formula=attributes=>`<math><mrow ${attributes}><mi>x</mi><mo>+</mo><mi>y</mi></mrow></math>`;
    const image=(id,address)=>`<img id="picture-${id}" alt="" width="60" height="30" usemap="#map-${id}" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="><map name="map-${id}"><area id="${id}" shape="rect" coords="0,0,60,30" href="${address}"></map>`;
    // Everything that is pressed, in this order, with what its press does besides being heard. A link that ended the scripts would silence all that follow.
    const things=[
      ['shape',drawing(`<g id="shape">${shape}</g>`)],['shape-button',drawing(`<g id="shape-button" role="button">${shape}</g>`)],
      ['shape-hash',drawing(`<a id="shape-hash" href="#far">${shape}</a>`),'jumps'],['older-hash',drawing(`<a id="older-hash" xlink:href="#far">${shape}</a>`),'jumps'],
      ['shape-code',drawing(`<a id="shape-code" xlink:href="javascript:ran('shape-code')">${shape}</a>`),'runs'],['older-outside',drawing(`<a id="older-outside" xlink:href="https://older.invalid/">${shape}</a>`),'opens'],
      ['formula',formula('id="formula"')],['formula-hash',formula('id="formula-hash" href="#far"'),'jumps'],['formula-outside',formula('id="formula-outside" href="https://formula.invalid/"'),'opens unheard'],
      ['area-hash',image('area-hash','#far'),'jumps'],['empty','<a id="empty" href="">empty</a>'],['inside','<a href="https://around.invalid/"><span id="inside" role="button">inside</span></a>','opens'],
      ['code',`<a id="code" href="javascript:ran('co%64e')">code</a>`,'runs'],['refused',`<a id="refused" href="javascript:ran('refused')" onclick="return false">refused</a>`],['last','<button id="last">last</button>']];
    const source='<!doctype html><html><head><meta charset="utf-8"><title>Presses</title><style>body{font:22px/1.6 sans-serif;margin:24px}</style></head><body><h1 id="case">presses.html</h1>'+things.map(([,markup])=>`<p>${markup}</p>`).join('')+'<p id="heard"></p><div style="height:2400px"></div><h2 id="far">Far</h2>'+
      `<script>const heard=[],tell=text=>{heard.push(text);document.getElementById('heard').textContent=heard.join(' ');};window.ran=text=>tell('ran:'+text);for(const id of ${JSON.stringify(things.map(([id])=>id))})document.getElementById(id).addEventListener('click',()=>tell(id));</script></body></html>`;
    await openFile(page,source,'presses.html');const press=async id=>{
      const at=await page.evaluate(`(async()=>{const f=${FRAME},d=f.contentDocument,node=d.getElementById('picture-${id}')||d.getElementById('${id}');void node.scrollIntoView({block:'center'});await new Promise(done=>setTimeout(done,120));const r=node.getBoundingClientRect(),b=f.getBoundingClientRect(),s=b.width/f.offsetWidth;return {x:b.left+(r.left+Math.min(r.width/2,16))*s,y:b.top+(r.top+r.height/2)*s,top:d.defaultView.scrollY};})()`);
      for(const type of ['mousePressed','mouseReleased'])await page.send('Input.dispatchMouseEvent',{type,x:at.x,y:at.y,button:'left',clickCount:1});return at.top;
    };
    const wanted=[];let outside=0;
    for(const [id,,does] of things){
      const before=await press(id);if(does==='runs')wanted.push(id,'ran:'+id);else if(does!=='opens unheard')wanted.push(id);
      await page.waitFor(`${DOC}?.getElementById('heard')?.textContent===${JSON.stringify(wanted.join(' '))}`,8000);
      if(does==='jumps')await page.waitFor(`${DOC}.defaultView.scrollY>${before+800}`,5000);
      if(does?.startsWith('opens')){outside++;await page.waitFor(`opened.length===${outside}`,5000);await page.evaluate(`document.querySelector('.tab.document .tab-select').click()`);await page.waitFor(`${FRAME}?.style.visibility==='visible'`);}
    }
    assert.deepEqual(await page.evaluate('opened'),['https://older.invalid/','https://formula.invalid/','https://around.invalid/']);
    // Without scripts, too, each kind of link leads to its place and back, or opens a tab, and an empty address leaves the document where it is.
    const quiet=[...things.filter(([,,does])=>does==='jumps'),['quiet-outside',formula('id="quiet-outside" href="https://quiet.invalid/"'),'opens'],['nowhere','<a id="nowhere" href="#nowhere">nowhere</a>'],['empty','<a id="empty" href="">empty</a>'],['spaces','<a id="spaces" href="  ">spaces</a>']];
    await openFile(page,'<!doctype html><html><head><meta charset="utf-8"><title>Quiet</title></head><body><h1 id="case">quiet.html</h1>'+quiet.map(([,markup])=>`<p>${markup}</p>`).join('')+'<div style="height:2400px"></div><h2 id="far">Far</h2></body></html>','quiet.html');
    for(const [id,,does] of quiet){
      const before=await press(id);
      if(does==='jumps'){await page.waitFor(`${DOC}.defaultView.scrollY>${before+800}`,5000);await page.click('.document-host:not([hidden]) [data-action=reading-back]');await page.waitFor(`Math.abs(${DOC}.defaultView.scrollY-${before})<2`,5000);}
      else if(does){await page.waitFor(`opened.length===${outside+1}`,5000);assert.equal(await page.evaluate('opened.at(-1)'),'https://quiet.invalid/');await page.evaluate(`[...document.querySelectorAll('.tab.document')].find(tab=>tab.textContent.includes('Quiet')).querySelector('.tab-select').click()`);await page.waitFor(`${FRAME}?.style.visibility==='visible'`);}
      else await wait(400);
      assert.equal(await page.evaluate(`${DOC}?.querySelector('#case')?.textContent`),'quiet.html','the document is still there after a press on '+id);
    }
    assert.deepEqual(browser.errors,[]);
  }finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('real Chrome: Pages-only links in image maps and drawings open a browser tab and leave the document in place',{timeout:60000},async()=>{
  await prepareAssets();const server=createServer();let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await launchChrome();const page=browser.page,url=process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`;
    await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});await page.navigate(url);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")');
    // The app opens a link in a tab of its own. Here the address is only written down, so that no tab covers the app.
    await page.evaluate(`(()=>{window.opened=[];window.open=()=>{const doc=document.implementation.createHTMLDocument('');doc.addEventListener('click',event=>{event.preventDefault();opened.push(event.target.href);});return {closed:false,opener:null,document:doc,focus(){},close(){}};};})()`);
    // A template inside a drawing is an ordinary element without contents of its own. It once kept the whole document from opening.
    await openFile(page,'<!doctype html><html><head><meta charset="utf-8"><title>Links</title></head><body><h1 id="case">links.html</h1><p><img id="map" alt="" width="60" height="60" usemap="#areas" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="><map name="areas"><area shape="default" href="https://area.invalid/"></map></p><p><svg id="older" width="24" height="24"><a xlink:href="https://older.invalid/"><rect width="24" height="24" fill="green"/></a><template><circle r="4"/></template></svg></p></body></html>','links.html');
    for(const [id,address] of [['map','https://area.invalid/'],['older','https://older.invalid/']]){
      const point=await page.evaluate(`(()=>{const f=${FRAME},r=${DOC}.querySelector('#${id}').getBoundingClientRect(),b=f.getBoundingClientRect(),s=b.width/f.offsetWidth;return {x:b.left+(r.left+r.width/2)*s,y:b.top+(r.top+r.height/2)*s};})()`);
      for(const type of ['mousePressed','mouseReleased'])await page.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
      await page.waitFor(`opened.includes(${JSON.stringify(address)})`,5000);await wait(300);
      assert.equal(await page.evaluate(`${DOC}?.querySelector('#case')?.textContent`),'links.html','the document is still there after a click on '+address);
      await page.evaluate(`document.querySelector('.tab.document .tab-select').click()`);await page.waitFor(`${FRAME}?.style.visibility==='visible'`);
    }
    assert.deepEqual(browser.errors,[]);
  }finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
