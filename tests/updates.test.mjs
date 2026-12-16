import test from 'node:test';
import assert from 'node:assert/strict';
import {MessageChannel} from 'node:worker_threads';
import {UpdateController} from '../public/src/updates.js';

function fixture({available=true,accept=true,offline=false,beforeUpdate=async()=>{},failure=null,navigationReady=false,activate=true,dropApplyReply=false,requestTimeout=15000,checkTimeout=15000}={}){
  const states=[],calls=[],service=new EventTarget();let reloads=0,offers=0,selected=false;
  class Worker extends EventTarget{
    constructor(){super();this.state='activated';}
    postMessage(message,ports){
      calls.push(message.type);
      if(message.type==='LIBREMEMO_UPDATE_INFO')ports[0].postMessage({ok:true,available,currentVersion:'1.0.0',version:'1.0.1',build:'test-new',selected});
      else if(failure)ports[0].postMessage({ok:false,error:failure});
      else{selected=true;if(activate){service.controller=this;service.dispatchEvent(new Event('controllerchange'));}if(!dropApplyReply)ports[0].postMessage({ok:true,...(navigationReady?{navigationReady:true}:{})});}
    }
  }
  const old=new Worker(),worker=new Worker();service.controller=old;
  const registration={active:worker,installing:null,waiting:null,update:async()=>{calls.push('update');if(offline)throw Error('offline');}};
  service.getRegistration=async()=>registration;service.register=async()=>{calls.push('register');return registration;};
  const controller=new UpdateController({navigator:{serviceWorker:service},location:new URL('https://app.test/LibreMemo/'),Channel:MessageChannel,requestTimeout,checkTimeout,onOffer:async info=>{offers++;assert.equal(info.version,'1.0.1');return accept;},beforeUpdate:async()=>{calls.push('save');await beforeUpdate();},onState:(state,error)=>states.push({state,error}),reload:()=>{calls.push('reload');reloads++;}});
  return {controller,service,registration,worker,calls,states,get reloads(){return reloads;},get offers(){return offers;}};
}
test('startup checks once; cancel never activates or reloads and another launch offers the update again',async()=>{
  for(let launch=0;launch<2;launch++){
    const f=fixture({accept:false});await Promise.all([f.controller.start(),f.controller.start()]);
    assert.deepEqual(f.calls,['update','LIBREMEMO_UPDATE_INFO']);assert.equal(f.offers,1);assert.equal(f.reloads,0);assert.equal(f.states.at(-1).state,'deferred');
    f.service.dispatchEvent(new Event('controllerchange'));f.service.dispatchEvent(new Event('focus'));f.service.dispatchEvent(new Event('online'));await Promise.resolve();assert.equal(f.offers,1);assert.equal(f.reloads,0);
  }
});
test('accept saves first, activates only the proposed release and reloads once after control changes',async()=>{
  const f=fixture();await f.controller.start();assert.deepEqual(f.calls,['update','LIBREMEMO_UPDATE_INFO','save','LIBREMEMO_UPDATE_APPLY','reload']);assert.equal(f.reloads,1);assert.equal(f.service.controller,f.worker);
  await f.controller.start();assert.equal(f.reloads,1);assert.equal(f.states.at(-1).state,'reloading');
});
test('a failed save leaves the current worker untouched and an explicit retry can finish',async()=>{
  let failed=true;const f=fixture({beforeUpdate:async()=>{if(failed)throw Error('Folder is not writable');}}),old=f.service.controller;
  await f.controller.start();assert.equal(f.states.at(-1).state,'error');assert.match(f.states.at(-1).error.message,/not writable/);assert.equal(f.service.controller,old);assert.equal(f.reloads,0);assert.ok(!f.calls.includes('LIBREMEMO_UPDATE_APPLY'));
  failed=false;await f.controller.install();assert.equal(f.reloads,1);assert.equal(f.calls.filter(c=>c==='update').length,1);
});
test('cancel while saving never applies the update and overlapping install clicks cannot duplicate a reload',async()=>{
  let release;const f=fixture({beforeUpdate:()=>new Promise(resolve=>release=resolve)}),task=f.controller.start();
  while(!release)await new Promise(resolve=>setImmediate(resolve));f.controller.cancel();await f.controller.install();release();await task;
  assert.equal(f.states.at(-1).state,'deferred');assert.equal(f.reloads,0);assert.equal(f.calls.filter(c=>c==='save').length,1);assert.ok(!f.calls.includes('LIBREMEMO_UPDATE_APPLY'));
});
test('offline checks may offer an already prepared release, while a current installation is silent',async()=>{
  const offline=fixture({offline:true});await offline.controller.start();assert.equal(offline.reloads,1);
  const current=fixture({available:false});await current.controller.start();assert.equal(current.offers,0);assert.equal(current.reloads,0);assert.equal(current.states.at(-1).state,'current');
});
test('install errors preserve the current app and do not turn unrelated controller changes into reloads',async()=>{
  const f=fixture({failure:'Prepared version changed'}),old=f.service.controller;await f.controller.start();assert.equal(f.reloads,0);assert.equal(f.service.controller,old);assert.equal(f.states.at(-1).state,'error');
  f.service.controller=f.worker;f.service.dispatchEvent(new Event('controllerchange'));assert.equal(f.reloads,0);
});
test('first registration, pending installation and unsupported locations do not produce a false update prompt',async()=>{
  const f=fixture({available:false});f.service.getRegistration=async()=>undefined;f.registration.installing=f.worker;f.worker.state='installing';
  const task=f.controller.start();queueMicrotask(()=>{f.worker.state='installed';f.worker.dispatchEvent(new Event('statechange'));});await task;
  assert.deepEqual(f.calls,['register','LIBREMEMO_UPDATE_INFO']);assert.equal(f.offers,0);
  for(const options of [{navigator:{},location:new URL('https://app.test/')},{navigator:{serviceWorker:f.service},location:new URL('file:///LibreMemo.html')}]){
    const states=[],controller=new UpdateController({...options,onState:s=>states.push(s)});await controller.start();assert.deepEqual(states,['unavailable']);
  }
});
test('the first visit opens at once while the browser still collects the offline files, also after a reload or in a second window',async()=>{
  for(const registered of [false,true]){
    const f=fixture({available:false}),probes=[];
    Object.assign(f.registration,{active:null,waiting:null,installing:f.worker});f.worker.state='installing';f.service.controller=null;
    f.service.getRegistration=async()=>registered?f.registration:undefined;
    const controller=new UpdateController({navigator:{serviceWorker:f.service,onLine:true},location:new URL('https://app.test/LibreMemo/'),Channel:MessageChannel,currentVersion:'1.0.0',
      fetch:async url=>{probes.push(url);return {ok:true,text:async()=>'export const APP_VERSION = "9.9.9";\n'};},onOffer:async()=>{f.calls.push('offer');return true;},onState:(state,error)=>f.states.push({state,error}),reload:()=>f.calls.push('reload')});
    // The worker never finishes here. Waiting for it would end in the 30 second limit of an installation.
    await controller.start();
    assert.deepEqual(f.states.map(entry=>entry.state),['checking','current']);assert.deepEqual(f.calls,registered?[]:['register']);assert.deepEqual(probes,[]);
    // Neither the end of the collecting nor its failure disturbs the open app.
    for(const state of ['installed','activated','redundant']){f.worker.state=state;f.worker.dispatchEvent(new Event('statechange'));}
    f.service.controller=f.worker;f.service.dispatchEvent(new Event('controllerchange'));await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.calls,registered?[]:['register']);assert.equal(f.states.at(-1).state,'current');
  }
});
test('the published version is asked for together with the browser update check, not after it',async()=>{
  const f=fixture({available:false});let finish,probed=0;
  f.registration.update=()=>{f.calls.push('update');return new Promise(resolve=>finish=resolve);};
  const controller=new UpdateController({navigator:{serviceWorker:f.service,onLine:true},location:new URL('https://app.test/LibreMemo/'),Channel:MessageChannel,currentVersion:'1.0.0',
    fetch:async()=>{probed++;return {ok:true,text:async()=>'export const APP_VERSION = "1.0.0";\n'};},onState:state=>f.states.push({state})});
  const task=controller.start();while(!finish)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(probed,1);assert.deepEqual(f.states.map(entry=>entry.state),['checking']);finish();await task;
  assert.equal(probed,1);assert.deepEqual(f.calls,['update','LIBREMEMO_UPDATE_INFO']);assert.equal(f.states.at(-1).state,'current');
});
test('a durable navigation receipt does not wait for a delayed controller change',async()=>{
 const f=fixture({navigationReady:true,activate:false}),old=f.service.controller;await f.controller.start();assert.equal(f.reloads,1);assert.equal(f.service.controller,old);assert.equal(f.states.at(-1).state,'reloading');assert.deepEqual(f.calls,['update','LIBREMEMO_UPDATE_INFO','save','LIBREMEMO_UPDATE_APPLY','reload']);
});
test('a lost apply reply reloads only when the exact proposed release proves it was selected',async()=>{
 const f=fixture({dropApplyReply:true,activate:false,requestTimeout:50});await f.controller.start();assert.equal(f.reloads,1);assert.equal(f.states.at(-1).state,'reloading');assert.equal(f.calls.filter(v=>v==='LIBREMEMO_UPDATE_INFO').length,2);
 const g=fixture({requestTimeout:50});g.worker.postMessage=(message,ports)=>{g.calls.push(message.type);if(message.type==='LIBREMEMO_UPDATE_INFO')ports[0].postMessage({ok:true,available:true,currentVersion:'1.0.0',version:'1.0.1',build:'test-new',selected:false});};await g.controller.start();assert.equal(g.reloads,0);assert.equal(g.states.at(-1).state,'error');assert.equal(g.states.at(-1).error.applying,true);
});
test('a replaced worker for the same build is refreshed while a different build is never silently accepted',async()=>{
 for(const same of [true,false]){
  const f=fixture();let replacement;f.controller.onOffer=async()=>{f.worker.state='redundant';replacement=new f.worker.constructor();if(!same)replacement.postMessage=(message,ports)=>ports[0].postMessage({ok:true,available:true,version:'1.0.2',build:'other-build'});f.registration.active=replacement;return true;};await f.controller.start();assert.equal(f.reloads,same?1:0);if(same)assert.equal(f.service.controller,replacement);else assert.match(f.states.at(-1).error.message,/새 버전이 바뀌었습니다/);
 }
});
test('an installed offered worker remains the target before registration.waiting catches up',async()=>{
 const f=fixture();f.controller.onOffer=async()=>{f.worker.state='installed';f.registration.active=f.service.controller;f.service.controller.postMessage=(message,ports)=>ports[0].postMessage({ok:true,build:'old-build'});return true;};await f.controller.start();assert.equal(f.reloads,1);assert.equal(f.service.controller,f.worker);
});

