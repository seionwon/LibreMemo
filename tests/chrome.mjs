import { spawn } from 'node:child_process';
import { mkdtemp, rm, access, mkdir, readFile, writeFile, rename, stat, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// The frame that runs a document's own scripts: inside the page of the service worker, or directly in the app.
export const RUNNER='(()=>{const host=document.querySelector(".document-host:not([hidden])"),room=host?.querySelector("iframe[data-librememo-script-room]");return (room?room.contentDocument:host)?.querySelector("iframe[data-librememo-runtime-runner]");})()';
export class CDP {
  constructor(socket){this.socket=socket;this.serial=0;this.pending=new Map();this.listeners=new Map();this.contexts=new Map();this.runnerSessions=new Map();socket.addEventListener('message',event=>{
    const message=JSON.parse(event.data);if(message.id){const pending=this.pending.get(message.id);if(!pending)return;clearTimeout(pending.timer);this.pending.delete(message.id);message.error?pending.reject(new Error(message.error.message)):pending.resolve(message.result);}
    else {
      // A page that shows a dialog of its own (alert, confirm, or the question before leaving) answers nothing
      // until the dialog is closed, and a page that has crashed answers nothing at all. Either is kept here,
      // so that the step that runs out of time can say why.
      if(message.method==='Page.javascriptDialogOpening'&&!message.sessionId)this.blocked=`the page is showing a dialog of its own (${message.params.type}${message.params.message?': '+message.params.message:''})`;
      if(message.method==='Page.javascriptDialogClosed'&&!message.sessionId)this.blocked='';
      if(message.method==='Inspector.targetCrashed'&&!message.sessionId)this.blocked='the page has crashed';
      if(message.method==='Target.attachedToTarget'&&message.params.targetInfo.type==='iframe')this.send('Runtime.enable',{},message.params.sessionId).catch(()=>{});
      if(message.method==='Runtime.executionContextCreated')this.contexts.set((message.sessionId||'')+':'+message.params.context.id,{...message.params.context,sessionId:message.sessionId});
      if(message.method==='Runtime.executionContextDestroyed')this.contexts.delete((message.sessionId||'')+':'+message.params.executionContextId);
      if(message.method==='Runtime.executionContextsCleared')for(const [key,context] of this.contexts)if(context.sessionId===message.sessionId)this.contexts.delete(key);
      for(const listener of this.listeners.get(message.method)||[])listener(message.params);
    }
  });}
  static async connect(url){const socket=new WebSocket(url);await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});return new CDP(socket);}
  // The error for a step that runs out of time is made when the step is asked for, so that it names the
  // line of the check that asked. Made in the timer, it named only this file.
  send(method,params={},sessionId){if(this.closed)return Promise.reject(new Error('CDP closed'));const late=new Error('CDP timeout: '+method);return new Promise((resolve,reject)=>{const id=++this.serial;const timer=setTimeout(()=>{this.pending.delete(id);if(this.blocked)late.message+=': '+this.blocked;reject(late);},20000);this.pending.set(id,{resolve,reject,timer});this.socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});}
  on(method,listener){if(!this.listeners.has(method))this.listeners.set(method,[]);this.listeners.get(method).push(listener);}
  async evaluate(expression){const result=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;}
  // Read test instrumentation in the opaque source, never copy source globals
  // into the app or grant production RPC access to arbitrary properties.
  async scriptEvaluate(expression){
    const name=await this.evaluate(RUNNER+'?.name');
    if(!name)throw Error('No active isolated runtime');
    let context;
    for(const candidate of this.contexts.values()){
      if(!candidate.auxData?.isDefault)continue;
      try{const match=await this.send('Runtime.evaluate',{expression:'window.name==='+JSON.stringify(name),contextId:candidate.id,returnByValue:true},candidate.sessionId);if(match.result.value){context=candidate;break;}}catch{}
    }
    if(!context)throw Error('Isolated runtime context not ready: '+JSON.stringify([...this.contexts.values()].map(c=>({frame:c.auxData?.frameId,session:!!c.sessionId,default:c.auxData?.isDefault}))));
    const result=await this.send('Runtime.evaluate',{expression,contextId:context.id,awaitPromise:true,returnByValue:true,userGesture:true},context.sessionId);if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;
  }
  async scriptWaitFor(expression,timeout=15000){const start=Date.now();while(Date.now()-start<timeout){try{if(await this.scriptEvaluate(expression))return;}catch(error){if(this.closed)throw error;}await delay(100);}throw Error('Timed out waiting for isolated source: '+expression);}
  async waitFor(expression,timeout=15000){const start=Date.now();while(Date.now()-start<timeout){try{if(await this.evaluate(expression))return;}catch(error){if(this.closed)throw error;/* Execution contexts disappear during navigation. */}await delay(100);}throw new Error('Timed out waiting for: '+expression+(this.blocked?' ('+this.blocked+')':''));}
  async navigate(url){
    const result=await this.send('Page.navigate',{url});if(result.errorText)throw Error('Navigation failed: '+result.errorText);
    // A same-URL reload can still expose the previous document's "complete"
    // state while the public URL is loading. Wait for the new committed loader
    // before querying the replacement app, especially during offline reopen.
    if(result.loaderId){
      const start=Date.now();let committed=false;
      while(Date.now()-start<30000){const {frameTree}=await this.send('Page.getFrameTree');if(frameTree.frame.loaderId===result.loaderId){committed=true;break;}await delay(100);}
      if(!committed)throw Error('Navigation did not commit its new document');
    }
    await this.waitFor('document.readyState === "complete"',30000);
  }
  // A control that is still sliding or growing into place is pressed where it comes to rest: its box is
  // read on every frame until two frames in a row agree. (The status bar takes 0.22 s to slide in; pressed
  // at once, its button was missed whenever the machine was busy.) A still control costs two frames, as before.
  // The press also waits until it would reach the control. A dialog that is about to close still takes
  // every press outside it: the paste dialog closes a few milliseconds after its document is shown, and a
  // check that pressed the settings button in that gap waited in vain for the settings to open. A control
  // that stays covered is reported by what covers it.
  async click(selector){const rect=await this.evaluate(`(async()=>{const selector=${JSON.stringify(selector)};const element=document.querySelector(selector);if(!element||element.hidden)throw Error('Missing element: '+selector);element.scrollIntoView({block:'nearest',inline:'nearest'});let current,r,last,cover='';for(let frames=0;frames<120;frames++){await new Promise(resolve=>requestAnimationFrame(resolve));current=document.querySelector(selector);if(!current||current.hidden)throw Error('Missing element after redraw: '+selector);r=current.getBoundingClientRect();const still=last&&r.x===last.x&&r.y===last.y&&r.width===last.width&&r.height===last.height;last=r;if(!still)continue;if(r.width<=0||r.height<=0)break;const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2),label=hit?.closest('label');cover=!hit||hit===current||current.contains(hit)||hit.contains(current)||label&&(label.control===current||label.contains(current))?'':hit.tagName.toLowerCase()+(hit.id?'#'+hit.id:'')+(hit.classList.length?'.'+[...hit.classList].join('.'):'');if(!cover)break;}if(!current.isConnected||r.width<=0||r.height<=0)throw Error('Element is not visible: '+selector);return {x:r.x+r.width/2,y:r.y+r.height/2,cover};})()`);if(rect.cover)throw new Error('Element is covered by '+rect.cover+': '+selector);await this.send('Input.dispatchMouseEvent',{type:'mousePressed',x:rect.x,y:rect.y,button:'left',clickCount:1});await this.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:rect.x,y:rect.y,button:'left',clickCount:1});}
  async screenshot(){const result=await this.send('Page.captureScreenshot',{format:'png'});return Buffer.from(result.data,'base64');}
  // Once closed, a step still under way fails at once instead of waiting out its time limit.
  async close(){this.closed=true;this.socket.close();for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(new Error('CDP closed'));}this.pending.clear();}
}
// The window every check starts with, whatever the platform. Left to itself Chrome sizes a new
// window from the 800x600 headless screen minus a platform margin: 780x580 on Linux (10px a side)
// but 756x556 on macOS (22px). The app treats 760px and narrower as a small screen and closes the
// sidebar there, so checks written at the Linux default ran against the phone layout on a Mac.
// 780x580 is that Linux default, which leaves the page 780x437.
export const DEFAULT_WINDOW=[780,580];
// Starts the browser and waits until it says where its DevTools listen. What the browser writes to
// its error output goes to a file in its profile folder, not to a pipe into this process: a helper
// that the browser starts and that lives on after it inherits that output. Chrome on macOS wakes
// Google's updater now and then, and the updater runs for ten minutes. Through a pipe, the test
// process could not end until the helper did, though every check in it had long passed.
export async function startBrowser(executable,args,profile,{timeout=60000}={}){
  const log=join(profile,'chrome-stderr.log'),file=await open(log,'a');
  let child,ended=null;
  try{
    child=spawn(executable,args,{stdio:['ignore','ignore',file.fd]});
    // Listened for before anything is awaited: a browser that cannot be started says so on the next tick.
    child.once('exit',code=>{ended='Chrome exited '+code;});child.once('error',error=>{ended='Chrome did not start ('+error.message+')';});
  }finally{await file.close();}
  for(const began=Date.now();;){
    const output=await readFile(log,'utf8').catch(()=>''),match=output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if(match)return {child,endpoint:match[1]};
    if(ended)throw new Error(ended+': '+output.slice(-1800));
    if(Date.now()-began>timeout){child.kill();throw new Error('Chrome launch timeout: '+output.slice(-1800));}
    await delay(20);
  }
}
// What every test browser is started with.
// --disable-backgrounding-occluded-windows: when the display of a Mac goes to sleep, Chrome counts every
// window as covered and its page as hidden. Frames stop for good and timers run once a second, so each
// check under way at that moment stood still until one of its steps ran out of time. Measured in headless
// Chrome 158: 0 frames a second from the moment the display slept, 60 with this flag. A page opened while
// the display is already asleep was never affected.
// --disable-renderer-backgrounding: Chrome gives a process without a visible page the lowest priority, and a Mac runs such
// work on its few efficiency cores only. Whenever other background work, such as indexing, kept those cores busy, the
// worker of a waiting app update answered the app after 13 to 16 s instead of 0.3 s, and the check of the update failed
// (2026-12-22).
// --mute-audio and --disable-speech-api: a test browser must not be able to make a sound. The first
// silences what Chrome itself plays. It does not silence speech: speechSynthesis.speak() talks through
// the computer's own voices, out of its speakers, and some of those voices ignore an utterance's volume.
// The second takes the speech engine out of every page; SILENT_SPEECH below stands in for it.
export const browserArguments=profile=>['--headless=new','--no-sandbox','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--mute-audio','--disable-speech-api','--remote-debugging-port=0','--lang=ko-KR','--window-size='+DEFAULT_WINDOW.join(','),`--user-data-dir=${profile}`,'about:blank'];
// What a page of a test browser finds where the speech engine was: an engine that keeps what it is
// asked to say and makes no sound. It sends no event either, so a reading that a check started by
// mistake stands still instead of passing. A check that follows a reading puts its own engine over it.
export const SILENT_SPEECH=`(()=>{const engine=new EventTarget();Object.assign(engine,{standIn:true,spoken:[],speaking:false,pending:false,paused:false,getVoices:()=>[{voiceURI:'stand-in:ko',name:'Stand-in Korean',lang:'ko-KR',localService:true,default:true},{voiceURI:'stand-in:en',name:'Stand-in English',lang:'en-US',localService:true,default:false}],speak:utterance=>{engine.spoken.push(utterance);},cancel(){},pause(){},resume(){}});Object.defineProperty(window,'speechSynthesis',{configurable:true,writable:true,value:engine});window.SpeechSynthesisUtterance=class{constructor(text){this.text=text;this.lang='';this.voice=null;this.rate=1;this.pitch=1;this.volume=1;}};})()`;
// Makes the app take this Chrome for Safari, whose frames without scripts are deaf (public/src/listening-frame.js): the
// event by which the app finds that out is sent under another name, so nobody hears it. Everything then goes the way it
// goes in Safari, with a real mouse and keyboard. LIBREMEMO_LISTENING_FRAME=1 does this for a whole run of the checks.
export const DEAF_FRAMES=`globalThis.Event=new Proxy(Event,{construct:(target,values,made)=>Reflect.construct(target,values[0]==='librememo-probe'?['librememo-unheard']:values,made)});`;
export async function launchChrome({firstRun=false,deafFrames=process.env.LIBREMEMO_LISTENING_FRAME==='1'}={}){
  if(process.platform==='darwin'&&(process.env.CODEX_SANDBOX==='seatbelt'||process.env.CODEMEMO_BROWSER_AUTOMATION==='unavailable'))
    throw new Error('Browser verification is unavailable in the macOS agent sandbox. Run in CI or a trusted verification environment; do not retry desktop Chrome.');
  const paths=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'].filter(Boolean);let executable;
  for(const path of paths){try{await access(path);executable=path;break;}catch{/* try next platform */}}
  if(!executable)throw new Error('Chrome is required for browser tests. Set CHROME_PATH to its executable.');
  const profile=await mkdtemp(join(tmpdir(),'librememo-chrome-'));
  let child,endpoint;
  // A fresh CI runner can take longer to start its first browser than later
  // profiles. Keep a finite startup limit without relaxing any page assertions.
  try{({child,endpoint}=await startBrowser(executable,browserArguments(profile),profile));}
  catch(error){await rm(profile,{recursive:true,force:true}).catch(()=>{});throw error;}
  const debugURL='http://'+new URL(endpoint).host;
  const targets=await fetch(debugURL+'/json/list').then(response=>response.json());const page=await CDP.connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);await page.send('Page.enable');await page.send('Runtime.enable');
  // These checks read the Korean interface; keep it whatever the runner's language is.
  await page.send('Page.addScriptToEvaluateOnNewDocument',{source:"try{if(!localStorage.getItem('librememo-language'))localStorage.setItem('librememo-language','ko');}catch{}"});
  // Every document of the page, frames included, gets the silent engine before any of its own scripts run;
  // the blank document the browser starts with is already there, so it gets it now.
  await page.send('Page.addScriptToEvaluateOnNewDocument',{source:SILENT_SPEECH});await page.evaluate(SILENT_SPEECH);
  if(deafFrames)await page.send('Page.addScriptToEvaluateOnNewDocument',{source:DEAF_FRAMES});
  // Only isolated document frames need Runtime instrumentation. PDF workers and
  // updating service workers must keep their ordinary, unattached lifecycle.
  await page.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true,filter:[{type:'iframe',exclude:false},{exclude:true}]});
  // Routine fixtures really connect an isolated OPFS directory through the setup UI.
  // First-run cases keep the untouched profile and exercise picker/cancel/permission UX.
  if(!firstRun){
    const navigate=page.navigate.bind(page);let leaving=false,stayed=false;
    page.on('Page.javascriptDialogOpening',({type})=>{if(leaving&&type==='beforeunload'){stayed=true;page.send('Page.handleJavaScriptDialog',{accept:false}).catch(()=>{});}});
    page.navigate=async (url,{patience=15000}={})=>{
      // A configured folder is now part of every routine fixture. Leave only
      // after its ordinary autosave settles, rather than hitting beforeunload.
      if(await page.evaluate('document.querySelector("#data-folder-status")?.textContent==="폴더 저장 중…"'))
        await page.waitFor('document.querySelector("#data-folder-status")?.textContent!=="폴더 저장 중…"');
      // A save can still begin between that look and the navigation, and then the app asks before it is left. The answer
      // is the one a person would give: stay, let it finish, go again. Nothing unsaved is ever thrown away here.
      for(let tries=1;;tries++){
        leaving=true;stayed=false;
        try{await navigate(url);break;}catch(error){if(!stayed)throw error;}finally{leaving=false;}
        if(tries===5)throw Error('The page asks before it is left (beforeunload), '+tries+' times in a row');
        await page.waitFor("dispatchEvent(new Event('beforeunload',{cancelable:true}))",patience).catch(()=>{throw Error('The page still asks before it is left (beforeunload) after '+patience/1000+' s');});
      }
      if(!await page.evaluate('!!document.querySelector("#data-folder-status")'))return;
      // A cold public PWA may spend 30s preparing its verified offline files.
      // Keep startup separate from the normal 15s UI-action polling window.
      try{await page.waitFor("['ready','required','unsupported'].includes(document.documentElement.dataset.storageSetup)||document.querySelector('#app-update-dialog')?.open",45000);}
      catch(error){
        const state=await page.evaluate('({ready:document.readyState,update:document.documentElement.dataset.appUpdate,storage:document.documentElement.dataset.storageSetup,status:document.querySelector("#status-left")?.textContent,controlled:!!navigator.serviceWorker?.controller})').catch(e=>({diagnosticError:e.message}));
        throw Error(error.message+' Startup: '+JSON.stringify(state)+' Errors: '+JSON.stringify(errors.slice(-3)));
      }
      if(await page.evaluate('!!document.querySelector("#app-update-dialog")?.open'))return;
      if(await page.evaluate("document.documentElement.dataset.storageSetup==='required'")){
        await page.evaluate(`window.__fixturePicker=window.showDirectoryPicker;window.showDirectoryPicker=async()=> (await navigator.storage.getDirectory()).getDirectoryHandle('LibreMemo browser fixture',{create:true});document.querySelector('#select-storage-folder').click();`);
        await page.waitFor("document.documentElement.dataset.storageSetup==='ready'&&!document.querySelector('#dialog').open");
        await page.evaluate('window.showDirectoryPicker=window.__fixturePicker;delete window.__fixturePicker');
      }
    };
  }
  const errors=[];page.on('Runtime.exceptionThrown',e=>errors.push(e.exceptionDetails.exception?.description||e.exceptionDetails.text));
  if(process.env.LIBREMEMO_CHROME_DIAGNOSTICS==='1')page.on('Page.javascriptDialogOpening',event=>console.error('Test browser JavaScript dialog:',event.type));
  return {page,errors,process:child,profile,async close(){
    await page.close();child.kill('SIGTERM');
    // The five-second limit is cleared once the browser has gone: left running, it kept every test file's
    // process alive for five seconds after its last check.
    let limit;await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise(resolve=>{limit=setTimeout(resolve,5000);})]);clearTimeout(limit);
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }};
}

