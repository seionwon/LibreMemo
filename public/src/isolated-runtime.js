import {t} from './i18n.js';
import {SCRIPT_CSP,restoreSourceReadingControls,sanitizeRuntimeHTML,serializeBookSource} from './document.js';
import {cleanSourceStorage} from './model.js';
import {muteHints,unmuteHints,NO_LOOKUPS} from './connection-hints.js';
import {needsListeningFrame,plainLook} from './listening-frame.js';
import {parentOf} from './utils.js';

const ID='data-librememo-runtime-id',MAX_HTML=64*1024*1024;
const validId=value=>typeof value==='string'&&/^r\d{1,12}$/.test(value);
export function needsIsolatedRuntime(doc) {
  for(const node of doc.querySelectorAll('*')){
    if(node.localName==='script'&&(!node.type||/^(?:module|(?:text|application)\/(?:x-)?(?:java|ecma)script)$/i.test(node.type))&&(node.getAttribute('src')||node.textContent.trim()))return true;
    if([...node.attributes].some(a=>/^on/i.test(a.name)&&a.value.trim()||/^(?:href|xlink:href)$/.test(a.name)&&/^javascript:/i.test(a.value.replace(/[\u0000-\u0020]/g,''))))return true;
  }
  return false;
}
// ---- Links. The three functions that follow are also sent to the runner as text, so they use nothing from outside. ----
/** The address of a link. An older drawing keeps it in xlink:href, and an animation in a drawing can put another one in its place. */
export function linkAddress(link) {return String(link.href?.animVal||(link.getAttribute('href')??link.getAttribute('xlink:href')??'')).trim();}
/**
 * The link that a press belongs to, if any. `way` is the way of the event, from the pressed element up (event.composedPath()).
 * The innermost link counts. A picture can have areas with links, and any part of a formula can be one. What has an effect of
 * its own keeps the press, although it stands in a link: a box to tick or its label, a button that sends or clears a form, and
 * the line that opens a <details>. Chrome and Safari agree on that (measured 2026-12-22). `runsCode` knows the links whose
 * address was taken out of the shown copy.
 */
export function pressedLink(way,runsCode) {
  const box=/^(?:checkbox|radio)$/;
  for(const node of way){
    const name=node.localName;
    if(name==='summary'||name==='label'&&box.test(node.control?.type)||(name==='input'||name==='button')&&(box.test(node.type)||node.form&&/^(?:submit|reset|image)$/.test(node.type)))return null;
    if((name==='a'||name==='area'||/MathML$/.test(node.namespaceURI))&&(node.hasAttribute('href')||node.hasAttribute('xlink:href')||node.href?.animVal||runsCode?.(node)))return node;
  }
  return null;
}
/** The code in a javascript: address, read as Chrome reads it: bytes, then UTF-8. A "%" that belongs to no byte stays as it is. */
export function linkCode(address) {
  let text='';try{text=new URL(address).href;}catch{/* Not an address */}
  if(!text.startsWith('javascript:'))return '';
  const bytes=text.slice(11).replace(/%([\da-f]{2})/gi,(whole,hex)=>String.fromCharCode(parseInt(hex,16)));
  try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Uint8Array.from(bytes,letter=>letter.charCodeAt(0)));}catch{return bytes;}
}
const locator=node=>{const path=[];for(let n=node,up;n&&(up=parentOf(n));n=up)path.unshift([...up.children].indexOf(n));return {tag:node?.localName,id:node?.id,anchor:node?.getAttribute?.('data-librememo-anchor'),path};};
const locate=(doc,key)=>{let node=key.id?doc.getElementById(key.id):null;if(!node&&/^(?:body|(?:n|js)\d+)$/.test(key.anchor))node=doc.querySelector('[data-librememo-anchor="'+key.anchor+'"]');if(!node){node=doc.documentElement;for(const index of key.path)node=node?.children[index];}return node?.localName===key.tag?node:null;};
// A parent's content patch already contains its descendants. Share ancestor
// checks within this batch instead of comparing every changed node pair.
export function runtimeMutationRoots(entries,above=parentOf) {
  const content=new Set(entries.filter(([,kind])=>kind==='content').map(([node])=>node)),covered=new WeakMap();
  return entries.filter(([node])=>{
    if(!node.isConnected||node.closest('script,template'))return false;
    let parent=above(node),inside=false;const path=[];
    while(parent){
      if(content.has(parent)){inside=true;break;}
      if(covered.has(parent)){inside=covered.get(parent);break;}
      path.push(parent);parent=above(parent);
    }
    for(const ancestor of path)covered.set(ancestor,inside);
    return !inside;
  });
}
export function privateRuntimeSource(doc,source) {
  if(!doc.querySelector('#librememo-annotation-layer,[data-librememo-mark],[data-librememo-search]')&&![...doc.querySelectorAll('#librememo-data')].some(node=>node.parentElement!==doc.head))return source;
  // Stream ordinary originals; unusual metadata locations and already drawn
  // exports need a cleaned copy before any source code can read the document.
  const clone=doc.documentElement.cloneNode(true);
  clone.querySelectorAll('#librememo-data,#librememo-annotation-layer,#librememo-annotation-style,[data-librememo-ui]').forEach(node=>node.remove());
  // The displayed document also contains our script-src 'none' prefix. The
  // opaque runner gets its own restrictive policy before these cleaned bytes.
  for(const node of clone.querySelectorAll('meta[http-equiv]'))if(/^content-security-policy$/i.test(node.getAttribute('http-equiv')))node.remove();
  for(const node of [...clone.querySelectorAll('[data-librememo-mark],[data-librememo-search]')].reverse())node.replaceWith(...node.childNodes);
  return new Blob(['<!doctype html>'+clone.outerHTML],{type:'text/html;charset=utf-8'});
}

const HIDDEN_FRAME='position:fixed;left:0;top:0;width:1100px;height:900px;border:0;opacity:0;pointer-events:none;z-index:-1';
/**
 * An empty page that the app's service worker answers with "Connection-Allowlist: ()". Nothing inside it can open a
 * connection. A content policy cannot promise that: it covers neither WebRTC nor the link hints a script adds while it
 * runs. Returns null where no such page can be had (the first visit, a page opened from a file). The runner then sits
 * directly in the app, with its sandbox and its content policy alone.
 */