test('stalled startup lookups and registration end, while a stalled online refresh still uses a prepared update',async()=>{
 for(const phase of ['lookup','register']){
  const f=fixture({checkTimeout:10});let release;
  if(phase==='lookup')f.service.getRegistration=()=>new Promise(resolve=>release=resolve);
  else{f.service.getRegistration=async()=>undefined;f.service.register=()=>new Promise(resolve=>release=resolve);}
  await f.controller.start();assert.equal(f.states.at(-1).state,'error');assert.equal(f.states.at(-1).error.code,'UPDATE_CHECK_TIMEOUT');assert.equal(f.offers,0);assert.equal(f.reloads,0);
  release(f.registration);await new Promise(resolve=>setImmediate(resolve));assert.equal(f.offers,0);assert.equal(f.reloads,0);
 }
 const prepared=fixture({checkTimeout:10,accept:false});prepared.registration.update=()=>new Promise(()=>{});await prepared.controller.start();assert.equal(prepared.offers,1);assert.equal(prepared.states.at(-1).state,'deferred');assert.equal(prepared.reloads,0);
});

test('reload upgrades legacy updateViaCache registrations and skips network checks immediately when offline',async()=>{
  const legacy=fixture({accept:false});
  legacy.registration.updateViaCache='imports';
  let registerOptions;
  legacy.service.register=async(script,options)=>{legacy.calls.push('register');registerOptions={script,options};legacy.registration.updateViaCache=options.updateViaCache;return legacy.registration;};
  await legacy.controller.start();
  assert.deepEqual(registerOptions,{script:'./sw.js',options:{updateViaCache:'none'}});
  assert.deepEqual(legacy.calls,['register','update','LIBREMEMO_UPDATE_INFO']);
  assert.equal(legacy.offers,1);

  const offline=fixture({accept:false});
  offline.registration.updateViaCache='imports';
  offline.controller.navigator={serviceWorker:offline.service,onLine:false};
  await offline.controller.start();
  assert.deepEqual(offline.calls,['LIBREMEMO_UPDATE_INFO']);
  assert.equal(offline.offers,1);
  assert.equal(offline.states.at(-1).state,'deferred');
});

