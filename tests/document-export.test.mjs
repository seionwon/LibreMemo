import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {documentFor,installDOM} from './dom.mjs';
import {parseHTML,serializeHTML,serializeBookSource} from '../public/src/document.js';
import {createDocumentArchive} from '../public/src/document-archive.js';
import {readLocalHTML,localFileIdentity,ANNOTATIONS_ONLY_MARKER} from '../public/src/local-files.js';
import {
  ANNOTATIONS_ONLY_DATA_ID,
  exportFileName,
  exportModeKey,
  exportTypes,
  documentExportBlob,
  annotationsOnlyHTML,
  readAnnotationsFile,
  mergeImportedAnnotations,
  matchAnnotationsSource,
  openAnnotationsImport,
} from '../public/src/document-export.js';
import {download} from '../public/src/utils.js';
installDOM();

function htmlReader(sourceHTML,{annotations=[],bookmarks=[],outlineEdits=[],youtube}={}){
  const parsed=parseHTML(sourceHTML);
  parsed.metadata.annotations=structuredClone(annotations);
  parsed.metadata.bookmarks=structuredClone(bookmarks);
  if(outlineEdits.length)parsed.metadata.outlineEdits=structuredClone(outlineEdits);
  if(youtube)parsed.metadata.youtube=structuredClone(youtube);
  const doc=documentFor(parsed.html);
  // Add a fake mark & annotation layer to confirm source-only strips them cleanly.
  const p=doc.querySelector('p');
  if(p&&annotations.length){
    const mark=doc.createElement('span');
    mark.setAttribute('data-librememo-mark','');
    mark.setAttribute('data-librememo-id',annotations[0].id);
    mark.textContent=p.textContent;
    p.textContent='';p.append(mark);
    const layer=doc.createElement('svg');layer.id='librememo-annotation-layer';doc.body.append(layer);
  }
  return {
    doc,
    metadata:parsed.metadata,
    ready:Promise.resolve(),
    html(){return serializeHTML(doc,parsed.metadata);},
    commit(next){this.metadata.annotations=structuredClone(next);this.committed=structuredClone(next);},
    applyOutlineEdits(){this.outlineApplied=true;},
  };
}

const sampleAnnotations=[
  {id:'hl-1',type:'highlight',color:'#fde047',width:3,opacity:.35,textAnchor:{quote:'첫 문장',start:0,end:4,prefix:'',suffix:' 입니다.'}},
  {id:'note-1',type:'note',color:'#c55b23',width:3,opacity:1,anchor:'n0',points:[{x:.2,y:.3}],text:'<script>alert(1)</script> 중요한 메모'},
];
const sampleBookmarks=[
  {id:'bm-1',title:'다시 읽을 부분',top:120,left:0},
];
const sampleOutline=[
  {id:'ol-1',title:'수정한 1장',originalTitle:'1장',anchor:'n0'},
];

test('exportModeKey, exportFileName and exportTypes map all three modes and HTML/PDF formats cleanly',()=>{
  assert.equal(exportModeKey('with-source','html'),'with-source-html');
  assert.equal(exportModeKey('with-source','pdf'),'with-source-pdf');
  assert.equal(exportModeKey('annotations-only','pdf'),'annotations-only-html');
  assert.equal(exportModeKey('source-only','html'),'source-only-html');
  assert.equal(exportModeKey('source-only','pdf'),'source-only-pdf');

  assert.equal(exportFileName('보고서.pdf','with-source','html'),'보고서-주석.html');
  assert.equal(exportFileName('보고서.pdf','with-source','pdf'),'보고서-주석.pdf');
  assert.equal(exportFileName('보고서.pdf','annotations-only','html'),'보고서-주석북마크.html');
  assert.equal(exportFileName('보고서.pdf','source-only','html'),'보고서-원문.html');
  assert.equal(exportFileName('보고서.pdf','source-only','pdf'),'보고서-원문.pdf');

  assert.deepEqual(exportTypes('annotations-only-html')[0].accept,{'text/html':['.html']});
  assert.deepEqual(exportTypes('source-only-pdf')[0].accept,{'application/pdf':['.pdf']});
});

