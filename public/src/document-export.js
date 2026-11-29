import {t} from './i18n.js';
import {archiveName,createDocumentArchive,readDocumentArchive} from './document-archive.js';
import {ANNOTATIONS_ONLY_MARKER,htmlExportName,localFileIdentity,sameLocalFile} from './local-files.js';
import {DATA_ID,serializeBookSource,serializeCleanHTML} from './document.js';
import {PDF_ARCHIVE_MARKER,readPDFArchive} from './pdf-document.js';
import {ANNOTATION_LABELS,FORMAT_VERSION,validateAnnotations,validateOutlineEdits,validPDFPosition} from './model.js';
import {download,escapeHTML as esc,icon,uid} from './utils.js';
import {annotationOverview} from './annotation-review.js';
import {isVideoNote, videoNoteURL, validVideoAnchor} from './youtube-notes.js';
import {clock,validateYouTube} from './youtube.js';

export const ANNOTATIONS_ONLY_FORMAT='librememo-annotations';
export const ANNOTATIONS_ONLY_DATA_ID='librememo-annotations-data';
const MAX_ANNOTATIONS_HTML=64*1024*1024;
const MAX_GENERIC_HTML=128*1024*1024;

export function exportModeKey(scope,format='html'){
  if(scope==='annotations-only')return 'annotations-only-html';
  return `${scope}-${format==='pdf'?'pdf':'html'}`;
}
export function exportFileName(name,scope='with-source',format='html'){
  if(scope==='annotations-only')return htmlExportName(name,false).replace(/\.html$/,t('-주석북마크')+'.html');
  if(scope==='source-only'){
    if(format==='pdf')return archiveName(name,'pdf').replace(/\.pdf$/,t('-원문')+'.pdf');
    return htmlExportName(name,false).replace(/\.html$/,t('-원문')+'.html');
  }
  if(format==='pdf')return archiveName(name,'pdf').replace(/\.pdf$/,t('-주석')+'.pdf');
  return htmlExportName(name,true);
}
export function exportTypes(mode){
  if(mode==='archive')return [{description:t('LibreMemo 원본 포함 보관 파일'),accept:{'application/zip':['.librememo']}}];
  if(mode==='pdf'||mode==='with-source-pdf')return [{description:t('주석/북마크 포함 PDF'),accept:{'application/pdf':['.pdf']}}];
  if(mode==='source-only-pdf')return [{description:t('원본 PDF'),accept:{'application/pdf':['.pdf']}}];
  if(mode==='annotations-only-html')return [{description:t('주석/북마크 HTML'),accept:{'text/html':['.html']}}];
  if(mode==='source-only-html')return [{description:t('원문 HTML'),accept:{'text/html':['.html']}}];
  return [{description:t('주석/북마크 포함 HTML'),accept:{'text/html':['.html']}}];
}
export async function annotatedPDF(reader,{signal,onProgress=()=>{}}={}){
  if(!reader.pdf)throw Error(t('PDF 형식은 PDF 원본 문서에서 선택할 수 있습니다.'));
  const {pdfExportPlan}=await import('./pdf-export-plan.js');
  const plan=await pdfExportPlan(reader,{signal,onProgress});
  if(signal?.aborted)throw new DOMException(t('내보내기를 취소했습니다.'),'AbortError');
  const bytes=await reader.pdf.source.arrayBuffer();
  return new Promise((resolve,reject)=>{
    let worker,timer;const cancelled=()=>finish(new DOMException(t('내보내기를 취소했습니다.'),'AbortError'));
    const finish=(error,value)=>{clearTimeout(timer);signal?.removeEventListener('abort',cancelled);worker?.terminate();error?reject(error):resolve(new Blob([value],{type:'application/pdf'}));};
    try{
      worker=new Worker(new URL('src/pdf-export-worker.js',document.baseURI),{type:'module'});
      signal?.addEventListener('abort',cancelled,{once:true});
      timer=setTimeout(()=>finish(Error(t('PDF를 만드는 시간이 너무 오래 걸립니다. HTML 형식으로 내보내주세요.'))),180000);
      worker.onmessage=({data})=>data.progress?onProgress(data.progress):finish(data.error?Error(t(data.error)):null,data.bytes);
      worker.onerror=()=>finish(Error(t('PDF 내보내기 도구를 불러오지 못했습니다. 앱을 업데이트한 뒤 다시 시도해주세요.')));
      worker.postMessage({bytes,plan},[bytes]);if(signal?.aborted)cancelled();
    }catch(error){finish(error);}
  });
}
function readingPDFScript(){
  const decode=s=>{const text=atob(s),bytes=new Uint8Array(text.length);for(let n=0;n<text.length;n++)bytes[n]=text.charCodeAt(n);return bytes;};
  const engine=decode(document.getElementById('librememo-pdf-writer').textContent);
  // Messages chosen in the interface language at export time; older copies have none.
  let text={};try{text=JSON.parse(document.getElementById('librememo-pdf-text')?.textContent||'{}');}catch{}
  const failed=text.failed||'PDF를 표시하지 못했습니다. 이 HTML을 LibreMemo에서 가져오면 원본과 주석/북마크를 복원할 수 있습니다.';
  const script=`\nself.onmessage=async({data})=>{try{const s=data.encoded,parts=[];for(let at=0;at<s.length;at+=262144){const raw=atob(s.slice(at,at+262144)),bytes=new Uint8Array(raw.length);for(let n=0;n<raw.length;n++)bytes[n]=raw.charCodeAt(n);parts.push(new Blob([bytes]));}for(const a of data.plan.annotations)if(a.png){const s=atob(a.png);a.png=Uint8Array.from(s,c=>c.charCodeAt(0));}const bytes=await __librememoWritePDF(await new Blob(parts).arrayBuffer(),data.plan);self.postMessage({bytes},[bytes.buffer]);}catch(e){self.postMessage({error:'PDF를 표시하지 못했습니다. 이 HTML을 LibreMemo에서 가져오면 원본과 주석/북마크를 복원할 수 있습니다.',detail:String(e?.message||e)});}}`;
  // A file:// page has an opaque origin: a second blob module import fails CORS.
  // Put the writer and handler in one classic worker, with no subresource fetches.
  const workerURL=URL.createObjectURL(new Blob([engine,script],{type:'text/javascript'})),worker=new Worker(workerURL),hint=document.getElementById('pdf-hint');let pdfURL;
  worker.onmessage=({data})=>{if(data.error){hint.textContent=failed;console.error('PDF reading copy:',data.detail);worker.terminate();return;}pdfURL=URL.createObjectURL(new Blob([data.bytes],{type:'application/pdf'}));document.getElementById('pdf-viewer').src=pdfURL;for(const link of document.querySelectorAll('[data-pdf-link]')){link.href=pdfURL;link.removeAttribute('aria-disabled');}hint.textContent=navigator.pdfViewerEnabled?text.ready||'PDF 안에 주석과 북마크가 함께 들어 있습니다.':text.noViewer||'PDF가 표시되지 않으면 PDF 열기 또는 저장을 눌러 기기의 PDF 뷰어에서 보세요.';worker.terminate();};
  worker.onerror=()=>{hint.textContent=failed;worker.terminate();};
  worker.postMessage({encoded:document.getElementById('librememo-pdf-source').content.textContent.trim(),plan:JSON.parse(document.getElementById('librememo-pdf-plan').textContent)});
  window.addEventListener('pagehide',()=>{worker.terminate();for(const url of [workerURL,pdfURL])if(url)URL.revokeObjectURL(url);},{once:true});
}
function sourceOnlyPDFScript(){
  let text={};try{text=JSON.parse(document.getElementById('librememo-pdf-text')?.textContent||'{}');}catch{}
  const hint=document.getElementById('pdf-hint');let pdfURL;
  try{
    const s=document.getElementById('librememo-pdf-source').content.textContent.trim(),parts=[];
    for(let at=0;at<s.length;at+=262144){const raw=atob(s.slice(at,at+262144)),bytes=new Uint8Array(raw.length);for(let n=0;n<raw.length;n++)bytes[n]=raw.charCodeAt(n);parts.push(new Blob([bytes]));}
    pdfURL=URL.createObjectURL(new Blob(parts,{type:'application/pdf'}));
    document.getElementById('pdf-viewer').src=pdfURL;
    for(const link of document.querySelectorAll('[data-pdf-link]')){link.href=pdfURL;link.removeAttribute('aria-disabled');}
    hint.textContent=navigator.pdfViewerEnabled?text.ready||'주석과 북마크 없이 원본 PDF만 들어 있습니다.':text.noViewer||'PDF가 표시되지 않으면 PDF 열기 또는 저장을 눌러 기기의 PDF 뷰어에서 보세요.';
  }catch{hint.textContent=text.failed||'PDF를 표시하지 못했습니다. 이 HTML을 LibreMemo에서 가져오면 원본 PDF를 열 수 있습니다.';}
  window.addEventListener('pagehide',()=>{if(pdfURL)URL.revokeObjectURL(pdfURL);},{once:true});
}
const encodedJSON=value=>JSON.stringify(value).replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
async function appendBase64(parts,blob,{signal,onProgress=()=>{}}={}){
  for(let at=0;at<blob.size;at+=196608){if(signal?.aborted)throw new DOMException(t('내보내기를 취소했습니다.'),'AbortError');const bytes=new Uint8Array(await blob.slice(at,at+196608).arrayBuffer());let s='';for(let n=0;n<bytes.length;n+=8192)s+=String.fromCharCode(...bytes.subarray(n,n+8192));parts.push(new Blob([btoa(s)]));onProgress({done:Math.min(at+196608,blob.size),total:blob.size});}
}
export async function pdfReadingHTML(pdf,metadata,plan,options={}){
  // Keep the legacy PDF archive marker, original bytes and metadata. Old receivers can
  // still restore editable notes; direct browsers generate a standard PDF locally.
  const [engineResponse,licenseResponse]=await Promise.all(['pdf-export.js','THIRD-PARTY-NOTICES.txt'].map(name=>fetch(new URL('vendor/pdf-export/'+name,document.baseURI),{signal:options.signal})));
  if(!engineResponse.ok||!licenseResponse.ok)throw Error(t('오프라인 PDF 내보내기 도구를 찾지 못했습니다. 앱을 업데이트한 뒤 다시 시도해주세요.'));
  const engine=await engineResponse.blob(),license=await licenseResponse.text(),portablePlan={...plan,annotations:plan.annotations.map(a=>({...a,...(a.png?{png:btoa(Array.from(a.png,c=>String.fromCharCode(c)).join(''))}:{})}))};
  const parts=[`<!--LibreMemo-PDF:1--><!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'; frame-src blob:; object-src blob:; base-uri 'none'; connect-src blob:"><title>${esc(metadata.title)}</title><script type="application/json" id="librememo-data">${encodedJSON(metadata)}</script><script type="application/json" id="librememo-pdf-plan">${encodedJSON(portablePlan)}</script><script type="application/json" id="librememo-pdf-text">${encodedJSON({failed:t('PDF를 표시하지 못했습니다. 이 HTML을 LibreMemo에서 가져오면 원본과 주석/북마크를 복원할 수 있습니다.'),ready:t('PDF 안에 주석과 북마크가 함께 들어 있습니다.'),noViewer:t('PDF가 표시되지 않으면 PDF 열기 또는 저장을 눌러 기기의 PDF 뷰어에서 보세요.')})}</script><script type="application/octet-stream" id="librememo-pdf-writer">`];
  await appendBase64(parts,engine,options);
  parts.push(`</script><style>html,body{margin:0;height:100%;font:14px system-ui;color:#202633;background:#f5f6f8}body{display:flex;flex-direction:column}header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 14px;background:#fff;border-bottom:1px solid #ddd}h1{font-size:1rem;margin:0;flex:1;min-width:0;overflow-wrap:anywhere}a{color:#245eb7}a[aria-disabled]{pointer-events:none;opacity:.5}p,details{margin:0;padding:6px 14px;font-size:.8rem}pre{white-space:pre-wrap;max-height:10rem;overflow:auto}iframe{width:100%;flex:1;border:0;min-height:0}@media(prefers-color-scheme:dark){body{background:#15171c;color:#e5e7eb}header{background:#20232b;border-color:#444}a{color:#9dc2ff}}</style></head><body><header><h1>${esc(metadata.title)}</h1><a data-pdf-link aria-disabled="true" target="_blank" rel="noopener">${t('PDF 열기')}</a><a data-pdf-link aria-disabled="true" download="${esc(archiveName(metadata.title,'pdf'))}">${t('PDF 저장')}</a></header><p id="pdf-hint">${t('이 기기에서 주석과 북마크가 포함된 PDF를 준비하는 중…')}</p><iframe id="pdf-viewer" title="${t('주석과 북마크가 포함된 PDF')}"></iframe><details><summary>${t('오픈소스 고지')}</summary><pre>${esc(license)}</pre></details><template id="librememo-pdf-source">`);
  await appendBase64(parts,pdf,options);parts.push('</template><script>('+readingPDFScript.toString()+')();</script></body></html>');return new Blob(parts,{type:'text/html;charset=utf-8'});
}
export async function pdfSourceOnlyHTML(pdf,title,options={}){
  const cleanTitle=String(title||t('PDF 문서')).slice(0,1000);
  const cleanMeta={version:FORMAT_VERSION,title:cleanTitle,source:'',capturedAt:Date.now(),viewport:{width:1100,height:800},execution:{allowScripts:false},format:'pdf',annotations:[],bookmarks:[],view:{scrollTop:0,scrollLeft:0,autoFit:true},warnings:[]};
  const parts=[`${PDF_ARCHIVE_MARKER}<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src blob:; object-src blob:; base-uri 'none'; connect-src blob:"><title>${esc(cleanTitle)}</title><script type="application/json" id="${DATA_ID}">${encodedJSON(cleanMeta)}</script><script type="application/json" id="librememo-pdf-text">${encodedJSON({failed:t('PDF를 표시하지 못했습니다. 이 HTML을 LibreMemo에서 가져오면 원본 PDF를 열 수 있습니다.'),ready:t('주석과 북마크 없이 원본 PDF만 들어 있습니다.'),noViewer:t('PDF가 표시되지 않으면 PDF 열기 또는 저장을 눌러 기기의 PDF 뷰어에서 보세요.')})}</script><style>html,body{margin:0;height:100%;font:14px system-ui;color:#202633;background:#f5f6f8}body{display:flex;flex-direction:column}header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 14px;background:#fff;border-bottom:1px solid #ddd}h1{font-size:1rem;margin:0;flex:1;min-width:0;overflow-wrap:anywhere}a{color:#245eb7}a[aria-disabled]{pointer-events:none;opacity:.5}p{margin:0;padding:6px 14px;font-size:.8rem}iframe{width:100%;flex:1;border:0;min-height:0}@media(prefers-color-scheme:dark){body{background:#15171c;color:#e5e7eb}header{background:#20232b;border-color:#444}a{color:#9dc2ff}}</style></head><body><header><h1>${esc(cleanTitle)}</h1><a data-pdf-link aria-disabled="true" target="_blank" rel="noopener">${t('PDF 열기')}</a><a data-pdf-link aria-disabled="true" download="${esc(archiveName(cleanTitle,'pdf'))}">${t('PDF 저장')}</a></header><p id="pdf-hint">${t('이 기기에서 원본 PDF를 준비하는 중…')}</p><iframe id="pdf-viewer" title="${t('원본 PDF')}"></iframe><template id="librememo-pdf-source">`];
  await appendBase64(parts,pdf,options);
  parts.push('</template><script>('+sourceOnlyPDFScript.toString()+')();</script></body></html>');
  return new Blob(parts,{type:'text/html;charset=utf-8'});
}