test('reload catches an installing worker announced by updatefound and emits preparing',async()=>{
  const f=fixture({accept:false});
  const reg=Object.assign(new EventTarget(),{
    active:f.service.controller,installing:null,waiting:null,updateViaCache:'none',
    update:async()=>{
      f.calls.push('update');
      setTimeout(()=>{
        f.worker.state='installing';
        reg.installing=f.worker;
        reg.dispatchEvent(new Event('updatefound'));
        setTimeout(()=>{f.worker.state='installed';reg.installing=null;reg.waiting=f.worker;f.worker.dispatchEvent(new Event('statechange'));},5);
      },0);
    },
  });
  f.service.getRegistration=async()=>reg;
  await f.controller.start();
  assert.deepEqual(f.states.map(entry=>entry.state),['checking','preparing','available','deferred']);
  assert.equal(f.offers,1);
});

test('reload probes src/version.js with no-store when current and triggers a verified SW refresh on version mismatch',async()=>{
  const probed=[];
  const f=fixture({available:false,accept:true});
  f.worker.postMessage=(message,ports)=>{f.calls.push(message.type);ports[0].postMessage({ok:true,available:false,currentVersion:'1.0.0',version:'1.0.0',build:'test-old',selected:true});};
  const fresh=new f.worker.constructor();
  fresh.state='installing';
  fresh.postMessage=(message,ports)=>{
    f.calls.push('fresh:'+message.type);
    if(message.type==='LIBREMEMO_UPDATE_INFO')ports[0].postMessage({ok:true,available:true,currentVersion:'1.0.0',version:'1.0.1',build:'test-new',selected:false});
    else{f.service.controller=fresh;f.service.dispatchEvent(new Event('controllerchange'));ports[0].postMessage({ok:true,navigationReady:true});}
  };
  let updateCount=0;
  f.registration.scope='https://app.test/LibreMemo/';
  f.registration.update=async()=>{
    updateCount++;f.calls.push('update#'+updateCount);
    if(updateCount===2){
      f.registration.installing=fresh;
      queueMicrotask(()=>{fresh.state='installed';f.registration.installing=null;f.registration.waiting=fresh;fresh.dispatchEvent(new Event('statechange'));});
    }
  };
  const controller=new UpdateController({
    navigator:{serviceWorker:f.service,onLine:true},
    location:new URL('https://app.test/LibreMemo/'),
    Channel:MessageChannel,
    currentVersion:'1.0.0',
    fetch:async(url,options)=>{probed.push({url,options});return {ok:true,text:async()=>'export const APP_VERSION = "1.0.1";\n'};},
    onOffer:async info=>{assert.equal(info.version,'1.0.1');return true;},
    beforeUpdate:async()=>f.calls.push('save'),
    onState:(state,error)=>f.states.push({state,error}),
    reload:()=>f.calls.push('reload'),
  });
  await controller.start();
  assert.equal(probed.length,1);
  assert.match(probed[0].url,/^https:\/\/app\.test\/LibreMemo\/src\/version\.js\?librememo-version-check=\d+$/);
  assert.equal(probed[0].options.cache,'no-store');
  assert.equal(probed[0].options.credentials,'same-origin');
  assert.deepEqual(f.calls,['update#1','LIBREMEMO_UPDATE_INFO','register','update#2','fresh:LIBREMEMO_UPDATE_INFO','save','fresh:LIBREMEMO_UPDATE_APPLY','reload']);
  assert.equal(f.states.at(-1).state,'reloading');

  const same=fixture({available:false});
  const sameProbes=[];
  const sameController=new UpdateController({
    navigator:{serviceWorker:same.service,onLine:true},
    location:new URL('https://app.test/LibreMemo/'),
    Channel:MessageChannel,
    currentVersion:'1.0.0',
    fetch:async url=>{sameProbes.push(url);return {ok:true,text:async()=>'export const APP_VERSION = "1.0.0";\n'};},
    onState:state=>same.states.push({state}),
  });
  await sameController.start();
  assert.equal(sameProbes.length,1);
  assert.deepEqual(same.calls,['update','LIBREMEMO_UPDATE_INFO']);
  assert.equal(same.states.at(-1).state,'current');

  const offline=fixture({available:false});
  let offlineFetches=0;
  const offlineController=new UpdateController({
    navigator:{serviceWorker:offline.service,onLine:false},
    location:new URL('https://app.test/LibreMemo/'),
    Channel:MessageChannel,
    currentVersion:'1.0.0',
    fetch:async()=>{offlineFetches++;return {ok:true,text:async()=>'export const APP_VERSION = "9.9.9";\n'};},
    onState:state=>offline.states.push({state}),
  });
  await offlineController.start();
  assert.equal(offlineFetches,0);
  assert.deepEqual(offline.calls,['LIBREMEMO_UPDATE_INFO']);
  assert.equal(offline.states.at(-1).state,'current');
});