test('HTML three-mode export: with-source keeps marks, annotations-only is readable & round-trips safely, source-only strips all marks',async()=>{
  const rawHTML='<!doctype html><html><head><title>테스트 문서</title></head><body><p>첫 문장 입니다.</p></body></html>';
  const originalFile=new File([rawHTML],'테스트.html',{type:'text/html'});
  const sourceIdentity=await localFileIdentity(originalFile);
  const reader=htmlReader(rawHTML,{annotations:sampleAnnotations,bookmarks:sampleBookmarks,outlineEdits:sampleOutline});
  const stored={name:'테스트.html',title:'테스트 문서',originalFile,sourceIdentity,html:rawHTML};

  const withSource=await documentExportBlob('with-source-html',reader,stored);
  const withSourceText=await withSource.text();
  assert.match(withSourceText,/id="librememo-data"/);
  assert.match(withSourceText,/중요한 메모/);

  const notesBlob=await documentExportBlob('annotations-only-html',reader,stored);
  const notesText=await notesBlob.text();
  assert.ok(notesText.startsWith(ANNOTATIONS_ONLY_MARKER));
  assert.match(notesText,/Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'"/);
  assert.ok(!notesText.includes('<script>alert(1)</script>'),'XSS payload must be escaped in HTML body and JSON');
  assert.ok(notesText.includes(ANNOTATIONS_ONLY_DATA_ID));

  // Normal library import rejects annotations-only files with clear guidance.
  const notesFile=new File([notesBlob],'테스트-주석북마크.html',{type:'text/html'});
  await assert.rejects(readLocalHTML(notesFile),/주석\/북마크 파일 불러오기/);

  // readAnnotationsFile round-trips annotations, bookmarks, outlineEdits and sourceIdentity.
  const parsed=await readAnnotationsFile(notesFile);
  assert.equal(parsed.annotationsOnly,true);
  assert.equal(parsed.sourceKind,'html');
  assert.deepEqual(parsed.annotations,sampleAnnotations);
  assert.deepEqual(parsed.bookmarks,sampleBookmarks);
  assert.deepEqual(parsed.outlineEdits,sampleOutline);
  assert.deepEqual(parsed.sourceIdentity,sourceIdentity);

  // Source-only HTML preserves clean original bytes with zero annotations/bookmarks.
  const sourceOnly=await documentExportBlob('source-only-html',reader,stored);
  const sourceOnlyText=await sourceOnly.text();
  assert.equal(sourceOnlyText,rawHTML);
  assert.doesNotMatch(sourceOnlyText,/librememo-data|librememo-annotation-layer|중요한 메모|다시 읽을 부분/);

  // Source-only on an already-annotated HTML strips all marks & metadata.
  const annotatedOriginal=new File([withSourceText],'이미주석.html',{type:'text/html'});
  const cleanedBlob=await documentExportBlob('source-only-html',reader,{name:'이미주석.html',originalFile:annotatedOriginal,html:withSourceText});
  const cleanedText=await cleanedBlob.text();
  assert.doesNotMatch(cleanedText,/id="librememo-data"|data-librememo-mark|librememo-annotation-layer|data-librememo-anchor|중요한 메모/);
  assert.match(cleanedText,/첫 문장 입니다\./);
});

test('packed book source-only export strips #librememo-data while preserving all book bytes',async()=>{
  const bookHTML='<!doctype html><html><head><title>책</title><script type="application/json" id="book-manifest">{"format":"book-html-v1","volumes":[{"sections":["s1"]}]}</script><script type="application/json" id="librememo-data">{"version":1,"annotations":[]}</script></head><body><script id="book-volume-0" type="application/octet-stream">PAYLOAD</script></body></html>';
  const clean=await serializeBookSource(new Blob([bookHTML],{type:'text/html'}),null);
  const text=await clean.text();
  assert.doesNotMatch(text,/librememo-data/);
  assert.match(text,/book-manifest/);
  assert.match(text,/PAYLOAD/);
});

test('PDF source-only exports exact original PDF bytes and clean re-importable HTML; annotations-only excludes PDF bytes',async()=>{
  const raw=await readFile(new URL('fixtures/unified-reader.pdf',import.meta.url));
  const pdfBlob=new Blob([raw],{type:'application/pdf'});
  const pdfIdentity=await localFileIdentity(pdfBlob);
  const pdfMetadata={
    version:1,title:'테스트 PDF',format:'pdf',
    annotations:[{id:'pdf-note',type:'note',color:'#c55b23',width:3,opacity:1,anchor:'n1',points:[{x:.2,y:.3}],text:'PDF 메모',pdfPage:1}],
    bookmarks:[{id:'pdf-bm',title:'2쪽 북마크',top:0,left:0,pdfPosition:{page:2,y:.3}}],
    view:{scrollTop:0,scrollLeft:0,autoFit:true},warnings:[],
  };
  const pdfReader={pdf:{source:pdfBlob,count:2},metadata:pdfMetadata};
  const stored={name:'테스트.pdf',title:'테스트 PDF',originalFile:pdfBlob,sourceIdentity:pdfIdentity};

  // Source-only PDF returns byte-identical original PDF.
  const rawOut=await documentExportBlob('source-only-pdf',pdfReader,stored);
  assert.deepEqual(Buffer.from(await rawOut.arrayBuffer()),raw);

  // Source-only HTML has PDF archive marker, zero annotations/bookmarks, no writer bundle, and restores identical PDF bytes.
  const htmlOut=await documentExportBlob('source-only-html',pdfReader,stored);
  const htmlOutText=await htmlOut.text();
  assert.ok(htmlOutText.startsWith('<!--LibreMemo-PDF:1-->'));
  assert.ok(!htmlOutText.includes('librememo-pdf-writer'));
  const restored=await readLocalHTML(new File([htmlOut],'원문.html',{type:'text/html'}));
  assert.deepEqual(Buffer.from(await restored.snapshot.pdf.arrayBuffer()),raw);
  assert.deepEqual(restored.snapshot.metadata.annotations,[]);
  assert.deepEqual(restored.snapshot.metadata.bookmarks,[]);

  // Annotations-only HTML for PDF is tiny (does not embed PDF bytes) and matches the original PDF identity.
  const notesOut=await documentExportBlob('annotations-only-html',pdfReader,stored);
  assert.ok(notesOut.size<raw.length,'annotations-only export must not embed the PDF source');
  const parsed=await readAnnotationsFile(new File([notesOut],'PDF-주석북마크.html',{type:'text/html'}));
  assert.equal(parsed.sourceKind,'pdf');
  assert.deepEqual(parsed.sourceIdentity,pdfIdentity);
  assert.equal(await matchAnnotationsSource(parsed,pdfReader,stored),'exact');
  assert.equal(await matchAnnotationsSource(parsed,htmlReader('<html><body><p>HTML</p></body></html>'),{}),'format-mismatch');
});

test('readAnnotationsFile also imports from full exported HTML and legacy .librememo archives, rejecting plain HTML',async()=>{
  const rawHTML='<html><head><title>공유</title></head><body><p>첫 문장 입니다.</p></body></html>';
  const reader=htmlReader(rawHTML,{annotations:sampleAnnotations,bookmarks:sampleBookmarks});
  const fullHTML=new File([reader.html()],'공유-주석.html',{type:'text/html'});
  const fromFull=await readAnnotationsFile(fullHTML);
  assert.equal(fromFull.annotationsOnly,false);
  assert.equal(fromFull.annotations.length,2);
  assert.equal(fromFull.bookmarks.length,1);

  const archiveBlob=await createDocumentArchive({name:'원본.html',original:new File([rawHTML],'원본.html',{type:'text/html'}),metadata:reader.metadata});
  const fromArchive=await readAnnotationsFile(new File([archiveBlob],'원본.librememo'));
  assert.equal(fromArchive.annotations.length,2);
  assert.equal(fromArchive.bookmarks.length,1);

  await assert.rejects(readAnnotationsFile(new File(['<html><body><p>그냥 문서</p></body></html>'],'plain.html',{type:'text/html'})),/주석\/북마크 정보가 들어 있는 파일이 아닙니다/);
});

test('mergeImportedAnnotations deduplicates identical content, resolves ID collisions and supports replace mode',()=>{
  const existing={
    annotations:[
      {id:'a1',type:'note',color:'#c55b23',width:3,opacity:1,anchor:'n0',points:[{x:.2,y:.3}],text:'기존 메모'},
      {id:'shared-id',type:'note',color:'#334155',width:3,opacity:1,anchor:'n0',points:[{x:.4,y:.5}],text:'같은 ID 다른 내용'},
    ],
    bookmarks:[{id:'b1',title:'기존 북마크',top:10,left:0}],
    outlineEdits:[{id:'o1',title:'수정 제목',anchor:'n0'}],
  };
  const incoming={
    annotations:[
      {id:'other-id',type:'note',color:'#c55b23',width:3,opacity:1,anchor:'n0',points:[{x:.2,y:.3}],text:'기존 메모'},
      {id:'shared-id',type:'note',color:'#ef4444',width:3,opacity:1,anchor:'n0',points:[{x:.7,y:.8}],text:'새 메모'},
    ],
    bookmarks:[
      {id:'b-dup',title:'기존 북마크',top:10,left:0},
      {id:'b2',title:'새 북마크',top:300,left:0},
    ],
    outlineEdits:[{id:'o2',title:'새 목차 이름',anchor:'n1'}],
  };
  const merged=mergeImportedAnnotations(existing,incoming,'merge');
  assert.equal(merged.annotations.length,3);
  assert.equal(new Set(merged.annotations.map(a=>a.id)).size,3,'colliding ID must be regenerated');
  assert.equal(merged.bookmarks.length,2);
  assert.equal(merged.outlineEdits.length,2);
  assert.equal(merged.stats.addedAnnotations,1);
  assert.equal(merged.stats.addedBookmarks,1);
  assert.equal(merged.stats.skippedDuplicates,2);

  const replaced=mergeImportedAnnotations(existing,incoming,'replace');
  assert.equal(replaced.annotations.length,2);
  assert.equal(replaced.bookmarks.length,2);
  assert.equal(replaced.outlineEdits.length,1);
});

test('openAnnotationsImport shows source match status, checkpoints before & after, and applies merge or replace',async()=>{
  const rawHTML='<!doctype html><html><head><title>원문</title></head><body><p>첫 문장 입니다.</p></body></html>';
  const originalFile=new File([rawHTML],'원문.html',{type:'text/html'});
  const sourceIdentity=await localFileIdentity(originalFile);
  const sourceReader=htmlReader(rawHTML,{annotations:sampleAnnotations,bookmarks:sampleBookmarks,outlineEdits:sampleOutline});
  const exported=await annotationsOnlyHTML(sourceReader,{name:'원문.html',title:'원문',originalFile,sourceIdentity});
  const exportedFile=new File([exported],'원문-주석북마크.html',{type:'text/html'});

  const targetReader=htmlReader(rawHTML,{
    annotations:[{id:'keep',type:'note',color:'#112233',width:3,opacity:1,anchor:'n0',points:[{x:.1,y:.1}],text:'원래 있던 메모'}],
    bookmarks:[{id:'keep-bm',title:'원래 북마크',top:10,left:0}],
  });
  const doc=documentFor('<html><body><dialog></dialog></body></html>');
  const dialog=doc.querySelector('dialog');
  dialog.close=()=>{dialog.open=false;};
  let onModal;
  const nextModal=()=>new Promise(resolve=>{onModal=resolve;});
  const modal=(html,ready)=>{dialog.innerHTML=html;dialog.open=true;ready(dialog);onModal?.();onModal=null;};
  const checkpoints=[],toasts=[];
  const tab={reader:targetReader,record:{id:'doc-1',name:'원문.html',title:'원문'},queue:{async flush(){}}};
  const firstShown=nextModal();
  const pending=openAnnotationsImport(tab,exportedFile,{
    modal,
    getDocument:async()=>({id:'doc-1',name:'원문.html',originalFile,sourceIdentity}),
    checkpointAnnotations:async id=>{checkpoints.push(id);},
    toast:msg=>toasts.push(msg),
  });
  await firstShown;
  assert.equal(dialog.querySelector('[data-import-match]').dataset.importMatch,'exact');
  await dialog.querySelector('form').onsubmit({preventDefault(){}});
  assert.equal(await pending,true);
  assert.deepEqual(checkpoints,['doc-1','doc-1']);
  assert.equal(targetReader.metadata.annotations.length,3);
  assert.equal(targetReader.metadata.bookmarks.length,2);
  assert.equal(targetReader.metadata.outlineEdits.length,1);
  assert.equal(targetReader.outlineApplied,true);
  assert.match(toasts[0],/주석 2개 · 북마크 1개를 불러왔습니다/);

  // Different document triggers mismatch warning, and replace replaces cleanly.
  const otherHTML='<html><body><p>다른 내용</p></body></html>';
  const otherFile=new File([otherHTML],'다른.html',{type:'text/html'});
  const otherIdentity=await localFileIdentity(otherFile);
  const otherReader=htmlReader(otherHTML,{
    annotations:[{id:'old-other',type:'note',color:'#112233',width:3,opacity:1,anchor:'n0',points:[{x:.1,y:.1}],text:'지워질 메모'}],
    bookmarks:[{id:'old-bm',title:'지워질 북마크',top:5,left:0}],
  });
  const otherTab={reader:otherReader,record:{id:'doc-2',name:'다른.html',title:'다른'},queue:{async flush(){}}};
  const secondShown=nextModal();
  const replacePending=openAnnotationsImport(otherTab,exportedFile,{
    modal,
    getDocument:async()=>({id:'doc-2',name:'다른.html',originalFile:otherFile,sourceIdentity:otherIdentity}),
    checkpointAnnotations:async id=>{checkpoints.push(id);},
    toast:msg=>toasts.push(msg),
  });
  await secondShown;
  assert.equal(dialog.querySelector('[data-import-match]').dataset.importMatch,'mismatch');
  dialog.querySelector('input[name="import-mode"][value="merge"]').checked=false;
  dialog.querySelector('input[name="import-mode"][value="replace"]').checked=true;
  await dialog.querySelector('form').onsubmit({preventDefault(){}});
  assert.equal(await replacePending,true);
  assert.equal(otherReader.metadata.annotations.length,2);
  assert.equal(otherReader.metadata.bookmarks.length,1);
  assert.match(toasts[1],/주석 2개 · 북마크 1개로 교체했습니다/);
});

test('a file that is kept goes out under its own name: only a page is said to be one',async()=>{
  const given=[],original={create:URL.createObjectURL,revoke:URL.revokeObjectURL,page:globalThis.document,later:globalThis.setTimeout};
  URL.createObjectURL=blob=>{given.push({blob});return 'blob:test';};URL.revokeObjectURL=()=>{};globalThis.setTimeout=()=>0;
  globalThis.document={createElement:()=>({click(){Object.assign(given.at(-1),{name:this.download,href:this.href});}})};
  try{
    download(new Blob(['%PDF-1.7'],{type:'application/pdf'}),'책-주석.pdf');download('{}','LibreMemo-settings.json');download(new Blob(['<p>1</p>'],{type:'text/html'}),'책-주석.html');
  }finally{Object.assign(URL,{createObjectURL:original.create,revokeObjectURL:original.revoke});if(original.page)globalThis.document=original.page;else delete globalThis.document;globalThis.setTimeout=original.later;}
  // Safari on an iPhone opens an application/pdf in place of the app, and keeps a PDF said to be text/html as 책-주석.pdf.html.
  assert.deepEqual(given.map(file=>[file.name,file.blob.type,file.href]),[['책-주석.pdf','application/octet-stream','blob:test'],['LibreMemo-settings.json','application/octet-stream','blob:test'],['책-주석.html','text/html;charset=utf-8','blob:test']]);
  assert.equal(await given[0].blob.text(),'%PDF-1.7');
});