function validSourceIdentity(value){
  return value&&typeof value==='object'&&!Array.isArray(value)&&sameLocalFile(value,value)?{version:1,size:value.size,digest:value.digest}:null;
}
function validateBookmarks(value){
  if(!Array.isArray(value)||value.length>10000)throw Error(t('북마크 정보가 손상되었습니다.'));
  return value.map(b=>{
    if(!b||typeof b!=='object'||Array.isArray(b)||typeof b.id!=='string'||!b.id||b.id.length>100||typeof b.title!=='string'||b.title.length>10000||!Number.isFinite(b.top)||!Number.isFinite(b.left)||(b.pdfPosition!=null&&!validPDFPosition(b.pdfPosition))||(b.pdfQuoteOffset!=null&&(!Number.isFinite(b.pdfQuoteOffset)||Math.abs(b.pdfQuoteOffset)>1)))throw Error(t('북마크 정보가 손상되었습니다.'));
    return structuredClone(b);
  });
}
async function resolveSourceIdentity(reader,stored){
  const existing=validSourceIdentity(stored?.sourceIdentity);
  if(existing)return existing;
  const source=reader?.pdf?.source||(stored?.originalFile instanceof Blob?stored.originalFile:stored?.file instanceof Blob?stored.file:typeof stored?.html==='string'?new Blob([stored.html],{type:'text/html;charset=utf-8'}):null);
  return source?localFileIdentity(source):null;
}
async function resolveCleanHTMLIdentity(reader){
  if(reader?.pdf||reader?.bookIntegrity?.complete)return null;
  const html=typeof reader?.cleanHTML==='function'?reader.cleanHTML():reader?.doc?serializeCleanHTML(reader.doc):null;
  if(typeof html!=='string'||html.length>16*1024*1024)return null;
  return localFileIdentity(new Blob([html],{type:'text/html;charset=utf-8'}));
}

