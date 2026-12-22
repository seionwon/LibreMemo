// WebKit never calls a listener that the app adds inside a frame without allow-scripts. That is Safari, and every browser on
// iPhone and iPad (https://bugs.webkit.org/show_bug.cgi?id=218086). The reading view is such a frame, so there no press,
// selection or scroll in an open document reached the app, and nothing in it could be annotated.
//
// In those browsers a document is still read, run and cleaned in the scriptless frame, as everywhere else. The finished page
// then moves into a second frame whose document was made with allow-scripts, which is what makes the listeners work. That
// frame has the origin of the app, so no script of a document may ever run in it. Two measures see to that, each on its own:
//  1. The frame has the reading policy (script-src 'none') before anything is put into it, and it is given up when an inline
//     script or an inline handler runs there all the same.
//  2. disarm() takes out whatever could run. Source text is never parsed in that frame; only finished nodes arrive in it.
// Browsers that call the listeners keep the scriptless frame alone.

let deaf;
/** Does this browser leave out the app's listeners in a scriptless frame? Tried once rather than guessed from its name. */
export function needsListeningFrame(owner=document) {
  if(deaf!==undefined)return deaf;
  let heard=true,frame;
  try{
    frame=owner.createElement('iframe');frame.setAttribute('sandbox','allow-same-origin');frame.style.display='none';owner.body.append(frame);
    const doc=frame.contentDocument;
    if(doc){heard=false;doc.addEventListener('librememo-probe',()=>{heard=true;});doc.dispatchEvent(new Event('librememo-probe'));}
  }catch{heard=true;}
  frame?.remove();
  return deaf=!heard;
}

const DATA_SCRIPT=/^application\/(?:json|octet-stream)$/i;
const DROPPED=new Set(['object','embed','applet','frame','frameset','base']);
const ADDRESSES=new Set(['href','xlink:href','src','action','formaction','data','from','to','by']);
const RUNNING=/^(?:javascript|vbscript):/i;
const HTML='http://www.w3.org/1999/xhtml';
// The attributes and the contents of `node` go to `stand`, which takes its place. (setAttribute refuses some of the names
// that a parser accepts, so the attributes themselves are copied.)
function takeOver(node,stand) {
  for(const attribute of [...node.attributes])stand.setAttributeNode(attribute.cloneNode());
  stand.append(...node.childNodes);node.replaceWith(stand);return stand;
}
/**
 * Leave nothing in the tree that could run once scripts are allowed. Most of it is gone by now (see sanitizeTree in
 * document.js and the script runner); this does not rely on it, because a stored page is opened without being cleaned again.
 * Scripts stay as elements, since a saved copy has to contain them. The parser never runs a script it makes from a string of
 * markup, wherever that element goes later.
 * Returns the roots it has been through: the given one, then every shadow root in it. None of them is closed, see
 * hideHints() in connection-hints.js.
 */
export function disarm(root,roots=[root]) {
  const template=(root.ownerDocument||root).createElement('template');
  for(let node of root.querySelectorAll('*')){
    const tag=node.localName;
    if(node.shadowRoot){roots.push(node.shadowRoot);disarm(node.shadowRoot,roots);}
    if(DROPPED.has(tag)||tag==='script'&&node.namespaceURI&&node.namespaceURI!==HTML){node.remove();continue;}
    if(tag==='script'&&!DATA_SCRIPT.test(node.getAttribute('type')||'')){template.innerHTML='<script></script>';node=takeOver(node,template.content.firstChild);}
    if(tag==='meta'&&/^\s*refresh\s*$/i.test(node.getAttribute('http-equiv')||'')){node.remove();continue;}
    if(tag==='iframe'){
      node.removeAttribute('src');node.removeAttribute('allow');
      // With the origin of the app or with scripts, never with both.
      if(!['','allow-scripts','allow-same-origin'].includes(node.getAttribute('sandbox')))node.setAttribute('sandbox','');
    }
    const attributes=node.attributes;
    for(let i=attributes.length-1;i>=0;i--){
      const {name,value}=attributes[i];
      if(/^on/i.test(name)?value.trim():name==='autofocus'
        ||ADDRESSES.has(name)&&RUNNING.test(value.replace(/[\u0000-\u0020]/g,''))
        // An animation can give a link a new address after it has been checked.
        ||/^attributename$/i.test(name)&&/^(?:xlink:)?href$/i.test(value.trim()))node.removeAttribute(name);
    }
  }
  return roots;
}

