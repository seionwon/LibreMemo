// Synthetic documents + isolated profiles only. No account, remote data or local user library.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {PDFDocument,PDFName,PDFDict,PDFHexString} from 'pdf-lib';
import {installDOM} from './dom.mjs';
import {parseHTML} from '../public/src/document.js';
import {createDocumentArchive} from '../public/src/document-archive.js';
import {readAnnotationsFile} from '../public/src/document-export.js';
import {root,prepareAssets,packageAssets} from '../scripts/assets.mjs';
import {pwaEntries} from '../public/src/distribution.js';
import {createServer} from '../scripts/server.mjs';
import {launchChrome,clickLibraryImport} from './chrome.mjs';
import {chooseDocumentExport} from './export-flow.mjs';
import {officeFixtures} from './office-fixtures.mjs';
installDOM();
const frame='document.querySelector(".document-host:not([hidden]) iframe")',doc=frame+'.contentDocument';
const ready=frame+'?.style.visibility==="visible"';
async function environment(){await prepareAssets();const folder=await mkdtemp(join(tmpdir(),'librememo-three-exports-'));for(const entry of pwaEntries(await packageAssets())){const name=join(folder,entry.name);await mkdir(join(name,'..'),{recursive:true});await writeFile(name,entry.data);}const server=createServer(folder);await new Promise(r=>server.listen(0,'127.0.0.1',r));return{folder,url:process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`,async close(){await new Promise(r=>server.close(r));await rm(folder,{recursive:true,force:true});}};}
async function chooseFile(page,bytes,name){await page.evaluate(`(async()=>{const root=await navigator.storage.getDirectory(),dir=await root.getDirectoryHandle('Export incoming fixture',{create:true}),h=await dir.getFileHandle(${JSON.stringify(name)},{create:true}),w=await h.createWritable();await w.write(Uint8Array.from(atob(${JSON.stringify(Buffer.from(bytes).toString('base64'))}),c=>c.charCodeAt(0)));await w.close();window.showOpenFilePicker=async()=>[h];})()`);await clickLibraryImport(page);}
async function importNotesOnOpenDoc(page,bytes,name,mode='merge'){
  await page.evaluate(`(async()=>{const root=await navigator.storage.getDirectory(),dir=await root.getDirectoryHandle('Export notes fixture',{create:true}),h=await dir.getFileHandle(${JSON.stringify(name)},{create:true}),w=await h.createWritable();await w.write(Uint8Array.from(atob(${JSON.stringify(Buffer.from(bytes).toString('base64'))}),c=>c.charCodeAt(0)));await w.close();window.showOpenFilePicker=async()=>[h];})()`);
  await page.waitFor('!document.querySelector("#toolbar").hidden',30000);
  await page.click('#toolbar [data-action=more]');
  await page.waitFor('!!document.querySelector("[data-more=import-annotations]")');
  assert.equal(await page.evaluate('document.querySelector("[data-more=migrate]").nextElementSibling?.dataset?.more'),'import-annotations');
  await page.click('[data-more="import-annotations"]');
  await page.waitFor('!!document.querySelector("#dialog[open] [data-annotations-import]")');
  const match=await page.evaluate('document.querySelector("[data-import-match]").dataset.importMatch');
  if(mode!=='merge')await page.click(`[data-annotations-import] input[name="import-mode"][value="${mode}"]`);
  await page.click('[data-import-apply]');
  await page.waitFor('!document.querySelector("#dialog").open&&/불러왔습니다|교체했습니다/.test(document.querySelector("#toast").textContent)',30000);
  return match;
}
async function saved(page){await page.waitFor(`(async()=>{const s=await import('./src/storage.js'),rows=await s.listDocuments();window.__exportRows=await Promise.all(rows.map(row=>s.getDocument(row.id)));return window.__exportRows.length&&!document.querySelector('.tab-dirty:not([hidden])');})()`,30000);}
async function exportFile(page,mode,name){await page.evaluate(`window.showSaveFilePicker=async()=> (await navigator.storage.getDirectory()).getFileHandle(${JSON.stringify(name)},{create:true})`);await chooseDocumentExport(page,mode);await page.waitFor('!document.querySelector("#dialog").open&&document.querySelector("#toast").textContent.includes("내보냈습니다")',60000);return Buffer.from(await page.evaluate(`(async()=>{const b=new Uint8Array(await(await(await navigator.storage.getDirectory()).getFileHandle(${JSON.stringify(name)})).getFile().then(f=>f.arrayBuffer()));let s='';for(let n=0;n<b.length;n+=8192)s+=String.fromCharCode(...b.subarray(n,n+8192));return btoa(s);})()`),'base64');}
function metadata(pdf=false){const m=parseHTML('<html><head><title>내보내기 검증</title></head><body><p>원본과 주석</p></body></html>').metadata;m.view={scrollTop:0,scrollLeft:0,autoFit:true,fontScale:1};m.annotations=[{id:'portable-note',type:'note',color:'#c55b23',width:3,opacity:1,anchor:'n1',points:[{x:.5,y:.42}],text:'한국어 메모 원본 보존',...(pdf?{pdfPage:1}:{})}];m.bookmarks=[{id:'portable-bookmark',title:'다시 읽을 곳',top:0,left:0,...(pdf?{pdfPosition:{page:2,y:.4}}:{})}];if(pdf){m.format='pdf';m.annotations.push({id:'portable-highlight',type:'highlight',color:'#f4ce55',width:3,opacity:.35,textAnchor:{quote:'sample text',start:0,end:11},pdfRects:[{page:1,x:.1,y:.12,w:.3,h:.04}],pdfPage:1},{id:'portable-rect',type:'rect',color:'#2852c1',width:3,opacity:1,anchor:'n1',points:[{x:.2,y:.6},{x:.4,y:.7}],pdfPage:1,fill:true,fillOpacity:.2},{id:'portable-pen',type:'pen',color:'#aa1844',width:3,opacity:1,anchor:'n1',points:[{x:.15,y:.8},{x:.19,y:.75},{x:.24,y:.83}],pdfPage:1});}return m;}

test('real Chrome: three HTML export modes, annotations/bookmarks import, legacy .librememo import and write failure safety',{timeout:150000},async()=>{
 const env=await environment();let chrome,receiver;
 try{
  const originalText='<html><head><title>원본 HTML</title></head><body><p>원본과 주석</p></body></html>';
  const original=new File([originalText],'원본.html',{type:'text/html'}),m=metadata(),initial=await createDocumentArchive({name:original.name,original,metadata:m});
  chrome=await launchChrome();const page=chrome.page;await page.navigate(env.url);await chooseFile(page,new Uint8Array(await initial.arrayBuffer()),'시작.librememo');await page.waitFor(ready,30000);await saved(page);
  assert.equal(await page.evaluate('window.__exportRows[0].metadata.annotations.length'),1);assert.equal(await page.evaluate('window.__exportRows[0].metadata.bookmarks.length'),1);
  // Cancel is a real menu action and cannot call a file picker or change the library.
  await page.evaluate('window.__pickerCalls=0;window.showSaveFilePicker=async()=>{window.__pickerCalls++;throw new DOMException("cancel","AbortError");}');await page.click('#save-page');await page.waitFor('!!document.querySelector("[data-document-export]")');
  assert.equal(await page.evaluate('document.querySelector("[data-document-export] input[name=export-scope]:checked").value'),'with-source');
  assert.equal(await page.evaluate('document.querySelector("[data-document-export] input[name=export-format]:checked").value'),'html');
  assert.equal(await page.evaluate('document.querySelector("[data-document-export] input[name=export-format][value=pdf]").disabled'),true);
  await page.click('[data-export-cancel]');assert.equal(await page.evaluate('window.__pickerCalls'),0);
  // Mobile dialog fits at 320px; its controls remain reachable.
  await page.send('Emulation.setDeviceMetricsOverride',{width:320,height:640,deviceScaleFactor:1,mobile:true});await page.click('#save-page');await page.waitFor('!!document.querySelector("[data-document-export]")');
  const fit=await page.evaluate('(()=>{const d=document.querySelector("#dialog"),r=d.getBoundingClientRect();return{left:r.left,right:r.right,width:innerWidth,overflow:d.scrollWidth>d.clientWidth+1};})()');assert.ok(fit.left>=0&&fit.right<=fit.width&&!fit.overflow,JSON.stringify(fit));await writeFile(join(root,'test-results/pages-only-export-320.png'),await page.screenshot());await page.click('[data-export-cancel]');await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  // A destination failure and a cancellation during writing must leave the source and current notes intact.
  await page.evaluate('window.__sourceWrite=false;window.showSaveFilePicker=async()=>({isSameEntry:async()=>true,createWritable:async()=>{window.__sourceWrite=true;throw Error("must not write the source");}});');await chooseDocumentExport(page,'html');await page.waitFor('!document.querySelector("[data-export-error]").hidden');assert.match(await page.evaluate('document.querySelector("[data-export-error]").textContent'),/원본을 덮어쓰지/);assert.equal(await page.evaluate('window.__sourceWrite'),false);await page.click('[data-export-cancel]');
  await page.evaluate('window.__aborted=0;window.showSaveFilePicker=async()=>({createWritable:async()=>({write:async()=>{throw new DOMException("디스크가 가득 찼습니다.","QuotaExceededError");},close:async()=>{throw Error("must not close a failed write");},abort:async()=>{window.__aborted++;}})});');await chooseDocumentExport(page,'html');await page.waitFor('document.querySelector("#dialog").open&&!document.querySelector("[data-export-error]").hidden');assert.match(await page.evaluate('document.querySelector("[data-export-error]").textContent'),/디스크가 가득/);assert.equal(await page.evaluate('window.__aborted'),1);await page.click('[data-export-cancel]');await saved(page);assert.equal(await page.evaluate('window.__exportRows[0].metadata.annotations.length'),1);
  await page.evaluate('window.__writing=false;window.__closed=false;window.__aborted=0;window.showSaveFilePicker=async()=>({createWritable:async()=>({write:()=>new Promise((resolve,reject)=>{window.__writing=true;window.__rejectWrite=reject;}),close:async()=>{window.__closed=true;},abort:async()=>{window.__aborted++;window.__rejectWrite(new DOMException("취소","AbortError"));}})});');await chooseDocumentExport(page,'html');await page.waitFor('window.__writing');await page.click('[data-export-cancel]');await page.waitFor('!document.querySelector("#dialog").open&&window.__aborted>0');assert.equal(await page.evaluate('window.__closed'),false);await saved(page);assert.equal(await page.evaluate('window.__exportRows[0].metadata.bookmarks.length'),1);
  // Export all 3 HTML modes.
  const withSource=await exportFile(page,'with-source-html','함께.html');
  const annotationsOnly=await exportFile(page,'annotations-only-html','주석북마크만.html');
  const sourceOnly=await exportFile(page,'source-only-html','원문만.html');
  assert.match(withSource.toString('utf8'),/id="librememo-data"/);
  assert.ok(annotationsOnly.toString('utf8').startsWith('<!--LibreMemo-Annotations:1-->'));
  const parsedNotes=await readAnnotationsFile(new File([annotationsOnly],'주석북마크만.html',{type:'text/html'}));
  assert.deepEqual(parsedNotes.annotations,m.annotations);assert.deepEqual(parsedNotes.bookmarks,m.bookmarks);
  assert.doesNotMatch(sourceOnly.toString('utf8'),/librememo-data|한국어 메모 원본 보존|다시 읽을 곳/);
  // Receiver imports source-only HTML, tries normal import of annotations-only (rejected with guide),
  // then imports annotations-only via Document tools (⋯) -> Import annotations/bookmarks file.
  receiver=await launchChrome();await receiver.page.navigate(env.url);
  await chooseFile(receiver.page,annotationsOnly,'주석북마크만.html');await receiver.page.waitFor('!document.querySelector("#toast").hidden&&document.querySelector("#toast").textContent.includes("주석/북마크 파일 불러오기")');
  await chooseFile(receiver.page,sourceOnly,'원본.html');await receiver.page.waitFor(ready,30000);await saved(receiver.page);
  assert.equal(await receiver.page.evaluate('window.__exportRows[0].metadata.annotations.length'),0);
  const match=await importNotesOnOpenDoc(receiver.page,annotationsOnly,'주석북마크만.html','merge');
  assert.equal(match,'exact');await saved(receiver.page);
  assert.equal(await receiver.page.evaluate('window.__exportRows[0].metadata.annotations[0].text'),m.annotations[0].text);
  assert.equal(await receiver.page.evaluate('window.__exportRows[0].metadata.bookmarks[0].title'),m.bookmarks[0].title);
  // Legacy .librememo import, duplicate choice and corruption rejection continue to work.
  const archiveBytes=Buffer.from(await initial.arrayBuffer());
  await chooseFile(receiver.page,archiveBytes,'복원.librememo');await receiver.page.waitFor(ready,30000);await saved(receiver.page);
  await chooseFile(receiver.page,archiveBytes,'다시.librememo');await receiver.page.waitFor('!!document.querySelector("[data-duplicate-import]")');await receiver.page.click('[data-duplicate-import] button[value=existing]');
  const broken=Buffer.from(archiveBytes);broken[80]^=1;await chooseFile(receiver.page,broken,'손상.librememo');await receiver.page.waitFor('!document.querySelector("#toast").hidden&&document.querySelector("#toast").classList.contains("error")');
  assert.deepEqual(chrome.errors,[]);assert.deepEqual(receiver.errors,[]);await writeFile(join(root,'test-results/pages-only-export-archive.json'),JSON.stringify({status:'pass',withSource:true,annotationsOnly:true,sourceOnly:true,notesImportExact:true,legacyArchiveImport:true,corruptionRejected:true,failedWriteSafe:true,cancelDuringWriteSafe:true,cancelSafe:true,mobile:fit,errors:[]},null,2));
 }catch(e){if(chrome)await writeFile(join(root,'test-results/pages-only-export-archive-failure.png'),await chrome.page.screenshot());throw e;}finally{await receiver?.close();await chrome?.close();await env.close();}
});

test('real Chrome: PDF exports support HTML and PDF for with-source & source-only, annotations-only HTML import, and offline file URLs',{timeout:180000},async()=>{
 const env=await environment();let chrome,receiver,standalone;
 try{
  const raw=await readFile(new URL('fixtures/unified-reader.pdf',import.meta.url)),original=new File([raw],'원본.pdf',{type:'application/pdf'}),m=metadata(true),initial=await createDocumentArchive({name:original.name,original,metadata:m});
  chrome=await launchChrome();const page=chrome.page;await page.navigate(env.url);await chooseFile(page,new Uint8Array(await initial.arrayBuffer()),'PDF 시작.librememo');await page.waitFor(ready+'&&'+doc+'.querySelector("[data-pdf-raster]")?.naturalWidth>0',30000);await saved(page);
  // Verify format switching rules: PDF enabled for 1 & 3, disabled + auto-HTML for 2.
  await page.click('#save-page');await page.waitFor('!!document.querySelector("[data-document-export]")');
  assert.equal(await page.evaluate('document.querySelector("input[name=export-format][value=pdf]").disabled'),false);
  await page.click('input[name=export-format][value=pdf]');
  await page.click('input[name=export-scope][value=annotations-only]');
  assert.equal(await page.evaluate('document.querySelector("input[name=export-format][value=pdf]").disabled'),true);
  assert.equal(await page.evaluate('document.querySelector("input[name=export-format]:checked").value'),'html');
  await page.click('input[name=export-scope][value=source-only]');
  assert.equal(await page.evaluate('document.querySelector("input[name=export-format][value=pdf]").disabled'),false);
  await page.click('[data-export-cancel]');
  const pdf=await exportFile(page,'with-source-pdf','주석.pdf'),parsed=await PDFDocument.load(pdf),outline=parsed.catalog.lookup(PDFName.of('Outlines'),PDFDict).lookup(PDFName.of('Last'),PDFDict).lookup(PDFName.of('First'),PDFDict);assert.equal(outline.lookup(PDFName.of('Title'),PDFHexString).decodeText(),'다시 읽을 곳');
  await writeFile(join(root,'test-results/pages-only-export-native.pdf'),pdf);await writeFile(join(root,'test-results/pages-only-export-pdf-source.png'),await page.screenshot());
  const sourcePdf=await exportFile(page,'source-only-pdf','원문.pdf');assert.deepEqual(sourcePdf,raw);
  const notesOnly=await exportFile(page,'annotations-only-html','PDF 주석북마크만.html');assert.ok(notesOnly.toString('utf8').startsWith('<!--LibreMemo-Annotations:1-->'));
  const sourceHtml=await exportFile(page,'source-only-html','PDF 원문.html');assert.ok(sourceHtml.subarray(0,100).toString().startsWith('<!--LibreMemo-PDF:1-->'));assert.ok(!sourceHtml.includes(Buffer.from('librememo-pdf-writer')));
  const html=await exportFile(page,'with-source-html','PDF 읽기.html');assert.ok(html.subarray(0,100).toString().startsWith('<!--LibreMemo-PDF:1-->'));assert.ok(html.includes(Buffer.from('librememo-pdf-writer')));const file=join(env.folder,'PDF 읽기.html');await writeFile(file,html);
  // Receiver imports source-only PDF HTML (0 marks), then applies annotations-only HTML -> exact match!
  receiver=await launchChrome();await receiver.page.navigate(env.url);await chooseFile(receiver.page,sourceHtml,'PDF 원문.html');await receiver.page.waitFor(ready,30000);await saved(receiver.page);assert.equal(await receiver.page.evaluate('window.__exportRows[0].metadata.annotations.length'),0);
  const pdfMatch=await importNotesOnOpenDoc(receiver.page,notesOnly,'PDF 주석북마크만.html','merge');assert.equal(pdfMatch,'exact');await saved(receiver.page);
  assert.equal(await receiver.page.evaluate('window.__exportRows[0].metadata.annotations.length'),m.annotations.length);assert.equal(await receiver.page.evaluate('window.__exportRows[0].metadata.bookmarks.length'),1);
  // File URL + offline: no installed app, service worker, CDN, login or HTTP server.
  standalone=await launchChrome();standalone.page.on('Runtime.consoleAPICalled',e=>console.error('Standalone console:',e.args.map(a=>a.value||a.description)));await standalone.page.send('Network.enable');await standalone.page.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});await standalone.page.navigate(pathToFileURL(file).href);await standalone.page.waitFor('document.querySelector("[data-pdf-link]")?.href.startsWith("blob:")',60000);const embedded=Buffer.from(await standalone.page.evaluate('(async()=>{const a=document.querySelector("[data-pdf-link]"),b=new Uint8Array(await(await fetch(a.href)).arrayBuffer());let s="";for(let n=0;n<b.length;n+=8192)s+=String.fromCharCode(...b.subarray(n,n+8192));return btoa(s);})()'),'base64');const embeddedDoc=await PDFDocument.load(embedded);assert.equal(embeddedDoc.getPageCount(),parsed.getPageCount());assert.equal(embeddedDoc.getPage(0).node.lookup(PDFName.of('Annots')).size(),parsed.getPage(0).node.lookup(PDFName.of('Annots')).size());await writeFile(join(root,'test-results/pages-only-export-pdf-offline.png'),await standalone.page.screenshot());
  // Convert through the real PDF.js viewport, including CropBox offsets + 90°.
  const rotated=await PDFDocument.load(raw);rotated.getPage(0).setRotation({type:'degrees',angle:90});rotated.getPage(0).setCropBox(12,20,400,500);const rotatedState=metadata(true);rotatedState.title='회전 PDF';rotatedState.annotations=rotatedState.annotations.filter(a=>a.type==='highlight');rotatedState.bookmarks=[];const rotatedArchive=await createDocumentArchive({original:new File([await rotated.save()],'회전.pdf',{type:'application/pdf'}),name:'회전.pdf',metadata:rotatedState});await chooseFile(page,new Uint8Array(await rotatedArchive.arrayBuffer()),'회전.librememo');await page.waitFor('(async()=>{const s=await import("./src/storage.js");return(await s.listDocuments()).some(r=>r.name==="회전.pdf");})()&&'+ready,30000);
  const rotatedExport=await PDFDocument.load(await exportFile(page,'with-source-pdf','회전 주석.pdf')),quad=rotatedExport.getPage(0).node.lookup(PDFName.of('Annots')).asArray().map(ref=>rotatedExport.context.lookup(ref,PDFDict)).find(a=>a.get(PDFName.of('Subtype')).decodeText()==='Highlight').lookup(PDFName.of('QuadPoints')).asArray().map(n=>n.asNumber());assert.deepEqual(quad,[60,70,60,220,76,70,76,220]);assert.deepEqual(rotatedExport.getPage(0).getCropBox(),{x:12,y:20,width:400,height:500});
  assert.deepEqual(chrome.errors,[]);assert.deepEqual(receiver.errors,[]);assert.deepEqual(standalone.errors,[]);await writeFile(join(root,'test-results/pages-only-export-pdf.json'),JSON.stringify({status:'pass',nativeBytes:pdf.length,sourcePdfExact:true,htmlBytes:html.length,notesOnlyImportExact:true,standardAnnotations:true,unicodeBookmarks:true,rotatedCropBoxQuad:quad,htmlEditableRoundtrip:true,offlineFileURL:true,errors:[]},null,2));
 }catch(e){if(chrome)await writeFile(join(root,'test-results/pages-only-export-pdf-failure.png'),await chrome.page.screenshot());if(standalone)console.error('Standalone PDF HTML:',await standalone.page.evaluate('document.body.innerText.slice(0,1000)'));throw e;}finally{await standalone?.close();await receiver?.close();await chrome?.close();await env.close();}
});

test('real Chrome: Office DOCX exports with-source HTML and annotations-only HTML cleanly onto the same DOCX original',{timeout:150000},async()=>{
 const env=await environment();let chrome,receiver;
 try{
  const fixture=(await officeFixtures()).docx;chrome=await launchChrome();const page=chrome.page;await page.navigate(env.url);await chooseFile(page,fixture,'편집 원본.docx');await page.waitFor(ready,30000);await saved(page);
  await page.evaluate(`(()=>{const d=${doc},node=d.querySelector('.office-word p span'),range=d.createRange();range.selectNodeContents(node);d.getSelection().removeAllRanges();d.getSelection().addRange(range);d.dispatchEvent(new Event('selectionchange'));})()`);await page.click('#toolbar [data-action=highlight]');await page.waitFor('(async()=>{const s=await import("./src/storage.js");return(await s.listDocuments())[0]?.metadata.annotations.length===1;})()');await saved(page);
  const withSource=await exportFile(page,'with-source-html','원고-주석.html');
  const notesOnly=await exportFile(page,'annotations-only-html','원고-주석북마크.html');
  receiver=await launchChrome();await receiver.page.navigate(env.url);
  await chooseFile(receiver.page,withSource,'원고-주석.html');await receiver.page.waitFor(ready,30000);await saved(receiver.page);assert.equal(await receiver.page.evaluate(doc+'.querySelectorAll("[data-librememo-mark]").length>0'),true);
  await chooseFile(receiver.page,fixture,'편집 원본.docx');await receiver.page.waitFor(ready,30000);await saved(receiver.page);
  const docxMatch=await importNotesOnOpenDoc(receiver.page,notesOnly,'원고-주석북마크.html','merge');
  assert.equal(docxMatch,'exact');await saved(receiver.page);
  assert.equal(await receiver.page.evaluate(doc+'.querySelectorAll("[data-librememo-mark]").length>0'),true);
  assert.deepEqual(chrome.errors,[]);assert.deepEqual(receiver.errors,[]);await writeFile(join(root,'test-results/pages-only-export-office.json'),JSON.stringify({status:'pass',format:'docx',withSourceHtml:true,notesOnlyImportExact:true,editableAnnotations:true,errors:[]},null,2));
 }finally{await receiver?.close();await chrome?.close();await env.close();}
});
