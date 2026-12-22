// What a press on a link does, in documents with scripts of their own and in documents without. Every press is one of a real
// mouse. The documents are made up here, and no address in them exists. Safari shows a document in a second frame
// (public/src/listening-frame.js), so each check goes both ways.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from '../scripts/server.mjs';
import {prepareAssets} from '../scripts/assets.mjs';
import {launchChrome} from './chrome.mjs';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const FRAME='document.querySelector(".document-host:not([hidden]) .document-frame")',DOC=FRAME+'?.contentDocument';
const TOP=`Math.round(${DOC}?.defaultView.scrollY||document.querySelector(".document-host:not([hidden]) .reader-viewport")?.scrollTop||0)`;
// The document has jumped to #far. A file scrolls in its own frame, an archive or a text together with its frame.
const FAR=`(()=>{const frame=${FRAME},node=frame?.contentDocument?.getElementById('far'),box=frame.getBoundingClientRect(),up=document.querySelector(".document-host:not([hidden]) .reader-viewport").getBoundingClientRect().top;return Math.abs(box.top+node.getBoundingClientRect().top*box.width/frame.offsetWidth-up)<200;})()`;
const LARGE='<rect width="240" height="120" fill="teal"/>',SMALL='<rect width="60" height="30" fill="teal"/>',drawing=(inside,width=60,height=30)=>`<svg width="${width}" height="${height}">${inside}</svg>`;
const PICTURE='src="data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="orange"/></svg>')+'" alt="" width="240" height="120"';
const page=(title,body,script='')=>`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:20px/1.5 sans-serif;margin:24px}p,form{margin:6px 0}#heard{white-space:nowrap;overflow:hidden}</style></head><body><h1 id="case">${title}</h1>${body}${script&&`<script>${script}</script>`}</body></html>`;
const archive=html=>['From: <Saved by Blink>','Snapshot-Content-Location: https://saved.invalid/page.html','Subject: Page','MIME-Version: 1.0','Content-Type: multipart/related; type="text/html"; boundary="----B"','','','------B','Content-Type: text/html','Content-Transfer-Encoding: 8bit','Content-Location: https://saved.invalid/page.html','',html,'','------B--',''].join('\r\n');

async function open(deafFrames,work,before=''){
  await prepareAssets();const server=createServer();let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));browser=await launchChrome({deafFrames});const {page}=browser;
    await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});if(before)await page.send('Page.addScriptToEvaluateOnNewDocument',{source:before});
    await page.navigate(process.env.LIBREMEMO_SIDEBAR_TEST_URL||`http://127.0.0.1:${server.address().port}/`);await page.waitFor('document.querySelector("#status-left").textContent.includes("개의 문서")');
    // The app opens a link in a tab of its own. Here the address is only written down, so that no tab covers the app.
    await page.evaluate(`(()=>{window.opened=[];window.open=()=>{const doc=document.implementation.createHTMLDocument('');doc.addEventListener('click',event=>{event.preventDefault();opened.push(event.target.href);});return {closed:false,opener:null,document:doc,focus(){},close(){}};};})()`);
    await work(page);assert.deepEqual(browser.errors,[]);
  }finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