export async function annotationsOnlyHTML(reader,stored={},options={}){
  if(options.signal?.aborted)throw new DOMException(t('내보내기를 취소했습니다.'),'AbortError');
  const state=structuredClone(reader.metadata);
  const annotations=validateAnnotations(state.annotations||[]);
  const bookmarks=validateBookmarks(state.bookmarks||[]);
  const outlineEdits=state.outlineEdits?.length?validateOutlineEdits(state.outlineEdits):[];
  const title=String(state.title||stored.title||stored.name||t('문서')).slice(0,1000);
  const name=String(stored.name||'').slice(0,500);
  const kind=reader.pdf?'pdf':'html';
  const sourceIdentity=await resolveSourceIdentity(reader,stored);
  const readingIdentity=await resolveCleanHTMLIdentity(reader);
  const youtube=validateYouTube(state.youtube);
  const payload={
    format:ANNOTATIONS_ONLY_FORMAT,
    version:1,
    exportedAt:Date.now(),
    document:{
      title,
      name,
      kind,
      ...(sourceIdentity?{sourceIdentity}:{}),
      ...(readingIdentity&&!sameLocalFile(readingIdentity,sourceIdentity)?{readingIdentity}:{}),
      ...(youtube?{youtube}:{}),
    },
    annotations,
    bookmarks,
    ...(outlineEdits.length?{outlineEdits}:{}),
  };
  const annotationRows=annotations.map(note=>{
    const typeLabel=isVideoNote(note)?t('시점 메모'):(ANNOTATION_LABELS[note.type]||t('주석'));
    const metaParts=[typeLabel];
    if(isVideoNote(note)&&validVideoAnchor(note.videoAnchor))metaParts.push(clock(note.videoAnchor.seconds));
    const firstPage=note.pdfPage||note.pdfRects?.[0]?.page;
    if(firstPage){
      const lastPage=note.pdfRects?.at(-1)?.page||firstPage;
      metaParts.push(lastPage!==firstPage?t('{a}–{b}쪽',{a:firstPage,b:lastPage}):t('{n}쪽',{n:firstPage}));
    }
    const quote=note.textAnchor?.quote?.trim()||'';
    const text=note.text?.trim()||'';
    return `<li><div class="meta"><span class="swatch" style="background:${esc(note.color)}"></span><strong>${esc(metaParts.join(' · '))}</strong></div>${quote?`<blockquote>${esc(quote)}</blockquote>`:''}${text?`<p class="memo">${esc(text)}</p>`:''}</li>`;
  }).join('');
  const bookmarkRows=bookmarks.map(mark=>{
    const page=mark.pdfPosition?.page?` <span class="muted">(${esc(t('{n}쪽',{n:mark.pdfPosition.page}))})</span>`:'';
    return `<li><strong>${esc(mark.title)}</strong>${page}</li>`;
  }).join('');
  const outlineRows=outlineEdits.map(edit=>`<li><strong>${esc(edit.title)}</strong>${edit.originalTitle?` <span class="muted">← ${esc(edit.originalTitle)}</span>`:''}</li>`).join('');
  const heading=t('{title} — 주석/북마크',{title});
  const html=`${ANNOTATIONS_ONLY_MARKER}<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'"><title>${esc(heading)}</title><script type="application/json" id="${ANNOTATIONS_ONLY_DATA_ID}">${encodedJSON(payload)}</script><style>html,body{margin:0;padding:0;font:15px/1.6 system-ui,-apple-system,sans-serif;color:#1f2937;background:#f8fafc}main{max-width:760px;margin:0 auto;padding:24px 18px 48px}header{border-bottom:1px solid #e2e8f0;padding-bottom:14px;margin-bottom:18px}h1{font-size:1.35rem;margin:0 0 6px;overflow-wrap:anywhere}h2{font-size:1.05rem;margin:24px 0 10px}.summary,.muted{color:#64748b;font-size:.9rem;margin:0}.notice{margin:16px 0;padding:12px 14px;border:1px solid #cbd5e1;border-radius:8px;background:#ffffff;font-size:.9rem}ul{list-style:none;padding:0;margin:0;display:grid;gap:10px}li{padding:12px 14px;border:1px solid #e2e8f0;border-radius:8px;background:#ffffff}.meta{display:flex;align-items:center;gap:8px;font-size:.88rem;color:#334155}.swatch{display:inline-block;width:11px;height:11px;border-radius:50%;border:1px solid rgba(0,0,0,.15);flex:none}blockquote{margin:8px 0 0;padding:6px 10px;border-left:3px solid #94a3b8;background:#f8fafc;color:#334155;white-space:pre-wrap;overflow-wrap:anywhere}.memo{margin:8px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}@media(prefers-color-scheme:dark){html,body{color:#e5e7eb;background:#111418}header,li,.notice{border-color:#2b323c;background:#1a1f26}header{background:transparent}.summary,.muted,.meta{color:#9ca3af}blockquote{background:#111418;color:#d1d5db;border-color:#4b5563}}</style></head><body><main><header><h1>${esc(title)}</h1><p class="summary">${esc(name?`${name} · `:``)}${esc(t('주석 {n}개',{n:annotations.length}))} · ${esc(t('북마크 {n}개',{n:bookmarks.length}))}${outlineEdits.length?` · ${esc(t('수정한 목차 {n}개',{n:outlineEdits.length}))}`:''}</p></header><div class="notice">${esc(t('이 파일에는 원문 없이 주석과 북마크만 담겨 있습니다. 동일한 원문 문서를 LibreMemo에서 연 뒤 문서 도구(⋯) 또는 문서 메뉴의 「주석/북마크 파일 불러오기」로 적용하세요.'))}</div><section><h2>${esc(t('북마크 ({n})',{n:bookmarks.length}))}</h2>${bookmarkRows?`<ul>${bookmarkRows}</ul>`:`<p class="muted">${esc(t('저장된 북마크가 없습니다.'))}</p>`}</section><section><h2>${esc(t('주석 ({n})',{n:annotations.length}))}</h2>${annotationRows?`<ul>${annotationRows}</ul>`:`<p class="muted">${esc(t('저장된 주석이 없습니다.'))}</p>`}</section>${outlineRows?`<section><h2>${esc(t('수정한 목차 ({n})',{n:outlineEdits.length}))}</h2><ul>${outlineRows}</ul></section>`:''}</main></body></html>`;
  return new Blob([html],{type:'text/html;charset=utf-8'});
}