function openScriptRoom(host) {
  const owner=host.ownerDocument;
  if(!owner.defaultView?.navigator?.serviceWorker?.controller)return Promise.resolve(null);
  return new Promise(resolve=>{
    const room=owner.createElement('iframe');let timer=0;
    room.setAttribute('data-librememo-script-room','');room.setAttribute('aria-hidden','true');room.tabIndex=-1;room.inert=true;room.style.cssText=HIDDEN_FRAME;
    const finish=()=>{
      clearTimeout(timer);room.removeEventListener('load',finish);
      // Another worker or a server without this page answers something else. Only the mark proves the header.
      let ready=false;try{ready=room.contentDocument.documentElement.hasAttribute('data-librememo-script-room');}catch{/* An error page */}
      if(!ready)room.remove();resolve(ready?room:null);
    };
    timer=setTimeout(finish,3000);room.addEventListener('load',finish);
    room.src=new URL('script-room.html',owner.baseURI).href;host.append(room);
  });
}

// This function is serialized into the opaque child before ANY source script.
// No app settings, annotations, tokens, storage handles or executable RPC enter it.
function bootstrap(channel,preferences,safari,mutationRoots,linkAddress,pressedLink,linkCode) {
  const ID='data-librememo-runtime-id',MAX=64*1024*1024,send=parent.postMessage.bind(parent),ids=new WeakMap(),nodes=new Map();
  window.name='librememo-runtime-'+channel;
  // As parentOf() in utils.js: a form answers to the names of its fields, the platform's own property does not.
  const parentElement=Object.getOwnPropertyDescriptor(Node.prototype,'parentElement').get,parentOf=node=>parentElement.call(node);
  // No content policy covers WebRTC. This is the only guard where the runner has no room of its own (openScriptRoom).
  for(const name of ['RTCPeerConnection','webkitRTCPeerConnection'])try{Object.defineProperty(window,name,{value:undefined});}catch{}
  // Hidden execution frames do not receive rendering opportunities. Source
  // books still need a cancellable animation callback to finish lazy chapters.
  window.requestAnimationFrame=callback=>setTimeout(()=>callback(performance.now()),16);
  window.cancelAnimationFrame=id=>clearTimeout(id);
  // document.open() takes away every listener of the page, and these with them. They are kept for a document that writes itself.
  const listen=EventTarget.prototype.addEventListener,ears=[],hear=(...ear)=>{ears.push(ear);listen.apply(window,ear);};
  let serial=0,started=false,timer=0,appliedInput=0;const dirty=new Map(),controls=new Map(),controlNodes=new Set(),removed=new Set();
  let storageTimer=0;
  const storage=(entries=[],persist=false)=>{const values=new Map(entries),changed=()=>{if(persist&&!storageTimer)storageTimer=setTimeout(()=>{storageTimer=0;send({channel,type:'storage',entries:[...values]},'*');},30);};return {get length(){return values.size;},key:i=>[...values.keys()][i]??null,getItem:key=>values.get(String(key))??null,setItem:(key,value)=>{key=String(key);value=String(value);if(values.get(key)===value)return;const next=new Map(values);next.set(key,value);if(key.length>1000||next.size>256||[...next].reduce((sum,[k,v])=>sum+k.length+v.length,0)>262144)throw new DOMException('문서 설정 저장 한도를 넘었습니다.','QuotaExceededError');values.set(key,value);changed();},removeItem:key=>{if(values.delete(String(key)))changed();},clear:()=>{if(values.size){values.clear();changed();}}};};
  // Only this document's own bounded preferences can survive reopening. No
  // values from the app's localStorage, settings or other documents enter it.
  for(const key of ['localStorage','sessionStorage'])try{Object.defineProperty(window,key,{value:storage(key==='localStorage'?preferences:[],key==='localStorage')});}catch{}
  const key=node=>{if(!ids.has(node)){const id='r'+(++serial);ids.set(node,id);nodes.set(id,node);if(['input','textarea','select'].includes(node.localName))controlNodes.add(node);}return ids.get(node);};
  const inert=node=>node?.closest?.('script,template');
  // The shown copy loses its javascript: addresses. The reader still has to know that a press on such a link is one.
  const runsCode=node=>(node.localName==='a'||node.localName==='area'||/MathML$/.test(node.namespaceURI))&&/^javascript:/i.test(linkAddress(node).replace(/[\t\n\r]/g,''));
  const html=(node,code=[])=>{
    const clone=node.cloneNode(true),from=[node,...node.querySelectorAll('*')],to=[clone,...clone.querySelectorAll('*')];
    for(let i=0;i<from.length;i++){to[i].setAttribute(ID,key(from[i]));if(runsCode(from[i]))code.push(key(from[i]));if(from[i].localName==='input'&&!/^(?:file|password)$/i.test(from[i].type)){to[i].setAttribute('value',from[i].value);if(/^(?:checkbox|radio)$/i.test(from[i].type)){if(from[i].checked)to[i].setAttribute('checked','');else to[i].removeAttribute('checked');}}if(from[i].localName==='textarea')to[i].textContent=from[i].value;if(from[i].localName==='option'){if(from[i].selected)to[i].setAttribute('selected','');else to[i].removeAttribute('selected');}}
    // Volume/image payloads already exist in the non-executable source reader.
    // Never copy them on every chapter, and never send annotation metadata.
    for(const script of clone.querySelectorAll('script'))if(script.id!=='book-manifest')script.remove();
    clone.querySelectorAll('#librememo-data,link[rel="preload"],link[rel="prefetch"],link[rel="preconnect"],link[rel="xrefetch"],link[rel="xreconnect"]').forEach(n=>n.remove());
    return clone.outerHTML;
  };
  const emit=value=>send({channel,...value},'*');
  // App-owned search/bookmark navigation already has a precise target. Do not
  // turn its echoed hashchange into a new source navigation that resets it.
  const silentHashes=[];let navigationSuppressed=0,navigationEnabled=false,pendingNavigation=null,lastSection='';
  const recordNavigation=value=>{if(started&&navigationEnabled&&!navigationSuppressed){pendingNavigation=value;schedule();}};
  const rememberSilentHash=href=>{silentHashes.push(href);if(silentHashes.length>128)silentHashes.shift();};
  const setHashSilently=hash=>{const before=location.href;location.hash=hash;if(location.href!==before)rememberSilentHash(location.href);};
  hear('hashchange',event=>{
    if(event.isTrusted){if(moving)moving=false;else placed();}
    const index=silentHashes.indexOf(event.newURL);
    if(index>=0){silentHashes.splice(index,1);return;}
    if(event.newURL===location.href)recordNavigation({hash:location.hash});
  });
  for(const method of ['pushState','replaceState']){
    const original=history[method].bind(history);
    history[method]=function(state,title,url){
      // A fragment in srcdoc otherwise resolves against the app's base URL,
      // which native history correctly refuses to rewrite from this origin.
      const ownURL=typeof url==='string'&&url.startsWith('#')?location.href.split('#')[0]+url:url;
      const result=arguments.length>2?original(state,title,ownURL):original(state,title);if(method==='pushState')placed();
      if(location.hash)recordNavigation({hash:location.hash});return result;
    };
  }
  // The history is the one of the whole tab, and Safari would lead the app itself back to the page before it (measured
  // 2026-12-22). There a document moves among places of its own only. Nowhere does it start again: its scripts would be lost.
  const entries=history.length,go=history.go.bind(history);let places=0,ahead=0,moving=false;
  const placed=()=>{places++;ahead=0;};
  history.go=steps=>{
    const by=Math.trunc(steps)||0;if(!by||safari&&(by<0?Math.min(places,history.length-entries)<-by:ahead<by))return;
    places+=by;ahead-=by;moving=true;go(by);
  };
  history.back=()=>history.go(-1);history.forward=()=>history.go(1);
  // A document can write itself anew once it is loaded. After the app has shown it, that would take the shown one away.
  const open=document.open;
  for(const name of ['open','write','writeln']){
    const original=document[name];
    document[name]=function(...args){
      if(document.readyState!=='loading'){
        if(started)return name==='open'?document:undefined;
        open.call(document);for(const ear of ears)listen.apply(window,ear);
        if(name==='open')return document;
      }
      return original.apply(document,args);
    };
  }
  const scrollIntoView=Element.prototype.scrollIntoView;
  if(scrollIntoView)Element.prototype.scrollIntoView=function(...args){const result=scrollIntoView.apply(this,args);recordNavigation({target:key(this)});return result;};
  const publish=()=>{
    timer=0;
    if(!started){if(!document.body)return;const code=[],snapshot=html(document.documentElement,code);if(snapshot.length>MAX){emit({type:'error',message:'문서의 실행 결과가 안전한 표시 한도(64MB)를 넘었습니다.'});return;}emit({type:'initial',html:snapshot,code,assets:[...document.querySelectorAll('script[id^="book-asset-"]')].map(node=>node.id)});started=true;lastSection=document.getElementById('reader-content')?.dataset.section||'';dirty.clear();return;}
    const entries=[...dirty];dirty.clear();
    const roots=mutationRoots(entries,parentOf);
    const patches=[];let length=0;
    for(const [node,kind] of roots){const code=[],value=kind==='attributes'?{id:key(node),kind,tag:node.localName,attributes:[...node.attributes].map(a=>[a.name,a.value]),revision:appliedInput}:{id:key(node),kind,html:html(node,code),code};length+=value.html?.length||JSON.stringify(value.attributes).length;if(length>MAX){emit({type:'error',message:'문서 변경의 크기가 안전한 표시 한도(64MB)를 넘었습니다.'});return;}patches.push(value);}
    let emittedControls=0;
    for(const node of [...controlNodes]){
      if(!node.isConnected){controlNodes.delete(node);continue;}
      if(++emittedControls>2048)break;
      if(/^(?:file|password)$/i.test(node.type)||node.value.length>200000)continue;
      const id=key(node),state=JSON.stringify([node.value,!!node.checked,appliedInput]);if(controls.get(id)!==state){controls.set(id,state);patches.push({id,kind:'control',value:node.value,checked:!!node.checked,revision:appliedInput});}
    }
    const released=[];for(const root of removed)if(!root.isConnected)for(const node of [root,...(root.querySelectorAll?.('*')||[])]){if(node.localName==='script'&&/^book-asset-\d{1,10}$/.test(node.id))released.push(node.id);nodes.delete(ids.get(node));controls.delete(ids.get(node));controlNodes.delete(node);}removed.clear();if(released.length)emit({type:'released-assets',ids:[...new Set(released)]});
    if(patches.length)emit({type:'patches',patches});
    const section=document.getElementById('reader-content')?.dataset.section||'';
    if(section!==lastSection){lastSection=section;if(section&&section.length<2000&&!pendingNavigation&&navigationEnabled&&!navigationSuppressed)try{const hash='#'+encodeURIComponent(section);if(hash.length<2000)pendingNavigation={hash};}catch{/* Ignore malformed source section identifiers. */}}
    // Publish DOM first: a new scroll target must exist in the visible reader.
    if(pendingNavigation){const navigation=pendingNavigation;pendingNavigation=null;if(navigationEnabled&&!navigationSuppressed)emit({type:'navigation',...navigation});}
  };
  const schedule=()=>{if(!timer)timer=setTimeout(publish,30);};
  new MutationObserver(records=>{
    if(!started)return;
    let immediate=false;
    for(const record of records){
      for(const node of record.removedNodes||[])if(node.nodeType===1)removed.add(node);
      if(record.type==='childList'&&[...record.addedNodes,...record.removedNodes].every(node=>node.nodeType===1&&node.localName==='script'))continue;
      const node=record.target.nodeType===1?record.target:record.target.parentElement;if(!node||inert(node))continue;const kind=record.type==='attributes'?'attributes':'content';if(dirty.get(node)!=='content')dirty.set(node,kind);
      if(record.type==='attributes'&&record.target===document.documentElement&&record.attributeName==='data-reader-ready'&&document.documentElement.dataset.readerReady==='false')immediate=true;
    }
    if(immediate){clearTimeout(timer);publish();}else schedule();
  }).observe(document,{subtree:true,childList:true,characterData:true,attributes:true});
  // ---- Presses ----
  // No link may take this hidden frame elsewhere, because the scripts of the document would end with it. A hash would lead to
  // the app itself (srcdoc has its base address), and where a policy refuses an address, Chrome puts an error page here. So a
  // link gets its press as one of the right mouse button: no browser follows that, and everything else in the link works as
  // ever. The page sees an ordinary press. What the link does is done here, once every handler has had its say, those on
  // window included. (Chrome and Safari, measured 2026-12-22.)
  const click=HTMLElement.prototype.click,dispatch=EventTarget.prototype.dispatchEvent,sent=new WeakSet();
  const COPIED=['bubbles','cancelable','composed','detail','screenX','screenY','clientX','clientY','ctrlKey','shiftKey','altKey','metaKey'];
  // The way of a press that starts at this element, through shadow trees too.
  const wayOf=node=>{let way=[];listen.call(node,'librememo-way',event=>{way=event.composedPath();event.stopImmediatePropagation();},{capture:true,once:true});dispatch.call(node,new Event('librememo-way',{composed:true}));return way;};
  const sendForm=(form,submitter=null)=>{
    if(!form?.isConnected)return;
    if(typeof form.checkValidity==='function'&&!form.noValidate&&!form.checkValidity())return;
    dispatch.call(form,typeof SubmitEvent==='function'?new SubmitEvent('submit',{bubbles:true,cancelable:true,...(submitter?{submitter}:{})}):new Event('submit',{bubbles:true,cancelable:true}));
  };
  // Press this element. `given` is the press that a script of the page has made itself. Returns false when a handler prevented it.
  const press=(node,given)=>{
    // A second press can be on its way while the first one switches its button off.
    if(node.matches(':disabled'))return false;
    const way=given&&!given.bubbles?[node]:wayOf(node),link=pressedLink(way),init={bubbles:true,cancelable:true,composed:true};
    if(given)for(const name of COPIED)init[name]=given[name];
    const event=new PointerEvent('click',{...init,view:window,pointerId:-1,button:link?2:0});sent.add(event);
    if(link)Object.defineProperties(event,{button:{value:0},which:{value:1}});
    const button=link?null:way.find(item=>(item.localName==='button'||item.localName==='input')&&item.form&&/^(?:submit|image)$/.test(item.type)),form=button?.form;
    let submitted=false;const note=()=>{submitted=true;};
    listen.call(window,'submit',note,true);
    try{dispatch.call(node,event);}finally{removeEventListener('submit',note,true);}
    // A script that made the press looks at its own event afterwards.
    if(event.defaultPrevented){given?.preventDefault();return false;}
    // The sandbox keeps a form from being sent. Chrome then leaves out the submit event as well, so the scripts get one from here.
    if(form&&!submitted&&button.isConnected&&!button.matches(':disabled'))sendForm(form,button);
    // The handlers may have given the link another address.
    const followed=pressedLink(way);if(followed)follow(followed);
    return true;
  };
  const follow=link=>{
    const address=linkAddress(link);
    if(address.startsWith('#')){
      setHashSilently(address);
      // "#" alone is a way up only if no handler wants it for something else, and one in a script from the network never got here to say so.
      if(address!=='#')recordNavigation({hash:location.hash});
      else if(![...document.scripts].some(script=>script.src&&!/^(?:data|blob):/i.test(script.src)))recordNavigation({hash:address});
      return;
    }
    // Chrome leaves out the code of an address in a sandboxed frame, so it runs in the way the other scripts of the document do.
    // Code that leaves the page would end the scripts, so it stays without effect, also where the address only names a function that does it.
    const code=linkCode(address);if(!code||leaves(code))return;
    const script=document.createElement('script');script.textContent=code;document.documentElement.append(script);script.remove();
  };
  const LEAVES=/\blocation(?:\s*\.\s*(?:href|pathname|search|host|hostname|port|protocol))?\s*=(?!=)|\blocation\s*\.\s*(?:assign|replace|reload)\b|\bopen\s*\([^;]*_self/;
  const leaves=code=>LEAVES.test(code)||[...code.matchAll(/[\w$]+(?:\.[\w$]+)*(?=\s*\()/g)].some(([name])=>{
    try{const called=(0,eval)(name);return typeof called==='function'&&LEAVES.test(Function.prototype.toString.call(called));}
    catch{return false;/* There is no such function, or it belongs to another window */}
  });
  // The scripts of a page press links as well.
  HTMLElement.prototype.click=function(){if(pressedLink(wayOf(this)))press(this);else click.call(this);};
  EventTarget.prototype.dispatchEvent=function(event){return event instanceof MouseEvent&&event.type==='click'&&!event.button&&!sent.has(event)&&this instanceof Element&&pressedLink(event.bubbles?wayOf(this):[this])?press(this,event):dispatch.call(this??window,event);};
  // What is left are the presses that the browser makes, such as the one a label passes on to its field. They follow no link.
  hear('click',event=>{if(event instanceof MouseEvent&&!sent.has(event)&&pressedLink(event.composedPath()))event.preventDefault();},true);
  const command=value=>{
    if(value?.channel!==channel)return;
    if(value?.type==='sidebar'&&typeof value.open==='boolean'){
      if(!document.getElementById('reader-nav'))return;
      const menu=document.getElementById('reader-menu');let changed=false;
      if(document.body.classList.contains('toc-open')!==value.open){document.body.classList.toggle('toc-open',value.open);changed=true;}
      if(menu&&menu.getAttribute('aria-expanded')!==String(value.open)){menu.setAttribute('aria-expanded',String(value.open));changed=true;}
      if(changed)schedule();return;
    }
    if(value.type==='hash'&&typeof value.hash==='string'&&value.hash.length<2000){
      navigationEnabled=false;pendingNavigation=null;const before=location.href;setHashSilently(value.hash);
      // A script can change chapters without changing its URL. Replaying an
      // app target must still run the book's handler when that hash is equal.
      if(location.href===before)dispatchEvent(new HashChangeEvent('hashchange',{oldURL:before,newURL:location.href}));return;
    }
    if(value.type==='reset-font'&&/^r\d{1,12}$/.test(value.smallerId)&&/^r\d{1,12}$/.test(value.largerId)&&Number.isFinite(value.base)){
      const smaller=nodes.get(value.smallerId),larger=nodes.get(value.largerId);
      if(!smaller?.isConnected||!larger?.isConnected)return;
      const parsePx=(v,root=16)=>{const m=/^\s*(\d*\.?\d+)\s*(px|rem|em|%|pt)?\s*$/i.exec(String(v||''));if(!m)return NaN;const n=Number.parseFloat(m[1]),u=(m[2]||'px').toLowerCase();return u==='rem'||u==='em'?n*root:u==='%'?(n/100)*root:u==='pt'?n*(96/72):n<4&&!m[2]?n*root:n;};
      const readSize=()=>{
        const root=Number.parseFloat(getComputedStyle(document.documentElement).fontSize)||16;
        const target=document.querySelector('#reader-content,main,article,.reader-content,.book-content')||document.body;
        const raw=[document.documentElement?.getAttribute?.('style'),document.body?.getAttribute?.('style'),target?.getAttribute?.('style')].filter(Boolean).join(';');
        const m=/--(?:read|font|reader-font)-size\s*:\s*([^;]+)/i.exec(raw)||/\bfont-size\s*:\s*([^;]+)/i.exec(raw);
        const inline=document.documentElement?.style?.getPropertyValue?.('--read-size')||document.body?.style?.getPropertyValue?.('--read-size')||document.documentElement?.style?.getPropertyValue?.('--font-size')||document.body?.style?.getPropertyValue?.('--font-size')||document.documentElement?.style?.getPropertyValue?.('--reader-font-size')||document.body?.style?.getPropertyValue?.('--reader-font-size')||m?.[1];
        return parsePx(inline,root)||parsePx(target?.style?.fontSize,root)||parsePx(document.body?.style?.fontSize,root)||Number.parseFloat(getComputedStyle(target).fontSize)||18;
      };
      navigationEnabled=false;pendingNavigation=null;navigationSuppressed++;
      try{
        for(let i=0;i<24;i++){
          const now=readSize();if(Math.abs(now-value.base)<.05)break;
          const btn=now>value.base?smaller:larger;if(!btn||btn.disabled)break;
          btn.click();
          const next=readSize();
          if(Math.abs(next-now)<.01||(now>value.base&&next<value.base-.05)||(now<value.base&&next>value.base+.05))break;
        }
      }finally{navigationSuppressed--;if(typeof dirty!=='undefined'){if(dirty.get(smaller)!=='content')dirty.set(smaller,'attributes');if(dirty.get(larger)!=='content')dirty.set(larger,'attributes');if(dirty.get(document.documentElement)!=='content')dirty.set(document.documentElement,'attributes');}schedule();}
      return;
    }
    if(!['click','input','change','toggle','submit'].includes(value.type)||!/^r\d{1,12}$/.test(value.id))return;
    const node=nodes.get(value.id);if(!node?.isConnected)return;
    if(value.type==='toggle'&&node.localName==='details'){if(Number.isSafeInteger(value.revision)&&value.revision>=0)appliedInput=Math.max(appliedInput,value.revision);if(node.open!==!!value.open)node.open=!!value.open;return;}
    if(value.type==='submit'&&node.localName==='form'){navigationEnabled=true;pendingNavigation=null;sendForm(node);schedule();return;}
    if(value.type==='input'||value.type==='change'){
      if(!['input','textarea','select'].includes(node.localName)||typeof value.value!=='string'||value.value.length>200000)return;
      if(Number.isSafeInteger(value.revision)&&value.revision>=0)appliedInput=Math.max(appliedInput,value.revision);
      navigationEnabled=true;pendingNavigation=null;
      if(node.localName==='input'&&/^(?:checkbox|radio)$/i.test(node.type)){
        if(typeof value.checked==='boolean'&&node.checked!==value.checked){
          if(/^radio$/i.test(node.type)&&!value.checked){
            const setChecked=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'checked')?.set;
            if(setChecked)setChecked.call(node,false);else node.checked=false;
          }else node.click();
        }
        schedule();return;
      }
      if(node.value!==value.value){
        const proto=node.localName==='textarea'?HTMLTextAreaElement.prototype:node.localName==='select'?HTMLSelectElement.prototype:HTMLInputElement.prototype;
        const setValue=Object.getOwnPropertyDescriptor(proto,'value')?.set;
        if(setValue)setValue.call(node,value.value);else node.value=value.value;
      }
      node.dispatchEvent(new Event(value.type,{bubbles:true}));schedule();return;
    }
    // No eval, arbitrary property access, network/file request or parent callback.
    if(value.type==='click'){
      const silent=value.navigate===false,before=location.href;navigationEnabled=!silent;pendingNavigation=null;if(silent)navigationSuppressed++;
      try{press(node);}finally{
        if(silent){navigationSuppressed--;if(location.href!==before&&!silentHashes.includes(location.href))rememberSilentHash(location.href);}
        if(typeof dirty!=='undefined'&&dirty.get(node)!=='content')dirty.set(node,'attributes');
        schedule();
      }
    }
  };
  let commandPort;
  hear('message',event=>{
    const value=event.data;if(commandPort||event.source!==parent&&event.source!==parent.parent||value?.channel!==channel||value.type!=='connect'||!event.ports[0])return;
    commandPort=event.ports[0];commandPort.onmessage=message=>command(message.data);
  });
  hear('DOMContentLoaded',()=>setTimeout(publish,0),{once:true});
  if(document.readyState!=='loading')schedule();
}

/** Source code runs in an opaque origin. Only inert, sanitized DOM comes back. */
export class IsolatedRuntime {
  constructor({host,doc,source,storage=[],onStorage=()=>{},onNavigate=()=>{},onScroll=()=>{},onPatch=()=>{},onError=()=>{}}) {
    this.host=host;this.doc=doc;this.source=source;this.storage=cleanSourceStorage(storage);this.onStorage=onStorage;this.onNavigate=onNavigate;this.onScroll=onScroll;this.onPatch=onPatch;this.onError=onError;this.channel=crypto.randomUUID();this.queue=Promise.resolve();this.disposed=false;this.listeners=[];this.nodes=new Map();this.attributes=new Map();this.controlRevisions=new Map();this.inputRevision=0;this.code=new Set();
  }
  async start() {
    const opening=openScriptRoom(this.host).then(room=>{if(this.disposed)room?.remove();else this.room=room;return room;});
    this.originalScripts=[...this.doc.querySelectorAll('script')].filter(node=>node.id!=='librememo-data').map(node=>({node,parent:locator(node.parentElement)}));
    this.originalHandlers=[];for(const node of this.doc.querySelectorAll('*')){const attributes=[...node.attributes].filter(a=>/^on/i.test(a.name)||/^(?:href|xlink:href)$/.test(a.name)&&/^javascript:/i.test(a.value.trim())).map(a=>[a.name,a.value]);if(attributes.length)this.originalHandlers.push({target:locator(node),attributes});}
    // Remove exported notes before the source gets to run. The original source
    // Blob remains immutable in storage; the app's live metadata never enters it.
    const original=privateRuntimeSource(this.doc,this.source);
    const source=await muteHints(await serializeBookSource(original,{version:1,annotations:[],bookmarks:[],view:{},execution:{allowScripts:false}}));
    const room=await opening;if(this.disposed)return;
    const owner=room?room.contentDocument:this.host.ownerDocument,win=owner.defaultView;
    const frame=owner.createElement('iframe');this.frame=frame;frame.setAttribute('sandbox','allow-scripts');frame.setAttribute('data-librememo-runtime-runner','');frame.name='librememo-runtime-'+this.channel;frame.title=t('문서 스크립트 격리 실행');frame.setAttribute('aria-hidden','true');frame.tabIndex=-1;frame.referrerPolicy='no-referrer';
    // Keep it in the viewport so Chrome does not throttle book timers. Inert,
    // transparent and outside pointer/tab interaction, it never becomes UI.
    frame.inert=true;frame.style.cssText=HIDDEN_FRAME;
    const script='('+bootstrap.toString()+')('+[JSON.stringify(this.channel),JSON.stringify(this.storage).replaceAll('<','\\u003c'),needsListeningFrame(),runtimeMutationRoots,linkAddress,pressedLink,linkCode].join(',')+');';
    const policy=SCRIPT_CSP.replace("frame-src 'self'","frame-src 'none'");
    // A sandboxed Blob URL cannot reliably change its fragment in Chrome.
    // Stream immutable source bytes INSIDE an opaque srcdoc instead; no full
    // source string or same-origin execution is needed in the app window.
    const prefix='<!doctype html><head><meta charset="utf-8">'+NO_LOOKUPS+'<meta http-equiv="Content-Security-Policy" content="'+policy+'"><script>'+script+'</script></head>';
    const loader=async event=>{
      if(event.source!==parent&&event.source!==parent.parent||event.data?.channel!==CHANNEL||event.data.type!=='source'||!(event.data.source instanceof Blob))return;
      removeEventListener('message',loader);
      try{
        const reader=event.data.source.stream().getReader(),decoder=new TextDecoder('utf-8');
        document.open();document.write(PREFIX);
        for(;;){const {done,value}=await reader.read();if(done)break;document.write(decoder.decode(value,{stream:true}));}
        document.write(decoder.decode());document.close();
      }catch(error){parent.postMessage({channel:CHANNEL,type:'error',message:String(error.message)},'*');}
    };
    const loaderCode=loader.toString().replaceAll('CHANNEL',JSON.stringify(this.channel)).replaceAll('PREFIX',JSON.stringify(prefix).replaceAll('<','\\u003c'));
    const loaderHTML='<!doctype html><meta charset="utf-8">'+NO_LOOKUPS+'<meta http-equiv="Content-Security-Policy" content="'+policy+'"><script>(()=>{const loader='+loaderCode+';addEventListener("message",loader);parent.postMessage({type:"source-ready",channel:'+JSON.stringify(this.channel)+'},"*");})();</script>';
    const initial=new Promise((resolve,reject)=>{this.resolve=resolve;this.reject=reject;this.timer=setTimeout(()=>this.fail(Error(t('문서 스크립트의 격리 실행 결과를 준비하지 못했습니다.'))),30000);});
    this.receive=event=>{
      const value=event.data;if(this.disposed||event.source!==frame.contentWindow||value?.channel!==this.channel)return;
      if(value.type==='source-ready'){if(!this.sourceDelivered){this.sourceDelivered=true;frame.contentWindow.postMessage({type:'source',channel:this.channel,source},'*');}return;}
      if(value.type==='initial'&&!this.port){
        // Establish the port in the app window's own message callback. A DOM
        // callback invoked in the static child has that child's incumbent
        // Window, so Window.postMessage source identity is not a command bus.
        const connection=new win.MessageChannel();this.port=connection.port1;
        frame.contentWindow.postMessage({channel:this.channel,type:'connect'},'*',[connection.port2]);
      }
      this.queue=this.queue.then(()=>this.accept(value)).catch(error=>this.fail(error));
    };
    win.addEventListener('message',this.receive);this.window=win;
    frame.srcdoc=loaderHTML;(room?owner.body:this.host).append(frame);
    await initial;this.bind();return this;
  }
  fail(error) {clearTimeout(this.timer);if(this.reject){this.reject(error);this.resolve=this.reject=null;}else if(!this.disposed)this.onError(error);this.dispose();}
  async accept(value) {
    if(this.disposed)return;
    if(value.type==='navigation'){
      if(this.resolve)return;
      if(validId(value.target)){const target=this.nodes.get(value.target);if(target?.isConnected)this.onScroll(target);return;}
      if(this.resolve||typeof value.hash!=='string'||value.hash.length>=2000||!/^#[^\u0000-\u001f\u007f]*$/.test(value.hash))return;
      // Update only this displayed document's fragment, without echoing a
      // hashchange back to the source and racing a later click.
      const win=this.doc.defaultView;
      try{win?.history?.replaceState(null,'',win.location.href.split('#')[0]+value.hash);}catch{/* A restricted display URL must not disable its source controls. */}
      this.onNavigate(value.hash);return;
    }
    if(value.type==='storage'){
      if(!Array.isArray(value.entries)||value.entries.length>256||JSON.stringify(value.entries).length>600000)return;
      const entries=cleanSourceStorage(value.entries);if(JSON.stringify(entries)!==JSON.stringify(this.storage)){this.storage=entries;this.onStorage(entries);}return;
    }
    if(value.type==='released-assets'){
      if(Array.isArray(value.ids)&&value.ids.length<=10000)for(const id of value.ids)if(typeof id==='string'&&/^book-asset-\d{1,10}$/.test(id)){const node=this.doc.getElementById(id);if(node?.localName==='script'&&node.type==='application/octet-stream')node.remove();}return;
    }
    if(value.type==='error'){this.fail(Error(t(String(value.message).slice(0,300))));return;}
    if(value.type==='initial'){
      if(!this.resolve||typeof value.html!=='string'||value.html.length>MAX_HTML)throw Error(t('유효하지 않은 문서 실행 결과입니다.'));
      const next=sanitizeRuntimeHTML(unmuteHints(value.html)),payloads=[...this.doc.querySelectorAll('script[type="application/octet-stream"]')],metadata=this.doc.getElementById('librememo-data');
      this.doc.head.replaceChildren(...[...next.head.childNodes].map(node=>this.doc.importNode(node,true)));this.doc.body.replaceChildren(...[...next.body.childNodes].map(node=>this.doc.importNode(node,true)));
      if(metadata)this.doc.head.append(metadata);
      const assets=Array.isArray(value.assets)&&value.assets.length<=10000?new Set(value.assets):null;
      for(const node of payloads)if(!assets||!/^book-asset-\d{1,10}$/.test(node.id)||assets.has(node.id))this.doc.body.append(node);
      this.copyAttributes(this.doc.documentElement,next.documentElement);this.copyAttributes(this.doc.body,next.body);this.copyAttributes(this.doc.head,next.head);
      this.doc.documentElement.setAttribute('data-librememo-isolated-runtime','');
      this.index(this.doc.documentElement);this.noteCode(value.code);
      this.onPatch();
      clearTimeout(this.timer);const done=this.resolve;this.resolve=this.reject=null;done();return;
    }
    if(value.type!=='patches'||!Array.isArray(value.patches)||value.patches.length>10000||JSON.stringify(value.patches).length>MAX_HTML)return;
    for(const patch of value.patches){
      if(!validId(patch?.id))continue;
      const target=this.nodes.get(patch.id);if(!target?.isConnected)continue;
      if(patch.kind==='control'){
        const revision=Number.isSafeInteger(patch.revision)&&patch.revision>=0?patch.revision:0;
        if(revision>=(this.controlRevisions.get(patch.id)||0)&&['input','textarea','select'].includes(target.localName)&&!/^(?:file|password)$/i.test(target.type)&&typeof patch.value==='string'&&patch.value.length<=200000){if(target.value!==patch.value)target.value=patch.value;if(target.localName==='input'&&/^(?:checkbox|radio)$/i.test(target.type)&&target.checked!==(patch.checked===true))target.checked=patch.checked===true;}
      }else if(patch.kind==='attributes'){
        // What is safe depends on the element (a link's rel, a frame's srcdoc), so attributes are cleaned for the element that gets them.
        if(patch.tag!==target.localName||!/^[a-z][a-z0-9-]{0,63}$/.test(patch.tag)||!Array.isArray(patch.attributes)||patch.attributes.length>200)continue;
        const temp=new DOMParser().parseFromString('<html><head></head><body></body></html>','text/html'),special=['html','head','body'].includes(patch.tag),node=special?(patch.tag==='html'?temp.documentElement:temp[patch.tag]):temp.createElement(patch.tag);if(!special)temp.body.append(node);
        for(const pair of patch.attributes)if(Array.isArray(pair)&&pair.length===2&&pair.every(v=>typeof v==='string'))try{node.setAttribute(pair[0],unmuteHints(pair[1]));}catch{}
        if(['href','xlink:href'].some(name=>/^\s*javascript:/i.test((node.getAttribute(name)||'').replace(/[\t\n\r]/g,''))))this.noteCode([patch.id]);
        node.setAttribute(ID,patch.id);
        const safeDoc=sanitizeRuntimeHTML(temp.documentElement.outerHTML),safe=special?(patch.tag==='html'?safeDoc.documentElement:safeDoc[patch.tag]):safeDoc.body.firstElementChild;if(safe)this.copyAttributes(target,safe,patch.revision);
      }else if(patch.kind==='content'&&typeof patch.html==='string'&&patch.html.length<=MAX_HTML){
        const html=unmuteHints(patch.html),safe=sanitizeRuntimeHTML(target===this.doc.documentElement?html:target===this.doc.head?'<html>'+html+'<body></body></html>':target===this.doc.body?'<html><head></head>'+html+'</html>':'<html><head></head><body>'+html+'</body></html>');
        const replacement=target===this.doc.documentElement?safe.documentElement:target===this.doc.head?safe.head:target===this.doc.body?safe.body:safe.body.firstElementChild;
        if(!replacement||replacement.localName!==target.localName)continue;
        if(this.moved)plainLook(replacement);
        const owned=[...target.children].filter(n=>n.hasAttribute('data-librememo-ui')||/^librememo-/.test(n.id)||n.localName==='script'&&/^book-(?:volume|asset)-\d+$/.test(n.id));
        for(const root of target.children)if(!owned.includes(root))for(const node of [root,...root.querySelectorAll('['+ID+']')]){const id=node.getAttribute(ID);if(this.nodes.get(id)===node){this.nodes.delete(id);this.attributes.delete(id);this.controlRevisions.delete(id);}}
        this.copyAttributes(target,replacement);target.replaceChildren(...[...replacement.childNodes].map(node=>this.doc.importNode(node,true)),...owned);
        this.index(target);this.noteCode(patch.code);
      }
    }
    this.onPatch();
  }
  noteCode(ids) {if(Array.isArray(ids)&&ids.length<=100000)for(const id of ids)if(validId(id))this.code.add(id);}
  /** Is this a link whose address is code? The shown copy has lost the address; the runner still follows it. */
  runsCode=node=>this.code.has(node.getAttribute(ID))&&!node.hasAttribute('href')&&!node.hasAttribute('xlink:href');
  index(root) {for(const node of [root,...root.querySelectorAll('['+ID+']')]){const id=node.getAttribute(ID);if(validId(id)){this.nodes.set(id,node);if(!this.attributes.has(id))this.attributes.set(id,new Map([...node.attributes].map(a=>[a.name,a.value])));}}}
  copyAttributes(target,source,revision=null) {
    // App-owned marks/layout/runtime state are never author-controlled RPC.
    const id=target.getAttribute(ID),app=name=>name.startsWith('data-librememo-')&&name!==ID,previous=this.attributes.get(id),next=new Map([...source.attributes].map(a=>[a.name,a.value]));
    const staleToggle=target.localName==='details'&&Number.isSafeInteger(revision)&&revision<(this.controlRevisions.get(id)||0);
    for(const name of new Set([...(previous?.keys()||[...target.attributes].map(a=>a.name)),...next.keys()])){
      if(name==='disabled'&&(target.hasAttribute('data-librememo-source-max')||target.hasAttribute('data-librememo-source-min'))){target.setAttribute(target.hasAttribute('data-librememo-source-max')?'data-librememo-source-max':'data-librememo-source-min',String(next.has('disabled')));continue;}
      if(app(name)||previous&&previous.get(name)===next.get(name))continue;
      if(name==='open'&&target.localName==='details'&&(target.hasAttribute('data-librememo-book-search-open')||staleToggle)){
        if(target.hasAttribute('open'))next.set('open',target.getAttribute('open')||'');else next.delete('open');
        continue;
      }
      if(name==='style'&&previous&&target.style){
        const old=this.doc.createElement('span');old.setAttribute('style',previous.get(name)||'');
        for(const property of new Set([...Array.from(old.style),...Array.from(source.style)]))if(!property.startsWith('--librememo-')&&(old.style.getPropertyValue(property)!==source.style.getPropertyValue(property)||old.style.getPropertyPriority(property)!==source.style.getPropertyPriority(property))){const value=source.style.getPropertyValue(property);if(value)target.style.setProperty(property,value,source.style.getPropertyPriority(property));else target.style.removeProperty(property);}
      }else if(next.has(name))target.setAttribute(name,next.get(name));else target.removeAttribute(name);
    }
    if(validId(id))this.attributes.set(id,next);
  }
  send(value) {if(!this.disposed)this.port?.postMessage({channel:this.channel,...value});}
  resetFontSize(smaller,larger,base) {
    const smallerId=smaller?.getAttribute?.(ID),largerId=larger?.getAttribute?.(ID);
    if(!validId(smallerId)||!validId(largerId)||!Number.isFinite(base))return false;
    this.send({type:'reset-font',smallerId,largerId,base});
    return true;
  }
  setDetailsOpen(node,open) {
    const id=node?.getAttribute?.(ID);if(!validId(id))return;
    const revision=++this.inputRevision;this.controlRevisions.set(id,revision);
    const previous=this.attributes.get(id);if(previous){if(open)previous.set('open','');else previous.delete('open');}
    this.send({type:'toggle',id,open:!!open,revision});
  }
  setSidebar(open) {
    if(typeof open!=='boolean'||!this.doc.getElementById('reader-nav'))return;
    // The reader just changed these two source attributes locally. Track that
    // baseline so a coalesced source reply can restore its current toggle state.
    for(const [node,name] of [[this.doc.body,'class'],[this.doc.getElementById('reader-menu'),'aria-expanded']]){
      if(!node)continue;const previous=this.attributes.get(node.getAttribute(ID));if(!previous)continue;
      if(node.hasAttribute(name))previous.set(name,node.getAttribute(name));else previous.delete(name);
    }
    this.send({type:'sidebar',open});
  }
  exportDocument() {
    // Restore original executable markup only into a detached export clone.
    // It never re-enters the live, scriptless reader or the app document.
    const clone=new DOMParser().parseFromString('<html><head></head><body></body></html>','text/html');clone.replaceChild(clone.importNode(this.doc.documentElement,true),clone.documentElement);
    restoreSourceReadingControls(clone);
    for(const item of this.originalHandlers||[]){const target=locate(clone,item.target);if(target)for(const [name,value] of item.attributes)target.setAttribute(name,value);}
    for(const item of this.originalScripts||[]){if(item.node.id)clone.getElementById(item.node.id)?.remove();(locate(clone,item.parent)||clone.body).append(clone.importNode(item.node,true));}
    for(const node of clone.querySelectorAll('['+ID+'],[data-librememo-isolated-runtime]')){node.removeAttribute(ID);node.removeAttribute('data-librememo-isolated-runtime');}
    return clone;
  }
  bind() {
    const add=(target,type,fn,capture=true)=>{target.addEventListener(type,fn,capture);this.listeners.push(()=>target.removeEventListener(type,fn,capture));};
    const sourceTarget=event=>{const node=event.target?.nodeType===1?event.target:event.target?.parentElement,source=node?.closest('['+ID+']');return source&&this.nodes.get(source.getAttribute(ID))===source?source:null;};
    for(const type of ['input','change'])add(this.doc,type,event=>{const node=sourceTarget(event);if(node&&['input','textarea','select'].includes(node.localName)){const id=node.getAttribute(ID),revision=++this.inputRevision;this.controlRevisions.set(id,revision);const checkable=node.localName==='input'&&/^(?:checkbox|radio)$/i.test(node.type);if(checkable&&/^radio$/i.test(node.type)&&node.name){const scope=node.form||this.doc;for(const peer of scope.querySelectorAll('input[type="radio"]')){if(peer.name!==node.name||(peer.form||null)!==(node.form||null))continue;const peerId=peer.getAttribute(ID);if(validId(peerId))this.controlRevisions.set(peerId,revision);}}this.send({type,id,value:node.value,...(checkable?{checked:!!node.checked}:{}),revision});}});
    add(this.doc,'submit',event=>{event.preventDefault();const node=sourceTarget(event);if(node?.localName==='form')this.send({type:'submit',id:node.getAttribute(ID)});});
    add(this.doc,'click',event=>{
      const node=sourceTarget(event),control=node?.closest('button,summary,a,[role="button"],input[type="button"],input[type="submit"]');
      // Books also delegate navigation from ordinary div/span/list nodes. The source node that was really pressed gets the
      // press, so its original bubbling path runs.
      if(!node||!control&&(event.defaultPrevented||node.closest('[data-librememo-ui],[data-librememo-id],[data-librememo-mark],[data-librememo-search],input,textarea,select,option,label')))return;
      // A box to tick keeps its press inside a link, too. The input event tells the scripts of its new state.
      const box=node.closest('input,label');if(box&&control!==box&&control?.contains(box)&&/^(?:checkbox|radio)$/.test((box.control||box).type))return;
      // Executable hrefs/handlers are stripped from the visible copy. Their
      // original source anchor can still run through this inert click command.
      const href=control?.getAttribute('href');if(control?.localName==='a'&&href&&!href.startsWith('#'))return;
      if(control?.localName==='summary')return; // Native details toggle below carries exact state.
      const navigate=!event.defaultPrevented;
      event.preventDefault();this.send({type:'click',id:node.getAttribute(ID),...(navigate?{}:{navigate:false})});
    },false);
    add(this.doc,'toggle',event=>{const node=sourceTarget(event);if(node?.localName==='details')this.setDetailsOpen(node,node.open);});
    add(this.doc.defaultView,'hashchange',()=>this.send({type:'hash',hash:this.doc.defaultView.location.hash}));
  }
  /** The page on show has moved to another frame with all its elements (listening-frame.js). */
  follow(doc) {this.moved=true;for(const remove of this.listeners)remove();this.listeners=[];this.doc=doc;this.index(doc.documentElement);this.bind();}
  dispose() {this.disposed=true;clearTimeout(this.timer);this.reject?.(new DOMException(t('문서 열기가 취소되었습니다.'),'AbortError'));this.resolve=this.reject=null;for(const remove of this.listeners)remove();this.port?.close();this.window?.removeEventListener('message',this.receive);this.frame?.remove();this.room?.remove();this.room=null;if(this.url)URL.revokeObjectURL(this.url);this.nodes.clear();this.attributes.clear();}
}
