import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,mkdir,mkdtemp,writeFile,rm,stat,utimes} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { launchChrome, holdSystemClipboard, shardOf, browserArguments } from './chrome.mjs';
test('both browser suites import only existing shared helpers without launching Chrome',async()=>{
 const helpers=await import('./chrome.mjs');
 for(const name of ['browser.integration.mjs','browser-tts.integration.mjs']){
  const source=await readFile(new URL(name,import.meta.url),'utf8'),imports=[...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]\.\/chrome\.mjs['"]/gu)];
  assert.ok(imports.length>0,name+' must declare its shared browser helpers');
  for(const match of imports)for(const binding of match[1].split(',')){const imported=binding.trim().split(/\s+as\s+/u)[0];assert.ok(Object.hasOwn(helpers,imported),name+' imports missing helper '+imported);}
 }
});
test('restricted macOS browser verification fails before spawning Chrome', {skip: process.platform !== 'darwin'}, async()=>{
 const prior=process.env.CODEMEMO_BROWSER_AUTOMATION;
 process.env.CODEMEMO_BROWSER_AUTOMATION='unavailable';
 try{await assert.rejects(launchChrome(),/unavailable in the macOS agent sandbox/);}
 finally{if(prior===undefined)delete process.env.CODEMEMO_BROWSER_AUTOMATION;else process.env.CODEMEMO_BROWSER_AUTOMATION=prior;}
});

// The real-Chrome checks run several files at a time (scripts/test-browser.mjs). These guards
// keep that arrangement whole without launching Chrome.
test('the real-Chrome runner lists every browser test file, and the long file only as its four shards',async()=>{
 const {BROWSER_TEST_FILES,browserTestConcurrency}=await import('../scripts/test-browser.mjs');
 const present=(await readdir(new URL('.',import.meta.url))).filter(name=>/^browser.*\.integration\.mjs$/u.test(name)).map(name=>'tests/'+name);
 assert.deepEqual([...BROWSER_TEST_FILES].sort(),present.filter(name=>name!=='tests/browser.integration.mjs').sort(),'a new browser test file must be added to scripts/test-browser.mjs');
 const shards=[];
 for(const file of BROWSER_TEST_FILES.filter(name=>/\/browser-app-\d+\./u.test(name))){
  const source=await readFile(new URL('../'+file,import.meta.url),'utf8');
  shards.push(/LIBREMEMO_BROWSER_SHARD='(\d+\/\d+)'/u.exec(source)?.[1]);
  assert.match(source,/await import\('\.\/browser\.integration\.mjs'\)/u,file+' must import the file it is a part of');
  assert.match(source,/if\(registeredShard!=='\d\/4'\)throw/u,file+' must refuse a load that registered another part');
 }
 assert.deepEqual(shards.sort(),['1/4','2/4','3/4','4/4']);
 // The published check lists the same files (it filters them by name instead).
 const workflow=await readFile(new URL('../.github/workflows/deploy-pages.yml',import.meta.url),'utf8');
 for(const file of BROWSER_TEST_FILES.filter(name=>/\/browser-app-\d+\./u.test(name)))assert.ok(workflow.includes(file),'the published check must run '+file);
 assert.ok(!/tests\/browser\.integration\.mjs/u.test(workflow),'the published check must not run the long file a second time');
 assert.equal(browserTestConcurrency(32,undefined),8);assert.equal(browserTestConcurrency(16,undefined),8);assert.equal(browserTestConcurrency(8,undefined),4);assert.equal(browserTestConcurrency(4,undefined),2);assert.equal(browserTestConcurrency(1,undefined),1);
 assert.equal(browserTestConcurrency(16,'1'),1);assert.equal(browserTestConcurrency(16,'12'),12);assert.equal(browserTestConcurrency(16,'nonsense'),8);assert.equal(browserTestConcurrency(16,'0'),8);
});
test('the shards of a file register each of its tests exactly once, and no shard setting registers them all',async()=>{
 const names=Array.from({length:59},(_,index)=>'test '+index),registered=[],register=name=>registered.push(name);
 for(let part=1;part<=4;part++){const shard=shardOf(register,part+'/4');for(const name of names)shard.test(name);}
 assert.deepEqual([...registered].sort(),[...names].sort());
 // What a test of the shard gets is the very function it was given: node's test() is then called from the
 // test's own line, and that line is what a failure reports.
 assert.equal(shardOf(register,'1/4').test,register);assert.notEqual(shardOf(register,'2/4').test,register);
 for(const unset of [undefined,'']){const shard=shardOf(register,unset);assert.equal(shard.test,register);assert.equal(shard.test,register);}
 for(const bad of ['0/4','5/4','2','a/b','1/0'])assert.throws(()=>shardOf(register,bad),/LIBREMEMO_BROWSER_SHARD/u,bad);
 // A test written as plain test(...) in the long file would not be dealt out to a shard.
 const source=await readFile(new URL('browser.integration.mjs',import.meta.url),'utf8');
 assert.ok((source.match(/^shard\.test\(/gmu)||[]).length>50);
 assert.equal(/^test\(/mu.test(source),false,'register top-level tests of browser.integration.mjs as shard.test(...)');
 assert.equal(/^import test from 'node:test'/mu.test(source),false);
});
test('the clipboard lock admits one holder at a time and takes over a lock whose holder is gone',async()=>{
 const lock=join(tmpdir(),'librememo-clipboard-lock-test-'+process.pid),order=[];
 await rm(lock,{recursive:true,force:true});
 try{
  const hold=async(name,ms)=>{const release=await holdSystemClipboard(lock);order.push(name+' in');await new Promise(resolve=>setTimeout(resolve,ms));order.push(name+' out');await release();await release();};
  await Promise.all([hold('a',80),hold('b',40),hold('c',5)]);
  for(let index=0;index<order.length;index+=2)assert.equal(order[index].replace(' in',''),order[index+1].replace(' out',''),'two holders at once: '+order.join(', '));
  await assert.rejects(stat(lock),'a released lock leaves nothing behind');
  // Left by a run that was killed: its process id no longer names a running process.
  await mkdir(lock);await writeFile(join(lock,'pid'),'2147483646');
  const began=Date.now(),release=await holdSystemClipboard(lock);
  assert.ok(Date.now()-began<3000,'a dead holder must not be waited for');
  assert.equal(await readFile(join(lock,'pid'),'utf8'),String(process.pid));
  await release();
  // Left long ago by a process whose id is in use again (here: this very process): older than any test may run.
  await mkdir(lock);await writeFile(join(lock,'pid'),String(process.ppid));const longAgo=new Date(Date.now()-11*60*1000);await utimes(join(lock,'pid'),longAgo,longAgo);
  const again=Date.now(),releaseOld=await holdSystemClipboard(lock);
  assert.ok(Date.now()-again<3000,'a lock older than ten minutes must not be waited for');
  assert.equal(await readFile(join(lock,'pid'),'utf8'),String(process.pid));
  await releaseOld();
  // A lock that a running process took a moment ago is waited for.
  await mkdir(lock);await writeFile(join(lock,'pid'),String(process.ppid));
  const waiter=holdSystemClipboard(lock).then(release=>release().then(()=>'taken'));
  assert.equal(await Promise.race([waiter,new Promise(resolve=>setTimeout(()=>resolve('waiting'),400))]),'waiting');
  await rm(lock,{recursive:true,force:true});assert.equal(await waiter,'taken');   // freed: the waiter takes it and gives it back
 }finally{await rm(lock,{recursive:true,force:true});}
});
test('preparing the generated files a second time writes nothing',async()=>{
 const {prepareAssets,root}=await import('../scripts/assets.mjs');
 const files=['public/distribution.json','public/LibreMemo.html','public/src/version.js','public/icons/icon-192.png','public/icons/icon-512.png'].map(name=>join(root,name));
 await prepareAssets();
 const before=await Promise.all(files.map(async file=>(await stat(file)).mtimeMs));
 await new Promise(resolve=>setTimeout(resolve,20));
 await prepareAssets();
 assert.deepEqual(await Promise.all(files.map(async file=>(await stat(file)).mtimeMs)),before);
 assert.deepEqual((await readdir(join(root,'public'))).filter(name=>name.endsWith('.tmp')),[]);
});
test('a helper that outlives the browser does not keep the test process from ending',{skip:process.platform==='win32'},async()=>{
 // Chrome on macOS wakes Google's updater now and then. The updater inherits Chrome's error output and
 // runs on for ten minutes after Chrome is gone; a test process that read that output through a pipe
 // could not end until then. Here a stand-in browser leaves such a helper behind.
 const folder=await mkdtemp(join(tmpdir(),'librememo-launch-test-')),helperId=join(folder,'helper.pid');
 try{
  const browser=join(folder,'stand-in-browser.sh');
  await writeFile(browser,'#!/bin/sh\necho "DevTools listening on ws://127.0.0.1:9/devtools/browser/stand-in" >&2\nsleep 30 &\necho $! > "$1"\nexec sleep 30\n',{mode:0o755});
  const script=`import {startBrowser} from ${JSON.stringify(new URL('./chrome.mjs',import.meta.url).href)};
   const {child,endpoint}=await startBrowser(${JSON.stringify(browser)},[${JSON.stringify(helperId)}],${JSON.stringify(folder)});
   if(endpoint!=='ws://127.0.0.1:9/devtools/browser/stand-in')throw new Error('endpoint: '+endpoint);
   child.kill('SIGKILL');`;
  const ended=await new Promise((resolve,reject)=>{
   const run=spawn(process.execPath,['--input-type=module','-e',script],{stdio:'ignore'});
   const timer=setTimeout(()=>{run.kill('SIGKILL');resolve('still running after 8 s');},8000);
   run.once('exit',code=>{clearTimeout(timer);resolve(code);});run.once('error',reject);
  });
  const helper=Number(await readFile(helperId,'utf8'));
  let helperAlive=true;try{process.kill(helper,0);}catch{helperAlive=false;}
  if(helperAlive)process.kill(helper,'SIGKILL');
  assert.equal(ended,0);
  assert.equal(helperAlive,true,'the helper was still running when the test process ended');
 }finally{await rm(folder,{recursive:true,force:true});}
});
test('a browser that does not start is reported with what it wrote',async()=>{
 const {startBrowser}=await import('./chrome.mjs');
 const folder=await mkdtemp(join(tmpdir(),'librememo-launch-test-'));
 try{
  // Each browser has a profile folder of its own, as in launchChrome().
  const profile=async name=>{const made=join(folder,name);await mkdir(made);return made;};
  const browser=join(folder,'broken-browser.sh');
  await writeFile(browser,'#!/bin/sh\necho "cannot open display" >&2\nexit 7\n',{mode:0o755});
  await assert.rejects(startBrowser(browser,[],await profile('broken')),/Chrome exited 7: cannot open display/u);
  await assert.rejects(startBrowser(join(folder,'no-such-browser'),[],await profile('missing')),/Chrome did not start/u);
  const silent=join(folder,'silent-browser.sh');
  await writeFile(silent,'#!/bin/sh\necho "still loading" >&2\nexec sleep 30\n',{mode:0o755});
  await assert.rejects(startBrowser(silent,[],await profile('silent'),{timeout:300}),/Chrome launch timeout: still loading/u);
 }finally{await rm(folder,{recursive:true,force:true});}
});

// When the display of a Mac goes to sleep, Chrome treats the pages it already has open as hidden: frames
// stop and timers run once a second, so every check under way stands still until a step runs out of time.
// One flag keeps them running; it must not be dropped from what the test browsers are started with.
test('every test browser is started with the flag that keeps its page running when the display sleeps',async()=>{
  const flags=browserArguments('/tmp/profile');
  assert.ok(flags.includes('--disable-backgrounding-occluded-windows'));
  assert.ok(flags.includes('--headless=new'));
  assert.ok(flags.includes('--user-data-dir=/tmp/profile'));
  assert.equal(flags.at(-1),'about:blank');
  const helper=await readFile(new URL('./chrome.mjs',import.meta.url),'utf8');
  assert.match(helper,/startBrowser\(executable,browserArguments\(profile\),profile\)/u,'launchChrome starts the browser with browserArguments');
  assert.equal(helper.match(/--headless=new/gu).length,1,'the flags are written in one place');
});