async function readHeadText(file,limit=16*1024*1024){
  const decoder=new TextDecoder('utf-8',{ignoreBOM:true});
  let text='',offset=0;
  while(offset<file.size&&offset<limit){
    const next=Math.min(file.size,offset+65536);
    text+=decoder.decode(await file.slice(offset,next).arrayBuffer(),{stream:next<file.size&&next<limit});
    offset=next;
    const end=text.search(/<\/head\s*>|<body\b/i);
    if(end>=0)return text.slice(0,end)+'<body></body></html>';
  }
  return text;
}
export async function readAnnotationsFile(file){
  if(!(file instanceof Blob)||!file.size)throw Error(t('주석/북마크 파일이 비어 있습니다.'));
  if(/\.librememo$/i.test(file.name||'')){
    const archive=await readDocumentArchive(file),meta=archive.metadata;
    return {
      format:'librememo-archive',
      sourceKind:meta.format==='pdf'?'pdf':'html',
      title:meta.title||archive.original.name||file.name,
      name:archive.original.name||file.name,
      sourceIdentity:await localFileIdentity(archive.original),
      readingIdentity:null,
      annotations:validateAnnotations(meta.annotations||[]),
      bookmarks:validateBookmarks(meta.bookmarks||[]),
      outlineEdits:meta.outlineEdits?.length?validateOutlineEdits(meta.outlineEdits):[],
      annotationsOnly:false,
    };
  }
  const headBytes=new Uint8Array(await file.slice(0,256).arrayBuffer());
  const headPrefix=new TextDecoder().decode(headBytes).replace(/^\uFEFF/,'');
  if(headPrefix.startsWith(ANNOTATIONS_ONLY_MARKER)){
    if(file.size>MAX_ANNOTATIONS_HTML)throw Error(t('주석/북마크 파일이 너무 큽니다.'));
    const doc=new DOMParser().parseFromString(await file.text(),'text/html');
    const script=doc.getElementById(ANNOTATIONS_ONLY_DATA_ID);
    if(!script)throw Error(t('주석/북마크 데이터가 손상되었습니다.'));
    let parsed;
    try{parsed=JSON.parse(script.textContent||'');}catch{throw Error(t('주석/북마크 데이터가 손상되었습니다.'));}
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||parsed.format!==ANNOTATIONS_ONLY_FORMAT||parsed.version!==1)throw Error(t('지원하지 않는 주석/북마크 파일 버전입니다.'));
    const info=parsed.document&&typeof parsed.document==='object'&&!Array.isArray(parsed.document)?parsed.document:{};
    if(!['pdf','html'].includes(info.kind))throw Error(t('주석/북마크 파일의 문서 형식이 올바르지 않습니다.'));
    return {
      format:ANNOTATIONS_ONLY_FORMAT,
      sourceKind:info.kind,
      title:String(info.title||file.name||t('문서')).slice(0,1000),
      name:String(info.name||file.name||'').slice(0,500),
      sourceIdentity:validSourceIdentity(info.sourceIdentity),
      readingIdentity:validSourceIdentity(info.readingIdentity),
      annotations:validateAnnotations(parsed.annotations||[]),
      bookmarks:validateBookmarks(parsed.bookmarks||[]),
      outlineEdits:parsed.outlineEdits!==undefined?validateOutlineEdits(parsed.outlineEdits):[],
      annotationsOnly:true,
    };
  }
  if(headPrefix.startsWith(PDF_ARCHIVE_MARKER)){
    const archive=await readPDFArchive(file),meta=archive.metadata;
    return {
      format:'html-pdf',
      sourceKind:'pdf',
      title:meta.title||file.name||t('PDF 문서'),
      name:file.name||'',
      sourceIdentity:await localFileIdentity(archive.pdf),
      readingIdentity:null,
      annotations:validateAnnotations(meta.annotations||[]),
      bookmarks:validateBookmarks(meta.bookmarks||[]),
      outlineEdits:meta.outlineEdits?.length?validateOutlineEdits(meta.outlineEdits):[],
      annotationsOnly:false,
    };
  }
  if(file.size>MAX_GENERIC_HTML)throw Error(t('주석/북마크 파일이 너무 큽니다.'));
  const html=file.size>16*1024*1024?await readHeadText(file):await file.text();
  const doc=new DOMParser().parseFromString(html,'text/html');
  const onlyScript=doc.getElementById(ANNOTATIONS_ONLY_DATA_ID);
  if(onlyScript){
    let parsed;
    try{parsed=JSON.parse(onlyScript.textContent||'');}catch{throw Error(t('주석/북마크 데이터가 손상되었습니다.'));}
    if(parsed?.format===ANNOTATIONS_ONLY_FORMAT&&parsed.version===1&&['pdf','html'].includes(parsed.document?.kind)){
      return {
        format:ANNOTATIONS_ONLY_FORMAT,
        sourceKind:parsed.document.kind,
        title:String(parsed.document.title||file.name||t('문서')).slice(0,1000),
        name:String(parsed.document.name||file.name||'').slice(0,500),
        sourceIdentity:validSourceIdentity(parsed.document.sourceIdentity),
        readingIdentity:validSourceIdentity(parsed.document.readingIdentity),
        annotations:validateAnnotations(parsed.annotations||[]),
        bookmarks:validateBookmarks(parsed.bookmarks||[]),
        outlineEdits:parsed.outlineEdits!==undefined?validateOutlineEdits(parsed.outlineEdits):[],
        annotationsOnly:true,
      };
    }
    throw Error(t('주석/북마크 데이터가 손상되었습니다.'));
  }
  const dataScript=doc.getElementById(DATA_ID);
  if(!dataScript)throw Error(t('주석/북마크 정보가 들어 있는 파일이 아닙니다. LibreMemo에서 내보낸 주석/북마크 HTML 파일을 선택해주세요.'));
  let embedded;
  try{embedded=JSON.parse(dataScript.textContent||'');}catch{throw Error(t('LibreMemo 주석 데이터가 손상되었습니다. 원본 파일을 확인해주세요.'));}
  if(!embedded||typeof embedded!=='object'||Array.isArray(embedded)||embedded.version!==FORMAT_VERSION)throw Error(t('이 파일의 LibreMemo 버전을 지원하지 않습니다.'));
  return {
    format:'html-with-source',
    sourceKind:embedded.format==='pdf'?'pdf':'html',
    title:String(embedded.title||doc.title||file.name||t('HTML 문서')).slice(0,1000),
    name:file.name||'',
    sourceIdentity:null,
    readingIdentity:null,
    annotations:validateAnnotations(embedded.annotations||[]),
    bookmarks:validateBookmarks(embedded.bookmarks||[]),
    outlineEdits:embedded.outlineEdits!==undefined?validateOutlineEdits(embedded.outlineEdits):[],
    annotationsOnly:false,
  };
}

