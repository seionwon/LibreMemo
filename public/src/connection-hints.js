// Some markup makes the browser contact another server although nothing from that server is ever shown:
// <link rel="preconnect">, "dns-prefetch", "prefetch", "prerender". A content security policy does not cover all of them,
// and the browser acts on them while it is still reading the page, before any clean-up of the loaded page can run.
//
// So the reader hides them from the parser first. It renames the attribute to a name of the same length (rel -> xel), which
// keeps every other position in the file, and puts a cleaned attribute back once the page has loaded. A frame that carries
// its own document (srcdoc -> xrcdoc) waits in the same way, because that document can hold the same links. In Safari a shadow
// root that would be closed waits as well (shadowrootmode -> xhadowrootmode) and is put back open, so that the clean-up before
// a page moves to its own frame (listening-frame.js) can see what is in it.
const WINDOW=4*1024*1024;
// Only these link types stay. An unknown word could be a hint that a newer browser acts on.
const KEPT=new Set('stylesheet alternate icon shortcut apple-touch-icon apple-touch-icon-precomposed apple-touch-startup-image mask-icon fluid-icon manifest preload modulepreload author bookmark canonical help license copyright me prev previous first last start up home index contents toc glossary appendix chapter section subsection search shortlink amphtml pingback webmention profile edituri wlwmanifest nofollow noopener noreferrer external tag publisher image_src video_src self hub archives enclosure related via describedby service edit expect'.split(' '));
const keeps=word=>KEPT.has(word.toLowerCase())||/[:.]/.test(word);
const words=value=>value.split(/[\t\n\f\r ]+/).filter(Boolean);
const OUTGOING=/^(?:preconnect|dns-prefetch|prefetch|prerender)$/i;

const TAG=/<(link|iframe|template)(?=[\t\n\f\r \/])/gi,KINDS=['link','iframe','template'];
const blank=code=>code===32||code===10||code===9||code===13||code===12;
/**
 * Read the attributes of every <link>, <iframe> and <template> start tag the way an HTML parser does. Tags are looked for everywhere,
 * also inside scripts, comments and quoted values. What counts as markup there depends on the state of the parser, and a
 * wrong guess would let a hint through. Returns where the first tag without an end starts, or the length of the text.
 */
function eachAttribute(text,visit) {
  const seen=new Set();let reach=0,open=text.length;
  for(const match of text.matchAll(TAG)){
    const start=match.index,tag=match[1].toLowerCase(),kind=KINDS.indexOf(tag);let at=start+match[0].length;
    // Tags can overlap (one inside a quoted value of another). Each attribute is still read once per kind of tag, so the
    // work stays proportional to the text whatever the text contains.
    if(start>=reach)seen.clear();
    for(;;){
      while(blank(text.charCodeAt(at))||text.charCodeAt(at)===47)at++;
      if(at>=text.length){open=Math.min(open,start);break;}
      const key=at*KINDS.length+kind;
      if(text.charCodeAt(at)===62||seen.has(key))break;
      seen.add(key);
      // The first character belongs to the name even when it is "=".
      const name=at++;let code;
      while(at<text.length&&!blank(code=text.charCodeAt(at))&&code!==47&&code!==62&&code!==61)at++;
      const end=at;let from=at,to=at;
      while(blank(text.charCodeAt(at)))at++;
      if(text.charCodeAt(at)===61){
        at++;while(blank(text.charCodeAt(at)))at++;
        const quote=text[at];
        if(quote==='"'||quote==="'"){
          from=at+1;to=text.indexOf(quote,from);
          if(to<0){open=Math.min(open,start);to=text.length;}
          at=to+1;
        }else{
          from=at;while(at<text.length&&!blank(code=text.charCodeAt(at))&&code!==62)at++;
          to=at;
        }
      }
      visit({start,tag,name,end,from,to});
    }
    reach=Math.max(reach,at);
  }
  return open;
}
const named=(text,{name,end},expected)=>end-name===expected.length&&text.slice(name,end).toLowerCase()===expected;
// Each function below lists the single characters to replace: [position, new letter].
const hidden=(text,part)=>{
  if(part.tag==='iframe')return named(text,part,'srcdoc')?[[part.name,'x']]:[];
  if(part.tag!=='link'||!named(text,part,'rel'))return [];
  const value=text.slice(part.from,part.to);
  return value.includes('&')||!words(value).every(keeps)?[[part.name,'x']]:[];
};
// An open root needs no help. Any other value may turn out to mean "closed" (it can be written with a character code).
const hiddenOrClosed=(text,part)=>part.tag!=='template'?hidden(text,part):named(text,part,'shadowrootmode')&&!/^open$/i.test(text.slice(part.from,part.to))?[[part.name,'x']]:[];
const COVERED={link:['xel','r'],iframe:['xrcdoc','s'],template:['xhadowrootmode','s']};
const uncovered=(text,part)=>{const [name,letter]=COVERED[part.tag];return named(text,part,name)?[[part.name,letter]]:[];};
// Source that runs its own scripts keeps every name, because those scripts may read them. Only the four known hints lose
// their first letter there, and only as a whole word of a rel value, so that no program text around them changes meaning.
const muted=(text,part)=>{
  if(part.tag!=='link'||!named(text,part,'rel'))return [];
  return [...text.slice(part.from,part.to).matchAll(/[^\t\n\f\r ]+/g)].filter(match=>OUTGOING.test(match[0])).map(match=>[part.from+match.index,'x']);
};
const cased=(letter,old)=>letter.charCodeAt(0)&~32|old&32;   // The new letter in the case of the old one.

