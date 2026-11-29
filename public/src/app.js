import { $, $$, icon, escapeHTML as esc, safeWebURL, uid, filename, normalizeURL, displayHost, formatDate, formatBytes, download, sidebarWidthAction, readerSidebarCSS, isSecurityWarning, formatOutlineTitle } from './utils.js';
import { parseHTML, SCRIPT_CSP, serializeBookSource, textIndex } from './document.js';
import { bookmarkTextLocation } from './bookmark-location.js';
import { SaveQueue, AnnotationCheckpoints, ANNOTATION_LABELS } from './model.js';
import { Reader } from './reader.js';
import { preparePDF, isPDFDocument } from './pdf-document.js';
import {prepareOffice} from './office-import.js';
import {OFFICE_MIMES,OFFICE_FORMATS} from './office-formats.js';
import {IMAGE_MIMES,IMAGE_EXTENSIONS,pastedImages,clipboardImageFile,isImagePasteTarget} from './image-formats.js';
import {canSleep,cancelTabSleep,scheduleTabSleep} from './tab-sleep.js';
import {AI_TEXT_LIMIT,aiSearchRequest,aiSearchURL} from './ai-search.js';
import { listDocuments, getDocument, getDocumentPreview, trashDocument, restoreDocument, deleteDocument, deleteTrashedDocuments, getSetting, setSetting, saveDocumentHTML, listRevisionPeriods, listRevisionDay, adjacentRevisionDay, getRevision, putDocumentRevision, checkpointAnnotations, putDocumentView, putDocumentStar, replaceDocumentBody, putDocumentSourceIdentity, writeExternalHTML, updateLibraryFolders, onStorageChange, readLibrary } from './storage.js';
import {CardPreviewQueue,cardPreviewKey,savedCardPicture} from './card-previews.js';
import {readWebPage,PASTE_LIMIT,isWebSearch,BrowserTabs} from './web.js';
import { readLocalHTML, droppedHTMLFiles, findLocalDuplicates, identifyLocalFile, htmlExportName } from './local-files.js';
import { normalizePreferences, loadPreferences, storePreferences, serializeSettings, readSettingsFile, PRESET_COLORS, PRESET_PALETTES, TEMP_HIGHLIGHT_YELLOW_CANDIDATES, normalizeHexColor, hexToRgb, rgbToHex, hexToHsv, hsvToHex } from './preferences.js';
import {HIGHLIGHT_NAME_LENGTH, namedHighlightColors} from './highlight-color-names.js';
import {bundledExample,bundledFontBytes,exampleFile} from './distribution.js';
import { InstallController, isIOS, installableLocation, installationURL, publicAppURL } from './install.js';
import { APP_VERSION } from './version.js';
import {t,LANGUAGES,languageChoice,setLanguageChoice,language,locale,localizeStatic} from './i18n.js';
import {UpdateController} from './updates.js';
import {uiFontStyle,applyUIFontStyle} from './ui-fonts.js';
import {openUIFontPanel} from './ui-fonts-panel.js';
import { DataFolder, supportsDataFolder, supportsIOSAppStorage, openIOSAppStorage, isIOSAppStorageHandle, CHROME_REQUIRED_MESSAGE, createStorageSubfolder, storageFolderName } from './data-folder.js';
import {validateFolders,folderPath,folderDescendants,editLibraryFolders,nextStarredAt,LibraryIndex} from './library-folders.js';
import {TEXT_STYLE_PRESETS,TEXT_SIZE_MIN,TEXT_SIZE_MAX,validTextStyle,stylePreview} from './text-style.js';
import {parseYouTubeInput,parseChapters,cueTimes,clock,youtubeDocumentHTML,subtitleFormat,decodeSubtitle,matchSubtitleFiles,subtitlesFromZip,playlistFolderName,watchURL,SUBTITLE_EXTENSION,guideHTML,validateYouTube} from './youtube.js';
import {isVideoNote,makeVideoNote,matchingVideoRecords,findVideoNote} from './youtube-notes.js';
import {openVideoNoteDialog} from './youtube-note-dialog.js';
import {renderAnnotationReview, annotationExpansion} from './annotation-review.js';
import {THEME_CATEGORIES,APP_THEMES,THEME_SHAPE_OPTIONS,THEME_TEXTURE_OPTIONS,THEME_FONT_OPTIONS,THEME_FRAME_OPTIONS,THEME_ACCENT_PRESETS,DEFAULT_DESIGN_THEME,resolveDesignTheme,applyDesignThemeToDocument,describeDesignTheme,toggleFavoriteTheme,filterDesignThemes} from './app-themes.js';

const PUBLIC_APP_URL = publicAppURL(location);
for(const template of $$('#about-content,#export-guide-content'))template.innerHTML=template.innerHTML.replaceAll('https://seionwon.github.io/LibreMemo/',PUBLIC_APP_URL);
for(const link of $$('a[href="https://seionwon.github.io/LibreMemo/"]'))link.href=PUBLIC_APP_URL;

let records = []; const tabs = []; let activeId = 'library'; let folder = null; let popoverName = ''; let sidebarMode = '';
let libraryFolders=[],libraryFolderId='',libraryCollapsed=new Set(),libraryRefresh=0,libraryRead=null,libraryReloadTimer;
let trashRecords=[],libraryTrash=false,trashSort='trashedAt:desc',trashBusy=false;
const trashIndex=new LibraryIndex();
const libraryIndex=new LibraryIndex();let libraryIndexVersion=0,libraryTreeVersion=0,libraryTreeState='',libraryGridState=null;
let libraryFolderById=new Map(),libraryFolderChildren=new Map(),libraryFolderCounts=new Map();
let preferences=normalizePreferences(), settingsFileHandle=null, settingsFolderHint='';
let dataFolder, browserStorageProtection;
let currentUIFontStyle = '';
const FOLDER_WELCOME_KEY='htmlmemo-data-folder-welcome-v1';
let folderSetupPending=false,folderSetupController=null,lastSetupAttempt=null;const folderSetupWaiters=[];
let sharingApp=false, installController;
let updateController,showPendingUpdate,startupPending=true;
let readerFocused=false, nativeReaderFullscreen=false, focusBusy=false;
let tabLayout='';
let localImportQueue=Promise.resolve();
let historyRequest=0;
const browserTabs=new BrowserTabs(window);let lastWebTab=null;
// Screens and tools that open only on request load their code on first use, so
// starting the app does not fetch and parse help text, device sync, the QR
// reader, edition migration or the Markdown renderer.
const openHelp=options=>void import('./help.js').then(module=>module.openHelp(options)).catch(error=>showError(error));
const openDeviceSync=options=>void import('./sync-ui.js').then(module=>module.openDeviceSync(options)).catch(error=>showError(error));
const openEditionProbe=async(...args)=>(await import('./migrate.js')).openEditionProbe(...args);
const migrateAnnotations=async(...args)=>(await import('./migrate.js')).migrateAnnotations(...args);
// The page speaks the chosen interface language before anything is drawn.
document.documentElement.lang=language();localizeStatic(document.body);document.title=t(document.title);
const active = () => tabs.find(tab => tab.id === activeId);
const reader = () => active()?.reader;
const savePicker = () => typeof window.showSaveFilePicker === 'function';
const openPicker = () => typeof window.showOpenFilePicker === 'function';
const htmlTypes = [{description:t('HTML 문서'),accept:{'text/html':['.html','.htm']}}];
const importTypes = [{description:t('문서 · 이미지 · 스프레드시트 · 슬라이드'),accept:{'text/html':['.html','.htm'],'multipart/related':['.mhtml','.mht'],'application/x-mimearchive':['.mhtml','.mht'],'application/pdf':['.pdf'],'application/zip':['.librememo'],...OFFICE_MIMES,...IMAGE_MIMES}}];
const safely = fn => (...args) => { try { Promise.resolve(fn(...args)).catch(showError); } catch(error) { showError(error); } };
function toast(message, error = false) { const el=$('#toast'),security=isSecurityWarning(message);el.setAttribute('role',security?'alert':'status');el.textContent=message;el.classList.toggle('error',error);el.classList.toggle('security-warning',security);el.hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.hidden=true,error||security?6500:3500); }
function showError(error) { if (error?.name !== 'AbortError') toast(error?.message || String(error),true); }
function setButton(selector, name, label = '') { $(selector).innerHTML=icon(name)+(label ? `<span>${label}</span>`:''); }
function setIconButton(selector, name, label, size = 18) { const button=$(selector);button.innerHTML=icon(name,size);button.title=label;button.setAttribute('aria-label',label); }
let statusbarTimer=null,lastStatusbarSignature=[];
// Routine autosave progress is not news: the tab's dot shows unsaved edits, and the
// statusbar stays down so it never covers the page while annotating. It rises for
// problems (save errors, retry, incomplete book), going offline/online and other notices.
// Matched against the displayed (possibly translated) status text.
const ROUTINE_STATUS=new Set(['저장 중…',t('저장 중…'),'주석이 앱에 자동 저장됨',t('주석이 앱에 자동 저장됨'),'폴더 저장 중…',t('폴더 저장 중…'),'폴더 저장 완료',t('폴더 저장 완료')]);
function statusbarSignature() {
  const left=$('#status-left'),folderButton=$('#data-folder-status'),net=$('#network-status');
  const leftText=(left?.textContent||'').trim(),folderText=(folderButton?.textContent||'').trim();
  return [
    ROUTINE_STATUS.has(leftText)?'':leftText,
    $('.save-error',left)?'error':'',
    $('[data-book-incomplete]',left)?'incomplete':'',
    $('#retry-save',left)?'retry':'',
    ROUTINE_STATUS.has(folderText)?'':folderText,
    folderButton?.classList.contains('save-error')?'folder-error':'',
    (net?.textContent||'').trim()+(net?.classList.contains('offline')?' offline':''),
  ];
}
function statusbarPinned() {
  const bar=$('.statusbar');if(!bar)return false;
  if($('.save-error,[data-book-incomplete],#retry-save',bar))return true;
  return !!folderSetupController;
}
function scheduleStatusbarHide(delay=2200) {
  clearTimeout(statusbarTimer);
  statusbarTimer=setTimeout(()=>{
    const bar=$('.statusbar');if(!bar||statusbarPinned())return;
    try{if(bar.matches(':hover,:focus-within')){scheduleStatusbarHide(1200);return;}}catch{}
    bar.removeAttribute('data-statusbar-immediate');
    bar.removeAttribute('data-statusbar-visible');
  },delay);
}
function revealStatusbar({immediate=false,delay=2200}={}) {
  const bar=$('.statusbar');if(!bar)return;
  if(immediate){
    bar.setAttribute('data-statusbar-immediate','');
    bar.setAttribute('data-statusbar-visible','');
    requestAnimationFrame(()=>bar.removeAttribute('data-statusbar-immediate'));
  }else{
    bar.removeAttribute('data-statusbar-immediate');
    bar.setAttribute('data-statusbar-visible','');
  }
  scheduleStatusbarHide(delay);
}
function syncStatusbarVisibility({force=false}={}) {
  // News is a part gaining content (a notice, an error) or the network changing;
  // a notice clearing back to quiet is not.
  const sig=statusbarSignature(),before=lastStatusbarSignature,last=sig.length-1;
  const changed=sig.some((value,i)=>value!==before[i]&&(value!==''||i===last)&&!(i===last&&before[i]===undefined));
  lastStatusbarSignature=sig;
  if(force||changed||statusbarPinned())revealStatusbar();
}
function setStatusLeft(text) {
  const status=$('#status-left');if(!status)return;
  if(status.textContent!==text)status.textContent=text;
  syncStatusbarVisibility();
}
function setupSelectLabels() {
  // Use DOM insertion only where customizable selects are supported. Older HTML
  // parsers treat a button inside select as its end tag and lose the options.
  if(!window.CSS?.supports?.('appearance','base-select')||!window.HTMLSelectedContentElement)return;
  const enhance=select=>{
    if(select.hasAttribute('data-reading-theme')||select.hasAttribute('data-reading-font'))return;
    if(select.multiple||select.querySelector(':scope > button > selectedcontent'))return;
    const value=select.value,button=document.createElement('button');button.type='button';
    button.append(document.createElement('selectedcontent'));select.prepend(button);select.value=value;
  };
  const collect=(node,selects)=>{
    if(node.nodeType!==1)return;
    if(node.matches('select'))selects.add(node);
    for(const select of node.querySelectorAll('select'))selects.add(select);
  };
  const initial=new Set();collect(document.body,initial);initial.forEach(enhance);
  // Inspect only newly inserted app UI, never the contents of document iframes.
  new MutationObserver(records=>{
    const selects=new Set();
    for(const record of records){
      if(record.target.nodeType===1&&record.target.matches('select'))selects.add(record.target);
      for(const node of record.addedNodes)collect(node,selects);
    }
    for(const select of selects)if(select.isConnected)enhance(select);
  }).observe(document.body,{childList:true,subtree:true});
}
function modal(html, bind = () => {}) {
  closePopover(); $('#dialog-content').innerHTML=html; const dialog=$('#dialog'); dialog.returnValue='';dialog.oncancel=null;dialog.removeAttribute('aria-describedby');
  dialog.onclose=null;const heading=$('h2',dialog);if(heading){heading.id='dialog-title';dialog.setAttribute('aria-labelledby',heading.id);}else dialog.removeAttribute('aria-labelledby');
  if (!dialog.open) dialog.showModal();
  $$('[data-dialog-close]',dialog).forEach(button=>button.onclick=()=>dialog.close()); bind(dialog);
}
function annotationExportGuide() {
  return `<details class="export-guide" data-export-guide><summary>${t('원본·주석 파일 저장·보내는 방법')}</summary>${$('#export-guide-content').innerHTML}</details>`;
}
function aboutDialog() {
  modal(`<div class="dialog-heading"><h2>About</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div>${$('#about-content').innerHTML}<div class="dialog-actions"><button class="primary-button" data-dialog-close>${t('확인')}</button></div>`,()=>{$('#app-version').textContent=APP_VERSION;});
  $('#dialog [data-dialog-close]').focus();
}
function offerAppUpdate(info){
  return new Promise(resolve=>{
    const dialog=$('#app-update-dialog'),other=$('#dialog');let answered=false,shown=false;
    const finish=choice=>{if(answered)return;answered=true;resolve(choice);};
    const show=()=>{
      if(shown||other.open||folderSetupController)return;
      shown=true;showPendingUpdate=null;other.removeEventListener('close',show);
      $('#app-update-version').textContent=info.version===info.currentVersion?t('새 업데이트를 적용할 수 있습니다.'):`${info.currentVersion} → ${info.version}`;
      $('#app-update-status').textContent=t('설치하면 저장을 마친 뒤 앱을 다시 엽니다. 취소하면 기존 버전을 유지하고 다음 실행 때 다시 확인합니다.');
      dialog.onclose=()=>{updateController.cancel();finish(false);};
      $('#app-update-cancel').onclick=()=>dialog.close();$('#app-update-close').onclick=()=>dialog.close();
      $('#app-update-install').onclick=()=>{if(!answered)finish(true);else void updateController.install();};
      dialog.showModal();$('#app-update-install').focus();
    };
    showPendingUpdate=show;other.addEventListener('close',show);show();
  });
}
function updateAppInteraction(){
  const committing=['applying','reloading'].includes(document.documentElement.dataset.appUpdate);
  $('#app').inert=startupPending||committing;
  $('#folder-setup-paused').inert=committing;$('#folder-reconnect').inert=committing;
}
function appUpdateState(state,error){
  document.documentElement.dataset.appUpdate=state;
  const dialog=$('#app-update-dialog'),busy=['saving','applying','reloading'].includes(state),committing=['applying','reloading'].includes(state);
  updateAppInteraction();
  $('#app-update-install').disabled=busy;$('#app-update-cancel').disabled=committing;$('#app-update-close').disabled=committing;
  $('#app-update-install').textContent=busy?t('설치 중…'):t('설치');
  if(!dialog.open)return;
  if(state==='saving')$('#app-update-status').textContent=t('문서·주석·설정을 저장하는 중입니다…');
  else if(committing)$('#app-update-status').textContent=t('새 버전을 적용하고 앱을 다시 여는 중입니다…');
  else if(state==='error')$('#app-update-status').textContent=(error?.applying?t('업데이트 적용을 확인하지 못했습니다. 현재 화면과 자료는 유지됩니다. '):t('업데이트하지 못했습니다. 기존 버전과 자료는 유지됩니다. '))+(error?.message||t('다시 시도해주세요.'));
}
function installGuide(kind) {
  const heading=kind==='installed'?t('설치된 LibreMemo입니다.'):t('LibreMemo 앱 설치');
  let content;
  if(kind==='installed')content=`<p class="dialog-description">${t('앱 아이콘으로 실행 중입니다. 내 서재에서 문서·이미지·자막을 가져와 읽고 주석을 남겨보세요.')}</p>`;
  else if(kind==='local')content=`<p class="dialog-description">${t('직접 연 HTML도 읽고 주석을 남길 수 있습니다. 앱 설치는 선택 사항이며, 아래 배포 주소는 설치 없이 브라우저에서 바로 사용할 수 있습니다.')}</p><p><a class="primary-button" href="${esc(installationURL(location))}">${t('설치할 LibreMemo 열기')}</a></p>`;
  else if(kind==='ios')content=`<p class="dialog-description">${t('아이폰·아이패드의 Safari 또는 Chrome에서 홈 화면 아이콘을 추가하는 순서입니다. 앱 내부 전용 보관함에 문서·주석·테마 설정이 자동 저장됩니다.')}</p><ol class="setup-steps"><li>${t('Safari 하단 또는 Chrome 주소창의 <strong>공유</strong> 버튼을 누릅니다.')}</li><li>${t('<strong>홈 화면에 추가</strong>를 선택합니다.')}</li><li>${t('이름을 확인하고 <strong>추가</strong>를 누릅니다.')}</li><li>${t('홈 화면의 <strong>LibreMemo</strong> 아이콘으로 앱을 엽니다.')}</li></ol><p class="dialog-description small">${t('홈 화면 웹앱은 브라우저 탭과 보관함이 분리되므로, 기존 문서를 옮길 때는 설정의 기기 간 동기화나 내보내기를 사용하세요.')}</p>`;
  else if(/Android/.test(navigator.userAgent||''))content=`<ol class="setup-steps"><li>${t('Chrome의 <strong>메뉴(⋮)</strong>를 엽니다.')}</li><li>${t('<strong>홈 화면에 추가 → 설치</strong>를 선택합니다.')}</li><li>${t('앱 아이콘으로 LibreMemo를 엽니다.')}</li></ol><p class="dialog-description small">${t('설치 메뉴가 보이지 않으면 첫 로딩과 오프라인 준비가 끝난 뒤 다시 시도하세요.')}</p>`;
  else content=`<ol class="setup-steps"><li>${t('Chrome 주소창 오른쪽의 <strong>설치</strong> 아이콘을 누릅니다.')}</li><li>${t('아이콘이 없다면 Chrome 메뉴의 <strong>전송, 저장 및 공유 → 페이지를 앱으로 설치</strong>를 선택합니다.')}</li><li>${t('설치를 확인하고 앱 아이콘으로 LibreMemo를 엽니다.')}</li></ol><p class="dialog-description small">${t('설치 안내가 자동으로 열리는 환경에서는 앱 설치 버튼을 다시 누르면 됩니다.')}</p>`;
  modal(`<div class="dialog-heading"><h2>${heading}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div>${content}<p class="local-only-note">${icon('check',15)} ${t('문서·주석·설정은 기기에만 저장합니다.')}</p><div class="dialog-actions"><button class="primary-button" data-dialog-close>${t('확인')}</button></div>`);
}
const usingIOSAppStorage=()=>!supportsDataFolder(window,navigator)&&supportsIOSAppStorage(window,navigator);
function updateInstall(state) {
  const button=$('#execution-install'),label=state.busy?t('설치 확인 중…'):state.installed?t('설치 완료'):t('앱 설치');button.disabled=state.busy;button.textContent=label;button.title=label;button.setAttribute('aria-label',label);
  $('#install-message').textContent=state.installed?t('앱으로 실행 중입니다. 문서·주석·설정은 이 기기에 저장됩니다.'):!installableLocation(location)?t('PWA 설치는 배포된 앱 주소에서 가능합니다. 문서 읽기와 주석 기능은 계속 사용할 수 있습니다.'):isIOS(navigator)?(supportsDataFolder(window,navigator)||supportsIOSAppStorage(window,navigator)?t('아이폰·아이패드에서는 Safari 또는 Chrome의 공유 메뉴 → 홈 화면에 추가로 설치하거나 브라우저에서 바로 사용할 수 있습니다.'):t('아이폰은 전용 저장 폴더 기능 지원이 필요하며, 홈 화면 아이콘 설치만으로 사용할 수 있게 되지는 않습니다.')):t('설치하지 않아도 앱의 URL에서 바로 사용할 수 있습니다.');
}
function promptText(type, initial = '') {
  const inputTab=active();
  return new Promise(resolve=>{
    modal(`<form method="dialog" class="note-form"><div class="dialog-heading"><h2>${type==='text'?t('텍스트 입력'):t('메모 남기기')}</h2><button class="icon-button" value="cancel" aria-label="${t('닫기')}">${icon('close')}</button></div><textarea id="note-text" placeholder="${t('생각을 적어보세요…')}" maxlength="10000" rows="6">${esc(initial)}</textarea><div class="dialog-actions"><button class="secondary-button" value="cancel">${t('취소')}</button><button class="primary-button" value="save">${t('저장')}</button></div></form>`,dialog=>{
      const input=$('#note-text',dialog),current=()=>input.isConnected&&dialog.contains(input);
      input.oninput=()=>inputTab?.checkpoints?.activity();
      const done=()=>{ resolve(dialog.returnValue==='save'&&current()?input.value:null); dialog.removeEventListener('close',done); }; dialog.addEventListener('close',done); requestAnimationFrame(()=>{if(dialog.open&&current())input.focus();});
    });
  });
}
function confirmDialog(title, description, label = t('확인')) {
  return new Promise(resolve=>modal(`<form method="dialog"><div class="dialog-heading"><h2>${esc(title)}</h2></div><p class="dialog-description">${esc(description)}</p><div class="dialog-actions"><button class="secondary-button" value="cancel">${t('취소')}</button><button class="primary-button" value="confirm">${esc(label)}</button></div></form>`,dialog=>{
    const done=()=>{resolve(dialog.returnValue==='confirm');dialog.removeEventListener('close',done);};dialog.addEventListener('close',done);
  }));
}
function webHelpDialog(tab=webContext(),message=''){
  modal(`<div class="dialog-heading"><h2>${t('Chrome에서 탐색하고 여기서 메모하기')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div>${message?`<p class="web-notice" role="status">${esc(message)}</p>`:''}<p class="dialog-description">${t('LibreMemo는 이 URL만 열면 사용할 수 있습니다. 앱 설치는 선택 사항이며 별도 서버를 설치하거나 실행할 필요는 없습니다.')}</p><p class="dialog-description small" data-single-file-guide>${t('브라우저에서 웹페이지를 저장할 때는 <strong>Webpage, Single File</strong>(웹페이지, 단일 파일 · .mhtml) 형식이 제공되면 선택하세요. 이미지·스타일을 하나의 파일에 함께 보관합니다. 저장 메뉴는 기기마다 다를 수 있습니다.')}</p><ol class="setup-steps"><li>${t('주소창에 검색어나 웹 주소를 입력하면 <strong>Chrome의 일반 탭</strong>에서 엽니다.')} </li><li>${t('필요한 글을 복사한 뒤 <strong>LibreMemo 탭으로 돌아옵니다.</strong> 읽던 문서와 주석은 그대로입니다.')}</li><li>${t('<strong>텍스트 붙여넣기</strong>에서 글과 실제 원문 주소를 넣거나, Chrome에서 저장한 <strong>HTML·MHTML 파일을 가져옵니다.</strong>')}</li></ol><p class="dialog-description small">${t('다른 Chrome 탭의 현재 주소·본문·로그인 정보나 클립보드를 자동으로 읽지 않습니다. 사이트가 탭 연결을 격리하거나 팝업을 막으면 직접 링크를 사용하세요. 이미 가진 HTML 파일은 그대로 가져올 수 있습니다.')}</p><div class="web-actions">${tab?`<a class="secondary-button" href="${esc(tab.url)}" target="_blank" rel="noopener noreferrer">${t('보낸 주소 열기')} ${icon('external',14)}</a>`:''}<button id="web-help-import" class="secondary-button">${t('파일 가져오기')}</button><button id="web-help-paste" class="primary-button">${t('텍스트 붙여넣기')}</button></div>`,()=>{
    $('#web-help-import').onclick=safely(async()=>{$('#dialog').close();await importFiles();});
    $('#web-help-paste').onclick=()=>pasteTextDialog(tab);
  });
}
function pasteTextDialog(tab=webContext()){
  const search=tab&&isWebSearch(tab.url);
  modal(`<form id="paste-form"><div class="dialog-heading"><h2>${t('텍스트 붙여넣기')}</h2><button type="button" class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><p class="dialog-description">${t('일반 글이나 마크다운을 붙여넣으세요. 제목·목록·표·강조·코드 서식을 자동으로 적용해 서재에 저장하고 주석을 남깁니다.')}</p><label class="paste-label" for="paste-title">${t('제목')}</label><input id="paste-title" class="paste-title" maxlength="300" value="${esc(!search&&tab?.title||t('붙여넣은 글'))}"><label class="paste-label" for="paste-source">${t('원문 주소 (선택)')}</label><input id="paste-source" class="paste-title" type="url" value="${esc(!search&&tab?.url||'')}" placeholder="${t('Chrome에서 복사한 실제 글의 https:// 주소')}"><label class="paste-label" for="paste-text">${t('내용')}</label><textarea id="paste-text" class="paste-text" maxlength="${PASTE_LIMIT}" rows="8" required placeholder="${t('일반 글이나 마크다운을 붙여넣으세요.')}"></textarea><p class="dialog-description small">${t('최대 200,000자 · 이 기기에만 저장')}${search?t(' · 검색 주소 대신 실제 글의 주소를 넣으세요.'):''}</p><div class="dialog-actions"><button type="button" class="secondary-button" data-dialog-close>${t('취소')}</button><button id="paste-save" type="submit" class="primary-button">${t('저장하고 주석 달기')}</button></div></form>`,()=>{
    $('#paste-form').onsubmit=safely(async event=>{
      event.preventDefault();if($('#paste-save').disabled)return;
      const {pastedPage}=await import('./web-paste.js');
      const snapshot=pastedPage({text:$('#paste-text').value,title:$('#paste-title').value,url:$('#paste-source').value.trim()}),button=$('#paste-save');button.disabled=true;
      try{const saved=await createDocument(snapshot);$('#dialog').close();if(!saved?.queue?.error)toast(t('붙여넣은 글을 서재에 저장했습니다.'));}finally{button.disabled=false;}
    });
    requestAnimationFrame(()=>$('#paste-text')?.focus());
  });
}
function deviceSyncDialog() {
  const currentId=active()?.record?.id;let reopen=[],selected=currentId;
  openDeviceSync({modal,currentId,onError:showError,
    prepare:async()=>{await flushInternalDocuments();reopen=tabs.filter(t=>t.reader).map(t=>t.record.id);for(const tab of [...tabs])if(tab.reader)await closeTab(tab.id);},
    afterCommit:async()=>{reloadStoredPreferences();applyTheme(preferences.theme,preferences.designTheme);dataFolder?.schedule({settingsOnly:true});if(dataFolder?.handle)await dataFolder.flush();await refreshLibrary();},
    onClose:async()=>{for(const id of reopen){const record=await getDocument(id);if(record&&!record.trashedAt)await openRecord(record);}const original=tabs.find(t=>t.record?.id===selected);if(original)activate(original.id);else activate('library');}
  });
}
function helpDialog(){openHelp({modal,onBack:()=>{settingsDialog();$('#settings-help').focus();},onClose:()=>$('#settings-button').focus({preventScroll:true})});}
const currentBrightness=(theme=preferences.theme)=>theme==='system'?(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'):theme;
const loadedBundledFonts=new Set();
function ensureBundledThemeFont(family){
  if(!family||loadedBundledFonts.has(family)||!document.getElementById('htmlmemo-package-assets')||typeof window.FontFace!=='function'||!document.fonts)return;
  loadedBundledFonts.add(family);
  try{const bytes=bundledFontBytes(family);if(bytes)void new window.FontFace(family,bytes,{weight:'100 900'}).load().then(face=>document.fonts.add(face)).catch(()=>loadedBundledFonts.delete(family));}catch{loadedBundledFonts.delete(family);}
}
function designThemeDialog(initialCategory='all') {
  let category=initialCategory==='favorites'||THEME_CATEGORIES.some(c=>c.id===initialCategory)?initialCategory:'all';
  let query='',showAll=false;
  const INITIAL_ALL_LIMIT=16;
  const nonAllCategories=THEME_CATEGORIES.filter(item=>item.id!=='all');
  const hasCustomOverride=dt=>dt.shape!=='theme'||dt.texture!=='theme'||dt.font!=='theme'||dt.frame!=='theme'||!!dt.accent;
  const optionItems=list=>list.map(item=>`<option value="${esc(item.id)}">${esc(item.label)}</option>`).join('');
  const categoryCount=id=>id==='all'?APP_THEMES.length:APP_THEMES.filter(t=>t.category===id).length;
  const curatedAllSlice=(favorites,activeThemeId)=>{
    const seen=new Set(),ordered=[];
    const pushById=id=>{const found=APP_THEMES.find(t=>t.id===id);if(found&&!seen.has(found.id)){seen.add(found.id);ordered.push(found);}};
    for(const fid of favorites)pushById(fid);
    pushById(activeThemeId);
    const byCat=nonAllCategories.map(cat=>APP_THEMES.filter(t=>t.category===cat.id));
    for(let round=0;ordered.length<INITIAL_ALL_LIMIT&&round<8;round++){
      for(const group of byCat){
        if(ordered.length>=INITIAL_ALL_LIMIT)break;
        const item=group[round];
        if(item&&!seen.has(item.id)){seen.add(item.id);ordered.push(item);}
      }
    }
    return ordered;
  };
  modal(`<section class="theme-studio" data-theme-studio><div class="dialog-heading"><div class="theme-heading-main"><button id="theme-back-settings" class="text-button theme-back-button" type="button" aria-label="${t('설정으로 돌아가기')}">${icon('back',15)}<span>${t('설정')}</span></button><h2>${t('디자인 테마')}</h2></div><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><p id="theme-studio-status" class="dialog-description small theme-studio-status" role="status"></p><div class="theme-quick-bar"><div class="theme-search-box">${icon('search',14)}<input id="theme-search" type="text" autocomplete="off" spellcheck="false" maxlength="60" placeholder="${t('테마·분위기·질감 검색 (한지, 원고지, 오로라…)')}" aria-label="${t('디자인 테마 검색')}"><button id="theme-search-clear" type="button" aria-label="${t('테마 검색어 지우기')}" hidden>${icon('close',13)}</button></div><label class="theme-quick-select" for="theme-appearance"><span>${t('밝기')}</span><select id="theme-appearance"><option value="light">${t('밝게')}</option><option value="dark">${t('어둡게')}</option><option value="system">${t('시스템')}</option></select></label><button id="theme-random" type="button" class="secondary-button">${t('분위기 추천')}</button><button id="theme-reset" type="button" class="secondary-button">${t('기본값 복원')}</button></div><div class="theme-categories" role="group" aria-label="${t('테마 분위기 분류')}"><button type="button" class="theme-category-chip" data-theme-category="all" aria-pressed="${category==='all'}"><span>${t('전체')}</span><small>${APP_THEMES.length}</small></button><button type="button" class="theme-category-chip" data-theme-category="favorites" aria-pressed="${category==='favorites'}"><span>${t('★ 즐겨찾기')}</span><small data-fav-count>${(preferences.designTheme.favorites||[]).length}</small></button>${nonAllCategories.map(item=>`<button type="button" class="theme-category-chip" data-theme-category="${esc(item.id)}" aria-pressed="${item.id===category}"><span>${esc(item.label)}</span><small>${categoryCount(item.id)}</small></button>`).join('')}</div><div id="theme-preset-grid" class="theme-preset-grid" role="group" aria-label="${t('디자인 테마 목록')}"></div><details id="theme-customizer" class="theme-customizer"${hasCustomOverride(preferences.designTheme)?' open':''}><summary>${t('세부 스타일 맞춤 조합 (모서리·질감·글꼴·윤곽·포인트색)')}</summary><div class="theme-custom-grid"><label for="theme-shape"><span>${t('모서리 모양')}</span><select id="theme-shape">${optionItems(THEME_SHAPE_OPTIONS)}</select></label><label for="theme-texture"><span>${t('배경 질감')}</span><select id="theme-texture">${optionItems(THEME_TEXTURE_OPTIONS)}</select></label><label for="theme-font"><span>${t('앱 글꼴')}</span><select id="theme-font">${optionItems(THEME_FONT_OPTIONS)}</select></label><label for="theme-frame"><span>${t('카드·윤곽선')}</span><select id="theme-frame">${optionItems(THEME_FRAME_OPTIONS)}</select></label></div><div class="theme-accent-box"><div class="theme-accent-head"><span>${t('포인트 색상')}</span><button id="theme-accent-clear" type="button" class="palette-mini-btn">${t('테마 기본색')}</button></div><div class="theme-accent-swatches">${THEME_ACCENT_PRESETS.map(hex=>`<button type="button" class="swatch" data-theme-accent="${hex}" style="--swatch:${hex}" aria-label="${t('포인트 색상 {hex}',{hex})}" aria-pressed="false"></button>`).join('')}<input id="theme-accent-picker" type="color" aria-label="${t('포인트 색상 직접 선택')}" value="#334155"></div></div></details><p class="dialog-description small theme-studio-note">${t('모든 테마는 그림 파일 없이 순수 스타일·절차적 질감·내장 가변 한글 글꼴로 작동해 오프라인에서도 가볍고 빠릅니다. 읽는 문서(PDF·전자책·웹·한글·Office)의 본문 서식은 건드리지 않습니다.')}</p><div class="dialog-actions"><button type="button" class="primary-button" data-dialog-close>${t('완료')}</button></div></section>`,dialog=>{
    const grid=$('#theme-preset-grid',dialog),status=$('#theme-studio-status',dialog),searchInput=$('#theme-search',dialog),searchClear=$('#theme-search-clear',dialog);
    const renderCards=()=>{
      const mode=currentBrightness(),favorites=preferences.designTheme.favorites||[],favSet=new Set(favorites);
      const compactAll=category==='all'&&!query.trim()&&!showAll;
      const matched=filterDesignThemes({category,query,favorites});
      const items=compactAll?curatedAllSlice(favorites,preferences.designTheme.id):matched;
      const hiddenCount=compactAll?Math.max(0,APP_THEMES.length-items.length):0;
      if(!items.length){
        grid.innerHTML=`<p class="theme-empty">${category==='favorites'&&!query.trim()?t('아직 별표(★)로 고정한 즐겨찾기 테마가 없습니다. 마음에 드는 테마 카드 오른쪽 위의 ★ 버튼을 눌러 보세요.'):t('검색 조건에 맞는 테마가 없습니다. 다른 키워드나 분류를 선택해 보세요.')}</p>`;
        return;
      }
      grid.innerHTML=items.map(preset=>{
        const resolved=resolveDesignTheme({id:preset.id,shape:'theme',texture:'theme',font:'theme',frame:'theme',accent:''},mode);
        const v=resolved.variables,activePreset=preferences.designTheme.id===preset.id,starred=favSet.has(preset.id);
        return `<div class="theme-preset-item"><button type="button" class="theme-preset-card${activePreset?' chosen':''}" data-theme-preset="${esc(preset.id)}" aria-pressed="${activePreset}"><span class="theme-card-preview" data-preview-texture="${esc(resolved.texture)}" data-preview-frame="${esc(resolved.frame)}" style="--p-bg:${v['--bg']};--p-surface:${v['--surface']};--p-muted:${v['--surface-muted']};--p-text:${v['--text']};--p-sub:${v['--muted']};--p-line:${v['--line']};--p-accent:${v['--green']};--p-soft:${v['--green-light']};--p-on:${v['--on-green']};--p-radius:${v['--radius-library']};--p-btn-radius:${v['--radius-button']};--p-font:${esc(v['--app-font'])}" aria-hidden="true"><span class="theme-mini-bar"><i style="background:${v['--green']}"></i><i style="background:${v['--muted']}"></i></span><span class="theme-mini-sheet"><b class="theme-mini-sample">가나다 Aa</b><span class="theme-mini-tags"><em class="theme-mini-soft">${t('서재')}</em><em class="theme-mini-cta">${t('저장')}</em></span></span></span><span class="theme-card-meta"><strong>${esc(preset.name)}</strong><small>${esc(preset.summary)}</small></span></button><button type="button" class="theme-star-btn${starred?' starred':''}" data-theme-star="${esc(preset.id)}" aria-pressed="${starred}" aria-label="${t('{name} 즐겨찾기',{name:esc(preset.name)})}">${icon(starred?'star-filled':'star',13)}</button></div>`;
      }).join('')+(hiddenCount>0?`<button id="theme-show-all" type="button" class="secondary-button theme-show-all">${t('전체 {n}종 모두 펼치기 (+{hidden})',{n:APP_THEMES.length,hidden:hiddenCount})}</button>`:'');
      $$('[data-theme-preset]',grid).forEach(button=>{
        button.onclick=safely(()=>{
          changePreferences({designTheme:{id:button.dataset.themePreset,shape:'theme',texture:'theme',font:'theme',frame:'theme',accent:'',favorites:preferences.designTheme.favorites||[]}});
          syncStudio({rebuild:false});
        });
      });
      $$('[data-theme-star]',grid).forEach(starBtn=>{
        starBtn.onclick=safely(()=>{
          const next=toggleFavoriteTheme(preferences.designTheme,starBtn.dataset.themeStar);
          changePreferences({designTheme:{...next,favorites:next.favorites||[]}});
          syncStudio({rebuild:true});
        });
      });
      const expandBtn=$('#theme-show-all',grid);
      if(expandBtn)expandBtn.onclick=()=>{showAll=true;syncStudio({rebuild:true});};
    };
    const syncStudio=({rebuild=false}={})=>{
      if(rebuild)renderCards();
      else $$('[data-theme-preset]',grid).forEach(b=>{const on=b.dataset.themePreset===preferences.designTheme.id;b.classList.toggle('chosen',on);b.setAttribute('aria-pressed',String(on));});
      $$('[data-theme-category]',dialog).forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.themeCategory===category)));
      const favCountEl=$('[data-fav-count]',dialog);if(favCountEl)favCountEl.textContent=String((preferences.designTheme.favorites||[]).length);
      const dt=preferences.designTheme,resolved=resolveDesignTheme(dt,currentBrightness());
      $('#theme-appearance',dialog).value=preferences.theme;
      $('#theme-shape',dialog).value=dt.shape;
      $('#theme-texture',dialog).value=dt.texture;
      $('#theme-font',dialog).value=dt.font;
      $('#theme-frame',dialog).value=dt.frame;
      const pickerColor=dt.accent||resolved.variables['--green'];
      if(/^#[\da-f]{6}$/i.test(pickerColor))$('#theme-accent-picker',dialog).value=pickerColor;
      $('#theme-accent-clear',dialog).disabled=!dt.accent;
      $('#theme-reset',dialog).disabled=dt.id===DEFAULT_DESIGN_THEME.id&&!hasCustomOverride(dt);
      $$('[data-theme-accent]',dialog).forEach(b=>{const on=dt.accent===b.dataset.themeAccent;b.classList.toggle('chosen',on);b.setAttribute('aria-pressed',String(on));});
      status.textContent=t('현재 적용: {theme} · 문서 본문 서식은 보호하고 앱 외관·서재·사이드바·상태바에 즉시 반영합니다.',{theme:describeDesignTheme(dt)});
    };
    $('#theme-back-settings',dialog).onclick=()=>{settingsDialog();$('#settings-design-theme')?.focus();};
    searchInput.oninput=()=>{
      query=searchInput.value;
      searchClear.hidden=!query.length;
      if(query.trim()&&category!=='all'&&category!=='favorites')category='all';
      syncStudio({rebuild:true});
    };
    searchClear.onclick=()=>{query='';searchInput.value='';searchClear.hidden=true;syncStudio({rebuild:true});searchInput.focus();};
    $('#theme-appearance',dialog).onchange=safely(e=>{changePreferences({theme:e.target.value});syncStudio({rebuild:true});});
    $('#theme-random',dialog).onclick=safely(()=>{
      const pool=APP_THEMES.filter(t=>t.id!==preferences.designTheme.id);
      const picked=pool[Math.floor(Math.random()*pool.length)]||APP_THEMES[0];
      if(category!=='all'&&picked.category!==category)category='all';
      query='';searchInput.value='';searchClear.hidden=true;
      changePreferences({designTheme:{id:picked.id,shape:'theme',texture:'theme',font:'theme',frame:'theme',accent:'',favorites:preferences.designTheme.favorites||[]}});
      syncStudio({rebuild:true});
    });
    $('#theme-reset',dialog).onclick=safely(()=>{changePreferences({designTheme:{...DEFAULT_DESIGN_THEME,favorites:preferences.designTheme.favorites||[]}});syncStudio({rebuild:true});});
    $$('[data-theme-category]',dialog).forEach(button=>{button.onclick=()=>{category=button.dataset.themeCategory;syncStudio({rebuild:true});};});
    for(const [sel,key] of [['#theme-shape','shape'],['#theme-texture','texture'],['#theme-font','font'],['#theme-frame','frame']]){
      $(sel,dialog).onchange=safely(e=>{changePreferences({designTheme:{[key]:e.target.value}});syncStudio({rebuild:false});});
    }
    $$('[data-theme-accent]',dialog).forEach(button=>{button.onclick=safely(()=>{changePreferences({designTheme:{accent:button.dataset.themeAccent}});syncStudio({rebuild:false});});});
    $('#theme-accent-clear',dialog).onclick=safely(()=>{changePreferences({designTheme:{accent:''}});syncStudio({rebuild:false});});
    const pickAccent=safely(e=>{const norm=normalizeHexColor(e.target.value);if(norm){changePreferences({designTheme:{accent:norm}});syncStudio({rebuild:false});}});
    $('#theme-accent-picker',dialog).oninput=pickAccent;$('#theme-accent-picker',dialog).onchange=pickAccent;
    syncStudio({rebuild:true});
  });
}
function settingsDialog() {
  modal(`<div class="dialog-heading"><h2>${t('LibreMemo 설정')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><div class="settings-app-actions" role="group" aria-label="${t('앱 실행과 정보')}"><button id="settings-help" class="secondary-button" type="button" aria-haspopup="dialog">${icon('help',15)} ${t('도움말')}</button><button id="settings-execution" class="secondary-button" type="button">${icon('external',15)} ${t('실행과 앱 전달')}</button><button id="settings-about" class="secondary-button" type="button" aria-haspopup="dialog">${icon('info',15)} About</button></div><div class="setting-row"><div><strong>${t('기기 간 동기화')}</strong><p>${t('문서·주석·북마크·읽기 위치·이력을 주고받고, 앱 설정도 선택해 맞춥니다. 휴지통은 제외합니다.')}</p></div><button id="settings-sync" class="secondary-button">${t('연결')}</button></div><p class="local-only-note">${icon('check',15)} ${t('문서·주석·설정은 기기에 저장합니다. 기기 간 동기화는 연결할 때만 암호화해 전송합니다.')}</p><div class="setting-row"><div><strong>${t('AI 검색')}</strong><p>${t('선택한 글을 보낼 LLM을 등록하고 사용할 것을 체크합니다.')}</p></div><button id="settings-ai-search" class="secondary-button">${t('관리')}</button></div><div class="setting-row"><div><strong>${t('데이터 폴더')}</strong><p id="settings-folder-status">${esc(folderStatusText())}</p></div><button id="settings-folder" class="secondary-button">${folder||usingIOSAppStorage()?t('관리'):t('폴더 연결')}</button></div>${dataFolderGuide()}<div class="setting-row"><div><strong>언어 · Language</strong><p>${t('메뉴와 도움말의 언어입니다. 바꾸면 앱을 다시 엽니다.')}</p></div><select id="settings-language" aria-label="언어 · Language">${LANGUAGES.map(entry=>`<option value="${entry.id}">${esc(entry.id==='auto'?entry.label+' · '+entry.native:entry.label)}</option>`).join('')}</select></div><div class="setting-row"><div><strong>${t('화면 테마')}</strong><p>${t('서재와 도구의 밝기를 선택하세요.')}</p></div><select id="appearance"><option value="light">${t('밝게')}</option><option value="dark">${t('어둡게')}</option><option value="system">${t('시스템')}</option></select></div><div class="setting-row"><div><strong>${t('디자인 테마')}</strong><p id="settings-design-theme-summary"><span class="theme-inline-dots" aria-hidden="true"><i style="background:var(--bg)"></i><i style="background:var(--surface)"></i><i style="background:var(--green)"></i></span>${t('{theme} · 80종 테마와 질감·모서리·글꼴 조합',{theme:esc(describeDesignTheme(preferences.designTheme))})}</p></div><button id="settings-design-theme" class="secondary-button" type="button" aria-haspopup="dialog">${t('테마 선택')}</button></div><div class="setting-row"><div><strong>${t('UI 글자 크기')}</strong><p>${t('화면 전체와 사이드바·서재·도구의 글자 크기를 조절합니다.')}</p></div><button id="settings-ui-font" type="button" class="secondary-button" aria-haspopup="dialog">${t('크기 조절')}</button></div><details class="settings-backup"><summary>${t('이전 설정 JSON 파일 사용 (선택 사항)')}</summary><p class="dialog-description small">${t('데이터 폴더를 연결했다면 설정 파일을 따로 저장하거나 불러올 필요가 없습니다. 예전에 저장한 설정 JSON을 옮길 때만 사용하세요.')}</p><p id="settings-file-name" class="settings-file-name">${settingsFileHandle?esc(settingsFileHandle.name):t('연결한 설정 파일이 없습니다.')}</p><div class="settings-file-actions"><button id="settings-save" class="secondary-button">${icon('save',15)} ${t('설정 파일 저장')}</button><button id="settings-load" class="secondary-button">${icon('folder',15)} ${t('설정 파일 불러오기')}</button><button id="settings-reload" class="secondary-button" ${settingsFileHandle?'':'disabled'}>${icon('reload',15)} ${t('다시 불러오기')}</button></div></details><p class="dialog-description small">${usingIOSAppStorage()?t('웹사이트 데이터를 지우면 이 앱의 내부 보관함도 함께 지워집니다. 지우기 전에 다른 기기에 동기화한 서재나 파일 앱에 내보낸 문서를 확인하세요.'):t('브라우저 데이터를 지운 뒤에는 연결하던 전용 폴더를 다시 선택해 복원할 수 있습니다. 기기를 바꾸거나 폴더를 잃을 때를 대비해 전용 폴더 전체를 다른 저장장치에도 복사하세요.')}</p>`,()=>{
    $('#settings-help').onclick=helpDialog;$('#settings-execution').onclick=()=>{$('#dialog').close();activate('execution');$('#execution h1').focus({preventScroll:true});};$('#settings-about').onclick=aboutDialog;
    $('#settings-sync').onclick=deviceSyncDialog;$('#settings-ai-search').onclick=aiSearchDialog;
    $('#settings-folder').onclick=safely(()=>chooseFolder({onConnected:settingsDialog}));
    $('#settings-language').value=languageChoice();
    $('#settings-language').onchange=safely(async event=>{
      // Changing the language reloads the app once saves are on disk.
      setLanguageChoice(event.target.value);
      for(const tab of tabs)await tab.queue?.flush?.();
      try{await dataFolder?.flush();}catch{/* The reload keeps unsaved work in the app's storage. */}
      location.reload();
    });
    $('#appearance').value=preferences.theme; $('#appearance').onchange=safely(e=>changePreferences({theme:e.target.value}));
    $('#settings-design-theme').onclick=()=>designThemeDialog();
    $('#settings-ui-font').onclick=()=>openUIFontPanel({modal,settings:()=>preferences.uiFontSizes,preview:displayUIFonts,save:safely(sizes=>changePreferences({uiFontSizes:sizes})),onBack:()=>{settingsDialog();$('#settings-ui-font').focus();}});
    $('#settings-save').onclick=safely(saveSettingsBackup);$('#settings-load').onclick=safely(importSettingsBackup);$('#settings-reload').onclick=safely(async()=>{await restoreSettings(settingsFileHandle);settingsDialog();});
  });
}
function displayUIFonts(sizes) {
  const css = uiFontStyle(sizes);
  if (css === currentUIFontStyle) return;
  currentUIFontStyle = css;
  document.documentElement.toggleAttribute('data-custom-ui-fonts',!!css);
  applyUIFontStyle(document,css);
  for (const tab of tabs) if (tab.reader?.doc) applyUIFontStyle(tab.reader.doc,css);
}
function applyTheme(theme=preferences.theme,designTheme=preferences.designTheme) { displayUIFonts(preferences.uiFontSizes);const resolved=applyDesignThemeToDocument(document,currentBrightness(theme),designTheme);ensureBundledThemeFont(resolved.usesBundledFont);stopAppSidebarResize();applyAppSidebarWidth();for(const tab of tabs){if(tab.reader?.documentSidebarUI)styleNativeSidebar(tab.reader.documentSidebarUI);if(tab.reader&&$('#sidebar').annotationReader===tab.reader)youtubeOutlineStyle($('#sidebar'),tab.reader);tab.reader?.syncSourceThemeControls?.();tab.reader?.updateReadingControls?.();} }
function applyToolbarPosition(){const bar=$('#toolbar'),p=preferences.toolbarPosition;if(!p){bar.style.left='50%';bar.style.top='';bar.style.bottom='';bar.style.transform='';return;}bar.style.transform='none';bar.style.bottom='auto';bar.style.left=(8+p.x*Math.max(0,innerWidth-bar.offsetWidth-16))+'px';bar.style.top=(8+p.y*Math.max(0,innerHeight-bar.offsetHeight-42))+'px';}
function changePreferences(patch){
  const nextDesignTheme=patch.designTheme?{...preferences.designTheme,...patch.designTheme}:preferences.designTheme;
  preferences=storePreferences({...preferences,...patch,designTheme:nextDesignTheme,annotation:{...preferences.annotation,...patch.annotation}},localStorage);
  dataFolder?.schedule({settingsOnly:true});applyTheme(preferences.theme,preferences.designTheme);
  $('#library-sort').value=preferences.librarySort+':'+preferences.librarySortDirection;
  for(const tab of tabs)if(tab.reader)Object.assign(tab.reader,preferences.annotation);
  applyToolbarPosition();renderLibrary();
  if(reader()){
    updateToolbarState();
    if(patch.annotation && ('paletteId' in patch.annotation || 'highlightColorNames' in patch.annotation)) refreshAnnotationFilters();
  }
}
function reloadStoredPreferences() {
  const previous = preferences.annotation;
  preferences = loadPreferences(localStorage);
  $('#dialog .ui-font-panel')?.dispatchEvent(new Event('ui-fonts-restored'));
  const current = preferences.annotation, r = reader();
  if (!r) return;
  const changedPreset = previous.paletteId !== current.paletteId;
  if (!changedPreset && JSON.stringify(previous.highlightColorNames[previous.paletteId]) === JSON.stringify(current.highlightColorNames[current.paletteId])) return;
  refreshAnnotationFilters();
  if (popoverName === 'palette' && (changedPreset || !$('#highlight-color-names')?.open)) renderPalettePopoverContent(r);
}
async function restoreSettings(input){
  if(input?.kind==='file'&&input.queryPermission){const options={mode:'read'};if(await input.queryPermission(options)!=='granted'&&await input.requestPermission(options)!=='granted')throw new Error(t('설정 파일 읽기 권한이 필요합니다. 파일을 다시 선택해주세요.'));}
  const backup=await readSettingsFile(input);changePreferences(backup.preferences);settingsFolderHint=backup.folderName;await setSetting('settings-folder-hint',settingsFolderHint);
  if(input?.kind==='file'){settingsFileHandle=input;await setSetting('settings-file',input);}else{settingsFileHandle=null;await setSetting('settings-file',null);}
  toast(t('설정을 불러와 적용했습니다.')+(settingsFolderHint&&!folder?t(' 저장 폴더는 다시 연결해주세요.'):''));
}
async function importSettingsBackup(){
  if(openPicker()){try{const [handle]=await window.showOpenFilePicker({types:[{description:t('LibreMemo 설정'),accept:{'application/json':['.json']}}]});await restoreSettings(handle);settingsDialog();return;}catch(error){if(!['SecurityError','NotSupportedError'].includes(error.name))throw error;}}
  $('#settings-file-input').click();
}
async function saveSettingsBackup(){
  const json=serializeSettings(preferences,folder?.name||settingsFolderHint);
  if(savePicker()){try{const handle=await window.showSaveFilePicker({suggestedName:settingsFileHandle?.name||'LibreMemo-settings.json',types:[{description:t('LibreMemo 설정'),accept:{'application/json':['.json']}}]});const writer=await handle.createWritable();try{await writer.write(json);await writer.close();}catch(error){await writer.abort().catch(()=>{});throw error;}settingsFileHandle=handle;await setSetting('settings-file',handle);settingsDialog();toast(t('설정을 로컬 파일로 저장했습니다.'));return;}catch(error){if(!['SecurityError','NotSupportedError'].includes(error.name))throw error;}}
  download(json,'LibreMemo-settings.json','application/json;charset=utf-8');toast(t('설정 JSON 파일을 저장했습니다. 「설정 파일 불러오기」로 다시 열 수 있어요.'));
}
function cacheLibraryDocument(record) {
  records=records.filter(item=>item.id!==record.id);trashRecords=trashRecords.filter(item=>item.id!==record.id);
  if(record.trashedAt)trashRecords.push(record);else records.push(record);
}
async function refreshLibrary() {
  clearTimeout(libraryReloadTimer);libraryRefresh++;
  if(!libraryRead)libraryRead=(async()=>{
    let refresh,snapshot;
    do{refresh=libraryRefresh;snapshot=await readLibrary();}while(refresh!==libraryRefresh);
    trashRecords=snapshot.documents.filter(record=>record.trashedAt);records=trashRecords.length?snapshot.documents.filter(record=>!record.trashedAt):snapshot.documents;libraryFolders=validateFolders(snapshot.folders);
    if(libraryFolderId&&!libraryFolders.some(f=>f.id===libraryFolderId))libraryFolderId='';renderLibrary();
  })().finally(()=>{libraryRead=null;});
  return libraryRead;
}
// Cached local pictures fill the shared 16:9 card; format tiles cover empty or
// unsupported content while visible cards prepare their preview in the background.
const THUMB_KINDS={video:[t('영상'),'#cc0000','youtube'],pdf:['PDF','#c2410c','file'],image:[t('이미지'),'#2563eb','file'],subtitle:[t('자막'),'#7c3aed','subtitles'],word:[t('문서'),'#1d4ed8','file'],hangul:[t('한글'),'#0e7490','file'],sheet:[t('표'),'#15803d','grid'],slides:[t('슬라이드'),'#b45309','file'],ebook:[t('전자책'),'#a16207','library'],djvu:['DjVu','#6b7280','file'],markdown:['MD','#334155','text'],text:['TXT','#475569','text'],web:[t('웹'),'#0f766e','globe']};
function thumbKind(record){
  if(record.metadata?.youtube)return 'video';
  if(isPDFDocument(record.metadata))return 'pdf';
  const name=String(record.name||'').toLowerCase(),ext=name.endsWith('.fb2.zip')?'fb2.zip':name.match(/\.([a-z0-9]+)$/)?.[1]||'';
  if(IMAGE_EXTENSIONS.includes(ext))return 'image';
  return THUMB_KINDS[OFFICE_FORMATS[ext]]?OFFICE_FORMATS[ext]:'web';
}
function cardThumb(record){
  const kind=thumbKind(record),[label,color,glyph]=THUMB_KINDS[kind],cached=cardPreviewQueue?.cache.get(record.id),picture=savedCardPicture(record)||(cached?.key===cardPreviewKey(record)?cached.image:'');
  if(picture)return `<span class="card-thumb card-thumb-picture" aria-hidden="true"><img src="${esc(picture)}" alt="" loading="lazy" decoding="async">${kind==='video'?`<span class="card-thumb-play">${icon('play',13)}</span>`:''}</span>`;
  return `<span class="card-thumb" style="--thumb:${color}" aria-hidden="true">${icon(glyph,26)}<b>${esc(label)}</b></span>`;
}
function renderLibrary() {
  indexLibraryFolders();
  if(activeId!=='library')return;
  const filter=$('#library-filter').value.toLocaleLowerCase(),[sort,direction]=libraryTrash?trashSort.split(':'):[preferences.librarySort,preferences.librarySortDirection];
  if(libraryTrash)trashIndex.update(trashRecords,libraryFolders,folder?.name||t('전용 폴더'));
  const result=(libraryTrash?trashIndex:libraryIndex).select({filter,folderId:libraryFolderId,sort,direction,allFolders:libraryTrash}),{documents:shown,folders:shownFolders}=result;
  const dateField=sort==='created'?'created':sort==='trashedAt'?'trashedAt':'modified',dateLabel=dateField==='created'?t('저장일'):dateField==='trashedAt'?t('삭제일'):t('수정일');
  const sortControl=$('#library-sort');
  if(libraryTrash&&!$('[data-trash-sort]',sortControl))sortControl.insertAdjacentHTML('afterbegin',`<option value="trashedAt:desc" data-trash-sort>${t('삭제일 · 최신순')}</option><option value="trashedAt:asc" data-trash-sort>${t('삭제일 · 오래된순')}</option>`);
  if(!libraryTrash)$$('[data-trash-sort]',sortControl).forEach(option=>option.remove());sortControl.value=sort+':'+direction;
  const heading=$('#library .library-heading h2');let headingText=heading.firstChild;
  if(headingText?.nodeType!==3){headingText=document.createTextNode('');heading.prepend(headingText);}
  headingText.nodeValue=(libraryTrash?t('휴지통'):t('내 서재'))+' ';
  $('#library-trash').innerHTML=icon('trash',15)+'<span>'+t('휴지통')+'</span><small>'+trashRecords.length+'</small>';
  $('#library-trash').setAttribute('aria-pressed',String(libraryTrash));$('#library-trash').title=libraryTrash?t('내 서재로 돌아가기'):t('휴지통 · {n}개',{n:trashRecords.length});$('#library-trash').setAttribute('aria-label',$('#library-trash').title);
  $('#library-empty-trash').hidden=!libraryTrash;$('#library-empty-trash').disabled=!trashRecords.length;
  $('#library-trash-info').hidden=!libraryTrash;
  const grid=$('#document-grid');grid.dataset.view=preferences.libraryView;
  $$('[data-library-view]').forEach(button=>{const active=button.dataset.libraryView===preferences.libraryView;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});
  // A temporary empty cache does not mean the connected folder is empty.
  // Keep the hint hidden until permission, restoration and the library read finish.
  $('#document-count').textContent=libraryTrash?trashRecords.length:records.length; $('#empty-library').hidden=document.documentElement.dataset.storageSetup!=='ready'||shown.length+shownFolders.length>0;
  $('#empty-library h3').textContent=filter?t('검색 결과가 없습니다.'):libraryTrash?t('휴지통이 비어 있습니다.'):libraryFolderId?t('이 폴더는 비어 있습니다.'):records.length||libraryFolders.length?t('이 위치에는 문서가 없습니다.'):t('첫 문서를 보관해보세요.');
  $('#empty-library p').innerHTML=filter?t('다른 제목·파일명·폴더 이름으로 찾아보세요.'):libraryTrash?t('내 서재에서 삭제한 문서는 이곳에서 복원할 수 있습니다.'):libraryFolderId||records.length||libraryFolders.length?t('파일을 가져오거나 문서 메뉴의 「폴더로 이동」을 사용하세요.'):t('문서·전자책·이미지·자막을 가져오거나 글을 붙여넣어<br>이곳에서 계속 읽고 메모할 수 있어요.');
  $('#open-example').hidden=libraryTrash||!!records.length||!!filter;
  $('#empty-icon').innerHTML=icon(libraryTrash?'trash':'file');
  // A theme/tool change or a repeated input event must not rebuild identical cards.
  if(libraryGridState!==result){
  const renderFolderCard=item=>{
    const name=esc(item.name),starred=!!item.starredAt,starLabel=starred?t('별표 해제'):t('별표 추가');
    return `<article class="library-folder-card${starred?' is-starred':''}" data-library-item="folder" data-library-id="${item.id}" data-folder-target="${item.id}" draggable="true"><button class="library-folder-open" data-library-folder="${item.id}" title="${esc(libraryPathLabel(item.id))}">${icon('folder',22)}<span><strong>${name}</strong><small>${t('{n}개 문서',{n:folderDocumentCount(item.id)})} · ${t('{n}개 하위 폴더',{n:libraryFolderChildren.get(item.id)?.length||0})}</small></span></button><button class="icon-button card-star${starred?' active':''}" type="button" data-folder-star="${item.id}" aria-pressed="${starred}" aria-label="${t('{name} 폴더 {action}',{name,action:starLabel})}" title="${starLabel}">${icon(starred?'star-filled':'star',15)}</button><button class="icon-button card-menu" data-folder-menu="${item.id}" aria-label="${t('{name} 폴더 메뉴',{name})}">${icon('more',17)}</button></article>`;
  };
  const renderDocumentCard=record=>{
    const count=record.metadata?.annotations?.length||0,bookmarkCount=record.metadata?.bookmarks?.length||0;const progress=record.metadata?.view?.scrollTop||0;
    const host=esc(displayHost(record.source)), title=esc(record.title), originalName=record.metadata?.youtube?esc(record.metadata.youtube.channel||''):typeof record.name==='string'?esc(record.name):'', size=record.byteSize?formatBytes(record.byteSize):'HTML';
    const date=formatDate(record[dateField]),dateTitle=esc(dateLabel+': '+formatDate(record[dateField],true));
    const timestamp=new Date(record[dateField]),time=String(timestamp.getHours()).padStart(2,'0')+':'+String(timestamp.getMinutes()).padStart(2,'0');
    // Both layouts share one title/source. A decorative preview used to repeat
    // them above the details, and list mode kept a third hidden copy.
    const place=esc(libraryPathLabel(record.folderId||'')),progressLabel=libraryTrash||filter?place:progress?t('이어서 읽기'):t('새 문서');
    const starred=!libraryTrash&&!!record.starredAt,starLabel=starred?t('별표 해제'):t('별표 추가');
    return `<article class="document-card${starred?' is-starred':''}" data-record="${record.id}" ${libraryTrash?'':`data-library-item="document" data-library-id="${record.id}"`} draggable="${!libraryTrash}"><button class="card-open" ${libraryTrash?'data-trash-menu':'data-open'}="${record.id}" ${libraryTrash?`aria-label="${t('{title} 복원 또는 영구 삭제',{title})}"`:''}>${cardThumb(record)}<div class="card-details"><span class="list-file-icon" aria-hidden="true">${icon(libraryTrash?'trash':'file',16)}</span><div class="library-title"><h3 class="list-title" title="${title}">${title}</h3>${originalName?`<span class="list-filename" title="${originalName}">${originalName}</span>`:''}</div><p class="card-source"><span class="list-host" title="${host}">${host}</span><span class="list-date" title="${dateTitle}" aria-label="${dateTitle}">${date}<span class="card-time"> ${time}</span></span></p><div class="card-meta"><span class="list-mark-counts"><span class="list-annotations" title="${t('주석 {n}개',{n:count})}" aria-label="${t('주석 {n}개',{n:count})}">${icon('highlight',13)} <span>${count}</span></span><span class="list-bookmarks" title="${t('북마크 {n}개',{n:bookmarkCount})}" aria-label="${t('북마크 {n}개',{n:bookmarkCount})}">${icon('bookmark',13)} <span>${bookmarkCount}</span></span></span><span class="list-size">${size}</span><span class="list-progress" title="${progressLabel}">${progressLabel} ${icon(libraryTrash?'undo':'forward',13)}</span></div></div></button>${libraryTrash?'':`<button class="card-star icon-button${starred?' active':''}" type="button" data-card-star="${record.id}" aria-pressed="${starred}" aria-label="${t('{title} {action}',{title,action:starLabel})}" title="${starLabel}">${icon(starred?'star-filled':'star',15)}</button>`}<button class="card-menu icon-button" ${libraryTrash?'data-trash-menu':'data-card-menu'}="${record.id}" aria-label="${libraryTrash?t('{title} 휴지통 메뉴',{title}):t('{title} 문서 메뉴',{title})}">${icon('more',17)}</button></article>`;
  };
  const ordered=result.items||[...shownFolders.map(item=>({kind:'folder',item})),...shown.map(item=>({kind:'document',item}))];
  grid.innerHTML=ordered.map(entry=>entry.kind==='folder'?renderFolderCard(entry.item):renderDocumentCard(entry.item)).join('');
  libraryGridState=result;
  }
  renderLibraryFolders();
  observeCardPreviews(result);
  if(activeId==='library')$('#status-left').textContent=libraryTrash?t('휴지통 {n}개의 문서 · 복원 가능',{n:trashRecords.length}):t('{n}개의 문서 · {place}',{n:records.length,place:folder?t('{name} 자동 저장',{name:folder.name}):t('이 기기에 보관')});
  renderFolderState();
}
let cardPreviewQueue,cardPreviewObserver,cardPreviewState;
const cardPreviewNodes=new Map();
function pauseCardPreviews(){cardPreviewQueue?.pause();cardPreviewObserver?.disconnect();cardPreviewNodes.clear();cardPreviewState=null;}
function observeCardPreviews(result){
  if(typeof IntersectionObserver!=='function')return;
  if(activeId!=='library'||preferences.libraryView!=='card'){pauseCardPreviews();return;}
  if(cardPreviewState===result)return;cardPreviewState=result;
  const current=(record,key)=>activeId==='library'&&preferences.libraryView==='card'&&cardPreviewNodes.has(record.id)&&cardPreviewKey((libraryTrash?trashRecords:records).find(item=>item.id===record.id)||{})===key;
  cardPreviewQueue??=new CardPreviewQueue({
    load:getDocumentPreview,read:getSetting,write:setSetting,current,
    generate:async(record,options)=>(await import('./thumbnails.js')).recordThumbnail(record,options),
    publish:(record,picture)=>{
      if(!current(record,cardPreviewKey(record)))return;
      const node=cardPreviewNodes.get(record.id),img=document.createElement('img');img.alt='';img.loading='lazy';img.decoding='async';img.src=picture;
      node.classList.add('card-thumb-picture');node.replaceChildren(img);
      if(record.metadata?.youtube){const play=document.createElement('span');play.className='card-thumb-play';play.innerHTML=icon('play',13);node.append(play);}
    },
  });
  cardPreviewObserver??=new IntersectionObserver(entries=>{
    for(const entry of entries){const id=entry.target.closest('[data-record]')?.dataset.record,record=(libraryTrash?trashRecords:records).find(item=>item.id===id);if(!record||cardPreviewNodes.get(id)!==entry.target)continue;if(entry.isIntersecting)cardPreviewQueue.request(record);else cardPreviewQueue.cancel(id);}
  },{root:$('#library'),rootMargin:'80px 0px'});
  cardPreviewObserver.disconnect();cardPreviewNodes.clear();cardPreviewQueue.resume();
  for(const node of $$('#document-grid .card-thumb')){
    const id=node.closest('[data-record]').dataset.record;cardPreviewNodes.set(id,node);
    cardPreviewObserver.observe(node);
  }
}
function indexLibraryFolders() {
  if(!libraryIndex.update(records,libraryFolders,folder?.name||t('전용 폴더')))return;
  libraryFolderById=libraryIndex.byId;libraryFolderChildren=libraryIndex.children;libraryFolderCounts=libraryIndex.counts;libraryIndexVersion++;
}
function folderDocumentCount(id){return libraryFolderCounts.get(id)||0;}
function libraryPathLabel(id) {
  return libraryIndex.label(id);
}
function navigateLibraryFolder(id) {
  if(id&&!libraryFolderById.has(id))throw Error(t('폴더가 변경되었습니다. 다시 선택해주세요.'));
  libraryTrash=false;libraryFolderId=id;$('#library-filter').value='';for(const item of folderPath(libraryFolders,id,libraryFolderById))libraryCollapsed.delete(item.id);libraryTreeVersion++;renderLibrary();
}
function toggleLibraryTrash(){libraryTrash=!libraryTrash;$('#library-filter').value='';libraryTreeVersion++;renderLibrary();}
function renderLibraryFolders() {
  const state=JSON.stringify([libraryIndexVersion,libraryFolderId,libraryTreeVersion,!!$('#library-filter').value,libraryTrash]);
  if(libraryTreeState===state)return;libraryTreeState=state;
  const path=folderPath(libraryFolders,libraryFolderId,libraryFolderById),root=folder?.name||t('전용 폴더');
  $('#library-folder-up').innerHTML=icon('back',16);$('#library-folder-up').disabled=!libraryTrash&&!libraryFolderId;$('#library-folder-up').title=libraryTrash?t('내 서재로 돌아가기'):t('상위 폴더');$('#library-folder-up').setAttribute('aria-label',$('#library-folder-up').title);
  $('#library-folder-help').innerHTML=icon('info',15);
  $('#library-new-folder').innerHTML=icon('folder',15)+'<span>'+t('새 폴더')+'</span>';
  $('#library-new-folder').hidden=libraryTrash;$('#library-folder-help').hidden=libraryTrash;
  $('#library-breadcrumbs').innerHTML=[{id:'',name:root},...path].map(item=>`<button type="button" data-library-folder="${item.id}" data-folder-target="${item.id}" title="${esc(libraryPathLabel(item.id))}" ${item.id===libraryFolderId?'aria-current="page"':''}>${item.id?'':icon('folder',15)}<span>${esc(item.name)}</span></button>`).join('<span class="breadcrumb-divider" aria-hidden="true">/</span>');
  if(libraryTrash)$('#library-breadcrumbs').innerHTML='<span class="library-trash-location">'+t('휴지통')+'</span>';
  const tree=$('#library-folder-tree');tree.hidden=libraryTrash||!libraryFolders.length;$('#library-layout').classList.toggle('has-folders',!libraryTrash&&!!libraryFolders.length);$('#library-search-scope').hidden=libraryTrash||!$('#library-filter').value;
  const branch=(id,depth)=> (libraryFolderChildren.get(id)||[]).map(item=>{
    const children=libraryFolderChildren.get(item.id)?.length,collapsed=libraryCollapsed.has(item.id);
    return `<div class="library-tree-row ${item.id===libraryFolderId?'active':''}" style="--folder-depth:${depth}" data-folder-target="${item.id}">${children?`<button class="library-tree-toggle" type="button" data-folder-toggle="${item.id}" aria-label="${collapsed?t('{name} 펼치기',{name:esc(item.name)}):t('{name} 접기',{name:esc(item.name)})}" aria-expanded="${!collapsed}">${icon(collapsed?'forward':'down',12)}</button>`:'<span class="library-tree-spacer"></span>'}<button class="library-tree-open" type="button" data-library-folder="${item.id}" title="${esc(libraryPathLabel(item.id))}">${icon('folder',14)}<span>${esc(item.name)}</span><small>${folderDocumentCount(item.id)}</small></button></div>${!collapsed?branch(item.id,depth+1):''}`;
  }).join('');
  tree.innerHTML=`<div class="library-tree-root ${libraryFolderId?'':'active'}" data-folder-target=""><button class="library-tree-open" type="button" data-library-folder="" title="${t('{name} · 최상위 폴더(root)',{name:esc(root)})}">${icon('folder',15)}<span>${esc(root)}</span><small>root</small></button></div>${branch('',0)}`;
}
async function changeLibraryFolder(change) {
  await updateLibraryFolders((folders,documents)=>editLibraryFolders(folders,documents,change));
  await refreshLibrary();
  try{await dataFolder?.flush();}catch(error){showError(error);return;}
  toast(folder?t('폴더와 문서 위치를 전용 폴더에 저장했습니다.'):t('서재에 저장했습니다. 데이터 폴더를 연결하면 폴더 구조도 함께 보관됩니다.'));
}
let starQueue=Promise.resolve();
function runStarChange(task){starQueue=starQueue.then(task,task);return starQueue;}
function toggleDocumentStar(id) {
  return runStarChange(async()=>{
    const current=records.find(r=>r.id===id);if(!current||current.trashedAt)return;
    const starredAt=current.starredAt?null:nextStarredAt(records,libraryFolders);
    const saved=await putDocumentStar(id,starredAt);
    const openTab=tabs.find(tab=>tab.record?.id===id);
    if(openTab?.record){if(saved.starredAt)openTab.record.starredAt=saved.starredAt;else delete openTab.record.starredAt;}
    cacheLibraryDocument(saved);
    renderLibrary();
    void dataFolder?.flush().catch(showError);
  });
}
function toggleFolderStar(id) {
  return runStarChange(async()=>{
    const current=libraryFolderById.get(id);if(!current)return;
    const starredAt=current.starredAt?null:nextStarredAt(records,libraryFolders);
    await updateLibraryFolders((folders,documents)=>editLibraryFolders(folders,documents,{type:'star',id,starredAt}));
    await refreshLibrary();
    void dataFolder?.flush().catch(showError);
  });
}
function libraryFolderNameDialog(item=null) {
  const parentId=libraryFolderId;
  modal(`<form id="library-folder-form"><div class="dialog-heading"><h2>${item?t('폴더 이름 변경'):t('새 폴더')}</h2><button class="icon-button" type="button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><p class="dialog-description small">${t('위치: {path}',{path:esc(libraryPathLabel(item?item.parentId:parentId))})}</p><label class="paste-label" for="library-folder-name">${t('폴더 이름')}</label><input id="library-folder-name" class="paste-title" maxlength="100" required value="${esc(item?.name||'')}" autocomplete="off"><p class="dialog-description small">${t('전용 폴더 아래에 실제 하위 폴더를 만듭니다. 같은 위치의 이름은 겹칠 수 없습니다.')}</p><p id="library-folder-error" class="folder-form-error" role="alert"></p><div class="dialog-actions"><button type="button" class="secondary-button" data-dialog-close>${t('취소')}</button><button id="library-folder-save" class="primary-button" type="submit">${item?t('변경'):t('만들기')}</button></div></form>`,dialog=>{
    $('#library-folder-form').onsubmit=safely(async event=>{event.preventDefault();const button=$('#library-folder-save');if(button.disabled)return;button.disabled=true;
      try{await changeLibraryFolder(item?{type:'rename',id:item.id,name:$('#library-folder-name').value}:{type:'create',id:uid(),parentId,name:$('#library-folder-name').value});dialog.close();}
      catch(error){$('#library-folder-error').textContent=error.message;}finally{button.disabled=false;}
    });requestAnimationFrame(()=>{$('#library-folder-name').focus();$('#library-folder-name').select?.();});
  });
}
function libraryFolderMenu(id) {
  const item=libraryFolderById.get(id);if(!item)return;
  const occupied=(libraryFolderChildren.get(id)?.length||0)||records.some(r=>r.folderId===id),starred=!!item.starredAt;
  modal(`<div class="dialog-heading"><h2>${esc(item.name)}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><p class="dialog-description small">${esc(libraryPathLabel(id))}</p><div class="document-actions"><button id="folder-menu-open" class="menu-button">${icon('folder')} ${t('폴더 열기')}</button><button id="folder-menu-star" class="menu-button${starred?' starred':''}">${icon(starred?'star-filled':'star')} ${starred?t('별표 해제'):t('별표 추가')}</button><button id="folder-menu-rename" class="menu-button">${icon('pen')} ${t('이름 변경')}</button><button id="folder-menu-move" class="menu-button">${icon('forward')} ${t('다른 폴더로 이동')}</button><button id="folder-menu-delete" class="menu-button danger" ${occupied?'disabled':''} title="${occupied?t('문서와 하위 폴더를 먼저 옮기세요.'):t('비어 있는 폴더 삭제')}">${icon('trash')} ${t('빈 폴더 삭제')}</button></div><p class="dialog-description small">${t('비어 있는 폴더만 삭제할 수 있습니다. 앱에 등록되지 않은 외부 파일은 이동·삭제하지 않습니다.')}</p>`,dialog=>{
    $('#folder-menu-open').onclick=()=>{dialog.close();navigateLibraryFolder(id);};$('#folder-menu-star').onclick=safely(async()=>{dialog.close();await toggleFolderStar(id);});$('#folder-menu-rename').onclick=()=>libraryFolderNameDialog(item);$('#folder-menu-move').onclick=()=>libraryMoveDialog('folder',item);
    $('#folder-menu-delete').onclick=safely(async()=>{if(!await confirmDialog(t('빈 폴더를 삭제할까요?'),t('{path} · 문서와 주석은 삭제하지 않습니다.',{path:libraryPathLabel(id)}),t('삭제')))return;await changeLibraryFolder({type:'delete',id});});
  });
}
function libraryMoveDialog(type,item) {
  const forbidden=type==='folder'?folderDescendants(libraryFolders,item.id):new Set(),current=type==='folder'?item.parentId:item.folderId||'';
  const destinations=[{id:'',label:libraryPathLabel('')+' (root)'},...libraryFolders.map(f=>({id:f.id,label:libraryPathLabel(f.id)})).sort((a,b)=>a.label.localeCompare(b.label,'ko'))].filter(f=>!forbidden.has(f.id));
  const available=destinations.some(f=>f.id!==current),initial=destinations.find(f=>f.id!==current)?.id;
  modal(`<form id="library-move-form"><div class="dialog-heading"><h2>${type==='folder'?t('폴더 이동'):t('문서 이동')}</h2><button type="button" class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><p class="dialog-description"><strong>${esc(item.title||item.name)}</strong></p><p class="dialog-description small">${t('현재 위치: {path}',{path:esc(libraryPathLabel(current))})}</p><label class="paste-label" for="library-folder-destination">${t('옮길 폴더')}</label><select id="library-folder-destination" class="folder-destination">${destinations.map(f=>`<option value="${f.id}" ${f.id===current?'disabled':''} ${f.id===initial?'selected':''}>${esc(f.label)}</option>`).join('')}</select><p class="dialog-description small">${available?t('주석·북마크·읽기 위치·저장 이력은 그대로 유지합니다.'): t('이동할 수 있는 다른 폴더가 없습니다. 먼저 서재에서 새 폴더를 만드세요.')}</p><p id="library-move-error" class="folder-form-error" role="alert"></p><div class="dialog-actions"><button class="secondary-button" type="button" data-dialog-close>${t('취소')}</button><button id="library-move-save" class="primary-button" type="submit" ${available?'':'disabled'}>${t('이동')}</button></div></form>`,dialog=>{
    $('#library-move-form').onsubmit=safely(async event=>{event.preventDefault();const button=$('#library-move-save');if(button.disabled)return;button.disabled=true;
      try{const parentId=$('#library-folder-destination').value;await changeLibraryFolder(type==='folder'?{type:'move',id:item.id,parentId}:{type:'move-documents',ids:[item.id],parentId});dialog.close();}
      catch(error){$('#library-move-error').textContent=error.message;}finally{button.disabled=false;}
    });$('#library-folder-destination').focus();
  });
}
function bindLibraryFolderDrag() {
  const library=$('#library'),mime='application/x-htmlmemo-library-item';let dragged=null;
  library.addEventListener('click',safely(event=>{
    const button=event.target.closest('[data-card-star],[data-folder-star],[data-open],[data-card-menu],[data-trash-menu],[data-folder-menu],[data-library-folder],[data-folder-toggle]');if(!button)return;
    if(button.hasAttribute('data-card-star'))return toggleDocumentStar(button.dataset.cardStar);
    if(button.hasAttribute('data-folder-star'))return toggleFolderStar(button.dataset.folderStar);
    if(button.hasAttribute('data-trash-menu'))return trashDocumentMenu(trashRecords.find(r=>r.id===button.dataset.trashMenu));
    if(button.hasAttribute('data-open'))return openRecord(records.find(r=>r.id===button.dataset.open));
    if(button.hasAttribute('data-card-menu'))return documentMenu(records.find(r=>r.id===button.dataset.cardMenu));
    if(button.hasAttribute('data-folder-menu'))return libraryFolderMenu(button.dataset.folderMenu);
    if(button.hasAttribute('data-library-folder'))return navigateLibraryFolder(button.dataset.libraryFolder);
    const id=button.dataset.folderToggle;if(libraryCollapsed.has(id))libraryCollapsed.delete(id);else libraryCollapsed.add(id);libraryTreeVersion++;renderLibraryFolders();
  }));
  const clear=()=>$$('.folder-drop-target',library).forEach(el=>el.classList.remove('folder-drop-target'));
  library.addEventListener('dragstart',event=>{if(event.target?.closest?.('.card-star,.card-menu')){event.preventDefault();return;}const item=event.target.closest('[data-library-item]');if(!item)return;dragged={type:item.dataset.libraryItem,id:item.dataset.libraryId};event.dataTransfer.setData(mime,JSON.stringify(dragged));event.dataTransfer.effectAllowed='move';});
  library.addEventListener('dragover',event=>{const target=event.target.closest('[data-folder-target]');if(!target||!dragged||![...event.dataTransfer.types].includes(mime))return;
    if(dragged.type==='folder'&&folderDescendants(libraryFolders,dragged.id).has(target.dataset.folderTarget))return;
    event.preventDefault();event.dataTransfer.dropEffect='move';clear();target.classList.add('folder-drop-target');
  });
  library.addEventListener('dragleave',event=>{if(!library.contains(event.relatedTarget))clear();});library.addEventListener('dragend',()=>{dragged=null;clear();});
  library.addEventListener('drop',safely(async event=>{const target=event.target.closest('[data-folder-target]');if(!target||!dragged||![...event.dataTransfer.types].includes(mime))return;event.preventDefault();const item=dragged;dragged=null;clear();const parentId=target.dataset.folderTarget;
    await changeLibraryFolder(item.type==='folder'?{type:'move',id:item.id,parentId}:{type:'move-documents',ids:[item.id],parentId});
  }));
}
function renderTabs() {
  const container=$('#tabs'),nodes=new Map($$('[data-tab]',container).map(el=>[el.dataset.tab,el]));
  const focusId=tabs.some(tab=>tab.id===activeId)?activeId:tabs[0]?.id;
  for(const tab of tabs){
    let el=nodes.get(tab.id);
    if(!el){
      el=document.createElement('div');el.dataset.tab=tab.id;el.setAttribute('role','presentation');
      el.innerHTML=`<button class="tab-select" role="tab"><span class="tab-icon">${icon(tab.type==='document'?'file':'globe',15)}</span><span class="tab-title"></span><i class="tab-dirty" hidden></i></button><button class="tab-close" data-close="${tab.id}">${icon('close',13)}</button>`;
      $('.tab-select',el).onclick=safely(()=>selectTab(tab.id));
      $('[data-close]',el).onclick=safely(e=>{e.stopPropagation();return closeTab(tab.id);});container.append(el);
    }
    const selected=tab.id===activeId,button=$('.tab-select',el);
    el.className=`tab ${selected?'active':''} ${tab.type}`;el.title=tab.record?.name?tab.title+' · '+tab.record.name:tab.title;
    button.id='tab-'+tab.id;button.setAttribute('aria-selected',String(selected));button.setAttribute('aria-controls',tab.host.id);button.tabIndex=tab.id===focusId?0:-1;
    tab.host.setAttribute('role','tabpanel');tab.host.setAttribute('aria-labelledby',button.id);
    const title=$('.tab-title',el);if(title.textContent!==tab.title)title.textContent=tab.title;
    $('.tab-dirty',el).hidden=!tab.opening && !tab.queue?.editsPending;
    $('[data-close]',el).setAttribute('aria-label',t('{title} 탭 닫기',{title:tab.title}));
    $('[data-close]',el).title=t('{title} 탭 닫기',{title:tab.title});$('[data-close]',el).tabIndex=selected?0:-1;
    nodes.delete(tab.id);
  }
  for(const node of nodes.values())node.remove();
  container.hidden=tabs.length===0;
  // Reveal a changed selection, without snapping back when autosave reports.
  const layout=activeId+':'+tabs.map(tab=>tab.id).join(',');
  if(layout!==tabLayout){tabLayout=layout;requestAnimationFrame(revealActiveTab);}
  $('#library-tab').classList.toggle('active',activeId==='library');
  $('#library-tab').setAttribute('aria-current',activeId==='library'?'page':'false');
}
function revealActiveTab() {
  const container=$('#tabs'),tab=$('.tab.active',container);if(!tab||container.hidden)return;
  const bounds=container.getBoundingClientRect(),rect=tab.getBoundingClientRect();if(!bounds.width)return;
  if(rect.left<bounds.left)container.scrollLeft-=bounds.left-rect.left;
  else if(rect.right>bounds.right)container.scrollLeft+=rect.right-bounds.right;
}
function focusAddress() {
  $('.chrome').classList.add('address-editing');$('#address').focus();$('#address').select?.();
}
function bindTabs() {
  const container=$('#tabs');
  container.addEventListener('wheel',event=>{
    if(event.ctrlKey||event.metaKey||container.scrollWidth<=container.clientWidth||Math.abs(event.deltaX)>=Math.abs(event.deltaY))return;
    const unit=event.deltaMode===1?16:event.deltaMode===2?container.clientWidth:1,before=container.scrollLeft;
    container.scrollLeft+=event.deltaY*unit;
    if(container.scrollLeft!==before)event.preventDefault();
  },{passive:false});
  container.addEventListener('keydown',safely(async event=>{
    if(!event.target.matches('.tab-select'))return;
    const buttons=$$('.tab-select',$('#tabs')),index=buttons.indexOf(event.target);
    if(event.key==='Delete'){
      event.preventDefault();await closeTab(event.target.closest('[data-tab]').dataset.tab);
      ($('.tab.active .tab-select',$('#tabs'))||$('#library-tab')).focus();return;
    }
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;
    activate(buttons[next].closest('[data-tab]').dataset.tab);buttons[next].focus();
  }));
}
function activate(id) {
  const sameTab=id===activeId,sameSidebar=sameTab&&!$('#sidebar').hidden&&reader()&&$('#sidebar').annotationReader===reader();
  if(!sameTab){
    reader()?.documentSidebarUI?.cancelOutlineRename?.();
    reader()?.cancelDrawingGesture?.();reader()?.flushPosition();reader()?.stopSpeech();historyRequest++;
    const dialog=$('#dialog');if(dialog.open&&dialog.querySelector('[data-history-document]'))dialog.close();
  }
  if(readerFocused && !sameTab)void leaveReaderFocus();
  if(!sameSidebar){closePopover(); closeSidebar({remember:false,clearSearch:false});}
  $('.chrome').classList.remove('address-editing');activeId=id; $('#library').hidden=id!=='library';$('#execution').hidden=id!=='execution';$('#workspace').hidden=id==='library'||id==='execution';
  tabs.forEach(tab=>tab.host.hidden=tab.id!==id);renderTabs();updateChrome();
  tabs.forEach(tab=>tab.id===id?cancelTabSleep(tab):scheduleTabSleep(tab,sleepTab));
  if(active()?.asleep)safely(()=>wakeTab(active()))();
  if(reader()){if(!sameSidebar)renderToolbar();if(reader().documentSidebarUI?.isConnected&&!reader().tocStrip){reader().applyTocWidth(preferences.sidebarWidth*reader().sidebarUnit(),{persist:false,snapStrip:false});reader().syncAfterTocResize();}if(!sameSidebar)restoreSidebar();if(reader().dynamicDirty)reader().scheduleDynamicRefresh();}else $('#toolbar').hidden=true;
  if(id==='library')renderLibrary();else pauseCardPreviews();
  if(id==='execution'){$('#status-left').textContent=t('앱 설치 · URL 공유 · 모든 데이터는 이 기기에 저장');document.title=t('앱 설치 · URL 공유 · LibreMemo');syncStatusbarVisibility();}
}
async function selectTab(id) {
  const tab=tabs.find(tab=>tab.id===id);if(!tab)return;
  activate(id);
  if(tab.external)focusBrowserTab(tab);
}
function updateChrome() {
  const tab=active(); const local=tab?.type==='document';const execution=activeId==='execution';
  $('.chrome').dataset.page=local?'document':tab?'browser':activeId;
  if(!$('.chrome').classList.contains('address-editing'))$('#address').value=local?tab.record.name:tab?.url||'';
  $('#address-icon').innerHTML=icon(local?'file':'globe',15);$('#local-label').hidden=!local;
  setIconButton('#save-page',execution?'globe':local?'download':tab?.external?'folder':'save',execution?t('URL 복사'):local?t('내보내기'):tab?.external?t('Chrome에서 가져오기'):t('페이지 저장'),17);
  if(local){$('#save-page').title=t('내보내기 · 주석/북마크와 원문 함께, 주석/북마크만, 원문만, 발췌 노트 복사');$('#save-page').setAttribute('aria-description',t('원문과 주석/북마크를 HTML·PDF 파일로 내보내거나 표시한 글과 메모를 마크다운으로 복사합니다.'));}
  else $('#save-page').removeAttribute('aria-description');
  $('#save-page').disabled=execution?sharingApp:!tab||!!tab.capturing;
  if(local)saveStatus(tab); else if(tab){$('#status-left').textContent=tab.external?t('웹 탐색은 브라우저 탭 · 복사한 글과 저장한 HTML은 여기서 주석 달기'):tab.capturing?t('읽기용 사본을 준비하는 중…'):tab.readable?t('페이지 저장 → 주석 달기 · 추가 설치 없음'):t('앱 문서를 준비하는 중…');if(typeof syncStatusbarVisibility==='function')syncStatusbarVisibility();}
  document.title=tab?tab.title+' · LibreMemo':t('LibreMemo · 나만의 앱 서재');
}
function createHost(id,type) { const host=document.createElement('div');host.id='workspace-'+id;host.className='workspace-host '+type+'-host';host.hidden=true;$('#workspaces').append(host);return host; }
// A hidden long document is released entirely and reopened from storage on
// return; the tab keeps its place, position and undo steps.
async function sleepTab(tab) {
  if(!tabs.includes(tab)||tab.id===activeId||!canSleep(tab))return;
  await tab.queue.flush();await tab.checkpoints.flush({force:true});
  if(!tabs.includes(tab)||tab.id===activeId||!canSleep(tab))return;
  tab.youtube?.dispose();const history=tab.reader.history;tab.checkpoints.dispose();tab.reader.dispose();
  tabs[tabs.indexOf(tab)]={id:tab.id,type:'document',title:tab.title,record:{id:tab.record.id,name:tab.record.name},asleep:true,history,host:createHost(tab.id,'document')};
  renderTabs();
}
function wakeTab(tab) {
  return tab.waking ||= (async()=>{
    try{
      const record=await getDocument(tab.record.id);
      // The user may have moved on while storage answered; opening would pull them back.
      if(!tabs.includes(tab)||activeId!==tab.id)return tabs.find(t=>t.id===tab.id);
      if(!record||record.trashedAt){await closeTab(tab.id);throw Error(t('문서가 휴지통으로 이동했거나 삭제되었습니다. 서재를 다시 확인해주세요.'));}
      const position=tabs.indexOf(tab);tabs.splice(position,1);tab.host.remove();
      return await openRecord(record,null,{wake:{id:tab.id,position,history:tab.history}});
    }finally{tab.waking=null;}
  })();
}
async function openRecord(record, prepared = null, {deferReady = false, sourceIdentity = null, wake = null} = {}) {
  if(!record||record.trashedAt)throw Error(t('휴지통의 문서는 먼저 복원한 뒤 열어주세요.'));
  libraryTrash=false;
  const existing=tabs.find(tab=>tab.record?.id===record.id);if(existing){if(existing.closePromise){await existing.closePromise;return openRecord(record,prepared,{deferReady,sourceIdentity});}activate(existing.id);return existing.asleep?wakeTab(existing):existing;}
  if(!prepared && typeof record.html!=='string' && !record.file)record=await getDocument(record.id);
  if(!record||record.trashedAt)throw Error(t('문서가 휴지통으로 이동했거나 삭제되었습니다. 서재를 다시 확인해주세요.'));
  const opened=tabs.find(tab=>tab.record?.id===record.id);if(opened){if(opened.closePromise){await opened.closePromise;return openRecord(record,prepared,{deferReady,sourceIdentity});}activate(opened.id);return opened.asleep?wakeTab(opened):opened;}
  // The library already holds a prepared, sanitized snapshot. Reopening it
  // should parse it once in the iframe, not clone the entire book in DOMParser first.
  const parsed=prepared || (isPDFDocument(record.metadata)?preparePDF(record.file,{metadata:record.metadata,title:record.title}):record.file ? {file:record.file,metadata:structuredClone(record.metadata),nativeScroll:true,savedMetadata:true} : record.metadata ? (() => {
    const metadata = structuredClone(record.metadata);
    metadata.execution = {...(metadata.execution || {}), allowScripts: metadata.execution?.allowScripts===true};
    const html = typeof record.html === 'string'
      ? record.html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy\b[^>]*>/gi, `<meta http-equiv="Content-Security-Policy" content="${SCRIPT_CSP}">`)
      : record.html;
    return {html, metadata, nativeScroll: record.nativeScroll || metadata.execution?.allowScripts || record.byteSize >= 4 * 1024 * 1024, savedMetadata: true};
  })() : parseHTML(record.html,{title:record.title,source:record.source,allowScripts:true}));
  const tab={id:wake?.id||uid(),type:'document',title:record.title,opening:true,persisted:!prepared,record:{...record,nativeScroll:!!parsed.nativeScroll},host:null};tab.host=createHost(tab.id,'document');
  tab.queue=new SaveQueue(async()=>{
    await tab.reader.ready;
    // Early scrolling/edits must not save before the import identity is ready.
    if(sourceIdentity)await sourceIdentity;
    if (!tab.queue.editsPending) {
      const saved = await putDocumentView(tab.record.id, tab.reader.metadata.view, tab.record.syncEpoch);
      tab.record.metadata = saved.metadata;tab.record.folderId=saved.folderId||'';
      cacheLibraryDocument(saved);
      return;
    }
    const html=tab.record.html; const metadata=structuredClone(tab.reader.metadata);
    tab.record.html=html;tab.record.metadata=metadata;tab.record.title=metadata.title;tab.record.modified=Date.now();
    await saveDocumentHTML(tab.record, html, {revision:{mustExist:tab.persisted,checkpoint:!!tab.restoredFrom,...(tab.restoredFrom?{restoredFrom:tab.restoredFrom}:{})}});
    tab.persisted=true;
    tab.restoredFrom=null;
    const {html:body,file:sourceFile,originalFile,...summary}=tab.record;
    cacheLibraryDocument(summary);
    delete tab.record.html;delete tab.record.file;delete tab.record.originalFile;
  },()=>{if(activeId===tab.id)saveStatus(tab);renderTabs();renderFolderState();});
  tab.checkpoints=new AnnotationCheckpoints(async()=>{await tab.queue.flush();await checkpointAnnotations(tab.record.id);},()=>{if(activeId===tab.id)saveStatus(tab);});
  tabs.splice(wake?.position??tabs.length,0,tab);activate(tab.id);
  tab.reader=new Reader(tab.host,parsed,{
    sourceKey:record.contentKey||record.sourceIdentity?.digest||record.id,
    onChange:()=>{tab.queue.schedule();tab.checkpoints.schedule();tab.youtube?.renderNotes();if(activeId===tab.id){renderToolbar();if(['annotations','bookmarks','outline'].includes(sidebarMode))renderSidebar(sidebarMode);else updateSidebarCounts($('#sidebar'),tab.reader);tab.reader?.refreshDocumentSidebar();}},
    onVideoNote:note=>tab.youtube?.revealNote(note,true)||false,
    onAnnotationInput:()=>tab.checkpoints.activity(),
    onPosition:()=>{tab.queue.schedule({background:true});renderFolderState();},onSourceSettings:()=>{tab.queue.schedule({background:true});void tab.queue.flush().catch(showError);},onView:()=>{for(const panel of [$('#sidebar'),tab.reader?.doc?.querySelector?.('[data-htmlmemo-doc-sidebar-ui]')])if(panel&&panel.annotationReader===tab.reader)youtubeOutlineStyle(panel,tab.reader);if(activeId===tab.id){updateChrome();updateToolbarState();updateOutlineLocation($('#sidebar'),tab.reader);}},
    onPreferenceChange:()=>dataFolder?.schedule({settingsOnly:true}),
    onTextSelection:()=>{if(activeId===tab.id)showSelectionMenu(tab.reader);},
    onSelectionDismiss:()=>{if(popoverName==='selection'||popoverName.startsWith('tool-mode-'))closePopover();},
    onDismissSidebar:()=>{if(activeId===tab.id&&innerWidth<=760&&!$('#sidebar').hidden&&!document.documentElement.hasAttribute('data-app-sidebar-resizing')){closeSidebar();return true;}return false;},
    onLink:url=>safely(openBrowser)(url),onKey:handleKey,requestText:promptText,onError:showError,onNotice:message=>toast(message),
    onPaste:event=>handleImagePaste(event),onDrop:event=>handleFileDrop(event),
    onDocumentFocus:()=>{if(activeId===tab.id)void toggleReaderFocus();},
    onReadingAction:(action,button)=>{if(activeId===tab.id)toolAction(action,button);},
    onSidebarView:(mode,panel,documentReader)=>renderSidebar(mode,{panel,embedded:true,documentReader}),
    onSidebarCounts:(panel,documentReader)=>updateSidebarCounts(panel,documentReader),
    sidebarWidth:()=>preferences.sidebarWidth,
    uiFontStyle:()=>currentUIFontStyle,
    readingLayoutDefault:()=>preferences.readingLayout,
    onReadingLayoutDefault:layout=>changePreferences({readingLayout:layout}),
    viewerPresets:()=>preferences.viewerPresets,viewerDefaults:()=>preferences.viewerDefaults,
    onViewerPresets:patch=>changePreferences(patch),
    sidebarMaxWidth:()=>appSidebarMaxWidth(),
    onSidebarWidth:width=>{if(width!==preferences.sidebarWidth)saveAppSidebarWidth(width);},
    onSearchChange:documentReader=>updateSearchNavigation(documentReader),
    onSelect:id=>{if(activeId===tab.id)annotationDialog(tab,id);},
  });
  Object.assign(tab.reader,preferences.annotation);
  let baselineMetadata;
  try {
    await tab.reader.ready;
    if(wake?.history)tab.reader.history=wake.history;
    baselineMetadata=structuredClone(tab.reader.metadata);
    if(sourceIdentity){const identity=await sourceIdentity;if(identity)tab.record.sourceIdentity=identity;}
  } catch(error) {tabs.splice(tabs.indexOf(tab),1);tab.checkpoints.dispose();tab.reader.dispose();activate('library');throw error;}
  if(parsed.file){tab.record.file=parsed.file;delete tab.record.html;tab.reader.initialHTML=null;tab.record.metadata=tab.reader.metadata;tab.record.source=tab.reader.metadata.source;tab.title=tab.record.title=tab.reader.metadata.title;}
  if(activeId===tab.id)restoreSidebar();
  mountYouTube(tab);
  renderToolbar();
  updateChrome();
  // Preserve the imported/current annotation baseline before the first new edit.
  try{const saved=await putDocumentRevision({...tab.record,metadata:baselineMetadata},{baseline:true,mustExist:tab.persisted});tab.persisted=true;tab.record.byteSize=saved.byteSize;tab.record.folderId=saved.folderId||'';delete tab.record.html;delete tab.record.file;delete tab.record.originalFile;}
  catch(error){tab.queue.schedule();try{await tab.queue.flush();}catch{showError(error);}}
  record.html=null;record.file=null;record.originalFile=null;parsed.html=null;parsed.file=null;
  if(!deferReady){tab.opening=false;renderTabs();if(activeId===tab.id)updateChrome();}
  return tab;
}
function saveStatus(tab) {
  const queue=tab.queue;if(!queue)return;
  const failure=queue.error||tab.checkpoints?.error;
  const label=queue.error?(queue.editsPending?t('주석 자동 저장 실패 · {error}',{error:queue.error.message}):t('읽기 위치 저장 실패 · {error}',{error:queue.error.message})):tab.checkpoints?.error?t('주석은 자동 저장됨 · 이력 저장 실패 · {error}',{error:tab.checkpoints.error.message}):queue.editsPending||tab.opening?t('저장 중…'):t('주석이 앱에 자동 저장됨');
  const status=$('#status-left');let state=$('.save-state',status);
  if(!state){status.replaceChildren();state=document.createElement('span');status.append(state);}
  const className=`save-state ${failure?'save-error':''}`;
  if(state.textContent.trim()!==label || state.className!==className){
    state.className=className;
    state.innerHTML=`${icon(failure?'more':queue.editsPending||tab.opening?'reload':'check',13)} ${esc(label)}`;
  }
  let retry=$('#retry-save');
  if(failure){
    if(!retry){retry=document.createElement('button');retry.id='retry-save';retry.className='text-button';status.append(retry);}
    retry.textContent=t('저장 재시도');retry.onclick=safely(async()=>{await tab.queue.flush();await tab.checkpoints?.flush({force:true});});
  }else retry?.remove();
  let bookNotice = $('[data-book-incomplete]', status);
  if (tab.reader?.bookIntegrity?.complete === false) {
    if (!bookNotice) { bookNotice = document.createElement('button'); bookNotice.className = 'text-button save-error'; bookNotice.dataset.bookIncomplete = ''; status.append(bookNotice); }
    bookNotice.textContent = t('책 본문 누락 · 원본 HTML 가져오기');
    bookNotice.title = tab.reader.bookIntegrity.message;
    bookNotice.onclick = safely(importFiles);
  } else bookNotice?.remove();
  if(typeof syncStatusbarVisibility==='function')syncStatusbarVisibility();
}
async function closeTab(id) {
  const tab=tabs.find(t=>t.id===id);if(!tab)return;
  if(tab.closePromise)return tab.closePromise;
  tab.closing=true;
  tab.closePromise=(async()=>{
    try{
      cancelTabSleep(tab);if(tab.waking)await tab.waking.catch(()=>{});
      if(tab.reader){await tab.reader.ready;tab.youtube?.dispose();tab.reader.rememberPosition();await tab.queue.flush();await tab.checkpoints.flush({force:true});tab.checkpoints.dispose();tab.reader.dispose();}else tab.host.remove();
      browserTabs.forget(id);if(lastWebTab===tab)lastWebTab=null;tabs.splice(tabs.indexOf(tab),1);if(activeId===id)activate(tabs.at(-1)?.id||'library');else renderTabs();await refreshLibrary();
    }finally{tab.closing=false;tab.closePromise=null;}
  })();
  return tab.closePromise;
}
async function createDocument(snapshot, handle = null, name = null, local = {}) {
  // New, size-unmatched files prepare the reader and fingerprint concurrently.
  // Attach a rejection handler now; openRecord awaits it before baseline save.
  const identity=identifyLocalFile(local);identity.catch(()=>{});
  const office=!!snapshot.office;if(office){toast(t('문서를 읽는 중…'));snapshot=await prepareOffice(snapshot,({page,pages})=>toast(t('문서를 읽는 중… {page} / {pages}쪽',{page,pages})));}
  if(snapshot.image){toast(t('이미지를 여는 중…'));const {prepareImage}=await import('./image-document.js');snapshot=await prepareImage(snapshot);}
  const parsed=snapshot.pdf?preparePDF(snapshot.pdf,{title:snapshot.title,metadata:snapshot.metadata,freshAnnotations:!!local.freshAnnotations}):snapshot.file ? {...parseHTML('<html><head></head><body></body></html>',{title:snapshot.title,viewport:snapshot.viewport,warnings:snapshot.warnings,execution:{allowScripts:!!snapshot.allowScripts}}),file:snapshot.file,nativeScroll:true,freshAnnotations:!!local.freshAnnotations} : parseHTML(snapshot.html,{title:snapshot.title,source:snapshot.url,viewport:snapshot.viewport,warnings:snapshot.warnings},{includeMetadata:true,allowScripts:snapshot.allowScripts,freshAnnotations:!!local.freshAnnotations});
  if(snapshot.archiveMetadata){parsed.metadata=structuredClone(snapshot.archiveMetadata);if(local.freshAnnotations){parsed.metadata.annotations=[];parsed.metadata.bookmarks=[];delete parsed.metadata.outlineEdits;parsed.metadata.view={scrollTop:0,scrollLeft:0,autoFit:true};}parsed.savedMetadata=true;}
  const title=parsed.metadata.title; const record={id:uid(),title,name:name||handle?.name||filename(title),source:parsed.metadata.source,created:Date.now(),modified:Date.now(),folderId:local.libraryFolderId??libraryFolderId,fileHandle:handle,originalHandle:local.originalHandle||null,metadata:parsed.metadata};
  if(snapshot.pdf)record.file=snapshot.pdf;else if(snapshot.file)record.file=snapshot.file;else record.html=parsed.html;
  if(local.originalFile)record.originalFile=local.originalFile;
  if(local.originalExact===false)record.originalExact=false;
  if(local.originalReading===true)record.originalReading=true;
  if(local.importArchiveIdentity)record.importArchiveIdentity=local.importArchiveIdentity;
  if(local.sourceIdentity)record.sourceIdentity=local.sourceIdentity;
  if(local.diskStamp)record.diskStamp=local.diskStamp;
  else if(handle){const disk=await handle.getFile();record.diskStamp={modified:disk.lastModified,size:disk.size};}
  const {html:body,file:sourceFile,originalFile,...summary}=record;records=records.filter(r=>r.id!==record.id).concat(summary);let tab;
  try{tab=await openRecord(record,parsed,{deferReady:true,sourceIdentity:identity});}catch(error){records=records.filter(r=>r.id!==record.id);renderLibrary();throw error;}
  if(tab.closing || !tabs.includes(tab)){tab.opening=false;return tab;}
  tab.queue.schedule();
  try { await tab.queue.flush(); } catch(error) { showError(error); }
  if(tab.closing || !tabs.includes(tab)){tab.opening=false;return tab;}
  tab.opening=false;renderLibrary();activate(tab.id);
  if(tab.queue.error)return tab;
  if(tab.reader.bookIntegrity?.complete === false)toast(tab.reader.bookIntegrity.message, true);
  else if(parsed.metadata.warnings.length)toast(office?t('문서를 열었습니다. 표시 범위 안내를 본문에서 확인해주세요.'):t('페이지를 저장했습니다. {n}개의 리소스를 보관하지 못했습니다. 문서 정보에서 확인할 수 있어요.',{n:parsed.metadata.warnings.length}),true);
  else toast(local.originalHandle||name?t('문서를 주석 탭에서 열었습니다.'):t('서재에 저장하고 주석 탭에서 열었습니다.'));
  return tab;
}
function dataFolderGuide() {
  if(usingIOSAppStorage()){
    return `<details class="export-guide" data-folder-guide><summary>${t('앱 전용 보관함과 새 기기로 옮기는 방법')}</summary><p>${t('iPhone·iPad에서는 LibreMemo가 앱 내부에 보관함을 자동으로 준비해 문서·주석·북마크·이력·설정을 저장합니다. 설정 → 데이터 폴더 → 관리 → 저장 상태 점검에서 확인하세요.')}</p><p>${t('다른 기기에서 이어 보려면 설정 → 기기 간 동기화에서 서재 전체를 선택하세요. 휴지통에서 남길 문서는 먼저 복원하고, 설정도 옮기려면 앱 설정도 동기화를 켜세요. 문서 하나를 따로 보관하려면 문서를 열고 내보내기 → 주석/북마크와 원문을 함께 내보내기를 선택해 파일 앱 등에 저장하세요.')}</p></details>`;
  }
  return `<details class="export-guide" data-folder-guide><summary>${t('전용 폴더 자동 저장과 새 기기로 옮기는 방법')}</summary><p>${t('처음 실행할 때 Documents(문서)를 선택하면 그 아래에 <strong>입력한 이름의 전용 하위 폴더</strong>를 만듭니다. 예: <code>문서/LibreMemo</code>. 문서 폴더 전체 선택이 제한되면 선택 창에서 하위 폴더를 만든 뒤 기존 저장 폴더 연결로 선택하세요.')}</p><p>${t('연결하면 기존 서재와 앞으로 가져오는 모든 문서·표·슬라이드 원본의 복사본, 주석·북마크·주석 이력·읽기 위치·앱 설정을 자동 보관합니다. 원래 파일을 이동·삭제해도 보관한 문서는 열 수 있습니다. <strong>설정 파일을 따로 저장할 필요가 없습니다.</strong>')}</p><p>${t('폴더 연결 시 브라우저 내부 데이터의 자동 삭제 방지도 함께 요청합니다. 브라우저가 허용하지 않아도 전용 폴더 자동 저장은 계속됩니다.')}</p><p>${t('평소에는 원본 복사본과 주석을 분리해 저장하며 원본에 새 주석을 합치지 않습니다. <strong>다른 사람에게 문서와 주석/북마크를 보내려면 상단의 내보내기에서 주석/북마크와 원문을 함께 내보내기(HTML 기본, PDF 선택 가능)를 사용하세요.</strong> 동일한 원문 파일을 이미 가지고 있다면 주석/북마크만 내보내기(.html)로 전달하고, 원문 문서를 연 뒤 「주석/북마크 파일 불러오기」로 적용할 수 있습니다. 원문만 내보내기(HTML 기본, PDF 원본은 PDF 선택 가능)도 지원합니다. 원본 파일만 보내면 앱에서 추가한 주석은 전달되지 않습니다. 내보내기는 현재 문서만 포함하므로 전체 백업·새 기기 이동에는 전용 폴더 전체를 복사하세요.')}</p><ol><li>${t('새 기기로 옮기기 전에 <strong>폴더 자동 저장 완료</strong> 표시를 확인하고 앱을 닫습니다.')}</li><li>${t('<strong>전용 폴더 전체를 하위 폴더·파일 빠짐없이</strong> 새 기기의 Documents(문서) 폴더로 복사합니다. 일부 HTML만 옮기면 주석·설정이 빠집니다.')}</li><li>${t('새 기기의 LibreMemo에서 <strong>설정 → 데이터 폴더 → 폴더 연결</strong>로 옮긴 폴더를 선택하고 쓰기를 허용하면 모두 자동 복원됩니다.')}</li></ol><p>${t('브라우저가 권한을 회수하거나 폴더를 옮겼다면 다시 연결해야 합니다. 권한·용량·저장 오류는 화면 아래와 설정에 계속 표시하며 변경은 앱에 남겨둡니다. 저장이 끝나기 전에 앱을 강제 종료하지 마세요. 서로 다른 기기의 동시 편집을 실시간 동기화하지는 않습니다.')}</p></details>`;
}
function folderStatusText() {
  const label=isIOSAppStorageHandle(folder)?t('앱 전용 보관함({name})',{name:folder.name}):folder?.name;
  if(!folder)return t('데이터 폴더 미연결 · 브라우저 데이터 삭제 시 잃을 수 있습니다.');
  if(dataFolder?.state==='error')return t('폴더 저장 중단 · {name} · 다시 연결 필요',{name:label});
  if(document.documentElement.dataset.storageSetup==='checking')return t('저장 폴더 연결 중… · {name}',{name:label});
  if(tabs.some(t=>t.queue?.error))return t('앱 저장 실패 · 폴더가 최신 상태가 아닙니다.');
  if(dataFolder?.pending||tabs.some(t=>t.opening||t.queue?.pending))return t('폴더 자동 저장 중… · {name}',{name:label});
  return t('폴더 자동 저장 완료 · {name}',{name:label});
}
function renderFolderState() {
  const status=folderStatusText(),error=!!folder&&(dataFolder?.state==='error'||tabs.some(t=>t.queue?.error)),button=$('#data-folder-status');
  if(!button)return;
  if(!folder)button.textContent=t('폴더 미연결');
  else if(error)button.textContent=t('폴더 저장 중단');
  else if(document.documentElement.dataset.storageSetup==='checking')button.textContent=t('폴더 연결 중…');
  else button.textContent=dataFolder?.pending||tabs.some(t=>t.opening||t.queue?.pending)?t('폴더 저장 중…'):t('폴더 저장 완료');
  button.title=status;button.setAttribute('aria-label',t('{status} · 저장 위치 관리',{status}));button.classList.toggle('save-error',error||!!folder&&tabs.some(t=>t.queue?.error));
  if($('#settings-folder-status'))$('#settings-folder-status').textContent=status;
  if(typeof syncStatusbarVisibility==='function')syncStatusbarVisibility();
}
async function flushInternalDocuments() { for(const tab of tabs)if(tab.reader){await tab.reader.ready;tab.reader.rememberPosition();await tab.queue.flush();await tab.checkpoints.flush({force:true});} }
// Ask once per page, after an explicit folder connection has actually saved.
// This optional browser permission must not delay or fail the folder backup.
function protectBrowserStorage() {
  return browserStorageProtection ||= (async()=>{
    try{
      const storage=navigator.storage;
      if(typeof storage?.persist!=='function')return false;
      if(typeof storage.persisted==='function'&&await storage.persisted())return true;
      return await storage.persist();
    }catch{return false;}
  })();
}
async function connectDataFolder(selected,onConnected,{resume=false,signal}={}) {
  await flushInternalDocuments();
  await dataFolder.connect(selected,{resume,signal});folder=dataFolder.handle;void protectBrowserStorage();await refreshLibrary();
  rememberFolderWelcome();
  if(document.documentElement.dataset.storageSetup==='paused')return;
  completeFolderSetup();
  $('#dialog').close();if(typeof onConnected==='function')onConnected();toast(t('문서·주석·설정을 {name} 폴더에 자동 저장했습니다. 새 기기로는 폴더 전체를 옮기세요.',{name:folder.name}));
}
function completeFolderSetup() {
  $('#folder-reconnect').hidden=true;$('#folder-reconnect').replaceChildren();$('#folder-setup-paused').hidden=true;$('#app').hidden=false;
  folderSetupPending=false;lastSetupAttempt=null;document.documentElement.dataset.storageSetup='ready';for(const resolve of folderSetupWaiters.splice(0))resolve(true);
  renderLibrary();
}
function pauseFolderSetup() {
  if(!folderSetupPending)return;
  folderSetupController?.abort();
  $('#folder-reconnect').hidden=true;$('#folder-reconnect').replaceChildren();
  document.documentElement.dataset.storageSetup='paused';$('#app').hidden=true;$('#folder-setup-paused').hidden=false;
  const button=$('#folder-setup-resume');button.disabled=!!folderSetupController;button.textContent=folderSetupController?t('연결 마무리 중…'):t('저장 폴더 연결');$(folderSetupController?'#folder-setup-paused-title':'#folder-setup-resume').focus();
  for(const resolve of folderSetupWaiters.splice(0))resolve(false);
}
function resumeFolderSetup() {
  if(folderSetupController)return;
  $('#folder-setup-paused').hidden=true;$('#app').hidden=false;
  if(needsFolderWelcome())folderWelcomeDialog();else{completeFolderSetup();$('#library-tab').focus();}
}
function rememberFolderWelcome() { try{localStorage.setItem(FOLDER_WELCOME_KEY,'1');}catch{/* The unconnected reminder remains visible if this device cannot retain the choice. */} }
function needsFolderWelcome() { return !folder||dataFolder?.handle!==folder||dataFolder.state==='error'; }
function beginFolderAttempt() {
  $('#folder-setup-resume').disabled=true;
  folderSetupController=new AbortController();return folderSetupController;
}
function finishFolderAttempt() {
  folderSetupController=null;
  const retry=$('#folder-setup-resume');retry.disabled=false;retry.textContent=t('저장 폴더 연결');
  if(document.documentElement.dataset.storageSetup==='paused')retry.focus();
  showPendingUpdate?.();
}
async function prepareStoredLibrary(resume) {
  folderSetupPending=true;
  const attempt=beginFolderAttempt();
  const timer=setTimeout(()=>{
    const screen=$('#folder-reconnect');
    screen.innerHTML=`<section data-folder-connecting>
      <h1 id="folder-reconnect-title">${t('저장 폴더를 연결하는 중입니다')}</h1>
      <p class="folder-reconnect-name">${icon('folder',18)}<strong>${esc(folder.name)}</strong></p>
      <p class="dialog-description" role="status">${t('서재의 저장 상태를 확인하고 있습니다. 다른 창에서 저장 중이면 끝나는 대로 이어집니다.')}</p>
      <div class="dialog-actions"><button id="cancel-folder-setup" class="secondary-button" type="button">${t('취소')}</button></div>
    </section>`;
    $('#app').hidden=true;screen.hidden=false;
    const cancel=$('#cancel-folder-setup',screen);cancel.onclick=pauseFolderSetup;
    cancel.focus();
  },450);
  try{
    await dataFolder.connect(folder,{resume,signal:attempt.signal});
    if(usingIOSAppStorage())rememberFolderWelcome();
    try{await refreshLibrary();}
    catch(error){dataFolder.publish('error',error);throw error;}
  }catch(error){
    renderFolderState();
    if(!['AbortError','NotAllowedError','SecurityError'].includes(error?.name))showError(error);
  }finally{clearTimeout(timer);finishFolderAttempt();}
}
function chromeRequiredDialog() {
  document.documentElement.dataset.storageSetup='unsupported';
  setStatusLeft(t('Chrome에서 실행해주세요.'));
  modal(`<section class="folder-welcome" data-chrome-required><div class="dialog-heading"><h2>${t('Google Chrome에서 실행해주세요')}</h2></div><p id="chrome-required-message" class="folder-welcome-intro"><strong>${esc(CHROME_REQUIRED_MESSAGE)}</strong></p><p class="dialog-description">${t('Chrome에서 아래 앱 주소를 열어주세요. 전용 저장 폴더를 지원하는 최신 Chrome이 필요합니다.')}</p><label class="paste-label" for="chrome-app-url">${t('LibreMemo 주소')}</label><input id="chrome-app-url" class="paste-title" type="url" readonly value="${esc(PUBLIC_APP_URL)}"><p id="chrome-copy-status" class="dialog-description small" role="status" aria-live="polite"></p><div class="dialog-actions folder-welcome-actions"><button id="chrome-copy-url" class="primary-button" type="button">${t('앱 주소 복사')}</button><a class="secondary-button" href="https://www.google.com/chrome/" target="_blank" rel="noopener noreferrer">${t('Chrome 다운로드')}</a></div></section>`,dialog=>{
    dialog.setAttribute('aria-describedby','chrome-required-message');dialog.oncancel=event=>event.preventDefault();
    const button=$('#chrome-copy-url'),input=$('#chrome-app-url'),status=$('#chrome-copy-status');
    button.onclick=async()=>{
      if(button.disabled)return;button.disabled=true;
      try{await navigator.clipboard.writeText(PUBLIC_APP_URL);status.textContent=t('앱 주소를 복사했습니다. Chrome 주소창에 붙여넣어 실행해주세요.');}
      catch{input.focus();input.select();status.textContent=t('선택된 앱 주소를 직접 복사해 Chrome 주소창에 붙여넣어주세요.');}
      finally{button.disabled=false;}
    };
    button.focus();
  });
}
function folderWelcomeDialog() {
  if(!supportsDataFolder(window,navigator)&&!usingIOSAppStorage())return chromeRequiredDialog();
  folderSetupPending=true;document.documentElement.dataset.storageSetup='required';
  if(folder)return folderResumeScreen();
  const content=`<section class="folder-welcome" data-folder-welcome><div class="dialog-heading"><h2>${t('저장 폴더를 먼저 설정하세요')}</h2></div><p class="folder-welcome-intro">${t('문서·주석·설정을 자동 저장할 <strong>전용 폴더를 연결해야 앱을 사용할 수 있습니다.</strong>')}</p><label class="paste-label" for="storage-folder-name">${t('새 저장 폴더 이름')}</label><input id="storage-folder-name" class="paste-title" maxlength="120" value="LibreMemo" autocomplete="off" spellcheck="false"><ol class="folder-welcome-steps"><li><strong>${t('문서(Documents) 폴더를 선택하세요.')}</strong><p>${t('새 폴더 만들기는 Documents(문서)에서 시작합니다. 문서 폴더가 없는 기기에서는 저장할 상위 폴더를 선택하세요.')}</p></li><li><strong>${t('하위에 전용 폴더를 만듭니다.')}</strong><p>${t('선택한 위치에 Documents 또는 문서 폴더가 있으면 그 안에 만듭니다. 기본 위치는 <b>문서/LibreMemo</b>이며 원하는 이름을 사용할 수 있습니다.')}</p></li><li><strong>${t('폴더 사용과 쓰기를 허용하세요.')}</strong><p>${t('연결과 첫 자동 저장이 끝나면 앱이 열립니다. <b>방문할 때마다 허용</b>이 있으면 선택하세요.')}</p></li></ol><details class="folder-welcome-existing"><summary>${t('기존 저장 폴더를 연결하거나 옮겨 왔나요?')}</summary><p>${t('아래 <b>기존 저장 폴더 연결</b>로 전용 폴더 자체를 선택하세요. 그 안의 문서·주석·설정을 자동 복원합니다. 브라우저가 문서 폴더 전체 선택을 제한하면 선택 창에서 하위 폴더를 만든 뒤 이 버튼으로 연결할 수도 있습니다.')}</p></details><p class="folder-welcome-move">${t('새 기기로 옮길 때는 <strong>이 폴더 전체</strong>를 복사하면 됩니다.')}</p><p id="folder-connection-status" class="folder-welcome-status" role="status" aria-live="polite">${t('버튼을 누른 뒤에만 폴더 선택 창이 열립니다. 설정을 마쳐야 계속할 수 있습니다.')}</p><div class="dialog-actions folder-welcome-actions"><button id="create-storage-folder" class="primary-button" type="button">${t('새 저장 폴더 만들기')}</button><button id="select-storage-folder" class="secondary-button" type="button">${t('기존 저장 폴더 연결')}</button></div></section>`;
  modal(content,dialog=>{
    const heading=$('.dialog-heading',dialog),close=document.createElement('button');close.type='button';close.className='icon-button';close.setAttribute('aria-label',t('저장 폴더 연결 취소'));close.innerHTML=icon('close');close.onclick=()=>dialog.close();heading.append(close);
    const cancel=document.createElement('button');cancel.type='button';cancel.id='cancel-folder-setup';cancel.className='secondary-button';cancel.textContent=t('취소');cancel.onclick=()=>dialog.close();$('.dialog-actions',dialog).prepend(cancel);
    // Native close requests include Android Back and desktop Escape. Never reopen a canceled dialog.
    dialog.onclose=()=>{if(dialog.querySelector('[data-folder-welcome]')&&!dialog.open)pauseFolderSetup();};
    bindFolderConnection();$('#create-storage-folder').focus();
  });
}
function folderResumeScreen() {
  const iosStorage=usingIOSAppStorage();
  const dialog=$('#dialog');dialog.onclose=null;if(dialog.open)dialog.close();$('#dialog-content').replaceChildren();
  const screen=$('#folder-reconnect');$('#app').hidden=true;$('#folder-setup-paused').hidden=true;screen.hidden=false;
  screen.innerHTML=`<section data-folder-resume data-folder-welcome><img src="./icons/icon.svg" alt="" width="32" height="32"><h1 id="folder-reconnect-title">${t('이어서 사용하기')}</h1><p class="folder-reconnect-name">${icon('folder',18)}<strong>${esc(folder.name||t('기존 저장 폴더'))}</strong></p><p id="folder-connection-status" class="folder-welcome-status" role="status" aria-live="polite">${esc(['NotAllowedError','SecurityError'].includes(dataFolder?.error?.name)?t('계속을 누르면 기존 폴더의 접근 권한을 확인합니다.'):dataFolder?.failureMessage||t('계속을 누르면 기존 폴더로 연결합니다.'))}</p><div class="dialog-actions"><button id="cancel-folder-setup" class="secondary-button" type="button">${t('취소')}</button><button id="resume-data-folder" class="primary-button" type="button">${t('계속')}</button></div><details class="folder-reconnect-help" ${iosStorage?'hidden':''}><summary>${t('다른 폴더·권한 도움말')}</summary><p>${t('설정한 폴더를 기억하고 있습니다. 폴더를 다시 선택할 필요가 없습니다.')}</p><p>${t('Chrome 권한 창에 <strong>방문할 때마다 허용</strong>이 있으면 선택하세요. 권한이 유지되면 다음 실행부터 이 화면 없이 자동으로 엽니다. 브라우저가 권한을 다시 요구하면 계속을 눌러 허용해주세요.')}</p><button id="select-storage-folder" class="secondary-button" type="button">${t('다른 저장 폴더 선택')}</button></details></section>`;
  $('#cancel-folder-setup',screen).onclick=pauseFolderSetup;
  bindFolderConnection(undefined,screen);$('#resume-data-folder',screen).focus();
}
function bindFolderConnection(onConnected,root=$('#dialog')) {
  const setup=$('[data-folder-welcome]',root),button=$('#select-storage-folder',root),create=$('#create-storage-folder',root),name=$('#storage-folder-name',root),status=$('#folder-connection-status',root);
  const canceled=()=>setup&&(root.hidden||root.tagName==='DIALOG'&&!root.open||!root.contains(setup));
  const connect=async(usePrevious=false,createNew=false)=>{
    if(button.disabled)return;
    const attempt=setup?beginFolderAttempt():null;
    const resume=$('#resume-data-folder',root);for(const control of [button,create,resume,name])if(control)control.disabled=true;let selected;
    try{
      // Keep the native permission picker in the user's click, before filesystem work.
      if(usePrevious){selected=folder;await selected.requestPermission?.({mode:'readwrite'});}
      else if(createNew){const childName=storageFolderName(name.value);const parent=await window.showDirectoryPicker({id:'htmlmemo-storage-parent-v1',mode:'readwrite',startIn:'documents'});if(canceled())return;selected=await createStorageSubfolder(parent,childName,lastSetupAttempt);lastSetupAttempt=selected;}
      else selected=await window.showDirectoryPicker({id:'htmlmemo-storage-v2',mode:'readwrite',startIn:folder||'documents'});
      if(canceled())return;
      status.textContent=t('문서·주석·설정을 복원하고 폴더에 저장하는 중… 앱을 닫지 마세요.');
      await connectDataFolder(selected,onConnected,{resume:usePrevious,signal:attempt?.signal});
    }catch(error){
      folder=dataFolder.handle||folder;renderFolderState();
      if(error?.name==='AbortError')status.textContent=usePrevious?t('폴더 연결 확인을 취소했습니다. 계속을 눌러 다시 확인해주세요.'):folderSetupPending?t('폴더 선택을 취소했습니다. 저장 폴더를 설정해야 앱을 사용할 수 있습니다. 다시 선택해주세요.'):t('폴더 연결은 변경하지 않았습니다. 연결하려면 전용 하위 폴더를 선택하세요.');
      else if(['NotAllowedError','SecurityError'].includes(error?.name))status.textContent=usePrevious?t('기존 저장 폴더의 쓰기를 허용해야 계속할 수 있습니다. 계속을 눌러 다시 허용해주세요.'):t('브라우저가 폴더 연결을 허용하지 않았습니다. 문서/LibreMemo 같은 전용 하위 폴더를 선택하고 쓰기를 허용하세요.');
      else status.textContent=t('폴더에 저장하지 못했습니다. 기존 문서는 유지됩니다. {error}',{error:error?.message||String(error)});
    }finally{for(const control of [button,create,resume,name])if(control)control.disabled=false;if(setup)finishFolderAttempt();}
  };
  button.onclick=safely(()=>connect());if(create)create.onclick=safely(()=>connect(false,true));if($('#resume-data-folder',root))$('#resume-data-folder',root).onclick=safely(()=>connect(true));
}
function iosStorageDialog({onConnected}={}) {
  modal(`<div class="dialog-heading"><h2>${t('아이폰·아이패드 전용 보관함')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><p class="dialog-description">${t('아이폰·아이패드에서는 브라우저의 <strong>앱 내부 전용 보관함(OPFS · LibreMemo)</strong>에 문서 원본 복사본·주석·북마크·이력·디자인 테마 설정을 자동 저장합니다.')}</p><p class="dialog-description small">${t('iOS·iPadOS는 외부 폴더 직접 연결(showDirectoryPicker)을 제공하지 않으므로 별도 폴더 선택 창 없이 안전한 내부 전용 폴더를 바로 사용합니다.')}</p><ul class="setup-steps"><li>${t('<strong>다른 기기와 함께 쓰기:</strong> 설정 → <strong>기기 간 동기화</strong>로 PC·안드로이드·아이패드와 서재 및 테마 설정을 암호화해 주고받으세요.')}</li><li>${t('<strong>개별 문서 백업·전달:</strong> 문서를 열고 상단의 <strong>내보내기 → 주석/북마크와 원문을 함께 내보내기</strong>로 파일 앱이나 공유 시트에 저장하세요.')}</li><li>${t('<strong>주의:</strong> 브라우저의 웹사이트 데이터를 지우면 내부 보관함도 함께 삭제됩니다. 홈 화면 웹앱과 브라우저 탭은 보관함이 각각 독립되어 있습니다.')}</li></ul><p id="folder-connection-status" class="dialog-description" role="status">${esc(folderStatusText())}</p><div class="dialog-actions"><button class="secondary-button" data-dialog-close>${t('닫기')}</button><button id="ios-storage-verify" class="primary-button" type="button">${t('저장 상태 점검')}</button></div>`,dialog=>{
    $('#ios-storage-verify',dialog).onclick=safely(async()=>{
      const button=$('#ios-storage-verify',dialog);button.disabled=true;
      try{const handle=await openIOSAppStorage(navigator);await connectDataFolder(handle,onConnected,{resume:!!folder});}
      finally{if(button.isConnected)button.disabled=false;}
    });
  });
}
function chooseFolder({onConnected} = {}) {
  if(usingIOSAppStorage()){iosStorageDialog({onConnected});return;}
  if(!supportsDataFolder(window,navigator)){chromeRequiredDialog();return;}
  modal(`<div class="dialog-heading"><h2>${t('저장 폴더 연결')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><p class="dialog-description">${t('Documents(문서) 안의 <strong>LibreMemo 전용 하위 폴더</strong>를 선택하세요. 선택 창에서 <strong>원하는 이름의 새 폴더</strong>를 만들 수 있습니다. 예: <code>문서/LibreMemo</code>.')}</p><p class="dialog-description small">${t('홈·문서·다운로드 폴더 전체와 시스템 폴더는 브라우저가 연결을 제한합니다. “Can\'t open this folder”가 나오면 전용 하위 폴더를 선택하세요. 읽기·쓰기 권한을 허용하며, “방문할 때마다 허용” 선택지가 있으면 선택하세요.')}</p><p class="dialog-description">${t('기존 서재도 이곳에 복사하며 이후 가져오는 문서·주석·설정은 자동 저장합니다. <strong>옮겨 온 데이터 폴더를 선택하면 자동 복원</strong>합니다. 기존 문서와 충돌하는 복원본은 별도 사본으로 남겨 덮어쓰지 않습니다.')}</p><p class="dialog-description">${t('<strong>새 기기로는 이 폴더 전체를 옮기세요.</strong> 설정 JSON을 별도로 저장할 필요가 없습니다. 모든 하위 파일을 함께 복사해야 합니다.')}</p>${dataFolderGuide()}<p id="folder-connection-status" class="dialog-description" role="status">${esc(folderStatusText())}</p><div class="dialog-actions"><button class="secondary-button" data-dialog-close>${t('닫기')}</button>${folder?`<button id="resume-data-folder" class="secondary-button">${t('다시 연결')}</button>`:''}<button id="select-storage-folder" class="primary-button">${folder?t('다른 폴더 선택'):t('폴더 선택')}</button></div>`,()=>{
    bindFolderConnection(onConnected);
  });
}
async function importFiles() {
  const parentId=libraryFolderId;
  if(!openPicker()){$('#file-input').click();return;}
  let handles;try{handles=await window.showOpenFilePicker({types:importTypes,multiple:true});}catch(error){if(['SecurityError','NotSupportedError'].includes(error.name)){$('#file-input').click();return;}throw error;}
  for(const handle of handles)await openLocalFile(handle,parentId);
}
function imagePasteAllowed(event){
  return !startupPending&&!folderSetupPending&&isImagePasteTarget(event.target)&&(!$('#dialog').open||!!$('#dialog [data-image-paste]'));
}
function handleImagePaste(event){
  if(!imagePasteAllowed(event))return;
  const files=pastedImages(event.clipboardData);if(!files.length)return;
  event.preventDefault();event.stopPropagation();
  if($('#dialog [data-image-paste]'))$('#dialog').close();
  const parentId=libraryFolderId;
  void (async()=>{for(const file of files)await openLocalFile(file,parentId);})().catch(showError);
}
function handleFileDrop(event){
  if(![...(event.dataTransfer?.types||[])].includes('Files'))return;
  event.preventDefault();
  if(!imagePasteAllowed(event))return;
  if($('#dialog [data-image-paste]'))$('#dialog').close();
  const parentId=libraryFolderId,files=droppedHTMLFiles(event.dataTransfer);
  void (async()=>{for(const file of await files)await openLocalFile(file,parentId);})().catch(showError);
}
function imagePasteDialog(){
  modal(`<section data-image-paste><div class="dialog-heading"><h2>${t('스크린샷·이미지 붙여넣기')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><div class="rounded-xl border border-dashed border-line bg-canvas p-5 text-center outline-none focus-visible:ring-2 focus-visible:ring-brand" data-image-paste-target tabindex="0" autofocus><p class="font-semibold">${t('복사한 스크린샷을 여기 붙여넣으세요.')}</p><p class="mt-2 text-sm text-muted">${t('<kbd>⌘V</kbd> / <kbd>Ctrl+V</kbd> · 이미지 파일을 끌어놓아도 됩니다.')}</p></div><p class="dialog-description small mt-3">${t('Mac: Control + Shift + ⌘ + 4로 영역을 복사합니다.<br>Windows: Win + Shift + S로 영역을 복사합니다.<br>휴대폰: 스크린샷을 저장한 뒤 파일 가져오기에서 선택하세요.')}</p><p class="dialog-description small">${t('원본을 보관하고 주석은 별도로 자동 저장합니다. PNG·APNG·JPEG·WebP·AVIF·GIF·BMP·SVG를 지원합니다. 이미지 속 글자의 선택·검색에는 문자 인식(OCR)이 필요하며 현재는 제공하지 않습니다.')}</p><p class="dialog-description small" data-image-paste-status role="status"></p><div class="dialog-actions"><button class="secondary-button" data-image-file>${t('파일 가져오기')}</button><button class="primary-button" data-image-clipboard>${t('클립보드에서 붙여넣기')}</button></div></section>`,dialog=>{
    $('[data-image-file]',dialog).onclick=safely(async()=>{dialog.close();await importFiles();});
    $('[data-image-clipboard]',dialog).onclick=async()=>{
      const button=$('[data-image-clipboard]',dialog),status=$('[data-image-paste-status]',dialog),parentId=libraryFolderId;button.disabled=true;
      try{
        if(!navigator.clipboard?.read)throw Error('paste');
        const items=await navigator.clipboard.read(),files=[];
        for(const item of items){const type=item.types.find(type=>type==='image/png')||item.types.find(type=>Object.hasOwn(IMAGE_MIMES,type));if(type){const file=clipboardImageFile(await item.getType(type),files.length);if(file)files.push(file);}}
        if(!dialog.open||!status.isConnected)return;
        if(!files.length){status.textContent=t('클립보드에 이미지가 없습니다. 스크린샷이나 이미지를 먼저 복사해주세요.');return;}
        dialog.close();for(const file of files)await openLocalFile(file,parentId);
      }catch(error){if(dialog.open&&status.isConnected){status.textContent=t('위 붙여넣기 영역을 누른 뒤 ⌘V / Ctrl+V를 누르거나 파일 가져오기를 사용해주세요.');$('[data-image-paste-target]',dialog)?.focus();}else showError(error);}
      finally{if(button.isConnected)button.disabled=false;}
    };
    requestAnimationFrame(()=>$('[data-image-paste-target]',dialog)?.focus());
  });
}
// ── YouTube: a video (or each video of a playlist) becomes a subtitle document
// with the player above it. The learner brings the subtitle file; see youtube.js.
const youtubeUI=()=>import('./youtube-ui.js');
const SUBTITLE_ACCEPT='.srt,.vtt,.smi,.sami,.ass,.ssa,.zip';
async function pickSubtitleFiles(multiple=true){
  if(openPicker()){
    try{const handles=await window.showOpenFilePicker({multiple,types:[{description:t('자막 파일'),accept:{'text/plain':['.srt','.vtt','.smi','.sami','.ass','.ssa'],'application/zip':['.zip']}}]});return await Promise.all(handles.map(handle=>handle.getFile()));}
    catch(error){if(error?.name==='AbortError')return [];if(!['SecurityError','NotSupportedError','TypeError'].includes(error?.name))throw error;}
  }
  return new Promise(resolve=>{
    const input=document.createElement('input');input.type='file';input.multiple=multiple;input.accept=SUBTITLE_ACCEPT;input.hidden=true;document.body.append(input);
    const done=files=>{input.remove();resolve(files);};
    input.onchange=()=>done([...input.files]);input.oncancel=()=>done([]);input.click();
  });
}
/** Files (and subtitle files inside zips) as {name,text,format}. Unsupported files are reported. */
async function readSubtitleFiles(files){
  const out=[],skipped=[];
  for(const file of files){
    if(/\.zip$/i.test(file.name)){for(const entry of await subtitlesFromZip(new Uint8Array(await file.arrayBuffer())))out.push({name:entry.name,text:decodeSubtitle(entry.bytes),format:subtitleFormat(entry.name)});continue;}
    const format=subtitleFormat(file.name);if(!format){skipped.push(file.name);continue;}
    if(file.size>64*1024*1024)throw Error(t('{name}: 자막 파일이 너무 큽니다.',{name:file.name}));
    out.push({name:file.name,text:decodeSubtitle(new Uint8Array(await file.arrayBuffer())),format});
  }
  return {subtitles:out,skipped};
}
async function saveYouTubeRecord({title,youtube,subtitle=null,folderId=libraryFolderId,created=Date.now(),mediaTime=0,annotations=[]}){
  const warnings=[],html=youtubeDocumentHTML(title,subtitle,warnings,{chapters:youtube.chapters||[]});
  const parsed=parseHTML(html,{title,source:watchURL(youtube.videoId,youtube.playlistId),warnings},{includeMetadata:true,allowScripts:false});
  parsed.metadata.youtube=validateYouTube({...youtube,...(subtitle?{subtitle:{name:subtitle.name}}:{})});
  parsed.metadata.annotations=annotations;
  if(mediaTime>0)parsed.metadata.view.mediaTime=mediaTime;
  const record={id:uid(),title,name:subtitle?.name||filename(title),source:parsed.metadata.source,created,modified:created,folderId,fileHandle:null,originalHandle:null,metadata:parsed.metadata};
  if(subtitle)record.originalFile=new File([subtitle.text],subtitle.name,{type:'text/plain'});
  await saveDocumentHTML(record,parsed.html,{revision:{baseline:true}});
  const {html:body,file,originalFile,...summary}=record;cacheLibraryDocument(summary);
  return record;
}
const youtubeRecords=()=>records.filter(record=>record.metadata?.youtube&&!record.trashedAt);
/** The documents of one playlist in playlist order. */
const playlistRecords=playlistId=>youtubeRecords().filter(r=>r.metadata.youtube.playlistId===playlistId).sort((a,b)=>(a.metadata.youtube.index??0)-(b.metadata.youtube.index??0));
/** Place scene bookmarks ("1:23 …") that the text match could not move at the cue playing at that time. */
function sceneBookmarks(doc,marks){
  const cues=[...doc.querySelectorAll('.subtitle-cue')].map(el=>({el,start:cueTimes(el.querySelector('.subtitle-time')?.textContent)?.start})).filter(c=>Number.isFinite(c.start));
  if(!cues.length)return {placed:[],left:marks};
  const index=textIndex(doc),placed=[],left=[];
  for(const mark of marks){
    const m=String(mark.title||'').match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:\s|$)/),at=m?(+m[1]||0)*3600+(+m[2])*60+(+m[3]):NaN;
    const cue=Number.isFinite(at)?cues.filter(c=>c.start<=at+.5).at(-1)||cues[0]:null,text=cue?.el.querySelector('.subtitle-text'),node=text&&index.nodes.find(n=>text.contains(n.node));
    if(!node){left.push(mark);continue;}
    const next=structuredClone(mark);for(const key of ['heading','anchorTarget','anchorOffset','textAnchor','textPoint','textOffsetY','locationVersion','section'])delete next[key];
    placed.push({...next,top:0,left:0,editionPosition:'text',...bookmarkTextLocation(index,node.start)});
  }
  return {placed,left};
}
/**
 * Rebuild a video's document in place: a new subtitle, or the same subtitle with new
 * chapters. The same document, folder and history continue. Highlights, notes and
 * bookmarks move to the new text (LibreMemo's edition matching); ones that cannot be
 * found stay in the lists. When a new subtitle replaces one that had marks, the document
 * as it was goes to the trash as a copy, so the old subtitle and its notes can be restored.
 */
async function rebuildYouTubeDocument(old,{subtitle,chapters}={}){
  const tab=tabs.find(t=>t.record?.id===old.id),newSubtitle=!!subtitle;
  if(tab){await tab.reader?.ready;await tab.queue.flush();await tab.checkpoints.flush({force:true});}
  const current=await getDocument(old.id);if(!current||current.trashedAt)throw Error(t('「{title}」 문서를 찾지 못했습니다.',{title:old.title}));
  const metadata=structuredClone(tab?.reader?.metadata||current.metadata),annotations=metadata.annotations||[],bookmarks=metadata.bookmarks||[],marks=annotations.length+bookmarks.length;
  const sceneCount=annotations.filter(isVideoNote).length,subtitleAction=metadata.youtube?.subtitle?t('자막 바꾸기'):t('자막 붙이기');
  if(marks&&newSubtitle&&!await confirmDialog(metadata.youtube?.subtitle?t('자막을 바꿀까요?'):t('자막을 붙일까요?'),(sceneCount?t('「{title}」의 시점 메모 {n}개는 영상의 시점을 그대로 유지합니다. ',{title:old.title,n:sceneCount}):t('「{title}」의 ',{title:old.title}))+(marks>sceneCount?t('주석·북마크 {n}개는 새 자막의 같은 문장으로 옮기며, 찾지 못한 것은 목록에 남깁니다. ',{n:marks-sceneCount}):'')+t('기존 문서는 사본으로 휴지통에 보관합니다(복원 가능).'),subtitleAction))return null;
  if(!subtitle&&current.originalFile&&metadata.youtube?.subtitle)subtitle={name:current.originalFile.name||current.name,text:await current.originalFile.text(),format:subtitleFormat(current.originalFile.name||current.name)||'srt'};
  chapters??=metadata.youtube?.chapters||[];
  const warnings=[],parsed=parseHTML(youtubeDocumentHTML(old.title,subtitle||null,warnings,{chapters}),{title:old.title,source:metadata.source,warnings},{includeMetadata:true,allowScripts:false});
  let moved={annotations:[],bookmarks:[]},lost={annotations:[],bookmarks:[]};
  if(marks){
    const probe=await openEditionProbe({html:parsed.html,allowScripts:false});let oldProbe=null;
    try{
      const oldDoc=tab?.reader?.doc||(oldProbe=await openEditionProbe({html:current.html,allowScripts:false})).doc;
      const result=await migrateAnnotations({annotations:annotations.filter(a=>!isVideoNote(a)),bookmarks,oldDoc,probe});
      const missing=report=>[...report.deleted,...report.unplaceable,...report.unchecked];
      const scenes=sceneBookmarks(probe.doc,missing(result.bookmarkReport));
      moved={annotations:[...result.annotations,...annotations.filter(isVideoNote)],bookmarks:[...result.bookmarks,...scenes.placed]};
      lost={annotations:missing(result.report),bookmarks:scenes.left};
    }finally{probe.dispose();oldProbe?.dispose();}
    if(newSubtitle){
      // The whole previous document, restorable from the trash.
      const backup={id:uid(),title:old.title+t(' (자막 바꾸기 전)'),name:current.name,source:current.source,created:Date.now(),modified:Date.now(),folderId:current.folderId||'',fileHandle:null,originalHandle:null,metadata:structuredClone(current.metadata)};
      if(current.originalFile)backup.originalFile=current.originalFile;
      await saveDocumentHTML(backup,current.html,{revision:{baseline:true}});await trashDocument(backup.id);
    }
  }
  const next={...parsed.metadata,title:old.title,annotations:[...moved.annotations,...lost.annotations],bookmarks:[...moved.bookmarks,...lost.bookmarks],
    view:{...parsed.metadata.view,...Object.fromEntries(['fontScale','fontFamily','readingTheme','layout','mediaTime'].filter(k=>metadata.view?.[k]!==undefined).map(k=>[k,metadata.view[k]]))},
    youtube:validateYouTube({...metadata.youtube,...(subtitle?{subtitle:{name:subtitle.name}}:{}),chapters})};
  if(metadata.thumbnail!==undefined)next.thumbnail=metadata.thumbnail;
  if(tab)await closeTab(tab.id);
  const saved=await replaceDocumentBody(old.id,{html:parsed.html,...(subtitle?{originalFile:new File([subtitle.text],subtitle.name,{type:'text/plain'}),name:subtitle.name}:{}),metadata:next},current.syncEpoch);
  const {html,file,originalFile,...summary}=saved;cacheLibraryDocument(summary);
  return {record:summary,reopen:!!tab,marks,lostAnnotations:lost.annotations.length,lostBookmarks:lost.bookmarks.length};
}
/** Attach subtitle files to the given video documents (matched by name), or to `only` when it is one file for one video. */
async function attachYouTubeSubtitles(files,candidates,{only=null,chapters}={}){
  const {subtitles,skipped}=await readSubtitleFiles(files);
  if(!subtitles.length)throw Error(skipped.length?t('자막 파일(.srt, .vtt, .smi, .ass, .ssa 또는 그것을 담은 .zip)을 골라주세요.'):t('고른 파일에 자막이 없습니다.'));
  const videos=candidates.map(r=>({videoId:r.metadata.youtube.videoId,title:r.title,record:r}));
  let {matches,unmatched}=matchSubtitleFiles(subtitles,videos);
  if(only&&subtitles.length===1&&!matches.size){matches=new Map([[only.metadata.youtube.videoId,subtitles[0]]]);unmatched=[];}
  let attached=0,lostAnnotations=0,lostBookmarks=0;const reopen=[];
  for(const video of videos){
    const subtitle=matches.get(video.videoId);if(!subtitle)continue;
    const result=await rebuildYouTubeDocument(video.record,{subtitle,...(only&&video.record.id===only.id&&chapters?{chapters}:{})});if(!result)continue;
    attached++;lostAnnotations+=result.lostAnnotations;lostBookmarks+=result.lostBookmarks;
    if(result.reopen||only&&video.record.id===only.id)reopen.push(result.record);
  }
  await refreshLibrary();try{await dataFolder?.flush();}catch(error){showError(error);}
  for(const record of reopen)await openRecord(record);
  const notes=[lostAnnotations||lostBookmarks?t('새 자막에서 찾지 못한 주석 {annotations}개·북마크 {bookmarks}개는 목록에 남겨 두었습니다.',{annotations:lostAnnotations,bookmarks:lostBookmarks}):'',unmatched.length?t('영상을 찾지 못한 자막 {n}개: {names}',{n:unmatched.length,names:unmatched.slice(0,3).map(s=>s.name).join(', ')+(unmatched.length>3?' …':'')}):'',skipped.length?t('자막이 아닌 파일 {n}개는 건너뛰었습니다.',{n:skipped.length}):''].filter(Boolean);
  toast((attached?t('자막 {n}개를 붙였습니다.',{n:attached}):t('붙인 자막이 없습니다.'))+(notes.length?' '+notes.join(' '):''),!attached);
  return attached;
}
const chaptersText=chapters=>(chapters||[]).map(c=>clock(c.t)+' '+c.title).join('\n');
/** Paste or edit a video's chapters; the sidebar outline is rebuilt from them. */
function chaptersDialog(record){
  modal(`<section class="youtube-dialog"><div class="dialog-heading"><h2>${t('목차(챕터)')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div>
    <p class="dialog-description">${t('YouTube 영상 설명란의 챕터 줄(예: <code>0:00 소개</code>)을 붙여넣으면 사이드바 목차가 챕터로 바뀝니다. 비우고 저장하면 영상 길이에 맞춘 시각 목차로 돌아갑니다.')}</p>
    <textarea class="youtube-chapters" data-chapters rows="9" spellcheck="false" placeholder="${t('0:00 소개&#10;1:23 첫 번째 주제&#10;12:05 두 번째 주제')}">${esc(chaptersText(record.metadata.youtube.chapters))}</textarea>
    <p class="dialog-status" data-chapters-status role="status"></p>
    <div class="dialog-actions"><button class="secondary-button" data-dialog-close>${t('취소')}</button><button class="primary-button" data-chapters-save>${t('저장')}</button></div></section>`,dialog=>{
    const area=$('[data-chapters]',dialog),status=$('[data-chapters-status]',dialog),save=$('[data-chapters-save]',dialog);
    const check=()=>{const found=parseChapters(area.value);status.textContent=!area.value.trim()?t('영상 길이에 맞춘 시각 목차를 씁니다.'):found.length?t('챕터 {n}개를 찾았습니다.',{n:found.length}):t('시간이 적힌 줄을 두 개 이상 찾지 못했습니다.');save.disabled=!!area.value.trim()&&!found.length;};
    area.oninput=check;check();
    save.onclick=safely(async()=>{
      save.disabled=true;
      try{const result=await rebuildYouTubeDocument(record,{chapters:parseChapters(area.value)});if(!result)return;dialog.close();await refreshLibrary();try{await dataFolder?.flush();}catch(error){showError(error);}if(result.reopen)await openRecord(result.record);toast(t('목차를 바꿨습니다.'));}
      finally{if(save.isConnected)save.disabled=false;}
    });
    requestAnimationFrame(()=>area.focus());
  });
}
function youtubeShortcutsDialog(rows){
  modal(`<section class="youtube-shortcuts"><div class="dialog-heading"><h2>${icon('youtube',20)} ${t('키보드 단축키')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div>
    <p class="dialog-description">${t('YouTube 플레이어와 같은 단축키입니다. 글자를 입력하는 칸에서는 동작하지 않습니다. 영상 화면을 눌러 YouTube 쪽에 키보드가 가 있을 때는 YouTube가 직접 처리합니다.')}</p>
    <div class="help-table-scroll"><table><thead><tr><th scope="col">${t('키')}</th><th scope="col">${t('동작')}</th></tr></thead><tbody>${rows.map(([key,label])=>`<tr><th scope="row"><kbd>${esc(key)}</kbd></th><td>${esc(label)}</td></tr>`).join('')}</tbody></table></div>
    <div class="dialog-actions"><button class="primary-button" data-dialog-close>${t('닫기')}</button></div></section>`);
}
function mountYouTube(tab){
  tab.youtube?.dispose();tab.youtube=null;
  if(!tab.reader?.metadata?.youtube)return;
  void youtubeUI().then(({YouTubePane,YOUTUBE_SHORTCUTS})=>{
    if(!tabs.includes(tab)||tab.closing||!tab.reader||tab.youtube)return;
    const record=()=>records.find(r=>r.id===tab.record.id)||tab.record;
    tab.youtube=new YouTubePane(tab,{
      onNote:(seconds,note)=>youtubeMomentDialog(tab,seconds,note),
      onDeleteNote:safely(async note=>{if(await confirmDialog(t('시점 메모를 삭제할까요?'),clock(note.videoAnchor.seconds)+' · '+note.text.slice(0,160),t('삭제'))){tab.reader.remove(note.id);await tab.queue.flush();toast(t('시점 메모를 삭제했습니다. 실행 취소로 되돌릴 수 있습니다.'));}}),
      // Playback position is a reading position: saved quietly, never as an annotation edit.
      onTime:now=>{tab.queue.schedule({background:true});if(now)void tab.queue.flush().catch(()=>{});},
      onBookmark:title=>{tab.reader.addBookmark(title);if(reader()===tab.reader){if(tab.reader.documentSidebarUI?.isConnected&&tab.reader.documentSidebarMode==='bookmarks')tab.reader.showDocumentSidebarView('bookmarks');else if(sidebarMode==='bookmarks')renderSidebar('bookmarks');}toast(t('이 장면을 북마크했습니다.'));},
      onChapters:()=>chaptersDialog(record()),
      onAttach:safely(async()=>{
        const files=await pickSubtitleFiles(true);if(!files.length)return;
        const self=record(),list=self.metadata.youtube.playlistId&&files.length>1?playlistRecords(self.metadata.youtube.playlistId):[self];
        await attachYouTubeSubtitles(files,list.some(r=>r.id===self.id)?list:[self,...list],{only:self});
      }),
      onShortcuts:()=>{if(!$('#dialog').open)youtubeShortcutsDialog(YOUTUBE_SHORTCUTS);},
      onNavigate:safely(async step=>{
        const self=record(),list=playlistRecords(self.metadata.youtube.playlistId||''),at=list.findIndex(r=>r.id===self.id),next=list[at+step];
        if(next)await openRecord(next);
      }),
    });
    const self=record(),list=self.metadata?.youtube?.playlistId?playlistRecords(self.metadata.youtube.playlistId):[],at=list.findIndex(r=>r.id===self.id);
    if(at>=0)tab.youtube.setSiblings(list[at-1]?.title||'',list[at+1]?.title||'');
    if(tab.pendingVideoNote){tab.youtube.revealNote(tab.pendingVideoNote,false);tab.pendingVideoNote=null;}
    // On a phone the sidebar would cover the video; the learner opens it when needed.
    if(innerWidth<=760&&activeId===tab.id&&!$('#sidebar').hidden)closeSidebar({remember:false});
  }).catch(showError);
}
function youtubeDialog(initialURL=''){youtubeMomentDialog(null,0,null,typeof initialURL==='string'?initialURL:'');}
function youtubeMomentDialog(tab=null,seconds=0,note=null,initialURL=''){
  let draft=note,savedRecord=null;
  const folderId=tab?(tab.record.folderId||''):libraryFolderId||'',candidates=()=>youtubeRecords().filter(r=>(r.folderId||'')===folderId);
  const target=(video,targetId)=>tab?.record||savedRecord||matchingVideoRecords(candidates(),video?.videoId,folderId).find(r=>r.id===targetId)||matchingVideoRecords(candidates(),video?.videoId,folderId)[0];
  openVideoNoteDialog({modal,videoId:tab?.reader.metadata.youtube.videoId||'',seconds,note,title:tab?.title||'',records:candidates(),initialURL,onError:showError,
    findNote:({video,seconds,targetId})=>{const record=target(video,targetId),opened=tabs.find(t=>t.record?.id===record?.id&&t.reader);return structuredClone(findVideoNote(opened?.reader.metadata||record?.metadata,video?.videoId,seconds));},
    ...(tab?{currentTime:()=>tab.youtube?.time()??seconds}:{onSubtitles:youtubeSubtitleDialog}),
    save:async({video,seconds,text,targetId,note:selectedNote,signal})=>{
      if(tab&&(!tabs.includes(tab)||tab.reader.disposed))throw Error(t('영상을 다시 열고 메모를 저장해주세요.'));
      const duration=tab?.youtube?.player?.getDuration?.();if(duration>0&&seconds>duration)throw Error(t('영상 길이({duration}) 안의 시점을 입력해주세요.',{duration:clock(duration)}));
      draft=makeVideoNote(video.videoId,seconds,text,selectedNote);
      let record=target(video,targetId);
      if(!record){
        const ui=await youtubeUI(),[info,thumbnail]=await Promise.all([ui.videoInfo(video.videoId),ui.thumbnailData(video.videoId)]);
        signal.throwIfAborted();
        record=await saveYouTubeRecord({title:info.title||t('YouTube 영상 {id}',{id:video.videoId}),youtube:{videoId:video.videoId,channel:info.channel,thumbnail},folderId,mediaTime:seconds,annotations:[draft]});savedRecord=record;
      }else{
        const opened=tabs.find(t=>t.record?.id===record.id&&t.reader);
        const current=await getDocument(record.id);signal.throwIfAborted();
        if(!current||current.trashedAt)throw Error(t('이 영상이 삭제되거나 휴지통으로 이동했습니다. 서재를 다시 확인해주세요.'));
        if((current.folderId||'')!==folderId||current.metadata.youtube?.videoId!==video.videoId)throw Error(t('영상의 폴더가 변경되었습니다. 서재에서 다시 열어주세요.'));
        const latest=opened?.reader.metadata||current.metadata,collision=findVideoNote(latest,video.videoId,seconds),previous=selectedNote&&latest.annotations.find(a=>a.id===selectedNote.id);
        if(selectedNote&&!previous)throw Error(t('이 메모가 이미 삭제되었습니다. 새 메모를 남겨주세요.'));
        if(collision&&collision.id!==draft.id)throw Error(t('전후 3초 이내의 메모가 생겼습니다. 시간을 다시 선택해 기존 메모를 확인해주세요.'));
        if(previous&&(previous.text!==selectedNote.text||previous.modified!==selectedNote.modified))throw Error(t('메모가 다른 곳에서 변경되었습니다. 닫았다가 다시 열어주세요.'));
        if(opened){
          const items=opened.reader.metadata.annotations,found=items.some(a=>a.id===draft.id);
          opened.reader.commit(found?items.map(a=>a.id===draft.id?draft:a):[...items,draft]);await opened.queue.flush();
        }else{
          const metadata=structuredClone(current.metadata),found=metadata.annotations.some(a=>a.id===draft.id);
          metadata.annotations=found?metadata.annotations.map(a=>a.id===draft.id?draft:a):[...metadata.annotations,draft];
          metadata.view={...metadata.view,mediaTime:seconds};
          record=await putDocumentRevision({...current,metadata,modified:Date.now()},{mustExist:true,checkpoint:false});cacheLibraryDocument(record);
          const sleeping=tabs.find(t=>t.asleep&&t.record?.id===record.id);if(sleeping)sleeping.history=null;
        }
      }
      return async()=>{
        await refreshLibrary();const opened=await openRecord(record);await opened.reader.ready;
        // Module mounting is asynchronous; keep the exact scene until the pane is ready.
        if(opened.youtube){opened.youtube.renderNotes();opened.youtube.revealNote(draft,false);}else opened.pendingVideoNote=draft;
        toast(t('시점 메모를 저장했습니다. 시간을 누르면 해당 장면부터 재생합니다.'));
      };
    },
  });
}
function youtubeSubtitleDialog(initialURL=''){
  const firstTime=!localStorage.getItem('librememo-youtube-guide-seen');
  modal(`<section data-youtube-dialog class="youtube-dialog"><div class="dialog-heading"><h2>${icon('youtube',20)} ${t('유튜브 영상에 주석 달기')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div>
    <div class="youtube-modes" role="group" aria-label="${t('주석 방식')}"><button type="button" data-youtube-mode="moments" aria-pressed="false">${icon('video-note',17)} ${t('시점 메모')}</button><button type="button" aria-pressed="true">${icon('subtitles',17)} ${t('자막에 주석')}</button></div>
    <p class="dialog-description">${t('YouTube 영상이나 재생목록 주소를 넣고, 받아 둔 자막 파일을 고르세요. 영상은 위에서 재생되고, 아래 자막에 형광펜·메모·북마크를 달 수 있습니다.')}</p>
    <label class="youtube-field"><span>${t('YouTube 주소')}</span><input type="url" data-youtube-url inputmode="url" autocomplete="off" spellcheck="false" placeholder="${t('https://www.youtube.com/watch?v=… 또는 재생목록 주소')}"></label>
    <p class="youtube-detect" data-youtube-detect aria-live="polite"></p>
    <div class="youtube-files"><button type="button" class="secondary-button" data-youtube-files>${icon('subtitles',16)} ${t('자막 파일 고르기')}</button><span data-youtube-file-list>${t('고른 자막 없음 · 나중에 붙여도 됩니다')}</span></div>
    <details class="youtube-chapter-box"><summary>${t('챕터 (선택) · 영상 설명란의 「0:00 소개」 같은 줄을 붙여넣으면 목차가 됩니다')}</summary>
      <textarea class="youtube-chapters" data-youtube-chapters rows="6" spellcheck="false" placeholder="${t('0:00 소개&#10;1:23 첫 번째 주제&#10;12:05 두 번째 주제')}"></textarea><p class="youtube-guide-note" data-youtube-chapter-status>${t('챕터가 없으면 10분이 넘는 영상은 길이의 1/10마다, 10분 이하인 영상은 1분마다 시각을 목차로 만듭니다.')}</p></details>
    <fieldset class="youtube-options"><legend>${t('옵션')}</legend>
      <label><input type="checkbox" data-youtube-folder checked> ${t('재생목록이면 재생목록 이름의 폴더를 만들고 영상마다 문서를 만들기')}</label>
      <label>${t('앞뒤로 건너뛰기')} <select data-youtube-skip>${[5,10,15].map(n=>`<option value="${n}">${t('{n}초',{n})}</option>`).join('')}</select></label>
    </fieldset>
    <details class="youtube-guide" ${firstTime?'open':''}><summary>${t('자막 파일 받는 방법 (Mac · Chrome)')}</summary>
      <p class="youtube-guide-buttons"><a class="secondary-button" href="${esc(SUBTITLE_EXTENSION)}" target="_blank" rel="noopener noreferrer">${icon('external',15)} ${t('확장 프로그램 설치')}</a><button type="button" class="secondary-button" data-youtube-open disabled>${icon('youtube',15)} ${t('YouTube에서 영상 열기')}</button></p>${guideHTML()}</details>
    <p class="dialog-status" data-youtube-status role="status"></p>
    <div class="dialog-actions"><button class="secondary-button" data-dialog-close>${t('취소')}</button><button class="primary-button" data-youtube-create disabled>${t('만들기')}</button></div></section>`,dialog=>{
    try{localStorage.setItem('librememo-youtube-guide-seen','1');}catch{}
    const $d=selector=>$(selector,dialog),url=$d('[data-youtube-url]'),status=$d('[data-youtube-status]'),create=$d('[data-youtube-create]'),chapterArea=$d('[data-youtube-chapters]');
    let files=[],parsed=null,busy=false;
    $d('[data-youtube-skip]').value=String(localStorage.getItem('librememo-youtube-skip')||5);
    $d('[data-youtube-skip]').onchange=event=>youtubeUI().then(ui=>ui.setSkipSeconds(Number(event.target.value)));
    const playlistMode=()=>!!parsed?.playlistId&&$d('[data-youtube-folder]').checked;
    const chapters=()=>playlistMode()?undefined:parseChapters(chapterArea.value);
    chapterArea.oninput=()=>{const found=parseChapters(chapterArea.value);$d('[data-youtube-chapter-status]').textContent=!chapterArea.value.trim()?t('챕터가 없으면 10분이 넘는 영상은 길이의 1/10마다, 10분 이하인 영상은 1분마다 시각을 목차로 만듭니다.'):found.length?t('챕터 {n}개를 찾았습니다. 사이드바 목차로 씁니다.',{n:found.length}):t('시간이 적힌 줄을 두 개 이상 찾지 못했습니다. 「0:00 소개」처럼 붙여넣어 주세요.');};
    const existing=()=>playlistMode()?playlistRecords(parsed.playlistId):parsed?.videoId?youtubeRecords().filter(r=>r.metadata.youtube.videoId===parsed.videoId):[];
    const update=()=>{
      parsed=parseYouTubeInput(url.value);
      const found=existing();
      $d('[data-youtube-detect]').textContent=!url.value.trim()?'':!parsed?t('YouTube 영상·재생목록 주소가 아닙니다.'):(playlistMode()?t('재생목록입니다. 폴더를 만들고 영상마다 문서를 만듭니다. 챕터는 각 영상의 「목차」에서 넣습니다.'):t('영상 1개입니다.'))+(found.length?t(' 이미 서재에 {n}개가 있어 고른 자막만 붙입니다.',{n:found.length}):'');
      $d('[data-youtube-open]').disabled=!parsed?.videoId;create.disabled=busy||!parsed||found.length&&!files.length;
      create.textContent=found.length?t('자막 붙이기'):t('만들기');
    };
    url.oninput=update;$d('[data-youtube-folder]').onchange=update;
    $d('[data-youtube-open]').onclick=()=>{if(parsed?.videoId)window.open(watchURL(parsed.videoId),'_blank','noopener');};
    $d('[data-youtube-files]').onclick=async()=>{const picked=await pickSubtitleFiles(true);if(!picked.length)return;files=picked;$d('[data-youtube-file-list]').textContent=files.length===1?files[0].name:t('{n}개 파일 · {names}',{n:files.length,names:files.slice(0,2).map(f=>f.name).join(', ')+(files.length>2?' …':'')});update();};
    create.onclick=safely(async()=>{
      if(busy||!parsed)return;busy=true;create.disabled=true;const say=text=>{if(status.isConnected)status.textContent=text;};
      try{
        const found=existing();
        if(found.length){say(t('자막을 붙이는 중…'));const attached=await attachYouTubeSubtitles(files,found,{only:found.length===1?found[0]:null,chapters:chapters()});if(attached)dialog.close();return;}
        const {subtitles,skipped}=files.length?await readSubtitleFiles(files):{subtitles:[],skipped:[]};
        if(files.length&&!subtitles.length)throw Error(t('고른 파일에서 자막(.srt, .vtt, .smi, .ass, .ssa)을 찾지 못했습니다.'));
        const ui=await youtubeUI();
        if(playlistMode()){
          say(t('재생목록을 읽는 중…'));
          const [ids,info]=await Promise.all([ui.playlistVideoIds(parsed.playlistId),ui.playlistInfo(parsed.playlistId)]);
          if(!ids.length)throw Error(t('재생목록에 영상이 없습니다.'));
          let done=0;say(t('영상 {n}개의 제목과 썸네일을 받는 중… {done}/{n}',{n:ids.length,done:0}));
          const videos=await ui.mapLimit(ids,4,async videoId=>{const [meta,thumbnail]=await Promise.all([ui.videoInfo(videoId),ui.thumbnailData(videoId)]);say(t('영상 {n}개의 제목과 썸네일을 받는 중… {done}/{n}',{n:ids.length,done:++done}));return {videoId,title:meta.title,channel:meta.channel,thumbnail};});
          const prefix=new RegExp('^'+(info.title||'￿').replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\s*[-:|·–—]\\s*','i');
          videos.forEach((v,i)=>{v.title=(v.title.replace(prefix,'').trim()||v.title||t('영상 {n}',{n:i+1}));});
          const {matches,unmatched}=matchSubtitleFiles(subtitles,videos);
          const parentId=libraryFolderId,taken=libraryFolders.filter(f=>f.parentId===parentId).map(f=>f.name),folderId=uid(),name=playlistFolderName(info.title,taken);
          await updateLibraryFolders((folders,documents)=>editLibraryFolders(folders,documents,{type:'create',id:folderId,parentId,name}));
          const base=Date.now();
          for(const [i,v] of videos.entries()){
            say(t('문서를 만드는 중… {done}/{n}',{done:i+1,n:videos.length}));
            // Earlier videos get later times, so "newest first" lists the playlist in order.
            await saveYouTubeRecord({title:v.title,youtube:{videoId:v.videoId,playlistId:parsed.playlistId,index:i,playlistTitle:info.title,channel:v.channel||info.channel,thumbnail:v.thumbnail},subtitle:matches.get(v.videoId)||null,folderId,created:base-i*1000});
          }
          dialog.close();libraryFolderId=folderId;await refreshLibrary();activate('library');
          try{await dataFolder?.flush();}catch(error){showError(error);}
          toast(t('「{name}」 폴더에 영상 {n}개를 만들었습니다.',{name,n:videos.length})+t(' 자막 {n}개를 붙였습니다.',{n:matches.size})+(unmatched.length?t(' 영상을 찾지 못한 자막 {n}개는 각 영상의 「자막 붙이기」로 붙여주세요.',{n:unmatched.length}):'')+(skipped.length?t(' 자막이 아닌 파일 {n}개는 건너뛰었습니다.',{n:skipped.length}):''));
          return;
        }
        say(t('영상 정보를 받는 중…'));
        const [meta,thumbnail]=await Promise.all([ui.videoInfo(parsed.videoId),ui.thumbnailData(parsed.videoId)]);
        const title=meta.title||t('YouTube 영상 {id}',{id:parsed.videoId}),video={videoId:parsed.videoId,title};
        const subtitle=subtitles.length>1?(matchSubtitleFiles(subtitles,[video]).matches.get(parsed.videoId)||subtitles[0]):subtitles[0]||null;
        const record=await saveYouTubeRecord({title,youtube:{videoId:parsed.videoId,playlistId:parsed.playlistId,channel:meta.channel,thumbnail,chapters:chapters()},subtitle,mediaTime:parsed.start});
        dialog.close();renderLibrary();await openRecord(record);
        try{await dataFolder?.flush();}catch(error){showError(error);}
        toast(subtitle?t('영상과 자막을 열었습니다. 자막의 시각을 누르면 그 장면으로 갑니다.'):t('영상을 열었습니다. 영상 막대의 「자막 붙이기」로 자막 파일을 붙이세요.'));
      }catch(error){say(error.message||String(error));throw error;}
      finally{busy=false;if(create.isConnected)update();}
    });
    $d('[data-youtube-mode="moments"]').onclick=()=>{const link=url.value;dialog.close();youtubeDialog(link);};
    if(initialURL){url.value=initialURL;update();}requestAnimationFrame(()=>url.focus());
  });
}
function duplicateImportDialog(local, matches) {
  const choices=[...matches].sort((a,b)=>Number(!!b.metadata?.annotations?.length)-Number(!!a.metadata?.annotations?.length)||(b.modified||0)-(a.modified||0));
  const options=choices.map((record,index)=>{
    const stamp=new Date(record.modified||record.created||Date.now()).toLocaleString(locale());
    return `<option value="${esc(record.id)}">${index+1}. ${esc(record.title||record.name)} · ${t('주석 {n}개',{n:record.metadata?.annotations?.length||0})} · ${esc(stamp)}</option>`;
  }).join('');
  return new Promise(resolve=>modal(`<form method="dialog" data-duplicate-import><div class="dialog-heading"><h2>${t('이미 불러온 문서입니다')}</h2></div><p class="dialog-description">${t('<strong>{name}</strong> 파일은 이미 보관함에 있습니다. 새롭게 열어 별도의 주석을 시작할까요?',{name:esc(local.name)})}</p><p class="dialog-description small">${t('새롭게 열면 주석과 북마크가 없는 독립 사본을 만듭니다. 기존 문서와 주석, 원본 파일은 변경하지 않습니다.')}</p><label class="duplicate-import-target">${t('기존 주석 파일')}<select id="duplicate-import-target" aria-label="${t('기존 주석 파일')}">${options}</select></label><div class="dialog-actions duplicate-import-actions"><button class="secondary-button" value="cancel" autofocus>${t('취소')}</button><button class="secondary-button" value="new">${t('새롭게 열기')}</button><button class="primary-button" value="existing">${t('기존의 주석 파일로 가기')}</button></div></form>`,dialog=>{
    $('[data-duplicate-import]',dialog).addEventListener('keydown',event=>{if(event.key==='Escape')event.stopPropagation();});
    dialog.addEventListener('close',()=>resolve({action:['new','existing'].includes(dialog.returnValue)?dialog.returnValue:'cancel',id:$('#duplicate-import-target').value}),{once:true});
  }));
}
function openLocalFile(input,parentId=libraryFolderId) {
  if(startupPending||['saving','applying','reloading'].includes(document.documentElement.dataset.appUpdate))return Promise.resolve(null);
  if(folderSetupPending&&document.documentElement.dataset.storageSetup==='paused')return Promise.resolve(null);
  if(folderSetupPending)return new Promise(resolve=>folderSetupWaiters.push(resolve)).then(connected=>connected?openLocalFile(input,parentId):null);
  // File picker, input, drop and launch events share one queue. Concurrent
  // imports must not overwrite a pending three-way choice or miss each other.
  const pending=localImportQueue.then(()=>importLocalFile(input,parentId));
  localImportQueue=pending.catch(()=>{});return pending;
}
async function importLocalFile(input,parentId) {
  try{
    $('#status-left').textContent=t('문서를 읽고 중복을 확인하는 중…');
    const local=await readLocalHTML(input,{native:true,allowScripts:true,identify:false});
    local.libraryFolderId=parentId;
    const matches=await findLocalDuplicates(local,await listDocuments(),getDocument);
    if(matches.length){
      const legacy=matches.filter(record=>!record.sourceIdentity);
      if(legacy.length){
        const identity=await identifyLocalFile(local);
        for(const record of legacy){
          try{
            const saved=await putDocumentSourceIdentity(record.id,identity);
            if(saved)record.sourceIdentity=saved.sourceIdentity;
          }catch{toast(t('파일은 확인했지만 확인 결과를 보관하지 못했습니다. 다음에는 다시 검사합니다.'),true);}
        }
      }
      const choice=await duplicateImportDialog(local,matches);
      if(choice.action==='cancel')return null;
      if(choice.action==='existing'){
        const record=matches.find(record=>record.id===choice.id);
        if(!record)throw new Error(t('기존 주석 문서를 선택해주세요.'));
        return await openRecord(record);
      }
      local.freshAnnotations=true;
    }
    $('#status-left').textContent=t('문서를 준비하는 중…');
    await new Promise(resolve=>setTimeout(resolve,0));
    return await createDocument(local.snapshot,local.handle,local.name,local);
  }finally{if(activeId==='library')renderLibrary();else updateChrome();}
}
async function savePage() {
  if(activeId==='execution')return copyAppURL();
  const tab=active();if(!tab)return;
  if(tab.reader)return exportDocument(tab);
  if(tab.external)return pasteTextDialog(tab);
  return capturePage(tab);
}
async function capturePage(tab) {
  if(isWebSearch(tab.url))return pasteTextDialog(tab);
  if(tab.capturing)return tab.capturing;
  const saving=(async()=>{
    let snapshot;
    try{
      const live=browserDocument(tab);
      snapshot=live?await HTMLMemoCapture.captureDocument(live):await readWebPage(tab.url);
    }catch(error){
      webHelpDialog(tab,t('직접 가져오지 못했습니다. 사이트의 읽기 제한, 로그인 또는 네트워크 상태를 확인하세요. {error}',{error:error.message||''}));
      return false;
    }
    // The app's own library is sufficient. A file picker is only needed for
    // an explicit export; a previously chosen folder remains optional.
    const saved=await createDocument(snapshot);return !saved?.queue?.error;
  })();
  tab.capturing=saving;renderBrowserState(tab);if(active()===tab)updateChrome();
  try{return await saving;}finally{tab.capturing=null;renderBrowserState(tab);if(active()===tab)updateChrome();}
}
async function exportDocument(tab) {
  if(tab.reader.bookIntegrity?.complete===false)throw Error(tab.reader.bookIntegrity.message);
  const {openDocumentExport}=await import('./document-export.js');
  openDocumentExport(tab,{modal,getDocument,toast});
}
function pickAnnotationsFile() {
  const types=[{description:t('주석/북마크 파일'),accept:{'text/html':['.html','.htm'],'application/zip':['.librememo']}}];
  if(openPicker())return window.showOpenFilePicker({types}).then(([handle])=>handle.getFile(),error=>{if(['SecurityError','NotSupportedError'].includes(error.name))return inputFile();throw error;});
  return inputFile();
  function inputFile(){return new Promise(resolve=>{const input=document.createElement('input');input.type='file';input.accept='.html,.htm,.librememo,text/html';input.onchange=()=>resolve(input.files[0]||null);input.oncancel=()=>resolve(null);input.click();});}
}
async function importAnnotationsFile(tab, preselected = null) {
  if(!tab?.reader)return;
  if(tab.reader.bookIntegrity?.complete===false)throw Error(tab.reader.bookIntegrity.message);
  let file=preselected;
  if(!file){
    try{file=await pickAnnotationsFile();}catch(error){if(error?.name==='AbortError')return;throw error;}
  }
  if(!file)return;
  const {openAnnotationsImport}=await import('./document-export.js');
  await openAnnotationsImport(tab,file,{
    modal,
    getDocument,
    checkpointAnnotations,
    onApplied:()=>{if(active()===tab&&sidebarMode)renderSidebar(sidebarMode);},
    toast,
  });
}

function webContext(){return active()?.type==='browser'?active():tabs.includes(lastWebTab)?lastWebTab:null;}
function externalURL(url){return new URL(url).origin!==location.origin;}
function focusBrowserTab(tab){
  const state=browserTabs.open(tab.id,tab.url);lastWebTab=tab;tab.browserState=state;tab.away=state==='opened'||state==='focused';tab.returned=false;
  renderBrowserState(tab);return state;
}
function resumeBrowser(){
  if(document.hidden||!lastWebTab?.away||!tabs.includes(lastWebTab))return;
  lastWebTab.away=false;lastWebTab.returned=true;renderBrowserState(lastWebTab);
  if(reader())toast(t('읽던 문서로 돌아왔습니다. 복사한 글은 내 서재 → 텍스트 붙여넣기로 가져오세요.'));
}
function renderExternalTab(tab){
  const search=isWebSearch(tab.url);
  tab.host.innerHTML=`<div class="browser-handoff"><div class="handoff-heading">${icon('external',32)}<p class="eyebrow">CHROME · HTMLMEMO</p><h2>${search?t('검색은 Chrome에서, 메모는 여기서.'):t('웹 탐색은 Chrome에서, 주석은 여기서.')}</h2><p data-single-file-guide>${t('외부 사이트는 이 앱을 연 브라우저의 일반 탭에서 엽니다.<br>브라우저의 페이지 저장에서 <strong>Webpage, Single File</strong>(웹페이지, 단일 파일 · .mhtml) 형식을 선택한 다음, LibreMemo에서 여세요.')}</p></div><p class="web-notice" data-web-status role="status"></p><div class="web-actions"><button class="primary-button" data-browser-focus>${t('브라우저로 전환')} ${icon('external',15)}</button><button class="secondary-button" data-browser-paste>${t('글 붙여넣고 주석 달기')}</button><button class="secondary-button" data-browser-import>${t('파일 가져오기')}</button></div><p class="handoff-return">${t('Chrome 탭에서 필요한 글을 복사한 뒤 LibreMemo 탭으로 돌아오세요.<br>읽던 문서와 주석은 그대로 유지됩니다. <kbd>Ctrl/⌘ Shift V</kbd>로 붙여넣기 창을 바로 열 수 있습니다.')}</p><details class="handoff-details"><summary>${t('보낸 주소 · 직접 가져오기')}</summary><a data-open-external href="${esc(tab.url)}" target="_blank" rel="noopener noreferrer">${esc(tab.url)} ${icon('external',13)}</a><p>${t('이 주소는 LibreMemo에서 마지막으로 보낸 주소입니다. Chrome에서 이동한 현재 주소는 읽지 않습니다. 검색 결과의 글을 가져올 때는 붙여넣기 창에 실제 원문 주소를 넣으세요.')}</p><button class="secondary-button" data-capture${search?' disabled':''}>${t('이 주소에서 직접 저장')}</button><p>${t('검색 페이지는 직접 저장하지 않습니다. 일반 페이지도 사이트가 읽기를 허용할 때만 저장됩니다.')}</p></details></div>`;
  $('[data-browser-focus]',tab.host).onclick=()=>focusBrowserTab(tab);
  $('[data-browser-paste]',tab.host).onclick=()=>pasteTextDialog(tab);
  $('[data-browser-import]',tab.host).onclick=safely(importFiles);
  $('[data-capture]',tab.host).onclick=safely(()=>capturePage(tab));
}
async function openBrowser(input,forceNew=true){
  if(/^file:/i.test(input.trim())){await importFiles();return;}
  const url=normalizeURL(input),current=active(),external=externalURL(url);
  const existing=tabs.find(tab=>tab.type==='browser'&&tab.url===url);
  if(existing){if(!current?.reader)activate(existing.id);else renderTabs();if(existing.external)focusBrowserTab(existing);return existing;}
  if(!forceNew&&current?.type==='browser'&&current.external===external){await navigate(current,url);return current;}
  const tab={id:uid(),type:'browser',title:isWebSearch(url)?t('웹 검색'):displayHost(url),url,history:[url],cursor:0,readable:false,loading:!external,external};
  tab.host=createHost(tab.id,'browser');tabs.push(tab);
  if(external){
    renderExternalTab(tab);if(!current?.reader)activate(tab.id);else{renderTabs();updateChrome();}
    focusBrowserTab(tab);return tab;
  }
  tab.host.innerHTML=`<div class="browser-note"><span>${icon('globe',15)} ${t('앱 문서 미리보기')}</span><a class="text-button" data-open-external href="${esc(url)}" target="_blank" rel="noopener noreferrer">${t('새 탭에서 열기')} ${icon('external',13)}</a><button class="text-button" data-capture>${t('페이지 저장')} ${icon('save',13)}</button><button class="text-button" data-web-help>${t('가져오기 안내')}</button></div><div class="web-status" data-web-status role="status"></div><iframe class="browser-frame" title="${t('앱 문서 미리보기')}" sandbox="allow-same-origin" referrerpolicy="no-referrer"></iframe>`;
  tab.frame=$('iframe',tab.host);
  tab.frame.addEventListener('load',()=>{
    tab.loading=false;const doc=browserDocument(tab);tab.readable=!!doc;
    if(doc){
      tab.title=doc.title||displayHost(tab.url);
      const next=doc.location.href;if(next!==tab.url){tab.url=next;tab.history.splice(tab.cursor+1);tab.history.push(next);tab.cursor++;}
      tab.boundDocs ||= new WeakSet();
      if(!tab.boundDocs.has(doc)){
        tab.boundDocs.add(doc);
        doc.addEventListener('click',event=>{
          if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
          const link=event.target.closest?.('a[href]');
          if(link&&/^https?:/.test(link.href)){event.preventDefault();safely(()=>link.target==='_blank'||externalURL(link.href)?openBrowser(link.href):navigate(tab,link.href))();}
        });
      }
    }
    renderBrowserState(tab);renderTabs();if(active()===tab)updateChrome();
  });
  $('[data-capture]',tab.host).onclick=safely(()=>capturePage(tab));
  $('[data-web-help]',tab.host).onclick=()=>webHelpDialog(tab);
  activate(tab.id);renderBrowserState(tab);tab.frame.src=url;return tab;
}
function browserDocument(tab){
  if(tab.external||tab.loading)return null;
  try{const doc=tab.frame?.contentDocument;return doc?.documentElement&&/^https?:/.test(doc.location?.href||'')?doc:null;}catch{return null;}
}
function renderBrowserState(tab){
  const status=$('[data-web-status]',tab.host),capture=$('[data-capture]',tab.host);if(!status)return;
  if(tab.external){
    const unavailable=tab.browserState==='blocked'||tab.browserState==='unavailable';
    status.textContent=unavailable?t('탭 열기 또는 전환이 제한됐습니다. 아래 「보낸 주소」의 링크를 눌러 직접 여세요.'):tab.returned?t('복사한 글을 붙여넣거나 저장한 HTML을 가져오세요.'):t('브라우저 탭으로 보냈습니다.');
    $('[data-browser-focus]',tab.host).textContent=browserTabs.available(tab.id)?t('브라우저로 전환'):t('브라우저에서 다시 열기');
    capture.disabled=!!tab.capturing||isWebSearch(tab.url);
    return;
  }
  status.textContent=tab.capturing?t('읽기용 사본을 준비하는 중…'):tab.readable?t('이 페이지는 앱에서 저장할 수 있습니다. 페이지 저장 후 바로 주석을 남기세요.'):t('앱 문서를 준비하는 중입니다. 외부 사이트는 브라우저 탭에서 엽니다.');
  capture.disabled=!!tab.capturing;$('[data-open-external]',tab.host).href=tab.url;
}
async function navigate(tab,url){
  if(tab.capturing){toast(t('가져오기가 끝난 뒤 주소를 이동해주세요.'));return;}
  url=normalizeURL(url);if(externalURL(url)!==tab.external)return openBrowser(url);
  tab.url=url;tab.title=isWebSearch(url)?t('웹 검색'):displayHost(url);tab.history.splice(tab.cursor+1);tab.history.push(url);tab.cursor++;
  if(tab.external){renderExternalTab(tab);renderTabs();updateChrome();focusBrowserTab(tab);return;}
  tab.readable=false;tab.loading=true;tab.frame.src=url;renderBrowserState(tab);renderTabs();updateChrome();
}
function toolbarButton(action,name,label,extra='',content=icon(name,18)) {return `<button class="tool-button" data-action="${action}" aria-label="${label}" title="${label}" ${extra}>${content}</button>`;}
function penSettingsButton() {return toolbarButton('palette','palette',t('펜과 색상'),'','<span class="pen-settings-lines" aria-hidden="true"><span class="pen-settings-stroke"></span><span class="pen-settings-highlight"></span><span class="pen-settings-duration"><span class="pen-settings-alpha"></span></span></span>');}
function annotationToolFamily(tool) {return {area:'highlight','area-underline':'underline',text:'note','rect-filled':'rect'}[tool]||tool;}
function annotationColorKey(r) {return annotationToolFamily(r.tool)==='highlight'?'highlightColor':'color';}
function annotationColor(r) {return r[annotationColorKey(r)];}
function annotationToolMode(r) {return r.tool==='rect'&&r.rectFill?'rect-filled':r.tool;}
function annotationToolModes(group) {
  return {
    highlight:{title:t('형광펜'),key:'H',modes:[['highlight','highlight',t('글자 형광펜'),t('선택한 글자를 따라 표시')],['area','area',t('영역 형광펜'),t('원하는 영역을 드래그해 표시')]]},
    underline:{title:t('밑줄'),key:'U',modes:[['underline','underline',t('글자 밑줄'),t('선택한 글자를 따라 표시')],['area-underline','area-underline',t('영역 밑줄'),t('원하는 위치에 직접 그리기')]]},
    note:{title:t('메모 · 텍스트'),key:'N',modes:[['note','note',t('메모 상자'),t('상자 안에 메모 쓰기')],['text','text',t('자유 텍스트'),t('배경 상자 없이 글자만 쓰기')]]},
    rect:{title:t('사각형'),key:'R',modes:[['rect','rect',t('채움 없음'),t('테두리만 그리기')],['rect-filled','rect-filled',t('채움 있음'),t('형광펜/채움 투명도로 내부 채우기')]]},
    eraser:{title:t('지우개'),key:'E',modes:[['eraser','eraser',t('개별 주석 지우기'),t('지울 주석을 직접 선택')],['clear','trash',t('주석 모두 지우기'),t('확인한 뒤 전체 삭제 · 실행 취소 가능'),true]]},
  }[group];
}
function showAnnotationToolModes(group, keyboard = false) {
  const r=reader(),definition=annotationToolModes(group);if(!r||!definition)return;
  const current=annotationToolFamily(r.tool)===group?annotationToolMode(r):r.toolChoices?.[group]||group;
  showPopover('tool-mode-'+group,`<div class="popover-heading"><h3>${t('{tool} 방식',{tool:definition.title})}</h3><button type="button" class="icon-button popover-close" data-popover-close aria-label="${t('{tool} 방식 닫기',{tool:definition.title})}">${icon('close',16)}</button></div><div class="annotation-tool-modes" role="menu" aria-label="${t('{tool} 방식',{tool:definition.title})}">${definition.modes.map(([id,name,label,hint,command])=>`<button type="button" class="menu-button${command?' danger':''}" role="${command?'menuitem':'menuitemradio'}" data-tool-mode="${id}" ${command?`data-tool-command${!r.metadata.annotations.length?' disabled':''}`:`aria-checked="${id===current}"`}>${icon(name,18)}<span><strong>${label}</strong><small>${hint}</small></span>${!command&&id===current?icon('check',14):''}</button>`).join('')}</div>`,()=>{
    const pop=$('#tool-popover'),trigger=$(`[data-action="${group}"]`,$('#toolbar'));
    trigger?.setAttribute('aria-expanded','true');
    $$('[data-tool-mode]',pop).forEach(button=>button.onclick=()=>toolAction(button.dataset.toolMode));
    pop.onkeydown=event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closePopover();trigger?.focus();return;}
      if(event.key==='Tab'){closePopover();return;}
      if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();const items=$$('[data-tool-mode]',pop).filter(item=>!item.disabled),at=items.indexOf(document.activeElement);
      items[event.key==='Home'?0:event.key==='End'?items.length-1:(at+(event.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();
    };
    if(keyboard)($('[aria-checked=true]',pop)||$('[data-tool-mode]',pop))?.focus();
  });
}
function renderToolbar() {
  const r=reader();if(!r||!r.doc)return;
  $('#toolbar').hidden=false;
  $('#toolbar').innerHTML=`<button class="toolbar-grip" aria-label="${t('툴바 이동')}">${icon('grip',14)}</button><span class="tool-group">${toolbarButton('select','select',t('선택 / 읽기 (V) · 주석을 드래그해 이동'))}${toolbarButton('pen','pen',t('펜 (P)'))}${toolbarButton('highlight','highlight',t('형광펜 (H)'))}${toolbarButton('underline','underline',t('밑줄 (U)'))}${toolbarButton('rect','rect',t('사각형 (R)'))}${toolbarButton('eraser','eraser',t('지우개 (E)'))}${toolbarButton('note','note',t('메모 (N)'))}${penSettingsButton()}<span class="tool-group toolbar-history">${toolbarButton('undo','undo',t('실행 취소 (Ctrl/⌘ Z)'))}${toolbarButton('redo','redo',t('다시 실행 (Ctrl/⌘ Shift Z)'))}</span>${toolbarButton('more','more',t('더 많은 도구'))}</span>`;
  $$('[data-action]',$('#toolbar')).forEach(button=>{
    const action=button.dataset.action,modes=annotationToolModes(action);
    button.onpointerdown=e=>{const selection=action==='note'?r.doc.getSelection?.():null;if(e.pointerType==='mouse'||(selection?.rangeCount&&!selection.isCollapsed))e.preventDefault();};
    button.onclick=()=>{
      // A fresh text selection must still be annotated on every click, even when
      // this tool (or its area variant) was already selected. Options remain on ↓.
      const selection=action==='note'?r.doc.getSelection?.():null;
      if(selection?.rangeCount&&!selection.isCollapsed)return toolAction(action);
      if(['highlight','underline'].includes(action)&&r.selection?.quote?.trim())return toolAction(action);
      if(modes&&annotationToolFamily(r.tool)===action)return showAnnotationToolModes(action);
      return toolAction(modes?(r.toolChoices?.[action]||action):action);
    };
    if(modes){
      button.classList.add('tool-has-modes');button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-expanded','false');
      button.onkeydown=event=>{if(event.key==='ArrowDown'){event.preventDefault();event.stopPropagation();showAnnotationToolModes(action,true);}};
      button.oncontextmenu=event=>{event.preventDefault();showAnnotationToolModes(action);};
    }
  });
  bindToolbarDrag();updateToolbarState();
  applyToolbarPosition();
}
function updateToolbarState() {
  const r=reader();if(!r)return;
  $$('[data-action]',$('#toolbar')).forEach(button=>{
    const action=button.dataset.action,selected=action===annotationToolFamily(r.tool);button.classList.toggle('active',selected);
    if(['select','pen','highlight','underline','rect','eraser','note'].includes(action))button.setAttribute('aria-pressed',String(selected));
    const definition=annotationToolModes(action);
    if(definition){
      const mode=definition.modes.find(([id])=>id===(selected?annotationToolMode(r):r.toolChoices?.[action]))||definition.modes[0];
      button.innerHTML=icon(mode[1],18);button.title=t('{tool}: {mode} ({key}) · 다시 누르거나 ↓ 키로 방식 선택',{tool:definition.title,mode:mode[2],key:definition.key});
      button.setAttribute('aria-label',button.title);
    }
  });
  const undo=$('[data-action="undo"]',$('#toolbar'));if(undo)undo.disabled=!r.history.canUndo;
  const redo=$('[data-action="redo"]',$('#toolbar'));if(redo)redo.disabled=!r.history.canRedo;
  r.updateReadingControls?.();
  const palette=$('[data-action="palette"]',$('#toolbar'));
  if(palette){
    palette.style.setProperty('--tool-color',r.color);palette.style.setProperty('--tool-highlight-color',r.highlightColor);palette.style.setProperty('--tool-opacity',r.opacity);palette.style.setProperty('--tool-width-preview',(1+(Math.min(18,Math.max(1,r.width))-1)*5/17).toFixed(2)+'px');
    palette.style.setProperty('--tool-time-preview',({0:100,3:25,10:50,30:75}[r.penTTL]??100)+'%');
    palette.title=t('펜과 색상 · 펜 색상 {color} · 굵기 {width}px · 형광펜 색상 {highlight} · 형광펜/채움 투명도 {opacity}% · 펜 표시 시간 {ttl}',{color:r.color.toUpperCase(),width:r.width,highlight:r.highlightColor.toUpperCase(),opacity:Math.round(r.opacity*100),ttl:r.penTTL?t('{n}초',{n:r.penTTL}):t('영구 저장')});
    palette.setAttribute('aria-label',palette.title);
  }
}
function closePopover() {popoverName='';$('#tool-popover').cancelPaletteDrag?.();$('#tool-popover').hidden=true;$('#tool-popover').onkeydown=null;$$('.tool-has-modes',$('#toolbar')).forEach(button=>button.setAttribute('aria-expanded','false'));}
function positionPopover() {
  const pop=$('#tool-popover');
  if(pop.classList.contains('palette-popover')&&pop.palettePosition){placePalettePopover(pop,pop.palettePosition);return;}
  if(pop.readingAnchor?.isConnected&&popoverName==='zoom'){
    const button=pop.readingAnchor,rect=button.getBoundingClientRect();let right=rect.right,top=rect.top,bottom=rect.bottom;
    if(button.ownerDocument!==document){
      const frame=reader()?.frame;if(!frame)return;
      const bounds=frame.getBoundingClientRect(),scale=bounds.width/frame.offsetWidth;
      right=bounds.left+right*scale;top=bounds.top+top*scale;bottom=bounds.top+bottom*scale;
    }
    pop.style.left=Math.max(10,Math.min(innerWidth-pop.offsetWidth-10,right-pop.offsetWidth))+'px';
    pop.style.top=Math.max(8,Math.min(innerHeight-pop.offsetHeight-8,bottom+6+pop.offsetHeight<=innerHeight-8?bottom+6:top-pop.offsetHeight-6))+'px';
    return;
  }
  const bar=$('#toolbar').getBoundingClientRect();pop.style.left=Math.max(10,Math.min(innerWidth-pop.offsetWidth-10,bar.left+bar.width-pop.offsetWidth))+'px';
  const above=bar.top-pop.offsetHeight-10;pop.style.top=(above>8?above:Math.min(innerHeight-pop.offsetHeight-8,bar.bottom+10))+'px';
}
function placePalettePopover(pop,position) {
  const {width,height}=pop.getBoundingClientRect();
  const x=Math.max(10,Math.min(Math.max(10,innerWidth-width-10),position.x));
  const y=Math.max(8,Math.min(Math.max(8,innerHeight-height-8),position.y));
  pop.palettePosition={x,y};pop.style.left=x+'px';pop.style.top=y+'px';
}
function bindPaletteDrag(pop) {
  if(pop.paletteDragBound)return;pop.paletteDragBound=true;
  let drag=null;
  const finish=event=>{
    if(!drag||(event&&event.pointerId!==drag.id))return;
    const id=drag.id;drag=null;pop.classList.remove('palette-dragging');
    try{if(pop.hasPointerCapture?.(id))pop.releasePointerCapture(id);}catch{/* The browser may already have released capture. */}
  };
  pop.cancelPaletteDrag=()=>finish();
  pop.addEventListener('pointerdown',event=>{
    if(drag||pop.hidden||!pop.classList.contains('palette-popover')||!event.target.closest('[data-palette-drag]')||event.target.closest('button,input,select,textarea,a')||event.button!==0||event.isPrimary===false)return;
    event.preventDefault();const rect=pop.getBoundingClientRect();drag={id:event.pointerId,x:event.clientX,y:event.clientY,left:rect.left,top:rect.top};
    pop.classList.add('palette-dragging');try{pop.setPointerCapture(event.pointerId);}catch{/* Keep pointer handling within the panel if capture is unavailable. */}
  });
  pop.addEventListener('pointermove',event=>{
    if(!drag||event.pointerId!==drag.id)return;
    placePalettePopover(pop,{x:drag.left+event.clientX-drag.x,y:drag.top+event.clientY-drag.y});
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture'])pop.addEventListener(type,finish);
  pop.addEventListener('keydown',event=>{
    if(!event.target.matches('[data-palette-drag]')||!pop.classList.contains('palette-popover')||event.ctrlKey||event.metaKey||event.altKey)return;
    const direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];if(!direction)return;
    event.preventDefault();event.stopPropagation();const rect=pop.getBoundingClientRect(),step=event.shiftKey?40:10;
    placePalettePopover(pop,{x:rect.left+direction[0]*step,y:rect.top+direction[1]*step});
  });
}
function showPopover(name,html,bind=()=>{},readingAnchor=null) {
  if(popoverName===name){closePopover();return;}
  $('#tool-popover').cancelPaletteDrag?.();
  $('#tool-popover').onkeydown=null;$$('.tool-has-modes',$('#toolbar')).forEach(button=>button.setAttribute('aria-expanded','false'));
  $('#tool-popover').removeAttribute('aria-label');$('#tool-popover').removeAttribute('role');
  if(name==='zoom'){$('#tool-popover').setAttribute('role','dialog');$('#tool-popover').setAttribute('aria-label',t('확대 · 축소'));}
  // A notice must not sit over the menu it just made room for; errors stay until they time out.
  if(!$('#toast').classList.contains('error'))$('#toast').hidden=true;
  popoverName=name;$('#tool-popover').readingAnchor=readingAnchor;$('#tool-popover').classList.toggle('selection',name==='selection');$('#tool-popover').classList.toggle('palette-popover',name==='palette');$('#tool-popover').innerHTML=html;$('#tool-popover').hidden=false;positionPopover();
  $$('[data-popover-close]',$('#tool-popover')).forEach(button=>button.onclick=closePopover);
  bind();
}
function getAllPalettes() {
  return [...PRESET_PALETTES, ...(preferences.annotation.customPalettes || [])];
}
function getActivePalette() {
  const all = getAllPalettes();
  const id = preferences.annotation.paletteId || PRESET_PALETTES[0].id;
  return all.find(p => p.id === id) || PRESET_PALETTES[0];
}
function bindHighlightColorNames(pop, palette, names, reader) {
  const editor = $('#highlight-color-names', pop), form = $('form', editor);
  editor.ontoggle = () => {
    if (!editor.open || form.childElementCount) return;
    form.innerHTML = palette.colors.map(color => `<label class="highlight-name-row">
      <span class="highlight-name-sample" style="--swatch:${color}" aria-hidden="true"></span>
      <span>${color.toUpperCase()}</span>
      <input type="text" data-highlight-color-name="${color}" aria-label="${t('{color} 형광펜 색 이름',{color:color.toUpperCase()})}" autocomplete="off" maxlength="${HIGHLIGHT_NAME_LENGTH}" value="${esc(names.get(color) || '')}" placeholder="${t('이름')}">
    </label>`).join('') + `<button type="submit" class="palette-mini-btn primary" data-save-highlight-names>${t('이름 저장')}</button>`;
    positionPopover();
  };
  form.onsubmit = safely(event => {
    event.preventDefault();
    const current = getActivePalette();
    if (current.id !== palette.id) {
      renderPalettePopoverContent(reader);
      throw Error(t('선택한 팔레트가 바뀌었습니다. 현재 팔레트를 확인해주세요.'));
    }
    const saved = preferences.annotation.highlightColorNames;
    const next = {...saved[palette.id]};
    for (const input of $$('[data-highlight-color-name]', form)) {
      const color = input.dataset.highlightColorName, name = input.value.trim();
      const original = names.get(color) || '', latest = next[color] || '';
      if (name === original) continue;
      if (latest !== original && name !== latest) {
        throw Error(t('다른 창에서 이 색 이름을 변경했습니다. 팔레트를 다시 열어 확인해주세요.'));
      }
      if (name) next[color] = name;
      else delete next[color];
    }
    changePreferences({annotation:{highlightColorNames:{...saved,[palette.id]:next}}});
    renderPalettePopoverContent(reader);
    $('#highlight-color-names summary', pop).focus({preventScroll:true});
    toast(t('형광펜 색 이름을 저장했습니다.'));
  });
}
function highlightAlphaHex(opacity) {
  return Math.round(Math.max(0.1, Math.min(0.9, Number(opacity) || 0.35)) * 255).toString(16).padStart(2, '0');
}
function renderTempHighlightCandidates(activeHex, opacity, attr = 'data-temp-highlight-color') {
  const alpha = highlightAlphaHex(opacity), current = (activeHex || '').toLowerCase();
  return `<div class="temp-highlight-grid">${TEMP_HIGHLIGHT_YELLOW_CANDIDATES.map((c, idx) => `<button type="button" class="temp-highlight-choice ${current === c.color ? 'chosen' : ''}" ${attr}="${c.color}" style="--swatch:${c.color};--temp-hl-fill:${c.color}${alpha}" title="${esc(`${idx + 1}. ${c.name} (${c.color.toUpperCase()})`)}" aria-label="${esc(`${idx + 1}. ${c.name} ${c.color.toUpperCase()}`)}"><span class="temp-highlight-head"><i class="temp-highlight-dot" aria-hidden="true"></i><span class="temp-highlight-name">${idx + 1}. ${esc(c.name)}</span></span><span class="temp-highlight-meta"><span class="temp-highlight-paper"><span class="temp-highlight-sample">${t('가나다')}</span></span><code>${c.color.toUpperCase()}</code></span></button>`).join('')}</div>`;
}
function renderPalettePopoverContent(r) {
  const pop = $('#tool-popover');
  pop.cancelPaletteDrag?.();
  const activePalette = getActivePalette();
  const customPalettes = preferences.annotation.customPalettes || [];
  const isCustomPalette = customPalettes.some(p => p.id === activePalette.id);
  const customColors = preferences.annotation.customColors || [];
  const highlightNames = new Map(namedHighlightColors(preferences.annotation).map(({color, name}) => [color, name]));
  const swatchLabel = color => highlightNames.has(color) ? highlightNames.get(color) + ' · ' + color : color;
  const currentColor = annotationColor(r).toLowerCase();
  let pickerHsv = hexToHsv(currentColor);
  const rgb = hexToRgb(currentColor);
  pop.innerHTML = `<div class="popover-heading" data-palette-drag tabindex="0" role="group" aria-label="${t('펜과 색상 창 이동')}" title="${t('드래그하여 이동 · 방향키로 이동 (Shift: 크게)')}"><h3>${t('펜과 색상')}</h3><button type="button" class="icon-button popover-close" data-popover-close aria-label="${t('펜과 색상 닫기')}" title="${t('닫기')}">${icon('close',16)}</button></div>`
    + `<label class="range-label">${t('굵기')} <output id="width-output">${r.width}px</output><input id="pen-width" type="range" min="1" max="18" value="${r.width}"></label><label class="range-label">${t('형광펜/채움 투명도')} <output id="opacity-output">${Math.round(r.opacity*100)}%</output><input id="pen-opacity" type="range" min="10" max="90" value="${Math.round(r.opacity*100)}"></label><label class="select-label">${t('펜 표시 시간')} <select id="pen-ttl"><option value="0">${t('영구 저장')}</option><option value="3">${t('3초')}</option><option value="10">${t('10초')}</option><option value="30">${t('30초')}</option></select></label><p class="popover-hint">${t('시간을 정한 펜은 잠깐 표시되고 저장되지 않아요.')}</p>`
    + `<div class="palette-section"><div class="palette-bar"><span class="palette-label">${t('팔레트 프리셋')}</span><div class="palette-actions"><select id="palette-preset" aria-label="${t('팔레트 프리셋')}"><optgroup label="${t('프리셋 팔레트 (20개)')}">${PRESET_PALETTES.map((p, idx) => `<option value="${esc(p.id)}" ${p.id === activePalette.id ? 'selected' : ''}>${idx + 1}. ${esc(p.name)} (${p.colors.length})</option>`).join('')}</optgroup>${customPalettes.length ? `<optgroup label="${t('사용자 팔레트 ({n}개)',{n:customPalettes.length})}">${customPalettes.map(p => `<option value="${esc(p.id)}" ${p.id === activePalette.id ? 'selected' : ''}>★ ${esc(p.name)} (${p.colors.length})</option>`).join('')}</optgroup>` : ''}</select>${isCustomPalette ? `<button type="button" id="delete-custom-palette" class="palette-mini-btn danger" title="${t('선택한 사용자 팔레트 삭제')}" aria-label="${t('사용자 팔레트 삭제')}">${t('삭제')}</button>` : ''}</div></div><div id="preset-swatches" class="swatches preset-swatches">${activePalette.colors.map(c => `<button type="button" data-color="${c}" style="--swatch:${c}" title="${esc(swatchLabel(c))}" aria-label="${t('색상 {name}',{name:esc(swatchLabel(c))})}" class="swatch ${currentColor === c ? 'chosen' : ''}"></button>`).join('')}</div>
      <details id="highlight-color-names" class="highlight-name-editor"><summary>${t('형광펜 색 이름')} <span data-active-highlight-name>${esc(highlightNames.get(currentColor) || '')}</span></summary><form aria-label="${t('현재 팔레트의 형광펜 색 이름')}"></form></details></div>`
    + `<div class="palette-section temp-highlight-section" id="temp-highlight-candidates"><div class="palette-bar"><span class="palette-label">${t('임시 형광펜 노랑 후보 ({n})',{n:TEMP_HIGHLIGHT_YELLOW_CANDIDATES.length})}</span><span class="temp-highlight-badge">${t('임시 테스트')}</span></div><p class="palette-hint">${t('누르면 형광펜에 바로 적용됩니다. (기존 기본: #FDE047)')}</p>${renderTempHighlightCandidates(r.highlightColor, r.opacity)}</div>`
    + `<div class="palette-section"><div class="palette-bar"><span class="palette-label">${t('사용자 색상 ({n})',{n:customColors.length})}</span><div class="palette-actions"><button type="button" id="add-custom-color" class="palette-mini-btn" title="${t('현재 색상을 사용자 색상에 추가')}">${t('+ 색상 추가')}</button><button type="button" id="remove-custom-color" class="palette-mini-btn" ${customColors.includes(currentColor) ? '' : 'disabled'} title="${t('선택한 사용자 색상 삭제')}">${t('− 삭제')}</button></div></div><div id="custom-swatches" class="swatches custom-swatches">${customColors.length ? customColors.map(c => `<button type="button" data-color="${c}" data-custom-swatch="${c}" style="--swatch:${c}" title="${t('사용자 색상 {color}',{color:c})}" aria-label="${t('사용자 색상 {color}',{color:c})}" class="swatch custom-swatch ${currentColor === c ? 'chosen' : ''}"></button>`).join('') : `<span class="palette-empty">${t('색상을 고른 뒤 「+ 색상 추가」를 눌러 저장하세요.')}</span>`}</div><div class="custom-palette-creator"><input id="custom-palette-name" type="text" maxlength="40" placeholder="${t('새 팔레트 이름 (예: 내 필기 세트)')}" aria-label="${t('새 팔레트 이름')}"><button type="button" id="save-custom-palette" class="palette-mini-btn primary">${t('+ 팔레트 저장')}</button></div></div>`
    + `<div class="palette-section color-picker-section"><div class="palette-bar"><span class="palette-label">${t('컬러 피커')}</span><span class="color-preview-badge"><i id="color-preview-chip" style="background:${currentColor}"></i><code id="color-preview-text">${currentColor.toUpperCase()}</code></span></div><div id="color-picker-sv" class="color-picker-sv" style="--picker-hue:${pickerHsv.h}" role="slider" tabindex="0" aria-label="${t('채도 및 명도 선택')}"><span id="color-picker-sv-thumb" class="color-picker-sv-thumb" style="left:${pickerHsv.s}%;top:${100 - pickerHsv.v}%"></span></div><div class="color-picker-hue-row"><input id="color-picker-hue" class="color-picker-hue" type="range" min="0" max="360" value="${pickerHsv.h}" aria-label="${t('색상 (Hue)')}"><input type="color" id="custom-color" value="${currentColor}" title="${t('시스템 색상 선택기')}" aria-label="${t('사용자 색상')}"></div><div class="color-picker-inputs"><label class="color-input-field hex-field"><span>HEX</span><input id="color-hex" type="text" maxlength="7" value="${currentColor.toUpperCase()}" aria-label="${t('HEX 색상 코드')}"></label><label class="color-input-field"><span>R</span><input id="color-r" type="number" min="0" max="255" value="${rgb.r}" aria-label="${t('R (빨강)')}"></label><label class="color-input-field"><span>G</span><input id="color-g" type="number" min="0" max="255" value="${rgb.g}" aria-label="${t('G (초록)')}"></label><label class="color-input-field"><span>B</span><input id="color-b" type="number" min="0" max="255" value="${rgb.b}" aria-label="${t('B (파랑)')}"></label></div></div>`
    + textStyleSection(r);
  positionPopover();bindPaletteDrag(pop);
  $$('[data-popover-close]', pop).forEach(button => button.onclick = closePopover);
  const applyColor = (rawColor, {fromHsv = false, keepHexInput = false} = {}) => {
    const norm = normalizeHexColor(rawColor);
    if (!norm) return;
    changePreferences({annotation: {[annotationColorKey(r)]: norm}});
    if (!fromHsv) pickerHsv = hexToHsv(norm);
    const nextRgb = hexToRgb(norm);
    $('#color-picker-sv', pop)?.style.setProperty('--picker-hue', String(pickerHsv.h));
    const thumb = $('#color-picker-sv-thumb', pop);
    if (thumb) { thumb.style.left = pickerHsv.s + '%'; thumb.style.top = (100 - pickerHsv.v) + '%'; }
    const hueInput = $('#color-picker-hue', pop);
    if (hueInput) hueInput.value = String(pickerHsv.h);
    const nativeInput = $('#custom-color', pop);
    if (nativeInput) nativeInput.value = norm;
    const hexInput = $('#color-hex', pop);
    if (hexInput && !keepHexInput) hexInput.value = norm.toUpperCase();
    const rIn = $('#color-r', pop), gIn = $('#color-g', pop), bIn = $('#color-b', pop);
    if (rIn) rIn.value = String(nextRgb.r);
    if (gIn) gIn.value = String(nextRgb.g);
    if (bIn) bIn.value = String(nextRgb.b);
    const chip = $('#color-preview-chip', pop), badgeText = $('#color-preview-text', pop);
    if (chip) chip.style.background = norm;
    if (badgeText) badgeText.textContent = norm.toUpperCase();
    $$('.swatch', pop).forEach(b => b.classList.toggle('chosen', b.dataset.color?.toLowerCase() === norm));
    $$('[data-temp-highlight-color]', pop).forEach(b => b.classList.toggle('chosen', b.dataset.tempHighlightColor === r.highlightColor.toLowerCase()));
    $('[data-active-highlight-name]', pop).textContent = highlightNames.get(norm) || '';
    const removeBtn = $('#remove-custom-color', pop);
    if (removeBtn) removeBtn.disabled = !(preferences.annotation.customColors || []).includes(norm);
  };
  $$('[data-color]', pop).forEach(button => button.onclick = safely(() => applyColor(button.dataset.color)));
  $$('[data-temp-highlight-color]', pop).forEach(button => button.onclick = safely(() => {
    const norm = normalizeHexColor(button.dataset.tempHighlightColor);
    if (!norm) return;
    changePreferences({annotation: {highlightColor: norm}});
    if (annotationToolFamily(r.tool) !== 'highlight') {
      r.setTool('highlight');
      updateToolbarState();
    }
    applyColor(norm);
    const idx = TEMP_HIGHLIGHT_YELLOW_CANDIDATES.findIndex(item => item.color === norm);
    if (idx >= 0) {
      const item = TEMP_HIGHLIGHT_YELLOW_CANDIDATES[idx];
      toast(t('형광펜 임시 후보 {n}번 · {name} ({hex}) 적용',{n:idx + 1,name:item.name,hex:norm.toUpperCase()}));
    }
  }));
  bindHighlightColorNames(pop, activePalette, highlightNames, r);
  $('#palette-preset', pop).onchange = safely(e => {
    changePreferences({annotation: {paletteId: e.target.value}});
    const nextPalette = getActivePalette();
    if (nextPalette.colors.length && !nextPalette.colors.includes(annotationColor(r).toLowerCase())) {
      const key = annotationColorKey(r);
      const fallback = nextPalette.id === PRESET_PALETTES[0].id && key === 'highlightColor' && nextPalette.colors.length > 1 ? nextPalette.colors[1] : nextPalette.colors[0];
      changePreferences({annotation: {[key]: fallback}});
    }
    renderPalettePopoverContent(r);
  });
  $('#add-custom-color', pop).onclick = safely(() => {
    const norm = normalizeHexColor(annotationColor(r)) || (annotationColorKey(r) === 'highlightColor' ? PRESET_PALETTES[0].colors[1] : PRESET_PALETTES[0].colors[0]);
    const nextCustom = [...new Set([...(preferences.annotation.customColors || []), norm])].slice(-64);
    changePreferences({annotation: {customColors: nextCustom}});
    renderPalettePopoverContent(r);
  });
  $('#remove-custom-color', pop).onclick = safely(() => {
    const norm = normalizeHexColor(annotationColor(r));
    const nextCustom = (preferences.annotation.customColors || []).filter(c => c !== norm);
    changePreferences({annotation: {customColors: nextCustom}});
    renderPalettePopoverContent(r);
  });
  $('#save-custom-palette', pop).onclick = safely(() => {
    const existing = preferences.annotation.customPalettes || [];
    const nameInput = $('#custom-palette-name', pop);
    const name = (nameInput?.value.trim() || t('사용자 팔레트 {n}',{n:existing.length + 1})).slice(0, 40);
    const savedCustom = preferences.annotation.customColors || [];
    const baseColors = savedCustom.length ? [...new Set([...savedCustom, annotationColor(r).toLowerCase()])] : [...new Set([annotationColor(r).toLowerCase(), ...activePalette.colors])];
    const id = 'custom-' + uid();
    const nextPalettes = [...existing, {id, name, colors: baseColors.slice(0, 20)}].slice(-40);
    changePreferences({annotation: {customPalettes: nextPalettes, paletteId: id}});
    toast(t('「{name}」 팔레트를 저장했습니다.',{name}));
    renderPalettePopoverContent(r);
  });
  if ($('#delete-custom-palette', pop)) {
    $('#delete-custom-palette', pop).onclick = safely(() => {
      const nextPalettes = (preferences.annotation.customPalettes || []).filter(p => p.id !== activePalette.id);
      changePreferences({annotation: {customPalettes: nextPalettes, paletteId: PRESET_PALETTES[0].id}});
      toast(t('사용자 팔레트를 삭제했습니다.'));
      renderPalettePopoverContent(r);
    });
  }
  const svBox = $('#color-picker-sv', pop);
  const updateFromSvPointer = event => {
    const rect = svBox.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const s = Math.max(0, Math.min(100, Math.round(((event.clientX - rect.left) / rect.width) * 100)));
    const v = Math.max(0, Math.min(100, Math.round((1 - (event.clientY - rect.top) / rect.height) * 100)));
    pickerHsv = {h: pickerHsv.h, s, v};
    applyColor(hsvToHex(pickerHsv), {fromHsv: true});
  };
  svBox.onpointerdown = event => {
    if (event.button != null && event.button !== 0) return;
    event.preventDefault();
    try { svBox.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    updateFromSvPointer(event);
    const move = e => { if (e.pointerId === event.pointerId) updateFromSvPointer(e); };
    const up = e => {
      if (e.pointerId !== event.pointerId) return;
      svBox.removeEventListener('pointermove', move);
      svBox.removeEventListener('pointerup', up);
      svBox.removeEventListener('pointercancel', up);
    };
    svBox.addEventListener('pointermove', move);
    svBox.addEventListener('pointerup', up);
    svBox.addEventListener('pointercancel', up);
  };
  svBox.onclick = event => { if (event.clientX || event.clientY) updateFromSvPointer(event); };
  svBox.onkeydown = event => {
    const step = event.shiftKey ? 10 : 2;
    if (event.key === 'ArrowRight') { event.preventDefault(); pickerHsv.s = Math.min(100, pickerHsv.s + step); applyColor(hsvToHex(pickerHsv), {fromHsv: true}); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); pickerHsv.s = Math.max(0, pickerHsv.s - step); applyColor(hsvToHex(pickerHsv), {fromHsv: true}); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); pickerHsv.v = Math.min(100, pickerHsv.v + step); applyColor(hsvToHex(pickerHsv), {fromHsv: true}); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); pickerHsv.v = Math.max(0, pickerHsv.v - step); applyColor(hsvToHex(pickerHsv), {fromHsv: true}); }
  };
  $('#color-picker-hue', pop).oninput = safely(e => {
    const h = Number(e.target.value) || 0;
    const s = pickerHsv.s === 0 && pickerHsv.v < 15 ? 80 : Math.max(pickerHsv.s, 20);
    const v = pickerHsv.v < 15 ? 85 : pickerHsv.v;
    pickerHsv = {h, s, v};
    applyColor(hsvToHex(pickerHsv), {fromHsv: true});
  });
  $('#custom-color', pop).oninput = safely(e => applyColor(e.target.value));
  $('#color-hex', pop).oninput = safely(e => {
    const raw = e.target.value.trim();
    if (/^#?[\da-f]{6}$/i.test(raw)) applyColor(raw, {keepHexInput: true});
  });
  $('#color-hex', pop).onchange = safely(e => {
    const norm = normalizeHexColor(e.target.value);
    if (norm) applyColor(norm);
    else e.target.value = annotationColor(r).toUpperCase();
  });
  for (const channel of ['#color-r', '#color-g', '#color-b']) {
    $(channel, pop).oninput = safely(() => {
      const hex = rgbToHex({r: $('#color-r', pop).value, g: $('#color-g', pop).value, b: $('#color-b', pop).value});
      applyColor(hex);
    });
  }
  $('#pen-width', pop).oninput = safely(e => { changePreferences({annotation: {width: Number(e.target.value)}}); $('#width-output', pop).textContent = r.width + 'px'; });
  $('#pen-opacity', pop).oninput = safely(e => {
    const nextOpacity = Number(e.target.value) / 100;
    changePreferences({annotation: {opacity: nextOpacity}});
    $('#opacity-output', pop).textContent = e.target.value + '%';
    const alpha = highlightAlphaHex(nextOpacity);
    $$('[data-temp-highlight-color]', pop).forEach(b => b.style.setProperty('--temp-hl-fill', `${b.dataset.tempHighlightColor}${alpha}`));
  });
  $('#pen-ttl', pop).value = String(r.penTTL);
  $('#pen-ttl', pop).onchange = safely(e => changePreferences({annotation: {penTTL: Number(e.target.value)}}));
  bindTextStyleSection(r, pop);
}
// ── Memo box / free text style, at the bottom of 펜과 색상: presets, the learner's own
// saved styles and fine controls. The chosen style is used for new memos and is applied
// at once to a memo box or free text selected with the select tool.
const sameTextStyle=(a,b)=>JSON.stringify(validTextStyle(a))===JSON.stringify(validTextStyle(b));
function textStyleSection(r) {
  const current=validTextStyle(preferences.annotation.textStyle),own=preferences.annotation.textStyles||[],pen=r.color;
  const chip=(key,name,style,removable=false)=>`<span class="text-style-chip${(style?sameTextStyle(style,current):!current)?' active':''}"><button type="button" data-text-style="${esc(key)}" title="${esc(name)}"><i style="${style?stylePreview(style,pen):'background:#fff9df;color:#544a30;border:1px solid '+pen}">가 Aa</i><span>${esc(name)}</span></button>${removable?`<button type="button" class="text-style-remove" data-text-style-remove="${esc(key)}" aria-label="${t('{name} 지우기',{name:esc(name)})}" title="${t('지우기')}">${icon('close',11)}</button>`:''}</span>`;
  const s=current||TEXT_STYLE_PRESETS[0].style,mode=v=>v===null?'none':v==='pen'?'pen':'custom',hex=v=>v&&v!=='pen'?v:pen;
  return `<div class="palette-section text-style-section"><div class="palette-bar"><span class="palette-label">${t('텍스트 상자 스타일')}</span><div class="palette-actions"><button type="button" id="text-style-save" class="palette-mini-btn" title="${t('지금 스타일을 이름을 붙여 저장')}">${t('+ 내 스타일로 저장')}</button></div></div>
    <div class="text-style-grid">${chip('auto',t('종류별 기본'),null)}${TEXT_STYLE_PRESETS.map(p=>chip('preset:'+p.id,p.name,p.style)).join('')}${own.map(o=>chip('own:'+o.id,o.name,o.style,true)).join('')}</div>
    <div class="text-style-controls">
      <label class="range-label">${t('글자 크기')} <output id="ts-size-out">${s.size}px</output><input id="ts-size" type="range" min="${TEXT_SIZE_MIN}" max="${TEXT_SIZE_MAX}" value="${s.size}"></label>
      <label class="text-style-row"><input type="checkbox" id="ts-bold" ${s.bold?'checked':''}> ${t('굵게')}</label>
      ${[['color',t('글자색'),s.color,false],['background',t('배경'),s.background,true],['border',t('테두리'),s.border,true]].map(([key,label,value,canNone])=>`<label class="text-style-row">${label}<select id="ts-${key}-mode">${canNone?`<option value="none" ${mode(value)==='none'?'selected':''}>${t('없음')}</option>`:''}<option value="pen" ${mode(value)==='pen'?'selected':''}>${t('펜 색')}</option><option value="custom" ${mode(value)==='custom'?'selected':''}>${t('직접 고르기')}</option></select><input type="color" id="ts-${key}" value="${hex(value)}" ${mode(value)==='custom'?'':'hidden'} aria-label="${t('{label} 색',{label})}"></label>`).join('')}
    </div><p class="text-style-note">${t('새로 쓰는 메모 상자·자유 텍스트에 쓰입니다. 선택 도구로 고른 메모가 있으면 그 메모도 바로 바뀝니다.')}</p></div>`;
}
function bindTextStyleSection(r, pop) {
  const own=()=>preferences.annotation.textStyles||[];
  const use=style=>{
    const valid=style?validTextStyle(style):null;
    changePreferences({annotation:{textStyle:valid}});
    for(const tab of tabs)if(tab.reader)tab.reader.textStyle=valid;
    if(valid&&reader()?.applyTextStyle(valid))toast(t('선택한 메모에 스타일을 적용했습니다.'));
  };
  const rerender=()=>{const top=pop.scrollTop;renderPalettePopoverContent(r);pop.scrollTop=top;};
  $$('[data-text-style]',pop).forEach(button=>button.onclick=safely(()=>{
    const key=button.dataset.textStyle,style=key==='auto'?null:key.startsWith('preset:')?TEXT_STYLE_PRESETS.find(p=>'preset:'+p.id===key)?.style:own().find(o=>'own:'+o.id===key)?.style;
    use(style||null);rerender();
  }));
  $$('[data-text-style-remove]',pop).forEach(button=>button.onclick=safely(()=>{
    const id=button.dataset.textStyleRemove.slice(4);changePreferences({annotation:{textStyles:own().filter(o=>o.id!==id)}});rerender();
  }));
  // Fine controls change the current style in place, without rebuilding the window mid-drag.
  const fromControls=()=>{
    const pick=key=>{const mode=$('#ts-'+key+'-mode',pop).value;return mode==='none'?null:mode==='pen'?'pen':$('#ts-'+key,pop).value;};
    return {size:Number($('#ts-size',pop).value),bold:$('#ts-bold',pop).checked,color:pick('color'),background:pick('background'),border:pick('border')};
  };
  const changed=()=>{
    const style=fromControls();$('#ts-size-out',pop).textContent=style.size+'px';
    for(const key of ['color','background','border'])$('#ts-'+key,pop).hidden=$('#ts-'+key+'-mode',pop).value!=='custom';
    use(style);
    for(const chip of $$('.text-style-chip',pop)){const key=chip.querySelector('[data-text-style]').dataset.textStyle,preset=key.startsWith('preset:')?TEXT_STYLE_PRESETS.find(p=>'preset:'+p.id===key)?.style:key.startsWith('own:')?own().find(o=>'own:'+o.id===key)?.style:null;chip.classList.toggle('active',!!preset&&sameTextStyle(preset,style));}
  };
  $('#ts-size',pop).oninput=safely(changed);$('#ts-bold',pop).onchange=safely(changed);
  for(const key of ['color','background','border']){$('#ts-'+key+'-mode',pop).onchange=safely(changed);$('#ts-'+key,pop).oninput=safely(changed);}
  $('#text-style-save',pop).onclick=safely(async()=>{
    const style=validTextStyle(fromControls());if(!style)return;
    if(own().length>=30)throw Error(t('내 스타일은 30개까지 저장할 수 있습니다. 쓰지 않는 스타일을 지운 뒤 저장해주세요.'));
    const name=(await promptText('text',t('내 스타일 {n}',{n:own().length+1})))?.trim().slice(0,30);if(!name)return;
    changePreferences({annotation:{textStyles:[...own(),{id:uid(),name,style}],textStyle:style}});
    toast(t('「{name}」 스타일을 저장했습니다. 펜과 색상의 텍스트 상자 스타일에서 고를 수 있습니다.',{name}));
  });
}
function showSelectionMenu(r) {
  const anchor=r.selection;if(!anchor)return;
  if(popoverName==='selection')closePopover();
  showPopover('selection',`${[['speak',t('읽어주기')],['aiSearch',t('AI 검색')],['webSearch',t('웹 검색')]].map(([a,l]) => `<button data-selection="${a}">${l}</button>`).join('')}`,()=>{
    const pop=$('#tool-popover');pop.setAttribute('role','dialog');pop.setAttribute('aria-label',t('선택한 텍스트'));
    $$('[data-selection]',pop).forEach(button=>{
      button.onpointerdown=e=>e.preventDefault();
      button.onclick=safely(async()=>{
        const action=button.dataset.selection;
        if(action==='speak'){r.selection=anchor;if(!r.speakSelection())return;}
        else if(action==='aiSearch'){if(!await chooseAiSearch(anchor.quote))return;}
        else if(action==='webSearch')await openBrowser('https://www.google.com/search?q='+encodeURIComponent(anchor.quote.slice(0,2000)));
        closePopover();
      });
    });
  });
}
// One enabled LLM runs at once; several become the menu in the same place.
async function chooseAiSearch(text) {
  const engines=preferences.aiSearch.filter(engine=>engine.enabled);
  if(!engines.length){closePopover();toast(t('사용할 LLM이 없습니다. 설정 → AI 검색에서 하나 이상 체크해주세요.'),true);return false;}
  if(engines.length===1){await runAiSearch(engines[0],text);return true;}
  const pop=$('#tool-popover');pop.setAttribute('aria-label',t('AI 검색에 사용할 LLM'));
  pop.innerHTML=engines.map(engine=>`<button data-ai-engine="${esc(engine.id)}">${esc(engine.name)}</button>`).join('');
  $$('[data-ai-engine]',pop).forEach(button=>{
    button.onpointerdown=e=>e.preventDefault();
    button.onclick=safely(async()=>{await runAiSearch(engines.find(engine=>engine.id===button.dataset.aiEngine),text);closePopover();});
  });
  positionPopover();$('[data-ai-engine]',pop)?.focus({preventScroll:true});
  return false;
}
async function runAiSearch(engine,text) {
  const request=aiSearchRequest(engine,text);let copied=false;
  // Copy inside the click: the browser refuses clipboard writes without one.
  if(request.copy)try{await navigator.clipboard.writeText(text);copied=true;}catch{/* Reported below. */}
  await openBrowser(request.url);
  if(request.truncated)toast(copied?t('앞 {n}자만 보냈습니다. 전체 글은 복사해 두었습니다.',{n:AI_TEXT_LIMIT.toLocaleString()}):t('앞 {n}자만 보냈습니다.',{n:AI_TEXT_LIMIT.toLocaleString()}));
  else if(request.copy)toast(copied?t('선택한 글을 복사했습니다. {name}에 붙여넣어 주세요.',{name:engine.name}):t('{name}이(가) 글을 직접 받지 못하고 복사도 차단되었습니다. 글을 직접 복사해주세요.',{name:engine.name}),!copied);
}
function aiSearchDialog() {
  const row=engine=>`<li class="ai-search-row" data-engine="${esc(engine.id)}"><label class="ai-search-use"><input type="checkbox" data-field="enabled" aria-label="${t('{name} 사용',{name:esc(engine.name)})}"${engine.enabled?' checked':''}> ${t('사용')}</label><input data-field="name" aria-label="${t('이름')}" maxlength="40" value="${esc(engine.name)}"><input data-field="url" aria-label="${t('주소')}" type="url" value="${esc(engine.url)}"><button class="icon-button" data-remove aria-label="${t('{name} 삭제',{name:esc(engine.name)})}">${icon('close',14)}</button></li>`;
  modal(`<div class="dialog-heading"><h2>${t('AI 검색')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><p>${t('선택한 글을 체크한 LLM의 웹페이지로 보냅니다. 브라우저에 로그인한 계정을 그대로 쓰며 API 키는 필요 없습니다. 주소의 <code>{text}</code> 자리에 글이 들어갑니다(앞 2,000자까지). 더 긴 글이나 <code>{text}</code>가 없는 주소는 전체 글의 복사를 시도하므로 열린 페이지에 붙여넣으세요. 복사가 차단되면 직접 복사합니다. 주소로 보내거나 붙여넣은 글은 선택한 서비스에서 처리하며, 답변이 LibreMemo에 자동 저장되지는 않습니다.')}</p><ul id="ai-search-list" class="ai-search-list">${preferences.aiSearch.map(row).join('')}</ul><form id="ai-search-add" class="ai-search-add"><input id="ai-search-name" aria-label="${t('새 LLM 이름')}" placeholder="${t('이름')}" maxlength="40" required><input id="ai-search-url" aria-label="${t('새 LLM 주소')}" placeholder="https://example.com/?q={text}" required><button class="secondary-button" type="submit">${t('등록')}</button></form><div class="dialog-actions"><button id="ai-search-back" class="secondary-button" type="button">${t('설정으로')}</button></div>`,()=>{
    const save=entries=>changePreferences({aiSearch:entries});
    $('#ai-search-list').addEventListener('change',event=>{
      const item=event.target.closest('[data-engine]'),field=event.target.dataset.field;if(!item||!field)return;
      const value=field==='enabled'?event.target.checked:event.target.value.trim();
      if(field==='url'&&!aiSearchURL(value)){toast(t('주소는 http 또는 https로 시작해야 합니다. 로그인 정보는 넣을 수 없습니다.'),true);aiSearchDialog();return;}
      if(field==='name'&&!value){toast(t('이름을 입력해주세요.'),true);aiSearchDialog();return;}
      save(preferences.aiSearch.map(engine=>engine.id===item.dataset.engine?{...engine,[field]:value}:engine));
    });
    $('#ai-search-list').addEventListener('click',event=>{
      const button=event.target.closest('[data-remove]');if(!button)return;
      save(preferences.aiSearch.filter(engine=>engine.id!==button.closest('[data-engine]').dataset.engine));aiSearchDialog();
    });
    $('#ai-search-add').onsubmit=event=>{
      event.preventDefault();
      const name=$('#ai-search-name').value.trim(),url=aiSearchURL($('#ai-search-url').value);
      if(!name||!url){toast(t('이름과 http 또는 https 주소를 입력해주세요. 로그인 정보는 넣을 수 없습니다.'),true);return;}
      if(preferences.aiSearch.length>=20){toast(t('LLM은 20개까지 등록할 수 있습니다.'),true);return;}
      save([...preferences.aiSearch,{id:uid(),name,url,enabled:true}]);aiSearchDialog();
    };
    $('#ai-search-back').onclick=settingsDialog;
  });
}
function toolAction(action,button=null) {
  const r=reader();if(!r)return;
  if(action==='speak'){closePopover();r.toggleReadAloud();return;}
  if(action==='toggle-sidebar'){closePopover();if(r.documentSidebarUI?.isConnected)r.toggleDocumentSidebar();else if($('#sidebar').hidden)renderSidebar(r.appSidebarMode||'outline');else closeSidebar();return;}
  if(action==='note'){const anchor=r.captureTextSelection?.();if(anchor?.quote?.trim()){closePopover();return safely(()=>r.addSelectionNote(anchor))();}}
  if(['select','pen','highlight','underline','eraser','note','text','rect','rect-filled','circle','ellipse','arrow','area','area-underline','strike'].includes(action)){
    if(['highlight','area','underline','area-underline','note','text','rect','rect-filled'].includes(action)){r.toolChoices||={};r.toolChoices[annotationToolFamily(action)]=action;}
    if(action==='rect'||action==='rect-filled')r.rectFill=action==='rect-filled';
    closePopover();r.setTool(action==='rect-filled'?'rect':action);updateToolbarState();return;
  }
  if(action==='undo'){r.undo();return;}if(action==='redo'){r.redo();return;}
  if(action==='palette') {
    showPopover('palette', '', () => renderPalettePopoverContent(r));
    return;
  }
  if(action==='zoom') {showPopover('zoom',`<div class="popover-heading"><h3>${t('확대 · 축소')}</h3><button type="button" class="icon-button popover-close" data-popover-close aria-label="${t('확대 · 축소 닫기')}" title="${t('닫기')}">${icon('close',16)}</button></div><div class="zoom-controls"><button class="secondary-button" id="zoom-out">${icon('minus')}</button><input id="zoom-value" type="number" min="20" max="800" value="${Math.round(r.zoom*100)}" aria-label="${t('확대 비율')}"><span>%</span><button class="secondary-button" id="zoom-in">${icon('plus')}</button></div><button id="zoom-fit" class="menu-button">${t('화면 너비에 맞추기')}</button><button id="zoom-reset" class="menu-button">${t('100% 원래 크기')}</button>`,()=>{
    const input=$('#zoom-value');
    const setZoom=value=>{if(Number.isFinite(value))r.setZoom(value);input.value=String(Math.round(r.zoom*100));};
    $('#zoom-out').onclick=()=>setZoom(r.zoom/1.2);$('#zoom-in').onclick=()=>setZoom(r.zoom*1.2);
    input.onchange=e=>setZoom(e.target.value.trim()?Number(e.target.value)/100:NaN);
    $('#zoom-fit').onclick=()=>{r.setZoom(1,true);closePopover();};$('#zoom-reset').onclick=()=>{r.setZoom(1);closePopover();};
  },button||r.zoomControl);return;}
  if(action==='more') {
    const items=[['circle','circle',t('원')],['ellipse','ellipse',t('타원')],['arrow','arrow',t('화살표')],['strike','strike',t('취소선')],['history','history',t('주석 저장 이력')],['migrate','file-transfer',t('새 판으로 주석/북마크 옮기기')],['import-annotations','upload',t('주석/북마크 파일 불러오기')],['info','info',t('문서 정보')]];
    // Books already expose their three sidebar views. Plain HTML needs only a
    // way to reopen its closed panel, not a second copy of every sidebar tab.
    if((!r.documentSidebarUI?.isConnected && $('#sidebar').hidden)||r.tocStrip||(r.documentSidebarUI?.isConnected&&r.documentSidebarUI.getClientRects?.().length===0))items.unshift(['sidebar','list',t('사이드바 열기')]);
    showPopover('more',`<div class="popover-heading"><h3>${t('문서 도구')}</h3><button class="icon-button popover-close" data-popover-close aria-label="${t('문서 도구 닫기')}" title="${t('닫기')}">${icon('close',16)}</button></div><div class="more-grid">${items.map(([id,name,label])=>`<button class="menu-button" data-more="${id}">${icon(name,16)}<span>${label}</span></button>`).join('')}</div>`,()=>{
      $('[data-popover-close]',$('#tool-popover')).onclick=closePopover;
      $$('[data-more]',$('#tool-popover')).forEach(button=>button.onclick=safely(()=>{const id=button.dataset.more;closePopover();return toolAction(id);}));
    });return;
  }
  if(action==='sidebar'){closePopover();if(r.documentSidebarUI?.isConnected)r.toggleDocumentSidebar(true);else renderSidebar(r.appSidebarMode||'outline');return;}
  if(['search','outline','annotations','bookmarks'].includes(action)){closePopover();if(r.documentSidebarUI?.isConnected)r.showDocumentSidebarView(action);else renderSidebar(action);return;}
  if(action==='connect')return safely(()=>exportDocument(active()))();
  if(action==='history')return safely(()=>annotationHistory(active()))();
  if(action==='migrate')return safely(()=>migrateEdition(active()))();
  if(action==='import-annotations')return safely(()=>importAnnotationsFile(active()))();
  if(action==='info')return documentInfo(active());
  if(action==='bookmark')return safely(async()=>{const title=await promptText('text',t('읽던 위치'));if(title){r.addBookmark(title);if(reader()===r){if(r.documentSidebarUI?.isConnected&&r.documentSidebarMode==='bookmarks')r.showDocumentSidebarView('bookmarks');else if(sidebarMode==='bookmarks')renderSidebar('bookmarks');}toast(t('북마크를 저장했습니다.'));}})();
  if(action==='clear')return safely(async()=>{if(await confirmDialog(t('주석을 모두 지울까요?'),t('{n}개의 주석을 지웁니다. 실행 취소로 복원할 수 있어요.',{n:r.metadata.annotations.length}),t('모두 지우기')))r.commit([]);})();
}
function bindToolbarDrag() {
  const bar=$('#toolbar');const grip=$('.toolbar-grip');if(!grip)return;
  grip.onpointerdown=event=>{
    event.preventDefault();const start=bar.getBoundingClientRect();const origin={x:event.clientX,y:event.clientY};grip.setPointerCapture(event.pointerId);
    const move=e=>{bar.style.transform='none';bar.style.bottom='auto';bar.style.left=Math.max(8,Math.min(innerWidth-start.width-8,start.left+e.clientX-origin.x))+'px';bar.style.top=Math.max(8,Math.min(innerHeight-start.height-34,start.top+e.clientY-origin.y))+'px';if(!$('#tool-popover').hidden)positionPopover();};
    const end=()=>{grip.removeEventListener('pointermove',move);grip.removeEventListener('pointerup',end);grip.removeEventListener('pointercancel',end);const rect=bar.getBoundingClientRect();safely(()=>changePreferences({toolbarPosition:{x:Math.max(0,Math.min(1,(rect.left-8)/Math.max(1,innerWidth-rect.width-16))),y:Math.max(0,Math.min(1,(rect.top-8)/Math.max(1,innerHeight-rect.height-42)))}}))();};grip.addEventListener('pointermove',move);grip.addEventListener('pointerup',end);grip.addEventListener('pointercancel',end);
  };
}
function closeSidebar({remember=true,clearSearch=true}={}) {
  stopAppSidebarResize();
  const panel=$('#sidebar'),wasOpen=!panel.hidden,r=panel.annotationReader;
  panel.cancelOutlineRename?.();
  clearTimeout(panel.sidebarSearchTimer);panel.sidebarMode='';sidebarMode='';panel.hidden=true;$('#workspace')?.removeAttribute('data-app-sidebar');
  r?.plainReadingButtons?.menu?.setAttribute('aria-expanded','false');
  if(wasOpen&&r){if(remember)r.appSidebarClosed=true;if(clearSearch&&r.documentSidebarMode!=='search'){r.sidebarSearchQuery='';r.search('');}}
}
function appSidebarMaxWidth() {return Math.max(8,Math.min(640,innerWidth-(innerWidth>720?240:40)));}
function applyAppSidebarWidth(value=preferences.sidebarWidth) {
  const width=Math.round(Math.max(8,Math.min(appSidebarMaxWidth(),Number(value)||300))),root=document.documentElement,handle=$('#sidebar-resizer');
  if(root.style.getPropertyValue('--app-sidebar-width')!==width+'px')root.style.setProperty('--app-sidebar-width',width+'px');
  const panel=$('#sidebar');panel?.toggleAttribute('data-app-sidebar-strip',width===8);
  if(width===8)panel?.cancelOutlineRename?.();
  if(width>=48)$('#sidebar').sidebarExpandedWidth=width;
  if(handle)for(const [name,value] of Object.entries({'aria-valuemin':8,'aria-valuemax':appSidebarMaxWidth(),'aria-valuenow':width,'aria-valuetext':t('{n}픽셀',{n:width})}))handle.setAttribute(name,String(value));
  return width;
}
function saveAppSidebarWidth(width) {
  try{changePreferences({sidebarWidth:width});}catch(error){applyAppSidebarWidth();showError(error);}
}
function stopAppSidebarResize({cancel=true}={}) {
  const panel=$('#sidebar'),gesture=panel?.sidebarResize;if(!gesture)return false;panel.sidebarResize=null;
  gesture.cleanup();document.documentElement.removeAttribute('data-app-sidebar-resizing');
  try{if(gesture.handle.hasPointerCapture?.(gesture.pointerId))gesture.handle.releasePointerCapture(gesture.pointerId);}catch{/* A cancelled pointer may already be released. */}
  if(cancel)applyAppSidebarWidth();else if(gesture.current!==gesture.width)saveAppSidebarWidth(gesture.current);
  return true;
}
function bindAppSidebarResize(panel) {
  let handle=$('#sidebar-resizer',panel);
  if(!handle){handle=document.createElement('div');handle.id='sidebar-resizer';handle.className='sidebar-resizer';handle.setAttribute('role','separator');handle.setAttribute('aria-orientation','vertical');handle.setAttribute('aria-controls','sidebar');handle.setAttribute('aria-label',t('사이드바 폭 조절'));handle.setAttribute('tabindex','0');handle.title=t('드래그하거나 ←/→ 키로 폭 조절 · 두 번 클릭하면 기본 폭');panel.append(handle);}
  applyAppSidebarWidth();
  handle.onpointerdown=event=>{
    if(event.button!==0)return;if(panel.sidebarResize){stopAppSidebarResize();return;}
    event.preventDefault();event.stopPropagation();handle.focus?.({preventScroll:true});
    const width=applyAppSidebarWidth(),gesture={handle,pointerId:event.pointerId,startX:event.clientX,width,current:width};panel.sidebarResize=gesture;document.documentElement.setAttribute('data-app-sidebar-resizing','');
    const move=e=>{if(e.pointerId!==gesture.pointerId)return;e.preventDefault();gesture.current=applyAppSidebarWidth(gesture.width+e.clientX-gesture.startX);};
    const up=e=>{if(e.pointerId!==gesture.pointerId)return;if(e.pointerType!=='touch')move(e);stopAppSidebarResize({cancel:false});};
    const cancel=e=>{if(e.pointerId==null||e.pointerId===gesture.pointerId)stopAppSidebarResize();};
    gesture.cleanup=()=>{document.removeEventListener('pointermove',move,true);document.removeEventListener('pointerup',up,true);document.removeEventListener('pointercancel',cancel,true);handle.removeEventListener('lostpointercapture',cancel);window.removeEventListener('blur',cancel);};
    document.addEventListener('pointermove',move,{capture:true,passive:false});document.addEventListener('pointerup',up,true);document.addEventListener('pointercancel',cancel,true);handle.addEventListener('lostpointercapture',cancel);window.addEventListener('blur',cancel);
    try{handle.setPointerCapture?.(event.pointerId);}catch{/* Document listeners also track a mouse over the reader. */}
  };
  handle.onkeydown=event=>{
    if(event.key==='Escape'&&panel.sidebarResize){event.preventDefault();event.stopPropagation();stopAppSidebarResize();return;}
    const next=sidebarWidthAction(event.key,applyAppSidebarWidth(),{max:appSidebarMaxWidth(),expanded:panel.sidebarExpandedWidth||300,shiftKey:event.shiftKey});if(next===null)return;
    event.preventDefault();event.stopPropagation();stopAppSidebarResize();
    saveAppSidebarWidth(next);applyAppSidebarWidth();
  };
  handle.ondblclick=event=>{event.preventDefault();event.stopPropagation();stopAppSidebarResize();saveAppSidebarWidth(300);applyAppSidebarWidth();};
}
function restoreSidebar() {
  const r=reader();
  if(!r?.doc||r.preparing||r.disposed||readerFocused)return;
  if(r.documentSidebarUI?.isConnected){refreshAnnotationFilters();return;}
  if(r.appSidebarClosed)return;
  renderSidebar(r.appSidebarMode||'outline',{focusSearch:false});
}
function renderOutlineTree(outline,r){
  r.outlineTreeOpen ||= new Map();
  const roots=[],stack=[];
  outline.forEach((item,index)=>{
    const node={...item,index,children:[]};
    while(stack.length&&stack.at(-1).level>=node.level)stack.pop();
    (stack.at(-1)?.children||roots).push(node);stack.push(node);
  });
  const yt=!!r?.metadata?.youtube;
  // A YouTube outline title starts with its timestamp ("1:40 Then what…").
  const label=title=>{if(isSecurityWarning(title))return esc(title);const m=yt&&/^((?:\d+:)?\d{1,2}:\d{2})(\s+[\s\S]*)?$/.exec(title);return m?`<span class="outline-time">${esc(m[1])}</span>${esc(m[2]||'')}`:formatOutlineTitle(title);};
  const row=item=>`<button class="outline-item" data-heading="${item.index}"${isSecurityWarning(item.title)?' data-htmlmemo-security-warning':''} title="${esc(item.title)}">${label(item.title)}</button>`;
  const branch=item=>item.children.length?`<details class="outline-group" data-outline-group="${item.index}"${r.outlineTreeOpen.get(String(item.index))?' open':''}><summary>${row(item)}</summary><div class="outline-group-body">${item.children.map(branch).join('')}</div></details>`:row(item);
  return `<div class="sidebar-outline-tree">${roots.map(branch).join('')}</div>`;
}
function updateOutlineLocation(panel,r){
  if(!panel?.isConnected||panel.annotationReader!==r||panel.sidebarMode!=='outline'||!panel.sidebarOutline?.length||!r.readingHeadingState)return;
  const {nodes,current}=r.readingHeadingState(),target=nodes[current],index=panel.sidebarOutline?.findIndex(item=>item.node===target)??-1;
  const active=$(`[data-heading="${index}"]`,panel);
  if(panel.currentOutlineItem===active)return;
  panel.currentOutlineItem?.removeAttribute('aria-current');active?.setAttribute('aria-current','location');panel.currentOutlineItem=active;
}
function updateSearchNavigation(r) {
  for(const panel of [$('#sidebar'),r.documentSidebarUI]){
    if(!panel?.isConnected||panel.annotationReader!==r||panel.sidebarMode!=='search')continue;
    const prefix=panel.hasAttribute('data-htmlmemo-doc-sidebar-ui')?'htmlmemo-native-':'',q=name=>$('#'+prefix+name,panel),total=r.searchResults?.length||0,position=r.searchPosition??-1;
    const count=q('search-count');if(!count||q('document-search')?.value!==r.searchQuery)continue;
    count.textContent=!r.searchQuery?.trim()?t('검색어를 입력하세요.'):total?t('{position}{total}개 결과',{position:position>=0?`${position+1} / `:'',total:`${total}${total===3000?'+':''}`}):t('검색 결과가 없습니다.');
    q('search-prev').disabled=!total||position<=0;q('search-next').disabled=total<=1||position>=total-1;
  }
}
function updateSidebarCounts(panel,r) {
  if(!panel||!r||panel.annotationReader!==r)return;
  for(const view of ['annotations','bookmarks']){
    const button=$(`[data-sidebar-view="${view}"]`,panel),count=$(`[data-sidebar-count="${view}"]`,panel),label=view==='annotations'?t('주석'):t('북마크');
    const total=r.metadata[view].length;if(count)count.textContent=String(total);
    if(button){button.title=t('{label} · 전체 {n}개',{label,n:total});button.setAttribute('aria-label',button.title);}
  }
}
function styleNativeSidebar(panel) {
  const doc=panel.ownerDocument;
  if(!doc.getElementById('htmlmemo-doc-sidebar-style')){
    // Reuse only the namespaced rules from the locally compiled Tailwind asset.
    const rules=[];
    for(const sheet of document.styleSheets||[]){try{rules.push(readerSidebarCSS(sheet.cssRules||[]));}catch{/* App-owned same-origin stylesheets provide these rules. */}}
    const style=doc.createElement('style');style.id='htmlmemo-doc-sidebar-style';style.setAttribute('data-htmlmemo-ui','');style.textContent=rules.join('\n')+'\n::highlight(htmlmemo-book-search){background:#f0a85b80;color:inherit}';doc.head.append(style);
  }
  const theme=getComputedStyle(document.documentElement);
  const names=['--bg','--surface','--surface-muted','--text','--muted','--line','--green','--green-light','--outline-prefix','--outline-prefix-active','--app-font','--radius-control','--app-icon-stroke','--color-security-warning','--color-security-warning-ink','--color-security-warning-border'];
  for(const name of names)panel.style.setProperty(name,theme.getPropertyValue(name));
  const style=doc.getElementById('htmlmemo-doc-sidebar-style');style.sidebarRules??=style.textContent;
  style.textContent=style.sidebarRules+'\n[data-htmlmemo-native-sidebar],[data-htmlmemo-toc-resizer],[data-htmlmemo-toc-resizer-bound]{'+names.map(name=>name+':'+theme.getPropertyValue(name)).join(';')+'}';
  if(panel.annotationReader)youtubeOutlineStyle(panel,panel.annotationReader);
}
// YouTube outline timestamps ("1:40 …") take the colour of the subtitle times
// beside the text: the reader's muted ink when its light/dark matches the
// sidebar's, otherwise the sidebar's own muted ink so it stays legible.
function youtubeOutlineStyle(panel,r){
  const yt=!!r?.metadata?.youtube;
  panel.toggleAttribute('data-youtube-outline',yt);
  if(!yt){panel.style.removeProperty('--youtube-time');return;}
  const readerDark=r.resolvedReadingTheme?.()==='dark'&&r.readingTheme?.()!=='sepia',appDark=document.documentElement.dataset.theme==='dark';
  const muted=r.doc?.documentElement?getComputedStyle(r.doc.documentElement).getPropertyValue('--htmlmemo-reader-muted').trim():'';
  if(muted&&readerDark===appDark)panel.style.setProperty('--youtube-time',muted);else panel.style.removeProperty('--youtube-time');
}
function toggleOutlineRename(panel,r,embedded) {
  if(panel.cancelOutlineRename){panel.cancelOutlineRename();return;}
  const button=panel.querySelector('[data-outline-rename]'),hint=panel.querySelector('[data-outline-rename-hint]');
  const sidebar=embedded?r.tocResize.sidebar:panel;
  // The reader and the app have separate event trees. Leave selection mode when
  // focus or a pointer moves out of the sidebar in either document.
  const windows=new Set([document.defaultView,r.doc?.defaultView].filter(Boolean));
  const nativeWindow=embedded?sidebar.ownerDocument.defaultView:null;
  function cancel(){
    panel.cancelOutlineRename=null;
    button.setAttribute('aria-pressed','false');hint.hidden=true;
    for(const win of windows){
      win.removeEventListener('pointerdown',leaveSidebar,true);
      win.removeEventListener('focusin',leaveSidebar,true);
      win.removeEventListener('keydown',cancelOnEscape,true);
    }
    nativeWindow?.removeEventListener('click',chooseNativeTitle,true);
  }
  function leaveSidebar(event){if(!sidebar.contains(event.target))cancel();}
  function cancelOnEscape(event){
    if(event.key!=='Escape'||event.isComposing)return;
    event.preventDefault();event.stopImmediatePropagation();cancel();button.focus();
  }
  // Intercept only the chosen source item, before the book follows its link.
  function chooseNativeTitle(event){
    const node=r.findTocEditableNode(event.target);
    if(!node)return;
    event.preventDefault();event.stopImmediatePropagation();cancel();
    void r.startTocNodeEdit(node);
  }
  panel.cancelOutlineRename=cancel;
  button.setAttribute('aria-pressed','true');hint.hidden=false;
  for(const win of windows){
    win.addEventListener('pointerdown',leaveSidebar,true);
    win.addEventListener('focusin',leaveSidebar,true);
    win.addEventListener('keydown',cancelOnEscape,true);
  }
  nativeWindow?.addEventListener('click',chooseNativeTitle,true);
}
function renderSidebar(mode,{panel=$('#sidebar'),embedded=false,documentReader=reader(),focusSearch=true}={}) {
  const r=documentReader;if(!r)return;
  panel.cancelOutlineRename?.();
  youtubeOutlineStyle(panel,r);
  if(!embedded)stopAppSidebarResize();
  const outline=embedded?[]:r.outline();
  if(embedded&&$('#sidebar').annotationReader===r)closeSidebar({remember:false,clearSearch:false});
  for(const type of ['annotation','bookmark']){
    r[type+'TreeOpen'] ||= new Map();
    const expansion = type === 'annotation' ? annotationExpansion(r) : r.bookmarkTreeOpen;
    if(panel.annotationReader===r)$$(`[data-${type}-group]:not([hidden])`,panel).forEach(group=>expansion.set(group.getAttribute(`data-${type}-group`),!!(group.open||group.hasAttribute('open'))));
  }
  if(panel.annotationReader===r&&panel.sidebarMode==='outline')for(const group of $$('[data-outline-group]',panel)){r.outlineTreeOpen ||= new Map();r.outlineTreeOpen.set(group.dataset.outlineGroup,!!(group.open||group.hasAttribute('open')));}
  panel.annotationReader=r;
  clearTimeout(panel.sidebarSearchTimer);panel.sidebarMode=mode;if(!embedded){sidebarMode=mode;r.appSidebarMode=mode;r.appSidebarClosed=false;$('#workspace')?.setAttribute('data-app-sidebar','');closePopover();}else styleNativeSidebar(panel);panel.hidden=false;
  if(!embedded)r.plainReadingButtons?.menu?.setAttribute('aria-expanded','true');
  const id=name=>(embedded?'htmlmemo-native-':'')+name,q=name=>$('#'+id(name),panel);
  const title={search:t('검색'),outline:t('목차'),annotations:t('주석'),bookmarks:t('북마크')}[mode];
  if(!$('.sidebar-views',panel)){
    const views=[['outline','list',t('목차')],['search','search',t('검색')],['annotations','note',t('주석')],['bookmarks','bookmark',t('북마크')]];
    const renameControl=`<button type="button" data-outline-rename title="${t('목차 이름 편집')}" aria-label="${t('목차 이름 편집')}" aria-pressed="false" hidden>${icon('pen',14)}</button>`;
    const renameHint=`<p data-outline-rename-hint role="status" hidden>${t('이름을 바꿀 목차 항목을 선택하세요.')}</p>`;
    panel.innerHTML=`<h2 id="${id('sidebar-title')}" hidden></h2><div class="sidebar-views" role="group" aria-label="${t('사이드바 보기')}">${views.map(([view,name,label])=>`<button type="button" data-sidebar-view="${view}" title="${label}" aria-label="${label}" aria-pressed="false" aria-controls="${id('sidebar-content')}">${icon(name,14)}${['annotations','bookmarks'].includes(view)?`<span class="sidebar-nav-count" data-sidebar-count="${view}" aria-hidden="true"></span>`:''}</button>`).join('')}${renameControl}<button type="button" class="icon-button" id="${id('close-sidebar')}" data-sidebar-close title="${t('패널 닫기')}" aria-label="${t('패널 닫기')}">${icon('close',14)}</button></div>${renameHint}<div id="${id('sidebar-content')}" class="sidebar-content" role="region" aria-labelledby="${id('sidebar-title')}"></div>`;
    $('[data-outline-rename]',panel).onclick=()=>toggleOutlineRename(panel,panel.annotationReader,embedded);
    q('close-sidebar').onclick=()=>embedded?r.toggleDocumentSidebar(false):closeSidebar();
    $$('[data-sidebar-view]',panel).forEach(button=>button.onclick=()=>{
      panel.cancelOutlineRename?.();
      const view=button.dataset.sidebarView;
      // Only an explicit re-click collapses the TOC, never a view change or restore.
      if(view==='outline'&&panel.sidebarMode==='outline'){
        const current=panel.annotationReader;current?.collapseDocumentToc?.();
        if(current){current.outlineAllCollapsed=true;current.outlineTreeOpen?.clear();}
        for(const group of $$('[data-outline-group]',panel)){group.open=false;group.removeAttribute('open');}return;
      }
      if(['annotations','bookmarks'].includes(view)&&panel.sidebarMode===view){
        const type=view==='annotations'?'annotation':'bookmark';
        const current = panel.annotationReader;
        const expanded = type === 'annotation' ? annotationExpansion(current) : current.bookmarkTreeOpen;
        expanded.clear();
        for(const group of $$(`[data-${type}-group]`,panel)){
          expanded.set(group.getAttribute(`data-${type}-group`), false);
          group.open=false;group.removeAttribute('open');
        }
        return;
      }
      return embedded?panel.annotationReader.showDocumentSidebarView(view):renderSidebar(view);
    });
  }
  if(!embedded)bindAppSidebarResize(panel);
  q('sidebar-title').textContent=embedded&&mode==='outline'?t('목차'):title;panel.setAttribute('aria-labelledby',id('sidebar-title'));
  $('[data-sidebar-view="outline"]',panel).hidden=false;
  const renameButton=$('[data-outline-rename]',panel);
  renameButton.hidden=mode!=='outline';
  renameButton.disabled=!embedded&&!outline.length;
  $$('[data-sidebar-view]',panel).forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.sidebarView===mode)));
  updateSidebarCounts(panel,r);
  const content=$('.sidebar-content',panel);content.dataset.uiFontView=mode;content.hidden=false;
  if(mode==='search'){
    content.innerHTML=`<div class="search-field loaded-search-field"><input id="${id('document-search')}" aria-label="${t('불러온 부분 검색어')}" placeholder="${t('불러온 부분에서 찾기')}" autocomplete="off"><button type="button" id="${id('search-clear')}" class="icon-button loaded-search-clear" aria-label="${t('불러온 부분 검색어 지우기')}" title="${t('검색어 지우기')}" hidden>${icon('close',14)}</button></div><div class="search-navigation loaded-search-navigation"><span id="${id('search-count')}" role="status" aria-live="polite">${t('검색어를 입력하세요.')}</span><button id="${id('search-prev')}" class="icon-button" aria-label="${t('이전 검색 결과')}" disabled>${icon('back')}</button><button id="${id('search-next')}" class="icon-button" aria-label="${t('다음 검색 결과')}" disabled>${icon('forward')}</button></div><div id="${id('search-results')}"></div>`;
    const input=q('document-search'),clear=q('search-clear');input.value=r.sidebarSearchQuery??r.searchQuery??'';clear.hidden=!input.value;
    const run=(resume=false)=>{
      const query=input.value,current=()=>panel.sidebarMode==='search'&&panel.annotationReader===r&&reader()===r&&input.isConnected&&input.value===query;if(!current())return;
      const show=results=>{if(!current()||!results)return;updateSearchNavigation(r);q('search-results').innerHTML=results.slice(0,150).map((result,index)=>`<button class="search-result" data-search-index="${index}">${esc(result.quote)}</button>`).join('');$$('[data-search-index]',panel).forEach(button=>button.onclick=()=>{r.searchPosition=Number(button.dataset.searchIndex)-1;r.nextSearch(1);updateSearchNavigation(r);});};
      const results=resume&&r.searchQuery===query?r.searchResults:r.searchAsync?r.searchAsync(query,!resume,current):r.search(query,!resume);
      if(results?.then){q('search-count').textContent=t('검색 준비 중…');q('search-prev').disabled=true;q('search-next').disabled=true;q('search-results').replaceChildren();results.then(show).catch(error=>{if(current()){q('search-count').textContent=t('검색을 준비하지 못했습니다. 다시 검색해 주세요.');r.callbacks?.onError?.(error);}});}else show(results);
    };
    const advance=direction=>{clearTimeout(panel.sidebarSearchTimer);if(r.searchQuery!==input.value){run();return;}r.nextSearch(direction);updateSearchNavigation(r);};
    input.oninput=()=>{r.sidebarSearchQuery=input.value;clear.hidden=!input.value;clearTimeout(panel.sidebarSearchTimer);panel.sidebarSearchTimer=setTimeout(run,120);};input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();advance(e.shiftKey?-1:1);}};
    clear.onclick=()=>{clearTimeout(panel.sidebarSearchTimer);input.value='';r.sidebarSearchQuery='';r.search('');q('search-results').replaceChildren();updateSearchNavigation(r);clear.hidden=true;input.focus();};
    q('search-prev').onclick=()=>advance(-1);q('search-next').onclick=()=>advance(1);if(focusSearch)input.focus();if(input.value)run(!focusSearch);
    if(!embedded)renderWholeSearch(panel,r,content);
  }else if(mode==='outline'){
    // Native books keep their original TOC nodes below this editor-owned panel.
    panel.sidebarOutline=outline;panel.currentOutlineItem=null;
    content.innerHTML=embedded?'':outline.length?renderOutlineTree(outline,r):`<p class="panel-empty">${t('이 문서에 제목 목차가 없습니다.')}</p>`;
    $$('[data-outline-group]',panel).forEach(group=>group.ontoggle=()=>r.outlineTreeOpen.set(group.dataset.outlineGroup,!!group.open));
    $$('[data-heading]',panel).forEach(button=>{
      button.onclick=event=>{
        if(event?.target?.closest?.('[data-outline-edit-input]')){event.stopPropagation();return;}
        event?.preventDefault();event?.stopPropagation();
        const item=outline[Number(button.dataset.heading)];
        if(panel.cancelOutlineRename){
          panel.cancelOutlineRename();void startSidebarOutlineEdit(button,item,r,panel);return;
        }
        const group=button.parentElement?.localName==='summary'?button.parentElement.parentElement:null;
        if(group?.matches('details[data-outline-group]')){const open=!(group.open||group.hasAttribute('open'));group.open=open;group.toggleAttribute('open',open);r.outlineTreeOpen.set(group.dataset.outlineGroup,open);}
        const node=item.node,result=r.navigateSourceTarget?r.navigateSourceTarget(node):r.jump(node);updateOutlineLocation(panel,r);return result;
      };
    });
    updateOutlineLocation(panel,r);
  }else if(mode==='bookmarks'){
    const row=mark=>`<div class="bookmark-row"><button class="outline-item" data-bookmark="${esc(mark.id)}" title="${esc(mark.title)}">${icon('bookmark',14)} ${esc(mark.title)}</button><button class="icon-button" data-delete-bookmark="${esc(mark.id)}" aria-label="${t('북마크 삭제')}">${icon('close',13)}</button></div>`;
    const tree=r.bookmarkTree?.()||[{id:'document',title:t('문서 전체'),count:r.metadata.bookmarks.length,bookmarks:r.metadata.bookmarks,children:[]}];
    const branch=group=>`<details class="annotation-group" data-bookmark-group="${esc(group.id)}"${r.bookmarkTreeOpen.get(group.id)?' open':''}><summary><span class="annotation-group-title">${formatOutlineTitle(group.title)}</span><span class="annotation-group-count" aria-label="${t('{n}개 북마크',{n:group.count})}">${group.count}</span></summary><div class="annotation-group-body">${group.children.map(branch).join('')}${group.bookmarks.map(row).join('')}</div></details>`;
    content.innerHTML=`<div class="sidebar-bookmark-list">${r.metadata.bookmarks.length?`<div class="annotation-tree bookmark-tree" aria-label="${t('목차별 북마크')}">${tree.map(branch).join('')}</div>`:`<p class="panel-empty">${t('저장한 북마크가 없습니다.')}</p>`}<button id="${id('add-bookmark')}" type="button" class="bookmark-add-button">${icon('plus',14)}<span>${t('현재 위치 저장')}</span></button></div>`;
    $$('[data-bookmark-group]',panel).forEach(group=>group.ontoggle=()=>{if(group.isConnected)r.bookmarkTreeOpen.set(group.dataset.bookmarkGroup,!!(group.open||group.hasAttribute('open')));});
    $$('[data-bookmark]',panel).forEach(button=>button.onclick=()=>r.jumpBookmark(button.dataset.bookmark));
    $$('[data-delete-bookmark]',panel).forEach(button=>button.onclick=()=>{r.metadata.bookmarks=r.metadata.bookmarks.filter(m=>m.id!==button.dataset.deleteBookmark);active().queue.schedule();if(embedded)r.showDocumentSidebarView('bookmarks');else renderSidebar('bookmarks');});q('add-bookmark').onclick=()=>toolAction('bookmark');
  }else{
    renderAnnotationReview(content, r, () => namedHighlightColors(preferences.annotation));
  }
}
function refreshAnnotationFilters() {
  const current = reader();
  if (!current) return;
  for (const panel of [$('#sidebar'), current.documentSidebarUI]) {
    if (panel?.annotationReader === current && panel.sidebarMode === 'annotations') {
      panel.querySelector('[data-annotation-filters]')?.updateColors?.();
    }
  }
}
async function startSidebarOutlineEdit(button,item,r,panel){
  if(!button?.isConnected||!item||button.querySelector('[data-outline-edit-input]'))return false;
  const currentTitle=String(item.title||'').replace(/\s+/g,' ').trim();
  if(typeof r.callbacks?.requestOutlineTitle==='function'){
    const next=await r.callbacks.requestOutlineTitle(item,r);
    if(typeof next==='string'&&next.trim()){
      r.editOutlineItem(item,next);
      renderSidebar('outline',{panel,embedded:panel!==$('#sidebar'),documentReader:r});
    }
    return true;
  }
  const prevHTML=button.innerHTML;
  const input=document.createElement('input');
  input.type='text';input.className='outline-edit-input';
  input.setAttribute('data-outline-edit-input','');
  input.setAttribute('aria-label',t('목차 제목 수정'));
  input.value=currentTitle;
  button.replaceChildren(input);
  let done=false;
  const finish=commit=>{
    if(done)return;done=true;
    const next=commit?input.value.replace(/\s+/g,' ').trim():currentTitle;
    if(commit&&next&&next!==currentTitle){
      r.editOutlineItem(item,next);
      renderSidebar('outline',{panel,embedded:panel!==$('#sidebar'),documentReader:r});
    }else if(button.isConnected){
      button.innerHTML=prevHTML;
    }
  };
  for(const type of ['click','dblclick','pointerdown','mousedown'])input.addEventListener(type,e=>e.stopPropagation());
  input.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(e.isComposing||e.keyCode===229)return;
    if(e.key==='Enter'){e.preventDefault();finish(true);}
    else if(e.key==='Escape'){e.preventDefault();finish(false);}
  });
  input.addEventListener('blur',()=>finish(true),{once:true});
  input.focus();input.select?.();
  return true;
}
function renderWholeSearch(panel,r,content){
  const group=document.createElement('section');group.className='sidebar-book-search';group.setAttribute('aria-label',t('책 전체 검색'));group.innerHTML=`<div class="search-field loaded-search-field"><input id="book-search" aria-label="${t('책 전체 검색어')}" placeholder="${t('책 전체 검색')}" autocomplete="off"><button id="book-search-clear" type="button" class="icon-button loaded-search-clear" aria-label="${t('책 전체 검색어 지우기')}" title="${t('검색어 지우기')}" hidden>${icon('close',14)}</button></div><div class="search-navigation"><span id="book-search-count" role="status" aria-live="polite">${t('검색어를 입력하세요.')}</span><button id="book-search-prev" type="button" class="icon-button" aria-label="${t('책 전체 이전 검색 결과')}" disabled>${icon('back')}</button><button id="book-search-next" type="button" class="icon-button" aria-label="${t('책 전체 다음 검색 결과')}" disabled>${icon('forward')}</button></div><div id="book-search-results"></div>`;content.prepend(group);
  const input=$('#book-search',group),clear=$('#book-search-clear',group),count=$('#book-search-count',group),previous=$('#book-search-prev',group),next=$('#book-search-next',group),results=$('#book-search-results',group);
  r.wholeSearchState||={query:'',results:[],position:-1};input.value=r.wholeSearchDraft??r.wholeSearchState.query;clear.hidden=!input.value;
  const valid=()=>panel.sidebarMode==='search'&&panel.annotationReader===r&&group.isConnected;
  const draw=()=>{const state=r.wholeSearchState;count.textContent=state.query.trim()?state.results.length?t('{position} / {n}개 결과',{position:state.position+1,n:state.results.length}):t('검색 결과가 없습니다.'):t('검색어를 입력하세요.');previous.disabled=state.position<=0;next.disabled=state.position>=state.results.length-1;results.innerHTML=state.results.slice(0,150).map((hit,index)=>`<button class="search-result" data-whole-search-index="${index}">${esc(hit.quote)}</button>`).join('');for(const button of $$('[data-whole-search-index]',results))button.onclick=()=>move(Number(button.dataset.wholeSearchIndex));};
  const move=position=>{const state=r.wholeSearchState;if(position<0||position>=state.results.length)return;state.position=position;void r.jumpWholeSearch(state.results[position]);draw();};
  const run=async()=>{const query=input.value,version=r.wholeSearchVersion=(r.wholeSearchVersion||0)+1,isCurrent=()=>valid()&&input.value===query&&r.wholeSearchVersion===version;count.textContent=t('검색 준비 중…');previous.disabled=true;next.disabled=true;results.replaceChildren();const hits=await r.searchWhole(query,isCurrent,progress=>{if(isCurrent())count.textContent=t('검색 중… {scanned}/{total}쪽 · {n}개',{scanned:progress.scanned,total:progress.total,n:progress.matches.length});});if(!hits||!isCurrent())return;r.wholeSearchState={query,results:hits,position:-1};if(hits.length)move(0);else draw();};
  input.oninput=()=>{r.wholeSearchDraft=input.value;clear.hidden=!input.value;clearTimeout(group.searchTimer);group.searchTimer=setTimeout(()=>{if(valid())void run().catch(showError);},160);};input.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();if(r.wholeSearchState.query!==input.value)void run().catch(showError);else move(r.wholeSearchState.position+(event.shiftKey?-1:1));}};
  clear.onclick=()=>{clearTimeout(group.searchTimer);r.wholeSearchVersion=(r.wholeSearchVersion||0)+1;r.pdf?.wholeAbort?.abort();input.value='';r.wholeSearchDraft='';clear.hidden=true;r.wholeSearchState={query:'',results:[],position:-1};for(const node of r.doc.querySelectorAll('[data-htmlmemo-pdf-book-search]'))node.remove();for(const mark of r.wholeSearchMarks||[])if(mark.isConnected)mark.replaceWith(...mark.childNodes);draw();input.focus();};
  previous.onclick=()=>move(r.wholeSearchState.position-1);next.onclick=()=>move(r.wholeSearchState.position+1);draw();
}
function annotationDialog(tab,id) {
  const a=tab.reader.metadata.annotations.find(a=>a.id===id);if(!a)return;
  if(isVideoNote(a)){tab.youtube?.addSceneNote(a);return;}
  const dialogColors=[...new Set([...PRESET_COLORS,...(preferences.annotation.customColors||[])])];
  const tempHighlightBlock=['highlight','area'].includes(a.type)?`<div class="palette-section temp-highlight-section"><div class="palette-bar"><span class="palette-label">${t('임시 형광펜 노랑 후보')}</span><span class="temp-highlight-badge">${t('임시 테스트')}</span></div>${renderTempHighlightCandidates(a.color,a.opacity??tab.reader.opacity,'data-dialog-color')}</div>`:'';
  modal(`<div class="dialog-heading"><h2>${t('주석 편집')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><p class="annotation-quote">${esc(a.text||a.textAnchor?.quote||t('선택한 주석'))}</p><div class="swatches preset-swatches">${dialogColors.map(c=>`<button type="button" data-dialog-color="${c}" style="--swatch:${c}" aria-label="${t('색상 {name}',{name:c})}" class="swatch ${a.color.toLowerCase()===c?'chosen':''}"></button>`).join('')}</div>${tempHighlightBlock}<label class="select-label">${t('색상 직접 선택')} <span class="palette-actions"><input id="annotation-color-hex" class="annotation-hex-input" type="text" maxlength="7" value="${a.color.toUpperCase()}" aria-label="${t('주석 HEX 색상 코드')}"><input type="color" id="annotation-color" value="${a.color}"></span></label><div class="dialog-actions">${['note','text'].includes(a.type)?`<button id="edit-note" class="secondary-button">${t('내용 편집')}</button>`:''}<button id="delete-selected" class="secondary-button">${icon('trash',15)} ${t('삭제')}</button><button class="primary-button" data-dialog-close>${t('완료')}</button></div>`,()=>{
    const setAnnotationColor=raw=>{
      const norm=normalizeHexColor(raw);if(!norm)return;
      tab.reader.commit(tab.reader.metadata.annotations.map(item=>item.id===id?{...item,color:norm}:item));
      $('#annotation-color').value=norm;$('#annotation-color-hex').value=norm.toUpperCase();
      $$('[data-dialog-color]',$('#dialog')).forEach(b=>b.classList.toggle('chosen',b.dataset.dialogColor===norm));
    };
    $$('[data-dialog-color]',$('#dialog')).forEach(button=>button.onclick=()=>setAnnotationColor(button.dataset.dialogColor));
    $('#annotation-color').oninput=e=>setAnnotationColor(e.target.value);
    $('#annotation-color').onchange=e=>setAnnotationColor(e.target.value);
    $('#annotation-color-hex').onchange=e=>setAnnotationColor(e.target.value);
    $('#delete-selected').onclick=()=>{tab.reader.remove(id);$('#dialog').close();};if($('#edit-note'))$('#edit-note').onclick=safely(async()=>{const text=await promptText(a.type,a.text);if(text?.trim())tab.reader.commit(tab.reader.metadata.annotations.map(item=>item.id===id?{...item,text:text.trim()}:item));});
  });
}
async function annotationHistory(tab, selection = {}, valid = () => true) {
  if(!tab?.reader||!tab.record?.id||active()!==tab)return;
  const id=tab.record.id,request=++historyRequest,origin=$('#dialog-content').firstElementChild;
  const current=()=>request===historyRequest&&active()===tab&&tab.record.id===id;
  const canShow=()=>current()&&valid()&&$('#dialog-content').firstElementChild===origin;
  await tab.reader.ready;if(!canShow())return;
  await tab.queue.flush();if(!canShow())return;
  const years=await listRevisionPeriods(id);
  const year=years.find(row=>String(row.value)===String(selection.year))?.value??years[0]?.value;
  const months=year===undefined||year==='unknown'?[]:await listRevisionPeriods(id,year);
  const month=months.find(row=>row.value===Number(selection.month))?.value??months[0]?.value;
  const days=month===undefined?[]:await listRevisionPeriods(id,year,month);
  const day=days.find(row=>row.value===Number(selection.day))?.value??days[0]?.value;
  const state={...selection,year,month,day,pages:selection.pages||[]};
  const [{rows:versions,next},previousDay,nextDay]=year===undefined?[{rows:[],next:null},null,null]:await Promise.all([listRevisionDay(id,state,state.before),adjacentRevisionDay(id,state,'previous'),adjacentRevisionDay(id,state,'next')]);
  if(!canShow())return;
  const title=tab.record.title||tab.record.name||t('제목 없는 문서');
  const documentHeading=`<p class="dialog-description small" data-history-document="${esc(id)}"><strong>${esc(title)}</strong>${tab.record.name&&tab.record.name!==title?` · ${esc(tab.record.name)}`:''}</p>`;
  const total=years.reduce((sum,row)=>sum+row.count,0),count=year==='unknown'?years.find(row=>row.value==='unknown')?.count||0:days.find(row=>row.value===day)?.count||0;
  const latest=year===years[0]?.value&&month===months[0]?.value&&day===days[0]?.value&&!state.before;
  const dateLabel=year==='unknown'?t('날짜 미확인'):t('{year}년 {month}월 {day}일',{year,month,day});
  const options=(rows,unit)=>rows.map(row=>`<option value="${row.value}">${row.value==='unknown'?t('날짜 미확인'):unit(row.value)} ${t('({n}개)',{n:row.count.toLocaleString(locale())})}</option>`).join('');
  const stamp=value=>value===null||!Number.isFinite(new Date(value).getTime())?t('날짜 미확인'):new Date(value).toLocaleString(locale(),{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  modal(`<div class="revision-browser"><div class="dialog-heading"><h2>${t('주석 저장 이력')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div>${documentHeading}<p class="dialog-description">${t('선택한 시점의 주석·북마크와 직접 수정한 목차 이름을 복원합니다. 복원 직전 상태도 이 문서의 이력에 남습니다.')}</p><div class="revision-calendar" aria-label="${t('이력 날짜 선택')}"><label>${t('연도')}<select id="history-year"${years.length?'':' disabled'}>${options(years,n=>t('{n}년',{n}))}</select></label><label>${t('월')}<select id="history-month"${months.length?'':' disabled'}>${options(months,n=>t('{n}월',{n}))}</select></label><label>${t('일')}<select id="history-day"${days.length?'':' disabled'}>${options(days,n=>t('{n}일',{n}))}</select></label></div><div class="revision-date-nav"><button id="history-prev-day" class="secondary-button"${previousDay?'':' disabled'}>${t('이전 날짜')}</button><button id="history-latest" class="secondary-button"${latest||!total?' disabled':''}>${t('최근 이력')}</button><button id="history-next-day" class="secondary-button"${nextDay?'':' disabled'}>${t('다음 날짜')}</button></div><p id="history-summary" class="dialog-description small" role="status">${t('이 문서의 이력 {n}개',{n:total.toLocaleString(locale())})}${total?` · ${dateLabel} · ${t('{count}개 중 {from}–{to}개',{count:count.toLocaleString(locale()),from:state.pages.length*50+1,to:state.pages.length*50+versions.length})}`:''}</p><div class="revision-list" aria-label="${t('선택한 날짜의 저장 이력')}">${versions.map((version,index)=>`<button class="menu-button" data-revision="${version.id}"><span>${esc(stamp(version.created))}<br><small>${version.kind==='restore'?t('복원 저장'):version.kind==='baseline'?t('최초 보관'):t('주석 변경')} · ${t('주석 {n}개',{n:version.annotationCount})} · ${t('북마크 {n}개',{n:version.bookmarkCount})}${index===0&&latest?t(' · 최근 저장'):''}</small></span></button>`).join('') || `<p>${t('이 문서에는 아직 저장된 이력이 없습니다.')}</p>`}</div>${state.pages.length||next?`<div class="revision-page-nav"><button class="secondary-button" id="history-newer"${state.pages.length?'':' disabled'}>${t('앞 50개')}</button><button class="secondary-button" id="history-older"${next?'':' disabled'}>${t('이전 이력 50개')}</button></div>`:''}<details class="revision-help"><summary>${t('자동 저장·이력 보관 안내')}</summary><p id="history-save-policy" class="dialog-description small">${t('작업은 빠르게 자동 저장합니다. 이력은 변경이 있을 때 5분마다 또는 주석 입력을 멈춘 뒤 1분이 지났을 때 중 먼저 해당하는 시점에 묶어 보관합니다. 문서를 닫을 때도 남기며, 같은 내용은 중복 보관하지 않습니다.')}</p><p class="dialog-description small">${t('이력이 있는 연·월·일만 표시합니다. 날짜는 이 기기의 시간대를 따르며, 선택한 날짜의 이력을 50개씩 불러옵니다. 이력은 이 기기에 보관하며 데이터 폴더를 연결하면 함께 자동 저장합니다. 문서 내보내기에는 현재 주석·북마크가 포함되며 전체 저장 이력은 포함되지 않습니다.')}</p></details></div>`,dialog=>{
    const root=$('.revision-browser',dialog),list=$('.revision-list',root);list.scrollTop=state.scroll||0;
    $('#history-year').value=year??'';$('#history-month').value=month??'';$('#history-day').value=day??'';
    let busy=false;
    const load=async(nextSelection,focus)=>{
      if(busy)return;busy=true;root.setAttribute('aria-busy','true');
      const controls=$$('select,button:not([data-dialog-close])',root),disabled=controls.map(button=>button.disabled);controls.forEach(button=>button.disabled=true);
      try{await annotationHistory(tab,nextSelection,()=>dialog.open&&dialog.contains(root));if(dialog.open&&focus)$(focus,dialog)?.focus();}
      finally{if(root.isConnected){root.removeAttribute('aria-busy');controls.forEach((button,index)=>button.disabled=disabled[index]);busy=false;}}
    };
    $('#history-year').onchange=safely(event=>load({year:event.target.value},'#history-year'));
    $('#history-month').onchange=safely(event=>load({year,month:Number(event.target.value)},'#history-month'));
    $('#history-day').onchange=safely(event=>load({year,month,day:Number(event.target.value)},'#history-day'));
    $('#history-prev-day').onclick=safely(()=>load(previousDay,'#history-prev-day'));
    $('#history-next-day').onclick=safely(()=>load(nextDay,'#history-next-day'));
    $('#history-latest').onclick=safely(()=>load({},'#history-latest'));
    if($('#history-older'))$('#history-older').onclick=safely(()=>load({...state,before:next,pages:[...state.pages,state.before||null],scroll:0},'#history-newer'));
    if($('#history-newer'))$('#history-newer').onclick=safely(()=>load({...state,before:state.pages.at(-1),pages:state.pages.slice(0,-1),scroll:0},'#history-older'));
    $$('[data-revision]',root).forEach(button=>button.onclick=safely(async()=>{
      if(busy||!current())return;
      const version=await getRevision(Number(button.dataset.revision));
      if(!current()||!dialog.open||!dialog.contains(root))return;
      if(!version || version.documentId!==tab.record.id)throw Error(t('저장 이력을 찾지 못했습니다.'));
      const back={...state,scroll:list.scrollTop};
      modal(`<div class="dialog-heading"><h2>${t('주석 이력 확인')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div>${documentHeading}<p>${esc(stamp(version.created))}</p><p>${t('주석 {n}개',{n:version.annotations.length})} · ${t('북마크 {n}개',{n:version.bookmarks.length})}</p><div class="revision-preview">${version.annotations.slice(0,100).map(a=>`<p>${esc(a.type)} · ${esc((a.text || a.textAnchor?.quote || t('그림 주석')).slice(0,500))}</p>`).join('') || `<p>${t('주석 없음')}</p>`}${version.annotations.length>100?`<p>${t('미리보기는 100개까지 표시합니다. 복원은 모든 주석에 적용됩니다.')}</p>`:''}</div><div class="dialog-actions"><button class="secondary-button" id="history-back">${t('이력 목록')}</button><button class="primary-button" id="restore-revision">${t('이 시점으로 복원')}</button></div>`,()=>{
        const preview=$('.revision-preview',dialog);
        $('#history-back').onclick=safely(async()=>{await annotationHistory(tab,back,()=>dialog.open&&dialog.contains(preview));if(dialog.open)$(`[data-revision="${version.id}"]`,dialog)?.focus({preventScroll:true});});
        $('#restore-revision').onclick=safely(async()=>{
          // Flush current edits first, so restoration itself never destroys the state being replaced.
          if(!current()||!dialog.open||!dialog.contains(preview))return;
          await tab.queue.flush();
          if(!current()||!dialog.open||!dialog.contains(preview))return;
          tab.reader.metadata.bookmarks=structuredClone(version.bookmarks);
          if(version.outlineEdits?.length)tab.reader.metadata.outlineEdits=structuredClone(version.outlineEdits);
          else delete tab.reader.metadata.outlineEdits;
          tab.reader.applyOutlineEdits?.();
          tab.restoredFrom=version.id;
          tab.reader.commit(structuredClone(version.annotations));
          await tab.queue.flush();await tab.checkpoints.flush();if(dialog.contains(preview))dialog.close();
          if(active()===tab&&sidebarMode)renderSidebar(sidebarMode);
          toast(t('HTML 본문은 유지하고 주석과 북마크를 복원했습니다.'));
        });
      });
    }));
  });
}
function documentInfo(tab) {
  const m=tab.reader.metadata;
  modal(`<div class="dialog-heading"><h2>${t('문서 정보')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><dl class="document-info"><dt>${t('제목')}</dt><dd>${esc(m.title)}</dd><dt>${t('파일')}</dt><dd>${esc(tab.record.name)}</dd><dt>${t('원본')}</dt><dd>${safeWebURL(m.source)?`<a href="${esc(safeWebURL(m.source))}" target="_blank" rel="noopener noreferrer">${esc(m.source)}</a>`:m.source?esc(String(m.source)):t('로컬 문서 파일')}</dd><dt>${t('저장 위치')}</dt><dd>${t('앱 보관함 (원본 파일은 변경하지 않음)')}</dd><dt>${t('주석')}</dt><dd>${t('{n}개',{n:m.annotations.length})}</dd></dl>${m.warnings.length?`<details class="capture-warnings"><summary>${t('보관하지 못한 리소스 {n}개',{n:m.warnings.length})}</summary><ul>${m.warnings.map(w=>`<li${isSecurityWarning(w)?' class="security-warning" role="alert"':''}>${esc(w)}</li>`).join('')}</ul></details>`:''}<p class="dialog-description small">${t('작업은 이 기기의 서재에 자동 저장됩니다. 다른 사람에게 보내려면 내보내기에서 주석/북마크와 원문 함께·주석/북마크만·원문만 중 알맞은 방식을 선택하세요.')}</p>${annotationExportGuide()}`);
}
function pickHTMLFile() {
  if(openPicker())return window.showOpenFilePicker({types:importTypes}).then(([handle])=>handle,error=>{if(['SecurityError','NotSupportedError'].includes(error.name))return inputFile();throw error;});
  return inputFile();
  function inputFile(){return new Promise(resolve=>{const input=document.createElement('input');input.type='file';input.accept=$('#file-input').getAttribute('accept');input.onchange=()=>resolve(input.files[0]||null);input.oncancel=()=>resolve(null);input.click();});}
}
// 「새 판으로 주석/북마크 옮기기」: the book was edited and exported again. Find every annotation of this
// document, including its bookmarks, in the new file. This document stays as it is.
async function migrateEdition(tab) {
  if(!tab?.reader)return;
  await tab.reader.ready;await tab.queue.flush();
  const annotations=structuredClone(tab.reader.metadata.annotations),bookmarks=tab.reader.bookmarksForEdition(),outlineEdits=tab.reader.outlineEditsForEdition?.()||structuredClone(tab.reader.metadata.outlineEdits||[]);
  if(!annotations.length&&!bookmarks.length&&!outlineEdits.length){toast(t('옮길 주석·북마크·수정한 목차가 없습니다.'));return;}
  let input;
  try{input=await pickHTMLFile();}catch(error){if(error?.name==='AbortError')return;throw error;}
  if(!input)return;
  const local=await readLocalHTML(input,{native:true,allowScripts:true});
  modal(`<div class="dialog-heading"><h2>${t('새 판으로 주석/북마크 옮기기')}</h2></div><p class="dialog-description" id="migrate-status" role="status">${t('새 판을 여는 중…')}</p>`);
  const status=()=>$('#migrate-status');
  let result,probe;
  try{
    const onProgress=(done,total,phase)=>{if(status())status().textContent=`${phase==='search'?t('다른 부분에서 찾는 중'):t('새 판에서 자리를 찾는 중')}… ${done}/${total}`;};
    if(local.snapshot.pdf){
      const host=document.createElement('div');host.className='document-host';host.style.cssText='position:fixed;left:-10000px;top:0;width:1100px;height:800px;visibility:hidden';document.body.append(host);
      const pdfReader=new Reader(host,preparePDF(local.snapshot.pdf,{title:local.snapshot.title,metadata:local.snapshot.metadata}),{});probe={dispose:()=>pdfReader.dispose()};await pdfReader.ready;
      result=await pdfReader.pdf.migrate({annotations,bookmarks,outlineEdits,onProgress});
    }else{
      if(local.snapshot.office)local.snapshot=await prepareOffice(local.snapshot);
      probe=await openEditionProbe(local.snapshot);
      result=await migrateAnnotations({annotations,bookmarks,outlineEdits,oldDoc:tab.reader.doc,probe,onProgress});
    }
  }catch(error){$('#dialog').close();throw error;}
  finally{probe?.dispose();}
  const {report,bookmarkReport,outlineReport={same:0,changed:0,deleted:[],unplaceable:[],unchecked:[]}}=result,movedOutline=result.outlineEdits||[];
  const lost=[...report.deleted,...report.unplaceable,...report.unchecked],lostBookmarks=[...bookmarkReport.deleted,...bookmarkReport.unplaceable,...bookmarkReport.unchecked],lostOutline=[...(outlineReport.deleted||[]),...(outlineReport.unplaceable||[]),...(outlineReport.unchecked||[])];
  const where=a=>{const key=a.section||a.textAnchor?.section||a.anchorTarget?.section;return key?result.oldSections.get(key)?.title||'':'';};
  const row=a=>`<li><strong>${esc((isVideoNote(a)?t('시점 메모'):ANNOTATION_LABELS[a.type])||t('주석'))}</strong> ${esc((a.text||a.textAnchor?.quote||a.anchorTarget?.quote||'').slice(0,80))}${where(a)?` <span class="migrate-where">— ${esc(where(a))}</span>`:''}</li>`;
  modal(`<form method="dialog"><div class="dialog-heading"><h2>${t('새 판으로 주석/북마크 옮기기')}</h2><button type="button" class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div>
    <p class="dialog-description">${t('주석 {total}개 가운데 <strong>{n}개</strong>를 새 판에서 찾았습니다.',{total:annotations.length,n:result.annotations.length})}</p>
    <ul class="migrate-summary"><li>${t('그대로 있는 자리: {n}개',{n:report.same})}</li><li>${t('문장이 고쳐졌거나 옮겨진 자리: {n}개',{n:report.changed})}</li><li>${t('새 판에서 지워진 내용: {n}개 — 옮기지 않습니다',{n:report.deleted.length})}</li>${report.unplaceable.length?`<li>${t('위치 정보가 없는 예전 메모: {n}개 — 옮기지 않습니다',{n:report.unplaceable.length})}</li>`:''}${report.unchecked.length?`<li>${t('새 판의 장을 열지 못해 확인하지 못한 주석: {n}개 — 옮기지 않습니다 ({sections})',{n:report.unchecked.length,sections:esc(report.failedSections.slice(0,3).join(' '))})}</li>`:''}</ul>
    ${lost.length?`<details class="migrate-lost"><summary>${t('옮기지 않는 주석 {n}개 보기',{n:lost.length})}</summary><ul>${lost.slice(0,200).map(row).join('')}</ul></details>`:''}
    <p class="dialog-description" data-migrate-bookmarks>${t('북마크 {total}개 가운데 <strong>{n}개</strong>를 새 판으로 옮길 수 있습니다.',{total:bookmarks.length,n:result.bookmarks.length})}</p>
    <ul class="migrate-summary"><li>${t('본문 위치를 찾은 북마크: {n}개',{n:bookmarkReport.same+bookmarkReport.changed})}</li><li>${t('정확한 위치 대신 해당 장 시작으로 옮기는 북마크: {n}개',{n:bookmarkReport.approximate})}</li><li>${t('위치를 확인하지 못해 옮기지 않는 북마크: {n}개',{n:lostBookmarks.length})}</li>${bookmarkReport.unchecked.length?`<li>${t('장을 열지 못해 확인하지 못한 북마크: {n}개',{n:bookmarkReport.unchecked.length})}</li>`:''}</ul>
    ${lostBookmarks.length?`<details class="migrate-lost"><summary>${t('옮기지 않는 북마크 {n}개 보기',{n:lostBookmarks.length})}</summary><ul>${lostBookmarks.slice(0,200).map(mark=>`<li>${esc(mark.title)}${where(mark)?` <span class="migrate-where">— ${esc(where(mark))}</span>`:''}</li>`).join('')}</ul></details>`:''}
    ${outlineEdits.length?`<p class="dialog-description" data-migrate-outline>${t('수정한 목차 {total}개 가운데 <strong>{n}개</strong>를 새 판으로 옮길 수 있습니다.',{total:outlineEdits.length,n:movedOutline.length})}</p>`:''}
    <p class="dialog-description small">${t('새 판은 새 문서로 열리고, 지금 문서와 그 주석·북마크는 서재에 그대로 남습니다. 새 판에 이미 들어 있는 주석·북마크도 유지합니다.')}</p>
    <div class="dialog-actions"><button class="secondary-button" value="cancel">${t('취소')}</button><button class="primary-button" value="confirm"${result.annotations.length||result.bookmarks.length||movedOutline.length?'':' disabled'}>${t('새 판 열기')}</button></div></form>`,dialog=>{
    const done=safely(async()=>{dialog.removeEventListener('close',done);if(dialog.returnValue!=='confirm')return;
      const next=await createDocument(local.snapshot,local.handle,local.name,local);await next.reader.ready;
      const ids=new Set(next.reader.metadata.annotations.map(a=>a.id));
      const unique=(items,seen)=>items.map(item=>{const next=structuredClone(item);while(seen.has(next.id))next.id=uid();seen.add(next.id);return next;});
      next.reader.metadata.bookmarks.push(...unique(result.bookmarks,new Set(next.reader.metadata.bookmarks.map(mark=>mark.id))));
      if(movedOutline.length){
        const existingOutline=next.reader.metadata.outlineEdits||[];
        next.reader.metadata.outlineEdits=[...existingOutline,...unique(movedOutline,new Set(existingOutline.map(e=>e.id)))];
        next.reader.applyOutlineEdits?.();
      }
      next.reader.commit([...next.reader.metadata.annotations,...unique(result.annotations,ids)]);
      await next.queue.flush();
      toast(t('새 판에 주석 {annotations}개 · 북마크 {bookmarks}개{outline}를 옮겼습니다.',{annotations:result.annotations.length,bookmarks:result.bookmarks.length,outline:movedOutline.length?t(' · 수정한 목차 {n}개',{n:movedOutline.length}):''})+(lost.length||lostBookmarks.length||lostOutline.length?t(' 위치를 확인하지 못한 주석 {annotations}개 · 북마크 {bookmarks}개{outline}는 옮기지 않았습니다.',{annotations:lost.length,bookmarks:lostBookmarks.length,outline:lostOutline.length?t(' · 목차 {n}개',{n:lostOutline.length}):''}):''));
    });
    dialog.addEventListener('close',done);
  });
}
async function finishTrashChange(message, restoredId) {
  await refreshLibrary();
  if(restoredId){
    const restored=records.find(record=>record.id===restoredId);
    if(!restored)throw Error(t('복원한 문서가 다른 창에서 변경되었습니다. 서재를 다시 확인해주세요.'));
    const destination=libraryFolderById.has(restored.folderId)?restored.folderId:'';
    navigateLibraryFolder(destination);
    const button=$$('[data-open]',$('#document-grid')).find(item=>item.dataset.open===restoredId);
    button?.focus({preventScroll:true});button?.scrollIntoView({block:'nearest',inline:'nearest'});
    message=t('복원했습니다. 위치: {path}',{path:libraryPathLabel(destination)});
  }
  try{await dataFolder?.flush();}catch(error){showError(error);return;}
  toast(message);
}
async function moveLibraryDocumentToTrash(record) {
  if(trashBusy||!record)return;
  if(!await confirmDialog(t('휴지통으로 옮길까요?'),t('본문·주석·북마크·저장 이력을 보관합니다. 내 서재의 휴지통에서 복원할 수 있습니다.'),t('휴지통으로 이동')))return;
  if(trashBusy)return;trashBusy=true;
  try{
    const tab=tabs.find(tab=>tab.record?.id===record.id);if(tab)await closeTab(tab.id);
    await trashDocument(record.id);await finishTrashChange(t('휴지통으로 옮겼습니다. 내 서재의 휴지통에서 복원할 수 있습니다.'));
  }finally{trashBusy=false;}
}
function trashDocumentMenu(record) {
  if(!record)return;
  modal(`<div class="dialog-heading"><h2>${esc(record.title)}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><p class="dialog-description small">${esc(record.name)}<br>${t('복원 위치: {path}',{path:esc(libraryPathLabel(record.folderId||''))})}<br>${t('삭제일: {date}',{date:esc(formatDate(record.trashedAt,true))})}</p><p class="dialog-description">${t('본문·주석·북마크·저장 이력을 함께 복원합니다.')}</p><div class="document-actions"><button id="trash-restore" class="menu-button">${icon('undo')} ${t('복원')}</button><button id="trash-delete" class="menu-button danger">${icon('trash')} ${t('영구 삭제')}</button></div>`,dialog=>{
    $('#trash-restore').onclick=safely(async()=>{
      if(trashBusy)return;trashBusy=true;
      try{const restored=await restoreDocument(record.id);dialog.close();await finishTrashChange('',restored.id);}finally{trashBusy=false;}
    });
    $('#trash-delete').onclick=safely(async()=>{
      if(trashBusy)return;
      if(!await confirmDialog(t('영구 삭제할까요?'),t('{title} · 문서·주석·북마크·저장 이력을 앱에서 복원할 수 없게 됩니다. 가져오기 전의 원본 파일은 삭제하지 않습니다.',{title:record.title}),t('영구 삭제')))return;
      if(trashBusy)return;trashBusy=true;
      try{await deleteDocument(record.id);await finishTrashChange(t('휴지통에서 영구 삭제했습니다.'));}finally{trashBusy=false;}
    });
  });
}
async function emptyLibraryTrash() {
  if(trashBusy||!trashRecords.length)return;
  const ids=trashRecords.map(record=>record.id);
  if(!await confirmDialog(t('휴지통을 비울까요?'),t('{n}개 문서와 주석·북마크·저장 이력을 영구 삭제합니다. 앱에서 복원할 수 없습니다. 가져오기 전의 원본 파일은 삭제하지 않습니다.',{n:ids.length}),t('휴지통 비우기')))return;
  if(trashBusy)return;trashBusy=true;
  try{await deleteTrashedDocuments(ids);await finishTrashChange(t('휴지통을 비웠습니다.'));}finally{trashBusy=false;}
}
function documentMenu(record) {
  modal(`<div class="dialog-heading"><h2>${esc(record.title)}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div><div class="document-actions"><button class="menu-button" id="menu-open">${icon('file')} ${t('열기')}</button><button class="menu-button" id="menu-export">${icon('download')} ${t('내보내기')}</button><button class="menu-button" id="menu-history">${icon('undo')} ${t('주석 저장 이력')}</button><button class="menu-button" id="menu-migrate">${icon('file')} ${t('새 판으로 주석/북마크 옮기기')}</button><button class="menu-button" id="menu-import-annotations">${icon('upload')} ${t('주석/북마크 파일 불러오기')}</button><button class="menu-button danger" id="menu-remove">${icon('trash')} ${t('휴지통으로 이동')}</button></div><p class="dialog-description small">${t('내보내기에서 주석/북마크와 원문 함께·주석/북마크만·원문만 내보내기를 선택합니다. HTML이 기본이며 PDF 원본 문서는 PDF도 선택할 수 있습니다.')}</p>${annotationExportGuide()}`,()=>{
    $('#menu-open').onclick=safely(async()=>{$('#dialog').close();await openRecord(record);});$('#menu-export').onclick=safely(async()=>{$('#dialog').close();const tab=await openRecord(record);await exportDocument(tab);});
    $('#menu-history').onclick=safely(async()=>{$('#dialog').close();await annotationHistory(await openRecord(record));});
    $('#menu-migrate').onclick=safely(async()=>{$('#dialog').close();await migrateEdition(await openRecord(record));});
    $('#menu-import-annotations').onclick=safely(async()=>{let file;try{file=await pickAnnotationsFile();}catch(error){if(error?.name==='AbortError')return;throw error;}if(!file)return;$('#dialog').close();const tab=await openRecord(record);await importAnnotationsFile(tab,file);});
    $('#menu-remove').onclick=safely(()=>moveLibraryDocumentToTrash(record));
  });
  const actions=$('#dialog .document-actions'),starred=!!record.starredAt;
  const starButton=document.createElement('button');starButton.className='menu-button'+(starred?' starred':'');starButton.id='menu-star';starButton.innerHTML=icon(starred?'star-filled':'star')+' '+(starred?t('별표 해제'):t('별표 추가'));actions.insertBefore(starButton,$('#menu-export'));starButton.onclick=safely(async()=>{$('#dialog').close();await toggleDocumentStar(record.id);});
  const button=document.createElement('button');button.className='menu-button';button.id='menu-folder-move';button.innerHTML=icon('folder')+' '+t('폴더로 이동');actions.insertBefore(button,$('#menu-remove'));button.onclick=()=>libraryMoveDialog('document',record);
  const location=document.createElement('p');location.className='dialog-description small';location.textContent=t('위치: {path}',{path:libraryPathLabel(record.folderId||'')});actions.before(location);
}
function handleKey(event) {
  if(startupPending||$('#app-update-dialog').open)return;
  if(folderSetupPending)return;
  if(event.target?.closest?.('[data-outline-edit-input]'))return;
  const isField=/^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName)||event.target?.isContentEditable;
  if(event.key==='Escape'&&reader()?.cancelAnnotationDrag?.()){event.preventDefault();return;}
  if((event.ctrlKey||event.metaKey)&&event.shiftKey&&event.key.toLowerCase()==='v'&&!isField&&!$('#dialog').open){event.preventDefault();pasteTextDialog();return;}
  if(event.key==='Escape') {if(reader()?.readAloud?.escape()){event.preventDefault();return;}reader()?.stopSpeech();if($('#dialog').open)return;if(!$('#tool-popover').hidden)closePopover();else if(!$('#sidebar').hidden)closeSidebar();else if(reader()?.documentSidebarUI&&reader().documentSidebarMode!=='outline')reader().showDocumentSidebarView('outline');else if(readerFocused)void leaveReaderFocus();else if(reader())reader().setTool('select');return;}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();if(reader())safely(async()=>{const tab=active();tab.reader.rememberPosition();await tab.queue.flush();await dataFolder?.flush();})();else safely(savePage)();return;}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='l'){event.preventDefault();focusAddress();return;}
  if(!reader()||isField||$('#dialog').open)return;
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'){event.preventDefault();event.shiftKey?reader().redo():reader().undo();return;}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){event.preventDefault();if(reader().documentSidebarUI)reader().showDocumentSidebarView('search');else renderSidebar('search');return;}
  if(event.ctrlKey||event.metaKey||event.altKey)return;
  // A YouTube document answers YouTube's own player shortcuts first.
  if(active()?.youtube?.handleKey?.(event)){event.preventDefault();return;}
  if(reader().handleReadingKey?.(event)){event.preventDefault();return;}
  if(event.key.toLowerCase()==='f'){event.preventDefault();void toggleReaderFocus();return;}
  const tools={v:'select',p:'pen',h:'highlight',u:'underline',r:'rect',e:'eraser',n:'note'};const tool=tools[event.key.toLowerCase()];if(tool){event.preventDefault();toolAction(tool);}
}
function setReaderFocus(value) {
  readerFocused=value;$('#app').classList.toggle('reader-focus',value);
  const focusedReader=reader();
  closePopover();closeSidebar({remember:false,clearSearch:false});requestAnimationFrame(()=>{if(!value)restoreSidebar();applyToolbarPosition();focusedReader?.setFocusLayout?.(value);focusedReader?.measure();});
}
async function leaveReaderFocus() {
  const entering=focusBusy;focusBusy=true;
  setReaderFocus(false);
  try{if(nativeReaderFullscreen && document.fullscreenElement===$('#app'))await document.exitFullscreen();}
  catch{/* The browser may already be leaving fullscreen. */}
  finally{nativeReaderFullscreen=false;if(!entering)focusBusy=false;}
}
async function toggleReaderFocus() {
  if(!reader()?.doc)return;
  if(readerFocused){await leaveReaderFocus();return;}
  if(focusBusy)return;
  focusBusy=true;setReaderFocus(true);
  try{
    // Fullscreen the reader shell, keeping annotation tools and dialogs available.
    // Browsers without this API still get a document-only, viewport-filling view.
    if($('#app').requestFullscreen){await $('#app').requestFullscreen();nativeReaderFullscreen=document.fullscreenElement===$('#app');}
  }catch{/* Keep document focus mode when browser fullscreen is unavailable. */}
  finally{focusBusy=false;if(!readerFocused && document.fullscreenElement===$('#app'))await leaveReaderFocus();}
}
async function copyAppURL(){
  if(sharingApp)return;sharingApp=true;$('#share-app').disabled=true;updateChrome();
  try{
    if(typeof navigator.clipboard?.writeText!=='function')throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(PUBLIC_APP_URL);
    $('#share-status').textContent=t('앱 주소를 복사했습니다. 이 주소만 보내주세요.');
  }catch{
    $('#share-url').focus();$('#share-url').select?.();
    $('#share-status').textContent=t('자동 복사를 사용할 수 없습니다. 위 주소를 선택해 직접 복사해 보내주세요.');
  }finally{sharingApp=false;$('#share-app').disabled=false;updateChrome();if(activeId==='execution'){$('#status-left').textContent=t('앱 설치 · URL 공유 · 모든 데이터는 이 기기에 저장');if(typeof syncStatusbarVisibility==='function')syncStatusbarVisibility();}}
}
function bindUI() {
  document.addEventListener('fullscreenchange',()=>{if(document.fullscreenElement===$('#app') && readerFocused)nativeReaderFullscreen=true;else if(nativeReaderFullscreen){nativeReaderFullscreen=false;setReaderFocus(false);}});
  [['#web-help-button','info',t('웹페이지 가져오기 안내')],['#address-open','external'],['#save-page','save'],['#library-search-icon','search'],['#empty-icon','file'],['#library-card-view','grid',t('카드')],['#library-list-view','list',t('목록')]].forEach(([id,name,label])=>setButton(id,name,label));
  setIconButton('#library-tab','library',t('내 서재'));
  setIconButton('#settings-button','settings',t('설정'));bindTabs();
  setIconButton('#app-update-close','close',t('업데이트 취소'));
  $('#execution-export-guide').innerHTML=annotationExportGuide();
  const statusbar=$('.statusbar');
  if(statusbar){
    statusbar.addEventListener('pointerenter',()=>clearTimeout(statusbarTimer));
    statusbar.addEventListener('pointerleave',()=>scheduleStatusbarHide(1200));
    if(typeof MutationObserver==='function')new MutationObserver(()=>syncStatusbarVisibility()).observe(statusbar,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class']});
  }
  for(const node of [statusbar,$('#data-folder-status')])if(node){
    const nativeScrollIntoView=typeof node.scrollIntoView==='function'?node.scrollIntoView.bind(node):null;
    node.scrollIntoView=(...args)=>{revealStatusbar({immediate:true});return nativeScrollIntoView?.(...args);};
  }
  $('#data-folder-status').onclick=()=>chooseFolder();
  $('#folder-setup-resume').onclick=resumeFolderSetup;
  $('#folder-reconnect').onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();pauseFolderSetup();}};
  $('#library-tab').onclick=()=>activate('library');
  $('#execution-web').onclick=()=>webHelpDialog();
  $('#share-url').value=PUBLIC_APP_URL;$('#shared-app-link').href=PUBLIC_APP_URL;
  $('#share-app').onclick=safely(copyAppURL);
  installController=new InstallController({window,navigator,location,matchMedia,onChange:updateInstall,onGuide:installGuide});
  $('#execution-install').onclick=safely(async()=>{const result=await installController.install();if(result==='dismissed')toast(t('설치를 취소했습니다. 앱 설치 버튼에서 다시 안내를 볼 수 있어요.'));});
  const addressForm=$('#address-form');
  addressForm.addEventListener('focusin',()=>$('.chrome').classList.add('address-editing'));
  addressForm.addEventListener('focusout',event=>{if(!addressForm.contains(event.relatedTarget)){$('.chrome').classList.remove('address-editing');updateChrome();requestAnimationFrame(revealActiveTab);}});
  addressForm.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();$('#address').blur();$('.tab.active .tab-select',$('#tabs'))?.focus();}});
  addressForm.onsubmit=safely(async event=>{event.preventDefault();const value=$('#address').value;$('.chrome').classList.remove('address-editing');$('#address').blur();await openBrowser(value,active()?.type!=='browser');});
  $('#save-page').onclick=safely(savePage);$('#hero-import').onclick=safely(importFiles);
  $('#image-paste-button').onclick=imagePasteDialog;
  $('#youtube-button').onclick=youtubeDialog;
  $('#file-input').onchange=safely(async event=>{const files=[...event.target.files],parentId=libraryFolderId;event.target.value='';for(const file of files)await openLocalFile(file,parentId);});
  $('#settings-file-input').onchange=safely(async event=>{const file=event.target.files[0];event.target.value='';if(file){await restoreSettings(file);settingsDialog();}});
  $('#library-filter').oninput=renderLibrary;$('#library-sort').onchange=safely(e=>{if(libraryTrash){trashSort=e.target.value;renderLibrary();return;}const [librarySort,librarySortDirection]=e.target.value.split(':');changePreferences({librarySort,librarySortDirection});});$$('[data-library-view]').forEach(button=>button.onclick=safely(()=>changePreferences({libraryView:button.dataset.libraryView})));$('#settings-button').onclick=settingsDialog;$('#web-help-button').onclick=()=>webHelpDialog();$('#paste-button').onclick=()=>pasteTextDialog();
  $('#library-trash').onclick=toggleLibraryTrash;$('#library-empty-trash').onclick=safely(emptyLibraryTrash);$('#library-new-folder').onclick=()=>libraryFolderNameDialog();$('#library-folder-up').onclick=()=>libraryTrash?toggleLibraryTrash():navigateLibraryFolder(libraryFolderById.get(libraryFolderId)?.parentId||'');$('#library-folder-help').onclick=()=>modal(`<div class="dialog-heading"><h2>${t('서재 폴더 사용 안내')}</h2><button class="icon-button" data-dialog-close aria-label="${t('닫기')}">${icon('close')}</button></div>${$('#library-folder-help-content').innerHTML}<div class="dialog-actions"><button class="primary-button" data-dialog-close>${t('확인')}</button></div>`);bindLibraryFolderDrag();
  $('#open-example').onclick=safely(async()=>{const lang=language();let html=await bundledExample(lang);if(html===null){const response=await fetch('./'+exampleFile(lang));if(!response.ok)throw new Error(t('예제 문서를 불러오지 못했습니다.'));html=await response.text();}await createDocument({html,title:lang==='en'?'On Reading Slowly':'천천히 읽는다는 것',viewport:{width:960,height:800}});});
  const dismissWorkspaceMobileSidebar=event=>{
    const target=event.touches?.[0]?.target||event.target;
    if(!target?.closest?.('#workspaces')||target.closest('#sidebar,#toolbar,#tool-popover,[data-htmlmemo-reading-controls],[data-htmlmemo-ui],.mstts-player,.mstts-panel,.mstts-select-menu'))return;
    if(innerWidth>760)return;
    if(!$('#sidebar').hidden&&!document.documentElement.hasAttribute('data-app-sidebar-resizing'))closeSidebar();
    reader()?.dismissMobileSidebar?.(event,reader()?.doc?.body);
  };
  document.addEventListener('keydown',handleKey);document.addEventListener('pointerdown',event=>{if(!event.target.closest('#toolbar,#tool-popover,[data-htmlmemo-reading-controls]')&&!$('#tool-popover').hidden)closePopover();});
  for(const type of ['pointerdown','touchstart'])$('#workspaces')?.addEventListener(type,dismissWorkspaceMobileSidebar,{passive:true});
  $('#dialog').addEventListener('click',event=>{if(event.target===$('#dialog')&&!$('#dialog [data-chrome-required],#dialog [data-folder-welcome]'))$('#dialog').close();});
  // A debounced reading position alone is not an unsaved edit. Real edits and
  // in-flight folder writes still protect the user from leaving too early.
  window.addEventListener('beforeunload',event=>{if(tabs.some(t=>t.opening||t.queue?.editsPending||t.checkpoints?.error)||dataFolder?.pending){event.preventDefault();event.returnValue='';}});
  const savePositions=(checkpoint=false)=>{Promise.all(tabs.filter(t=>t.reader?.doc).map(async tab=>{tab.reader.rememberPosition();await tab.queue.flush();if(checkpoint)await tab.checkpoints.flush({force:true});})).then(()=>dataFolder?.flush()).catch(()=>{});};
  document.addEventListener('visibilitychange',()=>{if(document.hidden)savePositions();});
  window.addEventListener('pagehide',()=>savePositions(true));
  window.addEventListener('online',network);window.addEventListener('offline',network);
  window.addEventListener('focus',resumeBrowser);document.addEventListener('visibilitychange',resumeBrowser);
  window.addEventListener('storage',()=>{try{reloadStoredPreferences();applyTheme(preferences.theme,preferences.designTheme);renderLibrary();dataFolder?.schedule({settingsOnly:true});}catch(error){showError(error);}});
  matchMedia('(prefers-color-scheme:dark)').addEventListener?.('change',()=>{if(preferences.theme==='system')applyTheme(preferences.theme,preferences.designTheme);});
  window.addEventListener('resize',()=>{
    stopAppSidebarResize();applyAppSidebarWidth();
    const pop=$('#tool-popover'),editing=!pop.hidden&&pop.contains(document.activeElement)&&document.activeElement.matches('input,textarea,select,[contenteditable=true]');
    // An on-screen keyboard may resize the viewport while a palette field is being edited.
    if(!editing)closePopover();applyToolbarPosition();
    requestAnimationFrame(()=>{if(!pop.hidden)positionPopover();revealActiveTab();});
  });
  window.addEventListener('paste',handleImagePaste);
  window.addEventListener('dragover',event=>{if([...event.dataTransfer.types].includes('Files'))event.preventDefault();});window.addEventListener('drop',handleFileDrop);
}
function network() {$('#network-status').textContent=navigator.onLine?t('온라인'):t('오프라인');$('#network-status').classList.toggle('offline',!navigator.onLine);syncStatusbarVisibility();}
function fitHeader() {
  const header=$('.chrome');
  if(!header || typeof ResizeObserver==='undefined')return;
  let scheduled=false;
  const update=()=>{
    if(scheduled)return;scheduled=true;
    requestAnimationFrame(()=>{
      scheduled=false;if(!header.clientWidth)return;
      document.documentElement.style.setProperty('--chrome-height',header.offsetHeight+'px');
    });
  };
  const resize=new ResizeObserver(update);resize.observe(header);
  document.fonts?.ready?.then(update);window.addEventListener('resize',update);update();
}
async function initialize() {
  // The entry can also be loaded dynamically. A cold/streamed document must
  // finish parsing before any handler or status text is assigned to its shell.
  if(document.readyState==='loading')await new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true}));
  try{preferences=loadPreferences(localStorage);}catch{/* Checked again after storage support is confirmed. */}
  applyTheme(preferences.theme,preferences.designTheme);
  const iosStorage=usingIOSAppStorage();
  if(!supportsDataFolder(window,navigator)&&!iosStorage){chromeRequiredDialog();return;}
  document.documentElement.dataset.storageSetup='checking';updateAppInteraction();setStatusLeft(t('새 버전을 확인하는 중…'));
  try{preferences=loadPreferences(localStorage);}catch(error){toast(t('설정 일부를 읽지 못했습니다. 연결한 데이터 폴더로 복원할 수 있습니다.'),true);}
  dataFolder=new DataFolder({storage:localStorage,report:state=>{if(state.handle)folder=state.handle;renderFolderState();},onRestored:async result=>{reloadStoredPreferences();applyTheme(preferences.theme,preferences.designTheme);$('#library-sort').value=preferences.librarySort+':'+preferences.librarySortDirection;for(const tab of tabs)if(tab.reader)Object.assign(tab.reader,preferences.annotation);applyToolbarPosition();await refreshLibrary();if(result.recovered)toast(t('이전의 온전한 폴더 저장본에서 복원했습니다. 최신 변경 일부가 빠졌을 수 있습니다.'),true);}});
  applyTheme(preferences.theme,preferences.designTheme);bindUI();setupSelectLabels();fitHeader();$('#library-sort').value=preferences.librarySort+':'+preferences.librarySortDirection;network();
  // The old app must be able to update before requesting access to its folder.
  // Data already committed to this device survives the version change.
  updateController=new UpdateController({navigator,location,onOffer:offerAppUpdate,onState:appUpdateState,beforeUpdate:async()=>{if(folderSetupController)throw Error(t('진행 중인 폴더 연결을 마친 뒤 다시 시도해주세요.'));await flushInternalDocuments();await dataFolder.flush();},reload:()=>location.reload()});
  await updateController.start();
  if(document.documentElement.dataset.appUpdate==='reloading')return;
  // An installation failure leaves retry/cancel available in the update dialog.
  // Folder setup follows only after the user closes that dialog.
  if($('#app-update-dialog').open)await new Promise(resolve=>$('#app-update-dialog').addEventListener('close',resolve,{once:true}));
  if(document.documentElement.dataset.appUpdate==='reloading')return;
  setStatusLeft(t('서재 준비 중…'));
  const savedFolder=await getSetting('folder');settingsFileHandle=await getSetting('settings-file');settingsFolderHint=await getSetting('settings-folder-hint')||'';
  folder=iosStorage?await openIOSAppStorage(navigator):savedFolder;
  onStorageChange(()=>{if(activeId==='library'){clearTimeout(libraryReloadTimer);libraryReloadTimer=setTimeout(()=>{if(activeId==='library')refreshLibrary().catch(showError);},30);}});
  if(folder)await prepareStoredLibrary(iosStorage?!!savedFolder:true);else await refreshLibrary();
  activate('library');
  if(document.documentElement.dataset.storageSetup!=='paused'){
    if(needsFolderWelcome())folderWelcomeDialog();else completeFolderSetup();
  }
  startupPending=false;updateAppInteraction();
  if(!$('#folder-reconnect').hidden)$('#resume-data-folder',$('#folder-reconnect'))?.focus();
  if(typeof window.launchQueue?.setConsumer==='function')window.launchQueue.setConsumer(safely(async params=>{if(folderSetupPending&&(document.documentElement.dataset.storageSetup==='paused'||!await new Promise(resolve=>folderSetupWaiters.push(resolve))))return;const parentId=libraryFolderId;for(const handle of params.files||[])await openLocalFile(handle,parentId);}));
}
initialize().catch(error=>{startupPending=false;updateAppInteraction();setStatusLeft(t('서재를 준비하지 못했습니다.'));showError(error);});