const stableJSON=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const markContent=item=>{const {id,...content}=item;return stableJSON(content);};
function mergeList(current=[],incoming=[]){
  const result=[],known=new Set(),ids=new Set();
  for(const item of current){
    const copy=structuredClone(item);
    known.add(markContent(copy));ids.add(copy.id);result.push(copy);
  }
  let added=0,skipped=0;
  for(const item of incoming){
    const key=markContent(item);
    if(known.has(key)){skipped++;continue;}
    const copy=structuredClone(item);
    while(ids.has(copy.id))copy.id=uid();
    known.add(key);ids.add(copy.id);result.push(copy);added++;
  }
  return {items:result,added,skipped};
}
export function mergeImportedAnnotations(currentMetadata,incoming,mode='merge'){
  if(mode==='replace'){
    const annotations=structuredClone(incoming.annotations||[]);
    const bookmarks=structuredClone(incoming.bookmarks||[]);
    const outlineEdits=structuredClone(incoming.outlineEdits||[]);
    return {
      annotations,
      bookmarks,
      outlineEdits,
      stats:{addedAnnotations:annotations.length,addedBookmarks:bookmarks.length,addedOutlineEdits:outlineEdits.length,skippedDuplicates:0},
    };
  }
  const a=mergeList(currentMetadata?.annotations||[],incoming.annotations||[]);
  const b=mergeList(currentMetadata?.bookmarks||[],incoming.bookmarks||[]);
  const o=mergeList(currentMetadata?.outlineEdits||[],incoming.outlineEdits||[]);
  return {
    annotations:a.items,
    bookmarks:b.items,
    outlineEdits:o.items,
    stats:{addedAnnotations:a.added,addedBookmarks:b.added,addedOutlineEdits:o.added,skippedDuplicates:a.skipped+b.skipped+o.skipped},
  };
}
export async function matchAnnotationsSource(incoming,reader,stored){
  if((incoming.sourceKind==='pdf')!==!!reader?.pdf)return 'format-mismatch';
  const candidates=[incoming.sourceIdentity,incoming.readingIdentity].filter(Boolean);
  if(!candidates.length)return 'unknown';
  const current=await resolveSourceIdentity(reader,stored);
  if(current&&candidates.some(id=>sameLocalFile(current,id)))return 'exact';
  const clean=await resolveCleanHTMLIdentity(reader);
  if(clean&&candidates.some(id=>sameLocalFile(clean,id)))return 'exact';
  return current||clean?'mismatch':'unknown';
}