function changeText(text,pick) {
  const places=new Map();eachAttribute(text,part=>{for(const [at,letter] of pick(text,part))places.set(at,letter);});
  if(!places.size)return text;
  let result='',last=0;
  for(const at of [...places.keys()].sort((a,b)=>a-b)){result+=text.slice(last,at)+String.fromCharCode(cased(places.get(at),text.charCodeAt(at)));last=at+1;}
  return result+text.slice(last);
}
async function changeBlob(blob,pick) {
  const places=new Map(),decoder=new TextDecoder('latin1');   // One character for each byte.
  for(let at=0,size=WINDOW;at<blob.size;){
    const end=Math.min(blob.size,at+size),last=end===blob.size,text=decoder.decode(await blob.slice(at,end).arrayBuffer()),found=[];
    const open=eachAttribute(text,part=>{for(const [place,letter] of pick(text,part))found.push([part.start,at+place,letter]);});
    // A tag cut by the end of this part is read again from its start, in a larger part when it does not fit.
    const next=last?text.length:Math.min(open,text.length-7);
    if(next<=0){size*=2;continue;}
    for(const [start,place,letter] of found)if(last||start<next)places.set(place,letter);
    at+=next;size=WINDOW;
  }
  if(!places.size)return blob;
  const parts=[],sorted=[...places.keys()].sort((a,b)=>a-b);
  for(let at=0,index=0;at<blob.size;at+=WINDOW){
    const part=blob.slice(at,at+WINDOW);
    if(!(sorted[index]<at+WINDOW)){parts.push(part);continue;}
    const bytes=new Uint8Array(await part.arrayBuffer());
    for(;sorted[index]<at+WINDOW;index++){const place=sorted[index];bytes[place-at]=cased(places.get(place),bytes[place-at]);}
    parts.push(bytes);
  }
  return new Blob(parts,{type:blob.type});
}

/** Page source for the reader, with hints and nested documents hidden from the parser. showSource() is the way back. */
export const hideHints=(source,{closedRoots=false}={})=>(source instanceof Blob?changeBlob:changeText)(source,closedRoots?hiddenOrClosed:hidden);
/** Page source that runs its own scripts, without the known hints in its markup. */
export const muteHints=source=>changeBlob(source,muted);
/** What such a page shows, in the words of the file again (a sample in a text box). Its links are cleaned after this. */
export const unmuteHints=text=>text.replace(/\b(x)(reconnect|ns-prefetch|refetch|rerender)\b/gi,(word,letter,rest)=>String.fromCharCode(cased(/^n/i.test(rest)?'d':'p',letter.charCodeAt(0)))+rest);

