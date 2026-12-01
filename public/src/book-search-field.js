import {t} from './i18n.js';
import {isIOS} from './install.js';
import {icon} from './utils.js';

// The visible draft belongs to LibreMemo, even when the book supplies the search engine.
export function addBookSearchField(group,{id,clearId,draft='',submitted='',onDraft,onSubmit,onClear}){
  const doc=group.ownerDocument,win=doc.defaultView,device=win.navigator||{};
  const mobileDevice=!!device.userAgentData?.mobile||/Android|Mobi/i.test(device.userAgent||'')||isIOS(device);
  const usesButton=()=>mobileDevice||!!win.matchMedia?.('(pointer: coarse)').matches;
  const field=doc.createElement('div');
  field.className='book-search-field search-field loaded-search-field';
  field.toggleAttribute('data-mobile-device',mobileDevice);
  const input=doc.createElement('input');
  input.id=id;input.value=draft;input.autocomplete='off';
  input.setAttribute('data-book-search-draft','');
  input.setAttribute('aria-label',t('책 전체 검색어'));
  input.placeholder=t('책 전체 검색');
  input.title=t('데스크톱에서는 Enter를, 모바일에서는 검색 버튼을 누르세요.');
  const clear=doc.createElement('button');
  clear.id=clearId;clear.type='button';clear.className='icon-button loaded-search-clear';
  clear.title=t('검색어 지우기');clear.setAttribute('aria-label',t('책 전체 검색어 지우기'));
  clear.innerHTML=icon('close',14);
  const submit=doc.createElement('button');
  submit.type='button';submit.className='book-search-submit';submit.textContent=t('검색');
  submit.setAttribute('aria-label',t('책 전체 검색'));
  field.append(input,clear,submit);group.prepend(field);

  const update=()=>{
    clear.hidden=!input.value&&!submitted;
    group.toggleAttribute('data-book-search-draft-changed',input.value!==submitted);
  };
  const reset=()=>{
    submitted='';input.value='';onDraft?.('');update();onClear();
  };
  const search=(direction=0)=>{
    if(!input.value.trim()){reset();return;}
    submitted=input.value;onDraft?.(submitted);update();onSubmit(submitted,direction);
  };
  let composing=false;
  input.addEventListener('compositionstart',()=>{composing=true;});
  input.addEventListener('compositionend',()=>{composing=false;});
  input.addEventListener('input',()=>{onDraft?.(input.value);update();});
  input.addEventListener('keydown',event=>{
    if(event.key!=='Enter')return;
    event.stopPropagation();
    if(composing||event.isComposing||event.keyCode===229)return;
    event.preventDefault();
    if(!event.repeat&&!usesButton())search(event.shiftKey?-1:1);
  });
  submit.onclick=()=>{if(usesButton())search();};
  clear.onclick=()=>{reset();input.focus();};
  update();
}