async function rawCleanHTML(stored){
  if(!(stored?.originalFile instanceof Blob)||!/\.html?$/i.test(stored.name||'')||stored.originalExact===false||stored.officeFormat||stored.originalFile.size>32*1024*1024)return null;
  const text=await stored.originalFile.text();
  if(/id\s*=\s*["']librememo-data["']|data-librememo-mark|librememo-annotation-layer|<!--LibreMemo-PDF:1-->|<!--LibreMemo-Annotations:1-->/i.test(text))return null;
  return new Blob([stored.originalFile],{type:'text/html;charset=utf-8'});
}
export async function documentExportBlob(mode,reader,stored={},options={}){
  const {signal,onProgress=()=>{}}=options;
  if(reader.bookIntegrity?.complete===false)throw Error(reader.bookIntegrity.message);
  const canonical={html:'with-source-html',pdf:'with-source-pdf'}[mode]||mode;
  const state=structuredClone(reader.metadata),source=reader.pdf?.source||stored.file||new Blob([stored.html||''],{type:'text/html;charset=utf-8'}),original=stored.originalFile instanceof Blob?stored.originalFile:source;
  if(canonical==='archive'){
    // Raw HTML/PDF already is its own read source; Office/MHTML keep their immutable
    // rendered snapshot too so parser updates cannot detach old annotation anchors.
    const rawHTML=/\.html?$/i.test(stored.name)&&original===stored.originalFile&&!reader.pdf;
    return createDocumentArchive({name:stored.name||archiveName(state.title,reader.pdf?'pdf':'html'),original,reading:rawHTML||stored.originalReading?original:source,metadata:state,originalExact:stored.originalExact!==false&&(!!stored.originalFile||!!reader.pdf)},{signal,onProgress});
  }
  if(canonical==='with-source-pdf')return annotatedPDF(reader,{signal,onProgress});
  if(canonical==='with-source-html'){
    if(reader.pdf){const {pdfExportPlan}=await import('./pdf-export-plan.js');return pdfReadingHTML(reader.pdf.source,state,await pdfExportPlan(reader,{signal,onProgress}),{signal,onProgress});}
    if(reader.bookIntegrity?.complete)return serializeBookSource(source,state);
    return new Blob([reader.html()],{type:'text/html;charset=utf-8'});
  }
  if(canonical==='annotations-only-html')return annotationsOnlyHTML(reader,stored,{signal,onProgress});
  if(canonical==='source-only-pdf'){
    if(!reader.pdf)throw Error(t('PDF 형식은 PDF 원본 문서에서 선택할 수 있습니다.'));
    return reader.pdf.source.slice(0,reader.pdf.source.size,'application/pdf');
  }
  if(canonical==='source-only-html'){
    if(reader.pdf)return pdfSourceOnlyHTML(reader.pdf.source,state.title,{signal,onProgress});
    if(reader.bookIntegrity?.complete)return serializeBookSource(source,null);
    const raw=await rawCleanHTML(stored);
    if(raw)return raw;
    const clean=typeof reader.cleanHTML==='function'?reader.cleanHTML():serializeCleanHTML(reader.runtime?reader.runtime.exportDocument():reader.doc);
    return new Blob([clean],{type:'text/html;charset=utf-8'});
  }
  throw Error(t('내보내기 형식이 올바르지 않습니다.'));
}

function excerptEntry(note) {
  const quote = ['highlight','underline','strike','note','text'].includes(note.type) ? note.textAnchor?.quote?.trim() : '';
  const comment = note.text?.trim();
  return quote || comment ? {note, quote, comment} : null;
}

// Render user-provided text literally, even when pasted into an editor that
// enables Markdown links or inline HTML.
function markdownLiteral(text) {
  return String(text).replace(/\r\n?/g, '\n')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/([\\`*_\[\]~|])/g, '\\$1')
    .replace(/^([ \t]*)([#+=\-])/gm, '$1\\$2')
    .replace(/^([ \t]*\d+)([.)])(?=\s)/gm, '$1\\$2');
}

function excerptPosition(entry) {
  const {note, scene} = entry;
  if (scene) return scene.seconds;
  // PDF text offsets are relative to the loaded page window. Page geometry
  // remains stable when other pages enter or leave that window.
  if (note.pdfPage || note.pdfRects?.length) return (note.pdfRects?.[0] || note.points?.[0])?.y ?? Infinity;
  return Number.isFinite(note.textAnchor?.start) ? note.textAnchor.start : Infinity;
}

export function excerptMarkdown(reader, title) {
  const {tree, contexts} = annotationOverview(reader);
  const sections = [];
  function visit(group, ancestors) {
    const path = [...ancestors, group.title];
    const entries = [];
    for (const note of group.annotations) {
      const entry = excerptEntry(note);
      if (!entry) continue;
      const context = contexts.get(note.id);
      const scene = isVideoNote(note) ? note.videoAnchor :
        {videoId:reader.metadata.youtube?.videoId, seconds:context?.videoSeconds};
      if (validVideoAnchor(scene)) entry.scene = scene;
      entries.push(entry);
    }
    if (entries.length) {
      // Sort inside the real chapter/page tree. Equal or unknown positions keep
      // their stored order. Do not mutate the reader's annotation array.
      entries.sort((a, b) => excerptPosition(a) - excerptPosition(b));
      const heading = path.map(value => String(value).replace(/\s+/g, ' ').trim()).filter(Boolean).join(' › ');
      const blocks = entries.map(({note, quote, comment, scene}) => {
        const parts = [];
        if (scene) parts.push(`[${clock(scene.seconds)}](${videoNoteURL({videoAnchor:scene})})`);
        const firstPage = note.pdfPage || note.pdfRects?.[0]?.page;
        if (firstPage) {
          const lastPage = note.pdfRects?.at(-1)?.page || firstPage;
          if (lastPage !== firstPage) parts.push(t('{a}–{b}쪽', {a:firstPage, b:lastPage}));
          // The page may already be the section name, in either language.
          else if (!path.includes(firstPage + '쪽') && !path.includes(t('{n}쪽', {n:firstPage}))) parts.push(t('{n}쪽', {n:firstPage}));
        }
        if (quote) parts.push(markdownLiteral(quote).split('\n').map(line => '> ' + line).join('\n'));
        if (comment) parts.push(markdownLiteral(comment));
        return parts.join('\n\n');
      });
      sections.push('## ' + markdownLiteral(heading) + '\n\n' + blocks.join('\n\n'));
    }
    group.children.forEach(child => visit(child, path));
  }
  tree.forEach(group => visit(group, []));
  if (!sections.length) return '';
  const heading = String(title || reader.metadata.title || t('발췌 노트')).replace(/\s+/g, ' ').trim();
  return '# ' + markdownLiteral(heading) + '\n\n' + sections.join('\n\n') + '\n';
}

export function openDocumentExport(tab,{modal,getDocument,onSaved,toast}){
  const r=tab.reader;
  const hasExcerpts = r.metadata.annotations.some(note => excerptEntry(note) !== null);
  const hasMarks = r.metadata.annotations.length > 0 || r.metadata.bookmarks.length > 0 || (r.metadata.outlineEdits?.length || 0) > 0;
  const scopes=[
    ['with-source',t('주석/북마크와 원문을 함께 내보내기'),r.pdf?t('원본 PDF와 현재 주석/북마크를 함께 저장합니다. HTML이 기본이며 PDF도 선택할 수 있습니다.'):t('원문과 현재 주석/북마크를 한 HTML 파일로 저장합니다.')],
    ['annotations-only',t('주석/북마크만 내보내기'),t('동일한 원문 파일을 이미 가지고 있어야 합니다. 원문 문서에서 「주석/북마크 파일 불러오기」로 적용합니다.')],
    ['source-only',t('원문만 내보내기'),r.pdf?t('주석과 북마크를 빼고 원문만 저장합니다. HTML이 기본이며 원본 PDF도 선택할 수 있습니다.'):t('주석과 북마크를 모두 빼고 깨끗한 원문 HTML만 저장합니다.')],
  ];
  modal(`<form data-document-export><div class="dialog-heading"><h2>${t('문서 내보내기')}</h2><button class="icon-button" type="button" data-export-close aria-label="${t('닫기')}">×</button></div><p class="dialog-description">${esc(tab.record.title||tab.record.name)}${t(' · 주석 {n}개',{n:r.metadata.annotations.length})}${t(' · 북마크 {n}개',{n:r.metadata.bookmarks.length})}</p><fieldset class="export-group" data-export-scope-group><legend class="small">${t('내보낼 내용')}</legend>${scopes.map(([id,label,hint])=>`<label class="setting-row export-option"><input type="radio" name="export-scope" value="${id}" ${id==='with-source'?'checked':''}><span><strong>${label}</strong><br><span class="small">${hint}</span></span></label>`).join('')}</fieldset><fieldset class="export-format-group" data-export-format-group><legend class="small">${t('파일 형식')}</legend><div class="export-format-row"><label class="export-format-pill"><input type="radio" name="export-format" value="html" checked><span><strong>HTML</strong> <small>${t('(.html · 기본)')}</small></span></label><label class="export-format-pill" data-export-format-pdf><input type="radio" name="export-format" value="pdf" ${!r.pdf?'disabled':''}><span><strong>PDF</strong> <small>(.pdf)</small></span></label></div><p class="small export-format-note" data-export-format-note></p></fieldset><p class="dialog-description small" data-export-warning></p><div class="excerpt-action"><button type="button" class="secondary-button" data-excerpt-copy title="${t('표시한 문장과 메모를 마크다운으로 복사')}" disabled>${icon('excerpt-copy',16)} ${t('발췌 노트 복사')}</button>
    <span class="small" data-excerpt-status role="status">${hasExcerpts?'':t('복사할 문장이나 메모가 없습니다.')}</span></div>
    <textarea class="excerpt-manual" data-excerpt-manual aria-label="${t('직접 복사할 마크다운 발췌 노트')}" rows="4" readonly hidden></textarea>
    <p class="small" data-export-progress role="status">${t('문서 상태를 확인하는 중…')}</p><p class="save-error small" data-export-error role="alert" hidden></p><div class="dialog-actions"><button type="button" class="secondary-button" data-export-cancel>${t('취소')}</button><button type="submit" class="primary-button" disabled data-export-save>${t('내보내기')}</button></div></form>`,dialog=>{
    const form=dialog.querySelector('form'),save=form.querySelector('[data-export-save]'),progress=form.querySelector('[data-export-progress]'),error=form.querySelector('[data-export-error]');
    const scopeGroup=form.querySelector('[data-export-scope-group]'),formatGroup=form.querySelector('[data-export-format-group]');
    const htmlRadio=form.querySelector('input[name="export-format"][value="html"]'),pdfRadio=form.querySelector('input[name="export-format"][value="pdf"]'),pdfPill=form.querySelector('[data-export-format-pdf]');
    const formatNote=form.querySelector('[data-export-format-note]'),warning=form.querySelector('[data-export-warning]');
    let busy=false,controller=null,stored;
    const copy = form.querySelector('[data-excerpt-copy]');
    const copyStatus = form.querySelector('[data-excerpt-status]');
    const manual = form.querySelector('[data-excerpt-manual]');
    const alive=()=>dialog.open&&form.isConnected&&dialog.contains(form);
    const close=()=>{controller?.abort();if(alive())dialog.close();};
    const cancel=event=>{event.preventDefault();close();},closed=()=>{if(alive())return;controller?.abort();dialog.removeEventListener('cancel',cancel);dialog.removeEventListener('close',closed);};
    form.querySelector('[data-export-close]').onclick=close;form.querySelector('[data-export-cancel]').onclick=close;dialog.addEventListener('cancel',cancel);dialog.addEventListener('close',closed);
    const scopeInputs=[...form.querySelectorAll('input[name="export-scope"]')];
    const formatInputs=[...form.querySelectorAll('input[name="export-format"]')];
    scopeInputs.forEach(input=>{input.checked=input.value==='with-source';});
    formatInputs.forEach(input=>{input.checked=input.value==='html';});
    const currentScope=()=>scopeInputs.find(input=>input.checked)?.value||'with-source';
    const currentFormat=()=>formatInputs.find(input=>input.checked)?.value||'html';
    const syncOptions=()=>{
      const scope=currentScope(),allowPDF=scope!=='annotations-only'&&!!r.pdf;
      pdfRadio.disabled=!allowPDF;
      pdfPill.classList.toggle('is-disabled',!allowPDF);
      if(!allowPDF&&pdfRadio.checked){pdfRadio.checked=false;htmlRadio.checked=true;}
      const format=currentFormat();
      if(scope==='annotations-only')formatNote.textContent=t('주석/북마크만 내보내기는 HTML(.html) 형식만 지원합니다.');
      else if(!r.pdf)formatNote.textContent=t('PDF 형식은 PDF 원본 문서에서 선택할 수 있습니다.');
      else formatNote.textContent=t('HTML이 기본입니다. 다른 PDF 뷰어용이나 원본 PDF 파일이 필요하면 PDF를 선택하세요.');
      if(scope==='with-source'){
        if(format==='pdf')warning.textContent=t('원본 PDF에 표준 주석과 북마크를 넣어 다른 PDF 뷰어에서도 볼 수 있습니다. 쪽 밖에 걸친 그림이나 전자서명 PDF는 HTML 형식으로 내보내주세요.');
        else warning.textContent=r.pdf?t('원본 PDF와 현재 주석/북마크를 한 .html 파일에 담습니다. 브라우저에서 표시되지 않으면 포함된 PDF를 저장해 기기의 PDF 뷰어로 열 수 있습니다.'):t('원문과 현재 주석/북마크를 한 .html 파일에 담습니다. 브라우저에서 바로 보거나 LibreMemo에서 이어서 편집할 수 있습니다.');
      }else if(scope==='annotations-only'){
        warning.textContent=t('원문 없이 주석과 북마크만 가벼운 .html 파일로 저장합니다. 동일한 원문 문서를 연 뒤 「주석/북마크 파일 불러오기」로 적용하세요.')+(hasMarks?'':t(' 현재 문서에 저장된 주석과 북마크가 없습니다.'));
      }else{
        if(format==='pdf')warning.textContent=t('주석과 북마크 없이 원본 PDF 파일 그대로 저장합니다.');
        else warning.textContent=r.pdf?t('주석과 북마크를 빼고 원본 PDF만 담은 .html 파일로 저장합니다.'):t('주석과 북마크를 모두 빼고 깨끗한 원문 HTML만 저장합니다.');
      }
    };
    for(const input of form.querySelectorAll('input[name="export-scope"],input[name="export-format"]'))input.onchange=syncOptions;
    syncOptions();
    // The clipboard action only needs the open reader. Preparing the separate
    // file export must neither delay copying nor hide missing-source warnings.
    Promise.resolve(r.ready).then(()=>{if(alive())copy.disabled=!hasExcerpts;})
      .catch(e=>{if(alive())copyStatus.textContent=e.message;});
    getDocument(tab.record.id).then(value=>{
      if(!alive())return;
      if(!value||value.trashedAt)throw Error(t('문서가 삭제되었거나 이동되었습니다.'));
      stored=value;save.disabled=false;
      progress.textContent=t('원본은 변경하지 않고 새 파일로 저장합니다.');
    }).catch(e=>{if(alive()){error.hidden=false;error.textContent=e.message;progress.textContent='';}});
    copy.onclick = async () => {
      if (copy.disabled || busy) return;
      let text;
      try {text = excerptMarkdown(r, tab.record.title || tab.record.name);}
      catch {copyStatus.textContent = t('발췌 노트를 만들지 못했습니다. 문서를 다시 연 뒤 시도해주세요.'); return;}
      if (!text) {copyStatus.textContent = t('복사할 문장이나 메모가 없습니다.'); return;}
      copy.disabled = true;
      try {
        await navigator.clipboard.writeText(text);
        if (!alive()) return;
        manual.hidden = true;
        manual.value = '';
        copyStatus.textContent = t('마크다운 발췌 노트를 복사했습니다.');
      } catch {
        if (!alive()) return;
        manual.value = text;
        manual.hidden = false;
        manual.focus();
        manual.select();
        copyStatus.textContent = t('선택된 발췌 노트를 직접 복사하세요.');
      } finally {
        if (alive() && !busy) copy.disabled = false;
      }
    };
    form.onsubmit=async event=>{
      event.preventDefault();if(busy||!stored)return;busy=true;save.disabled=true;copy.disabled=true;scopeGroup.disabled=true;formatGroup.disabled=true;error.hidden=true;controller=new AbortController();
      const scope=currentScope(),format=scope==='annotations-only'?'html':currentFormat(),mode=exportModeKey(scope,format),name=exportFileName(stored.name,scope,format);
      let handle;
      try{
        // Keep transient user activation: ask for a destination before any await.
        if(typeof window.showSaveFilePicker==='function')try{handle=await window.showSaveFilePicker({suggestedName:name,types:exportTypes(mode)});}catch(e){if(!['SecurityError','NotSupportedError'].includes(e.name))throw e;}
        if(handle?.isSameEntry)for(const sourceHandle of [stored.fileHandle,stored.originalHandle])if(sourceHandle&&await handle.isSameEntry(sourceHandle))throw Error(t('원본을 덮어쓰지 않도록 다른 이름이나 위치를 선택해주세요.'));
        await r.ready;r.rememberPosition();await tab.queue.flush();
        const blob=await documentExportBlob(mode,r,stored,{signal:controller.signal,onProgress:({done,total})=>{if(alive())progress.textContent=t('파일을 준비하는 중… ')+(total?Math.min(100,Math.round(done/total*100))+'%':'');}});
        if(controller.signal.aborted)throw new DOMException(t('내보내기를 취소했습니다.'),'AbortError');
        progress.textContent=t('파일을 저장하는 중…');
        if(handle){const writer=await handle.createWritable(),cancel=()=>{void writer.abort().catch(()=>{});};controller.signal.addEventListener('abort',cancel,{once:true});try{await writer.write(blob);if(controller.signal.aborted)throw new DOMException(t('내보내기를 취소했습니다.'),'AbortError');await writer.close();}catch(e){await writer.abort().catch(()=>{});throw e;}finally{controller.signal.removeEventListener('abort',cancel);}}else download(blob,name);
        if(alive())dialog.close();
        const messages={
          'with-source-html':t('주석/북마크와 원문을 포함한 HTML을 내보냈습니다. 저장한 .html 파일을 보내세요.'),
          'with-source-pdf':t('주석/북마크와 원문을 포함한 PDF를 내보냈습니다.'),
          'annotations-only-html':t('주석/북마크만 담은 HTML을 내보냈습니다. 동일한 원문 문서에서 「주석/북마크 파일 불러오기」로 적용하세요.'),
          'source-only-html':t('원문만 담은 HTML을 내보냈습니다.'),
          'source-only-pdf':t('원본 PDF를 내보냈습니다.'),
        };
        toast(messages[mode]);onSaved?.(mode,name);
      }catch(e){if(e.name!=='AbortError'&&alive()){error.hidden=false;error.textContent=e.message;progress.textContent=t('입력한 형식으로 다시 시도하거나 다른 형식을 선택하세요.');}}
      finally{busy=false;if(alive()){save.disabled=false;copy.disabled=!hasExcerpts;scopeGroup.disabled=false;formatGroup.disabled=false;syncOptions();}}
    };
  });
}

export async function openAnnotationsImport(tab,file,{modal,getDocument,checkpointAnnotations,onApplied,toast}){
  const r=tab.reader;
  await r.ready;
  await tab.queue.flush();
  const incoming=await readAnnotationsFile(file);
  const stored=await getDocument(tab.record.id);
  if(!stored||stored.trashedAt)throw Error(t('문서가 삭제되었거나 이동되었습니다.'));
  const match=await matchAnnotationsSource(incoming,r,stored);
  if(match==='format-mismatch')throw Error(t('문서 형식이 다릅니다. PDF 문서의 주석/북마크는 PDF 문서에만, HTML 문서의 주석/북마크는 HTML 문서에만 불러올 수 있습니다.'));
  if(!incoming.annotations.length&&!incoming.bookmarks.length&&!incoming.outlineEdits.length){
    toast(t('불러올 주석과 북마크가 없는 파일입니다.'));
    return false;
  }
  const currentAnnotations=r.metadata.annotations.length;
  const currentBookmarks=r.metadata.bookmarks.length;
  const currentOutline=r.metadata.outlineEdits?.length||0;
  const hasExisting=currentAnnotations>0||currentBookmarks>0||currentOutline>0;
  const matchNotice=match==='exact'
    ?{tone:'exact',text:t('동일한 원문 파일에서 내보낸 주석/북마크입니다.')}
    :match==='mismatch'
    ?{tone:'mismatch',text:t('원문 파일이 다를 수 있습니다. 다른 파일에서 내보낸 주석/북마크를 적용하면 일부 위치가 어긋날 수 있습니다.')}
    :{tone:'unknown',text:t('원문 파일 일치 여부를 확인할 수 없습니다. 같은 원문 문서인지 확인한 뒤 적용하세요.')};
  return new Promise(resolve=>{
    modal(`<form data-annotations-import><div class="dialog-heading"><h2>${t('주석/북마크 파일 불러오기')}</h2><button class="icon-button" type="button" data-import-close aria-label="${t('닫기')}">×</button></div>
      <div class="annotations-import-summary">
        <p class="dialog-description"><strong>${esc(file.name||incoming.title)}</strong><br>${t('주석 {n}개',{n:incoming.annotations.length})} · ${t('북마크 {n}개',{n:incoming.bookmarks.length})}${incoming.outlineEdits.length?t(' · 수정한 목차 {n}개',{n:incoming.outlineEdits.length}):''}</p>
        <p class="dialog-description small">${t('대상 문서: {title}',{title:esc(tab.record.title||tab.record.name)})} · ${t('현재 주석 {n}개',{n:currentAnnotations})} · ${t('현재 북마크 {n}개',{n:currentBookmarks})}</p>
        <p class="annotations-match-badge" data-import-match="${matchNotice.tone}">${matchNotice.text}</p>
      </div>
      <fieldset class="export-group" data-import-mode-group><legend class="small">${t('적용 방식')}</legend>
        <label class="setting-row export-option"><input type="radio" name="import-mode" value="merge" checked><span><strong>${t('기존 주석/북마크와 합치기')}</strong><br><span class="small">${hasExisting?t('현재 주석/북마크를 유지하고 새로 불러온 항목을 추가합니다. 같은 내용은 중복 추가하지 않습니다.'):t('불러온 주석과 북마크를 현재 문서에 추가합니다.')}</span></span></label>
        <label class="setting-row export-option"><input type="radio" name="import-mode" value="replace"><span><strong>${t('불러온 주석/북마크로 덮어쓰기')}</strong><br><span class="small">${t('현재 문서의 주석/북마크를 불러온 내용으로 교체합니다. 적용 전 상태는 주석 저장 이력에 남습니다.')}</span></span></label>
      </fieldset>
      <p class="save-error small" data-import-error role="alert" hidden></p>
      <div class="dialog-actions"><button type="button" class="secondary-button" data-import-cancel>${t('취소')}</button><button type="submit" class="primary-button" data-import-apply>${t('불러오기')}</button></div></form>`,dialog=>{
      const form=dialog.querySelector('form'),applyButton=form.querySelector('[data-import-apply]'),modeGroup=form.querySelector('[data-import-mode-group]'),error=form.querySelector('[data-import-error]');
      const modeInputs=[...form.querySelectorAll('input[name="import-mode"]')];
      modeInputs.forEach(input=>{input.checked=input.value==='merge';});
      let busy=false,settled=false;
      const finish=value=>{if(!settled){settled=true;resolve(value);}};
      const alive=()=>dialog.open&&form.isConnected&&dialog.contains(form);
      const close=()=>{if(alive())dialog.close();finish(false);};
      const cancel=event=>{event.preventDefault();close();},closed=()=>{dialog.removeEventListener('cancel',cancel);dialog.removeEventListener('close',closed);finish(false);};
      form.querySelector('[data-import-close]').onclick=close;
      form.querySelector('[data-import-cancel]').onclick=close;
      dialog.addEventListener('cancel',cancel);
      dialog.addEventListener('close',closed);
      form.onsubmit=async event=>{
        event.preventDefault();if(busy)return;busy=true;applyButton.disabled=true;modeGroup.disabled=true;error.hidden=true;
        const mode=modeInputs.find(input=>input.checked)?.value||'merge';
        try{
          await tab.queue.flush();
          await checkpointAnnotations?.(tab.record.id);
          const next=mergeImportedAnnotations(r.metadata,incoming,mode);
          r.metadata.bookmarks=next.bookmarks;
          if(next.outlineEdits.length)r.metadata.outlineEdits=next.outlineEdits;
          else delete r.metadata.outlineEdits;
          r.applyOutlineEdits?.();
          r.commit(next.annotations);
          await tab.queue.flush();
          await checkpointAnnotations?.(tab.record.id);
          if(alive())dialog.close();
          onApplied?.(next);
          if(mode==='replace'){
            toast(t('주석 {annotations}개 · 북마크 {bookmarks}개로 교체했습니다.',{annotations:next.annotations.length,bookmarks:next.bookmarks.length}));
          }else{
            toast(t('주석 {annotations}개 · 북마크 {bookmarks}개를 불러왔습니다.',{annotations:next.stats.addedAnnotations,bookmarks:next.stats.addedBookmarks})+(next.stats.skippedDuplicates?t(' (중복 {n}개 제외)',{n:next.stats.skippedDuplicates}):''));
          }
          finish(true);
        }catch(e){
          if(alive()){error.hidden=false;error.textContent=e.message;applyButton.disabled=false;modeGroup.disabled=false;}
          busy=false;
        }
      };
    });
  });
}