/** Keep the harmless link types of one <link>. The element itself stays: saved positions count elements. */
export function quietLink(link) {
  const list=words(link.getAttribute('rel')||''),kept=list.filter(keeps);
  if(kept.length===list.length)return false;
  if(kept.length)link.setAttribute('rel',kept.join(' '));else link.removeAttribute('rel');
  return true;
}
function quietTree(root,depth) {
  let changed=false;
  for(const node of root.querySelectorAll('link[rel],iframe[srcdoc],template')){
    if(node.localName==='link')changed=quietLink(node)||changed;
    else if(node.localName==='template')changed=!!node.content&&quietTree(node.content,depth)||changed;
    else{const html=node.getAttribute('srcdoc'),next=quietNested(html,depth+1);if(next!==html){node.setAttribute('srcdoc',next);changed=true;}}
  }
  return changed;
}
/**
 * The document of a nested frame without hints. What is returned has been parsed once more and found clean, because
 * writing a page out and reading it again can turn harmless text into a new element.
 */
export function quietNested(html,depth=1) {
  if(!html||depth>3)return '';
  for(let round=0;round<3;round++){
    const doc=new DOMParser().parseFromString(html,'text/html');
    if(!quietTree(doc,depth))return html;
    html='<!doctype html>'+doc.documentElement.outerHTML;
  }
  return '';
}

/** First element of every page the reader loads: no name lookups for its links. A later "on" has no effect. */
export const NO_LOOKUPS='<meta http-equiv="x-dns-prefetch-control" content="off">';

const RAW_TEXT=new Set(['script','style','textarea','title','xmp','noembed','noframes','plaintext','iframe']);
const shown=text=>text.includes('<')?changeText(text,uncovered):text;
// What the parser does with a shadow root, except that this one is always open.
function openRoot(template) {
  const mode=template.getAttribute('xhadowrootmode');template.removeAttribute('xhadowrootmode');template.setAttribute('shadowrootmode',mode);uncover(template.content);
  if(/^(?:open|closed)$/i.test(mode))try{
    template.parentNode.attachShadow({mode:'open',delegatesFocus:template.hasAttribute('shadowrootdelegatesfocus')}).append(template.content);template.remove();
  }catch{/* As with the parser, it stays a template where no shadow root is possible, or where there is one already. */}
}
function uncover(root) {
  for(const node of root.querySelectorAll('*')){
    const tag=node.localName;
    // Markup shown or kept as text (a sample in a <textarea>, a string in a script) reads as in the file again.
    for(const attribute of [...node.attributes]){const text=shown(attribute.value);if(text!==attribute.value)attribute.value=text;}
    if(RAW_TEXT.has(tag)&&!node.childElementCount){const text=shown(node.textContent);if(text!==node.textContent)node.textContent=text;}
    for(const [covered,name] of [['xel','rel'],['xrcdoc','srcdoc']]){
      const names=node.getAttributeNames(),at=names.indexOf(covered);if(at<0)continue;
      const value=node.getAttribute(covered);node.removeAttribute(covered);
      if(names.slice(0,at).includes(name))continue;   // The first attribute of a name is the one that counts.
      const clean=name==='rel'?tag==='link'?words(value).filter(keeps).join(' '):value:tag==='iframe'?quietNested(value):value;
      if(clean||tag!=='link'||name!=='rel')node.setAttribute(name,clean);else node.removeAttribute(name);
    }
    if(tag==='template'&&node.hasAttribute('xhadowrootmode'))openRoot(node);
    else if(tag==='template'&&node.content)uncover(node.content);
    if(node.shadowRoot)uncover(node.shadowRoot);
  }
  const walker=(root.ownerDocument||root).createTreeWalker(root,128);   // Comments
  while(walker.nextNode()){const text=shown(walker.currentNode.data);if(text!==walker.currentNode.data)walker.currentNode.data=text;}
}
/** After a page from hideHints() has loaded: put its own names back, with hints left out. */
export function showSource(doc,changed) {
  const first=doc.head?.firstElementChild;if(first?.getAttribute('http-equiv')==='x-dns-prefetch-control')first.remove();
  if(changed)uncover(doc);
}