// Where scripts are allowed, a browser shows a page differently: <noscript> and the words inside a <canvas> are left out, a
// video without "controls" has no buttons, what is marked "lazy" is loaded only when it comes near, and a style sheet can ask
// whether scripts run. Every other browser shows the page as one without scripts, and the places of annotations go by that.
// So all of these keep the look they had.
const PLAIN='urn:librememo:plain';
/** <noscript> and <canvas> as they look without scripts. An element of that name that belongs to no language is shown as an ordinary one, and is found and saved under its name. */
export function plainLook(root) {
  for(const node of root.querySelectorAll('noscript,canvas'))if(!node.namespaceURI||node.namespaceURI===HTML)takeOver(node,(root.ownerDocument||root).createElementNS(PLAIN,node.localName));
}
function answerNoScripts(rules) {
  const answer=media=>{if(/scripting/i.test(media?.mediaText||''))media.mediaText=media.mediaText.replace(/\(\s*scripting\s*(?::\s*([a-z-]+)\s*)?\)/gi,(whole,value)=>/^none$/i.test(value||'')?'(min-width:0)':'(max-width:0)');};
  for(const rule of rules){answer(rule.media);if(rule.cssRules)answerNoScripts(rule.cssRules);}
}
function loadAndShow(root) {
  for(const node of [root,...root.querySelectorAll('[loading],video,style,link[rel~="stylesheet"]')]){
    // Only the rules in use change; the text of the style sheet stays as it is written.
    if(node.localName==='style'&&/scripting/i.test(node.textContent)||node.localName==='link'&&/^data:/i.test(node.href||''))try{answerNoScripts([node.sheet]);}catch{/* Not loaded, or not readable */}
    const lazy=node.getAttribute?.('loading');
    if(/^lazy$/i.test(lazy||'')){node.setAttribute('loading','eager');node.setAttribute('loading',lazy);}
    // Taken out again when the document is saved (clearReaderArtifacts in document.js).
    if(node.localName==='video'&&!node.hasAttribute('controls')){node.setAttribute('controls','');node.setAttribute('data-librememo-controls','');}
  }
}

function runsNothing(doc) {
  const mark='data-librememo-ran',code='document.documentElement.setAttribute("'+mark+'","")';
  const script=doc.createElement('script');script.textContent=code;doc.head.append(script);script.remove();
  doc.body.setAttribute('onclick',code);doc.body.dispatchEvent(new Event('click'));doc.body.removeAttribute('onclick');
  return !doc.documentElement.hasAttribute(mark);
}
// True when the work is done, false when it takes longer than `limit` or the reader is closed.
function within(limit,signal,work) {
  return new Promise(resolve=>{
    const stop=()=>finish(false),timer=setTimeout(stop,limit),finish=done=>{clearTimeout(timer);signal?.removeEventListener('abort',stop);resolve(done);};
    signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted)stop();else work.then(()=>finish(true),stop);
  });
}
const settled=(node,...types)=>new Promise(resolve=>{for(const type of types)node.addEventListener(type,resolve,{once:true});});
// The load event of a frame waits for its pictures. Here they start to load when the page arrives, after that event.
function pictures(doc) {
  const inside=address=>/^(?:data|blob):/i.test(address||'');
  return Promise.all([...doc.querySelectorAll('img,link[rel~="stylesheet"]')].filter(node=>node.localName==='img'
    ?!node.complete&&inside(node.currentSrc||node.src):!node.sheet&&inside(node.href)).map(node=>settled(node,'load','error')));
}

/**
 * Move a finished page (`doc`, the document of `frame` or of a frame inside it) into a frame where the app's listeners work.
 * Its elements stay the same objects, apart from the few that disarm() and plainLook() replace. Returns the new frame, which
 * takes the place of the old one, its document, and the address to release later. Returns null when the reader is closed
 * meanwhile, or when this browser would run a script in such a frame; the page then stays where it is.
 * Never wait for a promise that an element of the page returns. It can belong to the frame the element was made in, which is
 * gone by then: in Chrome the one of scrollIntoView() is never settled, and decode() is always refused (measured 2026-12-22).
 * Events, animation frames and promises of the new window are fine.
 */
export async function moveToListeningFrame({frame,doc,policy,asFile=false,signal}) {
  if(doc.querySelector('.office-page svg')){
    // Without this file the page is shown as before. (A single file has no promise right after `await`.)
    const office=import('./office-common.js').catch(()=>null);(await office)?.fitSafariPages(doc);
  }
  const next=frame.cloneNode(false);let address='';
  for(const name of ['src','srcdoc'])next.removeAttribute(name);
  next.setAttribute('sandbox','allow-same-origin allow-scripts');
  const page='<!doctype html><head><meta http-equiv="Content-Security-Policy" content="'+policy+'"></head><body></body>';
  const loaded=settled(next,'load');
  if(asFile)next.src=address=URL.createObjectURL(new Blob([page],{type:'text/html;charset=utf-8'}));else next.srcdoc=page;
  frame.after(next);
  const opened=await within(15000,signal,loaded),target=next.contentDocument;
  if(!opened||!target?.body||!runsNothing(target)){next.remove();if(address)URL.revokeObjectURL(address);return null;}
  // The document that is there now keeps what it was made with. Whatever this frame might be taken to later gets no scripts.
  next.setAttribute('sandbox','allow-same-origin');
  // A scriptless frame never starts a video by itself.
  target.addEventListener('play',event=>{const media=event.target,activation=target.defaultView?.navigator.userActivation;if(media.autoplay&&activation&&!activation.isActive)media.pause();},true);
  // In one step: nothing can be added between the check and the move.
  const roots=disarm(doc);roots.forEach(plainLook);target.replaceChild(target.adoptNode(doc.documentElement),target.documentElement);
  frame.remove();roots[0]=target;roots.forEach(root=>loadAndShow(root));
  new MutationObserver(records=>{for(const record of records)for(const node of record.addedNodes)if(node.nodeType===1)loadAndShow(node);}).observe(target,{childList:true,subtree:true});
  if(await within(10000,signal,pictures(target)))for(const link of target.querySelectorAll('link[rel~="stylesheet"]'))loadAndShow(link);
  return {frame:next,doc:target,address};
}