/** Opens a file and waits for its heading. `more` is the length of a comment behind its text. */
async function openFile(page,text,name,shown,more=0){
  await page.evaluate(`(()=>{const files=new DataTransfer();files.items.add(new File([${JSON.stringify(text)},...${more}?['<!--','-'.repeat(${more}),'-->']:[]],${JSON.stringify(name)}));const input=document.querySelector('#file-input');input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await page.waitFor(`${FRAME}?.style.visibility==='visible'&&${DOC}.querySelector('h1')?.textContent===${JSON.stringify(shown)}`,20000);
}
// Brings an element into view and says where it is in the window: near its corner, or where some letters of its text begin and end.
const spot=(page,selector,letters=null)=>page.evaluate(`(async()=>{
  const frame=${FRAME},doc=frame.contentDocument,node=doc.querySelector(${JSON.stringify(selector)}),letters=${JSON.stringify(letters)};if(!node)throw Error('Nothing here is '+${JSON.stringify(selector)});
  void node.scrollIntoView({block:'center',behavior:'instant'});await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
  let part=node;if(letters){const text=doc.createTreeWalker(node,4).nextNode();part=doc.createRange();part.setStart(text,letters[0]);part.setEnd(text,letters[1]);}
  const r=part.getBoundingClientRect(),box=frame.getBoundingClientRect(),scale=box.width/frame.offsetWidth,at=(x,y)=>({x:box.left+x*scale,y:box.top+y*scale});
  return {corner:at(r.left+Math.min(r.width/2,16),r.top+Math.min(r.height/2,16)),start:at(r.left+1,r.top+r.height/2),end:at(r.right-1,r.top+r.height/2),top:${TOP}};
})()`);
const mouse=(page,type,at,more={})=>page.send('Input.dispatchMouseEvent',{type,...at,button:'left',clickCount:1,...more});
/** Presses an element and says how far down the document was. */
async function press(page,selector){const {corner,top}=await spot(page,selector);await mouse(page,'mousePressed',corner);await mouse(page,'mouseReleased',corner);return top;}
async function drag(page,selector,letters){const {start,end}=await spot(page,selector,letters);await mouse(page,'mousePressed',start);for(let i=1;i<=6;i++)await mouse(page,'mouseMoved',{x:start.x+(end.x-start.x)*i/6,y:start.y},{buttons:1});await mouse(page,'mouseReleased',end);}
/** After a press that opened an address: it is the right one, and the document is in front again. */
async function wentOutside(page,address,title){
  await page.waitFor(`opened.length>0`,5000);assert.deepEqual(await page.evaluate('opened.splice(0)'),[address]);
  await page.evaluate(`[...document.querySelectorAll('.tab.document')].find(tab=>tab.textContent.includes(${JSON.stringify(title)})).querySelector('.tab-select').click()`);await page.waitFor(`${FRAME}?.style.visibility==='visible'&&${DOC}.querySelector('h1')?.textContent===${JSON.stringify(title)}`);
}
async function goBack(page,top){await page.click('.document-host:not([hidden]) [data-action=reading-back]');await page.waitFor(`Math.abs(${TOP}-${top})<3`,5000);}
const TALL='<div style="height:2400px"></div>';

for(const deafFrames of [false,true])test('real Chrome: Pages-only the scripts of a document hear every press on a link, and none ends them'+(deafFrames?', in the second frame too':''),{timeout:90000},()=>open(deafFrames,async page_=>{
  // What is pressed, what the scripts write down then, and where the press leads: to #far, to the top, to an address, or nowhere.
  // A press that ended the scripts would silence all that follow.
  const link=(id,href,inside='words',click=`tell('${id}')`)=>`<a id="${id}" href="${href}" onclick="${click}">${inside}</a>`;
  const things=[
    // Something in a link that can be pressed itself: the link is followed all the same, unless the thing has an effect of its own.
    ['button',link('around-button','#far',`<button id="button" type="button" onclick="tell('button')">b</button>`),'button | around-button','far'],
    ['input',link('around-input','#far',`<input id="input" type="button" value="b" onclick="tell('input')">`),'input | around-input','far'],
    ['button-out',`<a href="https://button.invalid/"><button id="button-out" type="button" onclick="tell('button-out')">b</button></a>`,'button-out','https://button.invalid/'],
    ['box',`<a href="#far"><input id="box" type="checkbox" onchange="tell('ticked '+this.checked)"></a>`,'ticked true'],
    ['label',link('around-label','#far','<label id="label">word <input type="text" size="2"></label>'),'around-label | around-label','far'],
    ['send',`<form onsubmit="tell('sent');return false"><a href="#far"><button id="send">s</button></a></form>`,'sent'],
    // Handlers that keep the press from the others, or refuse it, as late as they like.
    ['stopped',link('stopped','#far','words',"tell('stopped');event.stopPropagation()"),'stopped','far'],
    ['menu',`<div onclick="tell('menu');event.stopPropagation()"><a id="menu" href="javascript:tell('chosen')">words</a></div>`,'menu | chosen'],
    ['cut','<a id="cut" href="#far">words</a>','cut','far'],
    ['late',`<a id="late" href="javascript:tell('never')">words</a>`,'refused late'],
    ['drawn-stopped',drawing(`<a id="drawn-stopped" xlink:href="#far" onclick="tell('drawn-stopped');event.stopPropagation()">${SMALL}</a>`),'drawn-stopped','far'],
    ['drawn-moved',drawing(`<a id="drawn-moved" onclick="tell('drawn-moved')"><animate attributeName="href" to="#far" dur="1ms" fill="freeze"/>${SMALL}</a>`),'drawn-moved','far'],
    // Code in the address. What would leave the page is not run.
    ['percent',`<a id="percent" href="javascript:tell('100% %ED%95%9C')">words</a>`,'100% 한'],
    ['lines',`<a id="lines" href="java&#10;scr&#9;ipt:tell(&#10;'lines')">words</a>`,'lines'],
    ['leaves',link('leaves',"javascript:location.href='view.html'"),'leaves'],['again',link('again','javascript:location.reload()'),'again'],['departs',link('departs','javascript:depart()'),'departs'],['restarts',link('restarts','javascript:quiz.restart()'),'restarts'],['writes',link('writes',"javascript:document.write('gone')"),'writes'],
    // A picture or a drawing that would be enlarged on its own belongs to the link around it.
    ['picture',`<a href="java&#10;script:tell('picture')"><img id="picture" ${PICTURE}></a>`,'picture'],
    ['large',drawing(`<a id="large" xlink:href="#far" onclick="tell('large')">${LARGE}</a>`,240,120),'large','far'],
    // The same for a link that a script adds later, or that gets its address later.
    ['adds','<button id="adds" type="button">a</button> <span id="place"></span>','adds'],['added','','added'],['turned',`<a id="turns"><img id="turned" ${PICTURE}></a>`,'turned'],
    // Presses that a script of the page makes. It finds on its own event whether a handler prevented it.
    ['makes','<button id="makes" type="button">m</button><a id="refuses" href="#far" onclick="event.preventDefault()">words</a> <a id="follows" href="#far">words</a>','refuses true | follows false','far'],
    ['calls',`<button id="calls" type="button" onclick="document.getElementById('stopped').click()">c</button>`,'stopped','far'],
    // A form answers to the names of its fields. Looking for what is around such a button must come to an end.
    ['named',`<form><button id="named" type="button" onclick="tell('named');this.nextElementSibling.textContent='changed'">n</button><i>as it was</i><input name="parentElement"></form>`,'named'],
    // The way up, from further down.
    ['to-top',TALL+link('to-top','#TOP'),'to-top','top'],['up',link('up','#'),'up','top'],['up-refused',link('up-refused','#','words',"tell('up-refused');return false"),'up-refused','stays'],
    ['handle',`<details><summary>line <a id="handle" href="#" onclick="tell('handle')">+</a></summary>more</details>`,'handle','stays'],
    ['last',`<button id="last" type="button" onclick="tell('last')">l</button>`,'last'],
  ];
  const script=`const heard=[],tell=text=>{heard.push(text);document.getElementById('heard').textContent=heard.join(' | ');};function depart(){location.href='view.html';}const quiz={restart:()=>location.reload()};
    addEventListener('click',event=>{if(event.target.id==='cut'){tell('cut');event.stopImmediatePropagation();}},true);
    addEventListener('click',event=>{if(event.target.id==='late'){tell('refused late');event.preventDefault();}});
    document.getElementById('adds').onclick=()=>{document.getElementById('place').innerHTML=${JSON.stringify(`<a href="javascript:tell('added')"><img id="added" ${PICTURE}></a>`)};document.getElementById('turns').href="javascript:tell('turned')";tell('adds');};
    document.getElementById('makes').onclick=()=>{for(const id of ['refuses','follows']){const own=new MouseEvent('click',{bubbles:true,cancelable:true});document.getElementById(id).dispatchEvent(own);tell(id+' '+own.defaultPrevented);}};`;
  const words='<p><a id="code-words" href="javascript:tell(\'dragged\')">These are words with code</a></p><p><a id="more-words" href="javascript:tell(\'dragged\')">These are more of them</a></p><p><a id="fixed-words" href="#far" draggable="false">These cannot be marked</a></p><p><math><mrow id="formula-words" href="#far"><mtext>These stand in a formula</mtext></mrow></math></p>';
  await openFile(page_,page('Heard','<p id="heard"></p>'+words+things.map(([,markup])=>`<p>${markup}</p>`).join('')+`<p id="far">Far</p>`+TALL,script),'heard.html','Heard');
  const heard=[],hears=async after=>page_.waitFor(`${DOC}?.getElementById('heard')?.textContent===${JSON.stringify(heard.join(' | '))}`,6000).catch(async()=>assert.equal(await page_.evaluate(`${DOC}?.getElementById('heard')?.textContent`),heard.join(' | '),'after a press on '+after));
  for(const [id,,says,leads] of things){
    const top=await press(page_,'#'+id);heard.push(says);await hears(id);
    if(leads==='far')await page_.waitFor(FAR,5000);
    else if(leads==='top'){await page_.waitFor(`${TOP}===0`,5000);await goBack(page_,top);}
    else if(leads==='stays'){await wait(150);assert.equal(await page_.evaluate(TOP),top);}
    else if(leads)await wentOutside(page_,leads,'Heard');
    assert.equal(await page_.evaluate('document.querySelector("[data-image-lightbox]")?.outerHTML.slice(0,80)??null'),null,'nothing is enlarged by a press on '+id);
  }
  assert.equal(await page_.evaluate(`${DOC}.getElementById('box').checked`),true);

  // Marking the words of a link ends with a click on it as well. That is no press: no code runs, and nothing is jumped to.
  const marks=`${DOC}.querySelectorAll('[data-librememo-mark]').length`,selected=`String(${DOC}.getSelection())`;
  await drag(page_,'#code-words',[0,9]);await page_.waitFor(`${selected}==='These are'`,5000);
  await drag(page_,'#formula-words',[0,11]);await page_.waitFor(`${selected}==='These stand'`,5000);const top=await page_.evaluate(TOP);
  // The highlighter crosses a link without a press, too, even where it finds nothing to mark.
  await page_.evaluate(`${DOC}.getSelection().removeAllRanges()`);await page_.click('#toolbar [data-action=highlight]');await drag(page_,'#more-words',[0,9]);await page_.waitFor(`${marks}>0`,5000);await drag(page_,'#fixed-words',[0,9]);await wait(100);await page_.click('#toolbar [data-action=select]');
  assert.equal(await page_.evaluate(TOP),top);await press(page_,'#last');heard.push('last');await hears('words that were marked');assert.deepEqual(await page_.evaluate('opened'),[]);

  // A document can write itself anew when it is loaded, in one go or in steps, and some never say that they have finished. All of it is shown, and its scripts hear.
  for(const [name,when] of [['Onload','window.onload=()=>{document.write(MADE);document.write(REST);document.close();};'],['Ready',"document.addEventListener('DOMContentLoaded',()=>{document.write(MADE);document.write(REST);});"],
    ['Steps','window.onload=()=>{document.write(MADE);setTimeout(()=>document.write(REST),300);};']]){
    const made=`<h1 id="case">${name} written</h1><button id="press" onclick="document.getElementById('case').textContent='Pressed'">Press</button>`;
    await openFile(page_,page(name+' before','',when.replace('MADE',JSON.stringify(made)).replace('REST',JSON.stringify('<p id="rest">The rest</p>'))),name+'.html',name+' written');
    await page_.waitFor(`${DOC}?.getElementById('rest')?.textContent==='The rest'`,5000);await press(page_,'#press');await page_.waitFor(`${DOC}?.getElementById('case')?.textContent==='Pressed'`,5000);
  }
}));

for(const deafFrames of [false,true])test('real Chrome: Pages-only no press takes a document without scripts away, be it a file, a web archive or a text'+(deafFrames?', in the second frame either':''),{timeout:90000},()=>open(deafFrames,async page_=>{
  const there=async(title,after)=>assert.equal(await page_.evaluate(`${DOC}?.querySelector('h1')?.textContent??null`),title,'the document is still there after a press on '+after);
  const shadow=(id,mode,href)=>`<div id="${id}"><template shadowrootmode="${mode}"><a href="${href}" style="display:inline-block;padding:9px">words</a></template></div>`;
  const copy=(id,href)=>`<svg id="${id}" width="60" height="30"><defs><a id="${id}-link" href="${href}">${SMALL}</a></defs><use href="#${id}-link"/></svg>`;
  const nowhere=[['missing','<a id="missing" href="#missing-place">words</a>'],['route','<a id="route" href="#/route">words</a>'],['inside-open',shadow('inside-open','open','#missing-place')],['inside-closed',shadow('inside-closed','closed','#missing-place')],
    ['copied',copy('copied','#missing-place')],['copied-empty',copy('copied-empty','')],['copied-relative',copy('copied-relative','view.html')],['moved',drawing('<a id="moved"><animate attributeName="href" to="view.html" dur="1ms" fill="freeze"/>'+SMALL+'</a>')],
    // An icon in a label is such a copy as well. It holds no link, and its press ticks the box.
    ['icon',`<label><input id="ticked" type="checkbox"> <svg id="icon" width="60" height="30"><defs><g id="shape">${SMALL}</g></defs><use href="#shape"/></svg></label>`]];
  const ticked=async()=>assert.equal(await page_.evaluate(`${DOC}.getElementById('ticked').checked`),true);
  // Each document has an address of its own to open, because the app keeps the tab of one.
  const leading=title=>[['far-link','<a id="far-link" href="#far">words</a>','far'],['far-shadow',shadow('far-shadow','open','#far'),'far'],['far-drawing',drawing(`<a id="far-drawing" xlink:href="#far">${LARGE}</a>`,240,120),'far'],
    ['out-shadow',shadow('out-shadow','open',`https://${title}.invalid/`),`https://${title}.invalid/`],['to-top',TALL+'<a id="to-top" href="#top">words</a>','top'],['up','<a id="up" href="#">words</a>','top']];
  const body=(title,only=[])=>[...nowhere,...only,...leading(title)].map(([,markup])=>`<p>${markup}</p>`).join('').replaceAll('<p><div','<div><div').replaceAll('</div></p>','</div></div>')+'<details><summary>line <a id="handle" href="#">+</a></summary>more</details><p id="far">Far</p>'+TALL;
  const follow=async title=>{for(const [id,,leads] of leading(title.toLowerCase())){
    const top=await press(page_,'#'+id);if(leads==='far')await page_.waitFor(FAR,5000);else if(leads==='top')await page_.waitFor(`${TOP}===0`,5000);else await wentOutside(page_,leads,title);
    assert.equal(await page_.evaluate('document.querySelector("[data-image-lightbox]")?.outerHTML.slice(0,80)??null'),null,'nothing is enlarged by a press on '+id);if(leads==='far'||leads==='top')await goBack(page_,top);
  }};
  // "#" in the line that opens a <details> is only a handle.
  const handle=async()=>{const top=await press(page_,'#handle');await page_.waitFor(`${DOC}.querySelector('details').open`,5000);await wait(100);assert.equal(await page_.evaluate(TOP),top);};

  // A file. Its address is its own, so an empty one or one beside it would put an empty page in its place.
  const only=[['empty','<a id="empty" href="">words</a>'],['spaces','<a id="spaces" href="  ">words</a>'],['relative','<a id="relative" href="view.html">words</a>'],['drawn-empty',drawing(`<a id="drawn-empty" xlink:href="">${SMALL}</a>`)],['form','<form><b id="form">words</b><input name="parentElement"></form>']];
  // A drawing that stands in no link is enlarged. The search for its background must come to an end as well, whatever the fields around it are called.
  const alone=`<form>${drawing(LARGE,240,120).replace('<svg','<svg id="alone"')}<input type="hidden" name="parentElement"></form>`;
  // The reader prepares a file from 4 MB on itself. Its frame is hidden then, and nobody can press anything in it. An address must
  // not be followed even so: the empty one is pressed as soon as the reader has begun to hold such presses up.
  await page_.evaluate(`(()=>{window.early='not pressed';const look=setInterval(()=>{
    const doc=[...document.querySelectorAll('.document-frame')].at(-1)?.contentDocument,link=doc?.getElementById('empty');if(!link)return;clearInterval(look);
    const listen=doc.addEventListener;doc.addEventListener=function(type,act,...rest){listen.call(this,type,act,...rest);if(type==='keydown'&&act.name==='blockNavigation'){const press=new doc.defaultView.MouseEvent('click',{bubbles:true,cancelable:true});link.dispatchEvent(press);early=press.defaultPrevented?'held up':'followed';}};
  });})()`);
  await openFile(page_,page('File',body('file',only)+alone),'file.html','File',4*1024*1024);assert.equal(await page_.evaluate('early'),'held up');
  for(const [id] of [...nowhere,...only]){await press(page_,'#'+id);await wait(60);await there('File',id);}
  await wait(300);await there('File','all of them');await ticked();assert.deepEqual(await page_.evaluate('opened'),[]);
  await press(page_,'#alone');await page_.waitFor('!!document.querySelector("[data-image-lightbox]")',5000);await page_.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await page_.waitFor('!document.querySelector("[data-image-lightbox]")',5000);
  await follow('File');await handle();

  // A web archive and a text have the address of the app. There a place that does not exist would bring the app into their frame.
  await openFile(page_,archive(page('Archive',body('archive'))),'archive.mhtml','Archive');
  for(const [id] of nowhere){await press(page_,'#'+id);await wait(60);await there('Archive',id);}
  await wait(300);await there('Archive','all of them');await ticked();assert.deepEqual(await page_.evaluate('opened'),[]);await follow('Archive');await handle();

  const lines=(count,word)=>Array.from({length:count},(_,i)=>word+' '+i).join('\n\n');
  await openFile(page_,`# Text\n\n${lines(30,'Before')}\n\n[words](#/route)\n\n[words](#!)\n\n[words](#missing-place)\n\n[words](#)\n\n[words](#far-away)\n\n${lines(30,'Between')}\n\n## Far away\n\n${lines(30,'After')}`,'text.md','Text');
  for(const href of ['#/route','#!']){await press(page_,`a[href="${href}"]`);await wait(300);await there('Text',href);}
  const top=await press(page_,'a[href="#"]');await page_.waitFor(`${TOP}===0`,5000);await goBack(page_,top);
  // An older Safari cannot say that a frame is about to leave (the Navigation API). There the listeners for presses have to do.
},deafFrames?'delete globalThis.navigation;':''));