// Settings is opened directly from the icon; app delivery and About live inside it.
export async function clickSettingsAction(page,selector){
  if(!await page.evaluate('document.querySelector("#dialog").open&&!!document.querySelector("#appearance")'))await page.click('#settings-button');
  await page.waitFor('document.querySelector("#dialog").open&&!!document.querySelector("#settings-execution")');
  if(selector!=='#settings-button'){
    if(['#settings-save','#settings-load','#settings-reload'].includes(selector))await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).closest('details').open=true`);
    await page.click(selector);
    // Help and device sync load their code on first use; wait until the screen is there.
    if(selector==='#settings-sync')await page.waitFor('!!document.querySelector("#dialog[open] #sync-join-tab")');
    if(selector==='#settings-help')await page.waitFor('!!document.querySelector("#dialog[open] .help-browser h2")');
  }
}

export async function clickLibraryImport(page){
  await page.click('#library-tab');
  await page.click('#hero-import');
}

// ── Running test files side by side ──
// The system clipboard is one for the whole machine. A test that really copies or pastes holds
// this lock for as long as its text or picture must stay there, and gives it back by calling
// what this returns. The lock is a folder in the system's temporary folder (making a folder
// either succeeds or fails, as one step) with the holder's process id inside. A lock whose
// holder no longer runs is taken over: whoever renames the old id file away has it. So is a lock
// older than any test may run (ten minutes): by then its process id belongs to another program.
const CLIPBOARD_LOCK=join(tmpdir(),'librememo-test-clipboard.lock');
export async function holdSystemClipboard(lock=CLIPBOARD_LOCK,{staleAfter=600000}={}){
  const mine=join(lock,'pid'),claim=async()=>{const partial=join(lock,'pid.'+process.pid);await writeFile(partial,String(process.pid));await rename(partial,mine);};
  for(;;){
    try{await mkdir(lock);await claim();break;}
    catch(error){if(error.code!=='EEXIST')throw error;}
    const owner=Number(await readFile(mine,'utf8').catch(()=>''));
    let running=true;
    if(owner){
      try{process.kill(owner,0);}catch(error){running=error.code==='EPERM';}
      if(running&&Date.now()-await stat(mine).then(found=>found.mtimeMs,()=>Date.now())>staleAfter)running=false;
    }
    // No id inside: the holder is writing it this instant, or it died before it could.
    else running=Date.now()-await stat(lock).then(found=>found.mtimeMs,()=>Date.now())<5000;
    if(running){await delay(50);continue;}
    if(owner){
      const gone=join(lock,'pid.gone.'+process.pid);
      try{await rename(mine,gone);}catch{continue;}                 // another waiter took it over first
      if(Number(await readFile(gone,'utf8').catch(()=>''))!==owner){await rename(gone,mine).catch(()=>{});continue;}   // a live holder's id: put it back
      await rm(gone,{force:true});await claim();break;
    }
    await rm(lock,{recursive:true,force:true});
  }
  let held=true;
  return async()=>{if(!held)return;held=false;await rm(lock,{recursive:true,force:true});};
}
// LIBREMEMO_BROWSER_SHARD="2/4" registers every fourth top-level test of a file, beginning with
// its second. tests/browser-app-N.integration.mjs set it before importing browser.integration.mjs,
// so that the longest file runs as four files side by side. Unset, every test is registered.
// The file registers each top-level test as `shard.test(name, options, fn)`. `shard.test` is read
// once for every test: it is node's own test() for a test of this shard, and a function that does
// nothing for the others. Node's test() is thus called from the test's own line, which is the line
// node reports when the test fails; a function standing in between would be reported instead.
export function shardOf(test,shard=process.env.LIBREMEMO_BROWSER_SHARD){
  let index=0,total=1;
  if(shard){
    const match=/^(\d+)\/(\d+)$/u.exec(shard);index=match?Number(match[1])-1:-1;total=match?Number(match[2]):0;
    if(!(total>0&&index>=0&&index<total))throw new Error('LIBREMEMO_BROWSER_SHARD must look like 2/4: '+shard);
  }
  let seen=0;const notThisShard=()=>{};
  return {get test(){return seen++%total===index?test:notThisShard;}};
}
